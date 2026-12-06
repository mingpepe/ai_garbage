import { buildArchitectureModel } from './model.js';
import { View2DEngine } from './view2d.js';
import { ViewWebGLEngine } from './view_webgl.js';
import { ViewWolfensteinEngine } from './view_wolfenstein.js';

const canvas2d = document.getElementById('canvas2d');
const canvasWebGL = document.getElementById('canvasWebGL');
const canvasWolf = document.getElementById('canvasWolf');

const hostSelect = document.getElementById('hostSelect');
const fwSelect = document.getElementById('fwSelect');
const viewBtns = document.querySelectorAll('[data-view]');
const simFlowBtn = document.getElementById('simFlowBtn');
const realRunBtn = document.getElementById('realRunBtn');
const resetCamBtn = document.getElementById('resetCamBtn');
const emuStatusBadge = document.getElementById('emuStatusBadge');
const navHint = document.getElementById('navHint');

const inspTitle = document.getElementById('inspTitle');
const inspZone = document.getElementById('inspZone');
const inspFile = document.getElementById('inspFile');
const inspSymbols = document.getElementById('inspSymbols');
const inspMemory = document.getElementById('inspMemory');
const inspNotes = document.getElementById('inspNotes');
const commLog = document.getElementById('commLog');

let activeView = '2d'; // '2d' | 'webgl' | 'wolf'
let hostMode = 'socket';
let fwMode = 'zephyr';
let liveRegs = null;
let emulatorHttpUrl = 'http://127.0.0.1:8080';
let activePackets = [];
let currentModel = null;

function appendCommLog(tag, text) {
  const line = document.createElement('div');
  line.className = 'log-entry';
  const ts = new Date().toISOString().slice(11, 23);
  line.innerHTML = `<span class="ts">${ts}</span> <span class="tag">[${tag}]</span> ${text}`;
  commLog.prepend(line);
  while (commLog.children.length > 80) {
    commLog.removeChild(commLog.lastChild);
  }
}

function showInspector(block) {
  if (!block) return;
  inspTitle.textContent = block.title;
  inspTitle.style.color = block.color;
  inspZone.textContent = block.zone;
  inspFile.textContent = block.details.file;
  inspSymbols.innerHTML = block.details.symbols.map((s) => `<li><code>${s}</code></li>`).join('');
  inspMemory.textContent = block.details.memoryOrRegs;
  inspNotes.textContent = block.details.notes;
}

const engine2d = new View2DEngine(canvas2d, showInspector);
const engineWebGL = new ViewWebGLEngine(canvasWebGL, showInspector);
const engineWolf = new ViewWolfensteinEngine(canvasWolf, showInspector);

function refreshModel() {
  currentModel = buildArchitectureModel(hostMode, fwMode, liveRegs);
  engine2d.setModel(currentModel);
  engineWebGL.setModel(currentModel);
  engineWolf.setModel(currentModel);
  showInspector(currentModel.blocks[0]);
}

function setView(mode) {
  activeView = mode;
  for (const btn of viewBtns) {
    btn.classList.toggle('active', btn.dataset.view === mode);
  }
  canvas2d.style.display = mode === '2d' ? 'block' : 'none';
  canvasWebGL.style.display = mode === 'webgl' ? 'block' : 'none';
  canvasWolf.style.display = mode === 'wolf' ? 'block' : 'none';

  if (mode === '2d') {
    navHint.textContent = '2D Mode: Drag to Pan | Scroll Wheel to Zoom | Click any Function Block to inspect';
  } else if (mode === 'webgl') {
    navHint.textContent = '3D WebGL Free-Fly: WASD + Space/Q to Fly | Drag Mouse to Look | Scroll Zoom | Click 3D Block';
  } else {
    navHint.textContent = '3D Wolfenstein Raycaster: WASD Walk/Strafe | Drag or Left/Right Arrows Turn | Press [E] or Click Wall';
  }
}

for (const btn of viewBtns) {
  btn.addEventListener('click', () => setView(btn.dataset.view));
}

hostSelect.addEventListener('change', () => {
  hostMode = hostSelect.value;
  refreshModel();
  appendCommLog('CONFIG', `Switched C# Host Transport to ${hostMode === 'libusb' ? 'LibUsbBulkTransport (libusb-1.0)' : 'UnixSocketUsbTransport'}`);
});

