// map.js - street map with real AMap tiles, canvas-grid fallback.
//
// The AMap JS API renders real streets when it can load (key: Web端 type, with
// the security jscode). When it can't — no internet, script blocked, key
// revoked — the previous procedural grid stays as a fallback so the pane is
// never blank and pan/zoom/markers keep working either way.
//
// The API surface (setMarker, zoomBy, resize, fit) is identical in both modes,
// so app.js does not know or care which one is active.
const AMAP_KEY = '58467348d90c532e32434b3b1aec8236';
// The security key is set via window._AMapSecurityConfig before the loader.
const AMAP_SECURITY = '3cd43d62e07938ff87f7c836f9e0656d';

let amapLoaderPromise = null;

/** Load the AMap JS API once; resolves to window.AMap or null on failure. */
function loadAMap() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.AMap) return Promise.resolve(window.AMap);
  if (amapLoaderPromise) return amapLoaderPromise;

  amapLoaderPromise = new Promise((resolve) => {
    // The security config must exist before the loader script runs.
    window._AMapSecurityConfig = { securityJsCode: AMAP_SECURITY };

    const script = document.createElement('script');
    script.src = `https://webapi.amap.com/maps?v=2.0&key=${AMAP_KEY}`;
    const timer = setTimeout(() => resolve(null), 12000);
    script.onload = () => {
      clearTimeout(timer);
      resolve(window.AMap || null);
    };
    script.onerror = () => {
      clearTimeout(timer);
      resolve(null); // caller falls back to the canvas grid
    };
    document.head.appendChild(script);
  });
  return amapLoaderPromise;
}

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

    // Try to upgrade to real tiles asynchronously; the constructor must not
    // block on a network round-trip.
    this.amap = null;
    this.amapMarkers = new Map();
    loadAMap().then((AMap) => {
      if (!AMap || !this.cv.isConnected) return;
      this._initAMap(AMap);
    });
  }

  /** Swap the canvas for a real AMap instance inside the same wrapper. */
  _initAMap(AMap) {
    try {
      // The canvas is replaced by a div that AMap owns.
      const holder = document.createElement('div');
      holder.style.cssText = 'position:absolute;inset:0';
      this.cv.parentElement.appendChild(holder);
      this.cv.style.display = 'none';

      this.amap = new AMap.Map(holder, {
        zoom: this.zoom,
        center: [this.center.lng, this.center.lat],
        viewMode: '2D',
        // Keep it light inside a WebView; labels on, 3D buildings off.
        mapStyle: 'amap://styles/whitesmoke',
        webGLParams: { preserveDrawingBuffer: true },
      });

      // Recreate existing markers on the real map.
      for (const [id, m] of this.amapMarkers) this._amapAddMarker(id, m);
      // Recreate any markers that were set before the map was ready.
      for (const [id, m] of Object.entries(this.markers)) {
        this.amapMarkers.set(id, m);
        this._amapAddMarker(id, m);
      }
      this.mode = 'amap';

      // Satellite imagery plus a transparent road/label overlay: the plain
      // street style shows almost nothing at city scale outside major roads,
      // which is what made the map look empty when zoomed in.
      this.satelliteLayer = new AMap.TileLayer.Satellite();
      this.roadNetLayer = new AMap.TileLayer.RoadNet();
      this._satelliteOn = false;
    } catch (e) {
      // Anything unexpected: stay on the canvas grid.
      this.amap = null;
      this.mode = 'canvas';
      if (this.cv) this.cv.style.display = '';
      const holder = this.cv.parentElement?.querySelector(':scope > div:last-child');
      if (holder && holder !== this.cv) holder.remove();
    }
  }

  _amapAddMarker(id, m) {
    if (!this.amap) return;
    const AMap = window.AMap;
    if (m.el) { m.el.remove(); m.el = null; } // drop the canvas-mode badge
    const color = m.color || (id === 'me' ? '#3B82F6' : '#22C55E');
    const marker = new AMap.Marker({
      position: [m.lng, m.lat],
      content: `<div style="width:44px;height:44px;border-radius:50%;background:${color};border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:15px;font-family:-apple-system,system-ui;">${(m.initials || '?')}</div>`,
      anchor: 'bottom-center',
      offset: new AMap.Pixel(0, -8),
    });
    marker.setMap(this.amap);
    m._amapMarker = marker;
  }

  // --- public API (mode-independent) ---------------------------------------
  setMarker(id, data) {
    const prev = this.markers[id];
    if (!data) {
      if (prev?._amapMarker) prev._amapMarker.setMap(null);
      delete this.markers[id];
      if (!this.amap) this.draw();
      return;
    }
    const merged = { ...prev, ...data };
    this.markers[id] = merged;
    if (this.amap) {
      if (prev?._amapMarker) {
        prev._amapMarker.setPosition([data.lng, data.lat]);
      } else {
        this._amapAddMarker(id, merged);
      }
    } else {
      this.draw();
    }
  }

  zoomBy(delta) {
    if (this.amap) {
      this.amap.setZoom(this.amap.getZoom() + delta);
    } else {
      this.zoom = Math.max(3, Math.min(19, this.zoom + delta));
      this.draw();
    }
  }

  /**
   * Fit both markers into view. AMap uses setFitView; the canvas path
   * centres on the bounding box and zooms until the markers, labels and
   * the distance card all have room.
   */
  fit(points, pad = 64) {
    const pts = (points || []).filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng));
    if (!pts.length) return;

    if (this.amap) {
      // Drive AMap's own fitter through the live markers.
      const overlays = [...this.amapMarkers.values()]
        .map((m) => m._amapMarker)
        .filter(Boolean);
      if (overlays.length) this.amap.setFitView(overlays, false, [pad, pad, pad, pad + 90]);
      return;
    }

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
    // is smaller than the canvas. Zoom until the bounding box fits it.
    const spanLat = Math.max(1e-5, Math.max(...lats) - Math.min(...lats));
    const spanLng = Math.max(1e-5, Math.max(...lngs) - Math.min(...lngs));
    const usableW = Math.max(100, this.w - 2 * pad);
    const usableH = Math.max(100, this.h - 2 * pad - 90);
    let z = 3;
    for (; z < 19; z++) {
      const w = TILE * 2 ** z * (spanLng / 360);
      const s1 = Math.sin((Math.min(...lats) * Math.PI) / 180);
      const s2 = Math.sin((Math.max(...lats) * Math.PI) / 180);
      const hh = (TILE * 2 ** z) * (Math.log((1 + s2) / (1 - s2)) - Math.log((1 + s1) / (1 - s1))) / (4 * Math.PI);
      if (w > usableW || Math.abs(hh) > usableH) { z--; break; }
    }
    this.zoom = Math.max(3, Math.min(18, z));
    this.draw();
  }

  setTrack(points) {
    this.track = (points || []).filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng));
    if (!this.amap) { this.draw(); return; }

    // AMap rejects an empty path, so clearing the trail means hiding the line
    // rather than setting it to [].
    if (!this.track.length) {
      if (this._trailLine) {
        this._trailLine.setPath([]);
        this._trailLine.setMap(null);
        this._trailLine = null;
      }
      return;
    }

    const path = this.track.map((p) => [p.lng, p.lat]);
    if (!this._trailLine) {
      this._trailLine = new window.AMap.Polyline({
        path,
        strokeColor: '#22C55E',
        strokeWeight: 4,
        strokeOpacity: 0.85,
        showDir: true,
      });
      this._trailLine.setMap(this.amap);
    } else {
      this._trailLine.setPath(path);
      this._trailLine.setMap(this.amap);
    }
  }

  /** Toggle satellite imagery; returns the new state. */
  toggleSatellite(on) {
    const want = on === undefined ? !this._satelliteOn : !!on;
    if (!this.amap) { this._satelliteOn = want; return want; }
    if (want) {
      this.amap.add([this.satelliteLayer, this.roadNetLayer]);
    } else {
      this.amap.remove([this.satelliteLayer, this.roadNetLayer]);
    }
    this._satelliteOn = want;
    return want;
  }

  /** Move a marker without recreating it (used by the trail playback cursor). */
  moveMarker(id, lat, lng) {
    const m = this.markers[id];
    if (!m) return;
    m.lat = lat;
    m.lng = lng;
    if (this.amap && m._amapMarker) {
      m._amapMarker.setPosition([lng, lat]);
    } else {
      this.draw();
    }
  }

  resize() {
    if (this.amap) { this.amap.resize(); return; }
    // canvas path
    const r = this.cv.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.w = Math.max(1, Math.round(r.width));
    this.h = Math.max(1, Math.round(r.height));
    this.cv.width = Math.round(this.w * dpr);
    this.cv.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // --- input (canvas mode only; AMap handles its own gestures) -------------
  _bind() {
    const cv = this.cv;
    const pt = (e) => {
      const r = cv.getBoundingClientRect();
      const t = e.touches?.[0] || e;
      return { x: t.clientX - r.left, y: t.clientY - r.top };
    };
    cv.addEventListener('pointerdown', (e) => {
      if (this.amap) return;
      const p = pt(e);
      this._drag = { x: p.x, y: p.y, lat: this.center.lat, lng: this.center.lng };
      cv.setPointerCapture?.(e.pointerId);
    });
    cv.addEventListener('pointermove', (e) => {
      if (this.amap || !this._drag) return;
      const p = pt(e);
      const scale = TILE * 2 ** this.zoom;
      const tl = this.project(this._drag.lat, this._drag.lng);
      const dx = p.x - this._drag.x;
      const dy = p.y - this._drag.y;
      const target = this.unproject(tl.x - dx, tl.y - dy);
      this.center = target;
      this.draw();
      e.preventDefault();
    }, { passive: false });
    const end = () => { this._drag = null; };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('wheel', (e) => {
      if (this.amap) return;
      this.zoomBy(e.deltaY > 0 ? -1 : 1);
      e.preventDefault();
    }, { passive: false });
  }

  // --- projection (canvas mode) --------------------------------------------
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
    const lng = (x / scale) * 360 - 180;
    const n = Math.PI - (2 * Math.PI * y) / scale;
    const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return { lat, lng };
  }

  // --- canvas rendering (fallback mode) ------------------------------------
  draw() {
    if (this.amap) return; // AMap paints itself
    const { ctx, w, h } = this;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#EAF0E4';
    ctx.fillRect(0, 0, w, h);
    this._drawGrid();
    this._drawTrack();
    this._drawMarkers();
  }

  _drawGrid() {
    // unchanged procedural grid (trimmed to essentials)
    const { ctx, w, h } = this;
    const tl = this.project(this.center.lat + 0.01, this.center.lng - 0.01);
    const ox = w / 2 - tl.x;
    const oy = h / 2 + tl.y;
    const step = 320;
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 14;
    for (let gx = Math.floor(ox / step) * step; gx < ox + w + step; gx += step) {
      ctx.beginPath(); ctx.moveTo(gx - ox, 0); ctx.lineTo(gx - ox, h); ctx.stroke();
    }
    for (let gy = Math.floor(oy / step) * step; gy < oy + h + step; gy += step) {
      ctx.beginPath(); ctx.moveTo(0, gy - oy); ctx.lineTo(w, gy - oy); ctx.stroke();
    }
  }

  _drawTrack() {
    if (this.track.length < 2) return;
    const { ctx, w, h } = this;
    const tl = this.project(this.center.lat, this.center.lng);
    const ox = w / 2 - tl.x;
    const oy = h / 2 + tl.y;
    ctx.strokeStyle = 'rgba(34,197,94,0.7)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    let started = false;
    for (const p of this.track) {
      const s = this.project(p.lat, p.lng);
      if (!started) { ctx.moveTo(s.x + ox, s.y + oy); started = true; }
      else ctx.lineTo(s.x + ox, s.y + oy);
    }
    ctx.stroke();
  }

  _drawMarkers() {
    const { ctx, w, h } = this;
    const tl = this.project(this.center.lat, this.center.lng);
    const ox = w / 2 - tl.x;
    const oy = h / 2 + tl.y;
    for (const [id, m] of Object.entries(this.markers)) {
      const s = this.project(m.lat, m.lng);
      const x = s.x + ox;
      const y = s.y + oy;
      const color = m.color || (id === 'me' ? '#3B82F6' : '#22C55E');
      // pulse
      ctx.beginPath(); ctx.arc(x, y, 20, 0, Math.PI * 2);
      ctx.strokeStyle = color; ctx.globalAlpha = 0.25; ctx.lineWidth = 3; ctx.stroke();
      ctx.globalAlpha = 1;
      // dot
      ctx.beginPath(); ctx.arc(x, y, 22, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke();
      // initials
      ctx.fillStyle = '#fff';
      ctx.font = '700 16px -apple-system, system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(m.initials || '?', x, y + 1);
      // label
      if (m.label) {
        ctx.font = '700 13px -apple-system, system-ui, sans-serif';
        const tw = ctx.measureText(m.label).width;
        ctx.fillStyle = 'rgba(30,40,50,0.85)';
        ctx.beginPath();
        ctx.roundRect?.(x - tw / 2 - 8, y - 48, tw + 16, 24, 6) ||
          ctx.rect(x - tw / 2 - 8, y - 48, tw + 16, 24);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.fillText(m.label, x, y - 36);
      }
    }
  }
}
