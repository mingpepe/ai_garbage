# VSCode `F5` 全棧除錯與 GDB Server 架構指南

本文件完整說明如何使用 VSCode 一鍵按下 **`F5`** 同時建置並對 **C# (`.NET 10`)、TypeScript (`emulator/` + `rp2040js` + `visualizer/`)、以及 ARM Cortex-M0+ C 韌體（Zephyr 或 Bare-metal + Wasm3）** 進行源碼級單步除錯，並徹底解答 **「整個系統一共有幾個 GDB Server？」**。

---

## 1. 核心問題解答：整個系統一共有幾個 GDB Server？

> [!IMPORTANT]
> **答案：整個系統自始至終「只有 1 個 GDB Server」（監聽於 `127.0.0.1:3333`）。**

當你在 VSCode 按下 `F5` 啟動 Full Stack 複合組態時，VSCode 的 Call Stack 面板會同時出現 **4 個活躍的 Debug Sessions**，但它們分別走 **3 種完全不同的除錯協定**——只有對準 RP2040 ARM Cortex-M0+ CPU 的那一個連線才是 GDB Remote Serial Protocol (RSP)：

```text
┌──────────────────────────────────────────────────────────────────────────────────────┐
│                               VSCode IDE (Run & Debug)                               │
├──────────────────────────┬─────────────────────────────┬─────────────────────────────┤
│ 協定 1: V8 Inspector     │ 協定 2: GDB RSP (TCP :3333) │ 協定 3: .NET CoreCLR vsdbg  │
│ Debug Adapter: pwa-node  │ Debug Adapter: cppdbg       │ Debug Adapter: coreclr      │
└─────┬──────────────┬─────┴──────────────┬──────────────┴──────────────┬──────────────┘
      │              │                    │                             │
      ▼              ▼                    ▼ (GDB Client)                ▼
 [Session 1A/1B] [Session 4]      arm-zephyr-eabi-gdb            [Session 3A/3B]
  emulator/       visualizer/     載入 zephyr.elf 或             PicoWasmHost.dll
  + rp2040js      server.mjs      baremetal_wasm3.elf            (C# 編譯器 & USB 封包)
  (:8080 Web)     (:8090 Web)             │
      │                                   │ TCP 127.0.0.1:3333
      │           ┌───────────────────────┘
      ▼           ▼
┌────────────────────────────────────────────────────────┐
│ 唯一 1 個 GDB Server: GDBTCPServer (127.0.0.1:3333)    │
│ 位於 emulator Node.js 程序內，透過 HotSwapGDBTarget     │
│ 控制模擬的 RP2040 Cortex-M0+ 暫存器與 Flash/SRAM 斷點   │
└────────────────────────────────────────────────────────┘
```

### 四個 VSCode Debug Sessions 的協定對照表

| VSCode 組態名稱 | `launch.json` `type` | 底層除錯引擎 / 協定 | 是否為 GDB Server？ | 可下斷點的原始碼範圍 |
| :--- | :--- | :--- | :---: | :--- |
| `1A` / `1B. Emulator` | `pwa-node` | Node.js **V8 Inspector Protocol** (WebSocket) | **否** | `emulator/src/*.ts`、`submodules/rp2040js/src/**/*.ts`（透過 `--enable-source-maps` 對映回 `.ts`） |
| `2A` / `2B. Firmware GDB` | `cppdbg` | 啟動 **`arm-zephyr-eabi-gdb` 作為 Client**，連線至 **`127.0.0.1:3333`** | **連線至唯一的那 1 個 GDB Server** | `firmware/src/*.c`、`firmware_baremetal/src/*.c`、`submodules/wasm3/source/*.c`、`submodules/zephyr/**/*.c` |
| `3A` / `3B. .NET Host` | `coreclr` | Microsoft **`vsdbg`** (.NET Core Debugger) | **否** | `host/PicoWasmHost/**/*.cs` |
| `4. Architecture Visualizer` | `pwa-node` | Node.js **V8 Inspector Protocol** (WebSocket) | **否** | `visualizer/server.mjs` |

