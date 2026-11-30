// timeline.js - the "message reporting" narration feed (partner + me).
import { api } from '../api.js';
import { h, clear, hhmm, dayLabel, dayKey, ago } from '../util.js';
import { onState } from '../app.js';

const TABS = [
  { key: 'partner', label: null },   // filled with partner name at render
  { key: 'me', label: 'My device' },
];

export default function renderTimeline(root, ctx) {
  const { me, state } = ctx;
  let active = 'partner';
  let partnerEvents = state.partnerEvents || [];
  let myEvents = state.events || [];

  const list = h('div', {});
  const filterRow = h('div.row.wrap', { style: { gap: '6px', margin: '4px 0 12px' } });
  const countChip = h('span.chip.gray', {}, '—');
  let typeFilter = 'all';

  const header = h('section.card', {},
    h('div.row', {},
      h('div.grow', {},
        h('h1', { style: { margin: '0 0 2px', fontSize: '20px', letterSpacing: '-.02em' } }, 'Activity'),
        h('p.tiny', { style: { margin: 0 } }, 'Everything either phone did, turned into a sentence.'),
      ),
      countChip,
    ),
    h('div.tabs', { style: { marginTop: '14px' } },
      h('button', { type: 'button', class: 'active', onclick: (e) => switchTab('partner', e) }, me.partner?.display_name || 'Partner'),
      h('button', { type: 'button', onclick: (e) => switchTab('me', e) }, 'My device'),
    ),
    filterRow,
  );

  const quickAdd = h('section.card', {},
    h('h2', {}, 'Add a manual note'),
    h('p.tiny', {}, 'Some things phones cannot observe — a call, a nap, a bad day. Notes are shared like any other event.'),
    h('form', { style: { display: 'grid', gap: '10px', marginTop: '10px' }, onsubmit: async (e) => {
      e.preventDefault();
      const input = e.target.querySelector('input');
      const text = input.value.trim();
      if (!text) return;
      await api.post('/api/notes', { text }).catch(() => {});
      input.value = '';
      await reload();
    } },
      h('input', { type: 'text', name: 'note', placeholder: 'Call with mum, 20 min', maxlength: '80' }),
      h('button.btn.sm', { type: 'submit' }, 'Add note'),
    ),
  );

  root.append(h('div', { style: { display: 'grid', gap: '14px' } }, header, list, quickAdd));

  function switchTab(key, ev) {
    active = key;
    [...header.querySelector('.tabs').children].forEach((b, i) => b.classList.toggle('active', TABS[i].key === active));
    drawFilters();
    draw();
  }

  function drawFilters() {
    clear(filterRow);
    const src = active === 'partner' ? partnerEvents : myEvents;
    const types = [...new Set(src.map((e) => e.type))];
    const opts = [['all', 'All'], ...types.map((t) => [t, prettyType(t)])];
    for (const [k, label] of opts) {
      filterRow.append(h('button', {
        class: 'btn sm ' + (typeFilter === k ? 'dark' : 'ghost'),
        type: 'button',
        onclick: () => { typeFilter = k; drawFilters(); draw(); },
      }, label));
    }
  }

  function draw() {
    clear(list);
    const src = (active === 'partner' ? partnerEvents : myEvents)
      .filter((e) => typeFilter === 'all' || e.type === typeFilter)
      .slice()
      .sort((a, b) => b.ts - a.ts);

    countChip.textContent = `${src.length} event${src.length === 1 ? '' : 's'}`;

    if (!src.length) {
      list.append(h('section.card', {}, h('div.empty', {}, h('div', {}, '📭'), 'Nothing here yet. Events appear as soon as a phone reports.') ));
      return;
    }

    const groups = new Map();
    for (const e of src) {
      const k = dayKey(e.ts);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }

    const card = h('section.card');
    for (const [day, evs] of groups) {
      card.append(h('div.day-sep', {}, h('span', {}, dayLabel(evs[0].ts))));
      card.append(h('ul.timeline', {}, ...evs.map((e) => h('li', {},
        h('div.ico', {}, e.icon || '•'),
        h('div.txt', {},
          h('div', {}, h('b', {}, e.text)),
          h('div.when', {}, `${hhmm(e.ts)} · ${ago(e.ts)}`),
        ),
      ))));
    }
    list.append(card);
  }

  async function reload() {
    try {
      if (active === 'partner') {
        const r = await api.partnerEvents();
        partnerEvents = r.events || [];
      } else {
        const r = await api.events();
        myEvents = r.events || [];
      }
      drawFilters();
      draw();
    } catch { /* keep last known */ }
  }

  drawFilters();
  draw();
  reload();

  const off = onState((s) => {
    if (s.partnerEvents) partnerEvents = s.partnerEvents;
    if (s.events) myEvents = s.events;
    drawFilters();
    draw();
  });
  const timer = setInterval(reload, 20_000);
  return () => { off(); clearInterval(timer); };
}

function prettyType(t) {
  return ({
    arrive: 'Arrivals', depart: 'Departures', move: 'Movement', battery: 'Battery',
    'battery-low': 'Low battery', charging: 'Charging', unplugged: 'Unplugged',
    network: 'Network', app: 'App', screen: 'Screen', unlock: 'Unlocks',
    'geofence-in': 'Place in', 'geofence-out': 'Place out', hello: 'Started',
  })[t] || t;
}
