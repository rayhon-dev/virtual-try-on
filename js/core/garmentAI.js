/**
 * garmentAI.js — fill the "Add garment" form from a product photo (and an optional size-chart picture).
 *
 * Two jobs:
 *   1. analyzeGarmentPhoto(): a vision model (Gemini) looks at the photo and returns the categories (type, gender, fit,
 *      sleeve, neckline, ...) as JSON that is forced into the exact values the admin dropdowns accept.
 *   2. readSizeChartImage(): the same model READS a size-chart picture (OCR + understanding): which table is it
 *      (garment measurements / body measurements / mixed), which units, which sizes, which numbers.
 * Everything after the model call is plain code (normalize*, chartFromExtraction): it validates, converts units,
 * splits ranges and grouped sizes ("M / L"), and refuses to treat a BODY table as garment measurements.
 * The model never invents centimetres: when a chart is missing the caller falls back to the template chart.
 *
 * The pure functions have no DOM/network, so they are tested in Node (tests/garmentAI.test.mjs).
 */

import { normalizeLabel, isSizeLabel, sortLabels, templateRowFor } from './sizeLabels.js';
import { api } from './api.js';

export const MEASURE_FIELDS = ['chest', 'waist', 'shoulder', 'sleeve', 'length', 'hem'];
const GARMENT_FIELDS = ['category', 'type', 'gender', 'designFit', 'sleeveType', 'sleeveStyle', 'lengthStyle', 'neckline'];

/** Default values used when the model answers something outside the allowed list. */
const DEFAULTS = {
  category: 'outerwear', type: 'jacket', gender: 'unisex', designFit: 'regular',
  sleeveType: 'long', sleeveStyle: 'set-in', lengthStyle: 'regular', neckline: 'closed',
};

// ---------------------------------------------------------------------------
// 1. Normalising the garment analysis
// ---------------------------------------------------------------------------

/**
 * raw = the model's JSON. enums = { field: [allowed values] } (read from the admin <select> elements).
 * Returns { fields, confidence, warnings }. Every categorical field is guaranteed to be an allowed value.
 */
export function normalizeGarment(raw, enums) {
  const r = raw || {};
  const conf = r.confidence || {};
  const fields = {};
  const confidence = {};
  const warnings = [];

  for (const f of GARMENT_FIELDS) {
    const allowed = enums?.[f] || [];
    let v = typeof r[f] === 'string' ? r[f].trim() : '';
    let c = Number.isFinite(conf[f]) ? Math.max(0, Math.min(1, conf[f])) : 0.5;
    if (!allowed.includes(v)) {
      const fallback = allowed.includes(DEFAULTS[f]) ? DEFAULTS[f] : allowed[0];
      if (v) warnings.push(`${f}: "${v}" is not an allowed value, used "${fallback}"`);
      else warnings.push(`${f}: not detected, used "${fallback}"`);
      v = fallback;
      c = Math.min(c, 0.2);
    }
    fields[f] = v;
    confidence[f] = c;
  }

  // Consistency rules between fields.
  if (fields.sleeveType !== 'long' && fields.sleeveStyle !== 'set-in' && enums?.sleeveStyle?.includes('set-in')) {
    fields.sleeveStyle = 'set-in'; // construction only matters for long sleeves
  }
  if (fields.category === 'tops' && fields.lengthStyle === 'long') {
    fields.lengthStyle = 'regular'; // "long coat" length makes no sense for tops
    warnings.push('lengthStyle: "long" is for coats, used "regular" for a top');
  }

  fields.name = typeof r.name === 'string' ? r.name.trim().slice(0, 80) : '';
  fields.belted = r.belted === true;
  fields.gatheredHem = r.gatheredHem === true;
  fields.colorHex = /^#[0-9a-f]{6}$/i.test(r.colorHex || '') ? r.colorHex.toLowerCase() : '';
  const st = Number(r.stretch);
  fields.stretch = Number.isFinite(st) ? Math.max(0, Math.min(0.3, st)) : 0.02;
  return { fields, confidence, warnings, notes: typeof r.notes === 'string' ? r.notes : '' };
}

// ---------------------------------------------------------------------------
// 2. Size chart extraction -> chart
// ---------------------------------------------------------------------------

