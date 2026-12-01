// trail.js - 2-hour trail playback for the partner.
//
// The server already stores every point, so playback is a client concern:
// fetch the recent window once, then scrub a cursor along it. Kept out of
// app.js because it owns its own timer and must be cancellable when the view
// changes.
const TWO_HOURS = 2 * 3600_000;

export class TrailPlayback {
  /**
   * @param {object} opts
   * @param {(from:number,to:number)=>Promise<{points:Array}>} opts.fetchRoute
   * @param {object} opts.map  LiveMap instance
   * @param {object} opts.ui   { toggle, slider, time }
   */
  constructor({ fetchRoute, map, ui }) {
    this.fetchRoute = fetchRoute;
    this.map = map;
    this.ui = ui;
    this.points = [];
    this.playing = false;
    this.index = 0;
    this._timer = null;
    this._bind();
  }

  _bind() {
    this.ui.toggle?.addEventListener('click', () => {
      if (this.active) this.stop();
      else this.start();
    });
    this.ui.slider?.addEventListener('input', () => {
      this.pause();
      this.index = Number(this.ui.slider.value) || 0;
      this._render();
    });
  }

  get active() { return this.visible; }

  async start() {
    this.ui.toggle && (this.ui.toggle.disabled = true);
    try {
      const now = Date.now();
      const res = await this.fetchRoute(now - TWO_HOURS, now);
      const pts = (res?.points || []).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
      if (pts.length < 2) {
        this.ui.time && (this.ui.time.textContent = '轨迹不足');
        this.visible = false;
        return;
      }
      this.points = pts.sort((a, b) => a.ts - b.ts);
      this.visible = true;
      this.index = 0;

      this.map.setTrack(this.points);
      // Ghost cursor so the real partner marker stays where they are now.
      this.map.setMarker('replay', {
        lat: this.points[0].lat,
        lng: this.points[0].lng,
        label: '2h',
        color: '#F59E0B',
        initials: '⏱',
      });

      this.ui.toggle && (this.ui.toggle.textContent = '■ 停止回溯');
      this.ui.toggle?.classList.add('on');
      this.ui.slider && ((this.ui.slider.disabled = false), (this.ui.slider.max = String(this.points.length - 1)), (this.ui.slider.value = '0'));
      this.map.fit(this.points);
      this._render();
      this.play();
    } finally {
      this.ui.toggle && (this.ui.toggle.disabled = false);
    }
  }

  play() {
    this.playing = true;
    clearInterval(this._timer);
    // One step per 120 ms: a 2-hour trail of ~1500 points finishes in ~3 min,
    // which reads as motion without being a slideshow.
    this._timer = setInterval(() => {
      if (this.index >= this.points.length - 1) { this.pause(); return; }
      this.index++;
      this.ui.slider && (this.ui.slider.value = String(this.index));
      this._render();
    }, 120);
  }

  pause() {
    this.playing = false;
    clearInterval(this._timer);
    this._timer = null;
  }

  stop() {
    this.pause();
    this.visible = false;
    this.points = [];
    this.map.setTrack([]);
    this.map.setMarker('replay', null);
    this.ui.toggle && ((this.ui.toggle.textContent = '▶ 近2H轨迹'), this.ui.toggle.classList.remove('on'));
    this.ui.slider && ((this.ui.slider.disabled = true), (this.ui.slider.value = '0'), (this.ui.slider.max = '0'));
    this.ui.time && (this.ui.time.textContent = '—');
  }

  _render() {
    const p = this.points[this.index];
    if (!p) return;
    this.map.moveMarker('replay', p.lat, p.lng);
    if (this.ui.time) {
      const d = new Date(p.ts);
      this.ui.time.textContent = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
  }
}
