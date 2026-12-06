# Step-by-Step 專案引導手冊（Guided Onboarding Tour）

這份手冊專門帶你**從零開始、一步一步親手操作並徹底搞懂** `pico_zephyr_wasm` 的每一個環節。不需要一次讀完幾萬行原始碼——只要跟著下面 **7 個循序漸進的實作步驟（Labs）** 走一遍，就能把 **C# 編譯器 -> USB 協定 -> RP2040 硬體模擬 -> Zephyr / Bare-metal 雙韌體 -> Wasm3 虛擬機 -> I2C 波形分析 -> 2D/3D 視覺化 -> VSCode F5 跨層除錯** 全部串起來。

---

## Step 0：3 分鐘建立心智模型（這個專案到底在做什麼？）

在敲任何指令前，先抓住整條資料鏈的核心概念：

```text
[1. C# Host (.NET 10)]
   讀取人類易讀的 JSON 流程 (read_reg / write_reg / delay_ms / if-else)
   ──► 編譯成固定每條 8 bytes 的精簡虛擬機指令 (Bytecode)
   ──► 包上 [0xA5, 0x5A] 表頭與 CRC16-CCITT 校驗碼
   ──► 透過 IPicoUsbTransport (Unix Socket 模擬線 或 libusb 真實 USB 線) 送出

[2. RP2040 微控制器 (由 rp2040js 在 Node.js 裡模擬 Cortex-M0+ 指令與硬體暫存器)]
   USB 硬體控制器 (0x50100000 DPRAM) 收到封包
   ──► 交給韌體層（可隨時切換 FW1: Zephyr RTOS  或  FW2: Bare-metal 無 OS）
   ──► 韌體把收到的 Bytecode 複製進 Wasm3 虛擬機的 64 KiB 線性記憶體 (0x0100 起)
   ──► 呼叫預先載入的 vm.wasm (1,138 bytes) 裡面的 run_program(0x0100, count)

[3. Wasm3 虛擬機與 I2C0 外設]
   vm.wasm 逐條解碼 8-byte 指令：
   • 遇到加減比較 / if-else (JZ / JMP) ──► 在 Wasm 沙箱內直接運算跳轉
   • 遇到 delay_ms ──► 呼叫韌體 C 函式睡眠 (Zephyr k_msleep 或 Bare-metal TIMER_ALARM0 + WFI)
   • 遇到 read_reg / write_reg ──► 呼叫韌體 I2C 驅動操作 RP2040 的 DW_apb_i2c0 (0x40044000)

[4. 兩個即時觀測 Web UI]
   • http://127.0.0.1:8080 (邏輯分析儀)：攔截 I2C0 匯流排，畫出奈秒級 SCL/SDA 數位波形、顯示 0x42 感測器 256 個暫存器即時數值、切換韌體、匯出 .vcd
   • http://127.0.0.1:8090 (多視角探索器)：用 2D 電路圖、WebGL 3D 自由飛行、德軍總部 3D 迷宮三種視角觀察整顆系統與飛行的封包
```

### 確認你的工作區建置工具已就緒

在專案根目錄 `/home/kk/ai_garbage/pico_zephyr_wasm` 執行以下單行檢查，確認四個構件都已編譯完成：

```bash
ls -lh \
  build/zephyr/zephyr.uf2 \
  build_baremetal/baremetal_wasm3.uf2 \
  emulator/dist/emulator/src/index.js \
  host/PicoWasmHost/bin/Debug/net10.0/PicoWasmHost.dll
```

> [!TIP]
> 若你日後修改了任何程式碼，想一次重新編譯 Wasm + Zephyr + Bare-metal + Emulator + .NET：
> - 在 VSCode 直接按 `Ctrl+Shift+B`（執行預設建置任務 `build-all`），或依序執行各子系統建置指令（詳見下文各節）。

---

## Step 1：啟動 RP2040 模擬器與 `:8080` 數位邏輯分析儀

打開 **終端機 1（Terminal 1）**，啟動 `rp2040js` 模擬器並載入 **FW 1（Zephyr RTOS v3.7 + Wasm3）**：

