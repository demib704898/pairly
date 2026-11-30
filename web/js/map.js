// map.js - dependency-free canvas map: Web-Mercator projection, procedural
// street grid (deterministic per tile so panning is stable), trail, markers.
export class PairMap {
  constructor(canvas, opts = {}) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.center = opts.center || { lat: 31.2304, lng: 121.4737 };
    this.zoom = opts.zoom ?? 15;
    this.tracks = {};        // key -> [{lat,lng,ts}]
    this.markers = {};       // key -> {lat,lng,label,sub,battery,photo,color}
    this.fences = [];
    this.stops = [];
    this.onPick = null;
    this._drag = null;
    this._bind();
    this.resize();
    window.addEventListener('resize', () => { this.resize(); this.draw(); });
    this.draw();
  }

  resize() {
    const r = this.cv.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.w = Math.max(1, Math.round(r.width));
    this.h = Math.max(1, Math.round(r.height));
    this.cv.width = Math.round(this.w * dpr);
    this.cv.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // --- projection -----------------------------------------------------------
  project(lat, lng, z = this.zoom) {
    const scale = 256 * 2 ** z;
    const x = ((lng + 180) / 360) * scale;
    const s = Math.sin((lat * Math.PI) / 180);
    const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale;
    return { x, y, scale };
  }
  unproject(x, y, z = this.zoom) {
    const scale = 256 * 2 ** z;
    const lng = (x / scale) * 360 - 180;
    const n = Math.PI - (2 * Math.PI * y) / scale;
    const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return { lat, lng };
  }
  worldToScreen(lat, lng) {
    const c = this.project(this.center.lat, this.center.lng);
    const p = this.project(lat, lng);
    return { x: p.x - c.x + this.w / 2, y: p.y - c.y + this.h / 2 };
  }
  screenToWorld(sx, sy) {
    const c = this.project(this.center.lat, this.center.lng);
    return this.unproject(c.x + sx - this.w / 2, c.y + sy - this.h / 2);
  }

  fit(points, pad = 56) {
    const pts = points.filter((p) => p && p.lat != null);
    if (!pts.length) return;
    if (pts.length === 1) { this.center = { lat: pts[0].lat, lng: pts[0].lng }; this.draw(); return; }
    const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
    this.center = { lat: (minLat + maxLat) / 2, lng: (minLng + maxLng) / 2 };
    let z = 16;
    for (; z > 6; z--) {
      const a = this.project(minLat, minLng, z);
      const b = this.project(maxLat, maxLng, z);
      if (Math.abs(b.x - a.x) < this.w - pad * 2 && Math.abs(b.y - a.y) < this.h - pad * 2) break;
    }
    this.zoom = z;
    this.draw();
  }

  setTrack(key, points) { this.tracks[key] = points || []; this.draw(); }
  setMarker(key, marker) { if (marker) this.markers[key] = marker; else delete this.markers[key]; this.draw(); }
  setFences(f) { this.fences = f || []; this.draw(); }
  setStops(s) { this.stops = s || []; this.draw(); }

  // --- interaction ---------------------------------------------------------
  _bind() {
    const cv = this.cv;
    const down = (e) => {
      const p = this._pt(e);
      this._drag = { x: p.x, y: p.y, center: { ...this.center }, moved: 0 };
      cv.setPointerCapture?.(e.pointerId);
    };
    const move = (e) => {
      if (!this._drag) return;
      const p = this._pt(e);
      const c = this.project(this._drag.center.lat, this._drag.center.lng);
      const next = this.unproject(c.x - (p.x - this._drag.x), c.y - (p.y - this._drag.y));
      this.center = next;
      this._drag.moved += Math.abs(p.x - this._drag.x) + Math.abs(p.y - this._drag.y);
      this.draw();
      e.preventDefault();
    };
    const up = (e) => {
      if (this._drag && this._drag.moved < 6 && this.onPick) {
        const p = this._pt(e);
        this.onPick(this.screenToWorld(p.x, p.y));
      }
      this._drag = null;
    };
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointermove', move, { passive: false });
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', () => { this._drag = null; });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = this._pt(e);
      const before = this.screenToWorld(p.x, p.y);
      this.zoom = Math.max(3, Math.min(19, this.zoom - Math.sign(e.deltaY) * 0.6));
      const after = this.screenToWorld(p.x, p.y);
      const c = this.project(this.center.lat, this.center.lng);
      const d = this.project(after.lat, after.lng);
      const b = this.project(before.lat, before.lng);
      this.center = this.unproject(c.x + (b.x - d.x), c.y + (b.y - d.y));
      this.draw();
    }, { passive: false });
    // pinch
    let pinch = null;
    cv.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) pinch = { d: this._dist(e), z: this.zoom };
    }, { passive: true });
    cv.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2 && pinch) {
        const d = this._dist(e);
        this.zoom = Math.max(3, Math.min(19, pinch.z + Math.log2(d / pinch.d)));
        this.draw();
      }
    }, { passive: true });
    cv.addEventListener('touchend', () => { pinch = null; }, { passive: true });
    const zoomBtn = (dir) => {
      this.zoom = Math.max(3, Math.min(19, this.zoom + dir));
      this.draw();
    };
    this.zoomIn = () => zoomBtn(1);
    this.zoomOut = () => zoomBtn(-1);
  }
  _pt(e) {
    const r = this.cv.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  _dist(e) {
    const [a, b] = e.touches;
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  }

  // --- drawing -------------------------------------------------------------
  draw() {
    const { ctx, w, h } = this;
    ctx.clearRect(0, 0, w, h);
    this._drawBase();
    this._drawFences();
    this._drawTracks();
    this._drawStops();
    this._drawMarkers();
    this._drawScale();
  }

  _drawBase() {
    const { ctx, w, h } = this;
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#eef3ea');
    g.addColorStop(1, '#e6eee2');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    const z = Math.round(this.zoom);
    const tileSize = 256;
    const c = this.project(this.center.lat, this.center.lng, z);
    const ox = c.x - w / 2, oy = c.y - h / 2;
    const t0x = Math.floor(ox / tileSize), t0y = Math.floor(oy / tileSize);
    const t1x = Math.ceil((ox + w) / tileSize), t1y = Math.ceil((oy + h) / tileSize);

    // water / parks: deterministic per coarse tile
    for (let tx = t0x; tx <= t1x; tx++) {
      for (let ty = t0y; ty <= t1y; ty++) {
        const sx = tx * tileSize - ox, sy = ty * tileSize - oy;
        const seed = hash2(tx, ty, 3);
        if (seed > 0.86) {
          ctx.fillStyle = '#dbe9ef';
          roundRect(ctx, sx + 8, sy + 8, tileSize - 16, tileSize - 16, 18);
          ctx.fill();
        } else if (seed > 0.74) {
          ctx.fillStyle = '#dfe9cf';
          roundRect(ctx, sx + 22, sy + 22, tileSize - 44, tileSize - 44, 26);
          ctx.fill();
        }
      }
    }

    // street grid
    for (let tx = t0x; tx <= t1x; tx++) {
      for (let ty = t0y; ty <= t1y; ty++) {
        const sx = tx * tileSize - ox, sy = ty * tileSize - oy;
        const rnd = mulberry(hash2(tx, ty, 7));
        ctx.strokeStyle = '#f7faf5';
        ctx.lineWidth = 9;
        for (let i = 0; i < 3; i++) {
          const y = sy + 40 + i * 78 + rnd() * 26;
          ctx.beginPath();
          ctx.moveTo(sx - 4, y);
          ctx.lineTo(sx + tileSize + 4, y + (rnd() - 0.5) * 14);
          ctx.stroke();
        }
        for (let i = 0; i < 3; i++) {
          const x = sx + 44 + i * 74 + rnd() * 22;
          ctx.beginPath();
          ctx.moveTo(x, sy - 4);
          ctx.lineTo(x + (rnd() - 0.5) * 16, sy + tileSize + 4);
          ctx.stroke();
        }
        if (rnd() > 0.55) {
          ctx.strokeStyle = '#e8dcc0';
          ctx.lineWidth = 14;
          const y = sy + tileSize * 0.42;
          ctx.beginPath();
          ctx.moveTo(sx - 6, y);
          ctx.bezierCurveTo(sx + 80, y - 26, sx + 170, y + 30, sx + tileSize + 6, y - 8);
          ctx.stroke();
        }
      }
    }

    // vignette so markers read clearly
    const vg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.25, w / 2, h / 2, Math.max(w, h) * 0.75);
    vg.addColorStop(0, 'rgba(255,255,255,0)');
    vg.addColorStop(1, 'rgba(233,240,229,0.85)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, w, h);
  }

  _drawTracks() {
    const { ctx } = this;
    for (const [key, pts] of Object.entries(this.tracks)) {
      if (!pts || pts.length < 2) continue;
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = key === 'partner' ? 'rgba(96,178,58,0.9)' : 'rgba(46,120,200,0.75)';
      ctx.lineWidth = key === 'partner' ? 4 : 3;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const s = this.worldToScreen(p.lat, p.lng);
        if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
      ctx.restore();
    }
  }

  _drawFences() {
    const { ctx } = this;
    for (const f of this.fences) {
      const s = this.worldToScreen(f.lat, f.lng);
      const a = this.project(f.lat, f.lng);
      const b = this.project(f.lat + f.radius / 111320, f.lng);
      const rpx = Math.abs(b.y - a.y);
      ctx.beginPath();
      ctx.arc(s.x, s.y, rpx, 0, Math.PI * 2);
      ctx.fillStyle = f.inside ? 'rgba(123,210,61,0.16)' : 'rgba(123,210,61,0.07)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(96,178,58,0.65)';
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#3f6b22';
      ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(f.label, s.x, s.y - rpx - 6);
    }
  }

  _drawStops() {
    const { ctx } = this;
    for (const st of this.stops) {
      const s = this.worldToScreen(st.lat, st.lng);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 8, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.fill();
      ctx.strokeStyle = '#7BD23D';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  }

  _drawMarkers() {
    const { ctx } = this;
    for (const [key, m] of Object.entries(this.markers)) {
      if (m.lat == null) continue;
      const s = this.worldToScreen(m.lat, m.lng);
      const accent = m.color || (key === 'partner' ? '#7BD23D' : '#3d7ec4');
      ctx.save();
      ctx.shadowColor = 'rgba(20,40,10,0.18)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 4;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 21, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(s.x, s.y, 17, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();

      ctx.fillStyle = '#fff';
      ctx.font = '700 13px ui-sans-serif, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(m.initials || '?', s.x, s.y - 1);

      // label bubble
      const label = m.label || '';
      const sub = m.sub || '';
      if (label || sub) {
        ctx.font = '700 12px ui-sans-serif, system-ui, sans-serif';
        const w1 = ctx.measureText(label).width;
        ctx.font = '500 11px ui-sans-serif, system-ui, sans-serif';
        const w2 = ctx.measureText(sub).width;
        const bw = Math.max(w1, w2) + 20;
        const bx = s.x - bw / 2, by = s.y - 62;
        ctx.fillStyle = 'rgba(24,32,20,0.86)';
        roundRect(ctx, bx, by, bw, 36, 10);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.font = '700 12px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(label, s.x, by + 16);
        ctx.fillStyle = 'rgba(255,255,255,0.72)';
        ctx.font = '500 11px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(sub, s.x, by + 30);
      }
    }
  }

  _drawScale() {
    const { ctx, w, h } = this;
    // 100 m scale bar
    const a = this.project(this.center.lat, this.center.lng);
    const b = this.project(this.center.lat + 100 / 111320, this.center.lng);
    const px = Math.abs(b.y - a.y);
    ctx.strokeStyle = 'rgba(40,60,30,0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(16, h - 20);
    ctx.lineTo(16 + px, h - 20);
    ctx.stroke();
    ctx.fillStyle = 'rgba(40,60,30,0.6)';
    ctx.font = '500 10px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('100 m', 16, h - 26);
  }
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function hash2(x, y, s) {
  let n = x * 374761393 + y * 668265263 + s * 1442695040;
  n = (n ^ (n >> 13)) * 1274126177;
  return ((n ^ (n >> 16)) >>> 0) / 4294967295;
}

function mulberry(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