/** "M / L" -> ['M','L'], "XL/2XL" -> ['XL','XXL'], "S-M" -> ['S','M'] (the parts of a grouped label, as printed). */
export function parseSizeLabels(label) {
  if (typeof label !== 'string') return [];
  return normalizeLabel(label).split('-').filter((t) => isSizeLabel(t));
}

const mid = (r) => (r && Number.isFinite(r.min) && Number.isFinite(r.max)) ? (r.min + r.max) / 2
  : (r && Number.isFinite(r.min) ? r.min : (r && Number.isFinite(r.max) ? r.max : null));

/** Value of a {min,max} range for the i-th of n labels sharing the row ("M / L" -> M gets min, L gets max). */
function rangeForLabel(range, i, n) {
  if (!range) return null;
  const lo = Number.isFinite(range.min) ? range.min : range.max;
  const hi = Number.isFinite(range.max) ? range.max : range.min;
  if (!Number.isFinite(lo)) return null;
  if (n <= 1 || lo === hi) return n <= 1 ? mid({ min: lo, max: hi }) : lo;
  return lo + (hi - lo) * (i / (n - 1));
}

/**
 * ext = what readSizeChartImage returned:
 *   { tableKind: 'garment'|'body'|'mixed'|'none', unit: 'cm'|'inch', measurementsAreHalf: bool,
 *     rows: [{ sizeLabel, chest, waist, shoulder, sleeve, length, hem: {min,max}, bodyHeight, bodyWeight, bodyChest: {min,max} }] }
 * Returns { kind, sizes, order, warnings, usable }. sizes is keyed by the label AS THE SHOP PRINTS IT ("XS", "S-M",
 * "3XL"), with only the fields the table has; order = the labels from smallest to largest.
 * A grouped label with ONE number per row ("S-M": 102) is one garment size called "S-M". A grouped label with a
 * RANGE ("M / L": 122-126) is split: M gets the low end, L the high end.
 */
export function chartFromExtraction(ext) {
  const warnings = [];
  const kind = ['garment', 'body', 'mixed', 'none'].includes(ext?.tableKind) ? ext.tableKind : 'none';
  if (kind === 'none' || !Array.isArray(ext?.rows) || !ext.rows.length) {
    return { kind: 'none', sizes: {}, order: [], warnings: ['No size table found in the picture.'], usable: false };
  }
  if (kind === 'body') {
    return { kind: 'body', sizes: {}, order: [], warnings: ['This is a BODY size table (height / weight), not garment measurements: not used as the garment chart.'], usable: false };
  }

  const unitMul = ext.unit === 'inch' ? 2.54 : 1;
  const sizes = {};
  for (const row of ext.rows) {
    const hasNum = MEASURE_FIELDS.some((f) => row[f] && (Number.isFinite(row[f].min) || Number.isFinite(row[f].max)));
    if (!hasNum) continue; // e.g. a body-only row of a mixed table
    const group = normalizeLabel(row.sizeLabel);
    const parts = parseSizeLabels(row.sizeLabel);
    if (!group || !isSizeLabel(group)) { warnings.push(`Size "${row.sizeLabel}" skipped (not a size label).`); continue; }
    const hasRange = MEASURE_FIELDS.some((f) => row[f] && Number.isFinite(row[f].min) && Number.isFinite(row[f].max) && row[f].min !== row[f].max);
    const keys = parts.length >= 2 && hasRange ? parts : [group];
    keys.forEach((key, i) => {
      const o = sizes[key] || (sizes[key] = {});
      for (const f of MEASURE_FIELDS) {
        let v = rangeForLabel(row[f], i, keys.length);
        if (v == null) continue;
        v *= unitMul;
        // flat "pit-to-pit" widths are half circumferences
        if (ext.measurementsAreHalf && (f === 'chest' || f === 'waist' || f === 'hem')) v *= 2;
        o[f] = Math.round(v * 2) / 2;
      }
    });
  }
  const hasChestOrLength = Object.values(sizes).some((s) => s.chest || s.length);
  if (!hasChestOrLength) {
    return { kind, sizes: {}, order: [], warnings: [...warnings, 'The table has no chest or length numbers.'], usable: false };
  }
  return { kind, sizes, order: sortLabels(Object.keys(sizes)), warnings, usable: true };
}


