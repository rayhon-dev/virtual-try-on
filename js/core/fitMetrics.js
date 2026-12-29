/**
 * fitMetrics.js — alignment metrics measured on the RENDERED garment (its alpha channel), not on the
 * control points the warp was built from. (Phase 13 measured the control points against their own targets:
 * MLS pins them exactly, so shoulder error was always 0.00 — a metric that checks itself.)
 *
 * Pure functions, no DOM: they take a plain alpha array (Uint8Array, width*height, 0..255), so they can be
 * tested in Node with synthetic masks. Python analogy: numpy functions over a 2D mask.
 * All distances are returned in cm (pxCm = pixels per cm on the canvas).
 */

const THR = 128; // alpha >= THR counts as "garment"

const opaque = (alpha, W, H, x, y, thr = THR) => {
  const xi = Math.round(x), yi = Math.round(y);
  if (xi < 0 || yi < 0 || xi >= W || yi >= H) return false;
  return alpha[yi * W + xi] >= thr;
};

/** Leftmost and rightmost garment pixel on row y, or null when the row is empty. */
export function rowExtent(alpha, W, y, thr = THR) {
  const yi = Math.round(y);
  let left = -1, right = -1;
  for (let x = 0; x < W; x++) {
    if (alpha[yi * W + x] >= thr) { if (left < 0) left = x; right = x; }
  }
  return left < 0 ? null : { left, right };
}

/** x of the arm chain (shoulder -> elbow -> wrist polyline) at height y; null outside the chain. */
export function armAxisX(sh, el, wr, y) {
  const segs = [[sh, el], [el, wr]];
  for (const [a, b] of segs) {
    const y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
    if (y >= y0 && y <= y1 && Math.abs(b.y - a.y) > 1e-6) {
      const t = (y - a.y) / (b.y - a.y);
      return a.x + t * (b.x - a.x);
    }
  }
  return null;
}

/**
 * How much the sleeve spreads away from the arm toward the cuff.
 * For every row between the upper arm and the wrist: d(y) = distance from the arm axis to the garment's
 * outer edge (outward positive). flare = mean(d, lowest third) - mean(d, upper third).
 * A sleeve parallel to the arm gives ~0; a wing / bell sleeve gives a large positive value.
 * outward = +1 when the sleeve is on the right side of the body (larger x), -1 on the left.
 */
export function sleeveFlare(alpha, W, H, sh, el, wr, pxCm, outward) {
  const y0 = sh.y + 3 * pxCm;
  const y1 = wr.y;
  if (!(y1 - y0 > 8 * pxCm)) return null;
  const ds = [];
  for (let y = Math.round(y0); y <= y1; y += 2) {
    const ax = armAxisX(sh, el, wr, y);
    if (ax == null) continue;
    // start inside the garment: the axis pixel, or the nearest garment pixel within 4 cm of the axis
    let start = null;
    for (let k = 0; k <= 4 * pxCm; k++) {
      if (opaque(alpha, W, H, ax + outward * k, y)) { start = ax + outward * k; break; }
      if (opaque(alpha, W, H, ax - outward * k, y)) { start = ax - outward * k; break; }
    }
    if (start == null) continue;
    let x = start;
    for (let k = 0; k < 20 * pxCm && opaque(alpha, W, H, x + outward, y); k++) x += outward;
    ds.push(((x - ax) * outward) / pxCm);
  }
  if (ds.length < 9) return null;
  const third = Math.floor(ds.length / 3);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const dFirst = mean(ds.slice(0, third));
  const dLast = mean(ds.slice(ds.length - third));
  return { flare: dLast - dFirst, dFirst, dLast, rows: ds.length };
}

/**
 * Flare of a few points along the sleeve's outer edge (no rendering needed). Used as a cheap guard before
 * rendering: compare the new warp against the old one on the same source points.
 * points: [{x, y}] destination positions, ordered shoulder -> cuff.
 */
export function sleeveFlareFromEdgePoints(points, sh, el, wr, pxCm, outward) {
  const ds = [];
  for (const p of points) {
    const y = Math.max(Math.min(sh.y, wr.y), Math.min(Math.max(sh.y, wr.y), p.y));
    const ax = armAxisX(sh, el, wr, y);
    if (ax == null) continue;
    ds.push(((p.x - ax) * outward) / pxCm);
  }
  if (ds.length < 2) return null;
  return ds[ds.length - 1] - ds[0];
}

