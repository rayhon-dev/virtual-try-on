/**
 * photoMeasure.js — measure a garment that lies FLAT on the floor next to a sheet of A4 paper (210 x 297 mm).
 *
 * Pipeline (all pure functions on RGBA arrays, no DOM, tested in Node):
 *   1. findA4Corners()      the paper is the biggest bright, colourless, rectangular blob -> its 4 corners.
 *   2. rectify()            the 4 corners + the real paper size give a homography; the photo is re-drawn as seen from
 *                           straight above, so 1 pixel = 1/pxPerMm millimetres (a tilted phone is corrected).
 *   3. garmentMask()        garment = pixels that differ from the floor colour (and are not paper).
 *   4. suggestPoints()      first guess of the measuring points (shoulders, armpits, hem, top, cuff). The admin drags them.
 *   5. measurementsFromPoints()  points -> centimetres (chest = armpit to armpit x 2, ...).
 *
 * Accuracy: about 1-1.5 cm when the garment is flat, the whole paper is in the picture and the camera looks down.
 */

export const A4_MM = { short: 210, long: 297 };

// ---------------------------------------------------------------------------------------------------------------
// small geometry helpers
// ---------------------------------------------------------------------------------------------------------------
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Solve A x = b (n x n) by Gaussian elimination with partial pivoting. */
function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/** Homography H (3x3, row-major array of 9) with dst ~ H * src, from 4 point pairs [{x,y}]. */
export function solveHomography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -x * u, -y * u]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -x * v, -y * v]); b.push(v);
  }
  const h = solveLinear(A, b);
  return h ? [...h, 1] : null;
}

export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w, w };
}

export function invertH(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-14) return null;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
    C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

function convexHull(pts) {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const lo = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  const up = [];
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  lo.pop(); up.pop();
  return lo.concat(up);
}

/** Smallest rectangle (any rotation) around a convex hull -> its 4 corners. */
function minAreaRect(hull) {
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of hull) {
      const u = (p.x - a.x) * ux + (p.y - a.y) * uy, v = -(p.x - a.x) * uy + (p.y - a.y) * ux;
      if (u < minU) minU = u; if (u > maxU) maxU = u; if (v < minV) minV = v; if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area) {
      const P = (u, v) => ({ x: a.x + u * ux - v * uy, y: a.y + u * uy + v * ux });
      best = { area, corners: [P(minU, minV), P(maxU, minV), P(maxU, maxV), P(minU, maxV)] };
    }
  }
  return best;
}

const polyArea = (q) => Math.abs(q.reduce((s, p, i) => { const n = q[(i + 1) % q.length]; return s + p.x * n.y - n.x * p.y; }, 0)) / 2;

/** Corners in the order top-left, top-right, bottom-right, bottom-left (as seen in the picture). */
export function orderCorners(q) {
  const cx = q.reduce((s, p) => s + p.x, 0) / q.length, cy = q.reduce((s, p) => s + p.y, 0) / q.length;
  const s = [...q].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  let k = 0;
  for (let i = 1; i < s.length; i++) if (s[i].x + s[i].y < s[k].x + s[k].y) k = i;
  return [...s.slice(k), ...s.slice(0, k)];
}

// ---------------------------------------------------------------------------------------------------------------
// 1. find the A4 sheet
// ---------------------------------------------------------------------------------------------------------------

function otsuThreshold(hist, total) {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let wB = 0, sumB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

/** Square erosion by r pixels (a pixel stays only if its whole (2r+1) x (2r+1) neighbourhood is set). */
function erodeMask(mask, w, h, r) {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = 0;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      run = mask[row + x] ? run + 1 : 0;
      // pixel x - r is the centre of the window ending at x; it needs run >= 2r+1
      if (run >= 2 * r + 1) tmp[row + x - r] = 1;
    }
  }
  for (let x = 0; x < w; x++) {
    let run = 0;
    for (let y = 0; y < h; y++) {
      run = tmp[y * w + x] ? run + 1 : 0;
      if (run >= 2 * r + 1) out[(y - r) * w + x] = 1;
    }
  }
  return out;
}

/** Pushes the 4 corners of a (roughly rectangular) quad TL,TR,BR,BL outwards by r pixels along its own edges. */
function growQuad(q, r) {
  const unit = (a, b) => { const d = dist(a, b) || 1; return { x: (b.x - a.x) / d, y: (b.y - a.y) / d }; };
  const u = unit(q[0], q[1]), v = unit(q[0], q[3]);
  const mv = (p, su, sv) => ({ x: p.x + su * r * u.x + sv * r * v.x, y: p.y + su * r * u.y + sv * r * v.y });
  return [mv(q[0], -1, -1), mv(q[1], 1, -1), mv(q[2], 1, 1), mv(q[3], -1, 1)];
}

/**
 * img = { data: Uint8ClampedArray|Uint8Array RGBA, width, height }.
 * Returns { corners: [TL,TR,BR,BL] in image pixels, score } or null when no paper-like blob is found.
 */

/**
 * Straightens a sheet quadrilateral whose corner is hidden or cut (a cuff lying on a corner of the sheet): each of the 4
 * sides is fitted by a straight line to the boundary points that lie along it (robust: random-sample-consensus over the
 * points, so a dent or a garment on one side is ignored), and the corners are the intersections of neighbouring lines.
 * Returns the refined corners, or null when a side has too few points (then the caller keeps the original corners).
 */
