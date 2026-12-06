# RP2040js + Dual Firmware (Zephyr / Bare-metal) + Wasm3 + .NET 10 + 2D/3D Visualizer

完整技術文件、循序漸進實作引導手冊（Guided Tour）與向量架構圖已全數整理收納於 **[`docs/`](./docs/README.md)** 資料夾：

## 文件目錄（`docs/`）

- **[docs/README.md](./docs/README.md)** — 文件總目錄、閱讀地圖與專案結構總覽
- **[docs/01_GUIDED_TOUR.md](./docs/01_GUIDED_TOUR.md)** — **Step-by-Step 引導手冊**（從零帶你一步一步啟動模擬器、送出 `.NET` 流程、看 `:8080` I2C 波形、漫遊 `:8090` 2D / WebGL 3D / 德軍總部 3D、熱切換雙韌體、VSCode `F5` 跨四層下斷點與自訂 JSON 腳本）
- **[docs/02_SYSTEM_ARCHITECTURE.md](./docs/02_SYSTEM_ARCHITECTURE.md)** — 4 種 `Host × Firmware` 組合、RP2040 記憶體映射、Zephyr vs Bare-metal 對照、`:8080` 邏輯分析儀與 `:8090` 2D/WebGL/Wolfenstein 渲染引擎解析
- **[docs/03_PROTOCOL_TRANSPORT_AND_WASM_ISA.md](./docs/03_PROTOCOL_TRANSPORT_AND_WASM_ISA.md)** — `IPicoUsbTransport`（UnixSocket / `libusb-1.0`）、CRC16-CCITT 二進位訊框與 Wasm3 8-byte 虛擬機指令集（ISA）完整規格
- **[docs/04_SUBMODULE_MODIFICATIONS.md](./docs/04_SUBMODULE_MODIFICATIONS.md)** — Git Submodules 修改清單與硬體規格原因逐行剖析（`zephyr` / `wasm3` 零修改；`rp2040js` 4 處修補）
- **[docs/05_VSCODE_DEBUG_AND_GDB_GUIDE.md](./docs/05_VSCODE_DEBUG_AND_GDB_GUIDE.md)** — VSCode `F5` 全棧除錯指南與單一 GDB Server (`127.0.0.1:3333`) 架構解析
- **[docs/architecture.svg](./docs/architecture.svg)** — 全系統架構向量圖
- **[docs/dataflow_packet_vm_i2c.svg](./docs/dataflow_packet_vm_i2c.svg)** — 端到端封包 ──► Wasm3 線性記憶體 ──► I2C 數位波形生命週期圖

---

## 快速啟動（Quick Start）

初次 `git clone` 下來後，執行一鍵安裝與建置腳本（自動初始化 submodules、套用 `patches/rp2040js.patch`、安裝 `.venv`/Zephyr SDK 與編譯所有目標）：

```bash
./scripts/setup.sh
```

建置完成後，分別啟動模擬器、視覺化器與 `.NET` Host：

```bash
# 1. 啟動 RP2040js 模擬器 + :8080 I2C 邏輯分析儀 + :3333 GDB Server（--fw zephyr 或 --fw baremetal）
node --enable-source-maps emulator/dist/emulator/src/index.js --fw zephyr

# 2. 啟動 :8090 多視角架構探索器（1. 2D / 2-1. WebGL 3D / 2-2. 德軍總部 Wolfenstein 3D）
node visualizer/server.mjs --port 8090

# 3. 執行 .NET 10 Host 下發流程（--transport socket 或 --transport libusb）
dotnet run --project host/PicoWasmHost/PicoWasmHost.csproj -- --transport socket
```