// ---------------------------------------------------------------------------
// 2b. Shops that print only size labels + a clothing size NUMBER ("S/M - 44-48", "XXL - 54"), no centimetres.
// Russian/European clothing size = body chest (cm) / 2, so 46 -> body chest 92. The garment chest is that plus an
// ease that depends on the design fit. Every other column comes from the template (see chartFromKnownSize).
// ---------------------------------------------------------------------------

/** Centimetres of ease (garment chest minus body chest) per design fit. */
export const FIT_EASE_CM = { fitted: 4, regular: 10, relaxed: 16, oversized: 24 };

/**
 * ext.rows with sizeNumber but no garment measurements -> { order, bodyChests: { label: cm } } or null.
 * Only numbers that look like a clothing size (36..70) are accepted; US sizes (2..20) are not guessed.
 */
/** sizeNumber is text ("44-48", "54"): the numbers in it -> { min, max }. Also accepts a { min, max } object. */
function sizeNumberRange(v) {
  if (v && typeof v === 'object') return v;
  const nums = String(v ?? '').match(/\d{2,3}/g)?.map(Number).filter((n) => n >= 20 && n <= 99);
  return nums?.length ? { min: Math.min(...nums), max: Math.max(...nums) } : null;
}

export function bodyChestsFromSizeNumbers(ext) {
  if (!Array.isArray(ext?.rows)) return null;
  const hasGarmentNumbers = ext.rows.some((r) => MEASURE_FIELDS.some((f) => r[f] && (Number.isFinite(r[f].min) || Number.isFinite(r[f].max))));
  if (hasGarmentNumbers) return null;
  const bodyChests = {};
  for (const r of ext.rows) {
    const key = normalizeLabel(r.sizeLabel);
    const m = mid(sizeNumberRange(r.sizeNumber));
    if (!key || !isSizeLabel(key) || m == null || m < 36 || m > 70) continue;
    bodyChests[key] = Math.round(m * 2);
  }
  const order = sortLabels(Object.keys(bodyChests));
  return order.length >= 1 ? { order, bodyChests } : null;
}

/** Garment chart from body chests: chest = body chest + ease; the other columns are scaled from the template. */
export function chartFromBodyChests({ order, bodyChests }, templateSizes, designFit = 'regular') {
  const ease = FIT_EASE_CM[designFit] ?? FIT_EASE_CM.regular;
  const refLabel = order[Math.floor((order.length - 1) / 2)];
  const base = chartFromKnownSize({ label: refLabel, chest: bodyChests[refLabel] + ease }, templateSizes, order);
  const sizes = {};
  for (const label of order) {
    const s = { ...base.sizes[label] };
    const chest = bodyChests[label] + ease;
    const delta = chest - (s.chest || chest);
    s.chest = chest;
    if (s.waist) s.waist = Math.round((s.waist + delta) * 2) / 2;
    if (s.hem) s.hem = Math.round((s.hem + delta) * 2) / 2;
    if (s.shoulder) s.shoulder = Math.round((s.shoulder + delta * 0.25) * 2) / 2;
    sizes[label] = s;
  }
  return { sizes, order, ease };
}

/**
 * The picture rarely lists every column (a down-jacket table gave only length and chest). Fill the missing fields of
 * each size from the template chart (any label: see templateRowFor), scaled by how much the real chest differs from
 * the template chest. Returns { sizes, estimated: { 'S-M': ['waist','shoulder',...] } }.
 */
export function completeWithTemplate(sizes, templateSizes, order) {
  const out = {};
  const estimated = {};
  const keys = order && order.length ? order : sortLabels(Object.keys(sizes));
  keys.forEach((key, idx) => {
    const s = { ...sizes[key] };
    const t = templateRowFor(templateSizes, key, idx, keys.length);
    const k = (s.chest && t.chest) ? s.chest / t.chest : 1;
    const guess = {
      chest: t.chest, waist: t.waist && t.waist * k, hem: t.hem && t.hem * k,
      shoulder: t.shoulder && t.shoulder * (1 + 0.35 * (k - 1)), sleeve: t.sleeve, length: t.length,
    };
    const missing = [];
    for (const f of MEASURE_FIELDS) {
      if (!(s[f] > 0) && guess[f] > 0) { s[f] = Math.round(guess[f] * 2) / 2; missing.push(f); }
    }
    out[key] = s;
    if (missing.length) estimated[key] = missing;
  });
  return { sizes: out, estimated };
}

