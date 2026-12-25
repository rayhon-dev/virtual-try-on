// Node tests for js/core/photoMeasure.js on a SYNTHETIC photo (known geometry). Run: node tests/photoMeasure.test.mjs
import { solveHomography, applyH, invertH, findA4Corners, rectify, garmentMask, suggestPoints, chestHemWarning, sleeveWarning, shoulderWarning, cutHood, measurementsFromPoints } from '../js/core/photoMeasure.js';

let failed = 0;
const test = (name, fn) => { try { fn(); console.log('PASS: ' + name); } catch (e) { failed++; console.log('FAIL: ' + name + ' -> ' + e.message); } };
const ok = (c, m) => { if (!c) throw new Error(m); };
const near = (a, b, tol, what) => ok(Math.abs(a - b) <= tol, `${what}: got ${a}, expected ${b} +-${tol}`);

// ----- a flat T-shirt on a dark floor next to an A4 sheet, seen by a slightly tilted camera -----------------------
// floor plane in mm. T-shirt: body 550 wide x 700 long, shoulders 460 apart, sleeves 220 long angled out and down.
const body = [[190, 0], [45, 25], [-135, 151], [-49, 274], [0, 250], [0, 700], [550, 700], [550, 250]];
const mirror = ([x, y]) => [550 - x, y];
const shirt = [...body, ...[[599, 274], [685, 151], [505, 25], [360, 0]].slice(0)];
// (right sleeve = mirror of the left one: cuff inner corner, cuff outer corner, shoulder point, neck right)
const TRUTH = { chest: 110, length: 70, shoulder: 46, hem: 110 };
const pts = {
  top: [275, 0], shL: [45, 25], shR: [505, 25], axL: [0, 250], axR: [550, 250], hemL: [0, 700], hemR: [550, 700],
};
const PAPER = { x0: 780, y0: 200, x1: 990, y1: 497 }; // portrait A4 on the floor, 95 mm right of the sleeve

function inPoly(poly, x, y) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function render(W, Hh, world4, img4) {
  const H = solveHomography(world4, img4), Hi = invertH(H);
  const data = new Uint8ClampedArray(W * Hh * 4);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const p = applyH(Hi, x, y);
    let c = [70, 60, 55];
    if (p.x >= PAPER.x0 && p.x <= PAPER.x1 && p.y >= PAPER.y0 && p.y <= PAPER.y1) c = [238, 238, 235];
    else if (inPoly(shirt, p.x, p.y)) c = [30, 40, 90];
    const o = (y * W + x) * 4; data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = 255;
  }
  return { data, width: W, height: Hh, H };
}

const world4 = [{ x: -300, y: -100 }, { x: 1100, y: -100 }, { x: 1100, y: 800 }, { x: -300, y: 800 }];
// square pixels like a real phone: 1400 x 900 mm -> 1050 x 675 px (0.75 px/mm both ways), tiny rotation, sheet keystone < 7%
const img4 = [{ x: 60, y: 40 }, { x: 1108, y: 50 }, { x: 1104, y: 714 }, { x: 64, y: 705 }];
const photo = render(1200, 900, world4, img4);

let det, rect, gm;
test('1. homography round trip', () => {
  const H = solveHomography(world4, img4);
  const p = applyH(H, 400, 300), q = applyH(invertH(H), p.x, p.y);
  near(q.x, 400, 1e-6, 'x'); near(q.y, 300, 1e-6, 'y');
});

test('2. finds the A4 sheet in the tilted photo', () => {
  det = findA4Corners(photo);
  ok(det, 'no paper found');
  const H = photo.H;
  const truth = [[PAPER.x0, PAPER.y0], [PAPER.x1, PAPER.y0], [PAPER.x1, PAPER.y1], [PAPER.x0, PAPER.y1]].map(([x, y]) => applyH(H, x, y));
  det.corners.forEach((c, i) => ok(Math.hypot(c.x - truth[i].x, c.y - truth[i].y) < 4, `corner ${i} off by ${Math.hypot(c.x - truth[i].x, c.y - truth[i].y).toFixed(1)} px`));
});

