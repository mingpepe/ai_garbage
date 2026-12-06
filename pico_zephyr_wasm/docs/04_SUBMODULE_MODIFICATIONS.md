# Git Submodules 修改清單與硬體規格原因剖析

本專案在 `submodules/` 目錄下引入三個上游專案。我們堅持**最小侵入原則（Minimal Patch Principle）**：`zephyr` 與 `wasm3` 保持 **100% 原生零修改**；僅在 `rp2040js` 硬體模擬器中針對 **真實 Zephyr RTOS 驅動程式與 `arm-zephyr-eabi-gdb` 依賴卻尚未實作/與硬體手冊不符的 4 處外設與協定細節** 進行精準修補。

---

## 1. 三個 Submodules 修改總表

| Submodule 路徑 | 上游倉庫與分支 | 修改檔案數 | 狀態摘要 |
| :--- | :--- | :---: | :--- |
| `submodules/zephyr` | `zephyrproject-rtos/zephyr` (`v3.7-branch`) | **0** | 完全無修改。所有板級設定與 Kconfig 均收斂於 `firmware/boards/rpi_pico.overlay` 與 `firmware/prj.conf`。 |
| `submodules/wasm3` | `wasm3/wasm3` (`main`) | **0** | 完全無修改。直接將 `submodules/wasm3/source/*.c` 納入 Zephyr 與 Bare-metal 的 `CMakeLists.txt` 編譯，透過 `-Dd_m3MaxFunctionStackHeight=128` 等巨集配置。 |
| `submodules/rp2040js` | `wokwi/rp2040js` (`main`) | **4** | 修補 Cortex-M0+ SysTick `WFI` 喚醒與重載計時器、Synopsys `DW_apb_i2c` 中斷遮罩與硬體參數暫存器、USB CDC 控制傳輸 `Recipient` 欄位，以及 GDB Server `Z0/Z1` Flash/RAM 斷點支援。 |

你隨時可以執行以下指令檢視 `rp2040js` 的完整原始 `git diff`：

```bash
git -C submodules/rp2040js diff
```

---

## 2. `submodules/rp2040js` 四處修改逐行深度剖析

### 修補一：`src/peripherals/ppb.ts` — Cortex-M0+ SysTick 無法喚醒 `WFI` 與 `0 ns` 中斷風暴

#### 為什麼一定要改？（不改會發生的現象）
上游 `rp2040js` 主要針對 Arduino / Pico C SDK（多使用 RP2040 的 `TIMER` 外設 IRQ 0..3，而非 ARM 核心內建的 24-bit `SysTick`）做過測試。當我們在上面執行 **Zephyr RTOS (`cortex_m_systick.c`)** 時，立刻撞上三個致命硬體模擬缺陷：
1. **CPU 永遠睡死在 `WFI`**：Zephyr Idle Thread 執行 `wfi` 指令後，`rp2040js` 將 `core.waiting = true` 停住指令迴圈。外部 NVIC IRQ 觸發時會清掉 `core.waiting = false`，但 `systickAlarm` 觸發時只設了 `pendingSystick = true`，**忘記將 `core.waiting` 設回 `false`**！結果只要呼叫 `k_msleep(10)`，CPU 就永遠醒不過來。
2. **寫入 `SYST_CVR` 造成 `0 ns` 無窮回呼死鎖**：依 *ARMv6-M Architecture Reference Manual (B3.3.5)*，往 `SYST_CVR` 寫入任何值會將計數器清零（代表下一個週期從 `SYST_RVR` 重新下數）並清除 `COUNTFLAG`。上游卻寫成 `this.systickTimer.set(0)`，導致 `Timer32PeriodicAlarm` 排程了一個 **`0 ns` 後立即觸發的鬧鐘**，把 Node.js 事件迴圈卡死在緊密無窮迴圈中。
3. **寫入 `SYST_RVR` 未更新 `systickTimer.top` 且未遮罩 24-bit**：導致計時週期計算錯誤。