```bash
node --enable-source-maps emulator/dist/emulator/src/index.js --fw zephyr
```

### 你會在終端機看到什麼？

```text
[emulator] [zephyr] Loaded 122880 bytes from .../build/zephyr/zephyr.uf2
[emulator] Web UI Logic Analyzer listening on http://127.0.0.1:8080
[emulator] USB CDC Unix Socket bridged at /tmp/pico_usb_cdc.sock
[emulator] GDB TCP Server listening on 127.0.0.1:3333
*** Booting Zephyr OS build v3.7.0 ***
[main] Initializing Wasm3 VM...
[wasm3] Interpreter VM initialized (1138 bytes Wasm bytecode)
[emulator] [zephyr] USB CDC-ACM enumerated & ready
```

### 這短短幾行背後發生了什麼事？（對照原始碼）

1. **`emulator/src/index.ts`（第 148–200 行）**：
   - 建立 `Simulator` 與 `RP2040` 實例，載入官方 `bootromB1` 到 `0x00000000`。
   - 解析 `build/zephyr/zephyr.uf2` 的每個 512-byte UF2 區塊，寫入模擬器的 16 MB XIP Flash（對應實體位址 `0x10000000` 起）。
   - 在 `mcu.i2c[0]` 掛上 `I2CBusWithAnalyzer` 與位址為 **`0x42`** 的虛擬感測器 `VirtualI2CRegisterDevice`。
   - 將 `PC` 設為 `0x10000000`，開始執行 Cortex-M0+ Thumb 指令。
2. **Zephyr 開機與 Wasm3 初始化（`firmware/src/main.c` + `firmware/src/wasm_engine.c`）**：
   - Zephyr 完成時脈、SysTick（1 kHz）、`i2c0`（100 kHz）與 `usb_dc_rpi_pico` 初始化。
   - `wasm_engine_init()` 建立 8 KiB stack 的 Wasm3 runtime，載入內嵌在 C 陣列 `g_vm_wasm[]`（`firmware/src/vm_wasm.h`，共 `1,138 bytes`）的 WebAssembly 模組，並將 4 個 C 函式（`host_i2c_write_reg`、`host_i2c_read_reg`、`host_delay_ms`、`host_emit_trace`）綁進 Wasm 的 `"env"` import 命名空間。
3. **打開瀏覽器觀察 `:8080`**：
   - 用瀏覽器開啟 `http://127.0.0.1:8080`。
   - 右側 **Virtual I2C Slave (`0x42`) Register Map** 已經顯示出廠預設值：
     - `Reg 0x00 (WHO_AM_I) = 0xA5`
     - `Reg 0x01 (STATUS)   = 0x01`（bit 0 = Data Ready）
     - `Reg 0x10 (CTRL_CFG) = 0x00`
     - `Reg 0x20 (TEMP_MSB) = 0x19`（十進位 25°C）

---

## Step 2：用 `.NET 10` 下發 JSON 控制流程，逐行看懂編譯與 I2C 波形

保持終端機 1 執行中，打開 **終端機 2（Terminal 2）**，執行 `.NET 10` Host 預設感測器流程：

```bash
dotnet run --project host/PicoWasmHost/PicoWasmHost.csproj -- \
  --transport socket \
  --workflow host/PicoWasmHost/workflows/demo_sensor_flow.json
```

### 一步一步對照輸出結果

#### 1. 觀察 C# 編譯出的 8-Byte 指令反組譯
先看輸入檔 `host/PicoWasmHost/workflows/demo_sensor_flow.json` 做了什麼邏輯：
1. 讀 `0x42` 的 `0x00 (WHO_AM_I)` 存入變數 `who_am_i`，並 `emit(tag=1)`。
2. **`if (who_am_i == 0xA5)`**：
   - **成立（Then 分支）**：
     - 寫入 `CTRL_CFG (0x10) = 0x81`（觸發感測器轉換：虛擬感測器會自動把 `STATUS[0x01]` 設為 `0x03`，並產生測量資料 `DATA_H[0x22]=0x78`）
     - **`delay_ms: 10`**（讓韌體休眠 10 毫秒等待感測器）
     - 讀回 `CTRL_CFG (0x10)` 與 `STATUS (0x01)`
     - **巢狀 `if (status bit_set 0x02)`**：
       - 若成立：讀取 `DATA_H (0x22)` 作為 `result`（`0x78 = 120`），寫入 `OUT_BUF (0x30)`，回傳 `result`！
       - 若不成立：回傳錯誤碼 `-2`。
   - **不成立（Else 分支）**：寫入錯誤暫存器 `0x3F = 0xEE` 並回傳 `-1`。

