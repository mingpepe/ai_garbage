function mat4Perspective(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function mat4LookAt(eye, center, up) {
  let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len; zy /= len; zz /= len;
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len; xy /= len; xz /= len;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

function mat4Mul(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function mat4TranslateScale(tx, ty, tz, sx, sy, sz) {
  return new Float32Array([
    sx, 0, 0, 0,
    0, sy, 0, 0,
    0, 0, sz, 0,
    tx, ty, tz, 1,
  ]);
}

function hexToRgb(hex) {
  const v = parseInt(hex.replace('#', ''), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

export class ViewWebGLEngine {
  constructor(canvas, onSelectBlock) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl', { antialias: true });
    this.onSelectBlock = onSelectBlock;
    this.model = null;
    this.packets = [];
    this.selectedId = null;

    this.camPos = [0, 8.5, 19.5];
    this.yaw = -Math.PI / 2;
    this.pitch = -0.36;
    this.keys = new Set();
    this.dragging = false;
    this.lastX = 0;
    this.lastY = 0;
    this.blockTextures = new Map();

    if (this.gl) {
      this.initGL();
      this.bindEvents();
    }
  }

  resetCamera() {
    this.camPos = [0, 8.5, 19.5];
    this.yaw = -Math.PI / 2;
    this.pitch = -0.36;
  }

  setModel(model) {
    this.model = model;
    this.rebuildBlockTextures();
  }

  setPackets(packets) {
    this.packets = packets;
  }

  forwardVec() {
    const cp = Math.cos(this.pitch);
    return [Math.cos(this.yaw) * cp, Math.sin(this.pitch), Math.sin(this.yaw) * cp];
  }

  bindEvents() {
    window.addEventListener('keydown', (e) => {
      if (this.canvas.style.display === 'none') return;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));

    this.canvas.addEventListener('mousedown', (e) => {
      if (this.canvas.style.display === 'none') return;
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.downX = e.clientX;
      this.downY = e.clientY;
    });

    window.addEventListener('mouseup', (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) < 5) {
        this.pickBlockAt(e.clientX, e.clientY);
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.dragging || this.canvas.style.display === 'none') return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.yaw += dx * 0.0055;
      this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - dy * 0.0055));
    });

    this.canvas.addEventListener('wheel', (e) => {
      if (this.canvas.style.display === 'none') return;
      e.preventDefault();
      const fwd = this.forwardVec();
      const step = e.deltaY < 0 ? 1.4 : -1.4;
      this.camPos[0] += fwd[0] * step;
      this.camPos[1] = Math.max(0.8, this.camPos[1] + fwd[1] * step);
      this.camPos[2] += fwd[2] * step;
    }, { passive: false });
  }

  updateMovement(dt) {
    if (this.canvas.style.display === 'none') return;
    const speed = (this.keys.has('ShiftLeft') ? 16 : 9) * dt;
    const fwd = this.forwardVec();
    const flatFwd = [Math.cos(this.yaw), 0, Math.sin(this.yaw)];
    const right = [-Math.sin(this.yaw), 0, Math.cos(this.yaw)];

    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) {
      this.camPos[0] += fwd[0] * speed;
      this.camPos[1] = Math.max(0.7, this.camPos[1] + fwd[1] * speed);
      this.camPos[2] += fwd[2] * speed;
    }
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) {
      this.camPos[0] -= fwd[0] * speed;
      this.camPos[1] = Math.max(0.7, this.camPos[1] - fwd[1] * speed);
      this.camPos[2] -= fwd[2] * speed;
    }
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) {
      this.camPos[0] -= right[0] * speed;
      this.camPos[2] -= right[2] * speed;
    }
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) {
      this.camPos[0] += right[0] * speed;
      this.camPos[2] += right[2] * speed;
    }
    if (this.keys.has('KeyE') || this.keys.has('Space')) {
      this.camPos[1] += speed;
    }
    if (this.keys.has('KeyQ') || this.keys.has('KeyC')) {
      this.camPos[1] = Math.max(0.7, this.camPos[1] - speed);
    }
    void flatFwd;
  }

  initGL() {
    const gl = this.gl;
    const vsSrc = `
      attribute vec3 aPos;
      attribute vec3 aNorm;
      attribute vec2 aUV;
      uniform mat4 uMVP;
      uniform mat4 uModel;
      varying vec3 vNorm;
      varying vec2 vUV;
      void main() {
        vNorm = mat3(uModel) * aNorm;
        vUV = aUV;
        gl_Position = uMVP * vec4(aPos, 1.0);
      }
    `;
    const fsSrc = `
      precision mediump float;
      varying vec3 vNorm;
      varying vec2 vUV;
      uniform vec3 uColor;
      uniform float uUseTex;
      uniform sampler2D uTex;
      void main() {
        vec3 n = normalize(vNorm);
        float diff = max(dot(n, normalize(vec3(0.4, 0.85, 0.5))), 0.0);
        float light = 0.42 + 0.58 * diff;
        if (uUseTex > 0.5 && abs(n.z) > 0.8) {
          vec4 tc = texture2D(uTex, vUV);
          gl_FragColor = vec4(tc.rgb * (0.75 + 0.25 * diff), 1.0);
        } else if (uUseTex > 0.5 && abs(n.x) > 0.8) {
          vec4 tc = texture2D(uTex, vUV);
          gl_FragColor = vec4(tc.rgb * 0.68, 1.0);
        } else {
          gl_FragColor = vec4(uColor * light, 1.0);
        }
      }
    `;

    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    this.prog = prog;

    this.loc = {
      aPos: gl.getAttribLocation(prog, 'aPos'),
      aNorm: gl.getAttribLocation(prog, 'aNorm'),
      aUV: gl.getAttribLocation(prog, 'aUV'),
      uMVP: gl.getUniformLocation(prog, 'uMVP'),
      uModel: gl.getUniformLocation(prog, 'uModel'),
      uColor: gl.getUniformLocation(prog, 'uColor'),
      uUseTex: gl.getUniformLocation(prog, 'uUseTex'),
      uTex: gl.getUniformLocation(prog, 'uTex'),
    };

    // Unit cube [-0.5..0.5] with normals and upright UVs on front/back/left/right faces
    const v = new Float32Array([
      // Front (+Z)
      -0.5,-0.5, 0.5,  0,0,1,  0,1,   0.5,-0.5, 0.5,  0,0,1,  1,1,   0.5, 0.5, 0.5,  0,0,1,  1,0,
      -0.5,-0.5, 0.5,  0,0,1,  0,1,   0.5, 0.5, 0.5,  0,0,1,  1,0,  -0.5, 0.5, 0.5,  0,0,1,  0,0,
      // Back (-Z)
       0.5,-0.5,-0.5,  0,0,-1, 0,1,  -0.5,-0.5,-0.5,  0,0,-1, 1,1,  -0.5, 0.5,-0.5,  0,0,-1, 1,0,
       0.5,-0.5,-0.5,  0,0,-1, 0,1,  -0.5, 0.5,-0.5,  0,0,-1, 1,0,   0.5, 0.5,-0.5,  0,0,-1, 0,0,
      // Top (+Y)
      -0.5, 0.5, 0.5,  0,1,0,  0,1,   0.5, 0.5, 0.5,  0,1,0,  1,1,   0.5, 0.5,-0.5,  0,1,0,  1,0,
      -0.5, 0.5, 0.5,  0,1,0,  0,1,   0.5, 0.5,-0.5,  0,1,0,  1,0,  -0.5, 0.5,-0.5,  0,1,0,  0,0,
      // Bottom (-Y)
      -0.5,-0.5,-0.5,  0,-1,0, 0,1,   0.5,-0.5,-0.5,  0,-1,0, 1,1,   0.5,-0.5, 0.5,  0,-1,0, 1,0,
      -0.5,-0.5,-0.5,  0,-1,0, 0,1,   0.5,-0.5, 0.5,  0,-1,0, 1,0,  -0.5,-0.5, 0.5,  0,-1,0, 0,0,
      // Right (+X)
       0.5,-0.5, 0.5,  1,0,0,  0,1,   0.5,-0.5,-0.5,  1,0,0,  1,1,   0.5, 0.5,-0.5,  1,0,0,  1,0,
       0.5,-0.5, 0.5,  1,0,0,  0,1,   0.5, 0.5,-0.5,  1,0,0,  1,0,   0.5, 0.5, 0.5,  1,0,0,  0,0,
      // Left (-X)
      -0.5,-0.5,-0.5, -1,0,0,  0,1,  -0.5,-0.5, 0.5, -1,0,0,  1,1,  -0.5, 0.5, 0.5, -1,0,0,  1,0,
      -0.5,-0.5,-0.5, -1,0,0,  0,1,  -0.5, 0.5, 0.5, -1,0,0,  1,0,  -0.5, 0.5,-0.5, -1,0,0,  0,0,
    ]);
    this.cubeBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);

    // PCB Floor grid lines
    const gridVerts = [];
    for (let i = -22; i <= 22; i += 2) {
      gridVerts.push(i, 0, -18, 0, 1, 0, 0, 0, i, 0, 18, 0, 1, 0, 0, 0);
      gridVerts.push(-22, 0, i, 0, 1, 0, 0, 0, 22, 0, i, 0, 1, 0, 0, 0);
    }
    this.gridCount = gridVerts.length / 8;
    this.gridBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.gridBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(gridVerts), gl.STATIC_DRAW);
  }

  rebuildBlockTextures() {
    const gl = this.gl;
    if (!gl || !this.model) return;

    for (const b of this.model.blocks) {
      const c = document.createElement('canvas');
      c.width = 512;
      c.height = 512;
      const ctx = c.getContext('2d');

      ctx.fillStyle = '#0d1526';
      ctx.fillRect(0, 0, 512, 512);
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 10;
      ctx.strokeRect(8, 8, 496, 496);

      ctx.fillStyle = b.color;
      ctx.fillRect(14, 14, 484, 72);
      ctx.fillStyle = '#060911';
      ctx.font = 'bold 26px monospace';
      ctx.fillText(b.title.slice(0, 26), 24, 58);

      ctx.fillStyle = '#94a3b8';
      ctx.font = '20px monospace';
      ctx.fillText(b.zone, 24, 122);

      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(24, 140);
      ctx.lineTo(488, 140);
      ctx.stroke();

      ctx.fillStyle = '#e2e8f0';
      ctx.font = '22px monospace';
      for (let i = 0; i < b.wallLines.length; i++) {
        ctx.fillStyle = i === 0 ? '#fde68a' : '#e2e8f0';
        ctx.fillText(b.wallLines[i].slice(0, 32), 26, 184 + i * 48);
      }

      ctx.fillStyle = '#64748b';
      ctx.font = '18px monospace';
      ctx.fillText('[Click block to inspect symbols]', 26, 486);

      let tex = this.blockTextures.get(b.id);
      if (!tex) {
        tex = gl.createTexture();
        this.blockTextures.set(b.id, tex);
      }
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
  }

  pickBlockAt(clientX, clientY) {
    if (!this.model) return;
    const rect = this.canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = 1 - ((clientY - rect.top) / rect.height) * 2;
    const aspect = rect.width / Math.max(1, rect.height);
    const tanHalf = Math.tan((55 * Math.PI) / 360);

    const fwd = this.forwardVec();
    const right = [-Math.sin(this.yaw), 0, Math.cos(this.yaw)];
    // Orthonormal camera up
    const up = [
      right[1] * fwd[2] - right[2] * fwd[1],
      right[2] * fwd[0] - right[0] * fwd[2],
      right[0] * fwd[1] - right[1] * fwd[0],
    ];

    let rx = fwd[0] + right[0] * nx * aspect * tanHalf + up[0] * ny * tanHalf;
    let ry = fwd[1] + right[1] * nx * aspect * tanHalf + up[1] * ny * tanHalf;
    let rz = fwd[2] + right[2] * nx * aspect * tanHalf + up[2] * ny * tanHalf;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl; ry /= rl; rz /= rl;

    let best = null;
    let bestT = Infinity;
    for (const b of this.model.blocks) {
      const p = b.pos3d;
      const minB = [p.x - p.w / 2, 0, p.z - p.d / 2];
      const maxB = [p.x + p.w / 2, p.h, p.z + p.d / 2];
      const d = [rx, ry, rz];
      let tmin = -Infinity, tmax = Infinity;
      for (let a = 0; a < 3; a++) {
        if (Math.abs(d[a]) < 1e-6) {
          if (this.camPos[a] < minB[a] || this.camPos[a] > maxB[a]) { tmin = Infinity; break; }
        } else {
          let t1 = (minB[a] - this.camPos[a]) / d[a];
          let t2 = (maxB[a] - this.camPos[a]) / d[a];
          if (t1 > t2) [t1, t2] = [t2, t1];
          tmin = Math.max(tmin, t1);
          tmax = Math.min(tmax, t2);
        }
      }
      if (tmax >= Math.max(0, tmin) && tmin < bestT) {
        bestT = tmin;
        best = b;
      }
    }
    if (best) {
      this.selectedId = best.id;
      this.onSelectBlock?.(best);
    }
  }

  bindBufferAttribs(buf) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(this.loc.aPos);
    gl.vertexAttribPointer(this.loc.aPos, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(this.loc.aNorm);
    gl.vertexAttribPointer(this.loc.aNorm, 3, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(this.loc.aUV);
    gl.vertexAttribPointer(this.loc.aUV, 2, gl.FLOAT, false, 32, 24);
  }

  drawBox(vp, tx, ty, tz, sx, sy, sz, rgb, tex = null) {
    const gl = this.gl;
    const modelMat = mat4TranslateScale(tx, ty, tz, sx, sy, sz);
    const mvp = mat4Mul(vp, modelMat);
    gl.uniformMatrix4fv(this.loc.uModel, false, modelMat);
    gl.uniformMatrix4fv(this.loc.uMVP, false, mvp);
    gl.uniform3fv(this.loc.uColor, rgb);
    if (tex) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(this.loc.uTex, 0);
      gl.uniform1f(this.loc.uUseTex, 1.0);
    } else {
      gl.uniform1f(this.loc.uUseTex, 0.0);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 36);
  }

  render(dt) {
    const gl = this.gl;
    if (!gl || !this.model) return;
    this.updateMovement(dt);

    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    const cw = Math.max(1, Math.floor(rect.width * dpr));
    const ch = Math.max(1, Math.floor(rect.height * dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }

    gl.viewport(0, 0, cw, ch);
    gl.clearColor(0.03, 0.05, 0.09, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(this.prog);

    const fwd = this.forwardVec();
    const center = [this.camPos[0] + fwd[0], this.camPos[1] + fwd[1], this.camPos[2] + fwd[2]];
    const proj = mat4Perspective((55 * Math.PI) / 180, cw / ch, 0.1, 140.0);
    const view = mat4LookAt(this.camPos, center, [0, 1, 0]);
    const vp = mat4Mul(proj, view);

    // Draw floor grid
    this.bindBufferAttribs(this.gridBuf);
    const ident = mat4TranslateScale(0, 0, 0, 1, 1, 1);
    gl.uniformMatrix4fv(this.loc.uModel, false, ident);
    gl.uniformMatrix4fv(this.loc.uMVP, false, vp);
    gl.uniform3fv(this.loc.uColor, [0.12, 0.19, 0.32]);
    gl.uniform1f(this.loc.uUseTex, 0.0);
    gl.drawArrays(gl.LINES, 0, this.gridCount);

    // Draw cubes
    this.bindBufferAttribs(this.cubeBuf);

    // Draw bus conduits between blocks
    for (const link of this.model.links) {
      const b1 = this.model.blocks.find((x) => x.id === link.from)?.pos3d;
      const b2 = this.model.blocks.find((x) => x.id === link.to)?.pos3d;
      if (!b1 || !b2) continue;
      const rgb = link.blocked ? [0.85, 0.18, 0.25] : hexToRgb(link.color);
      const steps = 8;
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        const lx = b1.x + (b2.x - b1.x) * t;
        const lz = b1.z + (b2.z - b1.z) * t;
        this.drawBox(vp, lx, 0.18, lz, 0.35, 0.18, 0.35, rgb, null);
      }
    }

    // Draw subsystem monoliths
    for (const b of this.model.blocks) {
      const p = b.pos3d;
      const isSel = this.selectedId === b.id;
      const rgb = isSel ? [0.95, 0.95, 1.0] : hexToRgb(b.color);
      const tex = this.blockTextures.get(b.id);
      this.drawBox(vp, p.x, p.h / 2, p.z, p.w, p.h, p.d, rgb, tex);
    }

    // Draw animated 3D packets flying between blocks
    for (const pkt of this.packets) {
      const link = this.model.links.find((l) => l.id === pkt.linkId);
      if (!link) continue;
      const b1 = this.model.blocks.find((x) => x.id === (pkt.reverse ? link.to : link.from))?.pos3d;
      const b2 = this.model.blocks.find((x) => x.id === (pkt.reverse ? link.from : link.to))?.pos3d;
      if (!b1 || !b2) continue;
      const px = b1.x + (b2.x - b1.x) * pkt.t;
      const pz = b1.z + (b2.z - b1.z) * pkt.t;
      const py = 1.2 + Math.sin(pkt.t * Math.PI) * 1.1;
      this.drawBox(vp, px, py, pz, 0.65, 0.65, 0.65, hexToRgb(pkt.color || '#38bdf8'), null);
    }
  }
}