> **補充說明：`pwa-node` 是什麼？**
> `pwa-node` 是 VSCode 內建新一代 JavaScript/TypeScript 除錯器（`js-debug`）的設定名稱（歷史命名源自早期支援 Progressive Web App 與 Node 共用引擎，現已是官方標準 Node.js debugger）。它負責解析 TypeScript Source Maps，讓你直接在 `.ts` 原始碼上下斷點。

---

## 2. `HotSwapGDBTarget`：為什麼韌體熱切換時 GDB Server 不會斷線？

在 `emulator/src/index.ts`（第 108–122 行與第 203–231 行）中，我們設計了一個代理層 `HotSwapGDBTarget`：

```typescript
class HotSwapGDBTarget implements IGDBTarget {
  constructor(public inner: Simulator) {}
  get rp2040(): RP2040 { return this.inner.rp2040; }
  get executing(): boolean { return this.inner.executing; }
  execute(): void { this.inner.execute(); }
  stop(): void { this.inner.stop(); }
}
```

- `GDBTCPServer` 在模擬器啟動時只綁定一次 `127.0.0.1:3333`，並持有 `gdbTarget` 代理物件。
- 當你在 `:8080` Web UI 或呼叫 `POST /api/switch-fw` 將韌體從 `zephyr` 切換到 `baremetal` 時，`switchFirmware()` 會停下舊的 `Simulator`、建立載入新 `.uf2` 的 `Simulator`，然後執行 `gdbTarget.inner = next.sim`。
- 因此 **`127.0.0.1:3333` 這個唯一的 GDB Server 全程保持開啟**。若你在執行期切換了韌體且想用 GDB 除錯新韌體的 C 符號表，只需在 VSCode 中切換啟動 `2B. Firmware GDB [FW2: Bare-metal + Wasm3] (baremetal_wasm3.elf)`（或在 GDB Console 輸入 `file build_baremetal/baremetal_wasm3.elf`）即可對映新位址。

---

## 3. `.vscode/launch.json` 與 `tasks.json` 啟動時序機制

按下 `F5` 時若四個程序同時盲目啟動，會發生競爭條件（Race Condition）：例如 GDB Client 比模擬器的 `:3333` 早啟動而連線失敗，或者 `.NET` Host 在 RP2040 尚未完成 USB CDC 枚舉前就送出封包。

因此 `.vscode/tasks.json` 設計了嚴格的同步屏障（Synchronization Barriers）：

```text
按下 F5 (Compound Launch)
 │
 ├─► [preLaunchTask: "build-all"] (依序執行)
 │     1. clean-stale-sockets     : 清除殘留的 /tmp/pico_usb_cdc.sock
 │     2. build-wasm              : node firmware/wasm/build_wasm.mjs -> 產生 vm.wasm & vm_wasm.h
 │     3. build-firmware-zephyr   : west build 產生 build/zephyr/zephyr.elf & zephyr.uf2
 │     4. build-firmware-baremetal: cmake + ninja 產生 build_baremetal/baremetal_wasm3.elf & .uf2
 │     5. build-emulator          : tsc 編譯 emulator/ 與產生 source maps
 │     6. build-dotnet            : dotnet build 產生 PicoWasmHost.dll
 │
 ├─► 平行啟動 4 個 Debug Targets，各自透過專屬 Barrier 等待上游就緒：
 │     • [1A / 1B] Emulator       : 立即啟動，開啟 :8080、/tmp/pico_usb_cdc.sock 與 GDB :3333
 │     • [4]       Visualizer     : 立即啟動 :8090 並自動連線 :8080/api/state
 │     • [2A / 2B] Firmware GDB   : 先跑 preLaunchTask "wait-gdb-ready"（輪詢 TCP 127.0.0.1:3333 直到連線成功）再掛載 arm-zephyr-eabi-gdb
 │     • [3A]      .NET Host      : 先跑 preLaunchTask "wait-usb-ready"（輪詢 :8080/api/state 直到 usbConnected == true）再發送 PING 與 Workflow！
```

---

## 4. VSCode 操作指南（兩種一鍵全棧模式 + 單獨啟動模式）

### 4.1 必要 VSCode 擴充套件（已配置於 `.vscode/extensions.json`）
- `ms-vscode.cpptools`（提供 `cppdbg` GDB MI 除錯支援與 C IntelliSense）
- `ms-dotnettools.csharp`（提供 `coreclr` C# `vsdbg` 除錯支援）
- VSCode 內建 `JavaScript Debugger (pwa-node)`