function refineQuad(q, boundary) {
  const per = Math.sqrt(polyArea(q));
  const tol = Math.max(3, 0.04 * per); // a boundary point belongs to a side when it is this close to it
  const inl = 1.3; // inlier distance (px) for the line fit
  const sides = [];
  for (let k = 0; k < 4; k++) {
    const a = q[k], b = q[(k + 1) % 4];
    const len = dist(a, b), ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    const pts = boundary.filter((p) => {
      const t = (p.x - a.x) * ux + (p.y - a.y) * uy;
      const d = Math.abs(-(p.x - a.x) * uy + (p.y - a.y) * ux);
      return t > -tol && t < len + tol && d < tol;
    });
    if (pts.length < 0.25 * len) return null;
    // deterministic consensus: try many pairs taken along the list
    let best = null, seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let it = 0; it < 120; it++) {
      const p1 = pts[Math.floor(rnd() * pts.length)], p2 = pts[Math.floor(rnd() * pts.length)];
      const dx = p2.x - p1.x, dy = p2.y - p1.y, l = Math.hypot(dx, dy);
      if (l < 0.3 * len) continue;
      const nx = -dy / l, ny = dx / l;
      let cnt = 0;
      for (const p of pts) if (Math.abs((p.x - p1.x) * nx + (p.y - p1.y) * ny) < inl) cnt++;
      if (!best || cnt > best.cnt) best = { cnt, p1, nx, ny };
    }
    if (!best || best.cnt < 0.2 * len) return null;
    // least squares on the inliers: total least squares through their centroid
    const inl2 = pts.filter((p) => Math.abs((p.x - best.p1.x) * best.nx + (p.y - best.p1.y) * best.ny) < inl);
    const mx = inl2.reduce((t, p) => t + p.x, 0) / inl2.length, my = inl2.reduce((t, p) => t + p.y, 0) / inl2.length;
    let sxx = 0, sxy = 0, syy = 0;
    for (const p of inl2) { sxx += (p.x - mx) ** 2; sxy += (p.x - mx) * (p.y - my); syy += (p.y - my) ** 2; }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    sides.push({ x: mx, y: my, dx: Math.cos(ang), dy: Math.sin(ang) });
  }
  const meet = (A, B) => {
    const det = A.dx * -B.dy + B.dx * A.dy;
    if (Math.abs(det) < 1e-6) return null;
    const rx = B.x - A.x, ry = B.y - A.y;
    const t = (rx * -B.dy + B.dx * ry) / det;
    return { x: A.x + t * A.dx, y: A.y + t * A.dy };
  };
  const out = [meet(sides[3], sides[0]), meet(sides[0], sides[1]), meet(sides[1], sides[2]), meet(sides[2], sides[3])];
  if (out.some((c) => !c || !Number.isFinite(c.x))) return null;
  // sanity: the refined quad must stay close to the original one (a few percent of the sheet size)
  if (out.some((c, i) => dist(c, q[i]) > 0.25 * per)) return null;
  return out;
}

