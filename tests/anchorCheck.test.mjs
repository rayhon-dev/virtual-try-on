// Node tests for js/core/anchorCheck.js. Run: node tests/anchorCheck.test.mjs
import { checkAnchors } from '../js/core/anchorCheck.js';
// mannequin: shoulder joints at x 400/600, y 300 (S=200); hips at y 800 (T=500); wrists at y 740
const rp = { l12: { x: 400, y: 300 }, l11: { x: 600, y: 300 }, l14: { x: 380, y: 520 }, l13: { x: 620, y: 520 }, l16: { x: 370, y: 740 }, l15: { x: 630, y: 740 }, l24: { x: 440, y: 800 }, l23: { x: 560, y: 800 } };
const good = {
  collarL: [470, 250], collarR: [530, 250], shoulderL: [370, 305], shoulderR: [630, 305],
  armpitL: [420, 470], armpitR: [580, 470], hemL: [410, 900], hemR: [590, 900],
  cuffOuterL: [350, 760], cuffInnerL: [395, 760], cuffOuterR: [650, 760], cuffInnerR: [605, 760],
};
let failed = 0;
const test = (name, fn) => { try { fn(); console.log('PASS: ' + name); } catch (e) { failed++; console.log('FAIL: ' + name + ' -> ' + e.message); } };
const ok = (c, m) => { if (!c) throw new Error(m); };

test('1. correct anchors are left untouched', () => {
  const r = checkAnchors(good, rp, 'long');
  ok(r.repaired.length === 0, 'repaired: ' + r.repaired.join(', '));
  ok(r.anchors.shoulderL[0] === 370 && r.anchors.hemR[1] === 900, 'values changed');
});
test('2. a collar far below the neck is repaired', () => {
  const r = checkAnchors({ ...good, collarL: [470, 700] }, rp, 'long');
  ok(r.repaired.some((s) => s.startsWith('collarL')), r.repaired.join(', '));
  ok(Math.abs(r.anchors.collarL[1] - 250) < 20, 'collarL y ' + r.anchors.collarL[1]);
});
test('3. a shoulder anchor placed on the wrong side is repaired', () => {
  const r = checkAnchors({ ...good, shoulderR: [450, 305] }, rp, 'long');
  ok(r.repaired.some((s) => s.startsWith('shoulderR')), r.repaired.join(', '));
  ok(r.anchors.shoulderR[0] > 600, 'shoulderR x ' + r.anchors.shoulderR[0]);
});
test('4. missing anchors are filled from the joints', () => {
  const { hemL, hemR, ...partial } = good;
  const r = checkAnchors(partial, rp, 'long');
  ok(r.anchors.hemL && r.anchors.hemR && r.anchors.hemL[0] < 500 && r.anchors.hemR[0] > 500, 'hem not filled');
  ok(r.repaired.length >= 2, 'expected 2 repairs');
});
test('5. a cuff far from the wrist, and a swapped outer/inner cuff, are repaired', () => {
  const far = checkAnchors({ ...good, cuffOuterL: [350, 300], cuffInnerL: [395, 300] }, rp, 'long');
  ok(far.anchors.cuffOuterL[1] > 700, 'cuff not moved to the wrist');
  const swapped = checkAnchors({ ...good, cuffOuterL: [395, 760], cuffInnerL: [350, 760] }, rp, 'long');
  ok(swapped.anchors.cuffOuterL[0] === 350 && swapped.anchors.cuffInnerL[0] === 395, 'values swapped, not replaced');
});
test('6. left/right height mismatch is repaired', () => {
  const r = checkAnchors({ ...good, armpitR: [580, 330] }, rp, 'long');
  ok(Math.abs(r.anchors.armpitL[1] - r.anchors.armpitR[1]) < 0.22 * 500, 'still mismatched');
});
test('8. a pair on the wrong sides is swapped and keeps its positions', () => {
  const r = checkAnchors({ ...good, hemL: [590, 900], hemR: [410, 900] }, rp, 'long');
  ok(r.anchors.hemL[0] === 410 && r.anchors.hemR[0] === 590, JSON.stringify([r.anchors.hemL, r.anchors.hemR]));
  ok(r.repaired.some((x) => x.includes('swapped sides')), 'not reported');
});
test('7. short sleeves: cuff anchors are not required or checked', () => {
  const { cuffOuterL, cuffInnerL, cuffOuterR, cuffInnerR, ...noCuffs } = good;
  const r = checkAnchors(noCuffs, rp, 'short');
  ok(r.repaired.length === 0, r.repaired.join(', '));
});
console.log(failed ? `${failed} test(s) FAILED` : 'All anchorCheck tests passed.');
process.exit(failed ? 1 : 0);
