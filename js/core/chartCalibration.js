/**
 * chartCalibration.js - makes the size chart agree with the garment PHOTO.
 *
 * Why: the picture of a garment is drawn at real scale from its photo on the mannequin, but the "fits / too small" verdict
 * and the sizes come from the size chart, which was estimated by AI and often disagrees with the photo (a coat chart said
 * 51 cm, the photo shows 65 cm). The picture and the verdict then describe two different garments.
 *
 * Here the reference size's LENGTH is replaced by the length measured on the photo (collar -> hem, converted to cm with the
 * mannequin scale = torso px / mannequinTorsoCm). Every other size keeps its own difference to the reference size.
 * Nothing is saved: the stored garment is not changed, the corrected copy is used for drawing and for the verdict.
 *
 * Pure functions (no DOM), tested in Node: tests/chartCalibration.test.mjs.
 */

const DEFAULT_MANNEQUIN_TORSO_CM = 46;
const SANE_LENGTH_CM = [30, 110];

/**
 * Lowest garment row in the centre columns (+-5 cm around the mannequin's mid-shoulder line) of the garment image.
 * This is the REAL hem. The saved hem anchors cannot be trusted for this: on the pink sweater they sit on the sleeve
 * cuffs (y=620) while the sweater ends at y=560. `alpha` = Uint8 alpha channel (W x H). Returns a row or null.
 */
export function hemRowFromAlpha(alpha, W, H, garment, thr = 128) {
  const rp = garment?.refPose;
  if (!alpha || !rp?.l11 || !rp?.l12 || !rp?.l23 || !rp?.l24) return null;
  const midX = (rp.l11.x + rp.l12.x) / 2, shY = (rp.l11.y + rp.l12.y) / 2;
  const torsoPx = (rp.l23.y + rp.l24.y) / 2 - shY;
  const pxCm = torsoPx / (Number(garment.mannequinTorsoCm) || DEFAULT_MANNEQUIN_TORSO_CM);
  if (!(pxCm > 0)) return null;
  const xa = Math.max(0, Math.round(midX - 5 * pxCm)), xb = Math.min(W - 1, Math.round(midX + 5 * pxCm));
  for (let y = H - 1; y > Math.round(shY); y--) {
    for (let x = xa; x <= xb; x++) if (alpha[y * W + x] >= thr) return y;
  }
  return null;
}

/**
 * Real collar top: the topmost garment row in the centre columns (+-6 cm), above the shoulder-joint line + 10 cm.
 * Returns how many cm it stands above the shoulder-joint line, or null. (The saved collar anchors are 0-7 cm off.)
 */
export function collarTopRiseFromAlpha(alpha, W, H, garment, thr = 128) {
  const rp = garment?.refPose;
  if (!alpha || !rp?.l11 || !rp?.l12 || !rp?.l23 || !rp?.l24) return null;
  const shY = (rp.l11.y + rp.l12.y) / 2, midX = (rp.l11.x + rp.l12.x) / 2;
  const pxCm = ((rp.l23.y + rp.l24.y) / 2 - shY) / (Number(garment.mannequinTorsoCm) || DEFAULT_MANNEQUIN_TORSO_CM);
  if (!(pxCm > 0)) return null;
  const xa = Math.max(0, Math.round(midX - 6 * pxCm)), xb = Math.min(W - 1, Math.round(midX + 6 * pxCm));
  for (let y = 0; y < Math.min(H, Math.round(shY + 10 * pxCm)); y++) {
    for (let x = xa; x <= xb; x++) if (alpha[y * W + x] >= thr) return (shY - y) / pxCm;
  }
  return null;
}

/** Length collar -> hem in cm measured on the garment photo, or null when the data are missing or implausible.
 *  `hemYpx` (from hemRowFromAlpha) wins over the saved hem anchors. */
