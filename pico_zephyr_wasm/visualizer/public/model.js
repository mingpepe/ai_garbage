/**
 * Faithful architectural & protocol metadata for all 4 Host × Firmware combinations:
 *   Host:     'socket' (UnixSocketUsbTransport) | 'libusb' (LibUsbBulkTransport)
 *   Firmware: 'zephyr' (Zephyr RTOS + Wasm3)    | 'baremetal' (Bare-metal RP2040 + Wasm3)
 */
export function buildArchitectureModel(hostMode, fwMode, liveRegs) {
  const isLibUsb = hostMode === 'libusb';
  const isBare = fwMode === 'baremetal';

  const r00 = liveRegs ? liveRegs[0x00] : 0xa5;
  const r01 = liveRegs ? liveRegs[0x01] : 0x00;
  const r02 = liveRegs ? liveRegs[0x02] : 0x80;
  const r03 = liveRegs ? liveRegs[0x03] : 0x3c;
  const r10 = liveRegs ? liveRegs[0x10] : 0x78;
  const r20 = liveRegs ? liveRegs[0x20] : 0x78;
  const hex2 = (v) => '0x' + (v & 0xff).toString(16).padStart(2, '0').toUpperCase();

  const blocks = [
    {
      id: 'host_compiler',
      zone: 'HOST (.NET 10)',
      title: 'WorkflowBytecodeCompiler',
      subtitle: 'host/PicoWasmHost/Compiler/',
      color: '#38bdf8',
      pos2d: { x: 80, y: 120, w: 250, h: 135 },
      pos3d: { x: -12, y: 0, z: -8, w: 4.4, h: 3.4, d: 3.2 },
      wallLines: [
        'C# .NET 10 COMPILER',
        'WorkflowBytecodeCompiler.cs',
        'JSON AST -> 8B VM ISA',
        '[op:u8][a][b][c][imm:i32]',
        'Vars: R0..R62 | Cond: R63',
        'Backpatches JZ(06) JMP(07)',
      ],
      details: {
        file: 'host/PicoWasmHost/Compiler/WorkflowBytecodeCompiler.cs',
        symbols: ['Compile(WorkflowDocument)', 'CompileStep(WorkflowStep)', 'EmitConditionIntoScratch()', 'Disassemble()'],
        memoryOrRegs: 'Emits 8-byte aligned LE words: OP_WRITE(0x01), OP_READ(0x02), OP_DELAY(0x03), OP_ALU(0x05), OP_JZ(0x06), OP_JMP(0x07), OP_EMIT(0x08), OP_HALT(0xFF)',
        notes: 'Resolves nested if/else branches at compile time into deterministic PC indices.',
      },
    },
    {
      id: 'host_framer',
      zone: 'HOST (.NET 10)',
      title: 'PicoUsbCdcClient',
      subtitle: 'CRC16-CCITT Framing',
      color: '#60a5fa',
      pos2d: { x: 80, y: 310, w: 250, h: 135 },
      pos3d: { x: -12, y: 0, z: -1.5, w: 4.4, h: 3.2, d: 3.2 },
      wallLines: [
        'PicoUsbCdcClient.cs',
        'Depends on IPicoUsbTransport',
        'Magic: 0xA5 0x5A',
        'CMD_PING=01 CMD_EXEC=02',
        'CRC16-CCITT Poly 0x1021',
        'Init 0xFFFF (MSB-first)',
      ],
      details: {
        file: 'host/PicoWasmHost/Transport/PicoUsbCdcClient.cs',
        symbols: ['PingAsync()', 'ExecuteWorkflowAsync()', 'SendFrameAsync()', 'ReceiveFrameAsync()', 'ComputeCrc16Ccitt()'],
        memoryOrRegs: 'Header: [0xA5, 0x5A, cmd:u8, seq:u8, len:u16_le] + Payload[len] + CRC16[u16_le]',
        notes: 'Transport-agnostic protocol client consuming IPicoUsbTransport.',
      },
    },
    {
      id: 'host_transport',
      zone: 'HOST (.NET 10)',
      title: isLibUsb ? 'LibUsbBulkTransport' : 'UnixSocketUsbTransport',
      subtitle: isLibUsb ? 'P/Invoke libusb-1.0.so.0' : 'IPicoUsbTransport (Socket)',
      color: isLibUsb ? '#f43f5e' : '#a855f7',
      pos2d: { x: 80, y: 500, w: 250, h: 145 },
      pos3d: { x: -12, y: 0, z: 5.2, w: 4.4, h: 3.5, d: 3.2 },
      wallLines: isLibUsb
        ? [
            'LibUsbBulkTransport.cs',
            'LibraryImport("libusb-1.0")',
            'VID=0x2FE3 PID=0x0100',
            'ClaimInterface(1) Bulk',
            'OUT EP 0x01 | IN EP 0x82',
            '(Requires Physical USB HW)',
          ]
        : [
            'UnixSocketUsbTransport.cs',
            'Implements IPicoUsbTransport',
            'AF_UNIX Stream Socket',
            '/tmp/pico_usb_cdc.sock',
            'Bridges straight into',
            'rp2040js USBCDC FIFO',
          ],
      details: isLibUsb
        ? {
            file: 'host/PicoWasmHost/Transport/LibUsbBulkTransport.cs',
            symbols: ['libusb_init()', 'libusb_open_device_with_vid_pid()', 'libusb_claim_interface(1)', 'libusb_bulk_transfer()'],
            memoryOrRegs: 'USB VID=0x2FE3, PID=0x0100 | Ctrl IF#0 (DTR/RTS 0x22) | Data IF#1 (EP 0x01 OUT, EP 0x82 IN, 64B MPS)',
            notes: 'Real native Linux libusb implementation. Cannot bind to pure JS rp2040js without kernel vhci_hcd/USBIP, works directly with physical Pico running the same UF2.',
          }
        : {
            file: 'host/PicoWasmHost/Transport/UnixSocketUsbTransport.cs',
            symbols: ['ConnectAsync()', 'WriteAsync()', 'ReadAsync()', 'DisposeAsync()'],
            memoryOrRegs: 'UnixDomainSocketEndPoint("/tmp/pico_usb_cdc.sock")',
            notes: 'Simulation transport connected to Node.js rp2040js USBCDC host bridge.',
          },
    },
    {
      id: 'rp2040_usb_hw',
      zone: 'RP2040 SILICON (rp2040js)',
      title: isLibUsb ? 'Physical/SIE USB PHY & DPRAM' : 'RPUSBController + USBCDC',
      subtitle: '0x50110000 + DPRAM 0x50100000',
      color: '#ec4899',
      pos2d: { x: 420, y: 500, w: 265, h: 145 },
      pos3d: { x: -4, y: 0, z: 5.2, w: 4.6, h: 3.5, d: 3.2 },
      wallLines: [
        'RP2040 USBCTRL + DPRAM',
        'Regs:  0x50110000 (IRQ 5)',
        'DPRAM: 0x50100000 (4 KiB)',
        'EP0 Setup/Ctrl @ 0x100',
        'EP1 OUT @ 0x180 (Bulk RX)',
        'EP2 IN  @ 0x200 (Bulk TX)',
      ],
      details: {
        file: 'submodules/rp2040js/src/peripherals/usb.ts & src/usb/cdc.ts',
        symbols: ['RPUSBController.DPRAMUpdated()', 'USBCDC.sendSerialByte()', 'USBCDC.onSerialData', 'cdcSetControlLineState()'],
        memoryOrRegs: 'MAIN_CTRL=0x40, SIE_CTRL=0x4C, SIE_STATUS=0x50, BUFF_STATUS=0x58, EP_ABORT=0x60, EP_BUF_CTRL=0x50100080..0x94',
        notes: 'Patched cdc.ts SetupRecipient.Interface (0x21) for USB 2.0 CDC spec compliance.',
      },
    },
    {
      id: 'fw_usb_stack',
      zone: isBare ? 'FW: BARE-METAL C (No RTOS)' : 'FW: ZEPHYR RTOS v3.7',
      title: isBare ? 'Bare-Metal USBCTRL_IRQ' : 'Zephyr usb_dc_rpi_pico + CDC',
      subtitle: isBare ? 'firmware_baremetal/src/rp2040_hw.c' : 'drivers/usb/device/usb_dc_rpi_pico.c',
      color: isBare ? '#f97316' : '#f59e0b',
      pos2d: { x: 420, y: 300, w: 265, h: 145 },
      pos3d: { x: -4, y: 0, z: -1.5, w: 4.6, h: 3.6, d: 3.2 },
      wallLines: isBare
        ? [
            'BARE-METAL USB DRIVER',
            'USBCTRL_IRQ_Handler (IRQ 5)',
            '75B Static CDC Descriptor',
            'Direct DPRAM 0x180/0x200',
            '8KB Lockless RingBuffer',
            'PONG: BAREMETAL_WASM3_READY',
          ]
        : [
            'ZEPHYR RTOS USB STACK',
            'usb_dc_rpi_pico.c (IRQ 5)',
            'cdc_acm.c + USB_WORK_Q',
            'cdc_uart_isr -> g_usb_rx_rb',
            'uart_fifo_fill (Bulk IN)',
            'PONG: ZEPHYR_WASM3_READY',
          ],
      details: isBare
        ? {
            file: 'firmware_baremetal/src/rp2040_hw.c & src/main.c',
            symbols: ['bm_usb_cdc_init()', 'USBCTRL_IRQ_Handler()', 'usb_handle_setup_packet()', 'bm_usb_cdc_write()'],
            memoryOrRegs: 'g_usb_rx_buf[8192] in SRAM | Direct DATA0/DATA1 PID toggle on USB_BUF_CTRL(1/2)',
            notes: 'Zero RTOS overhead: boots & enumerates USB in 22.1 ms of simulated CPU time.',
          }
        : {
            file: 'firmware/src/main.c & submodules/zephyr/subsys/usb/device/class/cdc_acm.c',
            symbols: ['usb_enable()', 'cdc_uart_isr()', 'cdc_send_bytes()', 'handle_command()'],
            memoryOrRegs: 'RING_BUF_DECLARE(g_usb_rx_rb, 4352) + K_SEM_DEFINE(g_usb_rx_sem)',
            notes: 'Full RTOS thread-scheduled USB stack with message queues and ring buffers.',
          },
    },
    {
      id: 'fw_clock_sched',
      zone: isBare ? 'FW: BARE-METAL C (No RTOS)' : 'FW: ZEPHYR RTOS v3.7',
      title: isBare ? '1MHz TIMER_ALARM0 + WFI' : 'Zephyr Kernel & 1kHz SysTick',
      subtitle: isBare ? '0x40054000 IRQ 0 + PLL 125MHz' : '0xE000E010 SysTick + k_msleep',
      color: isBare ? '#fb923c' : '#eab308',
      pos2d: { x: 420, y: 110, w: 265, h: 135 },
      pos3d: { x: -4, y: 0, z: -8, w: 4.6, h: 3.3, d: 3.2 },
      wallLines: isBare
        ? [
            'BARE-METAL CLOCK & TIMER',
            'PLL_SYS = 125 MHz (0x40028000)',
            'VTOR = 0x10000100 (_vectors)',
            'TIMERAWL = 0x40054028 (1MHz)',
            'ALARM0 + WFI (IRQ 0)',
            '_sbrk Heap: ~180 KiB Free',
          ]
        : [
            'ZEPHYR RTOS KERNEL',
            'CONFIG_SYS_CLOCK_TICKS=1000',
            'SysTick 0xE000E010 (1ms)',
            'k_msleep(ms) -> z_Main->idle',
            'Picolibc Arena: 112 KiB',
            'GDB Thread Info Enabled',
          ],
      details: isBare
        ? {
            file: 'firmware_baremetal/src/startup_rp2040.c & src/rp2040_hw.c',
            symbols: ['Reset_Handler()', 'bm_platform_init()', 'bm_delay_ms()', 'TIMER_IRQ_0_Handler()', '_sbrk()'],
            memoryOrRegs: 'PLL_SYS (FBDIV=125, POSTDIV=6x2) | TIMER_ALARM0 (0x40054010) | SCB->VTOR=0x10000100',
            notes: 'Uses RP2040 1MHz hardware timer alarm + ARM WFI instruction for microsecond-exact delays.',
          }
        : {
            file: 'submodules/zephyr/drivers/timer/cortex_m_systick.c & submodules/rp2040js/src/peripherals/ppb.ts',
            symbols: ['sys_clock_isr()', 'k_msleep()', 'arch_cpu_idle()'],
            memoryOrRegs: 'SYST_CSR=0xE000E010, SYST_RVR=124999 (1ms @ 125MHz), ICSR=0xE000ED04',
            notes: 'Patched rp2040js ppb.ts so pendingSystick wakes Cortex-M0+ from WFI and respects SYST_RVR top.',
          },
    },
    {
      id: 'wasm3_vm',
      zone: 'WASM3 ENGINE (submodules/wasm3)',
      title: 'Wasm3 v0.9.2 + Fixed vm.wat',
      subtitle: 'm3_CallV(run_program, 0x0100)',
      color: '#818cf8',
      pos2d: { x: 775, y: 205, w: 275, h: 185 },
      pos3d: { x: 4.5, y: 0, z: -4.8, w: 5.0, h: 4.2, d: 3.6 },
      wallLines: [
        'WASM3 ENGINE + vm_wasm.h',
        'g_vm_wasm: 1,138 Bytes',
        '64KB Wasm Linear Memory:',
        ' 0x0000..00FF: R0..R63 (i32)',
        ' 0x0100..20FF: 8B Bytecode',
        'Max 4096 steps | Bounds chk',
      ],
      details: {
        file: 'firmware/wasm/vm.wat & submodules/wasm3/source/m3_exec.h',
        symbols: ['m3_ParseModule()', 'm3_LoadModule()', 'm3_LinkRawFunction()', 'run_program(0x0100, count)'],
        memoryOrRegs: 'Wasm Stack: 8 KiB | CodePage: 4 KiB | Linear Memory: 1 Page (64 KiB)',
        notes: 'Identical pre-compiled vm_wasm.h runs unmodified in both Zephyr and Bare-metal firmwares.',
      },
    },
    {
      id: 'fw_i2c_driver',
      zone: isBare ? 'FW: BARE-METAL C (No RTOS)' : 'FW: ZEPHYR RTOS v3.7',
      title: isBare ? 'Bare-Metal DW_apb_i2c0' : 'Zephyr i2c_dw Driver',
      subtitle: 'Host Imports -> 0x40044000 (IRQ 23)',
      color: '#2dd4bf',
      pos2d: { x: 775, y: 465, w: 275, h: 165 },
      pos3d: { x: 4.5, y: 0, z: 2.8, w: 5.0, h: 3.6, d: 3.4 },
      wallLines: isBare
        ? [
            'BM HOST IMPORTS -> I2C0',
            'bm_host_i2c_write_reg()',
            'bm_host_i2c_read_reg()',
            'I2C0_DATA_CMD = 0x40044010',
            'RESTART|STOP|CMD (0x700)',
            'I2C0_IRQ_Handler + WFI',
          ]
        : [
            'ZEPHYR HOST IMPORTS -> I2C0',
            'host_i2c_write_reg -> i2c_write',
            'host_i2c_read_reg -> write_read',
            'drivers/i2c/i2c_dw.c (IRQ 23)',
            'TX_EMPTY + RX_FULL + STOP_DET',
            'k_sem_take(&device_sync_sem)',
          ],
      details: isBare
        ? {
            file: 'firmware_baremetal/src/rp2040_hw.c & src/main.c',
            symbols: ['bm_host_i2c_write_reg()', 'bm_host_i2c_read_reg()', 'bm_i2c0_write_reg()', 'bm_i2c0_read_reg()', 'I2C0_IRQ_Handler()'],
            memoryOrRegs: 'I2C0_BASE=0x40044000 | HCNT=550, LCNT=625 (100kHz) | GP4=SDA, GP5=SCL',
            notes: 'Writes IC_DATA_CMD directly and sleeps in WFI until STOP_DET or TX_ABRT.',
          }
        : {
            file: 'firmware/src/wasm_engine.c & submodules/zephyr/drivers/i2c/i2c_dw.c',
            symbols: ['host_i2c_write_reg()', 'host_i2c_read_reg()', 'i2c_dw_transfer()', 'i2c_dw_isr()'],
            memoryOrRegs: 'I2C0_BASE=0x40044000 | IC_COMP_PARAM_1=0x000F0F7A (16B FIFO) | IC_INTR_MASK=0x30',
            notes: 'Patched rp2040js i2c.ts to implement IC_INTR_MASK, R_TX_EMPTY level status, and IC_COMP_PARAM_1.',
          },
    },
    {
      id: 'rp2040_i2c_bus',
      zone: 'I2C0 BUS & LOGIC ANALYZER',
      title: 'RPI2C + I2CBusWithAnalyzer',
      subtitle: 'Bit-Level SCL/SDA + .VCD + :8080',
      color: '#34d399',
      pos2d: { x: 1130, y: 465, w: 260, h: 165 },
      pos3d: { x: 12.5, y: 0, z: 2.8, w: 4.5, h: 3.6, d: 3.4 },
      wallLines: [
        'RPI2C + LOGIC ANALYZER',
        'i2c-bus-analyzer.ts',
        'Hooks Start/Addr/R/W/Stop',
        'Synthesizes 9-bit SCL/SDA',
        'SimulationClock ns Alarms',
        'Web UI :8080 + .VCD Export',
      ],
      details: {
        file: 'emulator/src/i2c-bus-analyzer.ts & submodules/rp2040js/src/peripherals/i2c.ts',
        symbols: ['clockFrame()', 'onStart()', 'onConnect()', 'onWriteByte()', 'onReadByte()', 'onStop()', 'exportVcd()'],
        memoryOrRegs: '100 kHz Standard Mode: tLow=5.0us, tHigh=4.4us -> ~90us per 9-clock frame',
        notes: 'Paces RPI2C completion callbacks using SimulationClock alarms for hardware-accurate timestamps.',
      },
    },
    {
      id: 'virtual_sensor',
      zone: 'VIRTUAL I2C SLAVE (0x42)',
      title: 'VirtualSensor 0x42',
      subtitle: '256B Reg Map + 5ms Conversion',
      color: '#10b981',
      pos2d: { x: 1130, y: 205, w: 260, h: 185 },
      pos3d: { x: 12.5, y: 0, z: -4.8, w: 4.5, h: 4.0, d: 3.4 },
      wallLines: [
        'SLAVE 0x42 REGISTER BANK',
        `0x00 WHO_AM_I = ${hex2(r00)} (RO)`,
        `0x01 CTRL     = ${hex2(r01)} (RW)`,
        `0x02 STATUS   = ${hex2(r02)} (RO)`,
        `0x03 CFG_SEED = ${hex2(r03)} (RW)`,
        `0x10 DATA_OUT = ${hex2(r10)} | 20:${hex2(r20)}`,
      ],
      details: {
        file: 'emulator/src/virtual-i2c-device.ts',
        symbols: ['connect()', 'writeByte()', 'readByte()', 'conversionAlarm (5,000,000 ns)'],
        memoryOrRegs: `Live Regs: [0x00]=${hex2(r00)}, [0x01]=${hex2(r01)}, [0x02]=${hex2(r02)}, [0x03]=${hex2(r03)}, [0x10]=${hex2(r10)}, [0x20]=${hex2(r20)}`,
        notes: 'Writing 0x01 to Reg 0x01 sets STATUS=0x01 (BUSY), then after 5ms simulated clock sets STATUS=0x80 (READY) & computes DATA_OUT.',
      },
    },
  ];

  const links = [
    {
      id: 'l_comp_frame',
      from: 'host_compiler',
      to: 'host_framer',
      label: 'N × 8B VM Bytecode',
      protocol: 'byte[] (224B = 28 instrs)',
      color: '#38bdf8',
      blocked: false,
    },
    {
      id: 'l_frame_trans',
      from: 'host_framer',
      to: 'host_transport',
      label: 'IPicoUsbTransport.Write/Read',
      protocol: '[A5 5A | Cmd | Seq | Len | Payload | CRC16]',
      color: '#60a5fa',
      blocked: false,
    },
    {
      id: 'l_trans_usb',
      from: 'host_transport',
      to: 'rp2040_usb_hw',
      label: isLibUsb ? 'USB Bulk EP 0x01/0x82 (No HW in Sim)' : '/tmp/pico_usb_cdc.sock',
      protocol: isLibUsb ? 'libusb_bulk_transfer (64B MPS)' : 'AF_UNIX Stream <-> USBCDC FIFO',
      color: isLibUsb ? '#f43f5e' : '#a855f7',
      blocked: isLibUsb,
    },
    {
      id: 'l_usb_fw',
      from: 'rp2040_usb_hw',
      to: 'fw_usb_stack',
      label: 'USB DPRAM + IRQ 5',
      protocol: 'EP1 OUT @0x180 / EP2 IN @0x200',
      color: '#ec4899',
      blocked: false,
    },
    {
      id: 'l_fw_wasm',
      from: 'fw_usb_stack',
      to: 'wasm3_vm',
      label: 'memcpy(mem+0x100) + m3_CallV',
      protocol: 'run_program(0x0100, instr_count)',
      color: '#818cf8',
      blocked: false,
    },
    {
      id: 'l_wasm_sched',
      from: 'wasm3_vm',
      to: 'fw_clock_sched',
      label: 'env.delay_ms(10)',
      protocol: isBare ? 'TIMER_ALARM0 + WFI' : 'k_msleep(10) -> SysTick',
      color: '#eab308',
      blocked: false,
    },
    {
      id: 'l_wasm_i2c',
      from: 'wasm3_vm',
      to: 'fw_i2c_driver',
      label: 'env.i2c_read/write_reg',
      protocol: 'm3RawCall (_sp stack args)',
      color: '#2dd4bf',
      blocked: false,
    },
    {
      id: 'l_fwi2c_hw',
      from: 'fw_i2c_driver',
      to: 'rp2040_i2c_bus',
      label: 'MMIO 0x40044000 + IRQ 23',
      protocol: 'IC_TAR=0x42, IC_DATA_CMD',
      color: '#38bdf8',
      blocked: false,
    },
    {
      id: 'l_bus_slave',
      from: 'rp2040_i2c_bus',
      to: 'virtual_sensor',
      label: 'I2C0 GP4(SDA)/GP5(SCL)',
      protocol: '[S] 0x42+W/R [ACK] Reg/Data [Sr/P]',
      color: '#34d399',
      blocked: false,
    },
  ];

  return { blocks, links, isLibUsb, isBare };
}
