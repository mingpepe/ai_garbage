import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '..', '..', 'emulator', 'package.json'));
const wabtFactory = require('wabt');
const watPath = path.join(__dirname, 'vm.wat');
const wasmOutPath = path.join(__dirname, 'vm.wasm');
const headerOutPath = path.join(__dirname, '..', 'src', 'vm_wasm.h');

const wabt = await wabtFactory();
const watSource = fs.readFileSync(watPath, 'utf8');
const parsed = wabt.parseWat('vm.wat', watSource);
parsed.validate();
const { buffer } = parsed.toBinary({ write_debug_names: true });

fs.mkdirSync(path.dirname(headerOutPath), { recursive: true });
fs.writeFileSync(wasmOutPath, buffer);

const hexLines = [];
for (let i = 0; i < buffer.length; i += 12) {
  const slice = Array.from(buffer.subarray(i, Math.min(i + 12, buffer.length)))
    .map((b) => `0x${b.toString(16).padStart(2, '0')}`)
    .join(', ');
  hexLines.push(`    ${slice},`);
}

const header = `/* Auto-generated from firmware/wasm/vm.wat - DO NOT EDIT */
#ifndef PICO_ZEPHYR_WASM_VM_WASM_H_
#define PICO_ZEPHYR_WASM_VM_WASM_H_

#include <stdint.h>

static const uint8_t g_vm_wasm[] = {
${hexLines.join('\n')}
};

static const uint32_t g_vm_wasm_len = ${buffer.length}U;

#endif /* PICO_ZEPHYR_WASM_VM_WASM_H_ */
`;

fs.writeFileSync(headerOutPath, header, 'utf8');
console.log(`Generated ${wasmOutPath} (${buffer.length} bytes) and ${headerOutPath}`);
