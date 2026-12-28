// login.js - the log in / register page.
import { getMe, login, logout, register } from '../core/api.js';
import { getProfile } from '../core/profileStore.js';

const form = document.getElementById('auth-form');
const errorEl = document.getElementById('auth-error');
const submitBtn = document.getElementById('auth-submit');
const passwordEl = document.getElementById('auth-password');
const tabs = { login: document.getElementById('tab-login'), register: document.getElementById('tab-register') };
let mode = 'login';

/** Where to go after logging in: only a path on this site (never an address that someone put in the link). */
function nextUrl() {
  const next = new URLSearchParams(window.location.search).get('next') || '';
  return next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/dressing.html';
}

/** After logging in: an explicit ?next= wins; otherwise a user without an avatar starts on the profile page, the rest in the dressing room. */
async function destination() {
  if (new URLSearchParams(window.location.search).get('next')) return nextUrl();
  try { return (await getProfile()).avatar ? '/dressing.html' : '/profile.html'; } catch (_) { return '/dressing.html'; }
}

function setMode(newMode) {
  mode = newMode;
  tabs.login.setAttribute('aria-pressed', String(mode === 'login'));
  tabs.register.setAttribute('aria-pressed', String(mode === 'register'));
  submitBtn.textContent = mode === 'login' ? 'Log in' : 'Create account';
  passwordEl.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  errorEl.textContent = '';
}

tabs.login.addEventListener('click', () => setMode('login'));
tabs.register.addEventListener('click', () => setMode('register'));

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const username = document.getElementById('auth-username').value.trim();
  const password = passwordEl.value;
  if (!username || !password) {
    errorEl.textContent = 'Enter a username and a password.';
    return;
  }
  submitBtn.disabled = true;
  errorEl.textContent = '';
  try {
    await (mode === 'login' ? login : register)(username, password);
    window.location.assign(await destination());
  } catch (err) {
    errorEl.textContent = err.status === 429 ? 'Too many attempts. Wait a minute and try again.' : err.message;
    submitBtn.disabled = false;
  }
});

const wantsAdmin = new URLSearchParams(window.location.search).get('as') === 'admin' || nextUrl().startsWith('/admin.html');
if (wantsAdmin) {
  document.getElementById('auth-intro').textContent = 'Administrator login: the garment studio opens only for an administrator account.';
  document.getElementById('tab-register').hidden = true;   // admins are made by the site owner, not by self-registration
}

// Already logged in: go on, unless the page needs an admin and this is an ordinary user (then explain, offer log out).
getMe().then((me) => {
  if (!me.authenticated) return;
  if (wantsAdmin && !me.isStaff) {
    form.hidden = true;
    const box = document.getElementById('auth-already');
    box.hidden = false;
    document.getElementById('auth-already-text').textContent = `You are logged in as ${me.username}, an ordinary user. The garment studio needs an administrator account.`;
    document.getElementById('auth-logout').addEventListener('click', async () => { await logout(); window.location.reload(); });
    return;
  }
  destination().then((url) => window.location.replace(url));
}).catch(() => {});
