// Node tests for js/core/cameraGuide.js. Run: node tests/cameraGuide.test.mjs
import { analyzeSheet, keystoneOf, sheetSizeOf, makeSteadyCounter } from '../js/core/cameraGuide.js';

let failed = 0;
const ok = (c, m) => { if (!c) { failed++; console.log('FAIL: ' + m); } };
const test = (name, fn) => { const before = failed; try { fn(); } catch (e) { failed++; console.log('FAIL (threw): ' + name + ' ' + e.message); } console.log((failed === before ? 'PASS' : 'FAIL') + ': ' + name); };

// frame 1080 x 1920 (portrait phone); the sheet is 210 x 297 so for a long side of L pixels the short side is 0.707 L
const sheet = (cx, cy, L, { topScale = 1 } = {}) => {
  const hw = (L * 0.707) / 2, hh = L / 2;
  const t = hw * topScale; // top edge scaled = the top is closer to the camera (tilt)
  return [{ x: cx - t, y: cy - hh }, { x: cx + t, y: cy - hh }, { x: cx + hw, y: cy + hh }, { x: cx - hw, y: cy + hh }];
};
const W = 1080, H = 1920;

test('1. no sheet found: asks to show it', () => {
  const r = analyzeSheet(null, W, H);
  ok(!r.ok && /A4/.test(r.message), r.message);
});
test('2. a straight sheet of a good size is accepted', () => {
  const r = analyzeSheet(sheet(300, 1300, 420), W, H);
  ok(r.ok && r.level === 'good', JSON.stringify(r));
});
test('3. a small sheet = too far, a huge one = too close', () => {
  const far = analyzeSheet(sheet(300, 1300, 150), W, H), near = analyzeSheet(sheet(500, 900, 700), W, H);
  ok(!far.ok && /Too far/.test(far.message), 'far: ' + far.message);
  ok(!near.ok && /Too close/.test(near.message), 'near: ' + near.message);
});
test('4. a tilted phone (trapezoid sheet) is refused, a small tilt is not', () => {
  const tilted = analyzeSheet(sheet(300, 1300, 420, { topScale: 1.12 }), W, H);
  const slight = analyzeSheet(sheet(300, 1300, 420, { topScale: 1.02 }), W, H);
  ok(!tilted.ok && /tilted/.test(tilted.message), 'tilted: ' + tilted.message);
  ok(slight.ok, 'slight: ' + slight.message);
  ok(Math.abs(keystoneOf(sheet(300, 1300, 420, { topScale: 1.12 })) - 0.12) < 0.001, 'keystone value');
});
test('5. a sheet cut off at the frame edge is refused', () => {
  const r = analyzeSheet(sheet(120, 1300, 420), W, H); // left edge goes to x < 0.02 W
  ok(!r.ok && /edge/.test(r.message), r.message);
});
test('6. size cue is the long side over the short side of the frame (works for a landscape frame too)', () => {
  const s = sheetSizeOf(sheet(300, 700, 420), W, H), l = sheetSizeOf(sheet(300, 700, 420), H, W);
  ok(Math.abs(s - 420 / 1080) < 0.001 && Math.abs(l - 420 / 1080) < 0.001, s + ' ' + l);
});
test('7. steady counter fires after 5 good frames in a row, one bad frame resets it', () => {
  const c = makeSteadyCounter(5);
  let fired = 0;
  for (const v of [1, 1, 1, 1, 0, 1, 1, 1, 1]) fired += c.push(!!v) ? 1 : 0;
  ok(fired === 0, 'fired too early ' + fired);
  ok(c.push(true) === true, 'should fire on the 5th in a row');
  ok(c.push(true) === false, 'counter restarts after firing');
});

console.log(failed ? `${failed} test(s) FAILED` : 'All cameraGuide tests passed.');
process.exit(failed ? 1 : 0);