/** Lowest garment pixel (the cuff end) in a band around the wrist; returns y or null. */
export function sleeveTipY(alpha, W, H, wr, pxCm, thr = THR) {
  const xa = Math.round(wr.x - 3 * pxCm), xb = Math.round(wr.x + 3 * pxCm);
  const ya = Math.max(0, Math.round(wr.y - 12 * pxCm));
  const yb = Math.min(H - 1, Math.round(wr.y + 14 * pxCm));
  let best = null;
  for (let x = Math.max(0, xa); x <= Math.min(W - 1, xb); x++) {
    for (let y = yb; y >= ya; y--) {
      if (alpha[y * W + x] >= thr) { if (best == null || y > best) best = y; break; }
    }
  }
  return best;
}

/**
 * Where the collar opening sits. Looks at the rows from the neck base (midY) down 8 cm: the transparent gap
 * around midX between the collar/lapel edges. If the collar is closed (no gap), uses the centre of the
 * topmost garment row near the neck. Returns { centreErrCm, widthCm, mode } (centreErrCm = |centre - midX|).
 */
export function neckCentre(alpha, W, H, midX, midY, pxCm, thr = THR) {
  const centres = [], widths = [];
  const maxScan = Math.round(12 * pxCm);
  for (let y = Math.round(midY); y <= midY + 8 * pxCm; y += 2) {
    // start from the transparent pixel nearest to the neck centre line (within 10 cm), so an opening that
    // is shifted sideways is still found and measured (not skipped)
    let x0 = null;
    for (let k = 0; k <= 10 * pxCm; k++) {
      if (!opaque(alpha, W, H, midX + k, y, thr)) { x0 = midX + k; break; }
      if (!opaque(alpha, W, H, midX - k, y, thr)) { x0 = midX - k; break; }
    }
    if (x0 == null) continue; // no opening on this row
    let xl = null, xr = null;
    for (let k = 1; k <= maxScan; k++) if (opaque(alpha, W, H, x0 - k, y, thr)) { xl = x0 - k; break; }
    for (let k = 1; k <= maxScan; k++) if (opaque(alpha, W, H, x0 + k, y, thr)) { xr = x0 + k; break; }
    if (xl != null && xr != null && (xr - xl) >= 1 * pxCm) { centres.push((xl + xr) / 2); widths.push((xr - xl) / pxCm); }
  }
  if (centres.length >= 3) {
    const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
    return { centreErrCm: Math.abs(mean(centres) - midX) / pxCm, widthCm: mean(widths), mode: 'gap' };
  }
  // closed collar: topmost garment row near the neck
  const xa = Math.max(0, Math.round(midX - 8 * pxCm)), xb = Math.min(W - 1, Math.round(midX + 8 * pxCm));
  const ya = Math.max(0, Math.round(midY - 12 * pxCm)), yb = Math.min(H - 1, Math.round(midY + 8 * pxCm));
  let topY = null;
  for (let y = ya; y <= yb && topY == null; y++) {
    for (let x = xa; x <= xb; x++) if (alpha[y * W + x] >= thr) { topY = y; break; }
  }
  if (topY == null) return null;
  // Centre of the collar = middle between its left and right ends in the top 1.5 cm band. The old "mean x of the top
  // 3 rows" was wrong for a wide round collar: if one side of the rim is a pixel higher, the mean jumps ~6 cm sideways.
  let xmin = Infinity, xmax = -Infinity;
  for (let y = topY; y <= Math.min(yb, topY + Math.max(2, Math.round(1.5 * pxCm))); y++) {
    for (let x = xa; x <= xb; x++) if (alpha[y * W + x] >= thr) { if (x < xmin) xmin = x; if (x > xmax) xmax = x; }
  }
  return xmax >= xmin ? { centreErrCm: Math.abs((xmin + xmax) / 2 - midX) / pxCm, widthCm: null, mode: 'top' } : null;
}

/** Lowest garment row in the centre columns (midX +/- 5 cm), searching from midY down; y or null. */
export function hemY(alpha, W, H, midX, midY, pxCm, thr = THR) {
  const xa = Math.max(0, Math.round(midX - 5 * pxCm)), xb = Math.min(W - 1, Math.round(midX + 5 * pxCm));
  for (let y = H - 1; y >= Math.round(midY); y--) {
    for (let x = xa; x <= xb; x++) if (alpha[y * W + x] >= thr) return y;
  }
  return null;
}

/** Half of the garment's outer width on row y, in cm. */
export function silhouetteHalfWidthCm(alpha, W, y, pxCm, thr = THR) {
  const e = rowExtent(alpha, W, y, thr);
  return e ? (e.right - e.left) / 2 / pxCm : null;
}
