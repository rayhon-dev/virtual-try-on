/**
 * bodyMeasure.js - body measurements from TWO photos (front + side), computed in the browser.
 *
 * Python analogy: a pure function module (like a numpy helper): no DOM, no network, no MediaPipe import. The page runs
 * MediaPipe and hands this module plain data; the photos themselves never leave the browser, only the resulting numbers
 * are saved to the profile.
 *
 * Input per view: { landmarks: [{x, y, visibility}] (MediaPipe pose, 33 points, x/y in 0..1),
 *                   mask: { data: Uint8Array (1 = body), width, height } }
 * Idea: height in cm -> pixels per cm; at a few body levels (found from the landmarks) the FRONT photo gives the body
 * WIDTH and the SIDE photo the body DEPTH; width x depth is treated as an ellipse -> circumference (Ramanujan).
 *
 * This is a first version. Every number that decides the accuracy lives in CONFIG so it can be tuned in one place after
 * comparing with a tape measure.
 */

import { rowProfile, predictFromProfiles, modelTestError, WEIGHT_RANGE_KG } from './bodyModel.js';

export const CONFIG = {
  // Where on the torso each level lies, as a fraction of (hip landmark y - shoulder landmark y) below the shoulders.
  levels: { chest: 0.22, waist: 0.65, hip: 1.1 },
  // Multiplies the ellipse circumference of each level (1 = no correction). Tune against a tape measure.
  circumferenceCoeff: { chest: 1.0, waist: 1.0, hip: 1.0 },
  // MediaPipe shoulder joints sit inside the body: outer shoulder width ~ joint span x this.
  shoulderFromJoints: 1.3,
  // Head top to floor in the mask is a bit more than the true height (hair, shoes) or less (bent knees): correction.
  heightFactor: 1.0,
  heightRangeCm: [140, 210],
  rowSpread: 0.012,            // rows within +-1.2 % of the body height around a level are averaged
  maxSpreadForHigh: 0.05,      // relative spread of those rows above which confidence drops
  frontMinShoulderRatio: 0.13, // shoulder joint span / body height pixels: front view has ~0.19, side view ~0.03
  sideMaxShoulderRatio: 0.09,
  maxShoulderTilt: 0.06,       // |dy| / span of the shoulders in the front photo
  maxLean: 0.06,               // horizontal offset of shoulders vs ankles, in body heights
  minContrast: 20,             // mean luminance difference body vs background
  maxWidthCm: { chest: 70, waist: 70, hip: 70 }, // wider than this = arms merged with the torso (or baggy clothes)
  minVisibility: 0.5,
  // Arms hanging beside the torso merge with it in the silhouette. In the FRONT photo they are cut out along the
  // shoulder-elbow-wrist lines before the width is read: a band of this radius around each arm line is erased.
  eraseArms: true,
  armRadiusCm: 4.5,
  armStart: 0.2,               // the erased band starts this far from the shoulder joint towards the elbow (the joint itself is inside the torso)
  minEdgeGap: 0.004,           // free space above the head / below the feet, as a fraction of the picture height
};

const LM = { nose: 0, lShoulder: 11, rShoulder: 12, lHip: 23, rHip: 24, lAnkle: 27, rAnkle: 28 };
const KEYS = ['chest', 'waist', 'hip'];
const round05 = (v) => Math.round(v * 2) / 2;

/** Ramanujan's approximation of an ellipse circumference with full axes `width` and `depth` (same unit). */
export function ellipseCircumference(width, depth) {
  const a = width / 2, b = depth / 2;
  return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
}

/** First and last mask row that contains body pixels, or null. */
export function bodyExtent(mask) {
  const { data, width, height } = mask;
  let top = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    let any = false;
    for (let x = 0, o = y * width; x < width; x++) if (data[o + x]) { any = true; break; }
    if (any) { if (top < 0) top = y; bottom = y; }
  }
  return top < 0 ? null : { top, bottom: bottom + 1 };
}

