// Node tests for js/core/bodyMeasure.js with synthetic bodies of known size. Run: node tests/bodyMeasure.test.mjs
import assert from 'node:assert/strict';
import { measureBody, validatePair, ellipseCircumference, maskContrast, maskFromFloat, CONFIG } from '../js/core/bodyMeasure.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok - ' + name); };

const W = 600, H = 1000, TOP = 50, FLOOR = 950;          // body 900 px = 180 cm -> 5 px per cm
const PX = 5;
// Profile: y (px) -> full width (cm). Points: shoulders y200, chest y266, waist y395, hip y530.
function profile(points) {
  return (y) => {
    if (y < TOP || y >= FLOOR) return 0;
    if (y < points[0][0]) return 20;                       // head / neck
    for (let i = 1; i < points.length; i++) {
      if (y <= points[i][0]) { const [y0, w0] = points[i - 1], [y1, w1] = points[i]; return w0 + (w1 - w0) * (y - y0) / (y1 - y0); }
    }
    return 16;                                             // legs
  };
}
function makeMask(widthCm, cx) {
  const data = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const w = widthCm(y) * PX;
    for (let x = Math.round(cx - w / 2); x < Math.round(cx + w / 2); x++) if (x >= 0 && x < W) data[y * W + x] = 1;
  }
  return { data, width: W, height: H };
}
function landmarks({ spanPx, cx = W / 2 }) {
  const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 1 }));
  const set = (i, x, y) => { lm[i] = { x: x / W, y: y / H, visibility: 1 }; };
  set(0, cx, 90);
  set(11, cx - spanPx / 2, 200); set(12, cx + spanPx / 2, 200);
  set(23, cx - spanPx / 4, 500); set(24, cx + spanPx / 4, 500);
  set(27, cx - 15, 940); set(28, cx + 15, 940);
  set(13, cx - 200, 350); set(14, cx + 200, 350); set(15, cx - 200, 500); set(16, cx + 200, 500);   // arms far from the body
  return lm;
}
// shoulders 200, chest 266, waist 395, hip 530 (levels of the default CONFIG with torso 300 px)
const frontWidth = profile([[200, 40], [266, 36], [395, 30], [530, 36], [560, 34]]);
const sideDepth = profile([[200, 20], [266, 22], [395, 19], [530, 22], [560, 21]]);
const frontView = () => ({ landmarks: landmarks({ spanPx: 150 }), mask: makeMask(frontWidth, 300) });   // 30 cm joint span
const sideView = () => ({ landmarks: landmarks({ spanPx: 15 }), mask: makeMask(sideDepth, 300) });
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

test('ellipse circumference: circle and a flat ellipse', () => {
  near(ellipseCircumference(20, 20), Math.PI * 20, 0.001, 'circle');
  near(ellipseCircumference(40, 20), 96.88, 0.05, 'ellipse 40x20');
});

test('a clean pair gives circumferences of the known ellipses (within 1.5 cm)', () => {
  const r = measureBody({ front: frontView(), side: sideView(), heightCm: 180 });
  assert.deepEqual(r.errors, []);
  near(r.measurements.chest, ellipseCircumference(36, 22), 1.5, 'chest');
  near(r.measurements.waist, ellipseCircumference(30, 19), 1.5, 'waist');
  near(r.measurements.hip, ellipseCircumference(36, 22), 1.5, 'hip');
  near(r.measurements.shoulder, 39, 0.6, 'shoulder (30 cm joint span x 1.3)');
});

test('confidence is never "high" while the coefficients are unverified, and a very wide body is "low"', () => {
  const r = measureBody({ front: frontView(), side: sideView(), heightCm: 180 });
  assert.ok(Object.values(r.confidence).every((c) => c !== 'high'));
  const wide = profile([[200, 40], [266, 90], [395, 30], [530, 36], [560, 34]]);   // arms merged at the chest
  CONFIG.eraseArms = false;   // (with the arm cut the arm bands would also slice this synthetic body)
  const r2 = measureBody({ front: { landmarks: landmarks({ spanPx: 150 }), mask: makeMask(wide, 300) }, side: sideView(), heightCm: 180 });
  CONFIG.eraseArms = true;
  assert.equal(r2.confidence.chest, 'low');
  assert.ok(r2.warnings.some((w) => /too wide/.test(w)));
});

