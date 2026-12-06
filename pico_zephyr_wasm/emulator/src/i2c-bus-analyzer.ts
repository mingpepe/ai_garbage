import { IAlarm } from '../../submodules/rp2040js/src/clock/clock.js';
import { I2CMode, RP2040, RPI2C } from '../../submodules/rp2040js/src/index.js';
import { I2CSlaveDevice } from './virtual-i2c-device.js';

export interface LogicEdge {
  tNs: number;
  scl: 0 | 1;
  sda: 0 | 1;
}

export interface ProtocolAnnotation {
  startNs: number;
  endNs: number;
  kind: 'START' | 'RESTART' | 'ADDR' | 'ACK' | 'NACK' | 'DATA' | 'STOP';
  label: string;
  byteValue?: number;
}

export interface I2CTransactionRecord {
  id: number;
  startNs: number;
  endNs: number;
  address: number;
  summary: string;
  edges: LogicEdge[];
  annotations: ProtocolAnnotation[];
}

/**
 * Attaches virtual I2C slave devices to an RP2040 RPI2C peripheral and synthesizes
 * bit-accurate SCL/SDA digital waveforms timed from the RP2040 SimulationClock and
 * DW_apb_i2c SCL HCNT/LCNT dividers.
 */
export class I2CBusWithAnalyzer {
  private readonly devices = new Map<number, I2CSlaveDevice>();
  private activeDevice: I2CSlaveDevice | null = null;
  private activeAddress = 0;
  private activeMode: I2CMode = I2CMode.Write;

  private scl: 0 | 1 = 1;
  private sda: 0 | 1 = 1;
  private allEdges: LogicEdge[] = [{ tNs: 0, scl: 1, sda: 1 }];
  private transactions: I2CTransactionRecord[] = [];
  private nextTxId = 1;

  private currentTxStartNs: number | null = null;
  private currentTxEdges: LogicEdge[] = [];
  private currentAnnotations: ProtocolAnnotation[] = [];
  private currentSummaryParts: string[] = [];
  private writePhaseBytes: number[] = [];
  private readPhaseBytes: number[] = [];

  private readonly phaseAlarm: IAlarm;
  private pendingCallback: (() => void) | null = null;

  onTransaction?: (tx: I2CTransactionRecord) => void;

  constructor(
    private readonly mcu: RP2040,
    private readonly i2c: RPI2C,
  ) {
    this.phaseAlarm = this.mcu.clock.createAlarm(() => {
      const cb = this.pendingCallback;
      this.pendingCallback = null;
      cb?.();
    });

    this.wireCallbacks();
  }

  registerDevice(device: I2CSlaveDevice) {
    this.devices.set(device.address & 0x7f, device);
  }

  getTransactions(): I2CTransactionRecord[] {
    return this.transactions;
  }

  clearCapture() {
    const now = Math.round(this.mcu.clock.nanos);
    this.allEdges = [{ tNs: now, scl: this.scl, sda: this.sda }];
    this.transactions = [];
    this.nextTxId = 1;
  }

  private getTimingNs() {
    const clkSysHz = this.mcu.clkSys || 125_000_000;
    const cycleNs = 1e9 / clkSysHz;
    const tLowNs = Math.max(Math.round(this.i2c.sclLowPeriod * cycleNs), 1200);
    const tHighNs = Math.max(Math.round(this.i2c.sclHighPeriod * cycleNs), 1200);
    return { tLowNs, tHighNs, bitNs: tLowNs + tHighNs };
  }

  private recordState(tNs: number, scl: 0 | 1, sda: 0 | 1) {
    const t = Math.round(tNs);
    const prev = this.allEdges[this.allEdges.length - 1];
    if (prev && prev.scl === scl && prev.sda === sda) {
      return;
    }
    this.scl = scl;
    this.sda = sda;
    const edge: LogicEdge = { tNs: t, scl, sda };
    this.allEdges.push(edge);
    if (this.currentTxStartNs !== null) {
      this.currentTxEdges.push(edge);
    }
  }

  private flushSegmentSummary() {
    if (this.writePhaseBytes.length > 0 && this.activeMode === I2CMode.Write) {
      const hex = this.writePhaseBytes.map((b) => `0x${b.toString(16).padStart(2, '0')}`);
      if (this.writePhaseBytes.length >= 2) {
        this.currentSummaryParts.push(
          `W[0x${ this.addressHex() } reg ${hex[0]} <= ${hex.slice(1).join(' ')}]`,
        );
      } else {
        this.currentSummaryParts.push(`W[0x${this.addressHex()} reg ${hex[0]}]`);
      }
      this.writePhaseBytes = [];
    }
    if (this.readPhaseBytes.length > 0) {
      const hex = this.readPhaseBytes.map((b) => `0x${b.toString(16).padStart(2, '0')}`);
      this.currentSummaryParts.push(`R[0x${this.addressHex()} => ${hex.join(' ')}]`);
      this.readPhaseBytes = [];
    }
  }

