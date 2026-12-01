// app.js - Pairly for iPhone: live map of your partner + background sharing.
import { isNative, configure, ensureAlways, start, stop, status, getStoredSession } from './tracker.js';
import { LiveMap } from './map.js';
import { TrailPlayback } from './trail.js';
import { Globe, distanceKm } from './globe.js';

const $ = (id) => document.getElementById(id);

// --------------------------------------------------------------- storage
const store = {
  get apiBase() { return localStorage.getItem('pairly.apiBase') || ''; },
  set apiBase(v) { localStorage.setItem('pairly.apiBase', v); },
  get session() { return localStorage.getItem('pairly.sid'); },
  set session(v) { v ? localStorage.setItem('pairly.sid', v) : localStorage.removeItem('pairly.sid'); },
  get email() { return localStorage.getItem('pairly.email') || ''; },
  set email(v) { localStorage.setItem('pairly.email', v); },
  get tracking() { return localStorage.getItem('pairly.wantTracking') === '1'; },
  set tracking(v) { localStorage.setItem('pairly.wantTracking', v ? '1' : '0'); },
};

let toastTimer;
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

// ------------------------------------------------------------- networking
/**
 * fetch with a deadline.
 *
 * Without this a request to an unreachable host hangs until the OS gives up —
 * on a phone that can be minutes, and the UI just sits there looking as though
 * the password was rejected. A sign-in that silently does nothing is
 * indistinguishable from a wrong password, which is exactly the report we got.
 */
