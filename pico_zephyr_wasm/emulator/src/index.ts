import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeBlock } from 'uf2';

import { bootromB1 } from '../../submodules/rp2040js/demo/bootrom.js';
import { IGDBTarget } from '../../submodules/rp2040js/src/gdb/gdb-target.js';
import { GDBTCPServer } from '../../submodules/rp2040js/src/gdb/gdb-tcp-server.js';
import { ConsoleLogger, LogLevel, RP2040, Simulator, USBCDC } from '../../submodules/rp2040js/src/index.js';

import { I2CBusWithAnalyzer } from './i2c-bus-analyzer.js';
import { VirtualI2CRegisterDevice } from './virtual-i2c-device.js';
import { FirmwareFlavor, LogicAnalyzerWebServer, UsbPacketTelemetry } from './web-server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function findRepoRoot(startDir: string): string {
  let cur = startDir;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(cur, 'submodules')) && fs.existsSync(path.join(cur, 'firmware'))) {
      return cur;
    }
    cur = path.dirname(cur);
  }
  return path.resolve(startDir, '..', '..');
}
const REPO_ROOT = findRepoRoot(__dirname);

function getArgValue(flag: string, envKey: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return process.env[envKey] ?? fallback;
}

const FW_UF2_MAP: Record<FirmwareFlavor, string> = {
  zephyr: path.join(REPO_ROOT, 'build', 'zephyr', 'zephyr.uf2'),
  baremetal: path.join(REPO_ROOT, 'build_baremetal', 'baremetal_wasm3.uf2'),
};

const initialFlavorRaw = getArgValue('--fw', 'PICO_FW', 'zephyr').toLowerCase();
let activeFlavor: FirmwareFlavor = initialFlavorRaw === 'baremetal' ? 'baremetal' : 'zephyr';
const customUf2Arg = getArgValue('--uf2', 'PICO_UF2_PATH', '');

const usbSocketPath = getArgValue('--usb-sock', 'PICO_USB_SOCK', '/tmp/pico_usb_cdc.sock');
const webPort = Number(getArgValue('--web-port', 'PICO_WEB_PORT', '8080'));
const gdbPort = Number(getArgValue('--gdb-port', 'PICO_GDB_PORT', '3333'));
const vcdPath = path.resolve(REPO_ROOT, getArgValue('--vcd', 'PICO_VCD_PATH', 'i2c_capture.vcd'));
const waitForGdb = process.argv.includes('--wait-gdb');

function resolveUf2ForFlavor(flavor: FirmwareFlavor): string {
  if (customUf2Arg && flavor === activeFlavor && !hasSwitchedOnce) {
    return path.resolve(REPO_ROOT, customUf2Arg);
  }
  return FW_UF2_MAP[flavor];
}

function loadUf2Image(filename: string, flash: Uint8Array): number {
  const fd = fs.openSync(filename, 'r');
  const blockBuf = new Uint8Array(512);
  let totalBytes = 0;
  while (fs.readSync(fd, blockBuf) === blockBuf.length) {
    const block = decodeBlock(blockBuf);
    const flashOffset = block.flashAddress - 0x10000000;
    if (flashOffset >= 0 && flashOffset + block.payload.length <= flash.length) {
      flash.set(block.payload, flashOffset);
      totalBytes += block.payload.length;
    }
  }
  fs.closeSync(fd);
  return totalBytes;
}

function decodeUsbFrameSummary(direction: 'host_to_fw' | 'fw_to_host', bytes: number[]): UsbPacketTelemetry | null {
  if (bytes.length < 2) return null;
  let cmd = 0;
  let seq = 0;
  let cmdName = direction === 'host_to_fw' ? 'USB_OUT_RAW' : 'USB_IN_RAW';
  for (let i = 0; i + 5 < bytes.length; i++) {
    if (bytes[i] === 0xa5 && bytes[i + 1] === 0x5a) {
      cmd = bytes[i + 2];
      seq = bytes[i + 3];
      cmdName =
        cmd === 0x01 ? 'CMD_PING' :
        cmd === 0x02 ? 'CMD_EXEC_FLOW' :
        cmd === 0x81 ? 'RSP_PONG' :
        cmd === 0x82 ? 'RSP_EXEC_FLOW' :
        cmd === 0xff ? 'RSP_ERROR' : `CMD_0x${cmd.toString(16)}`;
      break;
    }
  }
  const hexPreview = bytes
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(' ') + (bytes.length > 16 ? ' ...' : '');
  return {
    timestampMs: Date.now(),
    direction,
    byteLength: bytes.length,
    cmd,
    cmdName,
    seq,
    hexPreview,
  };
}

class HotSwapGDBTarget implements IGDBTarget {
  constructor(public inner: Simulator) {}
  get rp2040(): RP2040 {
    return this.inner.rp2040;
  }
  get executing(): boolean {
    return this.inner.executing;
  }
  execute(): void {
    this.inner.execute();
  }
  stop(): void {
    this.inner.stop();
  }
}

let hasSwitchedOnce = false;
let activeUf2Path = resolveUf2ForFlavor(activeFlavor);
if (!fs.existsSync(activeUf2Path)) {
  console.error(`[emulator] Firmware UF2 not found at ${activeUf2Path}`);
  process.exit(1);
}

const activeHostSockets = new Set<net.Socket>();
const pendingHostTxBytes: number[] = [];
let activeCdc: USBCDC | null = null;
let usbConfigured = false;
let webServer!: LogicAnalyzerWebServer;

