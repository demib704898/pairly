// report.js - the daily "device report" card: screen ring, unlocks, stops, networks.
import { api } from '../api.js';
import { h, clear, dayKey, minutesLabel, duration, hhmm, toast, avatarColor, initials } from '../util.js';

export default function renderReport(root, ctx) {
  const { me } = ctx;
  if (!me.partner) {
    root.append(h('section.card', {}, h('div.empty', {}, h('div', {}, '👥'), 'Pair with someone to see their day.')));
    return () => {};
  }

  let day = dayKey(Date.now());
  const body = h('div.stack');
  const dates = h('div.date-strip');
  root.append(h('section.card', {},
    h('div.row', {},
      h('div.grow', {},
        h('h1', { style: { margin: '0 0 2px', fontSize: '20px', letterSpacing: '-.02em' } }, 'Daily report'),
        h('p.tiny', { style: { margin: 0 } }, `${me.partner.display_name}'s device, summarised.`),
      ),
      avatar(me.partner.display_name, 38),
    ),
    dates,
  ), body);

  function drawDates() {
    clear(dates);
    const today = new Date();
    for (let i = 0; i < 7; i++) {
      const d = new Date(today); d.setDate(d.getDate() - i);
      const k = dayKey(d.getTime());
      dates.append(h('button', {
        type: 'button', class: k === day ? 'active' : null,
        onclick: () => { day = k; drawDates(); load(); },
      }, i === 0 ? 'Today' : i === 1 ? 'Yesterday' : `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`));
    }
  }

  async function load() {
    clear(body);
    body.append(h('section.card', {}, h('div.tiny', {}, 'Loading…')));
    let data;
    try { data = await api.report(day); }
    catch { clear(body); body.append(h('section.card', {}, h('div.empty', {}, 'Could not load this day.'))); return; }
    clear(body);

    const r = data.report;
    const screenMin = r?.screen_minutes ?? null;
    const unlockCount = r?.unlocks ?? null;

    body.append(
      h('section.card', {},
        h('div.row', {},
          h('div.grow', {},
            h('h2', { style: { margin: 0 } }, 'Screen & attention'),
            data.device?.model
              ? h('div.tiny', {}, `📱 ${data.device.model}${data.device.os ? ` · ${data.device.os}` : ''}`)
              : null,
          ),
          data.places_count != null ? h('span.chip.gray', {}, `${data.places_count} places today`) : null,
        ),
        screenMin == null
          ? h('p.tiny', { style: { marginTop: '10px' } }, 'Screen-time sharing is off for this account.')
          : h('div.ring-wrap', { style: { marginTop: '12px' } },
            ring(screenMin, 24 * 60),
            h('div', {},
              h('div', { style: { fontSize: '24px', fontWeight: '800', letterSpacing: '-.02em' } }, minutesLabel(screenMin)),
              h('div.tiny', {}, `${Math.round((screenMin / (24 * 60)) * 100)}% of the day · ${unlockCount ?? '—'} unlocks`),
              r?.updated_at ? h('div.tiny', {}, `synced ${hhmm(r.updated_at)}`) : null,
            ),
          ),
      ),

      h('section.card', {},
        h('h2', {}, 'Calls'),
        data.calls?.count
          ? h('div.row', {},
            h('div.grow', {},
              h('div', { style: { fontSize: '20px', fontWeight: '800' } }, data.calls.human),
              h('div.tiny', {}, `${data.calls.count} call${data.calls.count === 1 ? '' : 's'} today`),
            ),
            h('span', {}, '📞'),
          )
          : h('p.tiny', {}, 'No calls logged today.'),
      ),

      h('section.card', {},
        h('h2', {}, 'Places today'),
        (data.stops || []).length
          ? h('ul.list-plain', {}, ...data.stops.map((s) => h('li', {},
            h('span', {}, s.seconds >= 1800 ? '🏠' : '📍'),
            h('div.grow', {},
              h('b', {}, s.label || 'Unsaved place'),
              h('div.tiny', {}, `${hhmm(s.enter_at)} → ${hhmm(s.exit_at)}`),
            ),
            h('span.tiny', {}, duration(s.seconds)),
          )))
          : h('div.empty', {}, 'No stops recorded for this day.'),
      ),

      h('section.card', {},
        h('h2', {}, 'App usage'),
        (r?.top_apps || []).length
          ? h('div.stack', {}, ...r.top_apps.map((a) => {
            const pct = screenMin ? Math.min(100, Math.round((a.minutes / screenMin) * 100)) : 0;
            return h('div', {},
              h('div.bar-row', {}, h('span', {}, a.name), h('span.tiny', {}, minutesLabel(a.minutes))),
              h('div.bar', {}, h('i', { style: { width: `${pct}%` } })),
            );
          }))
          : h('p.tiny', {}, 'No per-app breakdown shared.'),
      ),

      h('section.card', {},
        h('h2', {}, 'Network log'),
        (r?.net_log || []).length
          ? h('ul.list-plain', {}, ...r.net_log.map((n) => h('li', {},
            h('span', {}, n.net === 'wifi' ? '📶' : '📡'),
            h('div.grow', {}, h('b', {}, n.net === 'wifi' ? `Wi-Fi ${n.ssid || ''}`.trim() : 'Mobile data'), h('div.tiny', {}, `${n.from} → ${n.to}`)),
          )))
          : h('p.tiny', {}, 'No network records for this day.'),
      ),

      h('section.card', {},
        h('h2', {}, 'Current snapshot'),
        h('div.tiles', {},
          tile('Battery', data.battery != null ? `${Math.round(data.battery)}%` : '—'),
          tile('Network', data.net_type || '—'),
          tile('Distance', (data.stops || []).length ? `${(data.stops.length)} stops` : '—'),
        ),
      ),
    );
  }

  drawDates();
  load();
  return () => {};
}

function ring(minutes, total) {
  const pct = Math.max(0, Math.min(1, minutes / total));
  const r = 26, c = 2 * Math.PI * r;
  const wrap = h('div', { html: `<svg class="ring" width="72" height="72" viewBox="0 0 72 72">
    <circle class="bg" cx="36" cy="36" r="${r}"></circle>
    <circle class="fg" cx="36" cy="36" r="${r}" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct)}"></circle>
  </svg>` });
  return wrap;
}

function tile(k, v) {
  return h('div.tile', {}, h('div.k', {}, k), h('div.v', {}, v));
}

function avatar(name, size) {
  return h('span', {
    style: {
      width: `${size}px`, height: `${size}px`, borderRadius: '50%', display: 'grid',
      placeItems: 'center', color: '#fff', fontWeight: '700',
      fontSize: `${Math.round(size * 0.38)}px`, background: avatarColor(name), flex: 'none',
    },
  }, initials(name));
}
