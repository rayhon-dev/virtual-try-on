// authBar.js - fills <nav id="auth-bar"> in the top bar: who is logged in, studio link for admins, log in / log out.
import { getMe, logout } from './api.js';

function el(tag, attrs = {}, text = '') {
  const node = Object.assign(document.createElement(tag), attrs);
  if (text) node.textContent = text;
  return node;
}

async function render() {
  const bar = document.getElementById('auth-bar');
  if (!bar) return;
  let me = { authenticated: false };
  try { me = await getMe(); } catch (_) { /* server not reachable: show the logged-out bar */ }

  bar.replaceChildren();
  if (!me.authenticated) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    bar.append(el('a', { href: `/login.html?next=${next}`, className: 'btn btn-ghost' }, 'Log in'));
    return;
  }
  bar.append(el('span', { className: 'muted' }, me.username));
  if (me.isStaff) bar.append(el('a', { href: '/admin.html', className: 'btn btn-ghost' }, 'Garment studio'));
  const out = el('button', { type: 'button', className: 'btn btn-ghost' }, 'Log out');
  out.addEventListener('click', async () => {
    try { await logout(); } finally { window.location.reload(); }
  });
  bar.append(out);
}

render();