  private addressHex() {
    return this.activeAddress.toString(16).padStart(2, '0');
  }

  /**
   * Synthesizes 8 MSB-first data bits + 1 ACK/NACK bit on SCL/SDA starting at baseNs.
   * Returns end timestamp in ns.
   */
  private clockFrame(
    baseNs: number,
    dataByte: number,
    ack: boolean,
    frameKind: 'ADDR' | 'DATA',
    frameLabel: string,
  ): number {
    const { tLowNs, tHighNs } = this.getTimingNs();
    let t = baseNs;
    const dataStartNs = t;

    for (let bitIdx = 7; bitIdx >= 0; bitIdx--) {
      const bitVal = ((dataByte >> bitIdx) & 1) as 0 | 1;
      // Pull SCL low, set SDA at quarter of tLow
      this.recordState(t, 0, this.sda);
      this.recordState(t + Math.round(tLowNs * 0.25), 0, bitVal);
      // Raise SCL high to sample SDA
      this.recordState(t + tLowNs, 1, bitVal);
      // Drop SCL low at end of bit
      t += tLowNs + tHighNs;
      this.recordState(t, 0, bitVal);
    }

    this.currentAnnotations.push({
      startNs: dataStartNs,
      endNs: t,
      kind: frameKind,
      label: frameLabel,
      byteValue: dataByte,
    });

    // 9th clock: ACK (SDA=0) or NACK (SDA=1)
    const ackStartNs = t;
    const ackSda: 0 | 1 = ack ? 0 : 1;
    this.recordState(t + Math.round(tLowNs * 0.25), 0, ackSda);
    this.recordState(t + tLowNs, 1, ackSda);
    t += tLowNs + tHighNs;
    this.recordState(t, 0, ackSda);

    this.currentAnnotations.push({
      startNs: ackStartNs,
      endNs: t,
      kind: ack ? 'ACK' : 'NACK',
      label: ack ? 'ACK' : 'NACK',
    });

    return t;
  }

  private scheduleCompletion(nowNs: number, endNs: number, fn: () => void) {
    const deltaNs = Math.max(endNs - nowNs, 100);
    this.pendingCallback = fn;
    this.phaseAlarm.schedule(deltaNs);
  }