function flushHostBytesToUsb() {
  if (!usbConfigured || !activeCdc) return;
  while (pendingHostTxBytes.length > 0 && !activeCdc.txFIFO.full) {
    const b = pendingHostTxBytes.shift()!;
    activeCdc.sendSerialByte(b);
  }
  if (pendingHostTxBytes.length > 0) {
    setTimeout(flushHostBytesToUsb, 2);
  }
}

function createSimulatorInstance(flavor: FirmwareFlavor, uf2File: string) {
  const sim = new Simulator();
  const mcu = sim.rp2040;
  mcu.loadBootrom(bootromB1);
  mcu.logger = new ConsoleLogger(LogLevel.Error);

  const loadedBytes = loadUf2Image(uf2File, mcu.flash);
  console.log(`[emulator] [${flavor}] Loaded ${loadedBytes} bytes from ${uf2File}`);

  const analyzer = new I2CBusWithAnalyzer(mcu, mcu.i2c[0]);
  const sensor = new VirtualI2CRegisterDevice(mcu, 0x42);
  analyzer.registerDevice(sensor);

  mcu.uart[0].onByte = (byte: number) => {
    const ch = String.fromCharCode(byte);
    process.stdout.write(ch);
    webServer?.appendUartLog(ch);
  };

  usbConfigured = false;
  const cdc = new USBCDC(mcu.usbCtrl);
  activeCdc = cdc;

  cdc.onDeviceConnected = () => {
    usbConfigured = true;
    console.log(`[emulator] [${flavor}] USB CDC-ACM enumerated & ready`);
    webServer?.setUsbConnected(true);
    flushHostBytesToUsb();
  };

  let rxAccumulator: number[] = [];
  let rxTimer: ReturnType<typeof setTimeout> | null = null;

  cdc.onSerialData = (data: Uint8Array) => {
    if (data.length === 0) return;
    const buf = Buffer.from(data);
    for (const sock of activeHostSockets) {
      if (!sock.destroyed) {
        sock.write(buf);
      }
    }
    rxAccumulator.push(...data);
    if (rxTimer) clearTimeout(rxTimer);
    rxTimer = setTimeout(() => {
      const pkt = decodeUsbFrameSummary('fw_to_host', rxAccumulator);
      if (pkt) webServer?.recordUsbPacket(pkt);
      rxAccumulator = [];
    }, 8);
  };

  mcu.core.PC = 0x10000000;
  return { sim, analyzer, sensor };
}

const initial = createSimulatorInstance(activeFlavor, activeUf2Path);
const gdbTarget = new HotSwapGDBTarget(initial.sim);

webServer = new LogicAnalyzerWebServer(
  webPort,
  initial.analyzer,
  initial.sensor,
  vcdPath,
  {
    getActiveFirmware: () => ({ flavor: activeFlavor, uf2Path: activeUf2Path }),
    switchFirmware: async (nextFlavor: FirmwareFlavor) => {
      hasSwitchedOnce = true;
      const nextUf2 = FW_UF2_MAP[nextFlavor];
      if (!fs.existsSync(nextUf2)) {
        throw new Error(`Firmware image missing: ${nextUf2}`);
      }
      gdbTarget.inner.stop();
      pendingHostTxBytes.length = 0;

      activeFlavor = nextFlavor;
      activeUf2Path = nextUf2;

      const next = createSimulatorInstance(nextFlavor, nextUf2);
      gdbTarget.inner = next.sim;
      webServer.bindHardwareInstance(next.analyzer, next.sensor);
      webServer.notifyFirmwareSwitched(nextFlavor, nextUf2);

      next.sim.execute();
      return { flavor: activeFlavor, uf2Path: activeUf2Path };
    },
  },
);
webServer.bindHardwareInstance(initial.analyzer, initial.sensor);
await webServer.start();
console.log(`[emulator] Web UI Logic Analyzer listening on http://127.0.0.1:${webPort}`);

if (fs.existsSync(usbSocketPath)) {
  fs.unlinkSync(usbSocketPath);
}

const usbUnixServer = net.createServer((socket) => {
  activeHostSockets.add(socket);
  socket.on('data', (chunk: Buffer) => {
    const bytes = Array.from(chunk);
    const pkt = decodeUsbFrameSummary('host_to_fw', bytes);
    if (pkt) {
      webServer.recordUsbPacket(pkt);
    }
    for (const byte of bytes) {
      pendingHostTxBytes.push(byte);
    }
    flushHostBytesToUsb();
  });
  socket.on('close', () => activeHostSockets.delete(socket));
  socket.on('error', () => activeHostSockets.delete(socket));
});

usbUnixServer.listen(usbSocketPath, () => {
  console.log(`[emulator] USB CDC Unix Socket bridged at ${usbSocketPath}`);
});

const gdbServer = new GDBTCPServer(gdbTarget, gdbPort);
console.log(`[emulator] GDB TCP Server listening on 127.0.0.1:${gdbServer.port}`);

function shutdown() {
  gdbTarget.stop();
  usbUnixServer.close();
  webServer.close();
  if (fs.existsSync(usbSocketPath)) {
    try {
      fs.unlinkSync(usbSocketPath);
    } catch {
      // ignore
    }
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (waitForGdb) {
  console.log(`[emulator] Halted at reset vector; waiting for GDB attach on :${gdbPort}...`);
} else {
  initial.sim.execute();
}
