# 系統架構深度解析（System Architecture Deep Dive）

本文件深入剖析 `pico_zephyr_wasm` 的完整硬體/韌體/主機分層設計、4 種 `Host × Firmware` 執行組合、RP2040 實體記憶體映射、雙韌體（Zephyr RTOS vs Bare-metal）逐項工程比較，以及 `:8080` 邏輯分析儀與 `:8090` 2D/3D 探索器的實作細節。

- 全系統向量架構圖：**[architecture.svg](./architecture.svg)**
- 封包至 I2C 波形生命週期圖：**[dataflow_packet_vm_i2c.svg](./dataflow_packet_vm_i2c.svg)**

---

## 1. 四種 `Host × Firmware` 正交組合矩陣

系統在主機端透過 C# `IPicoUsbTransport` 抽象化傳輸層，並在 RP2040 端提供兩套完全相容相同二進位協定與相同 `vm.wasm` 的韌體映像檔，形成 **2 × 2 = 4 種正交組合**：

| 組合 | Host 傳輸實作 (`--transport`) | RP2040 韌體版本 (`--fw`) | 底層傳輸路徑 | 適用場景 |
| :--- | :--- | :--- | :--- | :--- |
| **組合 A** | `UnixSocketUsbTransport` (`socket`) | **FW 1: Zephyr v3.7 + Wasm3** | `.NET` ──► `/tmp/pico_usb_cdc.sock` ──► `rp2040js USBCDC` ──► `USB DPRAM` ──► `usb_dc_rpi_pico` + `cdc_acm_uart0` | 完整模擬與驗證 RTOS 驅動堆疊、排程器與 Wasm3 整合 |
| **組合 B** | `UnixSocketUsbTransport` (`socket`) | **FW 2: Bare-metal C + Wasm3** | `.NET` ──► `/tmp/pico_usb_cdc.sock` ──► `rp2040js USBCDC` ──► `USB DPRAM` ──► `USBCTRL_IRQ (IRQ 5)` 裸機狀態機 | 模擬驗證零 OS 負擔下的暫存器級 USB/I2C/Timer 控制與最小記憶體足跡 |
| **組合 C** | `LibUsbBulkTransport` (`libusb`) | **FW 1: Zephyr v3.7 + Wasm3** | `.NET` ──► P/Invoke `libusb-1.0.so.0` (`0x2FE3:0x0100`, EP `0x01`/`0x82`) ──► 實體 USB 線 ──► 實體 Pico (`zephyr.uf2`) | 將 `zephyr.uf2` 燒錄至真實 Raspberry Pi Pico 硬體直接操控實體 I2C 外設 |
| **組合 D** | `LibUsbBulkTransport` (`libusb`) | **FW 2: Bare-metal C + Wasm3** | `.NET` ──► P/Invoke `libusb-1.0.so.0` (`0x2FE3:0x0100`, EP `0x01`/`0x82`) ──► 實體 USB 線 ──► 實體 Pico (`baremetal_wasm3.uf2`) | 將裸機 `baremetal_wasm3.uf2` 燒錄至真實 Pico 硬體（兩版韌體皆宣告相同 VID/PID 與 Endpoint 描述符） |

> [!NOTE]
> 為什麼在純 `rp2040js` 模擬環境下 `LibUsbBulkTransport` 不能直接抓到模擬器？
> 因為 Linux `libusb-1.0` 是透過核心 `usbfs` (`/dev/bus/usb/*`) 掃描主機板實體 xHCI USB 控制器上的硬體裝置，而 `rp2040js` 是在 User-space Node.js 程序內模擬 RP2040 的 `USBCTRL` SIE 暫存器。若沒有載入 Linux Kernel `vhci_hcd` (USB/IP) 虛擬主機控制器模組（需 root 權限），User-space 模擬器不會出現在 `/dev/bus/usb`；因此模擬時使用 `UnixSocketUsbTransport` 直接對接 `USBCDC` 序列串流，實體板則無縫切換為 `LibUsbBulkTransport`。

---

## 2. RP2040 實體記憶體與 MMIO 暫存器映射表

無論執行 FW 1（Zephyr）或 FW 2（Bare-metal），Cortex-M0+ CPU 在 `rp2040js` 內部皆看到完全一致的 32-bit 實體位址空間：