/**
 * Sanity check that the numbers really are GARMENT measurements. A chest "circumference" of 122-126 cm next to a
 * recommended body weight of 55-70 kg cannot be a body: so it is a garment. Returns warnings (may be empty).
 */
export function chartPlausibility(sizes, category, order) {
  const warnings = [];
  for (const [key, s] of Object.entries(sizes)) {
    if (s.chest && s.chest < 70) warnings.push(`${key}: chest ${s.chest} cm is too small for a garment (half-width? body size?).`);
    if (s.chest && s.chest > 170) warnings.push(`${key}: chest ${s.chest} cm is unusually large.`);
    if (s.length && (s.length < 25 || s.length > 160)) warnings.push(`${key}: length ${s.length} cm looks wrong.`);
    if (s.sleeve && s.sleeve > 85) warnings.push(`${key}: sleeve ${s.sleeve} cm looks wrong.`);
  }
  const ordered = (order && order.length ? order : sortLabels(Object.keys(sizes))).filter((k) => sizes[k]?.chest);
  for (let i = 1; i < ordered.length; i++) {
    if (sizes[ordered[i]].chest < sizes[ordered[i - 1]].chest) warnings.push(`${ordered[i]}: chest is smaller than ${ordered[i - 1]}.`);
  }
  return warnings;
}

/**
 * Admin typed ONE real size (e.g. "S-M": chest 102, length 58; any other field optional). Every other size = that
 * size + a step per row. Steps come from the template (it knows the usual spacing per garment type), but chest/waist/
 * hem use opts.chestStep when given (real grading is usually 4 cm per size) and the shoulder a quarter of it. Fields
 * the admin did not type are scaled from the template by the chest ratio and reported as estimated.
 * known = { label, chest, length, shoulder, sleeve, waist, hem }; labels = the rows of the chart, smallest first.
 * Returns { sizes, estimated, order }.
 */
export function chartFromKnownSize(known, templateSizes, labels, opts = {}) {
  const out = {};
  const estimated = {};
  const refIdx = labels.indexOf(known.label);
  if (refIdx < 0 || !labels.length) return { sizes: out, estimated, order: labels };
  const row = (label, i) => templateRowFor(templateSizes, label, i, labels.length);
  const ref = row(known.label, refIdx);
  const k = known.chest > 0 && ref.chest > 0 ? known.chest / ref.chest : 1;
  const step = Number(opts.chestStep) > 0 ? Number(opts.chestStep) : null;
  labels.forEach((label, i) => {
    const t = row(label, i);
    const n = i - refIdx; // rows away from the typed one
    const s = {};
    const miss = [];
    for (const f of MEASURE_FIELDS) {
      if (!(t[f] > 0)) continue;
      const typed = known[f] > 0;
      let stepVal = t[f] - ref[f];
      if (step && (f === 'chest' || f === 'waist' || f === 'hem')) stepVal = n * step;
      else if (step && f === 'shoulder') stepVal = n * step * 0.25;
      if (typed) s[f] = known[f] + stepVal;
      else {
        const base = f === 'waist' || f === 'hem' ? ref[f] * k : f === 'shoulder' ? ref[f] * (1 + 0.35 * (k - 1)) : ref[f];
        s[f] = base + stepVal;
        miss.push(f);
      }
      s[f] = Math.round(s[f] * 2) / 2;
    }
    out[label] = s;
    if (miss.length) estimated[label] = miss;
  });
  return { sizes: out, estimated, order: labels };
}

/** Colours the standard mannequin's suit can have. The cut removes exactly this colour, so it must differ from the garment. */
export const SUIT_COLORS = ['green', 'magenta'];

/** "#rrggbb" -> { h: 0-360, s: 0-1, v: 0-1 } */
export function hexToHsv(hex) {
  const n = parseInt(String(hex || '').replace('#', ''), 16);
  if (!Number.isFinite(n)) return null;
  const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: mx ? d / mx : 0, v: mx };
}

/**
 * Which mannequin suit to use for a garment of this colour: GREEN by default; MAGENTA when the garment is green-ish
 * (yellow-green to teal, any pattern whose main colour is such), because the cut would eat it. Neutral/dark/white and
 * every non-green colour keep green.
 */