/** Width in pixels of the body run that contains (or is nearest to) column cx on row y. 0 when the row is empty. */
export function runWidthAt(mask, y, cx) {
  const { data, width, height } = mask;
  if (y < 0 || y >= height) return 0;
  const o = y * width;
  const reach = Math.round(width * 0.2);
  let x = Math.round(cx), found = -1;
  for (let d = 0; d <= reach && found < 0; d++) {
    if (x - d >= 0 && data[o + x - d]) found = x - d;
    else if (x + d < width && data[o + x + d]) found = x + d;
  }
  if (found < 0) return 0;
  let l = found, r = found;
  while (l > 0 && data[o + l - 1]) l--;
  while (r < width - 1 && data[o + r + 1]) r++;
  return r - l + 1;
}

/** Average run width over rows around y (fraction of body height). Returns { mean, spread } in pixels / relative. */
function sampleWidth(mask, yPx, cxPx, bodyPx) {
  const half = Math.max(1, Math.round(bodyPx * CONFIG.rowSpread));
  const widths = [];
  for (let dy = -half; dy <= half; dy++) {
    const w = runWidthAt(mask, Math.round(yPx + dy), cxPx);
    if (w > 0) widths.push(w);
  }
  if (!widths.length) return { mean: 0, spread: 1 };
  const mean = widths.reduce((s, v) => s + v, 0) / widths.length;
  const spread = (Math.max(...widths) - Math.min(...widths)) / mean;
  return { mean, spread };
}

const mid = (lm, a, b) => ({ x: (lm[a].x + lm[b].x) / 2, y: (lm[a].y + lm[b].y) / 2 });
const visible = (lm, idx) => idx.every((i) => lm[i] && (lm[i].visibility ?? 1) >= CONFIG.minVisibility);
// Side view: the far side of the body is hidden behind the near side, so its landmarks have low visibility.
// Of each left/right pair one visible landmark is enough (the other one is still estimated at the right place).
const visibleOnePerPair = (lm, pairs) => pairs.every(([a, b]) => [a, b].some((i) => lm[i] && (lm[i].visibility ?? 1) >= CONFIG.minVisibility));

/** Copy of the mask without the arms: a band of armRadiusCm around shoulder->elbow->wrist (both sides). */
export function eraseArms(mask, lm, pxPerCm) {
  const { width, height } = mask;
  const data = Uint8Array.from(mask.data);
  const r = Math.max(2, Math.round(CONFIG.armRadiusCm * pxPerCm));
  const P = (i) => ({ x: lm[i].x * width, y: lm[i].y * height });
  const erase = (a, b) => {
    const len = Math.hypot(b.x - a.x, b.y - a.y), steps = Math.max(1, Math.ceil(len));
    for (let k = 0; k <= steps; k++) {
      const cx = a.x + (b.x - a.x) * k / steps, cy = a.y + (b.y - a.y) * k / steps;
      for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(height - 1, Math.ceil(cy + r)); y++) {
        const dx = Math.floor(Math.sqrt(Math.max(0, r * r - (y - cy) * (y - cy))));
        for (let x = Math.max(0, Math.floor(cx - dx)); x <= Math.min(width - 1, Math.ceil(cx + dx)); x++) data[y * width + x] = 0;
      }
    }
  };
  for (const [sh, el, wr] of [[11, 13, 15], [12, 14, 16]]) {
    if (!visible(lm, [sh, el, wr])) continue;
    const s0 = P(sh), e = P(el), w = P(wr);
    erase({ x: s0.x + (e.x - s0.x) * CONFIG.armStart, y: s0.y + (e.y - s0.y) * CONFIG.armStart }, e);
    erase(e, w);
  }
  return { data, width, height };
}