| 起始位址 | 結束位址 | 區塊名稱 | 在本專案中的具體用途 |
| :--- | :--- | :--- | :--- |
| `0x00000000` | `0x00003FFF` | **Bootrom (B1, 16 KB)** | `rp2040js` 載入官方 `bootromB1`，內含 Flash XIP 輔助常式與軟浮點/記憶體函式庫。 |
| `0x10000000` | `0x100000FF` | **XIP Flash — Stage2 Boot (`boot2`)** | 前 252 bytes 為 QSPI XIP 設定碼，最後 4 bytes (`0x100000FC`) 為 CRC32 校驗值。Bare-metal 由 `firmware_baremetal/src/boot2_padded.S` 產生。 |
| `0x10000100` | `0x10FFFFFF` | **XIP Flash — 韌體 `.vectors` + `.text` + `.rodata`** | 存放 ARMv6-M 中斷向量表、Zephyr / Bare-metal 機器碼、Wasm3 直譯器引擎，以及唯讀的 `g_vm_wasm[]` (`1,138 bytes`)。GDB 在此區下斷點時會寫入 `0xBE00` (`BKPT #0`)。 |
| `0x20000000` | `0x20041FFF` | **On-Chip SRAM (264 KB)** | 存放 `.data`、`.bss`、C 呼叫堆疊（MSP/PSP），以及 Wasm3 動態配置的 `M3Environment`、`M3Runtime`（8 KiB VM Stack）與 **64 KiB Wasm Linear Memory**。 |
| `0x40008000` | `0x40008FFF` | **CLOCKS** | `CLK_SYS_CTRL (+0x3C)` 切換至輔助 PLL 源、`CLK_PERI_CTRL (+0x48)` 啟用周邊時脈。 |
| `0x4000C000` | `0x4000CFFF` | **RESETS** | `RESETS_RESET (+0x00)` 與 `RESETS_RESET_DONE (+0x08)`：解除 `IO_BANK0`、`PADS_BANK0`、`PLL_SYS`、`UART0`、`I2C0`、`TIMER`、`USBCTRL` 重置狀態。 |
| `0x40014000` | `0x40014FFF` | **IO_BANK0** | 設定腳位複用功能（`FUNCSEL`）：`GP0/GP1 = 2 (UART0)`、`GP4/GP5 = 3 (I2C0 SDA/SCL)`。 |
| `0x40028000` | `0x40028FFF` | **PLL_SYS** | 將 12 MHz XOSC 倍頻至 **125 MHz**（`FBDIV=125, POSTDIV1=6, POSTDIV2=2`），確保 `I2C0` 波特率分頻器計算出精準 100 kHz 時脈。 |
| `0x40034000` | `0x40034FFF` | **UART0 (PL011)** | 115200 8N1 除錯序列埠；每一筆 `[wasm3->i2c]` 或 `[bm-wasm3->i2c]` 日誌經此輸出至終端機與 `:8080` UART 面板。 |
| `0x40044000` | `0x40044FFF` | **I2C0 (`DW_apb_i2c`, IRQ 23)** | Synopsys DesignWare I2C Master：`IC_CON (+0x00)`、`IC_TAR (+0x04)`、`IC_DATA_CMD (+0x10)`、`IC_SS_SCL_HCNT/LCNT (+0x14/+0x18)`、`IC_INTR_MASK (+0x30)`、`IC_COMP_PARAM_1 (+0xF4)`。 |
| `0x40054000` | `0x40054FFF` | **TIMER (1 MHz, IRQ 0)** | Bare-metal `bm_delay_ms()` 讀取 `TIMERAWL (+0x28)` 並設定 `ALARM0 (+0x10)`，搭配 `WFI` 精準休眠微秒級時間。 |
| `0x50100000` | `0x50100FFF` | **USB DPRAM (4 KB)** | 存放 Setup Packet (`+0x00`)、Endpoint Control (`+0x08..`)、Buffer Control (`+0x80..`) 及 EP0/EP1_OUT/EP2_IN 資料緩衝區 (`+0x0100..`)。 |
| `0x50110000` | `0x50110FFF` | **USBCTRL_REGS (IRQ 5)** | 控制 USB Device SIE：`USB_ADDR_ENDP (+0x00)`、`USB_MAIN_CTRL (+0x40)`、`USB_SIE_CTRL (+0x4C, PULLUP_EN)`、`USB_BUFF_STATUS (+0x58)`、`USB_INTS (+0x98)`。 |
| `0xE000E000` | `0xE000EFFF` | **PPB (SysTick + NVIC)** | Cortex-M0+ 私有周邊匯流排：`SYST_CSR (0xE000E010)`、`SYST_RVR (0xE000E014)`、`SYST_CVR (0xE000E018)`、`NVIC_ISER (0xE000E100)`。 |

---

## 3. 雙韌體深度對照：FW 1 (Zephyr RTOS) vs FW 2 (Bare-metal C)

兩套韌體共用**完全相同的協定標頭**（`firmware/src/protocol.h`）、**完全相同的預編譯 WebAssembly VM**（`firmware/src/vm_wasm.h`）以及**完全相同的 Wasm3 C 直譯器原始碼**（`submodules/wasm3/source/*.c`），但在底層硬體驅動與執行環境採取截然不同的架構：

