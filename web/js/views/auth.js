// auth.js - sign in / sign up view.
import { api } from '../api.js';
import { h, toast } from '../util.js';

export default function renderAuth({ onDone }) {
  let mode = 'login';
  const wrap = h('div.auth-wrap');
  const err = h('p.tiny', { style: { color: '#A33B12', minHeight: '18px', margin: '8px 0 0' } });

  const form = h('form', { style: { display: 'grid', gap: '12px' } });
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'email', placeholder: 'you@example.com', required: true });
  const pass = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', placeholder: 'At least 8 characters', required: true, minlength: '8' });
  const name = h('input', { type: 'text', name: 'display_name', autocomplete: 'nickname', placeholder: 'What should your partner see?' });
  const nameField = h('label.field', {}, h('span', {}, 'Display name'), name);
  nameField.hidden = true;

  const submit = h('button.btn.block', { type: 'submit' }, 'Sign in');
  const tabs = h('div.tabs', { role: 'tablist' },
    h('button', { type: 'button', class: 'active', onclick: () => setMode('login') }, 'Sign in'),
    h('button', { type: 'button', onclick: () => setMode('signup') }, 'Create account'),
  );

  function setMode(next) {
    mode = next;
    [...tabs.children].forEach((b, i) => b.classList.toggle('active', (i === 0) === (mode === 'login')));
    nameField.hidden = mode === 'login';
    submit.textContent = mode === 'login' ? 'Sign in' : 'Create account';
    err.textContent = '';
    pass.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  }

  form.append(
    h('label.field', {}, h('span', {}, 'Email'), email),
    h('label.field', {}, h('span', {}, 'Password'), pass),
    nameField,
    submit,
    err,
  );

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submit.disabled = true;
    err.textContent = '';
    try {
      if (mode === 'login') await api.login({ email: email.value, password: pass.value });
      else await api.register({ email: email.value, password: pass.value, display_name: name.value || undefined });
      await onDone();
    } catch (ex) {
      err.textContent = messageFor(ex);
    } finally {
      submit.disabled = false;
    }
  });

  wrap.append(h('div.auth-card', {},
    h('div.logo', {},
      h('span', { html: `<svg viewBox="0 0 64 64" width="34" height="34"><rect width="64" height="64" rx="16" fill="#7BD23D"/><circle cx="24" cy="26" r="7" fill="#FBFFF8"/><circle cx="41" cy="38" r="7" fill="#FBFFF8" opacity=".82"/><path d="M24 33c0 6 4 9 9 9" stroke="#FBFFF8" stroke-width="3.5" fill="none" stroke-linecap="round"/></svg>` }),
      h('b', { style: { fontSize: '18px', letterSpacing: '-.02em' } }, 'Pairly'),
    ),
    h('h1', {}, 'Stay close, without the checking'),
    h('p.sub', {}, 'Share live location, arrivals and battery with one person. You both choose what is shared, and either of you can pause it instantly.'),
    tabs,
    form,
    h('p.tiny', { style: { marginTop: '16px' } },
      'Demo accounts: ', h('span.mono', {}, 'demo-a@pairly.local'), ' / ', h('span.mono', {}, 'pairly-demo')),
  ));

  return wrap;
}

function messageFor(ex) {
  switch (ex.code) {
    case 'bad_credentials': return 'Email or password does not match.';
    case 'email_taken': return 'That email is already registered.';
    case 'weak_password': return 'Password needs at least 8 characters.';
    case 'invalid_email': return 'That email address does not look right.';
    default: return ex.status ? `Request failed (${ex.code || ex.status}).` : 'Network error — is the server running?';
  }
}
