#include "wasm_engine.h"
#include "vm_wasm.h"

#include <errno.h>
#include <string.h>
#include <zephyr/drivers/i2c.h>
#include <zephyr/kernel.h>
#include <zephyr/sys/printk.h>

#include "wasm3.h"

#define WASM3_STACK_BYTES 8192U

static const struct device *g_i2c_dev;
static IM3Environment g_env;
static IM3Runtime g_runtime;
static IM3Module g_module;
static IM3Function g_fn_run;
static struct wasm_exec_result *g_active_result;

m3ApiRawFunction(host_i2c_write_reg)
{
	m3ApiReturnType(int32_t);
	m3ApiGetArg(int32_t, addr);
	m3ApiGetArg(int32_t, reg);
	m3ApiGetArg(int32_t, val);

	if (g_i2c_dev == NULL) {
		m3ApiReturn(-ENODEV);
	}

	uint8_t buf[2] = { (uint8_t)(reg & 0xFF), (uint8_t)(val & 0xFF) };
	int rc = i2c_write(g_i2c_dev, buf, sizeof(buf), (uint16_t)(addr & 0x7F));

	printk("[wasm3->i2c] WRITE addr=0x%02x reg=0x%02x val=0x%02x rc=%d\n",
	       (unsigned int)(addr & 0x7F), (unsigned int)buf[0], (unsigned int)buf[1], rc);

	m3ApiReturn((int32_t)rc);
}

m3ApiRawFunction(host_i2c_read_reg)
{
	m3ApiReturnType(int32_t);
	m3ApiGetArg(int32_t, addr);
	m3ApiGetArg(int32_t, reg);

	if (g_i2c_dev == NULL) {
		m3ApiReturn(-ENODEV);
	}

	uint8_t reg_u8 = (uint8_t)(reg & 0xFF);
	uint8_t val_u8 = 0;
	int rc = i2c_write_read(g_i2c_dev, (uint16_t)(addr & 0x7F),
				&reg_u8, 1U, &val_u8, 1U);

	printk("[wasm3->i2c] READ  addr=0x%02x reg=0x%02x -> val=0x%02x rc=%d\n",
	       (unsigned int)(addr & 0x7F), (unsigned int)reg_u8, (unsigned int)val_u8, rc);

	if (rc < 0) {
		m3ApiReturn((int32_t)rc);
	}
	m3ApiReturn((int32_t)val_u8);
}

m3ApiRawFunction(host_delay_ms)
{
	m3ApiGetArg(int32_t, ms);

	if (ms > 0) {
		printk("[wasm3->rtos] DELAY %d ms\n", (int)ms);
		k_msleep(ms);
	}
	m3ApiSuccess();
}

m3ApiRawFunction(host_emit_trace)
{
	m3ApiGetArg(int32_t, pc);
	m3ApiGetArg(int32_t, tag);
	m3ApiGetArg(int32_t, val);

	printk("[wasm3->trace] pc=%d tag=%d val=%d (0x%x)\n",
	       (int)pc, (int)tag, (int)val, (unsigned int)val);

	if (g_active_result != NULL && g_active_result->trace_count < MAX_TRACE_EVENTS) {
		struct wasm_trace_event *ev =
			&g_active_result->traces[g_active_result->trace_count++];
		ev->pc = (uint16_t)pc;
		ev->tag = (uint8_t)tag;
		ev->reserved = 0U;
		ev->value = val;
	}
	m3ApiSuccess();
}

int wasm_engine_init(const struct device *i2c_dev)
{
	M3Result res;

	g_i2c_dev = i2c_dev;

	g_env = m3_NewEnvironment();
	if (g_env == NULL) {
		printk("[wasm3] m3_NewEnvironment failed\n");
		return -ENOMEM;
	}

	g_runtime = m3_NewRuntime(g_env, WASM3_STACK_BYTES, NULL);
	if (g_runtime == NULL) {
		printk("[wasm3] m3_NewRuntime failed\n");
		return -ENOMEM;
	}

	res = m3_ParseModule(g_env, &g_module, g_vm_wasm, g_vm_wasm_len);
	if (res != m3Err_none) {
		printk("[wasm3] m3_ParseModule failed: %s\n", res);
		return -EINVAL;
	}

	res = m3_LoadModule(g_runtime, g_module);
	if (res != m3Err_none) {
		printk("[wasm3] m3_LoadModule failed: %s\n", res);
		return -ENOMEM;
	}

	res = m3_LinkRawFunction(g_module, "env", "i2c_write_reg", "i(iii)", &host_i2c_write_reg);
	if (res != m3Err_none) {
		printk("[wasm3] Link i2c_write_reg failed: %s\n", res);
		return -EINVAL;
	}

	res = m3_LinkRawFunction(g_module, "env", "i2c_read_reg", "i(ii)", &host_i2c_read_reg);
	if (res != m3Err_none) {
		printk("[wasm3] Link i2c_read_reg failed: %s\n", res);
		return -EINVAL;
	}

	res = m3_LinkRawFunction(g_module, "env", "delay_ms", "v(i)", &host_delay_ms);
	if (res != m3Err_none) {
		printk("[wasm3] Link delay_ms failed: %s\n", res);
		return -EINVAL;
	}

	res = m3_LinkRawFunction(g_module, "env", "emit_trace", "v(iii)", &host_emit_trace);
	if (res != m3Err_none) {
		printk("[wasm3] Link emit_trace failed: %s\n", res);
		return -EINVAL;
	}

	res = m3_FindFunction(&g_fn_run, g_runtime, "run_program");
	if (res != m3Err_none) {
		printk("[wasm3] FindFunction(run_program) failed: %s\n", res);
		return -ENOENT;
	}

	printk("[wasm3] Interpreter VM initialized (%u bytes Wasm bytecode)\n", g_vm_wasm_len);
	return 0;
}

int wasm_engine_execute(const uint8_t *bytecode, uint16_t byte_len, struct wasm_exec_result *out)
{
	if (bytecode == NULL || out == NULL) {
		return -EINVAL;
	}

	memset(out, 0, sizeof(*out));

	if (byte_len == 0U || (byte_len % 8U) != 0U || byte_len > WASM_MAX_PROG_BYTES) {
		out->vm_status = -EINVAL;
		return -EINVAL;
	}

	size_t mem_size = 0;
	uint8_t *mem = m3_GetMemory(g_module, &mem_size, 0);

	if (mem == NULL || (WASM_PROG_OFFSET + byte_len) > mem_size) {
		out->vm_status = -ENOMEM;
		return -ENOMEM;
	}

	memcpy(mem + WASM_PROG_OFFSET, bytecode, byte_len);

	uint32_t instr_count = byte_len / 8U;
	g_active_result = out;

	M3Result res = m3_CallV(g_fn_run, (uint32_t)WASM_PROG_OFFSET, instr_count);
	g_active_result = NULL;

	if (res != m3Err_none) {
		M3ErrorInfo err_info;
		m3_GetErrorInfo(g_runtime, &err_info);
		printk("[wasm3] Trap during execution: %s (%s)\n",
		       res, err_info.message ? err_info.message : "");
		out->vm_status = -EFAULT;
		return -EFAULT;
	}

	int32_t ret_val = 0;
	res = m3_GetResultsV(g_fn_run, &ret_val);
	if (res != m3Err_none) {
		out->vm_status = -EFAULT;
		return -EFAULT;
	}

	out->vm_status = 0;
	out->return_value = ret_val;
	return 0;
}
