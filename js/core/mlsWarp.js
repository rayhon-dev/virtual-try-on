/**
 * mlsWarp.js — Moving Least Squares (Similarity) image deformation
 * Based on Schaefer, McPhail, Warren (2006) "Image Deformation Using Moving Least Squares".
 * Pure math module (no DOM) so it can be unit-tested directly in Node.
 */

/**
 * Deform a single 2D point using Weighted Similarity Moving Least Squares.
 *
 * @param {Array<{x: number, y: number, weight?: number}>} controlSrc - Control points in source coords
 * @param {Array<{x: number, y: number}>} controlDst - Corresponding target points in destination coords
 * @param {{x: number, y: number}} point - Query point in source coords
 * @param {object} [options]
 * @param {number} [options.alpha=1.0] - Distance falloff exponent (weight = w_i / |p_i - v|^(2*alpha))
 * @returns {{x: number, y: number}}
 */
export function mlsWarp(controlSrc, controlDst, point, options = {}) {
  const n = Math.min(controlSrc?.length || 0, controlDst?.length || 0);
  if (n === 0) return { x: point.x, y: point.y };

  const alpha = options.alpha ?? 1.0;
  const weights = new Float64Array(n);
  let totalW = 0;
  let pStarX = 0;
  let pStarY = 0;
  let qStarX = 0;
  let qStarY = 0;

  for (let i = 0; i < n; i++) {
    const p = controlSrc[i];
    const q = controlDst[i];
    const dx = point.x - p.x;
    const dy = point.y - p.y;
    const d2 = dx * dx + dy * dy;

    // Exact interpolation when query lands on a control point
    if (d2 < 1e-6) {
      return { x: q.x, y: q.y };
    }

    const baseW = p.weight ?? 1.0;
    const w = alpha === 1.0 ? baseW / d2 : baseW / Math.pow(d2, alpha);
    weights[i] = w;
    totalW += w;
    pStarX += w * p.x;
    pStarY += w * p.y;
    qStarX += w * q.x;
    qStarY += w * q.y;
  }

  if (totalW <= 1e-12) return { x: point.x, y: point.y };
  pStarX /= totalW;
  pStarY /= totalW;
  qStarX /= totalW;
  qStarY /= totalW;

  const vx = point.x - pStarX;
  const vy = point.y - pStarY;

  let muS = 0;
  let rx = 0;
  let ry = 0;

  for (let i = 0; i < n; i++) {
    const w = weights[i];
    const px = controlSrc[i].x - pStarX;
    const py = controlSrc[i].y - pStarY;
    const qx = controlDst[i].x - qStarX;
    const qy = controlDst[i].y - qStarY;

    muS += w * (px * px + py * py);

    const pDotV = px * vx + py * vy;
    const pPerpDotV = -py * vx + px * vy;
    rx += w * (qx * pDotV - qy * pPerpDotV);
    ry += w * (qy * pDotV + qx * pPerpDotV);
  }

  if (muS < 1e-6) {
    return { x: qStarX + vx, y: qStarY + vy };
  }

  return {
    x: qStarX + rx / muS,
    y: qStarY + ry / muS
  };
}

/**
 * Signed 2D cross product (b - a) x (c - a).
 * Positive when (a, b, c) is clockwise in screen coords (x right, y down).
 */
function signedArea2(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/**
 * Check whether any triangle in a warped (gridRows+1) x (gridCols+1) mesh has flipped orientation.
 * Used as a safety guard to fall back to the old warp if MLS folds the mesh.
 */
export function hasFlippedTriangles(gridVertices, gridRows, gridCols) {
  const stride = gridCols + 1;
  for (let r = 0; r < gridRows; r++) {
    for (let c = 0; c < gridCols; c++) {
      const tl = gridVertices[r * stride + c];
      const tr = gridVertices[r * stride + c + 1];
      const bl = gridVertices[(r + 1) * stride + c];
      const br = gridVertices[(r + 1) * stride + c + 1];
      if (!tl || !tr || !bl || !br) continue;
      // Same two triangles drawn by drawTexturedTriangle: (TL, TR, BL) and (TR, BR, BL)
      if (signedArea2(tl, tr, bl) < -1e-3 || signedArea2(tr, br, bl) < -1e-3) {
        return true;
      }
    }
  }
  return false;
}