test('3. rectified picture has the right scale (paper = 210 x 297 mm)', () => {
  rect = rectify(photo, det.corners);
  ok(rect, 'rectify failed');
  near((rect.paper.x1 - rect.paper.x0) / rect.pxPerMm, 210, 0.5, 'paper width mm');
  near((rect.paper.y1 - rect.paper.y0) / rect.pxPerMm, 297, 0.5, 'paper height mm');
});

test('4. measuring the TRUE points gives the true centimetres (geometry is exact)', () => {
  const toRect = ([x, y]) => rect.toPx(x - PAPER.x0, y - PAPER.y0);
  const P = Object.fromEntries(Object.entries(pts).map(([k, v]) => [k, toRect(v)]));
  const m = measurementsFromPoints(P, rect.pxPerMm);
  near(m.chest, TRUTH.chest, 1, 'chest'); near(m.length, TRUTH.length, 1, 'length');
  near(m.shoulder, TRUTH.shoulder, 1, 'shoulder'); near(m.hem, TRUTH.hem, 1, 'hem');
});

test('5. garment mask finds the shirt and not the paper', () => {
  gm = garmentMask(rect);
  ok(gm, 'no garment');
  const shirtMm2 = rect.pxPerMm ** -2 * gm.area;
  // true area of the polygon (shoelace)
  let a = 0; for (let i = 0; i < shirt.length; i++) { const [x1, y1] = shirt[i], [x2, y2] = shirt[(i + 1) % shirt.length]; a += x1 * y2 - x2 * y1; }
  a = Math.abs(a) / 2;
  ok(Math.abs(shirtMm2 - a) / a < 0.06, `area ${Math.round(shirtMm2)} vs ${Math.round(a)} mm2`);
  const c = rect.toPx(PAPER.x0 - PAPER.x0 + 100, 100); // a point inside the paper
  ok(!gm.mask[Math.round(c.y) * gm.width + Math.round(c.x)], 'paper counted as garment');
});

test('6. suggested points are close enough to start from (chest/length within 4 cm)', () => {
  const s = suggestPoints(gm, { sleeve: 'long' });
  ok(s, 'no suggestion');
  const m = measurementsFromPoints(s, rect.pxPerMm);
  near(m.length, TRUTH.length, 3, 'length'); near(m.hem, TRUTH.hem, 4, 'hem');
  ok(m.chest > 85 && m.chest < 135, 'chest ' + m.chest);
  ok(s.cuffL, 'no cuff point');
});

test('7. no paper -> null', () => {
  const blank = { data: new Uint8ClampedArray(300 * 200 * 4).fill(60), width: 300, height: 200 };
  ok(findA4Corners(blank) === null, 'should be null');
});

test('8. sheet touching a light garment (cuff next to the paper edge) is still found', () => {
  const W = 1000, H = 700, data = new Uint8ClampedArray(W * H * 4);
  const fill = (x0, y0, x1, y1, [r, g, b]) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * W + x) * 4; data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255; }
  };
  fill(0, 0, W, H, [30, 35, 45]);              // dark fur
  fill(0, 50, 600, 650, [215, 205, 185]);      // big light garment (more than a third of the picture)
  fill(600, 400, 625, 430, [215, 205, 185]);   // a cuff reaching the paper
  fill(620, 300, 850, 625, [235, 235, 245]);   // the paper, its left edge touches the cuff (30 px contact)
  const r = findA4Corners({ data, width: W, height: H });
  ok(r, 'paper not found when it touches the garment');
  const want = [{ x: 620, y: 300 }, { x: 850, y: 300 }, { x: 850, y: 625 }, { x: 620, y: 625 }];
  r.corners.forEach((c, i) => near(Math.hypot(c.x - want[i].x, c.y - want[i].y), 0, 6, 'corner ' + i + ' distance (px)'));
});

