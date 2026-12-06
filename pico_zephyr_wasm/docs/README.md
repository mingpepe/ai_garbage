# `pico_zephyr_wasm` 技術文件總覽（Documentation Hub）

本資料夾集中整理整個 **RP2040js + 雙韌體（Zephyr RTOS v3.7 / Bare-metal C）+ Wasm3 + .NET 10 Host + 2D/3D 多視角架構探索器** 專案的所有設計文件、循序漸進引導手冊、位元級協定規格、Submodule 修改剖析與 VSCode `F5` 多目標除錯指南。

---

## 1. 文件閱讀地圖（建議閱讀順序）

| 編號 | 文件名稱 | 適合對象 / 內容重點 |
| :--- | :--- | :--- |
| **入門首選** | **[01_GUIDED_TOUR.md](./01_GUIDED_TOUR.md)** | **Step-by-Step 實作引導手冊**：從認識目錄開始，帶你一步一步啟動模擬器、送出第一筆 `.NET` 流程、看懂 `:8080` I2C 波形、走進 `:8090` 德軍總部 3D 晶片地堡、熱切換韌體、在 VSCode 按 `F5` 跨四層單步追蹤，最後親手寫一支自訂 JSON 流程。 |
| **全域架構** | **[02_SYSTEM_ARCHITECTURE.md](./02_SYSTEM_ARCHITECTURE.md)** | **系統架構深度解析**：涵蓋 4 種 `Host × Firmware` 組合、RP2040 實體記憶體映射（Bootrom / XIP Flash / SRAM / APB / USB DPRAM / PPB）、Zephyr vs Bare-metal 雙韌體逐項對照，以及 `:8080` 邏輯分析儀與 `:8090`（2D / WebGL 3D / Wolfenstein DDA 光線投射）內部渲染機制。 |
| **協定與 VM** | **[03_PROTOCOL_TRANSPORT_AND_WASM_ISA.md](./03_PROTOCOL_TRANSPORT_AND_WASM_ISA.md)** | **通訊協定、`IPicoUsbTransport` 與 Wasm3 指令集規格書**：詳列 `UnixSocketUsbTransport` 與 `LibUsbBulkTransport`（`libusb-1.0.so.0` P/Invoke）、`[0xA5, 0x5A]` 二進位封包與 `CRC16-CCITT` 數學原理、`vm.wat` 64 KiB 線性記憶體配置、全部 10 個 8-byte VM Opcode 編碼表、`if/else` 回填（Backpatching）編譯範例與 `m3_LinkRawFunction` C ABI。 |
| **底層修補** | **[04_SUBMODULE_MODIFICATIONS.md](./04_SUBMODULE_MODIFICATIONS.md)** | **Git Submodules 修改清單與硬體規格原因剖析**：完整列出 3 個 Submodule 的變動狀態（`zephyr` 與 `wasm3` 零修改；`rp2040js` 修改 4 個檔案：`ppb.ts`、`i2c.ts`、`cdc.ts`、`gdb-server.ts`），逐行對照 ARMv6-M / Synopsys DW_apb_i2c / USB CDC 1.2 / GDB RSP 規格說明不改會發生什麼 Bug 以及修補原理。 |
| **除錯指南** | **[05_VSCODE_DEBUG_AND_GDB_GUIDE.md](./05_VSCODE_DEBUG_AND_GDB_GUIDE.md)** | **VSCode `F5` 全棧除錯與 GDB Server 完全解析**：解答「一共有幾個 GDB Server？」（答案：**只有 1 個** `127.0.0.1:3333`），釐清 V8 Inspector（`pwa-node`）、GDB RSP（`cppdbg`）與 CoreCLR `vsdbg`（`coreclr`）三種除錯協定的協同機制、`HotSwapGDBTarget` 熱切換不斷線設計，以及跨語言斷點清單。 |

---

## 2. 架構圖檔（SVG 向量圖）

1. **[architecture.svg](./architecture.svg)** — 全系統架構總圖（涵蓋 `.NET 10` 雙 Transport、`rp2040js` 周邊硬體、Zephyr / Bare-metal 雙韌體、`:8080` 邏輯分析儀、`:8090` 2D/3D 探索器與 VSCode `F5` 除錯拓撲）。
2. **[dataflow_packet_vm_i2c.svg](./dataflow_packet_vm_i2c.svg)** — 端到端資料與訊號生命週期圖（追蹤單筆 `write_reg` 從 JSON 步驟 -> 8-byte 指令 -> CRC16-CCITT USB Frame -> Wasm3 64 KiB Linear Memory -> `DW_apb_i2c0` -> `SCL`/`SDA` 9-bit 波形）。

