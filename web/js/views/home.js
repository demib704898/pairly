// home.js - live map + distance + partner status + quick actions.
import { api } from '../api.js';
import { PairMap } from '../map.js';
import { h, clear, hhmm, ago, meters, initials, avatarColor, minutesLabel, toast } from '../util.js';
import { onState } from '../app.js';

export default function renderHome(root, ctx) {
  const { me, refreshMe } = ctx;
  if (!me.partner) return renderPairEmpty(root, ctx);

  const canvas = h('canvas.map-canvas', { 'aria-label': 'Live map of you and your partner' });
  const livePill = h('div.live-pill');
  const apartCard = h('div.apart-card');
  const side = h('div.stack');

  root.append(h('div.hero-grid', {},
    h('section.card.map-card', {},
      canvas,
      h('div.map-overlay', {},
        livePill,
        h('div.map-controls', {},
          h('button', { type: 'button', title: 'Zoom in', onclick: () => map.zoomIn() }, '+'),
          h('button', { type: 'button', title: 'Zoom out', onclick: () => map.zoomOut() }, '−'),
          h('button', { type: 'button', title: 'Recenter', onclick: () => fit() }, '◎'),
        ),
        apartCard,
      ),
    ),
    side,
  ));

  const map = new PairMap(canvas, { zoom: 15 });
  map.onPick = (p) => { pickPoint = p; drawSide(); };

  let pickPoint = null;

  function fit() {
    const pts = [me.my_state, me.partner_state].filter((s) => s && s.lat != null);
    if (pts.length) map.fit(pts);
  }

  function paint() {
    const my = me.my_state, them = me.partner_state;
    map.setMarker('me', my?.lat != null ? {
      lat: my.lat, lng: my.lng, label: 'You',
      sub: my.battery != null ? `🔋 ${Math.round(my.battery)}%` : 'sharing',
      initials: initials(me.me.display_name), color: avatarColor(me.me.display_name),
    } : null);
    map.setMarker('partner', them?.lat != null ? {
      lat: them.lat, lng: them.lng,
      label: me.partner.display_name,
      sub: [them.app_state === 'foreground' ? 'in App' : 'background',
        them.battery != null ? `🔋 ${Math.round(them.battery)}%` : null,
        them.speed ? `${(them.speed * 3.6).toFixed(0)} km/h` : null].filter(Boolean).join(' · '),
      initials: initials(me.partner.display_name), color: avatarColor(me.partner.display_name),
    } : null);
    map.setFences(me.geofences || []);
    map.draw();

    clear(livePill);
    const stale = them?.ts ? Date.now() - them.ts > 10 * 60_000 : true;
    livePill.append(
      h('i.live-dot' + (stale ? '.stale' : '') ),
      them ? (stale ? `Updated ${ago(them.ts)}` : 'Live now') : 'Waiting for location',
    );

    clear(apartCard);
    if (me.apart) {
      apartCard.append(
        h('div.tiny', {}, 'You are apart'),
        h('div.big', {}, me.apart.human),
        h('div.place', {}, partnerStatusLine(them, me.partner.display_name)),
      );
    } else {
      apartCard.append(h('div.tiny', {}, 'Waiting for both locations'));
    }
  }

  function drawSide() {
    clear(side);
    const them = me.partner_state || {};
    const paused = me.pair?.status === 'paused';

    side.append(
      h('section.card', {},
        h('div.row', {},
          avatar(me.partner.display_name, 40),
          h('div.grow', {},
            h('b', {}, me.partner.display_name),
            h('div.tiny', {}, them.ts ? `seen ${ago(them.ts)}` : 'not sharing yet'),
          ),
          paused ? h('span.chip.warn', {}, 'Paused') : h('span.chip', {}, 'Paired'),
        ),
        them.device_model ? h('div.tiny', { style: { marginTop: '8px' } }, `📱 ${them.device_model}${them.device_os ? ` · ${them.device_os}` : ''}`) : null,
        them.in_call ? h('div.chip', { style: { marginTop: '8px' } }, '📞 On a call') : null,
        them.asleep ? h('div.chip.warn', { style: { marginTop: '8px' } }, '😴 Asleep') : null,
        h('div.tiles', { style: { marginTop: '14px' } },
          tile('Battery', them.battery != null ? `${Math.round(them.battery)}%` : '—', them.charging ? 'charging' : 'on battery'),
          tile('Network', netLabel(them), them.net_ssid || ''),
          tile('Screen', them.screen_minutes != null ? minutesLabel(them.screen_minutes) : '—', them.unlocks != null ? `${them.unlocks} unlocks` : 'today'),
        ),
        them.redacted && Object.values(them.redacted).some(Boolean)
          ? h('p.tiny', { style: { marginTop: '10px' } }, 'Some fields are hidden because they are not shared with you.')
          : null,
      ),

      h('section.card', {},
        h('h2', {}, 'Drop a place alert'),
        h('p.tiny', {}, pickPoint
          ? `Tap a spot on the map, then name it. Picked: ${pickPoint.lat.toFixed(5)}, ${pickPoint.lng.toFixed(5)}`
          : 'Tap the map to choose a spot, or use the current partner location.'),
        h('form', { style: { display: 'grid', gap: '10px', marginTop: '10px' }, onsubmit: onAddFence },
          h('input', { type: 'text', name: 'label', placeholder: 'Home, Gym, Office…', required: true, maxlength: '40' }),
          h('div.row', {},
            h('input', { type: 'number', name: 'radius', value: '250', min: '50', max: '5000', step: '50', style: { width: '110px' } }),
            h('span.tiny', {}, 'metres'),
            h('div.grow'),
            h('button.btn.sm', { type: 'submit' }, 'Add'),
          ),
        ),
        (me.geofences || []).length
          ? h('ul.list-plain', { style: { marginTop: '8px' } }, ...me.geofences.map((f) =>
            h('li', {},
              h('span', {}, '🎯'),
              h('div.grow', {}, h('b', {}, f.label), h('div.tiny', {}, `${f.radius} m · ${f.notify_in ? 'arrive' : ''}${f.notify_in && f.notify_out ? ' + ' : ''}${f.notify_out ? 'leave' : ''}`)),
              h('button.btn.ghost.sm', {
                type: 'button',
                onclick: async () => { await api.delFence(f.id); await refreshMe(); },
              }, 'Remove'),
            )))
          : null,
      ),

      h('section.card', {},
        h('h2', {}, 'Quick actions'),
        h('div.row.wrap', { style: { gap: '8px' } },
          h('button.btn.dark.sm', {
            type: 'button',
            onclick: async () => {
              await api.pause(me.pair.status !== 'paused');
              await refreshMe();
              toast(me.pair.status === 'paused' ? 'Resumed sharing' : 'Paused sharing');
            },
          }, me.pair.status === 'paused' ? 'Resume sharing' : 'Pause sharing'),
          h('button.btn.danger.sm', {
            type: 'button',
            onclick: async () => {
              const msg = prompt('Short message to send with your location:', 'I need help');
              if (msg === null) return;
              await api.sos({ message: msg, lat: me.my_state?.lat, lng: me.my_state?.lng });
              toast('SOS sent');
            },
          }, 'Send SOS'),
        ),
      ),
    );
  }

  async function onAddFence(e) {
    e.preventDefault();
    const fd = new FormData(e.target);
    const anchor = pickPoint || (me.partner_state?.lat != null ? { lat: me.partner_state.lat, lng: me.partner_state.lng } : null);
    if (!anchor) return toast('Pick a point on the map first', 'error');
    try {
      await api.addFence({
        label: fd.get('label'), radius: Number(fd.get('radius')) || 250,
        lat: anchor.lat, lng: anchor.lng,
        notify_in: true, notify_out: true,
      });
      pickPoint = null;
      await refreshMe();
      toast('Place alert added');
    } catch (err) {
      toast('Could not add place alert', 'error');
    }
  }

  paint();
  drawSide();
  fit();

  const off = onState(() => { paint(); drawSide(); });
  // refresh overview periodically so relative times stay honest
  const timer = setInterval(() => refreshMe().catch(() => {}), 30_000);
  return () => { off(); clearInterval(timer); };
}