export function photoLengthCm(garment, hemYpx = null) {
  const a = garment?.anchors, rp = garment?.refPose;
  if (!a?.collarL || !a?.collarR || (hemYpx == null && (!a?.hemL || !a?.hemR)) || !rp?.l11 || !rp?.l12 || !rp?.l23 || !rp?.l24) return null;
  const torsoPx = (rp.l23.y + rp.l24.y) / 2 - (rp.l11.y + rp.l12.y) / 2;
  const pxPerCm = torsoPx / (Number(garment.mannequinTorsoCm) || DEFAULT_MANNEQUIN_TORSO_CM);
  if (!(pxPerCm > 0)) return null;
  const hemY = hemYpx != null ? hemYpx : (a.hemL[1] + a.hemR[1]) / 2;
  const cm = (hemY - (a.collarL[1] + a.collarR[1]) / 2) / pxPerCm;
  return cm >= SANE_LENGTH_CM[0] && cm <= SANE_LENGTH_CM[1] ? cm : null;
}

/** How far the collar sits above the shoulder-joint line in the photo, in cm (the size-chart length counts from the collar). */
export function collarRiseCm(garment) {
  const a = garment?.anchors, rp = garment?.refPose;
  if (!a?.collarL || !a?.collarR || !rp?.l11 || !rp?.l12 || !rp?.l23 || !rp?.l24) return null;
  const torsoPx = (rp.l23.y + rp.l24.y) / 2 - (rp.l11.y + rp.l12.y) / 2;
  const pxPerCm = torsoPx / (Number(garment.mannequinTorsoCm) || DEFAULT_MANNEQUIN_TORSO_CM);
  if (!(pxPerCm > 0)) return null;
  return ((rp.l11.y + rp.l12.y) / 2 - (a.collarL[1] + a.collarR[1]) / 2) / pxPerCm;
}

/** Shoulder-anchor span on the garment photo in cm (what is DRAWN; the chart's shoulder is a tape measure, often 5-10 cm wider on drop-shoulder knits). */
export function photoShoulderCm(garment) {
  const a = garment?.anchors, rp = garment?.refPose;
  if (!a?.shoulderL || !a?.shoulderR || !rp?.l11 || !rp?.l12 || !rp?.l23 || !rp?.l24) return null;
  const pxPerCm = ((rp.l23.y + rp.l24.y) / 2 - (rp.l11.y + rp.l12.y) / 2) / (Number(garment.mannequinTorsoCm) || DEFAULT_MANNEQUIN_TORSO_CM);
  if (!(pxPerCm > 0)) return null;
  const cm = Math.abs(a.shoulderR[0] - a.shoulderL[0]) / pxPerCm;
  return cm >= 20 && cm <= 80 ? cm : null;
}

/**
 * Returns the garment with corrected `length` values in garment.sizes (a copy; the input is not changed).
 * `garment.chartCalibration` tells what was done: { from, to } of the reference size, or { skipped: reason }.
 */
export function calibrateChartToPhoto(garment, refSize, hemYpx = null, collarTopRise = null) {
  const sizes = garment?.sizes;
  if (!sizes || !Object.keys(sizes).length) return garment;
  const ref = sizes[refSize] ? refSize : Object.keys(sizes)[0];
  const shoulderCm = photoShoulderCm(garment);
  const refLen = sizes[ref]?.length;
  const photo = photoLengthCm(garment, hemYpx);
  if (!(refLen > 0)) return { ...garment, chartCalibration: { skipped: 'no reference length in the chart', photoShoulderCm: shoulderCm, collarTopRise } };
  if (photo == null) return { ...garment, chartCalibration: { skipped: 'photo length not measurable', photoShoulderCm: shoulderCm, collarTopRise } };
  const fixed = {};
  for (const [name, chart] of Object.entries(sizes)) {
    fixed[name] = typeof chart.length === 'number' ? { ...chart, length: Math.round((photo + (chart.length - refLen)) * 2) / 2 } : { ...chart };
  }
  return { ...garment, sizes: fixed, chartCalibration: { ref, from: refLen, to: Math.round(photo * 2) / 2, photoShoulderCm: shoulderCm, collarTopRise } };
}
