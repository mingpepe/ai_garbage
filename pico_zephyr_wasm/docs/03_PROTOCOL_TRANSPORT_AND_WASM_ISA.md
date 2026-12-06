# 通訊協定、`IPicoUsbTransport` 與 Wasm3 虛擬機指令集規格書

本文件定義 `.NET 10` Host 與 RP2040 韌體（Zephyr 及 Bare-metal 共用）之間的完整位元級規格，包含：
1. 主機端 `IPicoUsbTransport` 介面與雙實作（Unix Domain Socket vs `libusb-1.0` P/Invoke）
2. USB CDC 二進位封包格式與 `CRC16-CCITT` 校驗演算法
3. Wasm3 虛擬機（`firmware/wasm/vm.wat`）64 KiB 線性記憶體配置與安全防護機制
4. 8-Byte 固定長度虛擬機指令集（ISA）完整編碼表與 `if/else` 編譯回填範例

---

## 1. 主機端傳輸抽象層：`IPicoUsbTransport`

定義於 `host/PicoWasmHost/Transport/IPicoUsbTransport.cs`，將上層封包協定（`PicoUsbCdcClient`）與底層實體/模擬傳輸完全解耦：

```csharp
public interface IPicoUsbTransport : IAsyncDisposable
{
    string TransportName { get; }
    ValueTask ConnectAsync(CancellationToken ct = default);
    ValueTask WriteAsync(ReadOnlyMemory<byte> data, CancellationToken ct = default);
    ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default);
}
```

### 1.1 實作一：`UnixSocketUsbTransport`（模擬器專用）
- **原始碼**：`host/PicoWasmHost/Transport/UnixSocketUsbTransport.cs`
- **CLI 參數**：`--transport socket [--usb-sock /tmp/pico_usb_cdc.sock]`
- **運作機制**：建立 `AddressFamily.Unix` 的 `SocketType.Stream` 連線至 `emulator/src/index.ts` 建立的 `/tmp/pico_usb_cdc.sock`。模擬器收到位元組後，檢查 `USBCDC.txFIFO.full` 背壓（Backpressure），逐 byte 注入 RP2040 USB Device Controller 的 Bulk OUT 端點；RP2040 回傳至 Bulk IN 端點的資料則由 `cdc.onSerialData` 即時寫回 Socket。

### 1.2 實作二：`LibUsbBulkTransport`（實體硬體專用）
- **原始碼**：`host/PicoWasmHost/Transport/LibUsbBulkTransport.cs`
- **CLI 參數**：`--transport libusb`
- **運作機制**：使用 `.NET 10` 原生 AOT 相容的 `[LibraryImport("libusb-1.0.so.0")]` 直接呼叫 Linux `libusb-1.0` C API：
  1. `libusb_init(out _ctx)` 初始化 Context。
  2. `libusb_open_device_with_vid_pid(_ctx, 0x2FE3, 0x0100)` 開啟 RP2040 USB CDC 裝置（Zephyr 與 Bare-metal 韌體皆配置為 `VID=0x2FE3, PID=0x0100`）。
  3. `libusb_set_auto_detach_kernel_driver(_devHandle, 1)` 自動卸載 Linux `cdc_acm` kernel driver 以取得直接存取權。
  4. `libusb_claim_interface(_devHandle, 0)` 取得 CDC Control Interface，並發送 USB Class Control Transfer：
     - `bmRequestType = 0x21`（Host-to-Device | Class | Interface）
     - `bRequest = 0x22`（`SET_CONTROL_LINE_STATE`）
     - `wValue = 0x0003`（同時拉高 `DTR | RTS`）
  5. `libusb_claim_interface(_devHandle, 1)` 取得 CDC Data Interface。
  6. `WriteAsync` 按 USB Full-Speed Bulk 最大封包長度（`BulkMps = 64 bytes`）切塊呼叫 `libusb_bulk_transfer` 寫入 **`EP 0x01 (Bulk OUT)`**；`ReadAsync` 透過 `512-byte` staging buffer 呼叫 `libusb_bulk_transfer` 讀取 **`EP 0x82 (Bulk IN)`**（自動處理 `-7 LIBUSB_ERROR_TIMEOUT` 重試與 `CancellationToken`）。