/** Shared facts about one view: body pixels, scale, landmark levels. */
function viewFacts(view, heightCm) {
  const { landmarks: lm, mask } = view;
  const ext = bodyExtent(mask);
  if (!ext) return null;
  const bodyPx = (ext.bottom - ext.top);
  const pxPerCm = bodyPx / (heightCm * CONFIG.heightFactor);
  const sh = mid(lm, LM.lShoulder, LM.rShoulder);
  const hip = mid(lm, LM.lHip, LM.rHip);
  const torso = (hip.y - sh.y) * mask.height;
  const jointSpan = Math.hypot((lm[LM.lShoulder].x - lm[LM.rShoulder].x) * mask.width, (lm[LM.lShoulder].y - lm[LM.rShoulder].y) * mask.height);
  const ankle = mid(lm, LM.lAnkle, LM.rAnkle);
  return { ext, bodyPx, pxPerCm, sh, hip, torso, jointSpan, ankle, mask, lm };
}

const levelY = (f, key) => f.sh.y * f.mask.height + CONFIG.levels[key] * f.torso;

/**
 * Checks that two photos can be used. Returns { errors: [...], warnings: [...] } (plain sentences for the user).
 * Errors block the measurement, warnings only lower the confidence.
 */
export function validatePair({ front, side, heightCm, allowEdgeTouch = false }) {
  const errors = [], warnings = [];
  const [hMin, hMax] = CONFIG.heightRangeCm;
  if (!(heightCm >= hMin && heightCm <= hMax)) errors.push(`Enter your height (${hMin}-${hMax} cm) first: it is the ruler for both photos.`);
  if (!front) errors.push('The front photo is missing.');
  if (!side) errors.push('The side photo is missing.');
  if (!front || !side) return { errors, warnings };

  const seen = {};
  for (const [name, view] of [['front', front], ['side', side]]) {
    const lm = view.landmarks;
    const wholeBody = lm && lm.length >= 33 && (name === 'side'
      ? visible(lm, [LM.nose]) && visibleOnePerPair(lm, [[LM.lShoulder, LM.rShoulder], [LM.lHip, LM.rHip], [LM.lAnkle, LM.rAnkle]])
      : visible(lm, [LM.nose, LM.lShoulder, LM.rShoulder, LM.lHip, LM.rHip, LM.lAnkle, LM.rAnkle]));
    if (!wholeBody) {
      errors.push(`The ${name} photo must show the whole body, head to feet, in one piece.`);
      continue;
    }
    const f = viewFacts(view, hMin);
    if (!f) { errors.push(`No person found in the ${name} photo.`); continue; }
    const topGap = f.ext.top / view.mask.height, bottomGap = 1 - f.ext.bottom / view.mask.height;   // free space above the head / below the feet
    if (topGap < CONFIG.minEdgeGap || bottomGap < CONFIG.minEdgeGap) {
      const where = [topGap < CONFIG.minEdgeGap ? `head (${(topGap * 100).toFixed(1)} % free above)` : '', bottomGap < CONFIG.minEdgeGap ? `feet (${(bottomGap * 100).toFixed(1)} % free below)` : ''].filter(Boolean).join(' and ');
      (allowEdgeTouch ? warnings : errors).push(`In the ${name} photo the ${where} touch the edge: step back so the whole body fits with a little space around (at least ${(CONFIG.minEdgeGap * 100).toFixed(1)} % of the picture height).`);
    }
    seen[name] = f;
  }
  if (errors.length) return { errors, warnings };

  const ff = seen.front, fs = seen.side;
  const frontRatio = ff.jointSpan / ff.bodyPx, sideRatio = fs.jointSpan / fs.bodyPx;
  if (frontRatio < CONFIG.frontMinShoulderRatio) errors.push('In the front photo you are not facing the camera: stand straight, shoulders towards the camera.');
  if (sideRatio > CONFIG.sideMaxShoulderRatio) errors.push('In the side photo you are not turned fully sideways: shoulders must be one behind the other.');
  const tilt = Math.abs(front.landmarks[LM.lShoulder].y - front.landmarks[LM.rShoulder].y) * front.mask.height / ff.jointSpan;
  if (tilt > CONFIG.maxShoulderTilt) warnings.push('Your shoulders are not level in the front photo (or the camera is tilted).');
  for (const [name, f] of [['front', ff], ['side', fs]]) {
    const lean = Math.abs(f.sh.x - f.ankle.x) * f.mask.width / f.bodyPx;
    if (lean > CONFIG.maxLean) warnings.push(`In the ${name} photo you lean, or the camera is not held level (vertical).`);
  }
  return { errors, warnings };
}

