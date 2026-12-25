/**
 * sizeLabels.js — shop size labels as printed ("XS", "S-M", "M-L", "3XL", "44"), their order, and template rows for them.
 * Pure (no DOM) so it can be unit-tested in Node.
 *
 * The chart is keyed by the label the SHOP prints. The order is explicit (garment.sizeOrder) or derived from the labels.
 */

const BASE = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL'];
const ALIASES = { '2XL': 'XXL', XXXL: '3XL', XXXXL: '4XL', XXXXXL: '5XL', '2XS': 'XXS' };
const FIELDS = ['chest', 'waist', 'shoulder', 'sleeve', 'length', 'hem'];

/** "s / m" -> "S-M", "2xl" -> "XXL", " m – l " -> "M-L". Returns '' for empty input. */
export function normalizeLabel(raw) {
  let s = String(raw ?? '').trim().toUpperCase();
  if (!s) return '';
  // "XXL (2XL)": the bracket is just another name of the same size: keep the first name
  s = s.replace(/\s*[(\[][^)\]]*[)\]]\s*/g, ' ').trim();
  s = s.replace(/[–—−]/g, '-').replace(/\s*[\/\\|,;]\s*/g, '-').replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ');
  return s.split('-').map((t) => ALIASES[t] || t).join('-');
}

/** True when the text looks like a size label (letters sizes, grouped like "S-M", or a 2-3 digit number). */
export function isSizeLabel(raw) {
  const n = normalizeLabel(raw);
  if (!n) return false;
  return n.split('-').every((t) => BASE.includes(t) || /^\d{2,3}$/.test(t));
}

/** Position on the XXS..5XL scale (average for "S-M"), or null for numeric labels like "44". */
export function rankOfLabel(raw) {
  const tokens = normalizeLabel(raw).split('-').filter(Boolean);
  if (!tokens.length) return null;
  const ranks = tokens.map((t) => BASE.indexOf(t));
  if (ranks.some((r) => r < 0)) return null;
  return ranks.reduce((a, b) => a + b, 0) / ranks.length;
}

/** Sort labels from smallest to largest. Keeps the given order when ranks are unknown (numeric labels sort by value). */
export function sortLabels(labels) {
  const items = labels.map((label, i) => ({ label, i, rank: rankOfLabel(label), num: parseFloat(normalizeLabel(label)) }));
  const allRanked = items.every((x) => x.rank !== null);
  const allNumeric = items.every((x) => Number.isFinite(x.num));
  if (allRanked) items.sort((a, b) => a.rank - b.rank || a.i - b.i);
  else if (allNumeric) items.sort((a, b) => a.num - b.num || a.i - b.i);
  return items.map((x) => x.label);
}

/** Size names of a garment from smallest to largest: explicit sizeOrder first, then anything else sorted by label. */
export function orderedSizeNames(sizes, sizeOrder) {
  const keys = Object.keys(sizes || {});
  const first = Array.isArray(sizeOrder) ? sizeOrder.filter((k) => keys.includes(k)) : [];
  const rest = sortLabels(keys.filter((k) => !first.includes(k)));
  return [...first, ...rest];
}

/** The size used when a garment has no explicit "looks like" size: the stored refSize, else M, else the middle size. */
export function defaultSizeKey(sizes, sizeOrder, refSize) {
  const names = orderedSizeNames(sizes, sizeOrder);
  if (refSize && names.includes(refSize)) return refSize;
  if (names.includes('M')) return 'M';
  return names[Math.floor((names.length - 1) / 2)] || null;
}

/**
 * Template row for ANY label. templateSizes has S, M, L, XL; other labels are placed on the same scale
 * (XS below S, XXL/3XL above XL, "S-M" between S and M) and interpolated/extrapolated linearly per field.
 * Numeric labels ("44") are spread over the template range by their position (index of count).
 */
export function templateRowFor(templateSizes, label, index = 0, count = 1) {
  const pts = Object.keys(templateSizes || {})
    .map((k) => ({ rank: rankOfLabel(k), row: templateSizes[k] }))
    .filter((p) => p.rank !== null)
    .sort((a, b) => a.rank - b.rank);
  if (!pts.length) return {};
  let r = rankOfLabel(label);
  if (r === null) {
    const lo = pts[0].rank, hi = pts[pts.length - 1].rank;
    r = count > 1 ? lo + ((hi - lo) * index) / (count - 1) : (lo + hi) / 2;
  }
  if (pts.length === 1) return { ...pts[0].row };
  // segment: use the two nearest template points around r (or the last/first two when outside)
  let a = pts[0], b = pts[1];
  for (let i = 0; i < pts.length - 1; i++) {
    a = pts[i]; b = pts[i + 1];
    if (r <= b.rank) break;
  }
  const t = (r - a.rank) / (b.rank - a.rank || 1);
  const out = {};
  for (const f of FIELDS) {
    const av = a.row[f], bv = b.row[f];
    if (Number.isFinite(av) && Number.isFinite(bv)) out[f] = Math.max(0, Math.round((av + (bv - av) * t) * 2) / 2);
    else if (Number.isFinite(av)) out[f] = av;
  }
  return out;
}