`WorkflowBytecodeCompiler.cs` 將這份巢狀 JSON 攤平並回填跳轉位址（PC Backpatching），產生 **21 條指令（168 bytes）**：

```text
  [00] READ_REG  R0 <= i2c=0x42, reg=0x00       # R0 (who_am_i) = 0xA5
  [01] EMIT      tag=1, R0                      # 回報 trace: tag=1, val=0xA5
  [02] ALU       R63 <= R0 Eq 0xA5              # R63 = (R0 == 0xA5) -> 1
  [03] JZ        if R63 == 0 -> PC 18           # 若不等於 0xA5 跳去 Else (PC 18)
  [04] WRITE_REG i2c=0x42, reg=0x10, val=0x81   # 寫入 CTRL_CFG = 0x81
  [05] DELAY_MS  10 ms                          # 呼叫 k_msleep(10)
  [06] READ_REG  R1 <= i2c=0x42, reg=0x10       # 讀回 CTRL_CFG
  [07] READ_REG  R2 <= i2c=0x42, reg=0x01       # 讀回 STATUS
  [08] EMIT      tag=2, R2                      # 回報 trace: tag=2
  [09] ALU       R63 <= R2 And 0x2              # 檢查 bit 1 是否為 1
  [10] JZ        if R63 == 0 -> PC 16           # 若未就緒跳去內層 Else (PC 16)
  ...
```

#### 2. 觀察 USB 握手與執行回傳值
終端機 2 會印出：
- **`PING -> PONG: ZEPHYR_WASM3_READY`**（證明是 Zephyr 韌體在回應）
- **`VM Status: 0, Return Value: 120 (0x78)`**
- **4 筆 Trace Events**（記錄每個 `emit` 指令發生時的 `PC`、`tag` 與暫存器值）
- **7 筆 I2C0 Bus Summary**（每筆讀寫耗時約 `266 ~ 360 µs`，且第 2 筆與第 3 筆交易的時間戳記之間正好相差 **`~10.5 ms`**，對應 `DELAY_MS 10`！）

#### 3. 回到 `:8080` 網頁看真實數位波形
切回瀏覽器 `http://127.0.0.1:8080`：
- 畫布上出現了完整的 **SCL（黃色時脈線）** 與 **SDA（藍色資料線）** 數位方波。
- 用**滑鼠滾輪放大（Zoom In）**並**按住左鍵左右拖曳（Pan）**：你可以清楚看到：
  - `START` 條件（SCL 為 High 時 SDA 由 High 拉到 Low）
  - 7-bit 位址 `0x42` + R/W bit + 第 9 個 clock 的 `ACK (SDA=0)`
  - 寫入暫存器位址與資料位元組，最後是 `STOP` 條件（SCL 為 High 時 SDA 由 Low 拉回 High）。
- 右側 `0x42` 暫存器矩陣中，被寫入過的 `0x10` 與 `0x30` 會高亮標示最新數值。

#### 4. 試跑另一支「故意走進 Else 錯誤分支」的流程
在終端機 2 執行 `demo_error_branch.json`（它預期 `WHO_AM_I` 是 `0x99`，但實際讀到 `0xA5`，因此會走 `else` 分支）：

```bash
dotnet run --project host/PicoWasmHost/PicoWasmHost.csproj -- \
  --transport socket \
  --workflow host/PicoWasmHost/workflows/demo_error_branch.json
```

你會看到 `Return Value: 225 (0xE1)`，且 `:8080` 裡的錯誤碼暫存器被寫入——驗證 Wasm3 內的 `ALU + JZ + JMP` 條件分支運作完全正確。