function tile(k, v, s) {
  return h('div.tile', {}, h('div.k', {}, k), h('div.v', {}, v), s ? h('div.s', {}, s) : null);
}

function netLabel(s) {
  if (s.net_type === 'wifi') return 'Wi-Fi';
  if (s.net_type === 'cellular') return 'Mobile';
  if (s.net_type === 'offline') return 'Offline';
  return '—';
}

/** One line that answers "what are they doing right now". */
function partnerStatusLine(s, name) {
  if (!s) return 'No status yet';
  if (s.in_call) return `${name} is on a call`;
  if (s.asleep) return `${name} seems to be asleep`;
  if (s.activity === 'walking') return `${name} is walking`;
  if (s.activity === 'running') return `${name} is running`;
  if (s.activity === 'cycling') return `${name} is cycling`;
  if (s.activity === 'driving') return `${name} is driving`;
  if (s.app_state === 'foreground') return `${name} is in the app`;
  return `${name} is in the background`;
}

function avatar(name, size) {
  return h('span', {
    style: {
      width: `${size}px`, height: `${size}px`, borderRadius: '50%',
      display: 'grid', placeItems: 'center', color: '#fff', fontWeight: '700',
      fontSize: `${Math.round(size * 0.38)}px`, background: avatarColor(name), flex: 'none',
    },
  }, initials(name));
}

