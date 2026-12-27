// Pale pink knitwear vs skin (run: node tests/skinVsGarment.test.mjs).
// The numbers are real medians measured on a worn-reference photo of a pink sweater (no photo is stored here).
import assert from 'node:assert/strict';
import { isSkinTone, sampleColors, medianOfColors, makeSkinCloserThanGarment, removeCuffSkin, peelOffColourRim, smoothOutline } from '../js/core/garmentImage.js';

const CHEST = [225, 197, 194], FACE = [211, 164, 139], HAND = [191, 144, 130];
const hueSkin = (r, g, b) => (r > b + 14) && (0.299 * r + 0.587 * g + 0.114 * b > 60) && !(r > 215 && g > 215 && b > 215) && isSkinTone(r, g, b);
const closer = makeSkinCloserThanGarment([FACE, HAND], CHEST);
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok -', name); }

test('the old hue rule alone mistakes every part of the pink sweater for skin (the bug)', () => {
  for (const c of [[219, 191, 187], [212, 182, 178], [201, 185, 178], [198, 170, 166], [222, 195, 192]]) {
    assert.ok(hueSkin(...c), `old rule should (wrongly) call ${c} skin`);
  }
});

test('the new rule keeps the sweater: body, ribbing, sleeves, cuffs, shaded parts', () => {
  for (const c of [[219, 191, 187], [212, 182, 178], [201, 185, 178], [198, 170, 166], [222, 195, 192], [233, 214, 208], [170, 142, 138]]) {
    assert.equal(closer(...c), false, `${c} is garment`);
  }
});

test('ribbing in shade (more saturated pink) stays garment: real shaded cuff / groove pixels', () => {
  for (const c of [[170, 132, 128], [130, 96, 92], [150, 112, 108], [190, 150, 146], [160, 128, 124]]) {
    assert.equal(closer(...c), false, `${c} is shaded garment`);
  }
});

test('the new rule still removes skin: face, neck, hand, in light and in shade', () => {
  for (const c of [[240, 192, 169], [222, 182, 156], [211, 164, 139], [191, 144, 130], [150, 110, 95]]) {
    assert.equal(closer(...c), true, `${c} is skin`);
  }
});

test('sampleColors respects the box, the alpha mask and the filter; medianOfColors needs enough samples', () => {
  const w = 4, h = 4, rgba = new Uint8ClampedArray(w * h * 4), alpha = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) { rgba.set([10 * i, 0, 0, 255], i * 4); alpha[i] = i === 5 ? 0 : 255; }
  const all = sampleColors(rgba, alpha, w, h, { x0: 0, x1: 3, y0: 0, y1: 3 }, () => true, 1);
  assert.equal(all.length, 15);                                   // pixel 5 is transparent
  assert.equal(sampleColors(rgba, alpha, w, h, { x0: 0, x1: 1, y0: 0, y1: 1 }, () => true, 1).length, 3);
  assert.equal(sampleColors(rgba, null, w, h, { x0: 0, x1: 3, y0: 0, y1: 3 }, (r) => r > 100, 1).length, 5);
  assert.equal(medianOfColors([[1, 2, 3]]), null);
  assert.deepEqual(medianOfColors(Array.from({ length: 9 }, (_, i) => [i, 2 * i, 3 * i])), [4, 8, 12]);
});

test('a "hand" sample that is really cuff colour does not turn the garment into skin', () => {
  // real case: finger landmarks landed on the cuffs, giving samples equal to the garment colour
  const polluted = makeSkinCloserThanGarment([[218, 172, 149], [214, 178, 178], [226, 200, 197], [183, 149, 146]], CHEST);
  for (const c of [[219, 191, 187], [201, 185, 178], [222, 195, 192]]) assert.equal(polluted(...c), false, `${c} is garment`);
  for (const c of [[240, 192, 169], [222, 182, 156], [218, 172, 149]]) assert.equal(polluted(...c), true, `${c} is skin`);
});

