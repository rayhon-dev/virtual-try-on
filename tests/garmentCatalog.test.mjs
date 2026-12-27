// Tests of js/core/garmentCatalog.js + api.js with a fake fetch (run: node tests/garmentCatalog.test.mjs).
import assert from 'node:assert/strict';

const calls = [];
let nextResponse;
globalThis.document = { cookie: 'csrftoken=tok123' };
globalThis.fetch = async (url, options = {}) => {
  calls.push({ url, ...options });
  const { status = 200, body = null } = nextResponse(url, options);
  return { ok: status >= 200 && status < 300, status, json: async () => body };
};
const reply = (status, body) => () => ({ status, body });

const { listCustomGarments, getCustomGarment, saveCustomGarment, deleteCustomGarment } = await import('../js/core/garmentCatalog.js');

let passed = 0;
async function test(name, fn) { calls.length = 0; await fn(); passed++; console.log('ok -', name); }

await test('list reads /api/garments/ with the session cookie', async () => {
  nextResponse = reply(200, [{ id: 'a', image: '/media/a.png' }]);
  const list = await listCustomGarments();
  assert.deepEqual(list, [{ id: 'a', image: '/media/a.png' }]);
  assert.equal(calls[0].url, '/api/garments/');
  assert.equal(calls[0].credentials, 'same-origin');
});

await test('get returns null for 404 but throws for other errors', async () => {
  nextResponse = reply(404, { detail: 'Not found.' });
  assert.equal(await getCustomGarment('x'), null);
  nextResponse = reply(500, null);
  await assert.rejects(() => getCustomGarment('x'), /HTTP 500/);
});

await test('save PUTs multipart with the record, the picture and the CSRF header; never sends the image URL', async () => {
  nextResponse = reply(200, { id: 'my-coat' });
  await saveCustomGarment({ id: 'my-coat', name: 'Coat', image: '/media/old.png', sizes: { M: { chest: 100 } } }, new Blob(['png'], { type: 'image/png' }));
  const c = calls[0];
  assert.equal(c.url, '/api/garments/my-coat/');
  assert.equal(c.method, 'PUT');
  assert.equal(c.headers['X-CSRFToken'], 'tok123');
  assert.ok(c.body instanceof FormData);
  const record = JSON.parse(c.body.get('record'));
  assert.equal(record.name, 'Coat');
  assert.equal('image' in record, false);
  assert.ok(c.body.get('image'));
});

await test('save without a new picture sends no image part (server keeps the old one)', async () => {
  nextResponse = reply(200, {});
  await saveCustomGarment({ id: 'c', name: 'C' });
  assert.equal(calls[0].body.get('image'), null);
});

await test('save needs an id; errors from the server are readable', async () => {
  await assert.rejects(() => saveCustomGarment({ name: 'no id' }), /id/);
  nextResponse = reply(403, { detail: 'You do not have permission to perform this action.' });
  await assert.rejects(() => saveCustomGarment({ id: 'c', name: 'C' }), /permission/);
  nextResponse = reply(400, { record: ['"name" is required.'] });
  await assert.rejects(() => saveCustomGarment({ id: 'c', name: '' }), /record: "name" is required/);
});

await test('delete sends DELETE with the CSRF header; ids are URL-encoded', async () => {
  nextResponse = reply(204, null);
  await deleteCustomGarment('a b');
  assert.equal(calls[0].url, '/api/garments/a%20b/');
  assert.equal(calls[0].method, 'DELETE');
  assert.equal(calls[0].headers['X-CSRFToken'], 'tok123');
});

await test('a missing CSRF cookie is fetched first from /api/me/', async () => {
  document.cookie = '';
  nextResponse = (url) => { if (url === '/api/me/') document.cookie = 'csrftoken=fresh'; return { status: 204, body: null }; };
  await deleteCustomGarment('z');
  assert.equal(calls[0].url, '/api/me/');
  assert.equal(calls[1].headers['X-CSRFToken'], 'fresh');
});

console.log(`${passed} tests passed`);
