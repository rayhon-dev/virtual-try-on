// Node tests for js/core/fitMetrics.js (synthetic masks). Run: node tests/fitMetrics.test.mjs
import { sleeveFlare, sleeveFlareFromEdgePoints, sleeveTipY, neckCentre, hemY, silhouetteHalfWidthCm, armAxisX } from '../js/core/fitMetrics.js';

const W = 400, H = 600, PX = 5; // 5 px per cm
const mask = () => new Uint8Array(W * H);
const fillRect = (a, x0, y0, x1, y1) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) a[y * W + x] = 255; };

let failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('PASS: ' + name); } catch (e) { failed++; console.log('FAIL: ' + name + ' -> ' + e.message); }
};
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };

const sh = { x: 300, y: 100 }, el = { x: 300, y: 250 }, wr = { x: 300, y: 400 };

test('1. straight sleeve (parallel to the arm): flare ~ 0', () => {
  const a = mask(); fillRect(a, 285, 100, 315, 420);
  const r = sleeveFlare(a, W, H, sh, el, wr, PX, +1);
  ok(r && Math.abs(r.flare) < 0.5, 'flare=' + (r && r.flare));
  ok(Math.abs(r.dFirst - 3) < 0.5, 'outer edge should be ~3 cm from the axis, got ' + r.dFirst);
});

test('2. sleeve that widens toward the cuff: flare is clearly positive', () => {
  const a = mask();
  for (let y = 100; y <= 420; y++) { const half = Math.round(15 + 20 * Math.min(1, (y - 100) / 300)); for (let x = 300 - half; x <= 300 + half; x++) a[y * W + x] = 255; }
  const r = sleeveFlare(a, W, H, sh, el, wr, PX, +1);
  ok(r && r.flare > 2.0 && r.flare < 3.3, 'flare=' + (r && r.flare));
});

test('3. left-side sleeve (outward = -1) gives the same result as the mirrored right side', () => {
  const a = mask(); fillRect(a, 85, 100, 115, 420);
  const r = sleeveFlare(a, W, H, { x: 100, y: 100 }, { x: 100, y: 250 }, { x: 100, y: 400 }, PX, -1);
  ok(r && Math.abs(r.flare) < 0.5 && Math.abs(r.dFirst - 3) < 0.5, JSON.stringify(r));
});

test('4. no garment on the arm: null (no number is invented)', () => {
  ok(sleeveFlare(mask(), W, H, sh, el, wr, PX, +1) === null, 'expected null');
});

test('5. flare from edge points: parallel -> 0, spreading 4 cm -> 4', () => {
  ok(Math.abs(sleeveFlareFromEdgePoints([{ x: 315, y: 150 }, { x: 315, y: 380 }], sh, el, wr, PX, +1)) < 1e-6, 'parallel');
  const f = sleeveFlareFromEdgePoints([{ x: 315, y: 150 }, { x: 335, y: 380 }], sh, el, wr, PX, +1);
  ok(Math.abs(f - 4) < 1e-6, 'f=' + f);
});

test('6. collar opening: centred gap -> ~0, off-centre gap -> the offset in cm', () => {
  const centred = mask(); fillRect(centred, 150, 150, 250, 300);
  for (let y = 150; y <= 300; y++) for (let x = 190; x <= 210; x++) centred[y * W + x] = 0;
  const r1 = neckCentre(centred, W, H, 200, 150, PX);
  ok(r1 && r1.mode === 'gap' && r1.centreErrCm < 0.3, JSON.stringify(r1));
  ok(Math.abs(r1.widthCm - 4.2) < 0.5, 'opening width ~4.2 cm, got ' + r1.widthCm);
  const off = mask(); fillRect(off, 150, 150, 260, 300);
  for (let y = 150; y <= 300; y++) for (let x = 210; x <= 230; x++) off[y * W + x] = 0;
  const r2 = neckCentre(off, W, H, 200, 150, PX);
  ok(r2 && r2.mode === 'gap' && Math.abs(r2.centreErrCm - 4) < 0.5, JSON.stringify(r2));
});

test('7. closed collar (no gap): uses the top row centre', () => {
  const a = mask(); fillRect(a, 180, 140, 220, 300);
  const r = neckCentre(a, W, H, 200, 150, PX);
  ok(r && r.mode === 'top' && r.centreErrCm < 0.3, JSON.stringify(r));
});

test('8. hem, cuff tip and silhouette width', () => {
  const a = mask(); fillRect(a, 100, 100, 250, 500); fillRect(a, 285, 100, 315, 420);
  ok(hemY(a, W, H, 200, 150, PX) === 500, 'hem');
  ok(sleeveTipY(a, W, H, wr, PX) === 420, 'tip');
  ok(Math.abs(silhouetteHalfWidthCm(a, W, 200, PX) - ((315 - 100) / 2 / PX)) < 0.2, 'half width');
  ok(hemY(a, W, H, 175, 150, PX) === 500, 'hem uses the torso columns, not the sleeve');
});

test('9. arm axis interpolation', () => {
  ok(Math.abs(armAxisX({ x: 0, y: 0 }, { x: 10, y: 100 }, { x: 10, y: 200 }, 50) - 5) < 1e-9, 'upper arm');
  ok(armAxisX(sh, el, wr, 20) === null, 'outside the chain');
});

console.log(failed ? `${failed} test(s) FAILED` : 'All fitMetrics tests passed.');
process.exit(failed ? 1 : 0);