  private wireCallbacks() {
    this.i2c.onStart = (repeatedStart: boolean) => {
      const nowNs = Math.round(this.mcu.clock.nanos);
      const { tLowNs, tHighNs } = this.getTimingNs();
      let t = nowNs;

      if (!repeatedStart || this.currentTxStartNs === null) {
        this.currentTxStartNs = nowNs;
        this.currentTxEdges = [{ tNs: nowNs, scl: 1, sda: 1 }];
        this.currentAnnotations = [];
        this.currentSummaryParts = [];
        this.writePhaseBytes = [];
        this.readPhaseBytes = [];

        // START condition: SDA 1 -> 0 while SCL == 1, then SCL 1 -> 0
        this.recordState(t, 1, 1);
        const sStart = t + Math.round(tHighNs * 0.3);
        this.recordState(sStart, 1, 0);
        t = sStart + Math.round(tHighNs * 0.7);
        this.recordState(t, 0, 0);

        this.currentAnnotations.push({
          startNs: nowNs,
          endNs: t,
          kind: 'START',
          label: 'S',
        });
      } else {
        this.flushSegmentSummary();
        // Repeated START (Sr): release SDA=1 while SCL=0, raise SCL=1, pull SDA=0, drop SCL=0
        const srStart = t;
        this.recordState(t + Math.round(tLowNs * 0.25), 0, 1);
        this.recordState(t + tLowNs, 1, 1);
        this.recordState(t + tLowNs + Math.round(tHighNs * 0.5), 1, 0);
        t = t + tLowNs + tHighNs;
        this.recordState(t, 0, 0);

        this.currentAnnotations.push({
          startNs: srStart,
          endNs: t,
          kind: 'RESTART',
          label: 'Sr',
        });
      }

      this.scheduleCompletion(nowNs, t, () => this.i2c.completeStart());
    };

    this.i2c.onConnect = (address: number, mode: I2CMode) => {
      const nowNs = Math.round(this.mcu.clock.nanos);
      const addr7 = address & 0x7f;
      this.activeAddress = addr7;
      this.activeMode = mode;
      this.activeDevice = this.devices.get(addr7) ?? null;

      const ack = this.activeDevice ? this.activeDevice.connect(mode) : false;
      const addrByte = (addr7 << 1) | (mode === I2CMode.Read ? 1 : 0);
      const rwStr = mode === I2CMode.Read ? 'R' : 'W';
      const endNs = this.clockFrame(
        nowNs,
        addrByte,
        ack,
        'ADDR',
        `0x${addr7.toString(16).padStart(2, '0')}+${rwStr}`,
      );

      if (!ack) {
        this.currentSummaryParts.push(`0x${this.addressHex()}+${rwStr} [NACK]`);
      }

      this.scheduleCompletion(nowNs, endNs, () => this.i2c.completeConnect(ack));
    };

    this.i2c.onWriteByte = (value: number) => {
      const nowNs = Math.round(this.mcu.clock.nanos);
      const byteVal = value & 0xff;
      const ack = this.activeDevice ? this.activeDevice.writeByte(byteVal) : false;
      this.writePhaseBytes.push(byteVal);

      const endNs = this.clockFrame(
        nowNs,
        byteVal,
        ack,
        'DATA',
        `0x${byteVal.toString(16).padStart(2, '0')}`,
      );

      this.scheduleCompletion(nowNs, endNs, () => this.i2c.completeWrite(ack));
    };

    this.i2c.onReadByte = (ack: boolean) => {
      const nowNs = Math.round(this.mcu.clock.nanos);
      const byteVal = this.activeDevice ? this.activeDevice.readByte(ack) & 0xff : 0xff;
      this.readPhaseBytes.push(byteVal);

      const endNs = this.clockFrame(
        nowNs,
        byteVal,
        ack,
        'DATA',
        `0x${byteVal.toString(16).padStart(2, '0')}`,
      );

      this.scheduleCompletion(nowNs, endNs, () => this.i2c.completeRead(byteVal));
    };

    this.i2c.onStop = () => {
      const nowNs = Math.round(this.mcu.clock.nanos);
      const { tLowNs, tHighNs } = this.getTimingNs();
      this.activeDevice?.stop();
      this.flushSegmentSummary();

      // STOP condition: ensure SDA=0 while SCL=0, raise SCL=1, then release SDA 0 -> 1
      let t = nowNs;
      const pStart = t;
      this.recordState(t + Math.round(tLowNs * 0.25), 0, 0);
      this.recordState(t + tLowNs, 1, 0);
      t = t + tLowNs + Math.round(tHighNs * 0.7);
      this.recordState(t, 1, 1);

      this.currentAnnotations.push({
        startNs: pStart,
        endNs: t,
        kind: 'STOP',
        label: 'P',
      });

      if (this.currentTxStartNs !== null) {
        const tx: I2CTransactionRecord = {
          id: this.nextTxId++,
          startNs: this.currentTxStartNs,
          endNs: t,
          address: this.activeAddress,
          summary: this.currentSummaryParts.join(' -> ') || `0x${this.addressHex()}`,
          edges: this.currentTxEdges,
          annotations: this.currentAnnotations,
        };
        this.transactions.push(tx);
        this.currentTxStartNs = null;
        this.onTransaction?.(tx);
      }

      this.activeDevice = null;
      this.scheduleCompletion(nowNs, t, () => this.i2c.completeStop());
    };
  }

  exportVcd(): string {
    const lines: string[] = [
      '$date',
      `  ${new Date().toISOString()}`,
      '$end',
      '$version',
      '  pico_zephyr_wasm I2C Logic Analyzer 1.0',
      '$end',
      '$timescale 1ns $end',
      '$scope module i2c0 $end',
      '$var wire 1 ! SCL $end',
      '$var wire 1 " SDA $end',
      '$upscope $end',
      '$enddefinitions $end',
      '#0',
      '$dumpvars',
      '1!',
      '1"',
      '$end',
    ];

    let lastScl: 0 | 1 = 1;
    let lastSda: 0 | 1 = 1;
    for (const edge of this.allEdges) {
      if (edge.tNs === 0 && edge.scl === 1 && edge.sda === 1) {
        continue;
      }
      if (edge.scl !== lastScl || edge.sda !== lastSda) {
        lines.push(`#${edge.tNs}`);
        if (edge.scl !== lastScl) {
          lines.push(`${edge.scl}!`);
          lastScl = edge.scl;
        }
        if (edge.sda !== lastSda) {
          lines.push(`${edge.sda}"`);
          lastSda = edge.sda;
        }
      }
    }
    return lines.join('\n') + '\n';
  }
}