test('the height is the ruler: the same pixels with a smaller stated height mean a smaller body', () => {
  const a = measureBody({ front: frontView(), side: sideView(), heightCm: 180 });
  const b = measureBody({ front: frontView(), side: sideView(), heightCm: 170 });
  assert.ok(b.measurements.chest < a.measurements.chest - 3);
});

test('both photos and a sensible height are required', () => {
  assert.ok(validatePair({ front: frontView(), side: null, heightCm: 180 }).errors.some((e) => /side photo is missing/.test(e)));
  assert.ok(validatePair({ front: null, side: sideView(), heightCm: 180 }).errors.some((e) => /front photo is missing/.test(e)));
  assert.ok(validatePair({ front: frontView(), side: sideView(), heightCm: 0 }).errors.some((e) => /height/.test(e)));
  assert.ok(measureBody({ front: frontView(), side: null, heightCm: 180 }).errors.length > 0);
});

test('the side photo must really be sideways, the front photo really frontal', () => {
  const notSide = { landmarks: landmarks({ spanPx: 150 }), mask: makeMask(sideDepth, 300) };
  assert.ok(validatePair({ front: frontView(), side: notSide, heightCm: 180 }).errors.some((e) => /turned fully sideways/.test(e)));
  const notFront = { landmarks: landmarks({ spanPx: 15 }), mask: makeMask(frontWidth, 300) };
  assert.ok(validatePair({ front: notFront, side: sideView(), heightCm: 180 }).errors.some((e) => /facing the camera/.test(e)));
});

test('whole body in frame: cut-off feet, hidden ankles and a person touching the edge are refused', () => {
  const lm = landmarks({ spanPx: 150 }); lm[27].visibility = 0.1;
  assert.ok(validatePair({ front: { landmarks: lm, mask: frontView().mask }, side: sideView(), heightCm: 180 }).errors.some((e) => /whole body/.test(e)));
  const tall = (y) => (y >= 0 && y < H ? 30 : 0);                           // body from row 0 to the last row
  const touching = { landmarks: landmarks({ spanPx: 150 }), mask: makeMask(tall, 300) };
  assert.ok(validatePair({ front: touching, side: sideView(), heightCm: 180 }).errors.some((e) => /touch the edge/.test(e)));
});

test('side view: the hidden far side (low visibility) is fine, but both ankles hidden is refused', () => {
  const lm = landmarks({ spanPx: 15 });
  lm[24].visibility = 0.1; lm[26 + 2].visibility = 0.1; lm[12].visibility = 0.1;        // right hip, right ankle, right shoulder hidden
  const ok = validatePair({ front: frontView(), side: { landmarks: lm, mask: makeMask(sideDepth, 300) }, heightCm: 180 });
  assert.ok(!ok.errors.some((e) => /whole body/.test(e)), ok.errors.join('|'));
  lm[27].visibility = 0.1;                                                              // both ankles now hidden
  assert.ok(validatePair({ front: frontView(), side: { landmarks: lm, mask: makeMask(sideDepth, 300) }, heightCm: 180 }).errors.some((e) => /whole body/.test(e)));
});

test('allowEdgeTouch turns the edge error into a warning', () => {
  const tall = (y) => (y >= 0 && y < H ? 30 : 0);
  const touching = { landmarks: landmarks({ spanPx: 150 }), mask: makeMask(tall, 300) };
  const r = validatePair({ front: touching, side: sideView(), heightCm: 180, allowEdgeTouch: true });
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.some((w) => /touch the edge/.test(w)));
});