---

## Step 3：啟動 `:8090` 多視角架構探索器（2D / WebGL 3D / 德軍總部 3D）

打開 **終端機 3（Terminal 3）**，啟動獨立架構視覺化 Web App：

```bash
node visualizer/server.mjs --port 8090
```

用瀏覽器開啟 `http://127.0.0.1:8090`，依序體驗三個視角與四種架構組合：

### 1. 切換頂部控制列的 4 種 `Host × Firmware` 組合
頂部下拉選單可以切換：
- **Host Transport**：`UnixSocketUsbTransport (模擬)` vs `LibUsbBulkTransport (libusb-1.0 P/Invoke)`
- **RP2040 Firmware**：`FW 1: Zephyr RTOS v3.7 + Wasm3` vs `FW 2: Bare-metal C + Wasm3`

每次切換時，請觀察右側 **Block Inspector 面板** 與圖上的方塊名稱、檔案路徑、硬體暫存器位址（例如切到 `Bare-metal` 時，排程器方塊會從 `Zephyr Kernel + SysTick (k_msleep)` 變成 `125 MHz PLL_SYS + 1 MHz TIMER_ALARM0 + WFI`；USB 堆疊會從 `usb_dc_rpi_pico + cdc_acm` 變成 `USBCTRL IRQ 5 + DPRAM 0x50100000`）。

### 2. 切換三種觀察視角
1. **`1. 2D Block Diagram`**：
   - 清楚呈現 Host Domain、RP2040 Firmware Domain 與 Emulated Silicon Domain 三大區塊與 9 條通訊匯流排。
   - 點擊任意方塊（例如 `Wasm3 Interpreter Engine`），右側會列出它的真實原始碼檔案、內部子模組、MMIO 暫存器與關鍵函式簽章。
2. **`2-1. 3D WebGL Free-Fly`**：
   - 原生 WebGL 3D 晶片實驗室視角。
   - **操作方式**：按住滑鼠左鍵拖曳旋轉視角、滾輪縮放、鍵盤 **`W / A / S / D`** 前後左右移動、**`E / Q`** 上升下降、點擊 3D 晶片模組可直接選取檢視細節。
3. **`2-2. 3D Wolfenstein Raycaster（德軍總部模式）`**：
   - 致敬 1992 年 *Wolfenstein 3D* 的純軟渲染 **DDA 光線投射（Digital Differential Analysis Raycasting）** 視角！
   - 你出生在 `.NET Host` 機房，穿過中間發光的 **USB 隧道走廊**，就能走進 RP2040 晶片內部的 **Zephyr/Bare-metal 控制室**、**Wasm3 VM 機櫃**與 **I2C 感測器密室**。
   - **操作方式**：**`W / S`** 前進後退、**`A / D`** 左右平移、**`← / →`**（或滑鼠拖曳）轉頭、右上角有即時 **2D 小地圖雷達（Minimap）**，準星對準牆上機櫃面板並按 **`Space` 或滑鼠點擊**，就能把該硬體模組載入右側詳情面板！
   - **即時封包動畫**：當你在終端機 2 再跑一次 `dotnet run ...`（或按頂部的 `Replay Flow` 按鈕），在 2D、WebGL 3D 與德軍總部走廊裡都能親眼看到發光的資料封包球沿著匯流排飛行！

---

## Step 4：執行期熱切換（Hot-Swap）Zephyr 與 Bare-metal 韌體

不需要關掉任何視窗！我們現在直接把模擬器裡的 RP2040 從 **Zephyr RTOS** 切換成 **無作業系統的 Bare-metal C + Wasm3**。

### 方法 A：從 `:8080` 網頁一鍵切換
在 `http://127.0.0.1:8080` 頂部工具列找到韌體切換按鈕，點擊 **`FW2: Bare-metal + Wasm3`**。

### 方法 B：用指令呼叫 REST API 切換
或者在終端機 2 執行：

```bash
curl -s -X POST http://127.0.0.1:8080/api/switch-fw \
  -H 'Content-Type: application/json' \
  -d '{"flavor":"baremetal"}' && echo
```