export function chooseSuitColor(colorHex) {
  const c = hexToHsv(colorHex);
  if (!c) return 'green';
  if (c.s >= 0.1 && c.v >= 0.2 && c.h >= 55 && c.h <= 200) return 'magenta';
  return 'green';
}

/** True when the garment colour is too close to the suit colour for the cut to separate them. */
export function suitClashes(suit, colorHex) {
  const c = hexToHsv(colorHex);
  if (!c || c.s < 0.1 || c.v < 0.2) return false;
  if (suit === 'green') return c.h >= 55 && c.h <= 200;
  if (suit === 'magenta') return c.h >= 255 && c.h <= 350;
  return false;
}

/** The suit colour in a worn photo: the colour that dominates the lower part of the picture (legs). counts = { green, magenta }. */
export function detectSuitColor(counts) {
  const g = counts?.green || 0, m = counts?.magenta || 0;
  if (g + m < 200) return null; // no clear suit found
  return m > g ? 'magenta' : 'green';
}

/**
 * Prompt for the Gemini app: image 1 = the standard mannequin (suit colour `suit`), image 2 = the garment photo.
 * Universal: it works for any garment; the mannequin and the garment must not be redrawn.
 */
export function buildDressingPrompt(opts = {}) {
  const suit = SUIT_COLORS.includes(opts.suit) ? opts.suit : 'green';
  const extra = [];
  if (opts.belted) extra.push('Keep the belt/tie fastened at the waist as in the photo.');
  return [
    'You are doing a precise virtual try-on edit, not a redesign.',
    '',
    `Image 1 is a mannequin (person) standing in a neutral front pose, wearing a plain ${suit} t-shirt and ${suit} leggings, on a light grey background. Image 2 is a product photo of a garment.`,
    '',
    'TASK: Put the garment from image 2 onto the person from image 1.',
    '',
    'KEEP IMAGE 1 EXACTLY AS IT IS:',
    '- Same face, hair, skin, body shape, proportions, height and position in the frame.',
    '- Same pose: do not move, bend or rotate the arms, legs, head or shoulders. Arms stay hanging slightly away from the body.',
    '- Same camera distance, framing, image size, aspect ratio, lighting and light grey background.',
    `- Keep the ${suit} leggings and bare feet exactly as they are.`,
    '',
    'COPY THE GARMENT FROM IMAGE 2 EXACTLY AS IT IS:',
    '- Same colour, fabric and texture, same pattern, stitching, quilting, seams, buttons, zips, pockets, collar, cuffs, hem and any belt.',
    '- Same silhouette, proportions and length as in the product photo (do not shorten, lengthen, slim down or enlarge it). If it is oversized or cropped in the photo, keep it oversized or cropped.',
    '- Same sleeve length and cuff shape. Do not add or remove any detail, logo, text or accessory.',
    '- Do not restyle, recolour or "improve" the garment.',
    '',
    'HOW IT SITS ON THE BODY:',
    `- The garment goes OVER the ${suit} t-shirt. The ${suit} t-shirt must be completely covered wherever the garment covers the torso, shoulders and arms (no ${suit} showing at the collar, shoulders, armholes or sides). Only the ${suit} leggings may stay visible below the hem.`,
    '- If the garment is a top that is shorter than the t-shirt, show it naturally; do not extend it.',
    '- Natural, realistic fit and gravity, but keep the front view flat and symmetric, no wind, no folds that change the shape of the garment.',
    ...extra,
    '',
    'OUTPUT: one image, front view, full body from head to feet, same size and aspect ratio as image 1. No text, no watermark, no extra objects, no other person.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// 3. Calling the vision model (network; not unit-tested)
// ---------------------------------------------------------------------------

// Tried in order, first that answers wins. Lite models answer in ~3 s; the full Flash models take 20-40 s (they "think").
const GEMINI_MODELS = ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-flash-latest'];
// The browser never talks to Google and never sees the key: it asks our server (garments/ai_views.py), which adds the key.
const PROXY = '/api/ai/gemini/';

function enumSchema(values, description) {
  return { type: 'STRING', enum: values, description };
}

export function garmentSchema(enums) {
  const confProps = Object.fromEntries(GARMENT_FIELDS.map((f) => [f, { type: 'NUMBER' }]));
  return {
    type: 'OBJECT',
    properties: {
      name: { type: 'STRING', description: 'Short product name, e.g. "Brown wool short jacket"' },
      category: enumSchema(enums.category, 'tops = worn directly on the body (sweater, shirt, T-shirt); outerwear = jacket, coat, cardigan, vest'),
      type: enumSchema(enums.type, 'Garment type'),
      gender: enumSchema(enums.gender, 'Who it is made for'),
      designFit: enumSchema(enums.designFit, 'Cut as designed: fitted, regular, relaxed or oversized (boxy, dropped shoulders = oversized)'),
      sleeveType: enumSchema(enums.sleeveType, 'long, short or none (sleeveless / vest)'),
      sleeveStyle: enumSchema(enums.sleeveStyle, 'drop = the shoulder seam hangs below the shoulder (oversized look); set-in = classic'),
      lengthStyle: enumSchema(enums.lengthStyle, 'cropped = ends above the hip, regular = hip / upper thigh, long = knee or longer'),
      neckline: enumSchema(enums.neckline, 'closed = stand/closed collar or zipped high; crew = round neck; openV = V neck or open lapels; collar = flat folded shirt/polo collar'),
      belted: { type: 'BOOLEAN', description: 'true only if a belt or drawstring pulls the WAIST in' },
      gatheredHem: { type: 'BOOLEAN', description: 'true if the hem and cuffs are ribbed/elastic/gathered' },
      colorHex: { type: 'STRING', description: 'Main colour as #rrggbb' },
      stretch: { type: 'NUMBER', description: 'Fabric stretch fraction 0-0.3 (woven wool/leather ~0.02, jersey ~0.05, stretch knit ~0.1)' },
      confidence: { type: 'OBJECT', properties: confProps, description: 'Your confidence 0-1 for each categorical field' },
      notes: { type: 'STRING', description: 'Anything uncertain, in one sentence' },
    },
    required: ['category', 'type', 'gender', 'designFit', 'sleeveType', 'sleeveStyle', 'lengthStyle', 'neckline', 'confidence'],
  };
}

const rangeSchema = { type: 'OBJECT', properties: { min: { type: 'NUMBER' }, max: { type: 'NUMBER' } } };
export const chartSchema = {
  type: 'OBJECT',
  properties: {
    tableKind: { type: 'STRING', enum: ['garment', 'body', 'mixed', 'none'], description: 'garment = measurements of the clothing itself (product length, chest circumference of the garment); body = recommended height/weight/body girth of the wearer; mixed = both; none = no size table in the picture' },
    unit: { type: 'STRING', enum: ['cm', 'inch'] },
    measurementsAreHalf: { type: 'BOOLEAN', description: 'true when chest/waist/hem are flat widths (pit-to-pit), i.e. half of the circumference' },
    notes: { type: 'STRING' },
    rows: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          sizeLabel: { type: 'STRING', description: 'International size label exactly as printed, e.g. "M / L" or "XL / 2XL"' },
          chest: rangeSchema, waist: rangeSchema, shoulder: rangeSchema, sleeve: rangeSchema, length: rangeSchema, hem: rangeSchema,
          bodyHeight: rangeSchema, bodyWeight: rangeSchema, bodyChest: rangeSchema,
          sizeNumber: { type: 'STRING', description: 'Numeric clothing size printed next to the label, copied as text exactly, e.g. "44-48" or "54" (Russian/European size = body chest in cm / 2). Empty string if none.' },
        },
        required: ['sizeLabel'],
      },
    },
  },
  required: ['tableKind', 'rows'],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Busy server (503/500) or per-model limit (429): worth trying the next model / once more. 404 = model gone. */