function renderPairEmpty(root, ctx) {
  const { me, refreshMe } = ctx;
  const codeBox = h('div.invite-code', {}, me.invite || '——————');
  const joinInput = h('input', { type: 'text', placeholder: 'ABC123', maxlength: '6', style: { textTransform: 'uppercase', letterSpacing: '.2em', textAlign: 'center', fontFamily: 'ui-monospace, monospace' } });
  const status = h('p.tiny');

  const makeInvite = async () => {
    const r = await api.invite();
    codeBox.textContent = r.code;
    const m = await refreshMe();
    status.textContent = 'Send this code to your partner. It works once.';
  };
  const join = async (e) => {
    e.preventDefault();
    try {
      await api.join(joinInput.value.trim());
      await refreshMe();
      toast('Paired');
      location.hash = '#/home';
      location.reload();
    } catch (err) {
      status.textContent = err.code === 'invalid_code' ? 'That code is not valid.' : 'Could not pair — try again.';
    }
  };

  root.append(
    h('section.card', {},
      h('h1', { style: { margin: '0 0 6px', fontSize: '22px', letterSpacing: '-.03em' } }, `Welcome, ${me.me.display_name}`),
      h('p.muted', { style: { marginTop: 0 } }, 'Pairly works in twos. Create an invite code, or enter the one your partner sent you.'),
      h('div', { style: { display: 'grid', gap: '10px', marginTop: '16px' } },
        h('div', {}, h('h3', {}, '1 · Invite your partner'), codeBox,
          h('button.btn.block', { type: 'button', style: { marginTop: '10px' }, onclick: makeInvite }, 'Generate invite code')),
        h('div', {}, h('h3', {}, '2 · Or join with their code'),
          h('form', { style: { display: 'grid', gap: '10px' }, onsubmit: join },
            joinInput, h('button.btn.dark.block', { type: 'submit' }, 'Join'))),
      ),
      status,
    ),
    h('section.card', {},
      h('h2', {}, 'What gets shared'),
      h('p.tiny', {}, 'Nothing is shared until you pair, and every signal has its own switch in Settings.'),
      h('ul.list-plain', {},
        ...['Live location and route', 'Arrivals and departures', 'Battery and charging', 'Wi-Fi / mobile switches', 'Screen time and unlocks (off by default)']
          .map((t) => h('li', {}, h('span', {}, '•'), h('span', {}, t)))),
    ),
  );
  return () => {};
}