#### 修改內容對照
```diff
--- a/src/peripherals/ppb.ts
+++ b/src/peripherals/ppb.ts
@@ -58,6 +58,7 @@ export class RPPPB extends BasePeripheral implements Peripheral {
     if (this.systickIntEnable) {
       this.rp2040.core.pendingSystick = true;
       this.rp2040.core.interruptsUpdated = true;
+      this.rp2040.core.waiting = false;
     }
     this.systickTimer.set(this.systickReload);
   });
@@ -240,10 +241,14 @@ export class RPPPB extends BasePeripheral implements Peripheral {
         this.systickTimer.enable = value & (1 << 0) ? true : false;
         return;
       case SYST_CVR:
-        this.systickTimer.set(0);
+        this.systickCountFlag = false;
+        this.systickTimer.set(this.systickReload || 0xffffff);
         return;
       case SYST_RVR:
-        this.systickReload = value;
+        this.systickReload = value & 0xffffff;
+        if (this.systickReload > 0) {
+          this.systickTimer.top = this.systickReload;
+        }
         return;
```

---

### 修補二：`src/peripherals/i2c.ts` — Synopsys DesignWare `DW_apb_i2c` 暫存器與 Level-Triggered `TX_EMPTY`

#### 為什麼一定要改？（不改會發生的現象）
Pico C SDK 的 `hardware_i2c` 採用純輪詢（Polling）寫法，因此沒踩到中斷模式的問題；但 **Zephyr 的 `drivers/i2c/i2c_dw.c`** 與我們的 **Bare-metal IRQ 23 驅動** 都是標準的中斷驅動（Interrupt-driven）實作，觸發了上游 `RPI2C` 的三個缺漏：
1. **漏掉 `case IC_INTR_MASK (0x30)` 寫入處理**：`readUint32` 有 `case IC_INTR_MASK: return this.intEnable;`，但 `writeUint32` **竟然完全忘記寫 `case IC_INTR_MASK:`**！導致韌體無論怎麼打開中斷遮罩，`this.intEnable` 永遠是初始值 `0`，IRQ 23 永遠不會觸發，I2C 讀寫必定 Timeout。
2. **`IC_COMP_PARAM_1 (0xF4)` 回傳 `0` 導致 FIFO 深度變為 `1`**：Zephyr `i2c_dw.c` 初始化時會讀取偏移 `0xF4` 的 `IC_COMP_PARAM_1` bit `[23:16]` (`TX_BUFFER_DEPTH - 1`) 與 `[15:8]` (`RX_BUFFER_DEPTH - 1`)。上游註解誤以為該暫存器未實作而回傳 `0`，造成 Zephyr 算出 FIFO 大小只有 1 byte，多 byte 連續推入與 `RESTART+STOP` 流程失常。真實 RP2040 內建 Synopsys `DW_apb_i2c` 參數值為 **`0x000F0F7A`**（16-entry TX/RX FIFO、Fast Mode、32-bit APB）。
3. **`R_TX_EMPTY` 應為硬體即時水位狀態（Level-triggered）而非單次鎖存**：依 *RP2040 Datasheet §4.3.15 (`IC_RAW_INTR_STAT.TX_EMPTY`)*，只要模組啟用且 `txFIFO.itemCount <= IC_TX_TL`（並考慮 `IC_CON.TX_EMPTY_CTRL`），`R_TX_EMPTY` 就必須即時反映為 `1`，否則在開啟 `IC_INTR_MASK` 前就已經空的 TX FIFO 不會觸發中斷。因此新增 `updateTxEmpty()` 在 `IC_ENABLE`、`IC_TX_TL`、`IC_INTR_MASK` 與 `IC_DATA_CMD` 變動時同步計算。

#### 修改內容摘要
- `IC_COMP_PARAM_1` 回傳 `0x000f0f7a`。
- `writeUint32` 補齊 `case IC_INTR_MASK: this.intEnable = value & 0x3fff; this.updateTxEmpty(); return;`。
- 新增 `protected updateTxEmpty()` 動態維護 `R_TX_EMPTY` 位元並呼叫 `this.checkInterrupts()`。

---

### 修補三：`src/usb/cdc.ts` — USB CDC `SET_CONTROL_LINE_STATE` 的 `bmRequestType` 接收對象錯誤

