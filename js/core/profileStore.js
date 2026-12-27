/**
 * profileStore.js - the logged-in user's profile on the server (measurements + the ready avatar picture).
 *
 * Python analogy: a small repository class around the /api/me/profile/ and /api/me/avatar/ endpoints.
 *
 * Also guards the browser cache: the dressing room keeps the current body in localStorage and the avatar in IndexedDB
 * so it opens fast. Those belong to ONE account; when somebody else logs in on the same browser they must not see them.
 */
import { api } from './api.js';
import { GENDERS, validateMeasurements } from './storage.js';

const OWNER_KEY = 'fitcheck.cacheOwner';

export const getProfile = () => api('/api/me/profile/');
export const patchProfile = (changes) => api('/api/me/profile/', { method: 'PATCH', body: changes });
export const deleteServerAvatar = () => api('/api/me/avatar/', { method: 'DELETE' });

/** Uploads the ready avatar (a PNG/JPEG Blob). `meta` is optional JSON from the browser. Returns the profile. */
export function uploadAvatar(blob, meta = null) {
  const form = new FormData();
  form.append('image', blob, 'avatar.png');
  if (meta) form.append('meta', JSON.stringify(meta));
  return api('/api/me/avatar/', { method: 'PUT', body: form });
}

/** Downloads the avatar picture as a data URL (what the dressing room pipeline works with). */
export async function fetchAvatarDataUrl(url) {
  const response = await fetch(url, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`Could not load your avatar (HTTP ${response.status}).`);
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read the avatar picture.'));
    reader.readAsDataURL(blob);
  });
}

/** Server profile -> {gender, measurements} in the shape js/core/storage.js uses, or null when it is not complete/valid yet. */
export function bodyFromProfile(profile) {
  if (!profile || !GENDERS.includes(profile.gender)) return null;
  const { measurements, isValid } = validateMeasurements(profile.measurements || {}, profile.gender);
  return isValid ? { gender: profile.gender, measurements } : null;
}

/**
 * Whose data is in this browser's cache? Call once at start with the username (or null for a guest).
 * Returns true when the cache belonged to somebody else and must be wiped by the caller.
 * A cache with no recorded owner (made before accounts existed) is kept for guests and adopted by nobody else.
 */
export function cacheOwnerChanged(username, storage = globalThis.localStorage) {
  const now = username || 'guest';
  let before = null;
  try { before = storage.getItem(OWNER_KEY); } catch { return false; }
  try { storage.setItem(OWNER_KEY, now); } catch { /* storage disabled: nothing is cached anyway */ }
  if (before === now) return false;
  if (before === null) return username !== null;   // first run: an old anonymous cache must not leak into a new account
  return true;
}