const RETRYABLE = /Gemini (429|500|502|503|504)|not available/;

let progressHandler = null;
/** Optional callback (message) -> void, so the page can say "model busy, trying the next one" instead of silence. */
export function setGeminiProgressHandler(fn) { progressHandler = fn; }

async function callGemini({ parts, schema, signal }) {
  let lastErr = null;
  // Four rounds over the models with a growing pause (3, 6, 9 s): a 503 spike usually clears within ~20 s.
  const queue = [...GEMINI_MODELS, ...GEMINI_MODELS, ...GEMINI_MODELS, ...GEMINI_MODELS];
  for (let i = 0; i < queue.length; i++) {
    const model = queue[i];
    if (i > 0 && i % GEMINI_MODELS.length === 0) {
      const round = i / GEMINI_MODELS.length;
      progressHandler?.(`Gemini is busy (all models), waiting ${3 * round} s, attempt ${round + 1} of 4...`);
      await sleep(3000 * round);
    }
    else if (i > 0) progressHandler?.(`Model busy, trying ${model}...`);
    try {
      let data;
      try {
        data = await api(PROXY, { method: 'POST', body: { model, parts, schema }, signal: signal || AbortSignal.timeout(30000) }); // a busy model can hang: give up and try the next one
      } catch (e) {
        // The server reports Google's trouble as "Gemini 503: ..."; its own refusals (not staff, no key, throttled) carry plain text.
        if (e.status === 404 && /^Gemini 404/.test(e.message)) throw new Error(`Model ${model} not available`);
        throw /^Gemini \d/.test(e.message) ? new Error(e.message) : e;
      }
      const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      if (!text) throw new Error('Empty answer (possibly blocked by a safety filter).');
      try {
        return JSON.parse(text);
      } catch (_) {
        // Now and then a model returns broken JSON (a runaway string, a cut-off answer). Another model / another try
        // usually answers fine, so treat it like a busy server instead of giving up.
        throw new Error('Gemini 502: the answer was not valid JSON');
      }
    } catch (err) {
      if (err.name === 'AbortError' && signal) throw err; // the caller cancelled
      if (err.name === 'TimeoutError' || err.name === 'AbortError') err = new Error('Gemini 504: no answer in 30 s');
      lastErr = err;
      if (!RETRYABLE.test(String(err.message))) break;
    }
  }
  throw lastErr || new Error('Gemini call failed');
}

