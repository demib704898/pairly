// app.js - shell: state store, hash router, SSE wiring, top bar + tab bar.
import { api, subscribe } from './api.js';
import { $, h, clear, toast, initials, avatarColor } from './util.js';
import renderAuth from './views/auth.js';
import renderHome from './views/home.js';
import renderTimeline from './views/timeline.js';
import renderReport from './views/report.js';
import renderHistory from './views/history.js';
import renderSettings from './views/settings.js';

const ROUTES = [
  { path: 'home', label: 'Now', icon: iconPin, render: renderHome, nav: true },
  { path: 'timeline', label: 'Activity', icon: iconList, render: renderTimeline, nav: true },
  { path: 'day', label: 'Day', icon: iconChart, render: renderReport, nav: true },
  { path: 'history', label: 'History', icon: iconClock, render: renderHistory, nav: true },
  { path: 'settings', label: 'You', icon: iconGear, render: renderSettings, nav: true },
];

export const state = {
  me: null,
  events: [],          // own timeline (my device events)
  partnerEvents: [],   // partner events
  sos: null,
  connected: false,
  listeners: new Set(),
};

export function setState(patch) {
  Object.assign(state, patch);
  paintLiveChipRef();
  for (const fn of state.listeners) fn(state);
}

let paintLiveChipRef = () => {};

export function onState(fn) { state.listeners.add(fn); return () => state.listeners.delete(fn); }

export function refreshMe() {
  return api.me().then((me) => { setState({ me }); return me; });
}

export async function subscribeStream() {
  stop = subscribe({
    open: () => setState({ connected: true }),
    error: () => setState({ connected: false }),
    'partner-state': (data) => {
      const me = state.me;
      if (me && data.state) {
        me.partner_state = data.state;
        if (me.my_state?.lat != null && data.state.lat != null) {
          me.apart = computeApart(me.my_state, data.state);
        }
      }
      if (data.events?.length) {
        state.partnerEvents = [...data.events, ...state.partnerEvents].slice(0, 200);
      }
      setState({ me });
    },
    timeline: (data) => {
      if (data.events?.length) state.events = [...data.events, ...state.events].slice(0, 200);
      setState({});
    },
    pair: () => refreshMe().catch(() => {}),
    consent: () => refreshMe().catch(() => {}),
    sos: (data) => { setState({ sos: data }); toast(`${data.from?.display_name || 'Partner'} sent an SOS`, 'error'); },
  });
  return stop;
}

let stop = null;
export function unsubscribeStream() { stop?.(); stop = null; }

function computeApart(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  const m = 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  return { meters: Math.round(m), human: fmtMeters(m) };
}