test('9. strongly tilted photo keeps the full perspective model and is still measured right', () => {
  const tilt = [{ x: 250, y: 60 }, { x: 950, y: 70 }, { x: 1150, y: 760 }, { x: 50, y: 750 }]; // phone strongly tilted: far edge 700 px, near edge 1100 px
  const ph = render(1200, 900, world4, tilt);
  const d9 = findA4Corners(ph);
  ok(d9, 'no paper in the tilted photo');
  const r9 = rectify(ph, d9.corners);
  ok(r9.model === 'perspective', 'model should be perspective, got ' + r9.model);
  const g9 = garmentMask(r9);
  const s9 = suggestPoints(g9, { sleeve: 'long' });
  const m9 = measurementsFromPoints(s9, r9.pxPerMm);
  near(m9.length, TRUTH.length, 4, 'length'); near(m9.hem, TRUTH.hem, 6, 'hem');
});

test('10. a near top-down photo uses the similarity model', () => {
  ok(rect.model === 'similarity', 'model ' + rect.model);
});

test('11. armpit points sit on the body edges, not on the sleeve ends', () => {
  const s = suggestPoints(gm, { sleeve: 'long', armpitOut: 0 });
  const L = rect.toMm(s.axL.x, s.axL.y), R = rect.toMm(s.axR.x, s.axR.y); // mm relative to the sheet's corner
  // the synthetic T-shirt body spans world x = 0..550 mm, the sheet's corner is at world x = PAPER.x0
  near(L.x, 0 - PAPER.x0, 25, 'left armpit x (mm)'); near(R.x, 550 - PAPER.x0, 25, 'right armpit x (mm)');
  // default: pushed outwards by ~6 % of the chest width (550 mm -> about 33 mm each side)
  const d = suggestPoints(gm, { sleeve: 'long' });
  const dl = rect.toMm(d.axL.x, d.axL.y), dr = rect.toMm(d.axR.x, d.axR.y);
  near(L.x - dl.x, 33, 10, 'default left armpit shift (mm)'); near(dr.x - R.x, 33, 10, 'default right armpit shift (mm)');
});

test('15. neck point of the length lies between the collar tip and the shoulder line; sleeveWarning', () => {
  const W = 600, Hh = 500, mask = new Uint8Array(W * Hh);
  for (let y = 100; y < 450; y++) for (let x = 200; x < 400; x++) mask[y * W + x] = 1; // body, shoulder line at y=100
  for (let y = 70; y < 100; y++) for (let x = 275; x < 325; x++) mask[y * W + x] = 1; // collar standing 30 px above it
  const s = suggestPoints({ mask, width: W, height: Hh }, { sleeve: 'none' });
  ok(s, 'no points');
  ok(s.top.y > 75 && s.top.y < 95, `neck point should lie between the collar tip (y=70) and the shoulder line (y=100), got ${s.top.y}`);
  ok(sleeveWarning({ sleeve: 51, length: 73.5 }, 'long') !== '', 'short long-sleeve must warn');
  ok(sleeveWarning({ sleeve: 58, length: 73.5 }, 'long') === '', 'normal sleeve must not warn');
  ok(sleeveWarning({ sleeve: 14, length: 50 }, 'short') === '', 'short sleeve never warns');
});

test('12. a bright label with print on it (sticker, QR code) is not taken for the sheet', () => {
  const W = 600, Hh = 450;
  const make = (busy, rw, rh) => {
    const data = new Uint8ClampedArray(W * Hh * 4);
    for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      let v = 70 + ((x * 7 + y * 13) % 9); // dark floor with a little texture
      if (x >= 150 && x < 150 + rw && y >= 100 && y < 100 + rh) {
        v = 235;
        if (busy && (y - 100) % 26 < 3 && x > 150 + 14 && x < 150 + rw - 14) v = 40; // print: lines of text, the blob stays one piece but has holes
      }
      data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
    }
    return { data, width: W, height: Hh };
  };
  ok(findA4Corners(make(false, 212, 150)), 'a clean 1.41 sheet should be found');
  ok(findA4Corners(make(true, 212, 150)) === null, 'a printed label must be rejected');
  ok(findA4Corners(make(false, 160, 150)) === null, 'a nearly square white thing must be rejected (aspect 1.07)');
});