const imagePart = (b64, mime) => ({ inline_data: { mime_type: mime || 'image/png', data: b64 } });

export async function analyzeGarmentPhoto({ imageBase64, mimeType, enums, worn = false, signal }) {
  const prompt = worn
    ? 'You are cataloguing a clothing item for a virtual try-on shop. The picture shows a mannequin wearing a plain green or magenta bodysuit ' +
      '(short-sleeve top and leggings in that colour) and ONE garment worn over it. Describe ONLY that garment, never the bodysuit, ' +
      'the face or the background. Judge length relative to the body (cropped = ends above the hip, regular = hip to upper thigh, long = knee or longer). ' +
      'If unsure pick the most likely value and give a low confidence. Do not invent measurements. Answer with the JSON schema.'
    : 'You are cataloguing a clothing product for a virtual try-on shop. Look at the product photo and describe the GARMENT ' +
      'only (ignore the model, other clothes, background and watermarks). Answer with the JSON schema. ' +
      'If the garment is shown flat, judge the fit from its proportions and from the product category; if unsure, pick the ' +
      'most likely value and give a low confidence. Do not invent measurements.';
  const raw = await callGemini({ parts: [{ text: prompt }, imagePart(imageBase64, mimeType)], schema: garmentSchema(enums), signal });
  return normalizeGarment(raw, enums);
}

export async function readSizeChartImage({ imageBase64, mimeType, signal }) {
  const prompt =
    'This picture (or part of it) contains a clothing SIZE TABLE from a shop. Read it exactly as printed, in any language ' +
    '(Uzbek, Russian, English). Decide whether the table gives measurements of the GARMENT itself (product length, ' +
    'chest circumference of the garment, sleeve...) or only BODY data of the wearer (height, weight, body chest, age), or both. ' +
    'Copy numbers exactly; a printed range like "122-126" becomes min 122, max 126. Return EVERY row of the table, one object per size label. Also copy the numeric size printed with the label into sizeNumber: a range like "44-48" or "44–48" is min 44 AND max 48 (always give both numbers of a range); a single number like "54" is min 54 and max 54. Use the international size label ' +
    '(S, M, L, XL, 2XL...) in sizeLabel, keep combined labels like "M / L" as printed. Do not estimate anything that is not printed.';
  const ext = await callGemini({ parts: [{ text: prompt }, imagePart(imageBase64, mimeType)], schema: chartSchema, signal });
  return ext;
}