test('arms hanging beside the torso are cut out of the front silhouette', () => {
  // torso 30 cm wide at the waist, an arm 6 cm wide on each side touching it (silhouette 42 cm)
  const withArms = (y) => frontWidth(y) + (y >= 200 && y <= 520 ? 12 : 0);
  const lm = landmarks({ spanPx: 150 });
  const armX = (30 + 6) / 2 * PX;           // arm centre: torso half width + half arm = 18 cm = 90 px from the centre
  const put = (i, dx, y) => { lm[i] = { x: (300 + dx) / W, y: y / H, visibility: 1 }; };
  put(13, -armX, 350); put(15, -armX, 500); put(14, armX, 350); put(16, armX, 500);
  const front = { landmarks: lm, mask: makeMask(withArms, 300) };
  const r = measureBody({ front, side: sideView(), heightCm: 180 });
  assert.deepEqual(r.errors, []);
  assert.ok(r.details.levels.waist.widthCm < 33, 'waist width without arms: ' + r.details.levels.waist.widthCm);
  CONFIG.eraseArms = false;
  const raw = measureBody({ front, side: sideView(), heightCm: 180 });
  CONFIG.eraseArms = true;
  assert.ok(raw.details.levels.waist.widthCm > 40, 'arms merged: ' + raw.details.levels.waist.widthCm);
  assert.ok(r.measurements.waist < raw.measurements.waist - 10);
});

test('tilted shoulders and a leaning body only warn', () => {
  const lm = landmarks({ spanPx: 150 }); lm[11].y = 0.2; lm[12].y = 0.23;
  const r = validatePair({ front: { landmarks: lm, mask: frontView().mask }, side: sideView(), heightCm: 180 });
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.some((w) => /not level/.test(w)));
  const lean = landmarks({ spanPx: 150, cx: 300 }); for (const i of [27, 28]) lean[i].x += 0.2;
  const r2 = validatePair({ front: { landmarks: lean, mask: frontView().mask }, side: sideView(), heightCm: 180 });
  assert.ok(r2.warnings.some((w) => /lean/.test(w)));
});

test('contrast check and the MediaPipe mask adapter', () => {
  const mask = { data: new Uint8Array([1, 1, 0, 0, 1, 1, 0, 0]), width: 4, height: 2 };
  const rgba = new Uint8ClampedArray(8 * 4);
  for (let i = 0; i < 8; i++) { const v = mask.data[i] ? 40 : 200; rgba.set([v, v, v, 255], i * 4); }
  assert.ok(maskContrast(rgba, { ...mask, width: 8, height: 1, data: mask.data }) > CONFIG.minContrast);
  assert.equal(maskContrast(new Uint8ClampedArray(16), { data: new Uint8Array(4).fill(1), width: 2, height: 2 }), 0);
  const m = maskFromFloat(new Float32Array([0.1, 0.6, 0.5, 0.49]), 2, 2);
  assert.deepEqual([...m.data], [0, 1, 1, 0]);
});

test('trained model path: needs weight and gender, then returns chest/waist/hip/shoulder from the silhouettes', () => {
  const base = { front: frontView(), side: sideView(), heightCm: 180 };
  assert.ok(measureBody({ ...base, weightKg: 0, gender: 'female' }).errors.some((e) => /weight/.test(e)));
  assert.ok(measureBody({ ...base, weightKg: 70 }).errors.some((e) => /gender/.test(e)));
  const r = measureBody({ ...base, weightKg: 70, gender: 'male' });
  assert.equal(r.errors.length, 0);
  for (const k of ['chest', 'waist', 'hip', 'shoulder']) assert.ok(r.measurements[k] > 30 && r.measurements[k] < 200, `${k}: ${r.measurements[k]}`);
  assert.ok(Object.values(r.confidence).every((c) => c !== 'high'));
  // heavier with the same silhouette -> not smaller (weight is used)
  const heavy = measureBody({ ...base, weightKg: 110, gender: 'male' });
  assert.notEqual(heavy.measurements.waist, r.measurements.waist);
});

console.log(`${passed} tests passed`);
