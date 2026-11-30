// settings.js - granular consent, plan, device simulation, account.
import { api } from '../api.js';
import { h, clear, toast, ago } from '../util.js';

const SIGNALS = [
  ['share_location', 'Live location', 'Where you are, plus the route you took.'],
  ['share_battery', 'Battery & charging', 'Level, and whether the phone is plugged in.'],
  ['share_network', 'Network switches', 'Wi-Fi name and mobile-data changes.'],
  ['share_screen', 'Screen time & unlocks', 'Daily total and unlock count. Off by default.'],
  ['share_sleep', 'Sleep inference', 'Rough "asleep / awake" hints from device idle. Off by default.'],
];

export default function renderSettings(root, ctx) {
  const { me, refreshMe } = ctx;
  const grid = h('div.stack');
  root.append(grid);

  function consentRow(key, label, desc) {
    const on = !!me.consent?.[key];
    const btn = h('button.toggle', {
      type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': label,
      onclick: async () => {
        const next = btn.getAttribute('aria-checked') !== 'true';
        btn.setAttribute('aria-checked', String(next));
        try {
          await api.consent({ [key]: next });
          await refreshMe();
          toast(`${label} ${next ? 'shared' : 'hidden'}`);
        } catch {
          btn.setAttribute('aria-checked', String(!next));
          toast('Could not update sharing', 'error');
        }
      },
    });
    return h('div.switch', {},
      h('div.label.grow', {}, h('b', {}, label), h('small', {}, desc)),
      btn,
    );
  }

  function draw() {
    clear(grid);

    grid.append(h('section.card', {},
      h('h1', { style: { margin: '0 0 4px', fontSize: '20px', letterSpacing: '-.02em' } }, 'You'),
      h('form', { style: { display: 'flex', gap: '8px', marginTop: '10px' }, onsubmit: async (e) => {
        e.preventDefault();
        const name = e.target.querySelector('input').value.trim();
        if (!name) return;
        await api.rename(name);
        await refreshMe();
        toast('Name updated');
      } },
        h('input', { type: 'text', value: me.me.display_name, maxlength: '40' }),
        h('button.btn.sm', { type: 'submit' }, 'Save'),
      ),
      h('p.tiny', { style: { marginTop: '10px' } }, `${me.me.email} · last seen ${ago(me.me.last_seen)}`),
    ));

    grid.append(h('section.card', {},
      h('h2', {}, 'What your partner can see'),
      h('p.tiny', {}, 'Each switch is independent and takes effect immediately. Turning a signal off hides history too — nothing is back-filled when you turn it on again.'),
      ...SIGNALS.map(([k, l, d]) => consentRow(k, l, d)),
    ));

    grid.append(h('section.card', {},
      h('h2', {}, 'What you can see'),
      me.partner_consent ? h('ul.list-plain', {},
        ...SIGNALS.map(([k, l]) => h('li', {},
          h('span', {}, me.partner_consent[k] ? '✅' : '🚫'),
          h('span.grow', {}, l),
          h('span.tiny', {}, me.partner_consent[k] ? 'shared with you' : 'not shared'),
        )),
      ) : h('p.tiny', {}, 'Pair first to see what your partner shares.'),
    ));

    grid.append(planCard(me, refreshMe));

    grid.append(simulatorCard(ctx));

    grid.append(h('section.card', {},
      h('h2', {}, 'Danger zone'),
      h('div.row.wrap', { style: { gap: '8px' } },
        h('button.btn.ghost.sm', {
          type: 'button',
          onclick: async () => { await api.pause(me.pair?.status !== 'paused'); await refreshMe(); toast('Sharing updated'); },
        }, me.pair?.status === 'paused' ? 'Resume sharing' : 'Pause sharing'),
        h('button.btn.danger.sm', {
          type: 'button',
          onclick: async () => {
            if (!confirm('Unpair? You will both stop seeing each other immediately.')) return;
            await api.unpair();
            await refreshMe();
            location.hash = '#/home';
            toast('Unpaired');
          },
        }, 'Unpair'),
      ),
    ));
  }

  draw();
  return () => {};
}

function planCard(me, refreshMe) {
  const plans = [
    ['monthly', '$4.99 / month'],
    ['quarterly', '$11.99 / quarter'],
    ['yearly', '$29.99 / year'],
  ];
  const cur = me.entitlement?.plan || 'none';
  const expires = me.entitlement?.expire_at ? new Date(me.entitlement.expire_at).toLocaleDateString() : '—';
  return h('section.card', {},
    h('h2', {}, 'Plan'),
    h('p.tiny', {}, `Current: ${cur}${cur !== 'none' ? ` · renews ${expires}` : ''}. One plan covers both of you.`),
    h('div.row.wrap', { style: { gap: '8px', marginTop: '10px' } },
      ...plans.map(([k, label]) => h('button', {
        class: 'btn sm ' + (cur === k ? '' : 'ghost'),
        type: 'button',
        onclick: async () => {
          await api.plan(k);
          await refreshMe();
          toast(`Switched to ${k}`);
        },
      }, label)),
      h('button.btn.ghost.sm', {
        type: 'button',
        onclick: async () => { await api.plan('none'); await refreshMe(); toast('Plan cancelled'); },
      }, 'Cancel'),
    ),
    h('p.tiny', { style: { marginTop: '10px' } }, 'Demo checkout: no card is charged, the plan only flips the entitlement flag.'),
  );
}

function simulatorCard(ctx) {
  const { me, refreshMe } = ctx;
  const log = h('p.tiny');
  let running = false;

  const base = me.my_state?.lat != null ? { lat: me.my_state.lat, lng: me.my_state.lng } : { lat: 31.2304, lng: 121.4737 };
  let t = 0;

  const step = async () => {
    t++;
    const now = Date.now();
    const state = {
      lat: base.lat + Math.sin(t / 6) * 0.0022,
      lng: base.lng + Math.cos(t / 8) * 0.0028,
      accuracy: 6 + (t % 4),
      speed: 1.4 + Math.sin(t) * 0.4,
      battery: Math.max(5, 92 - t),
      charging: t % 7 === 0,
      net_type: t % 5 === 0 ? 'cellular' : 'wifi',
      net_ssid: t % 5 === 0 ? null : 'cafe-guest',
      app_state: t % 3 === 0 ? 'foreground' : 'background',
      screen_minutes: 180 + t,
      unlocks: 30 + t,
      ts: now,
    };
    try {
      const r = await api.push({ state, points: [{ ...state, ts: now }] });
      log.textContent = `${new Date().toLocaleTimeString()} → ${r.events?.length || 0} events`;
    } catch {
      log.textContent = 'push failed';
    }
  };

  return h('section.card', {},
    h('h2', {}, 'Simulate this device'),
    h('p.tiny', {}, 'Pushes synthetic telemetry as if this were a phone in the field. Useful to watch the narration rules run end to end.'),
    h('div.row.wrap', { style: { gap: '8px', marginTop: '10px' } },
      h('button.btn.sm', {
        type: 'button',
        onclick: async (e) => {
          if (running) { running = false; e.target.textContent = 'Start simulator'; return; }
          running = true;
          e.target.textContent = 'Stop simulator';
          (async () => { while (running) { await step(); await new Promise((r) => setTimeout(r, 2500)); } })();
        },
      }, 'Start simulator'),
      h('button.btn.ghost.sm', { type: 'button', onclick: step }, 'Push one sample'),
    ),
    log,
  );
}
