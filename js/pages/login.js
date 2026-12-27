// login.js - the log in / register page.
import { getMe, login, register } from '../core/api.js';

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
    window.location.assign(nextUrl());
  } catch (err) {
    errorEl.textContent = err.status === 429 ? 'Too many attempts. Wait a minute and try again.' : err.message;
    submitBtn.disabled = false;
  }
});

// Already logged in: no need to see the form.
getMe().then((me) => { if (me.authenticated) window.location.replace(nextUrl()); }).catch(() => {});