/** Mean luminance difference between body and background pixels. rgba = Uint8ClampedArray of the same size as the mask. */
export function maskContrast(rgba, mask) {
  let inSum = 0, inN = 0, outSum = 0, outN = 0;
  const n = mask.width * mask.height;
  for (let i = 0; i < n; i += 7) {          // every 7th pixel is plenty
    const lum = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
    if (mask.data[i]) { inSum += lum; inN++; } else { outSum += lum; outN++; }
  }
  if (!inN || !outN) return 0;
  return Math.abs(inSum / inN - outSum / outN);
}

/**
 * The measurement. Returns { measurements: {shoulder, chest, waist, hip} (cm, 0.5 steps; a key is missing when it
 * could not be measured), confidence: {key: 'low'|'medium'|'high'}, warnings: [...], errors: [...] }.
 */
export function measureBody({ front, side, heightCm, allowEdgeTouch = false, weightKg, gender }) {
  // With weight + gender the trained model is used (silhouette widths/depths -> measurements, see bodyModel.js).
  // Without them the first version (ellipse formula) runs; it is kept for the benchmark page only.
  const useModel = weightKg != null || gender != null;
  // allowEdgeTouch: for experiments with photos that cannot be retaken. The height ruler is then too short, so numbers come out a little too large.
  const check = validatePair({ front, side, heightCm, allowEdgeTouch });
  const warnings = [...check.warnings];
  if (check.errors.length) return { measurements: {}, confidence: {}, warnings, errors: check.errors };

  if (useModel) return measureWithModel({ front, side, heightCm, weightKg, gender, warnings });

  const ff = viewFacts(front, heightCm), fs = viewFacts(side, heightCm);
  const frontMask = CONFIG.eraseArms ? eraseArms(front.mask, front.landmarks, ff.pxPerCm) : front.mask;
  const measurements = {}, confidence = {};
  const details = { pxPerCm: { front: ff.pxPerCm, side: fs.pxPerCm }, levels: {} };

  // Shoulder: joint span from the front photo, widened to the outer shoulder edge.
  measurements.shoulder = round05((ff.jointSpan / ff.pxPerCm) * CONFIG.shoulderFromJoints);
  confidence.shoulder = 'medium';

  for (const key of KEYS) {
    const wf = sampleWidth(frontMask, levelY(ff, key), ff.sh.x * front.mask.width, ff.bodyPx);
    const ds = sampleWidth(side.mask, levelY(fs, key), fs.sh.x * side.mask.width, fs.bodyPx);
    const widthCm = wf.mean / ff.pxPerCm, depthCm = ds.mean / fs.pxPerCm;
    details.levels[key] = { frontY: levelY(ff, key) / front.mask.height, sideY: levelY(fs, key) / side.mask.height, widthCm: +widthCm.toFixed(1), depthCm: +depthCm.toFixed(1) };
    if (!wf.mean || !ds.mean) { warnings.push(`Could not measure the ${key}: the body outline is missing at that height.`); continue; }
    measurements[key] = round05(ellipseCircumference(widthCm, depthCm) * CONFIG.circumferenceCoeff[key]);
    let level = 'high';
    if (Math.max(wf.spread, ds.spread) > CONFIG.maxSpreadForHigh) level = 'medium';
    if (widthCm > CONFIG.maxWidthCm[key]) {
      level = 'low';
      warnings.push(`The ${key} looks too wide: arms touching the body or baggy clothes inflate the result.`);
    }
    confidence[key] = level;
  }
  // Until the coefficients are checked against a tape measure nothing is called "high".
  if (CONFIG.unverified !== false) for (const k of Object.keys(confidence)) if (confidence[k] === 'high') confidence[k] = 'medium';
  warnings.push('Tight clothes give the best result; baggy clothes make every number too large. Check the values with a tape measure.');
  details.frontMask = frontMask;   // for the debug picture
  return { measurements, confidence, warnings, errors: [], details };
}