---

## 2. USB 二進位訊框協定（Binary Framing Protocol）

主機（`PicoUsbCdcClient.cs`）與雙韌體（`firmware/src/protocol.h`、`firmware/src/main.c`、`firmware_baremetal/src/main.c`）皆採用完全對稱的 Little-Endian 二進位訊框格式：

```text
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|  MAGIC_0=0xA5 |  MAGIC_1=0x5A |      CMD      |      SEQ      |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|         PAYLOAD_LEN (u16 LE)  |                               |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+                               +
|                     PAYLOAD (0 .. 4096 bytes)                 |
+                               +-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                               |       CRC16-CCITT (u16 LE)    |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

### 2.1 欄位定義

| 位移 (Offset) | 長度 | 欄位名稱 | 說明 |
| :--- | :--- | :--- | :--- |
| `+0` | `2 B` | `MAGIC` | 固定同步字元 `0xA5, 0x5A`。接收端以有限狀態機（FSM）逐 byte 搜尋此雙位元組標頭，自動丟棄雜訊或殘留字元。 |
| `+2` | `1 B` | `CMD` | 命令或回應代碼（見下表）。 |
| `+3` | `1 B` | `SEQ` | 單調遞增序號（`uint8_t`），回應訊框原樣帶回請求的 `SEQ` 以供配對驗證。 |
| `+4` | `2 B` | `LEN` | `PAYLOAD` 位元組長度（`uint16_t` Little-Endian，上限 `4096`）。 |
| `+6` | `LEN B` | `PAYLOAD` | 依 `CMD` 而定的資料本體。 |
| `+6 + LEN` | `2 B` | `CRC16` | 針對 `[CMD, SEQ, LEN_LO, LEN_HI, ...PAYLOAD]` 共 `4 + LEN` bytes 計算出的 **CRC16-CCITT**（`uint16_t` Little-Endian）。 |

### 2.2 命令與回應代碼表

| 代碼 | 名稱 | 方向 | Payload 格式（Little-Endian） |
| :--- | :--- | :--- | :--- |
| `0x01` | `CMD_PING` | Host ──► FW | 空（`LEN = 0`） |
| `0x81` | `RSP_PONG` | FW ──► Host | ASCII 韌體識別字串：`"ZEPHYR_WASM3_READY"`（18 B）或 `"BAREMETAL_WASM3_READY"`（21 B） |
| `0x02` | `CMD_EXEC_FLOW` | Host ──► FW | `N × 8 bytes` 的 VM 指令陣列（`8 <= LEN <= 4096`，且 `LEN % 8 == 0`） |
| `0x82` | `RSP_EXEC_FLOW` | FW ──► Host | `[vm_status: i32][return_value: i32][trace_count: u16]`（10 B 固定標頭）緊接 `trace_count × 8 bytes` 的 `wasm_trace_event`（`[pc: u16][tag: u8][reserved: u8][value: i32]`） |
| `0xFF` | `RSP_ERROR` | FW ──► Host | `[error_code: u8]`（例如 CRC 錯誤、長度超限或未知 `CMD`） |

### 2.3 `CRC16-CCITT (False)` 演算法規格

本專案採用工業控制與嵌入式協定最標準的 **CRC-16/CCITT-FALSE** 參數，在 C#（`PicoUsbCdcClient.ComputeCrc16Ccitt`）與 C（`protocol.h:crc16_ccitt`）逐位元完全一致：

- **生成多項式（Polynomial）**：$x^{16} + x^{12} + x^5 + 1$ ──► 十六進位 **`0x1021`**
- **初始值（Initial Value）**：**`0xFFFF`**（避免前導 `0x00` 位元組無法影響餘數）
- **輸入反轉 / 輸出反轉（RefIn / RefOut）**：`false` / `false`（MSB-first 左移）
- **最終 XOR 值（XorOut）**：`0x0000`
- **標準測試向量（Standard Check Value）**：輸入 ASCII `"123456789"` 時，計算結果必為 **`0x29B1`**。

---

## 3. Wasm3 虛擬機架構（`firmware/wasm/vm.wat`）

### 3.1 為什麼採用「預編譯 Wasm 直譯器 + 資料流 Bytecode」架構？

在只有 264 KB SRAM 的 RP2040 上，每次下發流程時若重新 `m3_ParseModule` + `m3_LoadModule` 一整顆動態產生的 `.wasm` 模組，不僅主機端需要複雜的 Wasm binary emitter，韌體端也會反覆配置/釋放 heap 造成記憶體碎片化。

因此本設計採取更乾淨的雙層結構：
1. **開機時一次性載入 `vm.wasm`（僅 `1,138 bytes`）**：在 `wasm_engine_init()` / `bm_wasm_init()` 完成解析、載入與 4 個 Host C 函式連結，執行期**零 `malloc/free`**。
2. **執行期零拷貝寫入 Wasm 線性記憶體**：每次收到 `CMD_EXEC_FLOW` 時，韌體透過 `m3_GetMemory(g_module, &mem_size, 0)` 取得 Wasm 沙箱的 64 KiB 線性記憶體指標，直接 `memcpy(mem + 0x0100, payload, len)`，再呼叫 `m3_CallV(g_fn_run, 0x0100, len / 8)`。

### 3.2 64 KiB Wasm 線性記憶體映射（1 Page = 65,536 Bytes）

| 線性記憶體位址範圍 | 大小 | 用途 |
| :--- | :--- | :--- |
| `0x0000 .. 0x00FB` | `252 B` | **使用者虛擬暫存器 `R0 .. R62`**（共 63 個 `int32_t`，每個佔 4 bytes；位址為 `idx * 4`）。每次執行 `run_program` 開頭會自動由 `$clear_regs` 歸零。 |
| `0x00FC .. 0x00FF` | `4 B` | **條件運算暫存器 `R63`**（保留給 C# 編譯器編譯 `if` 條件式時存放比較結果）。 |
| `0x0100 .. 0x10FF` | `4,096 B` | **流程指令緩衝區（`WASM_PROG_OFFSET = 0x0100`）**：最多容納 **512 條** 8-byte 指令。第 `pc` 條指令位於 `0x0100 + (pc << 3)`。 |
| `0x1100 .. 0xFFFF` | `61,184 B` | 預留擴充空間（受 Wasm 64 KiB 記憶體邊界保護）。 |

### 3.3 內建安全防護機制（Sandboxing & Watchdogs）

`vm.wat` 在直譯迴圈內建三道防護，確保惡意或損毀的 Bytecode 絕不會弄掛 RP2040 韌體：
1. **緩衝區邊界檢查**：若 `prog_offset < 256`、`instr_count <= 0` 或 `prog_offset + instr_count * 8 > 65536`，立即回傳 **`-14 (-EFAULT)`**。
2. **暫存器索引遮罩**：`$get_reg` 與 `$set_reg` 強制執行 `(idx & 63) << 2`，任何暫存器讀寫永遠落在 `0x0000..0x00FF`，絕不覆寫 `0x0100` 之後的程式區。
3. **步數預算看門狗（Step Budget Watchdog）**：單次執行最多允許 `MAX_STEPS = 4096` 步，超過立即中止並回傳 **`-110 (-ETIMEDOUT)`**，防止無窮迴圈鎖死微控制器；非法 `PC` 回傳 **`-22 (-EINVAL)`**；未知 Opcode 回傳 **`-95 (-ENOTSUP)`**。

### 3.4 Wasm ──► C 韌體 Host Import 綁定簽章表

韌體透過 Wasm3 的 `m3_LinkRawFunction` 將四個硬體能力暴露給 `vm.wat`：

| Wasm Import 名稱 | Wasm3 簽章字串 | 參數說明 | 回傳值 | Zephyr 實作 (`wasm_engine.c`) | Bare-metal 實作 (`firmware_baremetal/src/main.c`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `env.i2c_write_reg` | `"i(iii)"` | `(addr7, reg, val)` | `0` 成功；`< 0` I2C 錯誤中止流程 | `host_i2c_write_reg` ──► `i2c_write()` | `bm_host_i2c_write_reg` ──► `bm_i2c0_write_reg()` |
| `env.i2c_read_reg` | `"i(ii)"` | `(addr7, reg)` | `0..255` 讀回值；`< 0` 錯誤中止 | `host_i2c_read_reg` ──► `i2c_write_read()` | `bm_host_i2c_read_reg` ──► `bm_i2c0_read_reg()` |
| `env.delay_ms` | `"v(i)"` | `(ms)` | `void` | `host_delay_ms` ──► `k_msleep(ms)` | `bm_host_delay_ms` ──► `bm_delay_ms(ms)` (`TIMER_ALARM0`+`WFI`) |
| `env.emit_trace` | `"v(iii)"` | `(pc, tag, val)` | `void` | `host_emit_trace` ──► 寫入 `traces[]` (上限 64 筆) | `bm_host_emit_trace` ──► 寫入 `traces[]` (上限 64 筆) |

---

## 4. 8-Byte 虛擬機指令集（ISA）完整規格

每條指令固定佔 **8 Bytes**，天然對齊 32/64-bit 邊界：

```text
Byte 0 : op    (uint8_t)  — 操作碼 (VmOpcode)
Byte 1 : a     (uint8_t)  — 運算元 A（目標暫存器、I2C 位址、跳轉條件暫存器或旗標）
Byte 2 : b     (uint8_t)  — 運算元 B（來源暫存器、I2C 位址或暫存器位址）
Byte 3 : c     (uint8_t)  — 運算元 C（定址模式旗標、ALU 子操作碼或暫存器位址）
Byte 4..7: imm (int32_t LE) — 32-bit 有號立即值、目標 PC 或右側暫存器編號
```

### 4.1 全指令編碼表

| Opcode | 助記符 | 對應 JSON `op` | `a` (Byte 1) | `b` (Byte 2) | `c` (Byte 3) | `imm` (Byte 4..7, `i32` LE) | 執行語意（Semantics） |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `0x00` | `NOP` | — | `0` | `0` | `0` | `0` | `PC = PC + 1` |
| `0x01` | `WRITE_REG` | `"write_reg"` | `i2c_addr` (7-bit) | `reg_addr` (8-bit) | `0`: 常數模式<br>`1`: 暫存器模式 | `c==0` 時為寫入值 `val`<br>`c==1` 時為來源暫存器索引 `src_reg` | 呼叫 `i2c_write_reg(a, b, (c==1 ? R[imm] : imm) & 0xFF)`；若回傳 `< 0` 立即中止回傳錯誤碼，否則 `PC++` |
| `0x02` | `READ_REG` | `"read_reg"` | `dst_reg` | `i2c_addr` (7-bit) | `reg_addr` (8-bit) | `0` | `res = i2c_read_reg(b, c)`；若 `res < 0` 立即回傳 `res`，否則 `R[a] = res; PC++` |
| `0x03` | `DELAY_MS` | `"delay_ms"` | `c==1` 時為 `src_reg` | `0` | `0`: 常數毫秒<br>`1`: 暫存器毫秒 | `c==0` 時為毫秒數 `ms` | 呼叫 `delay_ms(c==1 ? R[a] : imm)`；`PC++` |
| `0x04` | `SET_IMM` | `"set_var"` | `dst_reg` | `0` | `0` | 立即常數 `val` | `R[a] = imm; PC++` |
| `0x05` | `ALU` | `"compute"` / `"if"` | `dst_reg` | `lhs_reg` | `alu_op \| (rhs_is_reg ? 0x80 : 0x00)` | `rhs_is_reg` 為真時為 `rhs_reg`，否則為常數 `rhs_imm` | `R[a] = ALU(R[b], rhs)`（11 種 `alu_op` 見 4.2 節）；`PC++` |
| `0x06` | `JZ` | `"if"` | `cond_reg` (`R63`) | `0` | `0` | 跳轉目標 `target_pc` | 若 `R[a] == 0` 則 `PC = imm`，否則 `PC = PC + 1` |
| `0x07` | `JMP` | `"if"` (`else` 結尾) | `0` | `0` | `0` | 跳轉目標 `target_pc` | 無條件跳轉 `PC = imm` |
| `0x08` | `EMIT` | `"emit"` | `tag` (0..255) | `c==0` 時為 `src_reg` | `0`: 輸出 `R[b]`<br>`1`: 輸出 `imm` | `c==1` 時為常數 `val` | 呼叫 `emit_trace(PC, a, c==1 ? imm : R[b])`；`PC++` |
| `0xFF` | `HALT` | `"return"` | `0`: 回傳 `imm`<br>`1`: 回傳 `R[b]` | `a==1` 時為 `src_reg` | `0` | `a==0` 時為回傳常數 `val` | 結束 `run_program` 並回傳結果給 C 韌體與 `.NET` Host |

### 4.2 `ALU (0x05)` 子操作碼表（`c & 0x7F`）

| `alu_op` | 名稱 | JSON 寫法 | 運算定義（布林結果真為 `1`，假為 `0`） |
| :--- | :--- | :--- | :--- |
| `0x01` | `Add` | `"add"` 或 `"+"` | `lhs + rhs` |
| `0x02` | `Sub` | `"sub"` 或 `"-"` | `lhs - rhs` |
| `0x03` | `And` | `"and"`、`"&"`、`"bit_set"` | `lhs & rhs` |
| `0x04` | `Or` | `"or"` 或 `"\|"` | `lhs \| rhs` |
| `0x05` | `Xor` | `"xor"` 或 `"^"` | `lhs ^ rhs` |
| `0x06` | `Eq` | `"eq"` 或 `"=="` | `lhs == rhs ? 1 : 0` |
| `0x07` | `Ne` | `"ne"` 或 `"!="` | `lhs != rhs ? 1 : 0` |
| `0x08` | `Lt` | `"lt"` 或 `"<"` | `lhs < rhs ? 1 : 0`（32-bit 有號比較 `i32.lt_s`） |
| `0x09` | `Gt` | `"gt"` 或 `">"` | `lhs > rhs ? 1 : 0`（32-bit 有號比較 `i32.gt_s`） |
| `0x0A` | `Le` | `"le"` 或 `"<="` | `lhs <= rhs ? 1 : 0`（32-bit 有號比較 `i32.le_s`） |
| `0x0B` | `Ge` | `"ge"` 或 `">="` | `lhs >= rhs ? 1 : 0`（32-bit 有號比較 `i32.ge_s`） |

### 4.3 巢狀 `if / else` 編譯與位址回填（Backpatching）原理

`WorkflowBytecodeCompiler.cs`（第 202–233 行）採用單遍遞迴下降搭配索引回填（Single-pass AST lowering with PC backpatching）編譯任意深度巢狀的 `if / else`：

```text
JSON 結構:                          編譯出的線性指令序列:
if (cond) {                         [k]     ALU  R63 <= <cond>          # 計算條件存入 R63 (非 0 為真，0 為假)
    <then_block>                    [k+1]   JZ   if R63 == 0 -> PC_ELSE # 先佔位 Imm=0，等 else 起點確定後回填！
} else {                            [k+2..] <then_block 指令群>
    <else_block>                    [m]     JMP  -> PC_ENDIF            # Then 執行完必須跳過 Else！先佔位 Imm=0
}                                   [PC_ELSE] <else_block 指令群>        # 此時回填 [k+1].Imm = PC_ELSE
                                    [PC_ENDIF] <後續指令...>             # 此時回填 [m].Imm   = PC_ENDIF
```
