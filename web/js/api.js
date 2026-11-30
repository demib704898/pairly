// api.js - fetch wrapper + SSE subscription with auto-reconnect.
const jsonHeaders = { 'content-type': 'application/json' };

/**
 * fetch with a deadline.
 *
 * Without one, a request through a dead tunnel hangs until the browser's own
 * timeout — which never fires promptly for a stalled stream. The visible effect
 * is the app sitting on "Loading Pairly…" forever, which is indistinguishable
 * from a broken login.
 */
const DEFAULT_TIMEOUT_MS = 12000;

async function fetchWithTimeout(url, options = {}, ms = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function req(method, url, body) {
  let res;
  try {
    res = await fetchWithTimeout(url, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : jsonHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    const wrapped = new Error(err.name === 'AbortError' ? 'request_timeout' : 'network_error');
    wrapped.code = err.name === 'AbortError' ? 'request_timeout' : 'network_error';
    throw wrapped;
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error(data?.error || `http_${res.status}`);
    err.status = res.status;
    err.code = data?.error;
    err.detail = data?.detail;
    throw err;
  }
  return data;
}

export const api = {
  get: (u) => req('GET', u),
  post: (u, b) => req('POST', u, b),
  put: (u, b) => req('PUT', u, b),
  patch: (u, b) => req('PATCH', u, b),
  del: (u) => req('DELETE', u),

  register: (b) => req('POST', '/api/auth/register', b),
  login: (b) => req('POST', '/api/auth/login', b),
  logout: () => req('POST', '/api/auth/logout', {}),
  me: () => req('GET', '/api/me'),
  invite: () => req('POST', '/api/pair/invite', {}),
  join: (code) => req('POST', '/api/pair/join', { code }),
  pause: (paused) => req('POST', '/api/pair/pause', { paused }),
  unpair: () => req('POST', '/api/pair/unpair', {}),
  consent: (c) => req('PUT', '/api/consent', c),
  rename: (display_name) => req('PATCH', '/api/me', { display_name }),
  push: (payload) => req('POST', '/api/locations', payload),
  events: (since) => req('GET', `/api/events${since ? `?since=${since}` : ''}`),
  partnerEvents: () => req('GET', '/api/partner/events'),
  route: (from, to) => req('GET', `/api/partner/route?from=${from}&to=${to}`),
  report: (day) => req('GET', `/api/partner/report?day=${encodeURIComponent(day)}`),
  saveReport: (b) => req('POST', '/api/report', b),
  geofences: () => req('GET', '/api/geofences'),
  addFence: (b) => req('POST', '/api/geofences', b),
  delFence: (id) => req('DELETE', `/api/geofences/${id}`),
  sos: (b) => req('POST', '/api/sos', b),
  ackSos: (id) => req('POST', `/api/sos/${id}/ack`, {}),
  plan: (plan) => req('POST', '/api/plan', { plan }),
};

/** Subscribe to the server stream; returns a stop function. */
export function subscribe(handlers = {}) {
  let es = null;
  let stopped = false;
  let retry = 1000;

  const open = () => {
    if (stopped) return;
    es = new EventSource('/api/stream', { withCredentials: true });
    es.addEventListener('open', () => { retry = 1000; handlers.open?.(); });
    for (const name of ['partner-state', 'timeline', 'pair', 'consent', 'sos', 'geofence-in', 'geofence-out']) {
      es.addEventListener(name, (ev) => {
        let data = null;
        try { data = JSON.parse(ev.data); } catch { return; }
        handlers[name]?.(data);
      });
    }
    es.addEventListener('error', () => {
      es.close();
      if (stopped) return;
      handlers.error?.();
      setTimeout(open, retry);
      retry = Math.min(retry * 2, 15000);
    });
  };
  open();
  return () => { stopped = true; es?.close(); };
}
