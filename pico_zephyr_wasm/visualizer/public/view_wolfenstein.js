const MAP_ROWS = [
  //0123456789012345678901
  '1111111111111111111111', // 0
  '1AA1111GGGGGG111HHHH11', // 1
  '10000110000001110000H1', // 2
  '1B000110000000000000H1', // 3
  '1B00011F00000111000011', // 4
  '1000011F00000111100111', // 5
  '1C000DDE00000111100111', // 6  <-- USB Corridor (x=5,6)
  '1C00000E000000000000I1', // 7
  '11111111100111100000I1', // 8
  '1111111110011110000011', // 9
  '11111111100111JJ000KK1', // 10
  '11111111100000000000K1', // 11
  '111111111JJ000000000K1', // 12
  '11111111111111IIIIII11', // 13
  '1111111111111111111111', // 14
];

// Legend mapping to block IDs:
// '1' = Steel Bulkhead
// 'A' = host_compiler, 'B' = host_framer, 'C' = host_transport
// 'D' = USB Tunnel Wall, 'E' = rp2040_usb_hw, 'F' = fw_usb_stack, 'G' = fw_clock_sched
// 'H' = wasm3_vm, 'I' = fw_i2c_driver, 'J' = rp2040_i2c_bus, 'K' = virtual_sensor

const CHAR_TO_BLOCK = {
  A: 'host_compiler',
  B: 'host_framer',
  C: 'host_transport',
  E: 'rp2040_usb_hw',
  F: 'fw_usb_stack',
  G: 'fw_clock_sched',
  H: 'wasm3_vm',
  I: 'fw_i2c_driver',
  J: 'rp2040_i2c_bus',
  K: 'virtual_sensor',
};

const LINK_WAYPOINTS = {
  l_comp_frame: [[2.5, 2.3], [2.5, 3.8]],
  l_frame_trans: [[2.5, 3.8], [2.5, 6.5]],
  l_trans_usb: [[3.2, 6.8], [7.8, 6.8]],
  l_usb_fw: [[8.5, 6.8], [8.5, 4.5]],
  l_fw_wasm: [[9.5, 3.5], [17.5, 3.5]],
  l_wasm_sched: [[17.5, 3.2], [10.5, 2.5]],
  l_wasm_i2c: [[16.5, 4.2], [16.5, 8.2]],
  l_fwi2c_hw: [[16.5, 8.5], [14.5, 11.5]],
  l_bus_slave: [[14.5, 11.5], [19.2, 11.5]],
};

export class ViewWolfensteinEngine {
  constructor(canvas, onSelectBlock) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSelectBlock = onSelectBlock;
    this.model = null;
    this.packets = [];

    this.mapH = MAP_ROWS.length;
    this.mapW = MAP_ROWS[0].length;

    // Player starts in .NET Host Room facing the USB corridor & terminals
    this.px = 3.2;
    this.py = 3.2;
    this.dirAngle = 0.65;

    this.keys = new Set();
    this.dragging = false;
    this.lastX = 0;
    this.textures = new Map();
    this.aimedBlock = null;
    this.aimedDist = 0;

