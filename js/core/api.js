/**
 * api.js - tiny client for the FitCheck backend (same origin, session cookie).
 *
 * Python analogy: a requests.Session() that logs in once and sends the CSRF header on every write.
 * Django protects writes (POST/PUT/DELETE) with a CSRF token: it arrives as the `csrftoken` cookie
 * (set by GET /api/me/) and must be echoed back in the `X-CSRFToken` header.
 */

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function readCookie(name) {
  const match = document.cookie.split('; ').find((row) => row.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

/** Turns the server's error body into one readable sentence. */
function messageFrom(body, status) {
  if (body && typeof body === 'object') {
    if (typeof body.detail === 'string') return body.detail;
    const parts = Object.entries(body).map(([key, value]) => `${key}: ${[].concat(value).join(' ')}`);
    if (parts.length) return parts.join('; ');
  }
  return `Request failed (HTTP ${status}).`;
}

/**
 * fetch() to the backend. `body` may be a plain object (sent as JSON) or FormData (sent as multipart).
 * Resolves with the parsed JSON (or null for 204); rejects with ApiError.
 */
export async function api(path, { method = 'GET', body, signal } = {}) {
  const headers = { Accept: 'application/json' };
  let payload;
  if (body instanceof FormData) {
    payload = body; // the browser sets the multipart boundary itself
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (method !== 'GET' && method !== 'HEAD') {
    if (!readCookie('csrftoken')) await fetch('/api/me/', { credentials: 'same-origin' }); // sets the cookie
    headers['X-CSRFToken'] = readCookie('csrftoken') || '';
  }

  let response;
  try {
    response = await fetch(path, { method, headers, body: payload, credentials: 'same-origin', signal });
  } catch (err) {
    if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) throw err; // cancelled / timed out: the caller decides
    throw new ApiError('Cannot reach the server. Is it running?', 0);
  }
  if (response.status === 204) return null;
  let data = null;
  try { data = await response.json(); } catch (_) { /* not JSON */ }
  if (!response.ok) throw new ApiError(messageFrom(data, response.status), response.status);
  return data;
}

/** {authenticated, username?, isStaff?} */
export const getMe = () => api('/api/me/');
export const login = (username, password) => api('/api/auth/login/', { method: 'POST', body: { username, password } });
export const register = (username, password) => api('/api/auth/register/', { method: 'POST', body: { username, password } });
export const logout = () => api('/api/auth/logout/', { method: 'POST' });
