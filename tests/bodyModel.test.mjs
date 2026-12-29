// Run: node tests/bodyModel.test.mjs
// Checks that the browser code (js/core/bodyModel.js) gives the same numbers as the Python training code
// (tools/bodym/extract.py + fit.py) on real BodyM silhouettes. The fixture is made by tools/bodym/make_fixture.py
// into data/bodym/ (not in git): without it the BodyM tests are skipped.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { rowProfile, predictFromProfiles, modelTestError } from '../js/core/bodyModel.js';

let passed = 0, skipped = 0;
function test(name, fn) { try { fn(); passed++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n   ', e.message); process.exitCode = 1; } }

const FIXTURE = new URL('../data/bodym/js_fixture.json', import.meta.url);
const unpack = ({ w, h, bits }) => {
  const bytes = Buffer.from(bits, 'base64');
  const data = new Uint8Array(w * h);
  for (let i = 0; i < data.length; i++) data[i] = (bytes[i >> 3] >> (7 - (i & 7))) & 1;
  return { data, width: w, height: h };
};

if (existsSync(FIXTURE)) {
  for (const [i, c] of JSON.parse(readFileSync(FIXTURE, 'utf8')).entries()) {
    const widths = rowProfile(unpack(c.masks.front), c.height, { avgRows: 2 });
    const depths = rowProfile(unpack(c.masks.side), c.height, { avgRows: 2 });
    test(`case ${i} (${c.gender}): widths and depths equal Python (<= 0.05 cm)`, () => {
      c.W.forEach((v, k) => assert.ok(Math.abs(widths[k] - v) < 0.05, `W[${k}] ${widths[k]} vs ${v}`));
      c.D.forEach((v, k) => assert.ok(Math.abs(depths[k] - v) < 0.05, `D[${k}] ${depths[k]} vs ${v}`));
    });
    test(`case ${i} (${c.gender}): predictions equal Python (<= 0.05 cm)`, () => {
      const p = predictFromProfiles({ gender: c.gender, heightCm: c.height, weightKg: c.weight, widths, depths });
      for (const [key, target] of [['chest', 'chest'], ['waist', 'waist'], ['hip', 'hip'], ['shoulder', 'shoulder-breadth']]) {
        assert.ok(Math.abs(p[key] - c.pred[target]) < 0.05, `${key}: ${p[key]} vs ${c.pred[target]}`);
      }
    });
  }
} else { skipped++; console.log('skip BodyM comparison (no data/bodym/js_fixture.json)'); }

test('unknown gender is an error, not a guess', () => {
  assert.throws(() => predictFromProfiles({ gender: 'other', heightCm: 170, weightKg: 60, widths: [], depths: [] }), /gender/);
});
test('typical test errors are published for both genders', () => {
  for (const g of ['female', 'male']) { const e = modelTestError(g); assert.ok(e.chest > 0 && e.chest < 6 && e.hip > 0 && e.hip < 6); }
});
test('empty mask gives no profile', () => {
  assert.equal(rowProfile({ data: new Uint8Array(100), width: 10, height: 10 }, 170), null);
});

console.log(`\n${passed} passed${skipped ? `, ${skipped} skipped` : ''}`);
