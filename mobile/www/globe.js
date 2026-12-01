// globe.js - a 3D earth with both people on it, no dependencies.
//
// Why not three.js: this runs inside a Capacitor WebView with no bundler and no
// network guarantee. A ~30 KB of canvas math beats a 600 KB library that would
// have to be vendored and still needs a WebGL context that WKWebView may refuse
// on older devices.
//
// What it does:
//   * orthographic projection of a sphere, with a slow idle rotation and drag
//   * lat/lng to screen, with back-face culling so markers hide behind the earth
//   * a great-circle arc between the two people, drawn only over the visible side
//   * a starfield and graticule so the sphere reads as a globe, not a circle
//
// The projection is deliberately simple: an orthographic view is what "see the
// whole planet with two dots on it" needs, and it has no perspective distortion
// to confuse "is that near the horizon or behind it".
const DEG = Math.PI / 180;

export class Globe {
  constructor(canvas, opts = {}) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    // `spin` rotates the globe; 0 shows 0 deg longitude at the centre.
    this.spin = opts.spin ?? 0;
    this.tilt = opts.tilt ?? 12 * DEG; // slight axial tilt for depth
    this.markers = [];
    this.autoRotate = opts.autoRotate !== false;
    // Zoom grows the globe beyond the canvas so a city becomes readable.
    // 1 = whole planet visible; up to ~4 = close-in on a region.
    this.zoom = 1;
    this._drag = null;
    this._pinch = null;
    this._raf = null;
    this._last = 0;
    this._bind();
    this.resize();
    this._start();
  }

  resize() {
    const r = this.cv.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(1, Math.round(r.width));
    this.h = Math.max(1, Math.round(r.height));
    this.cv.width = Math.round(this.w * dpr);
    this.cv.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.R = Math.min(this.w, this.h) * 0.42 * this.zoom;
    this.cx = this.w / 2;
    this.cy = this.h / 2;
    this._seedStars();
    this.draw();
  }

  /** markers: [{ lat, lng, label, color, initials }] */
  setMarkers(list) {
    this.markers = (list || []).filter((m) => Number.isFinite(m.lat) && Number.isFinite(m.lng));
    // Point the globe at the pair so both are visible on first paint.
    if (this.markers.length && !this._userRotated) this._faceMarkers();
    this.draw();
  }

  /**
   * Rotate so the midpoint of the markers faces the viewer.
   *
   * The subtlety: longitude wraps. Beijing (116E) and San Francisco (122W) are
   * 122 degrees apart going west but 238 going east, and a naive average of
   * (116 + -122)/2 puts the view on Africa with both markers round the back.
   * The mean must be taken on the circle, not on the numbers.
   */
  _faceMarkers() {
    if (!this.markers.length) return;

    // Average the unit vectors on the longitude circle: this handles wraparound
    // and points at the short arc between the two.
    let sx = 0;
    let sy = 0;
    for (const m of this.markers) {
      sx += Math.cos(m.lng * DEG);
      sy += Math.sin(m.lng * DEG);
    }
    const midLng = Math.atan2(sy, sx) / DEG;

    const lats = this.markers.map((m) => m.lat);
    const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;

    // spin is negated because project() adds it to the longitude: to bring
    // midLng to the front (lambda = 0) we need spin = -midLng.
    this.spin = -midLng * DEG;
    this.tilt = midLat * DEG * 0.85;
  }

  recentre() {
    this._userRotated = false;
    this._faceMarkers();
    this.draw();
  }

  destroy() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
  }

  // ---------------------------------------------------------------- input
  _bind() {
    const cv = this.cv;
    const pt = (e) => {
      const r = cv.getBoundingClientRect();
      const t = e.touches?.[0] || e;
      return { x: t.clientX - r.left, y: t.clientY - r.top };
    };
    cv.addEventListener('pointerdown', (e) => {
      const p = pt(e);
      this._drag = { x: p.x, y: p.y, spin: this.spin, tilt: this.tilt };
      this._userRotated = true;
      cv.setPointerCapture?.(e.pointerId);
    });
    cv.addEventListener('pointermove', (e) => {
      if (!this._drag) return;
      const p = pt(e);
      // When zoomed in, rotation slows proportionally so dragging stays 1:1
      // with the on-screen surface instead of flying past it.
      const speed = 0.008 / this.zoom;
      this.spin = this._drag.spin + (p.x - this._drag.x) * speed;
      this.tilt = Math.max(-1.2, Math.min(1.2,
        this._drag.tilt + (p.y - this._drag.y) * (0.006 / this.zoom)));
      this.draw();
      e.preventDefault();
    }, { passive: false });
    const end = () => { this._drag = null; };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);

    // Mouse wheel: zoom around the cursor so what you point at stays put.
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomBy(e.deltaY > 0 ? -0.15 : 0.15);
    }, { passive: false });

    // Two-finger pinch zoom (touch devices).
    cv.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        const [a, b] = e.touches;
        this._pinch = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        this._drag = null;
      }
    }, { passive: true });
    cv.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2 && this._pinch) {
        const [a, b] = e.touches;
        const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        this.zoomBy((d - this._pinch) * 0.005);
        this._pinch = d;
        e.preventDefault();
      }
    }, { passive: false });
    cv.addEventListener('touchend', () => { this._pinch = null; }, { passive: true });
  }

  /** Grow/shrink the globe, keeping the current centre of interest in view. */
  zoomBy(delta) {
    const prev = this.zoom;
    this.zoom = Math.max(1, Math.min(4, this.zoom + delta));
    if (this.zoom === prev) return;
    this.R = Math.min(this.w, this.h) * 0.42 * this.zoom;
    this._userRotated = true;
    this.draw();
  }

  // ------------------------------------------------------------ animation
  _start() {
    const loop = (t) => {
      const dt = this._last ? Math.min(64, t - this._last) : 16;
      this._last = t;
      if (this.autoRotate && !this._drag && this.zoom < 1.4) {
        this.spin += dt * 0.00006; // ~1 revolution per 3 minutes
        this.draw();
      }
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  // ------------------------------------------------------------ projection
  /**
   * lat/lng -> screen, with a visibility flag.
   * Returns null-safe values; z > 0 means in front of the sphere's silhouette.
   */
  project(lat, lng) {
    const phi = lat * DEG;
    const lambda = lng * DEG + this.spin;

    // unit vector
    const x = Math.cos(phi) * Math.sin(lambda);
    const y = Math.sin(phi);
    const z = Math.cos(phi) * Math.cos(lambda);

    // apply the tilt around the x axis
    const ct = Math.cos(this.tilt);
    const st = Math.sin(this.tilt);
    const y2 = y * ct - z * st;
    const z2 = y * st + z * ct;

    return {
      x: this.cx + x * this.R,
      y: this.cy - y2 * this.R,
      z: z2, // > 0 = facing the viewer
      visible: z2 > -0.02,
    };
  }

  // -------------------------------------------------------------- drawing
  draw() {
    const { ctx, w, h, R, cx, cy } = this;
    ctx.clearRect(0, 0, w, h);

    this._drawSpace();
    this._drawGlobe();
    // Land goes under the graticule so the grid reads as an overlay on Earth.
    this._drawLand();
    this._drawGraticule();
    this._drawArc();
    this._drawMarkers();
  }

  /** Load coastline rings once; draw them as land on the sphere. */
  async loadCoastline(url) {
    if (!url) return;
    this.coastUrl = url;
    const cacheKey = 'pairly.coastline.v1';
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        this.rings = JSON.parse(cached).rings;
        this.draw();
        return;
      }
    } catch { /* cache unavailable: fall through to fetch */ }

    try {
      const res = await fetch(url, { cache: 'force-cache' });
      if (!res.ok) return;
      const data = await res.json();
      if (!Array.isArray(data?.rings)) return;
      this.rings = data.rings;
      try { localStorage.setItem(cacheKey, JSON.stringify(data)); } catch { /* quota */ }
      this.draw();
    } catch {
      // No coastline: the graticule still conveys the globe.
    }
  }

  /**
   * Land polygons, clipped to the visible hemisphere.
   *
   * A ring that straddles the limb must be cut at the horizon: the visible run
   * is drawn as-is, and the path is closed by following the silhouette arc
   * between the exit and entry points. Dropping hidden vertices and closing
   * with a straight line cuts a chord across the planet; projecting every hidden
   * vertex onto the rim fills the whole disc.
   */
  _drawLand() {
    if (!this.rings?.length) return;
    const { ctx, R, cx, cy } = this;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();

    ctx.fillStyle = 'rgba(52, 104, 96, 0.95)';
    ctx.strokeStyle = 'rgba(122, 196, 146, 0.45)';
    ctx.lineWidth = 0.6;

    // Where a segment crosses the horizon, return the point on the rim.
    const crossing = (from, to) => {
      const t = from.z / (from.z - to.z || 1e-6);
      const x = from.x + (to.x - from.x) * t;
      const y = from.y + (to.y - from.y) * t;
      const dx = x - cx;
      const dy = y - cy;
      const len = Math.hypot(dx, dy) || 1;
      return { x: cx + (dx / len) * R, y: cy + (dy / len) * R };
    };

    for (const ring of this.rings) {
      const pts = ring.map(([lng, lat]) => this.project(lat, lng));
      const n = pts.length;
      if (n < 3) continue;

      const runs = [];
      let run = null;

      for (let i = 0; i < n; i++) {
        const prev = pts[(i - 1 + n) % n];
        const cur = pts[i];
        const curVis = cur.z > 0;
        const prevVis = prev.z > 0;

        if (curVis && !prevVis) {
          // entering the visible hemisphere
          run = [crossing(prev, cur)];
          run.push({ x: cur.x, y: cur.y });
        } else if (curVis) {
          if (!run) run = [];
          run.push({ x: cur.x, y: cur.y });
        } else if (prevVis && run) {
          // leaving: end the run at the horizon
          run.push(crossing(prev, cur));
          runs.push(run);
          run = null;
        }
      }
      if (run && run.length >= 2) runs.push(run);

      for (const r of runs) {
        if (r.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(r[0].x, r[0].y);
        for (let i = 1; i < r.length; i++) ctx.lineTo(r[i].x, r[i].y);

        // Close along the horizon so the shape hugs the limb rather than
        // slicing across the disc.
        const a0 = Math.atan2(r[r.length - 1].y - cy, r[r.length - 1].x - cx);
        const a1 = Math.atan2(r[0].y - cy, r[0].x - cx);
        // Sweep the short way round.
        let delta = a1 - a0;
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        ctx.arc(cx, cy, R, a0, a0 + delta, delta < 0);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  }

  _seedStars() {
    // Deterministic stars: a resize must not shuffle the sky.
    let seed = 20260101;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    this.stars = Array.from({ length: 120 }, () => ({
      x: rnd(),
      y: rnd(),
      r: 0.4 + rnd() * 1.1,
      a: 0.25 + rnd() * 0.5,
    }));
  }

  _drawSpace() {
    const { ctx, w, h } = this;
    const g = ctx.createRadialGradient(w * 0.5, h * 0.45, 10, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
    g.addColorStop(0, '#12203a');
    g.addColorStop(0.55, '#0b1526');
    g.addColorStop(1, '#060b14');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    for (const s of this.stars) {
      ctx.globalAlpha = s.a;
      ctx.fillStyle = '#cfe0ff';
      ctx.beginPath();
      ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  _drawGlobe() {
    const { ctx, R, cx, cy } = this;

    // atmosphere
    const halo = ctx.createRadialGradient(cx, cy, R * 0.94, cx, cy, R * 1.18);
    halo.addColorStop(0, 'rgba(108,140,255,0.30)');
    halo.addColorStop(1, 'rgba(108,140,255,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.18, 0, Math.PI * 2);
    ctx.fill();

    // ocean
    const body = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.1, cx, cy, R);
    body.addColorStop(0, '#1c4a6e');
    body.addColorStop(0.6, '#123049');
    body.addColorStop(1, '#0a1b2b');
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fillStyle = body;
    ctx.fill();

    // rim light
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(140,180,255,0.5)';
    ctx.stroke();
  }

  /** Graticule: meridians and parallels, clipped to the visible hemisphere. */
  _drawGraticule() {
    const { ctx, R, cx, cy } = this;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();

    ctx.lineWidth = 0.6;
    ctx.strokeStyle = 'rgba(150,190,255,0.13)';

    // Detail level rises with zoom: at close range the grid resolves from
    // continent-scale (30 deg) to country (10 deg) to city (2 deg) spacing.
    const stepDeg = this.zoom >= 2.6 ? 2 : this.zoom >= 1.8 ? 10 : 30;
    for (let lng = -180; lng < 180; lng += stepDeg) {
      ctx.beginPath();
      let started = false;
      for (let lat = -90; lat <= 90; lat += 4) {
        const p = this.project(lat, lng);
        if (!p.visible) { started = false; continue; }
        if (!started) { ctx.moveTo(p.x, p.y); started = true; }
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }

    for (let lat = -80; lat <= 80; lat += stepDeg) {
      ctx.beginPath();
      let started = false;
      for (let lng = -180; lng <= 180; lng += 4) {
        const p = this.project(lat, lng);
        if (!p.visible) { started = false; continue; }
        if (!started) { ctx.moveTo(p.x, p.y); started = true; }
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }

    // equator, a touch brighter
    ctx.strokeStyle = 'rgba(150,190,255,0.22)';
    ctx.beginPath();
    let started = false;
    for (let lng = -180; lng <= 180; lng += 3) {
      const p = this.project(0, lng);
      if (!p.visible) { started = false; continue; }
      if (!started) { ctx.moveTo(p.x, p.y); started = true; }
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();

    ctx.restore();
  }

  /** The great-circle arc between the first two markers. */
  _drawArc() {
    if (this.markers.length < 2) return;
    const [a, b] = this.markers;
    const { ctx } = this;

    // Slerp between the two unit vectors for a true great circle.
    const toVec = (lat, lng) => {
      const phi = lat * DEG;
      const lam = lng * DEG;
      return [Math.cos(phi) * Math.cos(lam), Math.cos(phi) * Math.sin(lam), Math.sin(phi)];
    };
    const A = toVec(a.lat, a.lng);
    const B = toVec(b.lat, b.lng);
    const dot = Math.max(-1, Math.min(1, A[0] * B[0] + A[1] * B[1] + A[2] * B[2]));
    const omega = Math.acos(dot);

    // Coincident points: nothing to draw.
    if (omega < 1e-4) return;

    ctx.save();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(123,210,61,0.85)';
    ctx.shadowColor = 'rgba(123,210,61,0.6)';
    ctx.shadowBlur = 10;

    ctx.beginPath();
    let started = false;
    const STEPS = 90;
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS;
      const s1 = Math.sin((1 - t) * omega) / Math.sin(omega);
      const s2 = Math.sin(t * omega) / Math.sin(omega);
      const v = [
        A[0] * s1 + B[0] * s2,
        A[1] * s1 + B[1] * s2,
        A[2] * s1 + B[2] * s2,
      ];
      const lat = Math.asin(Math.max(-1, Math.min(1, v[2]))) / DEG;
      const lng = Math.atan2(v[1], v[0]) / DEG;
      const p = this.project(lat, lng);
      if (!p.visible) { started = false; continue; }
      if (!started) { ctx.moveTo(p.x, p.y); started = true; }
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  _drawMarkers() {
    const { ctx } = this;

    // Draw far markers first so near ones overlap them correctly.
    const ordered = this.markers
      .map((m) => ({ m, p: this.project(m.lat, m.lng) }))
      .sort((a, b) => a.p.z - b.p.z);

    // Two people in the same city project to nearly the same pixel, leaving one
    // dot invisible under the other. Nudge such pairs apart along the axis
    // between them so both stay readable; the arc still shows they are close.
    const placed = [];
    for (const item of ordered) {
      const conflict = placed.find((q) => Math.hypot(q.p.x - item.p.x, q.p.y - item.p.y) < 22);
      if (conflict) {
        const dx = item.p.x - conflict.p.x;
        const dy = item.p.y - conflict.p.y;
        const len = Math.hypot(dx, dy) || 1;
        item.p = {
          ...item.p,
          x: item.p.x + (dx / len) * 14 + (len < 1 ? 14 : 0),
          y: item.p.y + (dy / len) * 14 - (len < 1 ? 14 : 0),
        };
      }
      placed.push(item);
    }

    for (const { m, p } of ordered) {
      if (!p.visible) continue;

      const colour = m.color || '#7BD23D';
      // Fade markers near the limb: they are about to go round the back.
      const depth = Math.max(0, Math.min(1, (p.z + 0.1) / 0.6));
      ctx.globalAlpha = 0.35 + depth * 0.65;

      // pulse ring
      const t = (Date.now() % 2200) / 2200;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 8 + t * 14, 0, Math.PI * 2);
      ctx.strokeStyle = colour;
      ctx.globalAlpha = (1 - t) * 0.4 * (0.35 + depth * 0.65);
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.globalAlpha = 0.35 + depth * 0.65;

      // dot
      ctx.beginPath();
      ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
      ctx.fillStyle = colour;
      ctx.shadowColor = colour;
      ctx.shadowBlur = 14;
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.beginPath();
      ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // label
      if (m.label) {
        ctx.font = "600 " + Math.round(11 * Math.min(2, this.zoom)) + "px -apple-system, system-ui, sans-serif";
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        const tw = ctx.measureText(m.label).width;
        const bx = p.x - tw / 2 - 6;
        const by = p.y - 22;
        ctx.fillStyle = 'rgba(10,18,30,0.82)';
        ctx.beginPath();
        const rr = 6;
        const bw = tw + 12;
        const bh = 17;
        ctx.moveTo(bx + rr, by);
        ctx.arcTo(bx + bw, by, bx + bw, by + bh, rr);
        ctx.arcTo(bx + bw, by + bh, bx, by + bh, rr);
        ctx.arcTo(bx, by + bh, bx, by, rr);
        ctx.arcTo(bx, by, bx + bw, by, rr);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.fillText(m.label, p.x, by + bh - 4);
      }

      ctx.globalAlpha = 1;
    }
  }
}

/** Great-circle distance in km, for the caption under the globe. */
export function distanceKm(a, b) {
  const R = 6371;
  const dLat = (b.lat - a.lat) * DEG;
  const dLng = (b.lng - a.lng) * DEG;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
