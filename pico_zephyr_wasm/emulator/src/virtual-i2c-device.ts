import { IAlarm } from '../../submodules/rp2040js/src/clock/clock.js';
import { I2CMode, RP2040 } from '../../submodules/rp2040js/src/index.js';

export interface I2CSlaveDevice {
  readonly address: number;
  readonly name: string;
  connect(mode: I2CMode): boolean;
  writeByte(byte: number): boolean;
  readByte(ack: boolean): number;
  stop(): void;
}

/**
 * Simulated 256-register I2C sensor/controller IC at 0x42.
 *
 * Register Map:
 *   0x00 WHO_AM_I   (RO) = 0xA5
 *   0x01 CTRL       (RW) = writing bit 0 (0x01) starts a 5 ms async measurement:
 *                          sets STATUS (0x02) = 0x01 (BUSY), then after 5,000,000 ns
 *                          sets STATUS (0x02) = 0x80 (READY) and updates DATA_OUT (0x10).
 *   0x02 STATUS     (RO) = bit 7: READY (0x80), bit 0: BUSY (0x01)
 *   0x03 CFG_SEED   (RW) = seed byte used to compute DATA_OUT = ((CFG_SEED ^ 0x5A) + 0x12) & 0xFF
 *   0x10 DATA_OUT   (RO) = latest measurement output
 *   0x20..0xFF      (RW) = general-purpose scratchpad registers for workflow verification
 */
export class VirtualI2CRegisterDevice implements I2CSlaveDevice {
  readonly regs = new Uint8Array(256);
  private regPtr = 0;
  private awaitingRegAddr = false;
  private readonly conversionAlarm: IAlarm;
  onRegistersChanged?: (regs: Uint8Array, lastReg: number) => void;

  constructor(
    private readonly mcu: RP2040,
    readonly address = 0x42,
    readonly name = 'VirtualSensor_0x42',
  ) {
    this.resetRegisters();
    this.conversionAlarm = this.mcu.clock.createAlarm(() => {
      const seed = this.regs[0x03];
      this.regs[0x10] = ((seed ^ 0x5a) + 0x12) & 0xff;
      this.regs[0x02] = 0x80; // READY = 1, BUSY = 0
      this.regs[0x01] &= ~0x01; // Auto-clear start trigger bit
      this.onRegistersChanged?.(this.regs, 0x10);
    });
  }

  resetRegisters() {
    this.regs.fill(0);
    this.regs[0x00] = 0xa5; // WHO_AM_I
    this.regs[0x03] = 0x24; // Default seed -> ((0x24 ^ 0x5A) + 0x12) = 0x90
  }

  connect(mode: I2CMode): boolean {
    if (mode === I2CMode.Write) {
      this.awaitingRegAddr = true;
    }
    return true;
  }

  writeByte(byte: number): boolean {
    const val = byte & 0xff;
    if (this.awaitingRegAddr) {
      this.regPtr = val;
      this.awaitingRegAddr = false;
      return true;
    }

    const reg = this.regPtr;
    this.regPtr = (this.regPtr + 1) & 0xff;

    if (reg === 0x00 || reg === 0x02 || reg === 0x10) {
      // Read-only registers still ACK write attempts without mutating silicon RO state
      return true;
    }

    this.regs[reg] = val;
    if (reg === 0x01 && val & 0x01) {
      this.regs[0x02] = 0x01; // BUSY
      // Complete simulated conversion in 5.0 ms of RP2040 clock time
      this.conversionAlarm.schedule(5_000_000);
    }

    this.onRegistersChanged?.(this.regs, reg);
    return true;
  }

  readByte(_ack: boolean): number {
    const val = this.regs[this.regPtr];
    this.regPtr = (this.regPtr + 1) & 0xff;
    return val;
  }

  stop(): void {
    this.awaitingRegAddr = false;
  }
}