fwSelect.addEventListener('change', async () => {
  fwMode = fwSelect.value;
  refreshModel();
  appendCommLog('CONFIG', `Selected Firmware target: ${fwMode === 'baremetal' ? 'Bare-metal C + Wasm3' : 'Zephyr RTOS + Wasm3'}`);
  try {
    const resp = await fetch(`${emulatorHttpUrl}/api/switch-fw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firmware: fwMode }),
    });
    if (resp.ok) {
      appendCommLog('EMU', `Hot-reloaded rp2040js with ${fwMode} UF2 image`);
    }
  } catch {
    // Offline preview mode
  }
});

resetCamBtn.addEventListener('click', () => {
  if (activeView === '2d') engine2d.resetCamera();
  else if (activeView === 'webgl') engineWebGL.resetCamera();
  else engineWolf.resetCamera();
});

function spawnPacket(linkId, label, color, reverse = false, durationSec = 1.1, delayMs = 0) {
  setTimeout(() => {
    activePackets.push({ linkId, label, color, reverse, t: 0, speed: 1 / durationSec });
  }, delayMs);
}

function triggerSimulatedSequence() {
  spawnPacket('l_comp_frame', '224B Bytecode (28 ops)', '#38bdf8', false, 0.7, 0);
  spawnPacket('l_frame_trans', 'CRC16 Frame [CMD_EXEC]', '#60a5fa', false, 0.7, 650);

  if (hostMode === 'libusb') {
    spawnPacket('l_trans_usb', 'libusb_open(2FE3:0100) -> ENODEV', '#f43f5e', false, 0.9, 1300);
    setTimeout(() => {
      appendCommLog('LIBUSB', 'libusb_open_device_with_vid_pid(0x2FE3, 0x0100) -> NULL (No physical USB hardware in simulation)');
    }, 1800);
    return;
  }

  spawnPacket('l_trans_usb', 'AF_UNIX -> USBCDC EP1 OUT', '#a855f7', false, 0.8, 1300);
  spawnPacket('l_usb_fw', 'DPRAM 0x180 + IRQ 5', '#ec4899', false, 0.7, 2000);
  spawnPacket('l_fw_wasm', 'm3_CallV(0x0100, 28)', '#818cf8', false, 0.8, 2650);
  spawnPacket('l_wasm_i2c', 'i2c_read_reg(0x42, 0x00)', '#2dd4bf', false, 0.65, 3400);
  spawnPacket('l_fwi2c_hw', 'IC_DATA_CMD [0x00, Sr+R]', '#38bdf8', false, 0.65, 3950);
  spawnPacket('l_bus_slave', '[S] 0x42 => WHO_AM_I 0xA5', '#34d399', false, 0.7, 4500);
  spawnPacket('l_wasm_sched', fwMode === 'baremetal' ? 'ALARM0 10ms + WFI' : 'k_msleep(10) SysTick', '#eab308', false, 0.8, 5300);
  spawnPacket('l_bus_slave', '[S] 0x42 => DATA 0x78', '#34d399', true, 0.7, 6100);
  spawnPacket('l_fw_wasm', 'ret = 120 (0x78)', '#818cf8', true, 0.7, 6800);
  spawnPacket('l_usb_fw', 'EP2 IN @ 0x200', '#ec4899', true, 0.65, 7450);
  spawnPacket('l_trans_usb', 'RSP_EXEC (0x82) + 4 Traces', '#34d399', true, 0.8, 8050);
  appendCommLog('SIM', `Animating end-to-end flow (${hostMode} + ${fwMode})`);
}

simFlowBtn.addEventListener('click', triggerSimulatedSequence);

realRunBtn.addEventListener('click', async () => {
  realRunBtn.disabled = true;
  realRunBtn.textContent = 'Running .NET...';
  appendCommLog('DOTNET', `Executing PicoWasmHost (--transport ${hostMode})...`);
  try {
    spawnPacket('l_comp_frame', 'Compile JSON -> 224B', '#38bdf8', false, 0.6, 0);
    spawnPacket('l_frame_trans', 'SendFrameAsync', '#60a5fa', false, 0.6, 400);
    const resp = await fetch('/api/run-dotnet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transport: hostMode, workflow: 'sensor' }),
    });
    const data = await resp.json();
    if (data.exitCode === 0) {
      appendCommLog('OK', `.NET Host completed (exit=0) against live ${fwMode} firmware`);
    } else {
      const errFirst = (data.stderr || data.stdout || '').split('\n').find((l) => l.includes('Exception') || l.includes('error')) || `exit=${data.exitCode}`;
      appendCommLog('ERR', errFirst.slice(0, 120));
      if (hostMode === 'libusb') {
        spawnPacket('l_trans_usb', 'LIBUSB ENODEV', '#f43f5e', false, 0.9, 0);
      }
    }
  } catch (err) {
    appendCommLog('ERR', String(err));
  } finally {
    realRunBtn.disabled = false;
    realRunBtn.textContent = 'Run Live .NET Host';
  }
});

async function connectEmulatorTelemetry() {
  try {
    const cfgResp = await fetch('/api/config');
    if (cfgResp.ok) {
      const cfg = await cfgResp.json();
      if (cfg.emulatorUrl) emulatorHttpUrl = cfg.emulatorUrl;
    }
  } catch { /* fallback */ }

  const wsUrl = emulatorHttpUrl.replace(/^http/, 'ws') + '/ws';
  const connect = () => {
    const ws = new WebSocket(wsUrl);
    ws.onopen = () => {
      emuStatusBadge.textContent = 'Emulator :8080 Connected';
      emuStatusBadge.className = 'badge ok';
    };
    ws.onclose = () => {
      emuStatusBadge.textContent = 'Emulator Offline (Preview Ready)';
      emuStatusBadge.className = 'badge warn';
      setTimeout(connect, 1500);
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'snapshot') {
        if (msg.firmware) {
          fwMode = msg.firmware;
          fwSelect.value = fwMode;
        }
        if (msg.registers) liveRegs = msg.registers;
        refreshModel();
      } else if (msg.type === 'fw_switched') {
        fwMode = msg.firmware;
        fwSelect.value = fwMode;
        if (msg.registers) liveRegs = msg.registers;
        refreshModel();
        appendCommLog('FW', `Emulator switched to ${fwMode}`);
      } else if (msg.type === 'usb_packet') {
        const p = msg.packet;
        const isOut = p.direction === 'host_to_fw';
        appendCommLog('USB', `${isOut ? 'HOST->FW' : 'FW->HOST'} ${p.cmdName} (${p.byteLength}B) [${p.hexPreview}]`);
        if (isOut) {
          spawnPacket('l_trans_usb', p.cmdName, '#a855f7', false, 0.65, 0);
          spawnPacket('l_usb_fw', `${p.byteLength}B EP1`, '#ec4899', false, 0.65, 350);
          if (p.cmd === 0x02) {
            spawnPacket('l_fw_wasm', 'run_program()', '#818cf8', false, 0.7, 650);
          }
        } else {
          spawnPacket('l_usb_fw', p.cmdName, '#ec4899', true, 0.6, 0);
          spawnPacket('l_trans_usb', `${p.cmdName} (${p.byteLength}B)`, '#34d399', true, 0.7, 350);
        }
      } else if (msg.type === 'i2c_tx') {
        const tx = msg.tx;
        appendCommLog('I2C0', `#${tx.id} @${(tx.startNs / 1000).toFixed(1)}µs ${tx.summary}`);
        spawnPacket('l_wasm_i2c', 'Host I2C Call', '#2dd4bf', false, 0.55, 0);
        spawnPacket('l_fwi2c_hw', 'IC_DATA_CMD', '#38bdf8', false, 0.55, 220);
        spawnPacket('l_bus_slave', tx.summary.slice(0, 24), '#34d399', false, 0.7, 420);
      } else if (msg.type === 'regs') {
        liveRegs = msg.registers;
        refreshModel();
      } else if (msg.type === 'uart' && msg.text.includes('DELAY')) {
        spawnPacket('l_wasm_sched', 'delay_ms()', '#eab308', false, 0.75, 0);
      }
    };
  };
  connect();
}

refreshModel();
setView('2d');
connectEmulatorTelemetry();

let lastTime = performance.now();
function frameLoop(now) {
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  for (let i = activePackets.length - 1; i >= 0; i--) {
    activePackets[i].t += activePackets[i].speed * dt;
    if (activePackets[i].t >= 1.0) {
      activePackets.splice(i, 1);
    }
  }

  engine2d.setPackets(activePackets);
  engineWebGL.setPackets(activePackets);
  engineWolf.setPackets(activePackets);

  if (activeView === '2d') engine2d.render(dt);
  else if (activeView === 'webgl') engineWebGL.render(dt);
  else engineWolf.render(dt);

  requestAnimationFrame(frameLoop);
}
requestAnimationFrame(frameLoop);
