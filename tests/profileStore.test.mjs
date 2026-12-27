// Node tests for js/core/profileStore.js (no network, no browser). Run: node tests/profileStore.test.mjs
import assert from 'node:assert/strict';

// api.js reads document.cookie and calls fetch: give it the smallest fakes.
globalThis.document = { cookie: 'csrftoken=tok123' };
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url, ...init });
  return { ok: true, status: 200, json: async () => ({ ok: true }), blob: async () => new Blob(['x']) };
};
const { getProfile, patchProfile, uploadAvatar, deleteServerAvatar, bodyFromProfile, cacheOwnerChanged } = await import('../js/core/profileStore.js');

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('ok - ' + name); };
const fakeStorage = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

await test('the endpoints, methods and the CSRF header', async () => {
  calls.length = 0;
  await getProfile();
  await patchProfile({ gender: 'female' });
  await deleteServerAvatar();
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [['GET', '/api/me/profile/'], ['PATCH', '/api/me/profile/'], ['DELETE', '/api/me/avatar/']]);
  assert.equal(calls[0].headers['X-CSRFToken'], undefined);       // reads need no token
  assert.equal(calls[1].headers['X-CSRFToken'], 'tok123');
  assert.equal(calls[1].body, JSON.stringify({ gender: 'female' }));
});

await test('uploadAvatar sends multipart with the picture and the meta, never the JSON content type', async () => {
  calls.length = 0;
  await uploadAvatar(new Blob(['png-bytes'], { type: 'image/png' }), { pxPerCm: 4.2 });
  const c = calls[0];
  assert.equal(c.method, 'PUT');
  assert.ok(c.body instanceof FormData);
  assert.ok(c.body.get('image') instanceof Blob);
  assert.equal(c.body.get('meta'), '{"pxPerCm":4.2}');
  assert.equal(c.headers['Content-Type'], undefined);              // the browser adds the multipart boundary itself
});

await test('bodyFromProfile: complete valid profile -> body; incomplete or invalid -> null', () => {
  const full = { gender: 'female', measurements: { height: 168, chest: 90, waist: 72, hip: 98, shoulder: 39, armLength: 56, torsoLength: 52 } };
  assert.deepEqual(bodyFromProfile(full), { gender: 'female', measurements: full.measurements });
  assert.equal(bodyFromProfile({ ...full, gender: '' }), null);                                   // no gender yet
  assert.equal(bodyFromProfile({ gender: 'male', measurements: { height: 180 } }), null);         // required fields missing
  assert.equal(bodyFromProfile({ ...full, measurements: { ...full.measurements, chest: 5 } }), null);
  assert.equal(bodyFromProfile(null), null);
});

await test('cacheOwnerChanged: same user keeps the cache, another user (or guest) wipes it', () => {
  const s = fakeStorage({ 'fitcheck.cacheOwner': 'ann' });
  assert.equal(cacheOwnerChanged('ann', s), false);
  assert.equal(cacheOwnerChanged('bob', s), true);                 // bob logs in on ann's browser
  assert.equal(cacheOwnerChanged('bob', s), false);                // and now the cache is bob's
  assert.equal(cacheOwnerChanged(null, s), true);                  // bob logged out: a guest must not see bob's avatar
  assert.equal(cacheOwnerChanged(null, s), false);
});

await test('cacheOwnerChanged: an old cache from before accounts stays for a guest but is wiped for a new account', () => {
  assert.equal(cacheOwnerChanged(null, fakeStorage()), false);
  assert.equal(cacheOwnerChanged('ann', fakeStorage()), true);
});

console.log(`${passed} tests passed`);
