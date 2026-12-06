#include <string.h>
#include <zephyr/device.h>
#include <zephyr/drivers/i2c.h>
#include <zephyr/drivers/uart.h>
#include <zephyr/kernel.h>
#include <zephyr/sys/byteorder.h>
#include <zephyr/sys/printk.h>
#include <zephyr/sys/ring_buffer.h>
#include <zephyr/usb/usb_device.h>

#include "protocol.h"
#include "wasm_engine.h"

#define RX_RING_SIZE 4352U
#define MAX_TX_FRAME 1024U

RING_BUF_DECLARE(g_usb_rx_rb, RX_RING_SIZE);
static K_SEM_DEFINE(g_usb_rx_sem, 0, 1);

enum rx_state {
	RX_WAIT_MAGIC_0 = 0,
	RX_WAIT_MAGIC_1,
	RX_READ_HEADER,
	RX_READ_PAYLOAD,
	RX_READ_CRC,
};

static uint8_t g_rx_payload[WASM_MAX_PROG_BYTES];
static uint8_t g_tx_frame[MAX_TX_FRAME];
static struct wasm_exec_result g_exec_res;

static void cdc_uart_isr(const struct device *dev, void *user_data)
{
	ARG_UNUSED(user_data);

	while (uart_irq_update(dev) && uart_irq_is_pending(dev)) {
		if (uart_irq_rx_ready(dev)) {
			uint8_t buf[64];
			int recv_len = uart_fifo_read(dev, buf, sizeof(buf));

			if (recv_len > 0) {
				ring_buf_put(&g_usb_rx_rb, buf, (uint32_t)recv_len);
				k_sem_give(&g_usb_rx_sem);
			}
		}
	}
}

static void cdc_send_bytes(const struct device *cdc_dev, const uint8_t *data, size_t len)
{
	size_t offset = 0;

	while (offset < len) {
		int sent = uart_fifo_fill(cdc_dev, data + offset, (int)(len - offset));
		if (sent > 0) {
			offset += (size_t)sent;
		} else {
			k_msleep(1);
		}
	}
}

static void send_frame(const struct device *cdc_dev, uint8_t cmd, uint8_t seq,
		       const uint8_t *payload, uint16_t payload_len)
{
	if ((size_t)payload_len + 8U > sizeof(g_tx_frame)) {
		return;
	}

	g_tx_frame[0] = FRAME_MAGIC_0;
	g_tx_frame[1] = FRAME_MAGIC_1;
	g_tx_frame[2] = cmd;
	g_tx_frame[3] = seq;
	sys_put_le16(payload_len, &g_tx_frame[4]);

	if (payload_len > 0U && payload != NULL) {
		memcpy(&g_tx_frame[6], payload, payload_len);
	}

	uint16_t crc = crc16_ccitt(&g_tx_frame[2], (size_t)payload_len + 4U);
	sys_put_le16(crc, &g_tx_frame[6U + payload_len]);

	cdc_send_bytes(cdc_dev, g_tx_frame, (size_t)payload_len + 8U);
}

static void handle_command(const struct device *cdc_dev, uint8_t cmd, uint8_t seq,
			   const uint8_t *payload, uint16_t len)
{
	if (cmd == CMD_PING) {
		static const char pong_msg[] = "ZEPHYR_WASM3_READY";
		send_frame(cdc_dev, RSP_PONG, seq,
			   (const uint8_t *)pong_msg, (uint16_t)(sizeof(pong_msg) - 1U));
		return;
	}

	if (cmd == CMD_EXEC_FLOW) {
		printk("[usb] Executing workflow (%u bytes, %u instructions) seq=%u\n",
		       len, len / 8U, seq);

		wasm_engine_execute(payload, len, &g_exec_res);

		/*
		 * Response layout:
		 *   [0..3]  vm_status    (int32 LE)
		 *   [4..7]  return_value (int32 LE)
		 *   [8..9]  trace_count  (uint16 LE)
		 *   [10..]  traces       (trace_count * 8 bytes)
		 */
		uint8_t rsp_buf[10U + MAX_TRACE_EVENTS * 8U];
		uint16_t count = g_exec_res.trace_count;
		if (count > MAX_TRACE_EVENTS) {
			count = MAX_TRACE_EVENTS;
		}

		sys_put_le32((uint32_t)g_exec_res.vm_status, &rsp_buf[0]);
		sys_put_le32((uint32_t)g_exec_res.return_value, &rsp_buf[4]);
		sys_put_le16(count, &rsp_buf[8]);

		for (uint16_t i = 0; i < count; i++) {
			size_t off = 10U + (size_t)i * 8U;
			sys_put_le16(g_exec_res.traces[i].pc, &rsp_buf[off]);
			rsp_buf[off + 2U] = g_exec_res.traces[i].tag;
			rsp_buf[off + 3U] = 0U;
			sys_put_le32((uint32_t)g_exec_res.traces[i].value, &rsp_buf[off + 4U]);
		}

		uint16_t rsp_len = (uint16_t)(10U + count * 8U);
		printk("[usb] Workflow complete: vm_status=%d ret=%d traces=%u\n",
		       (int)g_exec_res.vm_status, (int)g_exec_res.return_value, count);
		send_frame(cdc_dev, RSP_EXEC_FLOW, seq, rsp_buf, rsp_len);
		return;
	}

	uint8_t err_code = cmd;
	send_frame(cdc_dev, RSP_ERROR, seq, &err_code, 1U);
}