### 觀察切換瞬間發生了什麼
看一眼 **終端機 1（模擬器）** 的輸出：
```text
[emulator] [baremetal] Loaded 102400 bytes from .../build_baremetal/baremetal_wasm3.uf2
[bm-boot] RP2040 Bare-metal + Wasm3 booting (clk_sys = 125 MHz)...
[bm-wasm3] Bare-metal Wasm3 VM initialized (1138 bytes Wasm)
[emulator] [baremetal] USB CDC-ACM enumerated & ready
```

現在在終端機 2 **用完全一模一樣的 `.NET` 指令**再送一次流程：

```bash
dotnet run --project host/PicoWasmHost/PicoWasmHost.csproj -- \
  --transport socket \
  --workflow host/PicoWasmHost/workflows/demo_sensor_flow.json
```

你會看到：
1. **`PING -> PONG: BAREMETAL_WASM3_READY`**（現在回應你的是純裸機韌體！）
2. **`VM Status: 0, Return Value: 120 (0x78)`**（同樣的 `vm.wasm` 與同樣的 JSON 流程，在零 RTOS 的裸機驅動上跑出分毫不差的結果與 100 kHz I2C 波形！）
3. 想切回 Zephyr？隨時在 `:8080` 點回 `FW1: Zephyr + Wasm3` 或 POST `{"flavor":"zephyr"}` 即可。

---

## Step 5：用 VSCode 按下 `F5` 跨四層單步追蹤（C# -> TS -> ARM C -> I2C）

先把剛才手動開的終端機程序按 `Ctrl+C` 停掉（避免佔用 `:8080` / `:8090` / `:3333` 埠），接著體驗這個專案最強大的開發功能：**一鍵 `F5` 同時掛上四個 Debugger**。

1. 用 VSCode 開啟專案根目錄 `/home/kk/ai_garbage/pico_zephyr_wasm`。
2. 在以下 **3 個不同語言的檔案** 各點一下左邊行號設一個紅點（Breakpoint）：
   - **斷點 1（C# Host 發送端）**：打開 `host/PicoWasmHost/Transport/PicoUsbCdcClient.cs` 第 **45** 行（`await SendFrameAsync(CmdExecFlow, seq, bytecode, ct);`）。
   - **斷點 2（RP2040 C 韌體 Wasm3 Host 綁定函式）**：打開 `firmware/src/wasm_engine.c` 第 **33** 行（`int rc = i2c_write(g_i2c_dev, buf, sizeof(buf), ...);`）。
   - **斷點 3（TypeScript 硬體模擬器 I2C 外設）**：打開 `submodules/rp2040js/src/peripherals/i2c.ts` 第 **488** 行（`this.txFIFO.push(value);`）。
3. 點擊左側 **Run and Debug（`Ctrl+Shift+D`）**，在頂部下拉選單選擇：
   **`F5 Full Stack [FW1: Zephyr + Wasm3] (Emulator + GDB + Visualizer + .NET)`**
4. 按下 **`F5`**：
   - VSCode 會先自動執行 `build-all`、啟動 Emulator（`:8080` + GDB Server `:3333`）、等 `:3333` 就緒後掛上 `arm-zephyr-eabi-gdb`、啟動 `:8090` Visualizer、等 USB CDC 枚舉完成後啟動 `.NET` Host！
   - **第一站停在 C#（`PicoUsbCdcClient.cs`）**：你可以檢查 `bytecode` 陣列的 168 bytes 內容，按 `F5` 繼續。
   - **第二站停在 ARM Cortex-M0+ C 韌體（`wasm_engine.c`）**：此時 GDB 透過 `127.0.0.1:3333` 把模擬的 RP2040 CPU 暫停在 Flash 位址 `0x1000xxxx`！打開 Call Stack 面板，你能親眼看到呼叫堆疊從 `main` -> `wasm_engine_execute` -> `m3_CallV` -> Wasm3 直譯迴圈 -> `host_i2c_write_reg`，也能查看 `addr=0x42, reg=0x10, val=0x81`！按 `F5` 繼續。
   - **第三站停在 TypeScript 硬體外設（`i2c.ts`）**：當 C 韌體的 `i2c_dw.c` 驅動往 MMIO 位址 `0x40044010 (IC_DATA_CMD)` 寫入 32-bit 命令字的瞬間，Node.js V8 Inspector 立刻攔截在 `RPI2C.writeUint32`！

