// Run: node tests/chartCalibration.test.mjs
import assert from 'node:assert/strict';
import { photoLengthCm, collarRiseCm, calibrateChartToPhoto, hemRowFromAlpha, collarTopRiseFromAlpha } from '../js/core/chartCalibration.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

// mannequin: shoulders y=300, hips y=576 -> torso 276 px = 46 cm -> 6 px/cm. Collar y=240 (10 cm above the shoulder joints), hem y=600.
const garment = (extra = {}) => ({
  mannequinTorsoCm: 46, refSize: 'M',
  refPose: { l11: { x: 520, y: 300 }, l12: { x: 340, y: 300 }, l23: { x: 480, y: 576 }, l24: { x: 380, y: 576 } },
  anchors: { collarL: [390, 240], collarR: [470, 240], hemL: [330, 600], hemR: [530, 600] },
  sizes: { S: { length: 56, chest: 100 }, M: { length: 58, chest: 106 }, L: { length: 60, chest: 112 } },
  ...extra,
});

test('photo length: collar -> hem at the mannequin scale', () => assert.equal(photoLengthCm(garment()), 60));   // 360 px / 6
test('collar rise above the shoulder joints', () => assert.equal(collarRiseCm(garment()), 10));
test('reference size gets the photo length, other sizes keep their difference to it', () => {
  const g = calibrateChartToPhoto(garment(), 'M');
  assert.equal(g.sizes.M.length, 60); assert.equal(g.sizes.S.length, 58); assert.equal(g.sizes.L.length, 62);
  assert.deepEqual({ ...g.chartCalibration, photoShoulderCm: undefined, collarTopRise: undefined }, { ref: 'M', from: 58, to: 60, photoShoulderCm: undefined, collarTopRise: undefined });
  assert.equal(g.sizes.M.chest, 106);                       // only the length is touched
});
test('the input garment is not changed', () => {
  const g = garment(); calibrateChartToPhoto(g, 'M');
  assert.equal(g.sizes.M.length, 58);
});
test('implausible photo length or missing data: unchanged, with a reason', () => {
  const bad = garment({ anchors: { collarL: [390, 240], collarR: [470, 240], hemL: [330, 300], hemR: [530, 300] } });   // 10 cm: not a garment
  assert.ok(calibrateChartToPhoto(bad, 'M').chartCalibration.skipped);
  assert.equal(calibrateChartToPhoto(bad, 'M').sizes.M.length, 58);
  const noAnchors = garment({ anchors: undefined });
  assert.ok(calibrateChartToPhoto(noAnchors, 'M').chartCalibration.skipped);
  assert.equal(photoLengthCm({}), null);
});
test('a size without a length stays without one; an unknown reference size falls back to the first size', () => {
  const g = calibrateChartToPhoto(garment({ sizes: { M: { chest: 100 }, L: { length: 60, chest: 110 } } }), 'M');
  assert.ok(g.chartCalibration.skipped);                    // reference has no length
  const h = calibrateChartToPhoto(garment(), 'FREE');
  assert.equal(h.chartCalibration.ref, 'S');
});
test('real hem from the image alpha wins over wrong hem anchors (anchors sat on the cuffs)', () => {
  const W = 864, H = 700, alpha = new Uint8Array(W * H);
  for (let y = 240; y <= 560; y++) for (let x = 360; x <= 500; x++) alpha[y * W + x] = 255;   // garment body ends at y=560
  for (let y = 300; y <= 620; y++) for (let x = 300; x <= 330; x++) alpha[y * W + x] = 255;   // a sleeve reaching y=620 (not in the centre)
  const g = garment();
  assert.equal(hemRowFromAlpha(alpha, W, H, g), 560);
  const c = calibrateChartToPhoto(g, 'M', 560);
  assert.equal(c.sizes.M.length, 53.5);                     // (560-240)/6 = 53.33 -> 53.5
  assert.equal(hemRowFromAlpha(new Uint8Array(W * H), W, H, g), null);
});
test('real collar top is read from the image (centre columns), not from the anchors', () => {
  const W = 864, H = 700, alpha = new Uint8Array(W * H);
  for (let y = 252; y <= 560; y++) for (let x = 360; x <= 500; x++) alpha[y * W + x] = 255;   // collar top at y=252, shoulder joints at y=300 -> 8 cm at 6 px/cm
  for (let y = 100; y <= 120; y++) for (let x = 100; x <= 120; x++) alpha[y * W + x] = 255;   // something far from the centre must be ignored
  assert.equal(collarTopRiseFromAlpha(alpha, W, H, garment()), 8);
  assert.equal(collarTopRiseFromAlpha(new Uint8Array(W * H), W, H, garment()), null);
});
console.log(`${passed} tests passed`);