/** MediaPipe segmentation (Float32Array of 0..1) -> Uint8 mask view { data, width, height }. */
export function maskFromFloat(float32, width, height, threshold = 0.5) {
  const data = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) data[i] = float32[i] >= threshold ? 1 : 0;
  return { data, width, height };
}

/** The trained model: widths (front, arms cut out) and depths (side) at fixed rows of the body + height + weight + gender. */
function measureWithModel({ front, side, heightCm, weightKg, gender, warnings }) {
  const [wMin, wMax] = WEIGHT_RANGE_KG;
  const errors = [];
  if (!(weightKg >= wMin && weightKg <= wMax)) errors.push(`Enter your weight (${wMin}-${wMax} kg) first: the measurement uses it.`);
  if (gender !== 'female' && gender !== 'male') errors.push('Choose your gender first: the measurement uses it.');
  if (errors.length) return { measurements: {}, confidence: {}, warnings, errors };

  const ff = viewFacts(front, heightCm);
  const frontMask = CONFIG.eraseArms ? eraseArms(front.mask, front.landmarks, ff.pxPerCm) : front.mask;
  const widths = rowProfile(frontMask, heightCm), depths = rowProfile(side.mask, heightCm);
  if (!widths || !depths) return { measurements: {}, confidence: {}, warnings, errors: ['Could not outline the body in a photo.'] };
  const raw = predictFromProfiles({ gender, heightCm, weightKg, widths, depths });
  const measurements = {}, confidence = {};
  for (const [key, value] of Object.entries(raw)) { measurements[key] = round05(value); confidence[key] = 'medium'; }
  // Shoulder: the model reads the outline at shoulder height, but the arm cut-out also removes the outer shoulder edge when the arms
  // hang beside the body (first real test: 30 cm instead of 38). The joint span x 1.3 was within 1-2 cm, so that is used.
  measurements.shoulder = round05((ff.jointSpan / ff.pxPerCm) * CONFIG.shoulderFromJoints);
  // Arm and torso length are not predicted by the trained model; they come from the front-photo landmarks (joint centres):
  //  - arm: shoulder -> elbow -> wrist, blended with the typical 0.35 x height (a tape measures from the bony shoulder tip to the wrist
  //    bone, joint centres alone give ~7 cm too little; same formula the avatar-photo estimator used, checked on one real person only)
  //  - torso: shoulder midpoint -> hip midpoint (+4 cm: the tape ends at the widest part of the hips, below the hip joint)
  try {
    const lm = front.landmarks, W = front.mask.width, H = front.mask.height;
    const P = (i) => ({ x: lm[i].x * W, y: lm[i].y * H });
    const ok = (i) => lm[i] && (lm[i].visibility ?? 1) >= CONFIG.minVisibility;
    const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    if ([11, 13, 15, 12, 14, 16].every(ok)) {
      const armPx = (d(P(11), P(13)) + d(P(13), P(15)) + d(P(12), P(14)) + d(P(14), P(16))) / 2;
      measurements.armLength = round05(0.5 * (armPx / ff.pxPerCm + 5) + 0.5 * (0.35 * heightCm));
      confidence.armLength = 'low';
    }
    measurements.torsoLength = round05(ff.torso / ff.pxPerCm + 4);
    confidence.torsoLength = 'low';
  } catch (_) { /* leave them empty: the user types them */ }
  const err = modelTestError(gender);
  warnings.push(`Typical error on the public test people: about ${Math.round(err.chest)}-${Math.round(Math.max(err.waist, err.chest))} cm for chest and waist, ${Math.round(err.hip)} cm for hips. On our own photos waist and hip were off by up to 6-7 cm (slimmer people come out wider, fuller people narrower), so please check the values with a tape measure. Arm and torso length are rough.`);
  return { measurements, confidence, warnings, errors: [], details: { frontMask, widths, depths, model: true } };
}