> [!IMPORTANT]
> 為什麼 VSCode 裡有 4 個除錯目標，卻**只有 1 個 GDB Server**？完整原理解析請看 **[05_VSCODE_DEBUG_AND_GDB_GUIDE.md](./05_VSCODE_DEBUG_AND_GDB_GUIDE.md)**。

---

## Step 6：親手寫一支自訂 JSON 流程並匯出 `.vcd` 波形檔

最後一步，試著自己設計一支全新的感測器控制腳本！

1. 建立檔案 `host/PicoWasmHost/workflows/my_first_flow.json`：

```json
{
  "name": "custom_temp_threshold_check",
  "description": "Read temperature register 0x20 (default 25C = 0x19), convert to Fahrenheit-like scaled value, and set alarm register 0x31",
  "steps": [
    { "op": "read_reg", "addr": "0x42", "reg": "0x20", "save_as": "temp_c" },
    { "op": "emit", "tag": 10, "var": "temp_c" },
    { "op": "compute", "target": "adjusted", "lhs": "temp_c", "alu": "add", "rhs": 15 },
    {
      "op": "if",
      "condition": { "lhs": "adjusted", "cmp": ">=", "rhs": 40 },
      "then": [
        { "op": "write_reg", "addr": "0x42", "reg": "0x31", "value": "0xFF" },
        { "op": "delay_ms", "ms": 5 },
        { "op": "return", "var": "adjusted" }
      ],
      "else": [
        { "op": "write_reg", "addr": "0x42", "reg": "0x31", "value": "0x00" },
        { "op": "return", "value": 0 }
      ]
    }
  ]
}
```

2. 啟動模擬器後，執行你的新流程：

```bash
dotnet run --project host/PicoWasmHost/PicoWasmHost.csproj -- \
  --transport socket \
  --workflow host/PicoWasmHost/workflows/my_first_flow.json
```

3. 預期結果：
   - `temp_c` 讀到 `25 (0x19)`，`adjusted = 25 + 15 = 40`。
   - 條件 `adjusted >= 40` 為真，寫入 `Reg 0x31 = 0xFF`，延遲 `5 ms`，最終回傳 **`Return Value: 40 (0x28)`**！
4. 匯出標準數位邏輯波形檔（IEEE-1364 VCD）：
   - 在 `http://127.0.0.1:8080` 點擊 **`Export .VCD`**（或直接檢視根目錄自動更新的 `i2c_capture.vcd`），即可用 GTKWave / PulseView / Surfer 開啟分析 `1 ns` 解析度的 `scl` 與 `sda` 訊號。

---

## 下一步深入閱讀

完成以上 6 個實作步驟後，你已經掌握整個系統的運作脈絡。接下來請依興趣深入查閱各專題規格書：

1. 想看懂記憶體配置、Zephyr vs Bare-metal 架構細節與 3D 光線投射實作 ──► **[02_SYSTEM_ARCHITECTURE.md](./02_SYSTEM_ARCHITECTURE.md)**
2. 想查閱每個 Byte 的協定格式、`libusb` P/Invoke 與 Wasm3 全部 Opcode ──► **[03_PROTOCOL_TRANSPORT_AND_WASM_ISA.md](./03_PROTOCOL_TRANSPORT_AND_WASM_ISA.md)**
3. 想知道為什麼 `rp2040js` 原本跑不動 Zephyr 與 GDB 斷點、改了哪 4 個檔案 ──► **[04_SUBMODULE_MODIFICATIONS.md](./04_SUBMODULE_MODIFICATIONS.md)**
4. 想深入了解 VSCode `F5` 多目標設定與單一 GDB Server 機制 ──► **[05_VSCODE_DEBUG_AND_GDB_GUIDE.md](./05_VSCODE_DEBUG_AND_GDB_GUIDE.md)**
