/**
 * bodyModel.js - body measurements from the body outline (silhouette) + height + weight + gender.
 *
 * Python analogy: sklearn's Ridge.predict written by hand. The coefficients were fitted on the public BodyM dataset
 * (thousands of people with front/side silhouettes and tape measurements) by tools/bodym/fit.py and exported to
 * bodyModelData.js. Pure functions: no DOM, no network.
 *
 * The WIDTH rows (front photo) and DEPTH rows (side photo) are read at fixed fractions of the body height, counted from
 * the top of the head - exactly like tools/bodym/extract.py, so a number here means what it meant in training.
 */
import { BODY_MODEL } from './bodyModelData.js';

export const MODEL_TARGETS = { chest: 'chest', waist: 'waist', hip: 'hip', shoulder: 'shoulder-breadth' };
export const WEIGHT_RANGE_KG = [30, 250];

/** Python's round(): halves go to the even number (Math.round sends them up), so rows match tools/bodym/extract.py. */
function roundHalfEven(v) {
  const f = Math.floor(v), diff = v - f;
  if (diff === 0.5) return f % 2 === 0 ? f : f + 1;
  return Math.round(v);
}

/** First and last row (inclusive) of the body in a { data, width, height } mask, or null. */
function rowsOf(mask) {
  const { data, width, height } = mask;
  let top = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    const o = y * width;
    let any = false;
    for (let x = 0; x < width; x++) if (data[o + x]) { any = true; break; }
    if (any) { if (top < 0) top = y; bottom = y; }
  }
  return top < 0 ? null : { top, bottom };
}

/** Width (px) of the run of body pixels in row y that contains column cx, else the run whose centre is nearest. */
function nearestRunWidth(mask, y, cx) {
  const { data, width, height } = mask;
  if (y < 0 || y >= height) return 0;
  const o = y * width;
  let best = 0, bestDist = Infinity, x = 0;
  while (x < width) {
    if (!data[o + x]) { x++; continue; }
    const start = x;
    while (x < width && data[o + x]) x++;
    const end = x - 1;
    const dist = cx >= start && cx <= end ? -1 : Math.abs((start + end) / 2 - cx);
    if (dist < bestDist) { bestDist = dist; best = end - start + 1; }
  }
  return best;
}

/**
 * Widths in cm at each fraction of the body height (from the top of the head).
 * `avgRows`: rows above and below that are averaged; default = 0.22 % of the body height (at least 1).
 * Returns null when the mask is empty.
 */
export function rowProfile(mask, heightCm, { fractions = BODY_MODEL.fractions, avgRows } = {}) {
  const ext = rowsOf(mask);
  if (!ext) return null;
  const bodyPx = ext.bottom - ext.top + 1;
  const pxPerCm = bodyPx / heightCm;
  const bandFrom = ext.top + Math.trunc(0.3 * (ext.bottom - ext.top));
  const bandTo = ext.top + Math.trunc(0.55 * (ext.bottom - ext.top));
  let sum = 0, n = 0;
  for (let x = 0; x < mask.width; x++) {
    let any = false;
    for (let y = bandFrom; y < bandTo; y++) if (mask.data[y * mask.width + x]) { any = true; break; }
    if (any) { sum += x; n++; }
  }
  if (!n) return null;
  const cx = sum / n;
  const half = avgRows ?? Math.max(1, Math.round(bodyPx * BODY_MODEL.avgRowsFraction));
  return fractions.map((f) => {
    const y0 = roundHalfEven(ext.top + f * (ext.bottom - ext.top));
    let total = 0;
    for (let d = -half; d <= half; d++) total += nearestRunWidth(mask, y0 + d, cx);
    return total / (2 * half + 1) / pxPerCm;
  });
}

/**
 * Predicts { chest, waist, hip, shoulder } in cm (unrounded).
 * widths / depths: arrays from rowProfile (front / side photo).
 */
export function predictFromProfiles({ gender, heightCm, weightKg, widths, depths }) {
  const models = BODY_MODEL.models[gender];
  if (!models) throw new Error(`No body model for gender "${gender}"`);
  const bmi = weightKg / ((heightCm / 100) ** 2);
  const x = [...widths, ...depths, heightCm, weightKg, bmi];
  const out = {};
  for (const [key, target] of Object.entries(MODEL_TARGETS)) {
    const m = models[target];
    let y = m.intercept;
    for (let i = 0; i < x.length; i++) y += ((x[i] - m.mu[i]) / m.sd[i]) * m.coef[i];
    out[key] = y;
  }
  return out;
}

/** Typical error (cm) of each prediction on people the model has never seen (BodyM test set). */
export function modelTestError(gender) {
  const models = BODY_MODEL.models[gender];
  if (!models) return null;
  return Object.fromEntries(Object.entries(MODEL_TARGETS).map(([key, target]) => [key, models[target].testMaeCm]));
}
