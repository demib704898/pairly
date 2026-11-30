// history.js - footprint replay: route on the map + stop-by-stop list.
import { api } from '../api.js';
import { PairMap } from '../map.js';
import { h, clear, dayKey, hhmm, duration, meters, toast } from '../util.js';

export default function renderHistory(root, ctx) {
  const { me } = ctx;
  if (!me.partner) {
    root.append(h('section.card', {}, h('div.empty', {}, h('div', {}, '👥'), 'Pair with someone to replay a day.')));
    return () => {};
  }

  let day = dayKey(Date.now());
  const canvas = h('canvas.map-canvas', { 'aria-label': 'Route map' });
  const listBox = h('section.card');
  const summary = h('div.row', { style: { gap: '8px', marginTop: '10px' } });
  const dates = h('div.date-strip');

  root.append(h('div.hero-grid', {},
    h('section.card.map-card', {},
      canvas,
      h('div.map-overlay', {},
        h('div.live-pill', {}, h('i.live-dot'), h('span', { id: 'route-pill' }, '—')),
        h('div.map-controls', {},
          h('button', { type: 'button', onclick: () => map.zoomIn(), title: 'Zoom in' }, '+'),
          h('button', { type: 'button', onclick: () => map.zoomOut(), title: 'Zoom out' }, '−'),
          h('button', { type: 'button', onclick: () => fit(), title: 'Fit route' }, '◎'),
        ),
      ),
    ),
    h('div.stack', {},
      h('section.card', {},
        h('h2', {}, 'Footprints'),
        h('p.tiny', {}, `${me.partner.display_name}'s route, rebuilt from reported points.`),
        dates,
        summary,
      ),
      listBox,
    ),
  ));

  const map = new PairMap(canvas, { zoom: 15 });
  const pill = root.querySelector('#route-pill');

  function drawDates() {
    clear(dates);
    const today = new Date();
    for (let i = 0; i < 7; i++) {
      const d = new Date(today); d.setDate(d.getDate() - i);
      const k = dayKey(d.getTime());
      dates.append(h('button', {
        type: 'button', class: k === day ? 'active' : null,
        onclick: () => { day = k; drawDates(); load(); },
      }, i === 0 ? 'today' : i === 1 ? 'yesterday' : `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`));
    }
  }

  function fit(points) {
    const pts = (points || []).length ? points : map.tracks.partner || [];
    if (pts.length) map.fit(pts);
  }

  async function load() {
    clear(listBox);
    listBox.append(h('div.tiny', {}, 'Loading…'));
    const from = Date.parse(day + 'T00:00:00');
    const to = from + 86400_000 - 1;
    let data;
    try { data = await api.route(from, to); }
    catch { clear(listBox); listBox.append(h('div.empty', {}, 'Could not load this day.')); return; }

    map.setTrack('partner', data.points || []);
    map.setStops(data.stops || []);
    map.setMarker('partner', (data.points || []).length ? {
      lat: data.points.at(-1).lat, lng: data.points.at(-1).lng,
      label: me.partner.display_name, sub: 'last seen', initials: (me.partner.display_name || '?')[0].toUpperCase(),
    } : null);
    fit(data.points);
    map.draw();

    clear(summary);
    summary.append(
      h('span.chip', {}, `${data.points.length} points`),
      h('span.chip.gray', {}, data.distance_human || '—'),
      h('span.chip.gray', {}, `${(data.stops || []).length} stops`),
    );
    if (pill) pill.textContent = data.points.length ? `${day} · ${data.distance_human}` : `${day} · no data`;

    clear(listBox);
    if (!(data.stops || []).length) {
      listBox.append(h('div.empty', {}, 'No stops this day — maybe they stayed home, or sharing was off.'));
      return;
    }
    listBox.append(
      h('h2', {}, 'Stops'),
      h('ul.route-list', {}, ...data.stops.map((s) => h('li', {},
        h('span.t', {}, hhmm(s.enter_at)),
        h('div', {},
          h('b', {}, s.label || 'Unsaved place'),
          h('div.tiny', {}, s.seconds >= 1800 ? `Stayed ${duration(s.seconds)}` : `Passed ${duration(s.seconds)}`),
        ),
      ))),
    );
  }

  drawDates();
  load();
  return () => {};
}
