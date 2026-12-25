// Live guidance for taking the measuring photo with the camera. Pure functions (no DOM), so they can be tested in Node.
//
// Input: the 4 corners of the A4 sheet found in a camera frame (ordered TL, TR, BR, BL as seen in the picture, or null)
// and the frame size. Output: what to tell the person holding the phone.
//
// The three things that change the measurements from photo to photo are checked:
//   1. is the sheet there and fully visible,
//   2. distance: how big the sheet looks (too small = too far, too big = the garment will not fit),
//   3. tilt: if the phone is not pointing straight down, the sheet looks like a trapezoid (opposite sides unequal).

export const GUIDE = {
  minSize: 0.17, // sheet's long side / the frame's short side: below this the phone is too far away
  maxSize: 0.50, // above this it is too close (a garment would not fit in the picture)
  maxKeystone: 0.05, // opposite sides of the sheet may differ by 5 % at most (a few degrees of tilt)
  edgeMargin: 0.02, // a corner closer than 2 % of the frame to the edge counts as "cut off"
};

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** How much the sheet looks like a trapezoid: 0 = perfect rectangle (phone straight above), 0.1 = 10 % difference. */
export function keystoneOf(c) {
  const top = dist(c[0], c[1]), bottom = dist(c[3], c[2]), left = dist(c[0], c[3]), right = dist(c[1], c[2]);
  return Math.max(Math.abs(top / bottom - 1), Math.abs(left / right - 1));
}

/** Sheet's long side divided by the frame's short side (the distance cue). */
export function sheetSizeOf(c, frameW, frameH) {
  const a = (dist(c[0], c[1]) + dist(c[3], c[2])) / 2, b = (dist(c[0], c[3]) + dist(c[1], c[2])) / 2;
  return Math.max(a, b) / Math.min(frameW, frameH);
}

/**
 * @returns {{ ok: boolean, level: 'bad'|'good', message: string, keystone: number|null, size: number|null }}
 */
export function analyzeSheet(corners, frameW, frameH) {
  if (!corners || corners.length !== 4) {
    return { ok: false, level: 'bad', message: 'Show the white A4 sheet: all 4 corners must be visible.', keystone: null, size: null };
  }
  const mx = GUIDE.edgeMargin * frameW, my = GUIDE.edgeMargin * frameH;
  const cut = corners.some((p) => p.x < mx || p.y < my || p.x > frameW - mx || p.y > frameH - my);
  const keystone = keystoneOf(corners), size = sheetSizeOf(corners, frameW, frameH);
  if (cut) return { ok: false, level: 'bad', message: 'The sheet is at the edge of the picture. Move it towards the middle.', keystone, size };
  if (size < GUIDE.minSize) return { ok: false, level: 'bad', message: 'Too far. Come closer (or zoom in), the sheet looks too small.', keystone, size };
  if (size > GUIDE.maxSize) return { ok: false, level: 'bad', message: 'Too close. Move back, the whole garment must fit in the picture.', keystone, size };
  if (keystone > GUIDE.maxKeystone) return { ok: false, level: 'bad', message: 'The phone is tilted. Hold it flat above the floor, pointing straight down.', keystone, size };
  return { ok: true, level: 'good', message: 'Good. Hold still...', keystone, size };
}

/**
 * Collects consecutive good frames. `push(ok)` returns true once `need` good frames came in a row (then it resets).
 */
export function makeSteadyCounter(need = 5) {
  let n = 0;
  return {
    push(ok) { n = ok ? n + 1 : 0; if (n >= need) { n = 0; return true; } return false; },
    reset() { n = 0; },
    get count() { return n; },
  };
}