### 4.2 一鍵啟動全棧除錯（Compound Configurations）

打開左側 **Run and Debug (`Ctrl+Shift+D`)**，頂部下拉選單最上方提供兩個一鍵全棧複合組態：

1. **`F5 Full Stack [FW1: Zephyr + Wasm3] (Emulator + GDB + Visualizer + .NET)`**
   - 一次啟動：模擬器（Zephyr 韌體）+ GDB（載入 `build/zephyr/zephyr.elf`）+ `:8090` 視覺化器 + `.NET` Host（UnixSocket）。
2. **`F5 Full Stack [FW2: Bare-metal + Wasm3] (Emulator + GDB + Visualizer + .NET)`**
   - 一次啟動：模擬器（Bare-metal 韌體）+ GDB（載入 `build_baremetal/baremetal_wasm3.elf`）+ `:8090` 視覺化器 + `.NET` Host（UnixSocket）。

> [!TIP]
> 兩個 Compound 均設定 `"stopAll": false`：當 `.NET` Host 跑完流程正常結束（Exit 0）時，**模擬器（`:8080`）、GDB 連線（`:3333`）與架構探索器（`:8090`）會繼續保持運行**，方便你在瀏覽器慢慢放大檢視波形或在 `:8090` 漫遊 3D 場景；之後你可以隨時單獨再跑一次 `3A. .NET Host [UnixSocket Transport]` 下發新的測試流程！

---

## 5. 推薦跨層斷點實驗清單（Cross-Stack Breakpoint Recipes）

想最快看懂訊號如何在四層程式碼間傳遞，推薦在以下位置下斷點：

| 層級 | 檔案路徑 | 推薦函式 / 行號區域 | 停住時可觀察的關鍵變數 |
| :--- | :--- | :--- | :--- |
| **1. C# 編譯器** | `host/PicoWasmHost/Compiler/WorkflowBytecodeCompiler.cs` | `CompileStep()` (`case "if":` 第 202 行) | `_instructions` 清單、`jzIndex` 與回填後的 `elseStartPc` |
| **2. C# 協定與傳輸** | `host/PicoWasmHost/Transport/PicoUsbCdcClient.cs` | `SendFrameAsync()` (第 76 行) | `frame` 陣列（開頭 `0xA5, 0x5A` 與結尾 `crc`） |
| **3. C# libusb 層** | `host/PicoWasmHost/Transport/LibUsbBulkTransport.cs` | `ConnectAsync()` (第 32 行) | 選擇組態 `3B` 觀察 `NativeLibUsb.OpenDeviceWithVidPid(0x2FE3, 0x0100)` 呼叫 |
| **4. TS USB 橋接** | `emulator/src/index.ts` | `usbUnixServer` `socket.on('data')` (第 244 行) | 主機送進來的原始 byte 陣列與 `activeCdc.sendSerialByte` |
| **5. Zephyr C 韌體** | `firmware/src/wasm_engine.c` | `wasm_engine_execute()` (第 160 行) / `host_i2c_write_reg()` (第 21 行) | `mem + 0x0100` 內的 VM 指令、`addr` / `reg` / `val`、Zephyr 呼叫堆疊 |
| **6. Bare-metal C 韌體** | `firmware_baremetal/src/main.c` & `rp2040_hw.c` | `bm_host_i2c_write_reg()` (第 49 行) / `bm_delay_ms()` (`rp2040_hw.c` 第 221 行) | 裸機 `I2C0_DATA_CMD` 寫入序列與 `TIMER_ALARM0` 微秒排程 |
| **7. Wasm3 C 直譯核心** | `submodules/wasm3/source/m3_exec.h` / `m3_env.c` | `m3_CallV()` | Wasm3 虛擬機內部 op dispatch 與 8 KiB Wasm stack |
| **8. TS I2C 外設與波形** | `submodules/rp2040js/src/peripherals/i2c.ts` & `emulator/src/i2c-bus-analyzer.ts` | `RPI2C.writeUint32()` (第 488 行) / `I2CBusWithAnalyzer` | `IC_DATA_CMD` bit 8/9/10 (`READ`/`STOP`/`RESTART`) 如何變成 100 kHz `SCL`/`SDA` 轉態點 |
