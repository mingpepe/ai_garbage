import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { I2CBusWithAnalyzer, I2CTransactionRecord } from './i2c-bus-analyzer.js';
import { VirtualI2CRegisterDevice } from './virtual-i2c-device.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function resolvePublicHtml(startDir: string): string {
  let cur = startDir;
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(cur, 'emulator', 'public', 'index.html');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const localCandidate = path.join(cur, 'public', 'index.html');
    if (fs.existsSync(localCandidate)) {
      return localCandidate;
    }
    cur = path.dirname(cur);
  }
  return path.join(startDir, '..', 'public', 'index.html');
}
const PUBLIC_HTML = resolvePublicHtml(__dirname);

export type FirmwareFlavor = 'zephyr' | 'baremetal';

export interface UsbPacketTelemetry {
  timestampMs: number;
  direction: 'host_to_fw' | 'fw_to_host';
  byteLength: number;
  cmd: number;
  cmdName: string;
  seq: number;
  hexPreview: string;
}

export interface EmulatorControlHooks {
  getActiveFirmware: () => { flavor: FirmwareFlavor; uf2Path: string };
  switchFirmware: (flavor: FirmwareFlavor) => Promise<{ flavor: FirmwareFlavor; uf2Path: string }>;
}

export class LogicAnalyzerWebServer {
  private readonly server: http.Server;
  private readonly wss: WebSocketServer;
  private uartHistory = '';
  private usbConnected = false;
  private usbPackets: UsbPacketTelemetry[] = [];
  private analyzer!: I2CBusWithAnalyzer;
  private slaveDevice!: VirtualI2CRegisterDevice;

  constructor(
    private readonly port: number,
    analyzer: I2CBusWithAnalyzer,
    slaveDevice: VirtualI2CRegisterDevice,
    private readonly vcdOutputPath: string,
    private readonly hooks: EmulatorControlHooks,
  ) {
    this.server = http.createServer((req, res) => this.handleHttp(req, res));
    this.wss = new WebSocketServer({ server: this.server, path: '/ws' });
    this.bindHardwareInstance(analyzer, slaveDevice);

    this.wss.on('connection', (ws) => {
      const fw = this.hooks.getActiveFirmware();
      this.sendJson(ws, {
        type: 'snapshot',
        firmware: fw.flavor,
        uf2Path: fw.uf2Path,
        transactions: this.analyzer.getTransactions(),
        usbPackets: this.usbPackets.slice(-50),
        registers: Array.from(this.slaveDevice.regs),
        uartLog: this.uartHistory,
        usbConnected: this.usbConnected,
      });
    });
  }

  bindHardwareInstance(analyzer: I2CBusWithAnalyzer, slaveDevice: VirtualI2CRegisterDevice) {
    this.analyzer = analyzer;
    this.slaveDevice = slaveDevice;

    this.analyzer.onTransaction = (tx: I2CTransactionRecord) => {
      try {
        fs.writeFileSync(this.vcdOutputPath, this.analyzer.exportVcd(), 'utf8');
      } catch {
        // Non-fatal
      }
      this.broadcast({ type: 'i2c_tx', tx });
    };

    this.slaveDevice.onRegistersChanged = (regs, lastReg) => {
      this.broadcast({
        type: 'regs',
        registers: Array.from(regs),
        lastReg,
      });
    };
  }

  notifyFirmwareSwitched(flavor: FirmwareFlavor, uf2Path: string) {
    this.uartHistory = '';
    this.usbConnected = false;
    this.usbPackets = [];
    this.broadcast({
      type: 'fw_switched',
      firmware: flavor,
      uf2Path,
      registers: Array.from(this.slaveDevice.regs),
    });
  }

  recordUsbPacket(pkt: UsbPacketTelemetry) {
    this.usbPackets.push(pkt);
    if (this.usbPackets.length > 200) {
      this.usbPackets.shift();
    }
    this.broadcast({ type: 'usb_packet', packet: pkt });
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, '127.0.0.1', () => {
        this.server.removeListener('error', reject);
        resolve();
      });
    });
  }

  close() {
    this.wss.close();
    this.server.close();
  }

  appendUartLog(text: string) {
    this.uartHistory += text;
    if (this.uartHistory.length > 32768) {
      this.uartHistory = this.uartHistory.slice(-32768);
    }
    this.broadcast({ type: 'uart', text });
  }

  setUsbConnected(connected: boolean) {
    this.usbConnected = connected;
    this.broadcast({ type: 'usb_state', connected });
  }

  private setCors(res: http.ServerResponse) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }

  private handleHttp(req: http.IncomingMessage, res: http.ServerResponse) {
    this.setCors(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = req.url ?? '/';
    if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
      const html = fs.readFileSync(PUBLIC_HTML, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && url === '/api/state') {
      const fw = this.hooks.getActiveFirmware();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          firmware: fw.flavor,
          uf2Path: fw.uf2Path,
          usbConnected: this.usbConnected,
          transactionCount: this.analyzer.getTransactions().length,
          transactions: this.analyzer.getTransactions(),
          usbPackets: this.usbPackets.slice(-50),
          registers: Array.from(this.slaveDevice.regs),
          uartLog: this.uartHistory,
        }),
      );
      return;
    }

    if (req.method === 'GET' && url === '/api/capture.vcd') {
      const vcd = this.analyzer.exportVcd();
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'attachment; filename="i2c_capture.vcd"',
      });
      res.end(vcd);
      return;
    }

    if (req.method === 'POST' && url === '/api/clear') {
      this.analyzer.clearCapture();
      this.usbPackets = [];
      this.broadcast({ type: 'cleared' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && url === '/api/switch-fw') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', async () => {
        try {
          const parsed = JSON.parse(body || '{}');
          const flavor: FirmwareFlavor =
            parsed.firmware === 'baremetal' ? 'baremetal' : 'zephyr';
          const info = await this.hooks.switchFirmware(flavor);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, ...info }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: String(err) }));
        }
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  }

  private sendJson(ws: WebSocket, payload: unknown) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  private broadcast(payload: unknown) {
    const msg = JSON.stringify(payload);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(msg);
      }
    }
  }
}