    this.buildBaseTextures();
    this.bindEvents();
  }

  resetCamera() {
    this.px = 3.2;
    this.py = 3.2;
    this.dirAngle = 0.65;
  }

  setModel(model) {
    this.model = model;
    this.rebuildBlockWallTextures();
  }

  setPackets(packets) {
    this.packets = packets;
  }

  tileAt(mx, my) {
    if (my < 0 || my >= this.mapH || mx < 0 || mx >= this.mapW) return '1';
    return MAP_ROWS[my][mx];
  }

  isSolid(mx, my) {
    return this.tileAt(mx, my) !== '0';
  }

  buildBaseTextures() {
    // Generic riveted silicon-bunker wall ('1') and USB tunnel wall ('D')
    const makeRiveted = (bg, trim, label) => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const g = c.getContext('2d');
      g.fillStyle = bg;
      g.fillRect(0, 0, 256, 256);

      g.strokeStyle = '#090d16';
      g.lineWidth = 4;
      g.strokeRect(2, 2, 252, 252);
      g.strokeStyle = trim;
      g.lineWidth = 2;
      g.strokeRect(12, 12, 232, 232);

      // Horizontal conduit stripe
      g.fillStyle = '#0b1120';
      g.fillRect(0, 114, 256, 28);
      g.fillStyle = trim;
      g.font = 'bold 14px monospace';
      g.fillText(label, 18, 133);

      // Corner rivets
      g.fillStyle = '#475569';
      for (const [rx, ry] of [[22, 22], [234, 22], [22, 234], [234, 234]]) {
        g.beginPath();
        g.arc(rx, ry, 4, 0, Math.PI * 2);
        g.fill();
      }
      return c;
    };

    this.textures.set('1', makeRiveted('#1e293b', '#334155', 'RP2040 SILICON BUS'));
    this.textures.set('D_ok', makeRiveted('#172554', '#a855f7', 'USB CDC UNIX TUNNEL'));
    this.textures.set('D_err', makeRiveted('#450a0a', '#f43f5e', 'LIBUSB: NO HW DEVICE'));
  }

  rebuildBlockWallTextures() {
    if (!this.model) return;
    for (const [ch, blockId] of Object.entries(CHAR_TO_BLOCK)) {
      const b = this.model.blocks.find((x) => x.id === blockId);
      if (!b) continue;

      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const g = c.getContext('2d');

      g.fillStyle = '#0b1324';
      g.fillRect(0, 0, 256, 256);

      // Outer bevel + terminal screen frame
      g.strokeStyle = '#1e293b';
      g.lineWidth = 8;
      g.strokeRect(4, 4, 248, 248);

      g.strokeStyle = b.color;
      g.lineWidth = 4;
      g.strokeRect(12, 12, 232, 232);

      // Header banner
      g.fillStyle = b.color;
      g.fillRect(14, 14, 228, 36);
      g.fillStyle = '#050811';
      g.font = 'bold 13px monospace';
      g.fillText(b.title.slice(0, 24), 20, 37);

      // Zone subtitle
      g.fillStyle = '#94a3b8';
      g.font = '10.5px monospace';
      g.fillText(b.zone.slice(0, 30), 20, 66);

      g.strokeStyle = '#334155';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(18, 74);
      g.lineTo(238, 74);
      g.stroke();

      // Technical lines on the wall panel
      for (let i = 0; i < b.wallLines.length; i++) {
        g.fillStyle = i === 0 ? '#fde68a' : '#e2e8f0';
        g.font = i === 0 ? 'bold 11.5px monospace' : '11px monospace';
        g.fillText(b.wallLines[i].slice(0, 28), 18, 95 + i * 24);
      }

      // Status LED bar at bottom
      g.fillStyle = '#064e3b';
      g.fillRect(18, 226, 220, 12);
      g.fillStyle = '#34d399';
      g.fillRect(20, 228, 48, 8);
      g.fillStyle = '#cbd5e1';
      g.font = '9px monospace';
      g.fillText('PRESS [E] OR CLICK TO INSPECT', 74, 235);

      this.textures.set(ch, c);
    }
  }

  bindEvents() {
    window.addEventListener('keydown', (e) => {
      if (this.canvas.style.display === 'none') return;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
      this.keys.add(e.code);
      if ((e.code === 'KeyE' || e.code === 'Enter') && this.aimedBlock) {
        this.onSelectBlock?.(this.aimedBlock);
      }
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));

    this.canvas.addEventListener('mousedown', (e) => {
      if (this.canvas.style.display === 'none') return;
      this.dragging = true;
      this.lastX = e.clientX;
      this.downX = e.clientX;
    });

    window.addEventListener('mouseup', (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      if (Math.abs(e.clientX - this.downX) < 5 && this.aimedBlock) {
        this.onSelectBlock?.(this.aimedBlock);
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.dragging || this.canvas.style.display === 'none') return;
      const dx = e.clientX - this.lastX;
      this.lastX = e.clientX;
      this.dirAngle += dx * 0.0055;
    });
  }

  tryMove(nx, ny) {
    const pad = 0.24;
    if (
      !this.isSolid(Math.floor(nx - pad), Math.floor(this.py - pad)) &&
      !this.isSolid(Math.floor(nx + pad), Math.floor(this.py - pad)) &&
      !this.isSolid(Math.floor(nx - pad), Math.floor(this.py + pad)) &&
      !this.isSolid(Math.floor(nx + pad), Math.floor(this.py + pad))
    ) {
      this.px = nx;
    }
    if (
      !this.isSolid(Math.floor(this.px - pad), Math.floor(ny - pad)) &&
      !this.isSolid(Math.floor(this.px + pad), Math.floor(ny - pad)) &&
      !this.isSolid(Math.floor(this.px - pad), Math.floor(ny + pad)) &&
      !this.isSolid(Math.floor(this.px + pad), Math.floor(ny + pad))
    ) {
      this.py = ny;
    }
  }

  updateMovement(dt) {
    if (this.canvas.style.display === 'none') return;
    const moveSpeed = (this.keys.has('ShiftLeft') ? 4.8 : 3.0) * dt;
    const rotSpeed = 2.1 * dt;

    if (this.keys.has('ArrowLeft') || this.keys.has('KeyQ')) this.dirAngle -= rotSpeed;
    if (this.keys.has('ArrowRight')) this.dirAngle += rotSpeed;

    const dx = Math.cos(this.dirAngle);
    const dy = Math.sin(this.dirAngle);
    const sx = -dy;
    const sy = dx;

    let mx = 0, my = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) { mx += dx; my += dy; }
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) { mx -= dx; my -= dy; }
    if (this.keys.has('KeyA')) { mx -= sx; my -= sy; }
    if (this.keys.has('KeyD')) { mx += sx; my += sy; }

    if (mx !== 0 || my !== 0) {
      const len = Math.hypot(mx, my) || 1;
      this.tryMove(this.px + (mx / len) * moveSpeed, this.py + (my / len) * moveSpeed);
    }
  }

  getTextureForTile(ch) {
    if (ch === 'D') {
      return this.textures.get(this.model?.isLibUsb ? 'D_err' : 'D_ok');
    }
    return this.textures.get(ch) || this.textures.get('1');
  }

  render(dt) {
    if (!this.model) return;
    this.updateMovement(dt);

    const rect = this.canvas.getBoundingClientRect();
    // Render raycaster at crisp internal resolution scaled smoothly to viewport
    const rw = Math.min(960, Math.max(480, Math.floor(rect.width)));
    const rh = Math.min(600, Math.max(320, Math.floor(rect.height)));
    if (this.canvas.width !== rw || this.canvas.height !== rh) {
      this.canvas.width = rw;
      this.canvas.height = rh;
    }

    const ctx = this.ctx;
    const hudH = 48;
    const viewH = rh - hudH;

    // Ceiling & Floor gradients (classic Wolfenstein depth shading)
    const ceilGrad = ctx.createLinearGradient(0, 0, 0, viewH / 2);
    ceilGrad.addColorStop(0, '#050811');
    ceilGrad.addColorStop(1, '#111827');
    ctx.fillStyle = ceilGrad;
    ctx.fillRect(0, 0, rw, viewH / 2);

    const floorGrad = ctx.createLinearGradient(0, viewH / 2, 0, viewH);
    floorGrad.addColorStop(0, '#0f172a');
    floorGrad.addColorStop(1, '#1e293b');
    ctx.fillStyle = floorGrad;
    ctx.fillRect(0, viewH / 2, rw, viewH / 2);

    const dirX = Math.cos(this.dirAngle);
    const dirY = Math.sin(this.dirAngle);
    const fovScale = 0.66;
    const planeX = -dirY * fovScale;
    const planeY = dirX * fovScale;

    const zBuffer = new Float32Array(rw);
    this.aimedBlock = null;
    this.aimedDist = 0;

    // Column-by-column DDA Raycasting
    const strip = 2; // 2px column strips for high FPS + sharp text
    for (let x = 0; x < rw; x += strip) {
      const cameraX = (2 * x) / rw - 1;
      const rayDirX = dirX + planeX * cameraX;
      const rayDirY = dirY + planeY * cameraX;

      let mapX = Math.floor(this.px);
      let mapY = Math.floor(this.py);

      const deltaDistX = rayDirX === 0 ? 1e30 : Math.abs(1 / rayDirX);
      const deltaDistY = rayDirY === 0 ? 1e30 : Math.abs(1 / rayDirY);

      let stepX, sideDistX;
      if (rayDirX < 0) {
        stepX = -1;
        sideDistX = (this.px - mapX) * deltaDistX;
      } else {
        stepX = 1;
        sideDistX = (mapX + 1.0 - this.px) * deltaDistX;
      }

      let stepY, sideDistY;
      if (rayDirY < 0) {
        stepY = -1;
        sideDistY = (this.py - mapY) * deltaDistY;
      } else {
        stepY = 1;
        sideDistY = (mapY + 1.0 - this.py) * deltaDistY;
      }

      let hitTile = '1';
      let side = 0;
      for (let steps = 0; steps < 48; steps++) {
        if (sideDistX < sideDistY) {
          sideDistX += deltaDistX;
          mapX += stepX;
          side = 0;
        } else {
          sideDistY += deltaDistY;
          mapY += stepY;
          side = 1;
        }
        const t = this.tileAt(mapX, mapY);
        if (t !== '0') {
          hitTile = t;
          break;
        }
      }

      const perpWallDist = Math.max(0.05, side === 0 ? sideDistX - deltaDistX : sideDistY - deltaDistY);
      for (let k = 0; k < strip && x + k < rw; k++) {
        zBuffer[x + k] = perpWallDist;
      }

      // Track center crosshair target
      if (Math.abs(x - rw / 2) <= strip) {
        const bid = CHAR_TO_BLOCK[hitTile];
        if (bid) {
          this.aimedBlock = this.model.blocks.find((b) => b.id === bid) || null;
          this.aimedDist = perpWallDist;
        }
      }

      const lineHeight = Math.floor(viewH / perpWallDist);
      const drawStart = Math.floor(-lineHeight / 2 + viewH / 2);

      let wallX = side === 0 ? this.py + perpWallDist * rayDirY : this.px + perpWallDist * rayDirX;
      wallX -= Math.floor(wallX);

      const tex = this.getTextureForTile(hitTile);
      let texX = Math.floor(wallX * 256);
      if ((side === 0 && rayDirX > 0) || (side === 1 && rayDirY < 0)) {
        texX = 255 - texX;
      }

      ctx.drawImage(tex, texX, 0, 1, 256, x, drawStart, strip, lineHeight);

      // Side & distance fog darkening
      const fog = Math.min(0.72, (side === 1 ? 0.22 : 0.0) + perpWallDist * 0.045);
      if (fog > 0.02) {
        ctx.fillStyle = `rgba(5, 8, 17, ${fog.toFixed(2)})`;
        ctx.fillRect(x, Math.max(0, drawStart), strip, Math.min(viewH, lineHeight));
      }
    }

    // 3D Billboard Sprites for active data packets in corridors
    const sprites = [];
    for (const pkt of this.packets) {
      const wps = LINK_WAYPOINTS[pkt.linkId];
      if (!wps) continue;
      const p0 = pkt.reverse ? wps[1] : wps[0];
      const p1 = pkt.reverse ? wps[0] : wps[1];
      const sx = p0[0] + (p1[0] - p0[0]) * pkt.t;
      const sy = p0[1] + (p1[1] - p0[1]) * pkt.t;
      const distSq = (sx - this.px) ** 2 + (sy - this.py) ** 2;
      sprites.push({ sx, sy, distSq, label: pkt.label, color: pkt.color || '#38bdf8' });
    }
    sprites.sort((a, b) => b.distSq - a.distSq);

    const invDet = 1.0 / (planeX * dirY - dirX * planeY);
    for (const sp of sprites) {
      const relX = sp.sx - this.px;
      const relY = sp.sy - this.py;
      const transformX = invDet * (dirY * relX - dirX * relY);
      const transformY = invDet * (-planeY * relX + planeX * relY);
      if (transformY <= 0.15) continue;

      const spriteScreenX = Math.floor((rw / 2) * (1 + transformX / transformY));
      const spriteSize = Math.min(viewH, Math.abs(Math.floor((viewH / transformY) * 0.45)));
      const drawStartX = Math.floor(-spriteSize / 2 + spriteScreenX);
      const drawEndX = Math.floor(spriteSize / 2 + spriteScreenX);
      const drawCenterY = Math.floor(viewH / 2 + viewH * 0.08 / transformY);

      if (spriteScreenX >= 0 && spriteScreenX < rw && transformY < zBuffer[spriteScreenX]) {
        ctx.save();
        ctx.fillStyle = sp.color;
        ctx.beginPath();
        for (let col = Math.max(0, drawStartX); col < Math.min(rw, drawEndX); col += 2) {
          if (transformY < zBuffer[col]) {
            ctx.fillRect(col, drawCenterY - spriteSize / 3, 2, (spriteSize * 2) / 3);
          }
        }
        ctx.fillStyle = '#090d16dd';
        ctx.font = 'bold 11px monospace';
        const tw = ctx.measureText(sp.label).width + 10;
        ctx.fillRect(spriteScreenX - tw / 2, drawCenterY - spriteSize / 2 - 18, tw, 16);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(sp.label, spriteScreenX - tw / 2 + 5, drawCenterY - spriteSize / 2 - 6);
        ctx.restore();
      }
    }

    // Center Crosshair
    const cx = Math.floor(rw / 2);
    const cy = Math.floor(viewH / 2);
    ctx.strokeStyle = this.aimedBlock ? '#34d399' : '#94a3b888';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - 8, cy); ctx.lineTo(cx + 8, cy);
    ctx.moveTo(cx, cy - 8); ctx.lineTo(cx, cy + 8);
    ctx.stroke();

    // Top-Right 2D Minimap Overlay
    this.drawMinimap(ctx, rw, dirX, dirY, sprites);

    // Classic Wolfenstein Bottom Status Bar
    ctx.fillStyle = '#111827';
    ctx.fillRect(0, viewH, rw, hudH);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, viewH + 1, rw - 2, hudH - 2);

    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 12px monospace';
    const roomName = this.currentRoomName();
    ctx.fillText(`SECTOR: ${roomName}`, 16, viewH + 20);
    ctx.fillStyle = '#64748b';
    ctx.font = '11px monospace';
    ctx.fillText(`POS: (${this.px.toFixed(1)}, ${this.py.toFixed(1)}) | WASD: Walk/Strafe | Drag/Arrows: Turn | E/Click: Inspect`, 16, viewH + 38);

    if (this.aimedBlock) {
      const txt = `TARGET: [${this.aimedBlock.title}] (${this.aimedDist.toFixed(1)}m)`;
      ctx.fillStyle = '#34d399';
      ctx.font = 'bold 12px monospace';
      const tw = ctx.measureText(txt).width;
      ctx.fillText(txt, rw - tw - 16, viewH + 28);
    }
  }

  currentRoomName() {
    if (this.px < 6) return '.NET 10 HOST COMMAND ROOM';
    if (this.px < 7.2) return 'USB CDC BULK EP1/EP2 TUNNEL';
    if (this.px < 14 && this.py < 8.5) {
      return this.model?.isBare ? 'RP2040 BARE-METAL C HALL' : 'RP2040 ZEPHYR RTOS HALL';
    }
    if (this.px >= 14 && this.py < 6.5) return 'WASM3 VM & LINEAR MEMORY CHAMBER';
    return 'I2C0 BUS & VIRTUAL SLAVE 0x42 VAULT';
  }

  drawMinimap(ctx, rw, dirX, dirY, sprites) {
    const scale = 7;
    const ox = rw - this.mapW * scale - 12;
    const oy = 12;

    ctx.fillStyle = 'rgba(7, 11, 20, 0.86)';
    ctx.fillRect(ox - 4, oy - 4, this.mapW * scale + 8, this.mapH * scale + 8);
    ctx.strokeStyle = '#334155';
    ctx.strokeRect(ox - 4, oy - 4, this.mapW * scale + 8, this.mapH * scale + 8);

    for (let y = 0; y < this.mapH; y++) {
      for (let x = 0; x < this.mapW; x++) {
        const ch = MAP_ROWS[y][x];
        if (ch === '0') continue;
        const bid = CHAR_TO_BLOCK[ch];
        if (bid) {
          const b = this.model.blocks.find((m) => m.id === bid);
          ctx.fillStyle = b ? b.color : '#64748b';
        } else if (ch === 'D') {
          ctx.fillStyle = this.model?.isLibUsb ? '#f43f5e' : '#a855f7';
        } else {
          ctx.fillStyle = '#334155';
        }
        ctx.fillRect(ox + x * scale, oy + y * scale, scale - 0.5, scale - 0.5);
      }
    }

    // Packet dots on minimap
    for (const sp of sprites) {
      ctx.fillStyle = sp.color;
      ctx.beginPath();
      ctx.arc(ox + sp.sx * scale, oy + sp.sy * scale, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Player & FOV cone
    const pxm = ox + this.px * scale;
    const pym = oy + this.py * scale;
    ctx.strokeStyle = '#fde68a88';
    ctx.beginPath();
    ctx.moveTo(pxm, pym);
    ctx.lineTo(pxm + (dirX - dirY * 0.6) * 16, pym + (dirY + dirX * 0.6) * 16);
    ctx.moveTo(pxm, pym);
    ctx.lineTo(pxm + (dirX + dirY * 0.6) * 16, pym + (dirY - dirX * 0.6) * 16);
    ctx.stroke();

    ctx.fillStyle = '#fde68a';
    ctx.beginPath();
    ctx.arc(pxm, pym, 3, 0, Math.PI * 2);
    ctx.fill();
  }
}