test('removeCuffSkin: a skin-like garment keeps its shaded cuff; the hand below the wrist still goes; nothing above the start point', () => {
  // vertical strip, 10 wide x 40 tall: rows 0-19 = shaded cuff (garment-like, darker), rows 20-39 = hand (skin colour)
  const w = 10, h = 40, rgba = new Uint8ClampedArray(w * h * 4), alpha = new Uint8Array(w * h).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba.set(y < 20 ? [183, 149, 146, 255] : [222, 182, 156, 255], (y * w + x) * 4);
  const segs = [[{ x: 5, y: 10 }, { x: 5, y: 39 }, 8]];
  const closerToSkin = makeSkinCloserThanGarment([FACE], CHEST);
  const plain = Uint8Array.from(alpha);
  removeCuffSkin(plain, rgba, w, h, segs, CHEST, 20);                                  // hue + distance only
  assert.ok(plain[12 * w + 5] === 0, 'without the skin-closer test the shaded cuff is wrongly removed (the bug)');
  const guarded = Uint8Array.from(alpha);
  removeCuffSkin(guarded, rgba, w, h, segs, CHEST, 20, closerToSkin, true);
  assert.ok(guarded[12 * w + 5] > 0, 'shaded cuff kept');
  assert.ok(guarded[30 * w + 5] === 0, 'hand removed');
  const clipped = Uint8Array.from(alpha);
  removeCuffSkin(clipped, rgba, w, h, [[{ x: 5, y: 25 }, { x: 5, y: 39 }, 8]], CHEST, 20, null, true);
  assert.ok(clipped[22 * w + 5] > 0, 'rows above the start point are not touched (clipStart)');
  assert.ok(clipped[30 * w + 5] === 0, 'rows below the start point are');
});

test('peelOffColourRim: off-colour / pale edge pixels go, shaded garment edge stays, black garments are skipped', () => {
  const w = 6, h = 6, mk = (edge) => { const rgba = new Uint8ClampedArray(w * h * 4), a = new Uint8Array(w * h).fill(255);
    for (let i = 0; i < w * h; i++) rgba.set([206, 175, 172, 255], i * 4);
    for (let x = 0; x < w; x++) { rgba.set([...edge, 255], (4 * w + x) * 4); a[5 * w + x] = 0; }   // row 4 = the edge, row 5 transparent
        return { rgba, a }; };
  const PINK = [206, 175, 172];
  let t = mk([123, 123, 114]); peelOffColourRim(t.a, t.rgba, w, h, PINK, 1);
  assert.equal(t.a[4 * w + 2], 0, 'grey (studio / mix) edge removed');
  t = mk([80, 120, 80]); peelOffColourRim(t.a, t.rgba, w, h, PINK, 1);
  assert.equal(t.a[4 * w + 2], 0, 'green edge removed');
  t = mk([146, 128, 116]); peelOffColourRim(t.a, t.rgba, w, h, PINK, 1);
  assert.ok(t.a[4 * w + 2] > 0, 'shaded pink edge kept');
  t = mk([40, 40, 40]); assert.equal(peelOffColourRim(t.a, t.rgba, w, h, [20, 20, 20], 1), 0, 'black garment: colour is noise, skipped');
});

test('smoothOutline: a thin spike sticking out is removed, a straight edge and a solid block are not', () => {
  const w = 20, h = 20, a = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < 10; x++) a[y * w + x] = 255;      // straight vertical edge at x = 10
  for (let x = 10; x <= 12; x++) a[10 * w + x] = 255;                              // a 1 px wide, 3 px long spike sticking out
  smoothOutline(a, w, h);
  assert.equal(a[10 * w + 12] + a[10 * w + 11], 0, 'spike removed');
  assert.ok(a[10 * w + 9] > 0 && a[5 * w + 9] > 0 && a[15 * w + 5] > 0, 'edge and body untouched');
});

console.log(`${passed} tests passed`);