function fmtMeters(m) {
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

export function currentRoute() {
  const raw = (location.hash || '#/home').replace(/^#\/?/, '');
  return ROUTES.find((r) => r.path === raw) || ROUTES[0];
}

export function navigate(path) {
  if (location.hash === `#/${path}`) return;
  location.hash = `#/${path}`;
}

// ---------------------------------------------------------------------------
// chrome
// ---------------------------------------------------------------------------
function brandMark() {
  const wrap = document.createElement('span');
  wrap.innerHTML = `<svg viewBox="0 0 64 64" width="26" height="26" aria-hidden="true">
    <rect width="64" height="64" rx="16" fill="#7BD23D"/>
    <circle cx="24" cy="26" r="7" fill="#FBFFF8"/>
    <circle cx="41" cy="38" r="7" fill="#FBFFF8" opacity=".82"/>
    <path d="M24 33c0 6 4 9 9 9" stroke="#FBFFF8" stroke-width="3.5" fill="none" stroke-linecap="round"/>
  </svg>`;
  return wrap.firstElementChild;
}

function avatarOf(user, size = 30) {
  return h('span', {
    class: 'a',
    style: {
      width: `${size}px`, height: `${size}px`, borderRadius: '50%',
      display: 'grid', placeItems: 'center', fontWeight: '700',
      fontSize: `${Math.round(size * 0.4)}px`, color: '#fff',
      background: avatarColor(user?.display_name || 'x'), flex: 'none',
    },
  }, initials(user?.display_name));
}

export function buildChrome(route) {
  const me = state.me;
  const shell = clear($('#app'));

  const nav = h('nav.nav', { 'aria-label': 'Sections' },
    ...ROUTES.filter((r) => r.nav).map((r) => h('a', {
      href: `#/${r.path}`, class: route.path === r.path ? 'active' : null,
    }, r.label)));

  // live chip is kept in a module-level slot so SSE reconnects can repaint it
  // without rebuilding the whole top bar (which would drop focus/scroll).
  liveChip = h('span.chip', {}, h('i.live-dot.stale'), 'Connecting');
  paintLiveChip();

  const paused = me?.pair?.status === 'paused'
    ? h('span.chip.warn', {}, 'Sharing paused')
    : null;

  const top = h('header.topbar', {},
    h('div.brand', {}, brandMark(), 'Pairly'),
    h('div.spacer'),
    paused,
    liveChip,
    h('div.row', { style: { gap: '8px' } },
      nav,
      h('button', {
        class: 'btn ghost sm', title: 'Sign out',
        onclick: async () => {
          await api.logout().catch(() => {});
          unsubscribeStream();
          setState({ me: null });
          boot();
        },
      }, 'Sign out'),
    ),
  );

  const main = h('main.main', { id: 'view' });
  const tabs = h('nav.tabbar', { 'aria-label': 'Tabs' },
    ...ROUTES.filter((r) => r.nav).map((r) => h('a', {
      href: `#/${r.path}`, class: route.path === r.path ? 'active' : null,
    }, r.icon(), h('span', {}, r.label))));

  shell.append(top, main, tabs);
  return main;
}

let liveChip = null;

function paintLiveChip() {
  if (!liveChip) return;
  liveChip.innerHTML = '';
  if (state.connected) {
    liveChip.className = 'chip';
    liveChip.append(h('i.live-dot'), document.createTextNode('Live'));
  } else {
    liveChip.className = 'chip gray';
    liveChip.append(h('i.live-dot.stale'), document.createTextNode('Reconnecting'));
  }
}
paintLiveChipRef = paintLiveChip;

let currentCleanup = null;

export function render() {
  if (!state.me) return boot();
  currentCleanup?.();
  currentCleanup = null;
  const route = currentRoute();
  const main = buildChrome(route);
  const cleanup = route.render(main, { me: state.me, state, refreshMe, navigate });
  if (typeof cleanup === 'function') currentCleanup = cleanup;
  return main;
}

async function boot() {
  const root = clear($('#app'));
  try {
    const me = await refreshMe();
    if (!me.me) throw new Error('no_session');
    await subscribeStream().catch(() => {});
    render();
  } catch (err) {
    const unauthorised = err.status === 401 || err.code === 'auth_required' || err.message === 'no_session';
    if (unauthorised) {
      root.className = 'app-shell';
      root.append(renderAuth({ onDone: async () => {
        await refreshMe();
        await subscribeStream().catch(() => {});
        render();
      } }));
      return;
    }

    // Anything else used to leave the "Loading Pairly…" spinner up forever,
    // which looks like a frozen app rather than a server problem.
    console.error(err);
    root.className = 'app-shell';
    root.append(h('div.auth-wrap', {},
      h('div.auth-card', {},
        h('h1', {}, err.code === 'request_timeout' || err.code === 'network_error'
          ? 'Cannot reach the server'
          : 'Something went wrong'),
        h('p.sub', {}, err.code === 'request_timeout'
          ? 'The server did not answer in time. If you are using a tunnel, check that it is still running and that its URL has not changed.'
          : err.code === 'network_error'
            ? 'The request failed before reaching the server.'
            : String(err.message || err)),
        h('button.btn.block', { type: 'button', onclick: () => location.reload() }, 'Try again'),
      )));
  }
}

window.addEventListener('hashchange', () => { if (state.me) render(); });

// Guard against the double boot that happens when the module executes after
// DOMContentLoaded has already fired: the second call clears the container that
// the first call had just filled, leaving an empty shell.
let booted = false;
function bootOnce() {
  if (booted) return;
  booted = true;
  boot();
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', bootOnce, { once: true });
} else {
  bootOnce();
}

// tiny inline icon set -------------------------------------------------------
function svg(paths) {
  return () => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('viewBox', '0 0 24 24');
    el.setAttribute('fill', 'none');
    el.setAttribute('stroke', 'currentColor');
    el.setAttribute('stroke-width', '1.8');
    el.setAttribute('stroke-linecap', 'round');
    el.setAttribute('stroke-linejoin', 'round');
    el.innerHTML = paths;
    return el;
  };
}
function iconPin() { return svg('<path d="M12 21s7-6.3 7-11a7 7 0 1 0-14 0c0 4.7 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>')(); }
function iconList() { return svg('<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>')(); }
function iconChart() { return svg('<path d="M4 19V5"/><path d="M4 19h16"/><rect x="7" y="11" width="3" height="5" rx="1"/><rect x="12" y="7" width="3" height="9" rx="1"/><rect x="17" y="13" width="3" height="3" rx="1"/>')(); }
function iconClock() { return svg('<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>')(); }
function iconGear() { return svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>')(); }

export { avatarOf, iconPin, iconList, iconChart, iconClock, iconGear };
