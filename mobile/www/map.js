// map.js - dependency-free canvas map for the in-app live view.
//
// Deliberately not a tile service: an internal build has no API key to burn and
// works from a LAN with no internet. Pan/zoom is Web-Mercator over a
// procedurally drawn street grid, which is enough to read relative position,
// distance and direction.
const TILE = 256;

export class LiveMap {
  constructor(canvas) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.center = { lat: 31.2304, lng: 121.4737 };
    this.zoom = 15;
    this.markers = {};
    this.track = [];
    this._drag = null;
    this._pinch = null;
    this._bind();
    this.resize();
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

  // --- projection ---------------------------------------------------------
  project(lat, lng, z = this.zoom) {
    const scale = TILE * 2 ** z;
    const s = Math.sin((lat * Math.PI) / 180);
    return {
      x: ((lng + 180) / 360) * scale,
      y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale,
    };
  }

  unproject(x, y, z = this.zoom) {
    const scale = TILE * 2 ** z;
    const n = Math.PI - (2 * Math.PI * y) / scale;
    return {
      lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))),
      lng: (x / scale) * 360 - 180,
    };
  }

  toScreen(lat, lng) {
    const c = this.project(this.center.lat, this.center.lng);
    const p = this.project(lat, lng);
    return { x: p.x - c.x + this.w / 2, y: p.y - c.y + this.h / 2 };
  }

  fit(points, pad = 64) {
    const pts = (points || []).filter((p) => p && Number.isFinite(p.lat));
    if (!pts.length) return;
    if (pts.length === 1) {
      this.center = { lat: pts[0].lat, lng: pts[0].lng };
      this.draw();
      return;
    }
    const lats = pts.map((p) => p.lat);
    const lngs = pts.map((p) => p.lng);
    this.center = {
      lat: (Math.min(...lats) + Math.max(...lats)) / 2,
      lng: (Math.min(...lngs) + Math.max(...lngs)) / 2,
    };

    // Markers are ~44 px wide and carry a label above them, so the usable box
    // is smaller than the canvas. Zooming until the bounding box fits the raw
    // canvas would leave both markers pinned to the edges.
    const usableW = Math.max(80, this.w - pad * 2);
    const usableH = Math.max(80, this.h - pad * 2 - 70);

    let z = 18;
    for (; z > 4; z--) {
      const a = this.project(Math.min(...lats), Math.min(...lngs), z);
      const b = this.project(Math.max(...lats), Math.max(...lngs), z);
      if (Math.abs(b.x - a.x) <= usableW && Math.abs(b.y - a.y) <= usableH) break;
    }
    this.zoom = z;

    // Re-centre at the chosen zoom so the pair sits in the middle of the
    // usable box rather than wherever the midpoint happened to land.
    const a = this.project(Math.min(...lats), Math.min(...lngs), z);
    const b = this.project(Math.max(...lats), Math.max(...lngs), z);
    this.center = this.unproject((a.x + b.x) / 2, (a.y + b.y) / 2, z);

    // Bias upward: the distance card overlays the bottom of the canvas, so a
    // geometrically centred pair would sit partly behind it.
    const cardPx = 120;
    const shift = this.unproject(
      this.project(this.center.lat, this.center.lng, z).x,
      this.project(this.center.lat, this.center.lng, z).y + cardPx / 2,
      z,
    );
    this.center = shift;
    this.draw();
  }

  /** Shift the view so a screen-space point ends up at the canvas centre. */
  centerOnScreenOffset(dx, dy) {
    const c = this.project(this.center.lat, this.center.lng);
    this.center = this.unproject(c.x + dx, c.y + dy);
    this.draw();
  }

  setMarker(key, marker) {
    if (marker) this.markers[key] = marker;
    else delete this.markers[key];
    this.draw();
  }

  setTrack(points) {
    this.track = points || [];
    this.draw();
  }

  zoomBy(delta) {
    this.zoom = Math.max(4, Math.min(19, this.zoom + delta));
    this.draw();
  }

  // --- input --------------------------------------------------------------
  _bind() {
    const cv = this.cv;
    const point = (e) => {
      const r = cv.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    cv.addEventListener('pointerdown', (e) => {
      const p = point(e);
      this._drag = { x: p.x, y: p.y, center: { ...this.center }, moved: 0 };
      cv.setPointerCapture?.(e.pointerId);
    });

    cv.addEventListener('pointermove', (e) => {
      if (!this._drag) return;
      const p = point(e);
      const c = this.project(this._drag.center.lat, this._drag.center.lng);
      this.center = this.unproject(c.x - (p.x - this._drag.x), c.y - (p.y - this._drag.y));
      this._drag.moved += Math.abs(p.x - this._drag.x) + Math.abs(p.y - this._drag.y);
      this.draw();
      e.preventDefault();
    }, { passive: false });

    cv.addEventListener('pointerup', () => { this._drag = null; });
    cv.addEventListener('pointercancel', () => { this._drag = null; });

    cv.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        this._pinch = { d: this._dist(e), z: this.zoom };
      }
    }, { passive: true });

    cv.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2 && this._pinch) {
        const d = this._dist(e);
        this.zoom = Math.max(4, Math.min(19, this._pinch.z + Math.log2(d / this._pinch.d)));
        this.draw();
      }
    }, { passive: true });

    cv.addEventListener('touchend', () => { this._pinch = null; }, { passive: true });
  }

  _dist(e) {
    const [a, b] = e.touches;
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  }

  // --- drawing ------------------------------------------------------------
  draw() {
    const { ctx, w, h } = this;
    ctx.clearRect(0, 0, w, h);

    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#eef3ea');
    bg.addColorStop(1, '#e6eee2');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const z = Math.round(this.zoom);
    const c = this.project(this.center.lat, this.center.lng, z);
    const ox = c.x - w / 2;
    const oy = c.y - h / 2;
    const x0 = Math.floor(ox / TILE);
    const y0 = Math.floor(oy / TILE);
    const x1 = Math.ceil((ox + w) / TILE);
    const y1 = Math.ceil((oy + h) / TILE);

    // Park / water blocks, deterministic per tile so panning is stable.
    for (let tx = x0; tx <= x1; tx++) {
      for (let ty = y0; ty <= y1; ty++) {
        const sx = tx * TILE - ox;
        const sy = ty * TILE - oy;
        const seed = hash(tx, ty, 3);
        if (seed > 0.87) {
          ctx.fillStyle = '#dbe9ef';
          roundRect(ctx, sx + 8, sy + 8, TILE - 16, TILE - 16, 18);
          ctx.fill();
        } else if (seed > 0.76) {
          ctx.fillStyle = '#dfe9cf';
          roundRect(ctx, sx + 22, sy + 22, TILE - 44, TILE - 44, 26);
          ctx.fill();
        }
      }
    }

    // Streets.
    for (let tx = x0; tx <= x1; tx++) {
      for (let ty = y0; ty <= y1; ty++) {
        const sx = tx * TILE - ox;
        const sy = ty * TILE - oy;
        const rnd = mulberry(hash(tx, ty, 7));
        ctx.strokeStyle = '#f7faf5';
        ctx.lineWidth = 9;
        for (let i = 0; i < 3; i++) {
          const yy = sy + 40 + i * 78 + rnd() * 24;
          ctx.beginPath();
          ctx.moveTo(sx - 4, yy);
          ctx.lineTo(sx + TILE + 4, yy + (rnd() - 0.5) * 12);
          ctx.stroke();
        }
        for (let i = 0; i < 3; i++) {
          const xx = sx + 44 + i * 74 + rnd() * 20;
          ctx.beginPath();
          ctx.moveTo(xx, sy - 4);
          ctx.lineTo(xx + (rnd() - 0.5) * 14, sy + TILE + 4);
          ctx.stroke();
        }
      }
    }

    // Trail.
    if (this.track.length > 1) {
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(96,178,58,0.85)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      this.track.forEach((p, i) => {
        const s = this.toScreen(p.lat, p.lng);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Markers.
    for (const [key, m] of Object.entries(this.markers)) {
      if (!Number.isFinite(m.lat)) continue;
      const s = this.toScreen(m.lat, m.lng);
      const accent = key === 'partner' ? '#7BD23D' : '#3d7ec4';

      ctx.save();
      ctx.shadowColor = 'rgba(20,40,10,.2)';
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
      ctx.font = '700 13px -apple-system, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(m.initials || '?', s.x, s.y);

      if (m.label) {
        ctx.font = '700 12px -apple-system, system-ui, sans-serif';
        const tw = ctx.measureText(m.label).width;
        const bw = tw + 18;
        const bx = s.x - bw / 2;
        const by = s.y - 58;
        ctx.fillStyle = 'rgba(24,32,20,.88)';
        roundRect(ctx, bx, by, bw, 26, 9);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(m.label, s.x, by + 18);
      }
    }

    // Scale bar.
    const a = this.project(this.center.lat, this.center.lng);
    const b = this.project(this.center.lat + 100 / 111320, this.center.lng);
    const px = Math.abs(b.y - a.y);
    ctx.strokeStyle = 'rgba(40,60,30,.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(16, h - 20);
    ctx.lineTo(16 + px, h - 20);
    ctx.stroke();
    ctx.fillStyle = 'rgba(40,60,30,.6)';
    ctx.font = '500 10px -apple-system, system-ui, sans-serif';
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

function hash(x, y, s) {
  let n = x * 374761393 + y * 668265263 + s * 1442695040;
  n = (n ^ (n >> 13)) * 1274126177;
  return ((n ^ (n >> 16)) >>> 0) / 4294967295;
}

function mulberry(a) {
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