| 比較維度 | FW 1：Zephyr RTOS v3.7 + Wasm3 (`firmware/`) | FW 2：Bare-metal C + Wasm3 (`firmware_baremetal/`) |
| :--- | :--- | :--- |
| **建置系統與產出** | `west build -b rpi_pico firmware -d build` ──► `build/zephyr/zephyr.uf2` / `zephyr.elf` | `cmake -B build_baremetal -S firmware_baremetal -G Ninja` ──► `build_baremetal/baremetal_wasm3.uf2` / `baremetal_wasm3.elf` |
| **Flash / RAM 佔用** | Flash: **`122,640 B`** / SRAM 靜態配置: **`156,280 B`**（含 `CONFIG_HEAP_MEM_POOL_SIZE=131072`） | Flash (`.text`+`.data`): **`88,200 B`** / SRAM (`.data`+`.bss`): **`14,012 B`** + `_sbrk` 動態增長 Heap（高達 ~240 KB 可用） |
| **開機流程 (Boot)** | Zephyr `rpi_pico` SoC 啟動碼 ──► `z_cstart` ──► DeviceTree 驅動初始化級別 (`PRE_KERNEL_1/2`, `POST_KERNEL`) ──► `main()` | `boot2_padded.S` (`0x10000000`) ──► `Reset_Handler` (`startup_rp2040.c`, 搬移 `.data`、清零 `.bss`) ──► `bm_platform_init()` 鎖定 125 MHz `PLL_SYS` ──► `main()` |
| **Wasm3 記憶體分配** | 編譯定義 `-Dd_m3UseCustomAllocator=0`？不：在 Zephyr 中使用 `CONFIG_COMMON_LIBC_MALLOC_ARENA_SIZE` / Picolibc `malloc` | 由 `startup_rp2040.c` 實作 Newlib/Picolibc 系統呼叫 `_sbrk(ptrdiff_t incr)`，指標從 `__HeapBase` 往 `__StackLimit` 線性推進 |
| **USB CDC-ACM 實作** | Zephyr USB Device Stack (`usb_dc_rpi_pico.c` + `cdc_acm.c`)，在 `firmware/src/main.c` 透過 `uart_irq_rx_ready` 與 `uart_fifo_fill` 收發 | `firmware_baremetal/src/rp2040_hw.c` 手寫完整 USB EP0 控制傳輸狀態機（處理 `GET_DESCRIPTOR`、`SET_ADDRESS`、`SET_CONFIGURATION`、CDC `SET_LINE_CODING` / `SET_CONTROL_LINE_STATE`）與 EP1 OUT / EP2 IN DPRAM 雙緩衝乒乓 (`DATA0/DATA1` PID toggle) |
| **I2C0 Master 驅動** | Zephyr `drivers/i2c/i2c_dw.c`（讀取 `IC_COMP_PARAM_1` 取得 16-entry FIFO 深度，透過 `k_sem` 等待中斷完成） | `rp2040_hw.c` 直接操作 `I2C0_TAR` / `I2C0_DATA_CMD`（`RESTART` bit 10、`STOP` bit 9、`READ` bit 8）並由 `I2C0_IRQ_Handler` (IRQ 23) 喚醒 `WFI` |
| **毫秒延遲 (`delay_ms`)** | `k_msleep(ms)`：釋放 CPU 給 Zephyr Idle Thread，由 Cortex-M0+ **24-bit SysTick (1 kHz)** 喚醒排程器 | `bm_delay_ms(ms)`：設定 `TIMER_ALARM0 = TIMER_TIMERAWL + ms * 1000`，進入 `while (!g_timer0_done) __asm("wfi");`，由 **IRQ 0** 精準喚醒 |
| **`CMD_PING` 識別字串** | `"ZEPHYR_WASM3_READY"` | `"BAREMETAL_WASM3_READY"` |

---

## 4. 兩個觀測 Web 應用程式的內部原理

### 4.1 Port `:8080` — 位元級 I2C0 數位邏輯分析儀 (`emulator/`)

`rp2040js` 原生的 `RPI2C` 外設是「位元組事件層級（Byte/Transaction-level callback）」模擬：`onStart()`、`onConnect(addr, write)`、`onWriteByte(val)`、`onReadByte()`、`onStop()`，本身並不會逐個奈秒翻轉 GPIO 腳位電位。為了提供真實硬體邏輯分析儀體驗，`emulator/src/i2c-bus-analyzer.ts` 實作了 **`I2CBusWithAnalyzer`**：