test('13. category "outer": the armpit is the tip of the floor wedge between sleeve and body', () => {
  const W = 600, Hh = 500, mask = new Uint8Array(W * Hh);
  const body = [[200, 100], [400, 100], [400, 450], [200, 450]];
  const sleeveL = [[200, 110], [40, 280], [70, 305], [200, 170]]; // its inner edge meets the body at (200,170)
  const sleeveR = sleeveL.map(([x, y]) => [600 - x, y]);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) if (inPoly(body, x, y) || inPoly(sleeveL, x, y) || inPoly(sleeveR, x, y)) mask[y * W + x] = 1;
  const s = suggestPoints({ mask, width: W, height: Hh }, { sleeve: 'long', category: 'outer' });
  ok(s, 'no points');
  near(s.axL.x, 200, 6, 'left armpit x'); near(s.axL.y, 172, 14, 'left armpit y');
  near(s.axR.x, 400, 6, 'right armpit x'); near(s.axR.y, 172, 14, 'right armpit y');
});

test('14. chestHemWarning: warns when the chest is far narrower/wider than the hem, silent otherwise', () => {
  ok(chestHemWarning({ chest: 95, hem: 108 }) !== '', 'narrow chest (12%) must warn');
  ok(chestHemWarning({ chest: 134, hem: 108 }) !== '', 'wide chest (24%) must warn');
  ok(chestHemWarning({ chest: 100, hem: 108 }) === '', 'normal ratio must not warn');
  ok(chestHemWarning({ chest: 0, hem: 108 }) === '' && chestHemWarning(null) === '', 'missing values must not warn');
});

test('16. cutHood removes a hood above the shoulders and leaves a plain garment alone', () => {
  const W = 600, Hh = 500;
  const make = (hood) => {
    const mask = new Uint8Array(W * Hh);
    for (let y = 130; y < 450; y++) for (let x = 100; x < 500; x++) mask[y * W + x] = 1; // body + sleeves, widest at the top
    if (hood) {
      for (let y = 40; y < 100; y++) for (let x = 250 - Math.round((y - 40) * 0.8); x < 350 + Math.round((y - 40) * 0.8); x++) mask[y * W + x] = 1; // hood, widening
      for (let y = 100; y < 130; y++) for (let x = 262; x < 338; x++) mask[y * W + x] = 1; // narrow neck
    }
    return { mask, width: W, height: Hh };
  };
  const rowsAbove = (gm) => { for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) if (gm.mask[y * W + x]) return y; return -1; };
  ok(rowsAbove(cutHood(make(true))) >= 95, `hood must be cut off, first row ${rowsAbove(cutHood(make(true)))}`);
  ok(rowsAbove(cutHood(make(false))) === 130, 'a garment without a hood is unchanged');
});

test('17. shoulderWarning: silent for the six measured garments, warns for the sweater/hoodie failures', () => {
  const tape = [[40, 90], [45, 113], [42, 107], [40.75, 110], [37, 99], [38, 90]];
  for (const [sh, ch] of tape) ok(shoulderWarning({ shoulder: sh, chest: ch }) === '', `tape ${sh}/${ch} must not warn`);
  ok(shoulderWarning({ shoulder: 25.5, chest: 86.5 }) !== '', 'neckband shoulder (29%) must warn');
  ok(shoulderWarning({ shoulder: 60, chest: 110 }) !== '', 'too wide shoulder (55%) must warn');
});

console.log(failed ? `${failed} test(s) FAILED` : 'All photoMeasure tests passed.');
process.exit(failed ? 1 : 0);
