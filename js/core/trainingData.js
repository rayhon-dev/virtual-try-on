/**
 * trainingData.js - collects "photo + corrected measuring points" pairs for a future keypoint model.
 *
 * Every time the admin confirms a photo measurement ("Use these measurements"), the straightened photo and the points
 * (what the program suggested AND what the admin corrected them to) are kept in this browser's IndexedDB. Nothing is
 * sent anywhere. "Export" downloads everything as one JSON file that can be used to train a model later
 * (suggested vs corrected points also show where the rules are weak).
 */

const DB_NAME = 'vto-training';
const STORE = 'samples';

function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB is not supported here.')); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const tx = (db, mode, fn) => new Promise((resolve, reject) => {
  const t = db.transaction(STORE, mode), r = fn(t.objectStore(STORE));
  t.oncomplete = () => resolve(r && r.result);
  t.onerror = () => reject(t.error);
  t.onabort = () => reject(t.error);
});

const roundPts = (pts) => Object.fromEntries(Object.entries(pts || {}).map(([k, p]) => [k, { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }]));

/** Builds the record to store (pure function, unit-tested). `autoPts`/`finalPts` are in pixels of the straightened image. */
export function buildSample({ id, imageDataUrl, width, height, pxPerMm, autoPts, finalPts, measurements, garmentType, sleeveType, hood, now = Date.now() }) {
  const moved = {};
  for (const k of Object.keys(finalPts || {})) {
    const a = autoPts && autoPts[k], f = finalPts[k];
    if (a && f) moved[k] = Math.round(Math.hypot(f.x - a.x, f.y - a.y) / pxPerMm / 10 * 10) / 10; // cm the admin moved the point
  }
  return {
    id, createdAt: now, imageDataUrl, width, height, pxPerMm: Math.round(pxPerMm * 1000) / 1000,
    garmentType: garmentType || '', sleeveType: sleeveType || '', hood: !!hood,
    autoPoints: roundPts(autoPts), points: roundPts(finalPts), movedCm: moved, measurements: measurements || {},
  };
}

export async function saveSample(sample) { const db = await openDB(); await tx(db, 'readwrite', (s) => s.put(sample)); }
export async function countSamples() { const db = await openDB(); return (await tx(db, 'readonly', (s) => s.count())) || 0; }
export async function getAllSamples() { const db = await openDB(); return (await tx(db, 'readonly', (s) => s.getAll())) || []; }
export async function clearSamples() { const db = await openDB(); await tx(db, 'readwrite', (s) => s.clear()); }

/** Everything as one JSON string (for download). */
export async function exportSamples() {
  const samples = await getAllSamples();
  return JSON.stringify({ format: 'fitcheck-keypoints-v1', exportedAt: new Date().toISOString(), count: samples.length, samples });
}