export function findA4Corners(img) {
  const { data, width: w, height: h } = img;
  const n = w * h;
  const L = new Uint8Array(n), sat = new Uint8Array(n);
  const hist = new Array(256).fill(0);
  for (let i = 0; i < n; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    L[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    sat[i] = mx ? Math.round(((mx - mn) / mx) * 100) : 0;
    hist[L[i]]++;
  }
  const otsu = Math.max(105, otsuThreshold(hist, n));
  const maskFor = (t) => {
    const m = new Uint8Array(n);
    for (let i = 0; i < n; i++) m[i] = L[i] > t && sat[i] < 30 ? 1 : 0;
    return m;
  };

  const minArea = n * 0.004;

  // Finds the best sheet-like blob in a mask. `inset` = how many pixels the mask was eroded by (the corners are
  // pushed back out by that much).
  const search = (m, inset) => {
    const seen = new Uint8Array(n);
    const stack = new Int32Array(n);
    let best = null;
    for (let s0 = 0; s0 < n; s0++) {
      if (!m[s0] || seen[s0]) continue;
      let sp = 0, area = 0, sL = 0, sL2 = 0;
      const boundary = [];
      stack[sp++] = s0; seen[s0] = 1;
      while (sp) {
        const i = stack[--sp];
        area++; sL += L[i]; sL2 += L[i] * L[i];
        const x = i % w, y = (i - x) / w;
        let edge = false;
        const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
        for (const j of nb) {
          if (j < 0 || !m[j]) { edge = true; continue; }
          if (!seen[j]) { seen[j] = 1; stack[sp++] = j; }
        }
        if (edge) boundary.push({ x, y });
      }
      if (area < (inset ? minArea * 0.4 : minArea) || area > n * 0.35) continue; // a sheet is a small part of the picture; a big bright blob is a wall/floor
      const hull = convexHull(boundary);
      if (hull.length < 4) continue;
      const rect = minAreaRect(hull);
      const quad = rect.corners.map((c) => hull.reduce((bp, p) => (Math.hypot(p.x - c.x, p.y - c.y) < Math.hypot(bp.x - c.x, bp.y - c.y) ? p : bp), hull[0]));
      if (new Set(quad.map((p) => `${p.x},${p.y}`)).size < 4) continue;
      let ordered = orderCorners(quad);
      // a cuff or a sleeve lying on a corner of the sheet cuts the blob there: take the corner from the fitted sides
      if (!inset) { const rq = refineQuad(ordered, boundary); if (rq) ordered = rq; }
      const qa = polyArea(ordered);
      const fill = area / qa;
      const e1 = (dist(ordered[0], ordered[1]) + dist(ordered[3], ordered[2])) / 2;
      const e2 = (dist(ordered[0], ordered[3]) + dist(ordered[1], ordered[2])) / 2;
      const aspect = Math.max(e1, e2) / Math.min(e1, e2);
      // A real sheet fills its bounding quadrilateral almost completely (measured 1.00-1.01 on real photos). Print, a logo or a
      // QR code on a bright label punches holes into the bright blob, so its fill is lower. (Looser when the mask was eroded.)
      if (fill < (inset ? 0.82 : 0.93) || fill > 1.12 || aspect < 1.22 || aspect > 1.75) continue;
      const mean = sL / area, std = Math.sqrt(Math.max(0, sL2 / area - mean * mean));
      // A blank sheet is evenly coloured (std 2-8, up to about 10 with a soft shadow). A bright object with print on it
      // (a laptop sticker, a book cover, a label) is far above that: it can never be the sheet.
      if (std > 18) continue;
      // A sheet is flat and evenly coloured (std about 3-8); a garment has seams, folds and shadows (std 12+). Among
      // blobs of the right shape prefer the smooth one; area counts only a little (sqrt) so a big garment body that
      // happens to be rectangular does not beat the real sheet.
      const smooth = 1 / (1 + (std / 6) * (std / 6));
      const score = Math.sqrt(area) * Math.min(fill, 1 / fill) * smooth;
      if (!best || score > best.score) best = { corners: inset ? growQuad(ordered, inset) : ordered, score, areaFraction: area / n };
    }
    return best;
  };

  // One brightness limit is not enough: a light floor (bedspread, table) is "bright" too and joins the sheet into one huge
  // blob. So try several limits, from the automatic one up to nearly white, and keep the best sheet-shaped blob.
  const limits = [...new Set([otsu, 150, 170, 190, 205].filter((t) => t >= otsu))].sort((p, q) => p - q);
  const side = Math.max(w, h);
  const pick = (a, b) => (!a || (b && b.score > a.score) ? b : a);
  let best = null;
  const masks = limits.map(maskFor);
  for (const m of masks) best = pick(best, search(m, 0));
  // The sheet may touch the garment (a cuff next to its edge) and then forms ONE big blob with it. Shrink the bright
  // areas a little: thin contacts break, the sheet becomes its own blob again.
  for (const f of [0.008, 0.016, 0.026]) {
    if (best) break;
    const r = Math.max(2, Math.round(side * f));
    for (const m of masks) best = pick(best, search(erodeMask(m, w, h, r), r));
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------------
// 2. top-down view with a known scale
// ---------------------------------------------------------------------------------------------------------------

/**
 * Re-draws the photo as seen from above. Returns
 * { data, width, height, pxPerMm, paper: {x0,y0,x1,y1} (px), toPx(xmm,ymm) (paper-relative mm -> px), toMm(px,py) }.
 * Transparent (alpha 0) where the output has no source pixel.
 */
/**
 * A small sheet cannot tell a real camera tilt from a 2-3 pixel error in its corners, and a perspective model fitted to
 * such a small sheet is badly wrong far away from it (measured on a real T-shirt photo: -20% width). When the sheet's
 * opposite edges are almost equally long (keystone <= 7%) the photo is nearly top-down, so fit only rotation + one
 * scale instead (least squares over the 4 corners). Strong tilt keeps the full perspective model.
 * Returns { corners, model: 'similarity' | 'perspective' }.
 */
export const SIMILARITY_MAX_KEYSTONE = 0.07;
export function regularizeCorners(c) {
  const top = dist(c[0], c[1]), bottom = dist(c[3], c[2]), left = dist(c[0], c[3]), right = dist(c[1], c[2]);
  const keystone = Math.max(Math.abs(top / bottom - 1), Math.abs(left / right - 1));
  if (!(keystone <= SIMILARITY_MAX_KEYSTONE)) return { corners: c, model: 'perspective', keystone };
  const wide = top >= left;
  const ww = wide ? A4_MM.long : A4_MM.short, wh = wide ? A4_MM.short : A4_MM.long;
  const W = [[0, 0], [ww, 0], [ww, wh], [0, wh]];
  const mw = { x: ww / 2, y: wh / 2 };
  const mz = { x: c.reduce((a, p) => a + p.x, 0) / 4, y: c.reduce((a, p) => a + p.y, 0) / 4 };
  let nr = 0, ni = 0, den = 0;
  c.forEach((z, i) => {
    const zx = z.x - mz.x, zy = z.y - mz.y, wx = W[i][0] - mw.x, wy = W[i][1] - mw.y;
    nr += zx * wx + zy * wy; ni += zy * wx - zx * wy; den += wx * wx + wy * wy;
  });
  const a = nr / den, b = ni / den; // image = (a + ib) * world + shift
  const fitted = W.map(([x, y]) => ({ x: mz.x + a * (x - mw.x) - b * (y - mw.y), y: mz.y + b * (x - mw.x) + a * (y - mw.y) }));
  return { corners: fitted, model: 'similarity', keystone };
}

export function rectify(img, cornersIn, maxSide = 1400) {
  const reg = regularizeCorners(cornersIn);
  const corners = reg.corners;
  const [tl, tr, , bl] = corners;
  const wide = dist(tl, tr) >= dist(tl, bl);
  const ww = wide ? A4_MM.long : A4_MM.short, wh = wide ? A4_MM.short : A4_MM.long;
  const world = [{ x: 0, y: 0 }, { x: ww, y: 0 }, { x: ww, y: wh }, { x: 0, y: wh }];
  const H = solveHomography(corners, world);
  const Hinv = H && invertH(H);
  if (!Hinv) return null;

  // extent of the picture on the floor plane
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of [[0, 0], [img.width, 0], [img.width, img.height], [0, img.height]]) {
    const p = applyH(H, x, y);
    if (!(p.w > 0.05) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  if (!Number.isFinite(x0)) return null;
  x0 = Math.max(x0, -1500); y0 = Math.max(y0, -1500); x1 = Math.min(x1, 2500); y1 = Math.min(y1, 2500);
  const pxPerMm = Math.min(2, maxSide / Math.max(x1 - x0, y1 - y0));
  const W = Math.max(1, Math.ceil((x1 - x0) * pxPerMm)), Hh = Math.max(1, Math.ceil((y1 - y0) * pxPerMm));
  const out = new Uint8ClampedArray(W * Hh * 4);
  const src = img.data, sw = img.width, sh = img.height;
  for (let v = 0; v < Hh; v++) {
    for (let u = 0; u < W; u++) {
      const wx = x0 + u / pxPerMm, wy = y0 + v / pxPerMm;
      const d = Hinv[6] * wx + Hinv[7] * wy + Hinv[8];
      const sx = (Hinv[0] * wx + Hinv[1] * wy + Hinv[2]) / d, sy = (Hinv[3] * wx + Hinv[4] * wy + Hinv[5]) / d;
      if (!(sx >= 0 && sy >= 0 && sx <= sw - 1 && sy <= sh - 1)) continue;
      const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy;
      const i00 = (iy * sw + ix) * 4, i10 = i00 + (ix < sw - 1 ? 4 : 0), i01 = i00 + (iy < sh - 1 ? sw * 4 : 0), i11 = i01 + (ix < sw - 1 ? 4 : 0);
      const o = (v * W + u) * 4;
      for (let c = 0; c < 3; c++) {
        out[o + c] = src[i00 + c] * (1 - fx) * (1 - fy) + src[i10 + c] * fx * (1 - fy) + src[i01 + c] * (1 - fx) * fy + src[i11 + c] * fx * fy;
      }
      out[o + 3] = 255;
    }
  }
  return {
    data: out, width: W, height: Hh, pxPerMm, model: reg.model,
    paper: { x0: (0 - x0) * pxPerMm, y0: (0 - y0) * pxPerMm, x1: (ww - x0) * pxPerMm, y1: (wh - y0) * pxPerMm },
    toPx: (xmm, ymm) => ({ x: (xmm - x0) * pxPerMm, y: (ymm - y0) * pxPerMm }),
    toMm: (px, py) => ({ x: px / pxPerMm + x0, y: py / pxPerMm + y0 }),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// 3. garment mask
// ---------------------------------------------------------------------------------------------------------------

const median = (a) => { const s = [...a].sort((p, q) => p - q); return s[s.length >> 1]; };

/** Majority filter with a (2r+1)^2 window using an integral image: removes specks, smooths the edge. */
function majority(mask, w, h, r) {
  const I = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += mask[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const ya = Math.max(0, y - r), yb = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const xa = Math.max(0, x - r), xb = Math.min(w, x + r + 1);
      const s = I[yb * (w + 1) + xb] - I[ya * (w + 1) + xb] - I[yb * (w + 1) + xa] + I[ya * (w + 1) + xa];
      out[y * w + x] = s * 2 > (xb - xa) * (yb - ya) ? 1 : 0;
    }
  }
  return out;
}

function largestComponent(mask, w, h) {
  const label = new Int32Array(w * h), stack = new Int32Array(w * h);
  let bestId = 0, bestSize = 0, id = 0;
  for (let s0 = 0; s0 < w * h; s0++) {
    if (!mask[s0] || label[s0]) continue;
    id++; let sp = 0, size = 0;
    stack[sp++] = s0; label[s0] = id;
    while (sp) {
      const i = stack[--sp]; size++;
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < w * (h - 1) ? i + w : -1]) {
        if (j >= 0 && mask[j] && !label[j]) { label[j] = id; stack[sp++] = j; }
      }
    }
    if (size > bestSize) { bestSize = size; bestId = id; }
  }
  const out = new Uint8Array(w * h);
  if (bestId) for (let i = 0; i < w * h; i++) if (label[i] === bestId) out[i] = 1;
  return { mask: out, size: bestSize };
}

function fillHoles(mask, w, h) {
  const outside = new Uint8Array(w * h), stack = new Int32Array(w * h);
  let sp = 0;
  const push = (i) => { if (!mask[i] && !outside[i]) { outside[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp) {
    const i = stack[--sp], x = i % w;
    if (x > 0) push(i - 1); if (x < w - 1) push(i + 1); if (i >= w) push(i - w); if (i < w * (h - 1)) push(i + w);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

/**
 * Garment = what differs from the floor colour. The floor colour is the median colour of the picture outside the paper.
 * Returns { mask, width, height, floor:[r,g,b], area } or null when nothing garment-like is found.
 */
export function garmentMask(rect, { sensitivity = 38 } = {}) {
  const { data, width: w, height: h, pxPerMm, paper } = rect;
  const pad = 10 * pxPerMm, pad2 = 4 * pxPerMm;
  const inPaper = (x, y, p) => x >= paper.x0 - p && x <= paper.x1 + p && y >= paper.y0 - p && y <= paper.y1 + p;
  // Floor colour: median of a band along the edge of the picture (the garment rarely reaches the edge, so the band
  // is nearly all floor even when the garment fills half of the picture). Falls back to the whole picture.
  const valid = (x, y) => x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3] > 0;
  const band = Math.max(8, Math.round(0.08 * Math.min(w, h)));
  const sample = (ringOnly) => {
    const R = [], G = [], B = [];
    for (let y = 0; y < h; y += 4) for (let x = 0; x < w; x += 4) {
      if (!valid(x, y) || inPaper(x, y, pad)) continue;
      if (ringOnly && valid(x - band, y) && valid(x + band, y) && valid(x, y - band) && valid(x, y + band)) continue;
      const i = (y * w + x) * 4; R.push(data[i]); G.push(data[i + 1]); B.push(data[i + 2]);
    }
    return [R, G, B];
  };
  let [R, G, B] = sample(true);
  if (R.length < 200) [R, G, B] = sample(false);
  if (R.length < 50) return null;
  const floor = [median(R), median(G), median(B)];
  // how much the floor itself varies (fur, quilt, wood grain): 85th percentile of the floor's own colour distances
  const own = R.map((_, k) => Math.hypot(R[k] - floor[0], G[k] - floor[1], B[k] - floor[2])).sort((p, q) => p - q);
  const spread = own[Math.floor(own.length * 0.85)] || 0;
  // The upper limit above (85th percentile) is inflated when the band at the picture's edge also shows a wall, a carpet or
  // the garment's cuff: then a mid-grey garment on a light floor falls below the limit and is taken for floor. So the
  // limit is searched between a safe lower value (the floor's own variation, 70th percentile) and that upper value:
  // Otsu on the distances of the whole picture (floor and garment form two groups) decides inside this range.
  const p70 = own[Math.floor(own.length * 0.7)] || 0;
  const thrHigh = sensitivity + 0.8 * spread, thrLow = sensitivity + 0.3 * p70;
  const hist = new Array(256).fill(0); let tot = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    const i = (y * w + x) * 4;
    if (!data[i + 3] || inPaper(x, y, pad2)) continue;
    hist[Math.min(255, Math.round(Math.hypot(data[i] - floor[0], data[i + 1] - floor[1], data[i + 2] - floor[2])))]++; tot++;
  }
  const otsu = otsuThreshold(hist, tot);
  const thr = Math.min(thrHigh, Math.max(thrLow, otsu));
  const raw = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (!data[i + 3] || inPaper(x, y, pad2)) continue;
    if (Math.hypot(data[i] - floor[0], data[i + 1] - floor[1], data[i + 2] - floor[2]) > thr) raw[y * w + x] = 1;
  }
  const smooth = majority(raw, w, h, Math.max(2, Math.round(1.5 * pxPerMm)));
  const { mask, size } = largestComponent(smooth, w, h);
  if (size < w * h * 0.01) return null;
  const filled = fillHoles(mask, w, h);
  let area = 0; for (let i = 0; i < w * h; i++) area += filled[i];
  return { mask: filled, width: w, height: h, floor, area };
}

// ---------------------------------------------------------------------------------------------------------------
// 4. first guess of the measuring points (px of the rectified picture)
// ---------------------------------------------------------------------------------------------------------------

export const POINT_NAMES = ['top', 'shL', 'shR', 'axL', 'axR', 'hemL', 'hemR', 'cuffL'];

/** Run of mask pixels containing (or nearest to) column cx in row y -> [left, right] or null. */
function runAt(mask, w, y, cx) {
  const row = y * w;
  let x = Math.round(cx);
  if (!mask[row + x]) {
    let found = -1;
    for (let d = 1; d < w * 0.15 && found < 0; d++) { if (x - d >= 0 && mask[row + x - d]) found = x - d; else if (x + d < w && mask[row + x + d]) found = x + d; }
    if (found < 0) return null;
    x = found;
  }
  let l = x, r = x;
  while (l > 0 && mask[row + l - 1]) l--;
  while (r < w - 1 && mask[row + r + 1]) r++;
  return [l, r];
}

/**
 * Upright top (shirt, sweater, jacket) with the neck at the top of the picture.
 * Returns { top, shL, shR, axL, axR, hemL, hemR, cuffL } (cuffL only when the garment has sleeves) or null.
 */
/**
 * A hood is not part of what must fit the body, so it is cut off the mask. The mask rows above the shoulders show it:
 * the row width grows over the hood, shrinks at the neck ("valley") and then jumps wide at the shoulders/sleeves.
 * Returns a copy of the mask without the hood rows (the same mask when no such valley exists).
 */
export function cutHood(gm) {
  const { mask, width: w, height: h } = gm;
  const span = new Array(h).fill(0);
  let minY = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    let a = -1, b = -1;
    for (let x = 0; x < w; x++) if (mask[y * w + x]) { if (a < 0) a = x; b = x; }
    if (a >= 0) { span[y] = b - a + 1; if (minY < 0) minY = y; maxY = y; }
  }
  if (minY < 0) return gm;
  const len = maxY - minY;
  let peak = 0, valleyY = -1;
  for (let y = minY; y <= minY + 0.4 * len && valleyY < 0; y++) {
    if (span[y] > peak) peak = span[y];
    else if (peak > 0 && y > minY + 0.05 * len && span[y] < 0.9 * peak) valleyY = y;
  }
  if (valleyY < 0) return gm;
  // the valley is a neck only if the garment widens clearly (shoulders) soon after it
  let widens = false;
  for (let y = valleyY; y <= Math.min(maxY, valleyY + 0.25 * len); y++) if (span[y] > 1.25 * peak) { widens = true; break; }
  if (!widens) return gm;
  // cut at the narrowest row of the valley
  let cutY = valleyY;
  for (let y = valleyY; y <= Math.min(maxY, valleyY + 0.1 * len) && span[y] <= span[cutY] * 1.0001 + 0; y++) if (span[y] <= span[cutY]) cutY = y;
  const out = new Uint8Array(mask);
  for (let y = 0; y < cutY; y++) out.fill(0, y * w, (y + 1) * w);
  return { ...gm, mask: out };
}

/**
 * `armpitOut`: the automatic armpit points were found about 5-7% of the chest width too far inside on all three tested
 * garments (T-shirt, puffer, blazer; the admin always dragged them outwards), so they are pushed out by this share of
 * the chest width on each side. Calibrated on 3 garments only: re-check when more tape-measured garments exist.
 */
export function suggestPoints(gm0, { sleeve = 'long', category = 'soft', armpitOut = 0.06, hood = false } = {}) {
  const gm = hood ? cutHood(gm0) : gm0;
  const { mask, width: w, height: h } = gm;
  let minY = h, maxY = 0, minX = w, maxX = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { if (y < minY) minY = y; if (y > maxY) maxY = y; if (x < minX) minX = x; if (x > maxX) maxX = x; }
  if (maxY - minY < 20) return null;
  const cx = (minX + maxX) / 2, band = Math.max(3, (maxX - minX) * 0.05);

  // hem = lowest row where the central band is still cloth
  let hemY = minY;
  for (let y = maxY; y > minY; y--) {
    let full = true;
    for (let x = Math.round(cx - band); x <= Math.round(cx + band); x++) if (!mask[y * w + x]) { full = false; break; }
    if (full) { hemY = y; break; }
  }
  const len = hemY - minY;
  if (len < 20) return null;

  // body width = median width of the central run in the lower half
  const widths = [];
  for (let y = Math.round(minY + 0.5 * len); y <= Math.round(hemY - 0.04 * len); y += 2) { const r = runAt(mask, w, y, cx); if (r) widths.push(r[1] - r[0]); }
  const bodyW = widths.length ? median(widths) : (maxX - minX) * 0.6;

  // Armpits. Fit a straight line to each side edge of the body in the lower half (the run that contains the centre), then
  // go up and stop where that side's edge leaves the line by more than a few pixels: that is where the sleeve joins the
  // body. The point is the body edge (the line) at that row, not the sleeve. Each side is done on its own, because one
  // sleeve may lie against the body while the other one has a gap.
  const fitSide = (idx) => {
    const ys = [], xs = [];
    for (let y = Math.round(minY + 0.55 * len); y <= Math.round(hemY - 0.06 * len); y += 2) { const r = runAt(mask, w, y, cx); if (r) { ys.push(y); xs.push(r[idx]); } }
    if (ys.length < 8) return null;
    const lsq = (Y, X) => {
      const n = Y.length, my = Y.reduce((a, b) => a + b, 0) / n, mx = X.reduce((a, b) => a + b, 0) / n;
      let num = 0, den = 0; for (let i = 0; i < n; i++) { num += (Y[i] - my) * (X[i] - mx); den += (Y[i] - my) ** 2; }
      const m = den ? num / den : 0; return { m, c: mx - m * my };
    };
    let f = lsq(ys, xs);
    const res = ys.map((y, i) => Math.abs(xs[i] - (f.m * y + f.c)));
    const lim = Math.max(2, 2.5 * median(res));
    const Y2 = [], X2 = [];
    ys.forEach((y, i) => { if (res[i] <= lim) { Y2.push(y); X2.push(xs[i]); } });
    if (Y2.length >= 6) f = lsq(Y2, X2);
    return f;
  };
  const tolPx = Math.max(4, 0.03 * bodyW);
  const armpitRow = (idx, f) => {
    if (!f) return null;
    for (let y = Math.round(minY + 0.55 * len); y >= Math.round(minY + 0.08 * len); y -= 1) {
      const r = runAt(mask, w, y, cx);
      if (r && Math.abs(r[idx] - (f.m * y + f.c)) > tolPx) return Math.min(y + Math.max(2, Math.round(0.01 * len)), Math.round(minY + 0.6 * len));
    }
    return null;
  };
  const fL = fitSide(0), fR = fitSide(1);
  const yL = armpitRow(0, fL), yR = armpitRow(1, fR);
  let axY, ax;
  if (fL && fR) {
    // both edges share one armpit line (the chest is measured straight across); use the lower of the two rows found
    axY = Math.max(yL ?? 0, yR ?? 0) || Math.round(minY + 0.27 * len);
    ax = [Math.round(fL.m * axY + fL.c), Math.round(fR.m * axY + fR.c)];
  } else {
    axY = Math.round(minY + 0.27 * len);
    ax = runAt(mask, w, axY, cx) || [Math.round(cx - bodyW / 2), Math.round(cx + bodyW / 2)];
  }
  // Structured outerwear (jacket, blazer, coat): the sleeve hangs away from the body, so between them there is a wedge of
  // floor whose tip is the real armpit. At every row look from the body's side edge outwards: floor, then cloth again
  // (the sleeve) = the row belongs to the wedge. The wedge is the longest run of such rows; its top row is the armpit.
  const wedgeArmpit = (dir) => {
    const gap = new Uint8Array(h);
    const y0 = Math.round(minY + 0.08 * len), y1 = Math.round(hemY);
    for (let y = y0; y <= y1; y++) {
      const r = runAt(mask, w, y, cx); if (!r) continue;
      const edge = dir < 0 ? r[0] : r[1];
      let x = edge + dir * 2, floorRun = 0, seenFloor = false;
      for (; x >= 0 && x < w; x += dir) {
        if (!mask[y * w + x]) { floorRun++; if (floorRun >= 2) seenFloor = true; }
        else { if (seenFloor) { gap[y] = 1; } break; }
      }
    }
    let bestS = -1, bestL = 0, s0 = -1, miss = 0;
    for (let y = y0; y <= y1 + 1; y++) {
      if (y <= y1 && gap[y]) { if (s0 < 0) s0 = y; miss = 0; }
      else if (s0 >= 0) { miss++; if (miss > 3 || y > y1) { const L = y - miss - s0 + 1; if (L > bestL) { bestL = L; bestS = s0; } s0 = -1; miss = 0; } }
    }
    if (bestS < 0 || bestL < 0.06 * len || bestS > minY + 0.6 * len) return null;
    const yy = bestS + Math.max(2, Math.round(0.01 * len));
    const r = runAt(mask, w, yy, cx); if (!r) return null;
    return { x: dir < 0 ? r[0] : r[1], y: yy };
  };
  let wedgePts = null;
  if (category === 'outer') {
    const wl = wedgeArmpit(-1), wr = wedgeArmpit(1);
    if (wl && wr) wedgePts = { l: wl, r: wr };
  }
  if (wedgePts) { ax = [wedgePts.l.x, wedgePts.r.x]; axY = Math.round((wedgePts.l.y + wedgePts.r.y) / 2); }
  const hemRow = runAt(mask, w, Math.round(hemY - 0.03 * len), cx) || [Math.round(cx - bodyW / 2), Math.round(cx + bodyW / 2)];
  const shY = Math.round(minY + 0.05 * len);
  // shoulder points sit on the garment's upper outline (first cloth pixel going down that column), not in the air
  const onTopEdge = (x, fallbackY) => {
    const xi = Math.min(w - 1, Math.max(0, Math.round(x)));
    for (let y = minY; y <= Math.round(minY + 0.35 * len); y++) if (mask[y * w + xi]) return { x, y: y + 1 };
    return { x, y: fallbackY };
  };
  // Shoulder point: the corner of the upper outline where the shoulder line turns into the sleeve (steeper downwards,
  // going outwards from the neck). The collar edge is skipped (search starts at 0.27 x chest width from the centre) and
  // the search stops a little past the body edge (the sleeve's outer end lies further out). A plain tee has no such
  // corner (the shoulder runs straight into a short sleeve): then the shoulder seam is taken at 0.93 x the body width.
  const chestW = ax[1] - ax[0];
  const topYAt = (x) => { const xi = Math.min(w - 1, Math.max(0, Math.round(x))); for (let y = minY; y <= maxY; y++) if (mask[y * w + xi]) return y; return null; };
  // Centre line at the neck: a garment lying a little crooked (or with sleeves spread unevenly) has its bounding-box centre
  // far from its neck. The topmost rows (collar / neck band) tell where the neck really is.
  const cxNeck = (() => {
    let sum = 0, n = 0;
    for (let y = minY; y <= minY + Math.max(3, Math.round(0.04 * len)); y++) {
      let a = -1, b = -1;
      for (let x = minX; x <= maxX; x++) if (mask[y * w + x]) { if (a < 0) a = x; b = x; }
      if (a >= 0) { sum += (a + b) / 2; n++; }
    }
    return n ? sum / n : cx;
  })();
  const shoulderAt = (dir) => {
    const k = Math.max(4, Math.round(0.03 * chestW));
    const uEnd = Math.abs((dir < 0 ? ax[0] : ax[1]) - cxNeck) + 0.08 * chestW; // a drop shoulder reaches a little past the body edge
    let bestU = null, bestChange = 0.21; // radians (12 degrees)
    for (let u = 0.27 * chestW + k; u <= uEnd - 1; u += 2) {
      const y0 = topYAt(cxNeck + dir * (u - k)), y1 = topYAt(cxNeck + dir * u), y2 = topYAt(cxNeck + dir * Math.min(u + k, uEnd + k));
      if (y0 === null || y1 === null || y2 === null) continue;
      const change = Math.atan2(y2 - y1, k) - Math.atan2(y1 - y0, k);
      if (change > bestChange) { bestChange = change; bestU = u; }
    }
    return onTopEdge(cxNeck + dir * (bestU !== null ? bestU : 0.465 * chestW), shY);
  };
  // "Top" of the length = the shoulder-seam height next to the neck (high point of the shoulder, where tailors start the
  // length), NOT the collar tip: a blazer collar stands up 3-4 cm above the shoulder line. Taken on the upper outline at
  // 26 % of the chest width left and right of the centre (just outside the collar), averaged.
  const neckY = (() => {
    const ys = [-1, 1].map((d) => topYAt(cx + d * 0.26 * chestW)).filter((v) => v !== null);
    const shoulderLineY = ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : minY;
    // Tape lengths (shoulder to hem) on T-shirt / puffer / blazer lay between "collar tip" and "shoulder line next to the
    // collar" (a tall collar is partly counted by the tape), so take the middle of the two. Calibrated on 3 garments.
    return Math.max(minY, Math.round((minY + shoulderLineY) / 2));
  })();
  const out = Math.round(armpitOut * chestW);
  const pts = {
    top: { x: cxNeck, y: neckY },
    shL: shoulderAt(-1), shR: shoulderAt(1),
    axL: wedgePts ? wedgePts.l : { x: ax[0] - out, y: axY }, axR: wedgePts ? wedgePts.r : { x: ax[1] + out, y: axY },
    hemL: { x: hemRow[0], y: hemY - 0.03 * len }, hemR: { x: hemRow[1], y: hemY - 0.03 * len },
  };
  if (sleeve !== 'none') {
    // End of the left sleeve = the cloth pixel (left of the body) farthest from the shoulder point: the outer corner of
    // the sleeve hem (the usual sleeve length, shoulder seam to the outer end of the sleeve), short or long.
    // sleeve pixels = cloth left of the body's left edge (the fitted edge line, so a flared body does not count as sleeve)
    const sleeveMargin = Math.max(6, 0.04 * (ax[1] - ax[0]));
    const edgeL = (y) => (fL ? fL.m * y + fL.c : ax[0]) - sleeveMargin;
    let best = null, bd = 0;
    for (let y = minY; y <= maxY; y += 3) for (let x = minX; x < edgeL(y); x += 3) {
      if (!mask[y * w + x]) continue;
      const d = Math.hypot(x - pts.shL.x, y - pts.shL.y);
      if (d > bd) { bd = d; best = { x, y }; }
    }
    // Short sleeve (the farthest pixel is close to the shoulder compared with the body width): the sleeve ends in a short
    // hem edge, and the farthest pixel may be its lower end by the armpit. The usual sleeve length goes to the OUTER
    // corner of the hem = the outermost (leftmost) cloth pixel of the sleeve, topmost among the pixels in that column.
    if (best && bd < 0.6 * bodyW) {
      let lx = null;
      for (let y = minY; y <= Math.min(maxY, axY); y += 1) for (let x = minX; x < edgeL(y); x += 1) {
        if (mask[y * w + x]) { if (lx === null || x < lx.x - 2 || (x <= lx.x + 2 && y < lx.y && x <= lx.x)) lx = { x, y }; break; }
      }
      if (lx) best = lx;
    }
    // Long sleeve: the hem edge of the cuff is often slanted, so the farthest pixel is its lower corner. Take the OUTER
    // corner of the hem instead (like the short sleeve): among the pixels in the last part of the sleeve (the last 12 %
    // of its length) the outermost (leftmost) ones; of those, the one farthest from the shoulder point.
    else if (best) {
      const endD = bd - 0.12 * bd;
      let mx = Infinity;
      for (let y = minY; y <= maxY; y += 1) for (let x = minX; x < edgeL(y); x += 1) {
        if (mask[y * w + x] && Math.hypot(x - pts.shL.x, y - pts.shL.y) >= endD && x < mx) mx = x;
      }
      let c = null, cd = 0;
      for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= mx + 2; x += 1) {
        if (!mask[y * w + x] || x >= edgeL(y)) continue;
        const d = Math.hypot(x - pts.shL.x, y - pts.shL.y);
        if (d >= endD && d > cd) { cd = d; c = { x, y }; }
      }
      if (c) best = c;
    }
    if (best) pts.cuffL = best;
  }
  return pts;
}

// ---------------------------------------------------------------------------------------------------------------
// 5. points -> centimetres
// ---------------------------------------------------------------------------------------------------------------

const round05 = (v) => Math.round(v * 2) / 2;

/** Distance of point p from the infinite line a-b. */
function lineDist(p, a, b) {
  const L = dist(a, b) || 1;
  return Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / L;
}

/**
 * pts in px of the rectified picture; returns cm (rounded to 0.5):
 * chest/hem = flat width x 2 (full circumference), shoulder = seam to seam, length = top to the hem line,
 * sleeve = shoulder point to the cuff corner (only when pts.cuffL exists).
 */
export function measurementsFromPoints(pts, pxPerMm) {
  const cm = (px) => px / pxPerMm / 10;
  const m = {};
  if (pts.axL && pts.axR) m.chest = round05(cm(dist(pts.axL, pts.axR)) * 2);
  if (pts.shL && pts.shR) m.shoulder = round05(cm(dist(pts.shL, pts.shR)));
  if (pts.hemL && pts.hemR) m.hem = round05(cm(dist(pts.hemL, pts.hemR)) * 2);
  if (pts.top && pts.hemL && pts.hemR) m.length = round05(cm(lineDist(pts.top, pts.hemL, pts.hemR)));
  if (pts.shL && pts.cuffL) m.sleeve = round05(cm(dist(pts.shL, pts.cuffL)));
  return m;
}

/**
 * Chest much narrower (or wider) than the hem usually means the armpit points sit in the wrong place. Returns a message
 * for the admin, or '' when the numbers look plausible. `m` = measurementsFromPoints() result (chest and hem as circumference).
 */
export function chestHemWarning(m) {
  if (!m || !(m.chest > 0 && m.hem > 0)) return '';
  const ratio = m.chest / m.hem;
  if (ratio < 0.9) return `Check the orange Armpit points: the chest (${m.chest}) is ${Math.round((1 - ratio) * 100)}% narrower than the hem (${m.hem}). They should sit where the sleeve joins the body.`;
  if (ratio > 1.2) return `Check the orange Armpit points: the chest (${m.chest}) is ${Math.round((ratio - 1) * 100)}% wider than the hem (${m.hem}).`;
  return '';
}

/** Long sleeve much shorter than ~75 % of the garment length usually means the Cuff point is not at the end of the sleeve. */
export function sleeveWarning(m, sleeveType = 'long') {
  if (sleeveType !== 'long' || !m || !(m.sleeve > 0 && m.length > 0)) return '';
  if (m.sleeve / m.length >= 0.75) return '';
  return `Check the yellow Cuff point: the sleeve (${m.sleeve}) is short for a long sleeve (garment length ${m.length}). It should sit at the outer corner of the cuff.`;
}

/**
 * Shoulder width is 37-44 % of the chest circumference on all six tape-measured garments (T-shirt, puffer, blazer, hoodie,
 * cardigan, sweater). Far outside 33-48 % usually means the Shoulder points sit on the neckband or far down the sleeve.
 */
export function shoulderWarning(m) {
  if (!m || !(m.shoulder > 0 && m.chest > 0)) return '';
  const r = m.shoulder / m.chest;
  if (r < 0.33) return `Check the blue Shoulder points: the shoulder (${m.shoulder}) is only ${Math.round(r * 100)}% of the chest (${m.chest}), usually 37-44%. They belong where the sleeve seam meets the shoulder line, not on the collar.`;
  if (r > 0.48) return `Check the blue Shoulder points: the shoulder (${m.shoulder}) is ${Math.round(r * 100)}% of the chest (${m.chest}), usually 37-44%. They may sit too far down the sleeve.`;
  return '';
}