1. **硬體時脈同步**：直接讀取模擬器內部的虛擬時間計數器 `rp2040.clkSys`（奈秒精度），紀錄每個 I2C 事件發生的精確起始奈秒時間。
2. **100 kHz 位元級波形合成（Bit-level SCL/SDA Synthesis）**：
   - 標準模式 100 kHz 下，每個位元週期為 `10,000 ns (10 µs)`（SCL Low 5 µs、SCL High 4 µs、Setup/Hold 1 µs）。
   - 將 `START`、`(addr << 1) | rw` 的 MSB-first 8 個位元、Slave `ACK/NACK` 第 9 位元、每個資料 byte 的 8 個位元 + `ACK/NACK`、Repeated `START` 與 `STOP` 轉換成精確的 `{ tNs, scl, sda }` 電位轉態序列，同時產生協定解碼氣泡（Protocol Decode Annotations）。
3. **IEEE-1364 `.vcd` 標準波形輸出**：每次完成交易即同步寫入 `$timescale 1ns $end` 格式的 Value Change Dump (`i2c_capture.vcd`)，相容所有業界 EDA 波形檢視器。
4. **WebSocket 即時推播與韌體熱插拔**：`emulator/src/web-server.ts` 將 I2C 交易、Slave `0x42` 的 256-byte 暫存器快照、UART0 即時輸出與 USB 封包摘要透過 WebSocket 推播至前端 Canvas，並提供 `POST /api/switch-fw` 在不中斷 WebSocket 與 GDB TCP 連線的前提下重建 `Simulator` 切換 UF2 韌體。

### 4.2 Port `:8090` — 多視角 Host/FW 架構與通訊探索器 (`visualizer/`)

`visualizer/` 是一套零第三方前端框架依賴、純 ES Module 撰寫的互動式架構觀測站，核心由資料模型層與三個獨立渲染引擎構成：

1. **統一架構模型 (`visualizer/public/model.js`)**：
   - 定義全部 10 個硬體/軟體 Function Blocks（從 `WorkflowBytecodeCompiler`、`PicoUsbCdcClient`、`IPicoUsbTransport`、`RP2040 USB SIE & DPRAM`、`FW USB Stack`、`Clock & Scheduler`、`Wasm3 VM`、`FW I2C Driver`、`DW_apb_i2c0` 到 `Virtual Sensor 0x42`）與 9 條有向通訊鏈路。
   - 當使用者切換 4 種 `Host × FW` 組合時，動態替換每個方塊的實作標題、原始碼路徑、暫存器位址與封包動畫路徑。
   - `visualizer/server.mjs` 每秒輪詢 `:8080/api/state`（離線時優雅降級為內建 Replay 模式），一旦偵測到新的 USB 封包或 I2C 交易，立即在當前視角發射對應顏色的動態封包粒子。
2. **視角 `1` — 2D 電路方塊圖 (`visualizer/public/view2d.js`)**：
   - 高 DPI 2D Canvas 正交電路佈局，支援滑鼠拖曳平移、滾輪縮放、方塊懸停高亮、通訊鏈路方向箭頭與封包飛行插值動畫。
3. **視角 `2-1` — 3D WebGL 自由飛行 (`visualizer/public/view_webgl.js`)**：
   - 純手寫 WebGL 1.0 Vertex/Fragment Shaders（Lambertian 漫反射 + 邊緣高光）、4×4 透視與視角矩陣運算、程序化產生的 3D 晶片模組幾何體、浮動 HTML/Canvas 標籤投影，以及射線對 AABB 包圍盒碰撞檢測（Ray-AABB Picking），支援 `WASD + QE` 六自由度飛行與點擊選取。
4. **視角 `2-2` — 3D 德軍總部模式 (`visualizer/public/view_wolfenstein.js`)**：
   - 實作經典 *Wolfenstein 3D* **2D 網格 DDA（Digital Differential Analysis）光線投射演算法**：
     - 地圖為 `22 × 15` 格的晶片地堡（左區為 `.NET Host` 機房，經由 `x=5..6, y=6` 的 USB 走廊連接右側 `RP2040` 韌體控制室、Wasm3 機櫃與 I2C 感測器室）。
     - 畫面每一垂直像素欄（Column）發射一條射線，計算垂直於攝影機平面的魚眼校正距離（Perpendicular Wall Distance），並寫入 1D `zBuffer[x]`。
     - 每個 Function Block 皆透過離屏 Canvas 即時繪製 `256×256` 高細節工業機櫃材質貼圖（直接把當下選定的 C# / Zephyr / Bare-metal 模組名稱與關鍵暫存器印在 3D 牆面終端機上！）。
     - 匯流排上的動態資料封包則作為 **3D Billboard Sprites**，依據 `LINK_WAYPOINTS` 計算世界座標並對照 `zBuffer` 進行深度遮擋裁切，完美達成「走進晶片走廊裡看 USB 與 I2C 封包從身邊飛過」的沉浸式觀測體驗。
