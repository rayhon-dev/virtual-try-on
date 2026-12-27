/**
 * garmentCatalog.js - the garment catalogue, stored on the backend (Django REST API).
 *
 * It keeps the same function names the pages always used (when this file talked to IndexedDB),
 * so dressing.js and admin.js did not have to change their logic:
 *   - everybody can list garments (the server hides unpublished ones from normal users);
 *   - saving and deleting need an admin session (the server answers 403 otherwise).
 */
import { api } from './api.js';

const BASE = '/api/garments/';
const url = (id) => `${BASE}${encodeURIComponent(id)}/`;

/** All garments the current user may see. Each item is the garment record + `image` (URL of the cut-out PNG). */
export async function listCustomGarments() {
  return api(BASE);
}

/** One garment record, or null when it does not exist. */
export async function getCustomGarment(id) {
  try {
    return await api(url(id));
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

/**
 * Create or replace a garment (admin only).
 * @param {Object} garment   the record (must have `id` and `name`)
 * @param {Blob} [imageBlob] the cut-out picture; leave out to keep the picture already on the server
 */
export async function saveCustomGarment(garment, imageBlob) {
  if (!garment || !garment.id) throw new Error('Garment must have an id.');
  const { image, ...record } = garment; // `image` is a server-owned URL, never sent back
  const form = new FormData();
  form.append('record', JSON.stringify(record));
  if (imageBlob) form.append('image', imageBlob, `${garment.id}.png`);
  return api(url(garment.id), { method: 'PUT', body: form });
}

/** Delete a garment (admin only). */
export async function deleteCustomGarment(id) {
  await api(url(id), { method: 'DELETE' });
}

/** URL of a garment's picture, or null. */
export async function getCustomGarmentImageUrl(id) {
  const garment = await getCustomGarment(id);
  return garment?.image || null;
}