async function fetchWithTimeout(url, options = {}, ms = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function api(path, options = {}) {
  const res = await fetchWithTimeout(store.apiBase + path, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      // Bearer, not Cookie: "cookie" is a forbidden header name in fetch(), so
      // the WebView cannot send it at all. The server accepts both carriers.
      ...(store.session ? { authorization: `Bearer ${store.session}` } : {}),
      ...(options.headers || {}),
    },
  });
  if (res.status === 401) {
    store.session = null;
    throw new Error('Session expired — sign in again');
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Turn a fetch failure into something a user can act on. */
function describeNetworkError(err, base) {
  if (err?.name === 'AbortError') {
    return `No answer from ${base} — wrong address, or the server is unreachable`;
  }
  if (err instanceof TypeError) {
    return `Cannot reach ${base} — check it is the computer's LAN IP and the server is running`;
  }
  return String(err?.message || err);
}

// ------------------------------------------------------------------- page
let map = null;
let globe = null;
let trail = null;
let activeTab = 'live';
let activeView = 'globe';
let refreshTimer = null;
let hasFramed = false;
// Set once the first sub-2 km reading is seen, so the UI can point at the street
// map without fighting a user who deliberately chose the globe.
let hasAutoSwitchedToMap = false;

function showTab(name) {
  if (name !== 'live' && trail?.active) trail.stop();
  activeTab = name;
  $('tab-live').classList.toggle('hidden', name !== 'live');
  $('tab-share').classList.toggle('hidden', name !== 'share');
  for (const btn of document.querySelectorAll('#tabbar button')) {
    btn.classList.toggle('active', btn.dataset.tab === name);
  }
  if (name === 'live' && map) {
    // The canvas was display:none while the other tab was up, so its measured
    // size is stale; re-measure before drawing.
    requestAnimationFrame(() => {
      if (activeView === 'globe') globe?.resize();
      else { map.resize(); fitToPair(); }
    });
  }
}

function enterApp() {
  $('auth').classList.add('hidden');
  $('tabbar').classList.remove('hidden');
  if (!globe) {
    globe = new Globe($('globe'));
    $('globeRecentre').addEventListener('click', () => globe.recentre());
    window.__pairlyGlobe = globe;
    document.getElementById('globeZoomIn').addEventListener('click', () => globe.zoomBy(0.35));
    document.getElementById('globeZoomOut').addEventListener('click', () => globe.zoomBy(-0.35));
    // Coastlines come from our own server so the globe looks like Earth
    // without depending on a third-party tile service.
    globe.loadCoastline((store.apiBase || '') + '/geo/coastline.json');
  }
  if (!map) {
    map = new LiveMap($('map'));
    window.__pairlyMap = map;
    $('zoomIn').addEventListener('click', () => map.zoomBy(1));
    $('zoomOut').addEventListener('click', () => map.zoomBy(-1));
    $('recenter').addEventListener('click', () => fitToPair());

    // Satellite imagery makes detail readable at city scale; the plain street
    // style shows almost nothing once you zoom into an ordinary neighbourhood.
    $('mapStyle').addEventListener('click', () => {
      const on = map.toggleSatellite();
      $('mapStyle').classList.toggle('on', on);
      toast(on ? 'Satellite on' : 'Satellite off');
    });

    trail = new TrailPlayback({
      fetchRoute: async (from, to) => {
        const res = await api(`/api/partner/route?from=${from}&to=${to}`);
        return res;
      },
      map,
      ui: { toggle: $('trailToggle'), slider: $('trailSlider'), time: $('trailTime') },
    });
  }
  showTab('live');
  refresh();
  clearInterval(refreshTimer);
  refreshTimer = setInterval(refresh, 5000);
}

/** Swap between the globe and the street map without losing either state. */
function showView(name) {
  if (name !== 'map' && trail?.active) trail.stop();
  activeView = name;
  $('mapPane').classList.toggle('hidden', name !== 'map');
  document.querySelector('.globewrap').classList.toggle('hidden', name !== 'globe');
  for (const b of document.querySelectorAll('.viewtoggle button')) {
    b.classList.toggle('active', b.dataset.view === name);
  }
  // Both canvases were measured while hidden; re-measure before drawing.
  requestAnimationFrame(() => {
    if (name === 'globe') globe?.resize();
    if (name === 'map') { map?.resize(); fitToPair(); }
  });
}

// ------------------------------------------------------------------- auth
let authMode = 'login';

function setAuthMode(mode) {
  authMode = mode;
  const creating = mode === 'register';
  $('authTitle').textContent = creating ? 'Create account' : 'Sign in';
  $('nameRow').classList.toggle('hidden', !creating);
  $('signIn').textContent = creating ? 'Create account' : 'Sign in';
  $('toggleMode').textContent = creating ? 'I already have an account' : 'Create an account';
}

async function signIn() {
  const email = $('email').value.trim();
  const password = $('password').value;
  const base = $('apiBase').value.trim().replace(/\/+$/, '');
  if (!email || password.length < 8) return toast('Enter an email and an 8+ character password');
  if (!/^https?:\/\//.test(base)) {
    return toast('Server must start with http:// or https://');
  }

  store.apiBase = base;
  const btn = $('signIn');
  btn.disabled = true;
  btn.textContent = 'Connecting…';
  try {
    const path = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
    const payload = { email, password };
    if (authMode === 'register') {
      const name = $('displayName').value.trim();
      if (name) payload.display_name = name;
    }

    const res = await fetchWithTimeout(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      // Include the status so an unexpected code is diagnosable instead of
      // looking like a wrong password.
      const map = {
        401: 'Email or password does not match',
        409: 'That email is already registered',
        400: 'Check the email and use 8+ characters',
      };
      toast(map[res.status] || `Server refused the sign-in (HTTP ${res.status})`);
      return;
    }
    // The token comes back in the body, not only as a cookie: a cross-origin
    // fetch from the WebView cannot read Set-Cookie, so the sid is taken from
    // JSON and sent explicitly on every later request.
    const body = await res.json();
    if (!body.token) {
      toast('Server did not return a session — is this the Pairly API?');
      return;
    }
    store.session = body.token;
    store.email = email;
    await configure({ apiBase: base, sessionId: store.session });
    enterApp();
    toast(authMode === 'register' ? 'Account created' : `Signed in as ${body.user?.display_name || email}`);
  } catch (err) {
    toast(describeNetworkError(err, base));
  } finally {
    btn.disabled = false;
    btn.textContent = authMode === 'register' ? 'Create account' : 'Sign in';
  }
}

async function signOut() {
  await stop().catch(() => {});
  globe?.destroy();
  globe = null;
  map = null;
  store.session = null;
  store.tracking = false;
  hasFramed = false;
  clearInterval(refreshTimer);
  showAuth('');
  toast('Signed out');
}

/** Return to the sign-in screen, optionally explaining why. */
function showAuth(reason) {
  $('auth').classList.remove('hidden');
  $('tabbar').classList.add('hidden');
  $('tab-live').classList.add('hidden');
  $('tab-share').classList.add('hidden');
  if (reason) {
    const el = document.querySelector('#auth .hint');
    if (el) el.textContent = reason;
  }
}

// ----------------------------------------------------------------- pairing
function renderPairing(me) {
  const paired = !!me.pair && me.pair.status === 'active';
  $('pairStatus').textContent = paired ? 'Paired' : me.pair?.status || 'Not paired';
  $('pairStatus').className = paired ? 'ok' : '';

  // Once paired the invite/join controls are noise; hide the whole card.
  $('pairCard').classList.toggle('hidden', paired);
  $('pairInvite').classList.toggle('hidden', paired);
  $('pairJoin').classList.toggle('hidden', paired);
  if (me.invite) $('inviteCode').textContent = me.invite;
}

async function generateInvite() {
  try {
    const r = await api('/api/pair/invite', { method: 'POST', body: '{}' });
    $('inviteCode').textContent = r.code;
    $('pairInvite').classList.remove('hidden');
    toast('Send this code to your partner');
  } catch (err) {
    toast(String(err.message || err));
  }
}

async function joinPair() {
  const code = $('joinCode').value.trim().toUpperCase();
  if (code.length !== 6) return toast('Invite codes are 6 characters');
  try {
    await api('/api/pair/join', { method: 'POST', body: JSON.stringify({ code }) });
    hasFramed = false;
    toast('Paired');
    await refreshLive();
  } catch (err) {
    // The four 409s mean genuinely different things to a user; collapsing them
    // into one message is what makes pairing feel broken.
    const message = String(err.message || err);
    if (message.includes('409')) {
      toast('That code is invalid, already used, or one of you is already paired with someone');
    } else if (message.includes('Session expired')) {
      toast('Session expired — sign in again');
    } else {
      toast(message);
    }
  }
}

// ---------------------------------------------------------------- refresh
let lastPair = null;

async function refresh() {
  if (!store.session) return;

  await Promise.all([refreshLive(), refreshSharing()]);
}

async function refreshLive() {
  let me;
  try {
    me = await api('/api/me');
  } catch (err) {
    // Surface the reason instead of leaving a stale "Live" chip: a silent
    // failure here reads as "the app is broken" rather than "the server is
    // unreachable", and that ambiguity is what made the last report confusing.
    $('liveChip').classList.add('gray');
    if (String(err.message).includes('Session expired')) {
      $('liveText').textContent = 'Signed out';
      store.session = null;
      showAuth('Your session expired. Sign in again.');
    } else {
      $('liveText').textContent = 'Offline';
      $('apartNote').textContent = `cannot reach ${store.apiBase}`;
    }
    return;
  }

  lastPair = me;
  $('liveChip').classList.remove('gray');
  $('liveText').textContent = 'Live';

  const partner = me.partner;
  renderPairing(me);
  const them = me.partner_state || null;
  const mine = me.my_state || null;

  $('partnerName').textContent = partner ? partner.display_name : 'No partner yet';
  $('partnerSeen').textContent = them?.ts ? `seen ${ago(them.ts)}` : partner ? 'not sharing yet' : '';

  $('tBattery').textContent = them?.battery != null ? `${Math.round(them.battery)}%` : '—';
  $('tNetwork').textContent = them?.net_type === 'wifi' ? 'Wi-Fi' : them?.net_type === 'cellular' ? 'Mobile' : '—';
  $('tActivity').textContent = activityLabel(them);

  const anyHidden = them?.redacted && Object.values(them.redacted).some(Boolean);
  $('redactedNote').classList.toggle('hidden', !anyHidden);

  if (me.apart) {
    $('apartValue').textContent = me.apart.human;
    $('apartNote').textContent = statusLine(them, partner?.display_name || 'they');
  } else {
    $('apartValue').textContent = '—';
    $('apartNote').textContent = 'waiting for both locations';
  }

  const initials = (name) => (name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || '').join('');

  // --- globe: both people on one planet, which is what being apart feels like
  if (globe) {
    const markers = [];
    if (mine?.lat != null) {
      markers.push({
        lat: mine.lat, lng: mine.lng,
        label: me.me?.display_name || 'You',
        color: '#6C8CFF', initials: initials(me.me?.display_name),
      });
    }
    if (them?.lat != null) {
      markers.push({
        lat: them.lat, lng: them.lng,
        label: partner?.display_name || 'Partner',
        color: '#7BD23D', initials: initials(partner?.display_name),
      });
    }
    globe.setMarkers(markers);

    if (mine?.lat != null && them?.lat != null) {
      const km = distanceKm(mine, them);
      $('globeDistance').textContent = km < 1
        ? `${Math.round(km * 1000)} m`
        : `${km < 1000 ? km.toFixed(1) : Math.round(km).toLocaleString()} km`;
      $('globeNote').textContent = statusLine(them, partner?.display_name || 'they');

      // Under ~2 km the two dots occupy the same pixel, so the globe stops
      // being informative. Say so instead of showing one indistinguishable blob,
      // and offer the view that actually helps at that range.
      const tooClose = km < 2;
      $('globeHint').classList.toggle('hidden', !tooClose);
      if (tooClose && !hasAutoSwitchedToMap && activeView === 'globe') {
        hasAutoSwitchedToMap = true;
      }
    } else {
      $('globeDistance').textContent = '—';
      $('globeNote').textContent = them ? 'waiting for your location' : 'waiting for both locations';
      $('globeHint').classList.add('hidden');
    }
  }

  if (!map) return;

  map.setMarker('me', mine?.lat != null ? {
    lat: mine.lat, lng: mine.lng, label: 'You', initials: initials(me.me?.display_name),
  } : null);
  map.setMarker('partner', them?.lat != null ? {
    lat: them.lat, lng: them.lng, label: partner?.display_name, initials: initials(partner?.display_name),
  } : null);

  // First paint (and any time the pair has drifted out of view) should frame
  // both markers. Without this the map stays on its default location and the
  // partner appears off-screen on a fresh sign-in.
  if (!hasFramed && (mine?.lat != null || them?.lat != null)) {
    hasFramed = true;
    fitToPair();
  }

  // A short trail makes movement legible; /api/partner/route is already there.
  if (partner) {
    const now = Date.now();
    api(`/api/partner/route?from=${now - 3 * 3600_000}&to=${now}`)
      .then((r) => map.setTrack(r.points || []))
      .catch(() => {});
  }
}

function fitToPair() {
  if (!map || !lastPair) return;
  const pts = [lastPair.my_state, lastPair.partner_state].filter((s) => s && s.lat != null);
  if (pts.length) map.fit(pts);
}

async function refreshSharing() {
  let s;
  try {
    s = await status();
  } catch {
    s = { tracking: false, authorization: 'unknown', pending: 0, significantOnly: false };
  }

  $('tracking').textContent = s.tracking ? 'On' : 'Off';
  $('tracking').className = s.tracking ? 'ok' : '';
  $('pending').textContent = String(s.pending ?? 0);
  $('power').textContent = s.significantOnly ? 'Low power' : 'Full accuracy';
  renderAuthz(s.authorization);

  const dot = $('stateDot');
  const text = $('stateText');
  dot.className = 'dot';
  if (s.tracking) {
    dot.classList.add('on');
    text.textContent = `Sharing · ${s.pending ?? 0} queued`;
  } else if (s.authorization === 'always') {
    dot.classList.add('warn');
    text.textContent = 'Ready to share';
  } else {
    text.textContent = 'Not sharing';
  }

  const btn = $('startBtn');
  btn.textContent = s.tracking ? 'Stop sharing' : 'Start sharing';
  btn.classList.toggle('danger', s.tracking);

  $('platform').textContent = isNative() ? 'iOS (native)' : 'Web (no background)';
  $('dServer').textContent = store.apiBase.replace(/^https?:\/\//, '');
  $('dSession').textContent = store.session ? `${store.session.slice(0, 6)}…` : 'none';
  $('dPair').textContent = lastPair?.pair ? lastPair.pair.status : '—';
}

// ---------------------------------------------------------------- helpers
const AUTHZ = {
  always: ['Always', 'ok'],
  when_in_use: ['When In Use', 'bad'],
  denied: ['Denied', 'bad'],
  restricted: ['Restricted', 'bad'],
  not_determined: ['Not asked yet', 'bad'],
  simulated: ['Web (simulated)', 'bad'],
  web: ['Web build', 'bad'],
};

function renderAuthz(status) {
  const [label, cls] = AUTHZ[status] || [status || '—', ''];
  const el = $('authz');
  el.textContent = label;
  el.className = cls;
}

function ago(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

function activityLabel(s) {
  if (!s) return '—';
  if (s.in_call) return 'On a call';
  if (s.asleep) return 'Asleep';
  return ({ walking: 'Walking', running: 'Running', cycling: 'Cycling', driving: 'Driving', still: 'Still' })[s.activity] || '—';
}

function statusLine(s, name) {
  if (!s) return `${name} is not sharing`;
  if (s.in_call) return `${name} is on a call`;
  if (s.asleep) return `${name} seems to be asleep`;
  if (s.activity === 'walking') return `${name} is walking`;
  if (s.activity === 'driving') return `${name} is driving`;
  if (s.app_state === 'foreground') return `${name} is in the app`;
  return `${name} is in the background`;
}

// --------------------------------------------------------------- tracking
async function toggleTracking() {
  const btn = $('startBtn');
  btn.disabled = true;
  try {
    if (store.tracking) {
      await stop().catch(() => {});
      store.tracking = false;
      toast('Stopped sharing');
      return;
    }

    const authz = await ensureAlways({ onUpdate: (a) => renderAuthz(a?.status) });
    if (authz?.status !== 'always') {
      toast(
        authz?.status === 'denied'
          ? 'Location denied — enable it in iOS Settings → Pairly'
          : `iOS reports “${authz?.status || 'unknown'}”. Grant When In Use, then tap Request Always again.`,
      );
      return;
    }

    const result = await start();
    if (result?.reason === 'web_has_no_background_tracking') {
      toast('Background tracking needs the iPhone app');
      return;
    }
    store.tracking = true;
    toast('Sharing your location');
  } catch (err) {
    toast(String(err?.message || err));
  } finally {
    btn.disabled = false;
    await refreshSharing();
  }
}

// ------------------------------------------------------------------ wiring
$('signIn').addEventListener('click', signIn);
$('toggleMode').addEventListener('click', () => setAuthMode(authMode === 'login' ? 'register' : 'login'));
$('signOut').addEventListener('click', signOut);
$('genInvite').addEventListener('click', generateInvite);
$('joinBtn').addEventListener('click', joinPair);
$('startBtn').addEventListener('click', toggleTracking);

$('fixBtn').addEventListener('click', async () => {
  const authz = await ensureAlways({ onUpdate: (a) => renderAuthz(a?.status) });
  await refreshSharing();
  if (authz?.status !== 'always') {
    toast(`Still “${authz?.status || 'unknown'}”. Check Settings → Pairly → Location.`);
  }
});

$('settingsBtn').addEventListener('click', () => {
  if (isNative()) window.location.href = 'app-settings:';
  else toast('Only available in the iPhone app');
});

for (const btn of document.querySelectorAll('#tabbar button')) {
  btn.addEventListener('click', () => showTab(btn.dataset.tab));
}

for (const btn of document.querySelectorAll('.viewtoggle button')) {
  btn.addEventListener('click', () => showView(btn.dataset.view));
}

window.addEventListener('resize', () => {
  globe?.resize();
  map?.resize();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    globe?.resize();
    map?.resize();
    refresh();
  }
});

// ------------------------------------------------------------------- boot
(async function boot() {
  // A reinstall replaces the WebView data store but keeps UserDefaults, so the
  // session is also written natively. Restore from there before showing the
  // login form: that is what makes a re-signed build skip the sign-in screen.
  if (!store.session) {
    try {
      const saved = await getStoredSession();
      if (saved?.sessionId) {
        if (saved.apiBase) store.apiBase = saved.apiBase;
        store.session = saved.sessionId;
      }
    } catch { /* native side absent: stay on the login form */ }
  }

  $('apiBase').value = store.apiBase || guessServer();
  if (store.session) {
    try {
      await configure({ apiBase: store.apiBase, sessionId: store.session });
      enterApp();
      if (store.tracking) {
        // The native side restores its own engine on launch; this only keeps the
        // UI label in sync.
        await start().catch(() => {});
      }
    } catch {
      store.session = null;
    }
  }
})();

/**
 * A native build has no way to discover the host, so default to the address the
 * build was made with when one is baked in, else ask the user.
 */
function guessServer() {
  if (!isNative()) return location.origin;
  return '';
}
