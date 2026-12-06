#ifndef PICO_ZEPHYR_WASM_PROTOCOL_H_
#define PICO_ZEPHYR_WASM_PROTOCOL_H_

#include <stddef.h>
#include <stdint.h>

#define FRAME_MAGIC_0          0xA5U
#define FRAME_MAGIC_1          0x5AU

#define CMD_PING               0x01U
#define CMD_EXEC_FLOW          0x02U

#define RSP_PONG               0x81U
#define RSP_EXEC_FLOW          0x82U
#define RSP_ERROR              0xFFU

#define WASM_PROG_OFFSET       0x0100U
#define WASM_MAX_PROG_BYTES    4096U
#define MAX_TRACE_EVENTS       64U

struct wasm_trace_event {
	uint16_t pc;
	uint8_t tag;
	uint8_t reserved;
	int32_t value;
};

static inline uint16_t crc16_ccitt_update(uint16_t crc, const uint8_t *data, size_t len)
{
	for (size_t i = 0; i < len; i++) {
		crc ^= (uint16_t)data[i] << 8;
		for (int bit = 0; bit < 8; bit++) {
			if (crc & 0x8000U) {
				crc = (uint16_t)((crc << 1) ^ 0x1021U);
			} else {
				crc <<= 1;
			}
		}
	}
	return crc;
}

static inline uint16_t crc16_ccitt(const uint8_t *data, size_t len)
{
	return crc16_ccitt_update(0xFFFFU, data, len);
}

#endif /* PICO_ZEPHYR_WASM_PROTOCOL_H_ */
