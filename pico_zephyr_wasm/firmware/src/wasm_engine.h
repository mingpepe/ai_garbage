#ifndef PICO_ZEPHYR_WASM_ENGINE_H_
#define PICO_ZEPHYR_WASM_ENGINE_H_

#include <stdint.h>
#include <zephyr/device.h>
#include "protocol.h"

struct wasm_exec_result {
	int32_t vm_status;
	int32_t return_value;
	uint16_t trace_count;
	struct wasm_trace_event traces[MAX_TRACE_EVENTS];
};

int wasm_engine_init(const struct device *i2c_dev);
int wasm_engine_execute(const uint8_t *bytecode, uint16_t byte_len, struct wasm_exec_result *out);

#endif /* PICO_ZEPHYR_WASM_ENGINE_H_ */