![Full System Architecture](./architecture.svg)

![End-to-End Byte & Signal Lifecycle](./dataflow_packet_vm_i2c.svg)

---

## 3. 專案目錄全景結構

```text
pico_zephyr_wasm/
├── docs/                                # [本資料夾] 完整技術文件、引導手冊與 SVG 架構圖
│   ├── README.md                        # 文件總目錄與閱讀地圖
│   ├── 01_GUIDED_TOUR.md                # Step-by-Step 循序漸進實作引導手冊
│   ├── 02_SYSTEM_ARCHITECTURE.md        # 系統架構、記憶體映射、雙韌體與 2D/3D 視覺化深度解析
│   ├── 03_PROTOCOL_TRANSPORT_AND_WASM_ISA.md # USB 二進位協定、libusb/Socket 與 Wasm3 VM ISA
│   ├── 04_SUBMODULE_MODIFICATIONS.md    # Submodule 修改逐行剖析（rp2040js 4 處硬體/GDB 修補）
│   ├── 05_VSCODE_DEBUG_AND_GDB_GUIDE.md # VSCode F5 多目標除錯與單一 GDB Server 架構指南
│   ├── architecture.svg                 # 全系統架構 SVG 圖
│   └── dataflow_packet_vm_i2c.svg       # 端到端封包 -> Wasm3 -> I2C 波形生命週期 SVG 圖
├── host/PicoWasmHost/                   # .NET 10 Console App（JSON 編譯器 + IPicoUsbTransport）
│   ├── Compiler/WorkflowBytecodeCompiler.cs
│   ├── Models/WorkflowAst.cs
│   ├── Transport/                       # IPicoUsbTransport, UnixSocketUsbTransport, LibUsbBulkTransport, PicoUsbCdcClient
│   ├── workflows/                       # demo_sensor_flow.json, demo_error_branch.json
│   └── Program.cs
├── firmware/                            # [FW 1] Zephyr RTOS v3.7 + Wasm3 韌體專案
│   ├── boards/rpi_pico.overlay          # 啟用 cdc_acm_uart0 與 i2c0 (GP4/GP5, 100kHz)
│   ├── wasm/                            # vm.wat 原始碼、build_wasm.mjs 與 vm.wasm (1,138 B)
│   ├── src/                             # main.c, wasm_engine.c, wasm_engine.h, vm_wasm.h, protocol.h
│   ├── CMakeLists.txt
│   └── prj.conf
├── firmware_baremetal/                  # [FW 2] Bare-metal 無作業系統 + Wasm3 韌體專案
│   ├── src/                             # boot2_padded.S, startup_rp2040.c, rp2040_hw.c/.h, main.c
│   ├── rp2040_baremetal.ld              # XIP Flash (0x10000000) + SRAM (0x20000000) 連結腳本
│   └── CMakeLists.txt
├── emulator/                            # Node.js TypeScript RP2040 模擬器 + :8080 Web 邏輯分析儀 + :3333 GDB
│   ├── src/                             # index.ts, i2c-bus-analyzer.ts, virtual-i2c-device.ts, web-server.ts
│   └── public/index.html                # :8080 邏輯分析儀與韌體熱切換前端
├── visualizer/                          # :8090 獨立 Web App（2D 電路圖 / WebGL 3D / 德軍總部 3D）
│   ├── server.mjs                       # HTTP 伺服器 + /api/live 遙測代理
│   └── public/                          # model.js, view2d.js, view_webgl.js, view_wolfenstein.js, app.js
├── submodules/                          # Git Submodules
│   ├── rp2040js/                        # Raspberry Pi Pico 週期/指令級模擬器（含 4 個精準硬體修補）
│   ├── zephyr/                          # Zephyr RTOS v3.7-branch（零修改）
│   └── wasm3/                           # Wasm3 WebAssembly C 直譯器（零修改）
└── .vscode/                             # VSCode F5 複合除錯設定（launch.json, tasks.json, c_cpp_properties.json）
```