#### 為什麼一定要改？（不改會發生的現象）
根據 **USB PSTN Subclass Specification 1.2 §6.3.12 (`SetControlLineState`)**，`SET_CONTROL_LINE_STATE (0x22)` 是一個針對 **CDC Control Interface** 的 Class-specific Request，因此 Setup Packet 的 `bmRequestType` 必須是 **`0x21`**（`HostToDevice | Class | Interface`）。

上游 `rp2040js` 的 `USBCDC.sendControlLineState` 誤將 `recipient` 填成 `SetupRecipient.Device`（產生 `bmRequestType = 0x20`）。Pico SDK 的 TinyUSB 檢查較寬鬆而放行，但 **Zephyr 的嚴格 USB 協定棧（`subsys/usb/device/class/cdc_acm.c`）** 會檢查 `bmRequestType` 的 Recipient 必須為 `Interface`，否則直接回覆 `EP0 STALL` 拒絕請求！修正常數為 `SetupRecipient.Interface` 後，Zephyr 與 Bare-metal 雙韌體皆能標準完成 DTR/RTS 握手。

```diff
--- a/src/usb/cdc.ts
+++ b/src/usb/cdc.ts
@@ -143,7 +143,7 @@ export class USBCDC {
       createSetupPacket({
         dataDirection: DataDirection.HostToDevice,
         type: SetupType.Class,
-        recipient: SetupRecipient.Device,
+        recipient: SetupRecipient.Interface,
         bRequest: CDC_REQUEST_SET_CONTROL_LINE_STATE,
```

---

### 修補四：`src/gdb/gdb-server.ts` — GDB Remote Serial Protocol 斷點（`Z0/Z1/z0/z1`）與連線生命週期

#### 為什麼一定要改？（不改會發生的現象）
為了支援使用者在 VSCode 直接按 `F5` 對 `firmware/src/*.c`、`firmware_baremetal/src/*.c` 與 `submodules/wasm3/source/*.c` 下紅點中斷，我們檢視上游 `rp2040js` 的 `GDBServer` 後發現四個阻礙：
1. **完全沒實作 `Z0`（軟體斷點）與 `Z1`（硬體斷點）封包**：當 VSCode `cppdbg` / `arm-zephyr-eabi-gdb` 對 XIP Flash（`0x1000xxxx`）發送 `Z1,10000abc,2`（因為 Flash 在 GDB 記憶體屬性中視為唯讀區，GDB 預設改發 `Z1` 硬體斷點封包而非直接 `M` 改寫記憶體）時，上游回傳空字串 `""`（不支援），導致所有 C 程式碼斷點全部失效（Unverified / Cannot insert hardware breakpoint）。
2. **`H` 執行緒選擇封包只接受 `'Hg0'`**：現代 GDB 9~14 會發送 `Hc-1`、`Hg1` 等封包，原本回傳空字串導致握手異常。
3. **`?` 查詢停止原因時未呼叫 `this.target.stop()`**：GDB 剛連上正在奔跑的模擬器發送 `?` 時，CPU 仍在背景狂跑，導致暫存器讀取與實際狀態不一致。
4. **缺少 `'D'`（Detach）清理邏輯**：使用者在 VSCode 按下停止除錯（Stop/Disconnect）時，若不把已寫入 Flash/SRAM 的 `0xBE00` (`BKPT #0`) 還原為原始指令並恢復 `execute()`，韌體下次跑到舊斷點位址就會直接 Trap 當機。

#### 修補作法
- 新增 `private readonly breakpoints = new Map<number, number>()` 記錄被替換位址的原始 16-bit 半字（Halfword）。
- 同時支援 `Z0/Z1`（寫入 ARMv6-M Thumb `BKPT #0` 機器碼 `0xbe00` 至 `rp2040.writeUint16(addr & ~1, 0xbe00)`）與 `z0/z1`（還原原始機器碼）。因為模擬器的 XIP Flash 底層是可寫的 `Uint8Array`，因此對 `0x10000000` 區段支援無限數量的硬體/軟體斷點！
- `cmd[0] === 'H'` 統一回覆 `'OK'`；`'?'` 確保 `this.target.stop()`；`'D'` 自動還原所有斷點並恢復模擬器執行。
