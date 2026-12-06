#include <errno.h>
#include <stdint.h>
#include <string.h>

#include "rp2040_hw.h"
#include "protocol.h"
#include "vm_wasm.h"
#include "wasm3.h"

#define WASM3_STACK_BYTES 8192U
#define MAX_TX_FRAME      1024U

struct bm_exec_result {
	int32_t vm_status;
	int32_t return_value;
	uint16_t trace_count;
	struct wasm_trace_event traces[MAX_TRACE_EVENTS];
};

static IM3Environment g_env;
static IM3Runtime g_runtime;
static IM3Module g_module;
static IM3Function g_fn_run;
static struct bm_exec_result *g_active_res;

static uint8_t g_rx_payload[WASM_MAX_PROG_BYTES];
static uint8_t g_tx_frame[MAX_TX_FRAME];
static struct bm_exec_result g_exec_res;

static inline void put_le16(uint16_t v, uint8_t *dst)
{
	dst[0] = (uint8_t)(v & 0xFFU);
	dst[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static inline void put_le32(uint32_t v, uint8_t *dst)
{
	dst[0] = (uint8_t)(v & 0xFFU);
	dst[1] = (uint8_t)((v >> 8) & 0xFFU);
	dst[2] = (uint8_t)((v >> 16) & 0xFFU);
	dst[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static inline uint16_t get_le16(const uint8_t *src)
{
	return (uint16_t)src[0] | ((uint16_t)src[1] << 8);
}

m3ApiRawFunction(bm_host_i2c_write_reg)
{
	m3ApiReturnType(int32_t);
	m3ApiGetArg(int32_t, addr);
	m3ApiGetArg(int32_t, reg);
	m3ApiGetArg(int32_t, val);

	int rc = bm_i2c0_write_reg((uint8_t)(addr & 0x7F), (uint8_t)(reg & 0xFF), (uint8_t)(val & 0xFF));
	bm_printf("[bm-wasm3->i2c] WRITE addr=0x%02x reg=0x%02x val=0x%02x rc=%d\n",
		  (unsigned int)(addr & 0x7F), (unsigned int)(reg & 0xFF), (unsigned int)(val & 0xFF), rc);
	m3ApiReturn((int32_t)rc);
}

m3ApiRawFunction(bm_host_i2c_read_reg)
{
	m3ApiReturnType(int32_t);
	m3ApiGetArg(int32_t, addr);
	m3ApiGetArg(int32_t, reg);

	uint8_t val = 0;
	int rc = bm_i2c0_read_reg((uint8_t)(addr & 0x7F), (uint8_t)(reg & 0xFF), &val);
	bm_printf("[bm-wasm3->i2c] READ  addr=0x%02x reg=0x%02x -> val=0x%02x rc=%d\n",
		  (unsigned int)(addr & 0x7F), (unsigned int)(reg & 0xFF), (unsigned int)val, rc);

	if (rc < 0) {
		m3ApiReturn((int32_t)rc);
	}
	m3ApiReturn((int32_t)val);
}

m3ApiRawFunction(bm_host_delay_ms)
{
	m3ApiGetArg(int32_t, ms);

	if (ms > 0) {
		bm_printf("[bm-wasm3->timer] DELAY %d ms\n", (int)ms);
		bm_delay_ms((uint32_t)ms);
	}
	m3ApiSuccess();
}

m3ApiRawFunction(bm_host_emit_trace)
{
	m3ApiGetArg(int32_t, pc);
	m3ApiGetArg(int32_t, tag);
	m3ApiGetArg(int32_t, val);

	bm_printf("[bm-wasm3->trace] pc=%d tag=%d val=%d (0x%x)\n",
		  (int)pc, (int)tag, (int)val, (unsigned int)val);

	if (g_active_res != NULL && g_active_res->trace_count < MAX_TRACE_EVENTS) {
		struct wasm_trace_event *ev = &g_active_res->traces[g_active_res->trace_count++];
		ev->pc = (uint16_t)pc;
		ev->tag = (uint8_t)tag;
		ev->reserved = 0U;
		ev->value = val;
	}
	m3ApiSuccess();
}

static int bm_wasm_init(void)
{
	M3Result res;

	g_env = m3_NewEnvironment();
	if (g_env == NULL) {
		return -ENOMEM;
	}

	g_runtime = m3_NewRuntime(g_env, WASM3_STACK_BYTES, NULL);
	if (g_runtime == NULL) {
		return -ENOMEM;
	}

	res = m3_ParseModule(g_env, &g_module, g_vm_wasm, g_vm_wasm_len);
	if (res != m3Err_none) {
		bm_printf("[bm-wasm3] ParseModule error: %s\n", res);
		return -EINVAL;
	}

	res = m3_LoadModule(g_runtime, g_module);
	if (res != m3Err_none) {
		bm_printf("[bm-wasm3] LoadModule error: %s\n", res);
		return -ENOMEM;
	}

	if (m3_LinkRawFunction(g_module, "env", "i2c_write_reg", "i(iii)", &bm_host_i2c_write_reg) != m3Err_none ||
	    m3_LinkRawFunction(g_module, "env", "i2c_read_reg", "i(ii)", &bm_host_i2c_read_reg) != m3Err_none ||
	    m3_LinkRawFunction(g_module, "env", "delay_ms", "v(i)", &bm_host_delay_ms) != m3Err_none ||
	    m3_LinkRawFunction(g_module, "env", "emit_trace", "v(iii)", &bm_host_emit_trace) != m3Err_none) {
		bm_printf("[bm-wasm3] LinkRawFunction failed\n");
		return -EINVAL;
	}

	res = m3_FindFunction(&g_fn_run, g_runtime, "run_program");
	if (res != m3Err_none) {
		bm_printf("[bm-wasm3] FindFunction failed: %s\n", res);
		return -ENOENT;
	}

	bm_printf("[bm-wasm3] Bare-metal Wasm3 VM initialized (%u bytes Wasm)\n", (unsigned int)g_vm_wasm_len);
	return 0;
}

static void bm_wasm_execute(const uint8_t *bytecode, uint16_t byte_len, struct bm_exec_result *out)
{
	memset(out, 0, sizeof(*out));
	if (byte_len == 0U || (byte_len % 8U) != 0U || byte_len > WASM_MAX_PROG_BYTES) {
		out->vm_status = -EINVAL;
		return;
	}

	size_t mem_size = 0;
	uint8_t *mem = m3_GetMemory(g_module, &mem_size, 0);
	if (mem == NULL || (WASM_PROG_OFFSET + byte_len) > mem_size) {
		out->vm_status = -ENOMEM;
		return;
	}

	memcpy(mem + WASM_PROG_OFFSET, bytecode, byte_len);

	g_active_res = out;
	M3Result res = m3_CallV(g_fn_run, (uint32_t)WASM_PROG_OFFSET, (uint32_t)(byte_len / 8U));
	g_active_res = NULL;

	if (res != m3Err_none) {
		out->vm_status = -EFAULT;
		return;
	}

	int32_t ret_val = 0;
	if (m3_GetResultsV(g_fn_run, &ret_val) != m3Err_none) {
		out->vm_status = -EFAULT;
		return;
	}

	out->vm_status = 0;
	out->return_value = ret_val;
}

static void send_frame(uint8_t cmd, uint8_t seq, const uint8_t *payload, uint16_t payload_len)
{
	if ((size_t)payload_len + 8U > sizeof(g_tx_frame)) {
		return;
	}

	g_tx_frame[0] = FRAME_MAGIC_0;
	g_tx_frame[1] = FRAME_MAGIC_1;
	g_tx_frame[2] = cmd;
	g_tx_frame[3] = seq;
	put_le16(payload_len, &g_tx_frame[4]);
	if (payload_len > 0U && payload != NULL) {
		memcpy(&g_tx_frame[6], payload, payload_len);
	}

	uint16_t crc = crc16_ccitt(&g_tx_frame[2], (size_t)payload_len + 4U);
	put_le16(crc, &g_tx_frame[6U + payload_len]);

	bm_usb_cdc_write(g_tx_frame, (size_t)payload_len + 8U);
}

static void handle_command(uint8_t cmd, uint8_t seq, const uint8_t *payload, uint16_t len)
{
	if (cmd == CMD_PING) {
		static const char pong[] = "BAREMETAL_WASM3_READY";
		send_frame(RSP_PONG, seq, (const uint8_t *)pong, (uint16_t)(sizeof(pong) - 1U));
		return;
	}

	if (cmd == CMD_EXEC_FLOW) {
		bm_printf("[bm-usb] Executing workflow (%u bytes, %u instructions) seq=%u\n",
			  len, len / 8U, seq);
		bm_wasm_execute(payload, len, &g_exec_res);

		uint8_t rsp_buf[10U + MAX_TRACE_EVENTS * 8U];
		uint16_t count = g_exec_res.trace_count;
		if (count > MAX_TRACE_EVENTS) {
			count = MAX_TRACE_EVENTS;
		}

		put_le32((uint32_t)g_exec_res.vm_status, &rsp_buf[0]);
		put_le32((uint32_t)g_exec_res.return_value, &rsp_buf[4]);
		put_le16(count, &rsp_buf[8]);

		for (uint16_t i = 0; i < count; i++) {
			size_t off = 10U + (size_t)i * 8U;
			put_le16(g_exec_res.traces[i].pc, &rsp_buf[off]);
			rsp_buf[off + 2U] = g_exec_res.traces[i].tag;
			rsp_buf[off + 3U] = 0U;
			put_le32((uint32_t)g_exec_res.traces[i].value, &rsp_buf[off + 4U]);
		}

		bm_printf("[bm-usb] Workflow complete: vm_status=%d ret=%d traces=%u\n",
			  (int)g_exec_res.vm_status, (int)g_exec_res.return_value, count);
		send_frame(RSP_EXEC_FLOW, seq, rsp_buf, (uint16_t)(10U + count * 8U));
		return;
	}

	send_frame(RSP_ERROR, seq, &cmd, 1U);
}

enum rx_state {
	RX_MAGIC_0 = 0,
	RX_MAGIC_1,
	RX_HEADER,
	RX_PAYLOAD,
	RX_CRC,
};

int main(void)
{
	bm_platform_init();
	bm_printf("\n=== RP2040 Bare-Metal + Wasm3 I2C Controller Booting (No RTOS) ===\n");
	bm_printf("[bm-init] DW_apb_i2c0 & 1MHz HW Timer ready\n");

	if (bm_wasm_init() != 0) {
		bm_printf("[bm-err] Wasm3 initialization failed\n");
		return -1;
	}

	bm_usb_cdc_init();
	bm_printf("[bm-init] Bare-metal USBCTRL CDC-ACM enabled; waiting for host frames...\n");

	enum rx_state state = RX_MAGIC_0;
	uint8_t hdr[4] = { 0 };
	uint16_t hdr_pos = 0;
	uint16_t payload_len = 0;
	uint16_t payload_pos = 0;
	uint8_t crc_bytes[2] = { 0 };
	uint16_t crc_pos = 0;

	while (1) {
		uint8_t byte;
		if (!bm_usb_cdc_read_byte(&byte)) {
			__asm volatile("wfi");
			continue;
		}

		switch (state) {
		case RX_MAGIC_0:
			if (byte == FRAME_MAGIC_0) {
				state = RX_MAGIC_1;
			}
			break;

		case RX_MAGIC_1:
			if (byte == FRAME_MAGIC_1) {
				hdr_pos = 0U;
				state = RX_HEADER;
			} else if (byte != FRAME_MAGIC_0) {
				state = RX_MAGIC_0;
			}
			break;

		case RX_HEADER:
			hdr[hdr_pos++] = byte;
			if (hdr_pos == 4U) {
				payload_len = get_le16(&hdr[2]);
				if (payload_len > WASM_MAX_PROG_BYTES) {
					state = RX_MAGIC_0;
				} else if (payload_len == 0U) {
					crc_pos = 0U;
					state = RX_CRC;
				} else {
					payload_pos = 0U;
					state = RX_PAYLOAD;
				}
			}
			break;

		case RX_PAYLOAD:
			g_rx_payload[payload_pos++] = byte;
			if (payload_pos == payload_len) {
				crc_pos = 0U;
				state = RX_CRC;
			}
			break;

		case RX_CRC:
			crc_bytes[crc_pos++] = byte;
			if (crc_pos == 2U) {
				uint16_t rx_crc = get_le16(crc_bytes);
				uint16_t calc = crc16_ccitt_update(0xFFFFU, hdr, 4U);
				if (payload_len > 0U) {
					calc = crc16_ccitt_update(calc, g_rx_payload, payload_len);
				}

				if (rx_crc == calc) {
					handle_command(hdr[0], hdr[1], g_rx_payload, payload_len);
				} else {
					uint8_t err = 0xCEU;
					send_frame(RSP_ERROR, hdr[1], &err, 1U);
				}
				state = RX_MAGIC_0;
			}
			break;
		}
	}
}
