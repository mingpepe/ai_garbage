export class View2DEngine {
  constructor(canvas, onSelectBlock) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSelectBlock = onSelectBlock;
    this.model = null;
    this.packets = [];
    this.selectedId = null;
    this.hoveredId = null;

    this.scale = 0.88;
    this.panX = 30;
    this.panY = 20;
    this.dragging = false;
    this.lastX = 0;
    this.lastY = 0;

    this.bindEvents();
  }

  setModel(model) {
    this.model = model;
  }

  setPackets(packets) {
    this.packets = packets;
  }

  resetCamera() {
    this.scale = 0.88;
    this.panX = 30;
    this.panY = 20;
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.panX) / this.scale,
      y: (sy - this.panY) / this.scale,
    };
  }

  bindEvents() {
    this.canvas.addEventListener('wheel', (e) => {
      if (this.canvas.style.display === 'none') return;
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const before = this.screenToWorld(mx, my);
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      this.scale = Math.min(2.4, Math.max(0.4, this.scale * factor));
      this.panX = mx - before.x * this.scale;
      this.panY = my - before.y * this.scale;
    }, { passive: false });

    this.canvas.addEventListener('mousedown', (e) => {
      if (this.canvas.style.display === 'none') return;
      const rect = this.canvas.getBoundingClientRect();
      const pt = this.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const hit = this.hitTest(pt.x, pt.y);
      if (hit) {
        this.selectedId = hit.id;
        this.onSelectBlock?.(hit);
      }
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    });

    window.addEventListener('mouseup', () => {
      this.dragging = false;
    });

    this.canvas.addEventListener('mousemove', (e) => {
      if (this.canvas.style.display === 'none') return;
      const rect = this.canvas.getBoundingClientRect();
      if (this.dragging) {
        this.panX += e.clientX - this.lastX;
        this.panY += e.clientY - this.lastY;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
      } else {
        const pt = this.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        const hit = this.hitTest(pt.x, pt.y);
        this.hoveredId = hit ? hit.id : null;
        this.canvas.style.cursor = hit ? 'pointer' : 'grab';
      }
    });
  }

  hitTest(wx, wy) {
    if (!this.model) return null;
    for (const b of this.model.blocks) {
      const { x, y, w, h } = b.pos2d;
      if (wx >= x && wx <= x + w && wy >= y && wy <= y + h) {
        return b;
      }
    }
    return null;
  }

  blockCenter(id) {
    const b = this.model.blocks.find((x) => x.id === id);
    if (!b) return { x: 0, y: 0 };
    return {
      x: b.pos2d.x + b.pos2d.w / 2,
      y: b.pos2d.y + b.pos2d.h / 2,
    };
  }

  render() {
    if (!this.model) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    if (this.canvas.width !== Math.floor(rect.width * dpr) || this.canvas.height !== Math.floor(rect.height * dpr)) {
      this.canvas.width = Math.floor(rect.width * dpr);
      this.canvas.height = Math.floor(rect.height * dpr);
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, rect.width, rect.height);

    ctx.translate(this.panX, this.panY);
    ctx.scale(this.scale, this.scale);

    // Subtle engineering dot grid
    ctx.fillStyle = '#1e293b';
    for (let gx = 0; gx <= 1480; gx += 40) {
      for (let gy = 0; gy <= 740; gy += 40) {
        ctx.fillRect(gx, gy, 1.5, 1.5);
      }
    }

    // Domain zone backdrops
    const zones = [
      { x: 55, y: 65, w: 300, h: 605, label: 'HOST PROCESS (.NET 10 C#)', border: '#38bdf866' },
      { x: 395, y: 65, w: 680, h: 605, label: this.model.isBare ? 'RP2040js + BARE-METAL C + WASM3' : 'RP2040js + ZEPHYR RTOS v3.7 + WASM3', border: '#f59e0b66' },
      { x: 1105, y: 65, w: 310, h: 605, label: 'I2C0 BUS, VIRTUAL 0x42 & ANALYZER', border: '#34d39966' },
    ];

    for (const z of zones) {
      ctx.fillStyle = '#0f172a99';
      ctx.strokeStyle = z.border;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.roundRect(z.x, z.y, z.w, z.h, 12);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#94a3b8';
      ctx.font = 'bold 12px monospace';
      ctx.fillText(z.label, z.x + 14, z.y + 24);
    }

    // Draw communication links
    for (const link of this.model.links) {
      const p1 = this.blockCenter(link.from);
      const p2 = this.blockCenter(link.to);

      ctx.save();
      ctx.strokeStyle = link.blocked ? '#f43f5e88' : link.color;
      ctx.lineWidth = link.blocked ? 2.5 : 2.2;
      if (link.blocked) ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Midpoint protocol tag
      const mx = (p1.x + p2.x) / 2;
      const my = (p1.y + p2.y) / 2;
      ctx.font = '10px monospace';
      const txt = link.blocked ? '✖ NO USBIP/HW IN SIM' : link.label;
      const tw = ctx.measureText(txt).width + 12;
      ctx.fillStyle = link.blocked ? '#450a0aee' : '#0b1120ee';
      ctx.strokeStyle = link.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(mx - tw / 2, my - 10, tw, 20, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = link.blocked ? '#fda4af' : '#e2e8f0';
      ctx.fillText(txt, mx - tw / 2 + 6, my + 3.5);
      ctx.restore();
    }

    // Draw function blocks
    for (const b of this.model.blocks) {
      const { x, y, w, h } = b.pos2d;
      const isSel = this.selectedId === b.id;
      const isHov = this.hoveredId === b.id;

      ctx.fillStyle = isSel ? '#1e293b' : '#111827';
      ctx.strokeStyle = isSel ? '#ffffff' : b.color;
      ctx.lineWidth = isSel ? 2.8 : isHov ? 2.2 : 1.5;

      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 9);
      ctx.fill();
      ctx.stroke();

      // Header bar
      ctx.fillStyle = b.color + '33';
      ctx.beginPath();
      ctx.roundRect(x, y, w, 30, [9, 9, 0, 0]);
      ctx.fill();

      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 12px monospace';
      ctx.fillText(b.title, x + 10, y + 19);

      ctx.fillStyle = '#94a3b8';
      ctx.font = '10px monospace';
      ctx.fillText(b.subtitle, x + 10, y + 44);

      ctx.fillStyle = '#cbd5e1';
      ctx.font = '10.5px monospace';
      for (let i = 1; i < b.wallLines.length; i++) {
        const ly = y + 48 + i * 15;
        if (ly < y + h - 6) {
          ctx.fillText('• ' + b.wallLines[i], x + 10, ly);
        }
      }
    }

    // Draw animated packets
    for (const pkt of this.packets) {
      const link = this.model.links.find((l) => l.id === pkt.linkId);
      if (!link) continue;
      const a = pkt.reverse ? this.blockCenter(link.to) : this.blockCenter(link.from);
      const b = pkt.reverse ? this.blockCenter(link.from) : this.blockCenter(link.to);
      const px = a.x + (b.x - a.x) * pkt.t;
      const py = a.y + (b.y - a.y) * pkt.t;

      ctx.fillStyle = pkt.color || '#38bdf8';
      ctx.beginPath();
      ctx.arc(px, py, 7, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = 'bold 10px monospace';
      const w = ctx.measureText(pkt.label).width + 10;
      ctx.fillStyle = '#0f172aee';
      ctx.strokeStyle = pkt.color || '#38bdf8';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(px - w / 2, py - 24, w, 16, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(pkt.label, px - w / 2 + 5, py - 12.5);
    }

    ctx.restore();
  }
}