int main(void)
{
	printk("\n=== RP2040 Zephyr + Wasm3 I2C Controller Booting ===\n");

	const struct device *i2c_dev = DEVICE_DT_GET(DT_NODELABEL(i2c0));
	if (!device_is_ready(i2c_dev)) {
		printk("[err] i2c0 device not ready\n");
		return -1;
	}
	printk("[init] i2c0 ready\n");

	int rc = wasm_engine_init(i2c_dev);
	if (rc != 0) {
		printk("[err] wasm_engine_init failed: %d\n", rc);
		return rc;
	}

	const struct device *cdc_dev = DEVICE_DT_GET_ONE(zephyr_cdc_acm_uart);
	if (!device_is_ready(cdc_dev)) {
		printk("[err] CDC ACM device not ready\n");
		return -1;
	}

	rc = usb_enable(NULL);
	if (rc != 0) {
		printk("[err] usb_enable failed: %d\n", rc);
		return rc;
	}

	uart_irq_callback_user_data_set(cdc_dev, cdc_uart_isr, NULL);
	uart_irq_rx_enable(cdc_dev);
	printk("[init] USB CDC-ACM enabled; waiting for host frames...\n");

	enum rx_state state = RX_WAIT_MAGIC_0;
	uint8_t hdr[4] = { 0 };
	uint16_t hdr_pos = 0;
	uint16_t payload_len = 0;
	uint16_t payload_pos = 0;
	uint8_t crc_bytes[2] = { 0 };
	uint16_t crc_pos = 0;

	while (1) {
		uint8_t byte;
		if (ring_buf_get(&g_usb_rx_rb, &byte, 1U) == 0U) {
			k_sem_take(&g_usb_rx_sem, K_MSEC(50));
			continue;
		}

		switch (state) {
		case RX_WAIT_MAGIC_0:
			if (byte == FRAME_MAGIC_0) {
				state = RX_WAIT_MAGIC_1;
			}
			break;

		case RX_WAIT_MAGIC_1:
			if (byte == FRAME_MAGIC_1) {
				hdr_pos = 0U;
				state = RX_READ_HEADER;
			} else if (byte != FRAME_MAGIC_0) {
				state = RX_WAIT_MAGIC_0;
			}
			break;

		case RX_READ_HEADER:
			hdr[hdr_pos++] = byte;
			if (hdr_pos == 4U) {
				payload_len = sys_get_le16(&hdr[2]);
				if (payload_len > WASM_MAX_PROG_BYTES) {
					printk("[usb] Invalid payload_len=%u\n", payload_len);
					state = RX_WAIT_MAGIC_0;
				} else if (payload_len == 0U) {
					crc_pos = 0U;
					state = RX_READ_CRC;
				} else {
					payload_pos = 0U;
					state = RX_READ_PAYLOAD;
				}
			}
			break;

		case RX_READ_PAYLOAD:
			g_rx_payload[payload_pos++] = byte;
			if (payload_pos == payload_len) {
				crc_pos = 0U;
				state = RX_READ_CRC;
			}
			break;

		case RX_READ_CRC:
			crc_bytes[crc_pos++] = byte;
			if (crc_pos == 2U) {
				uint16_t rx_crc = sys_get_le16(crc_bytes);
				uint16_t calc = crc16_ccitt_update(0xFFFFU, hdr, 4U);
				if (payload_len > 0U) {
					calc = crc16_ccitt_update(calc, g_rx_payload, payload_len);
				}

				if (rx_crc == calc) {
					handle_command(cdc_dev, hdr[0], hdr[1],
						       g_rx_payload, payload_len);
				} else {
					printk("[usb] CRC mismatch rx=0x%04x calc=0x%04x\n",
					       rx_crc, calc);
					uint8_t err = 0xCEU;
					send_frame(cdc_dev, RSP_ERROR, hdr[1], &err, 1U);
				}
				state = RX_WAIT_MAGIC_0;
			}
			break;
		}
	}

	return 0;
}
