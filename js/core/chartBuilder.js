/**
 * chartBuilder.js — Pure size-chart generation & text-parsing helpers.
 * No DOM dependencies so it can be unit-tested directly in Node.
 */

import { normalizeLabel, isSizeLabel, sortLabels, templateRowFor } from './sizeLabels.js';

export const CHART_SIZES = ['S', 'M', 'L', 'XL'];
export const CHART_FIELDS = ['chest', 'waist', 'shoulder', 'sleeve', 'length', 'hem'];

/**
 * Round a number to the nearest 0.5 cm.
 */
export function roundHalf(val) {
  return Math.round(Number(val) * 2) / 2;
}

/**
 * Build an S–XL size chart from a base template, JSON modifiers, and garment options.
 *
 * @param {object} baseTemplate - Entry from data/defaultCharts.json ("templates")
 * @param {object} modifiers - The "_modifiers" object from data/defaultCharts.json
 * @param {object} garmentOptions - { designFit, lengthStyle, sleeveType, stretch, type, gatheredHem }
 * @returns {object} { S: {...}, M: {...}, L: {...}, XL: {...} }
 */
export function buildChart(baseTemplate, modifiers = {}, garmentOptions = {}) {
  if (!baseTemplate || !baseTemplate.sizes) {
    throw new Error('buildChart: baseTemplate.sizes is required');
  }

  const designFit = garmentOptions.designFit || 'regular';
  const lengthStyle = garmentOptions.lengthStyle || 'regular';
  const sleeveType = garmentOptions.sleeveType || 'long';
  const stretch = Number(garmentOptions.stretch ?? 0);
  const type = garmentOptions.type || baseTemplate.type || '';
  const gatheredHem = Boolean(garmentOptions.gatheredHem);

  const fitMod = modifiers?.designFit?.[designFit] || modifiers?.designFit?.regular || {};
  const lenMod = modifiers?.lengthStyle?.[lengthStyle] || modifiers?.lengthStyle?.regular || {};
  const slvMod = modifiers?.sleeveType?.[sleeveType] || modifiers?.sleeveType?.long || {};
  const fabricMod = modifiers?.fabric || {};

  const stretchThreshold = fabricMod.knitStretchThreshold ?? 0.08;
  const knitEaseDelta = stretch >= stretchThreshold ? (fabricMod.knitEaseDelta ?? -2) : 0;

  const chestDelta = (fitMod.chestEase ?? 0) + knitEaseDelta;
  const waistDelta = (fitMod.waistEase ?? 0) + knitEaseDelta;
  const hemDelta = (fitMod.hem ?? 0) + knitEaseDelta;
  const shoulderDelta = fitMod.shoulder ?? 0;
  const sleeveDelta = fitMod.sleeve ?? 0;
  const lengthFactor = lenMod.lengthFactor ?? 1.0;

  const isSleevelessOrShort = slvMod.sleeveOverride === 0 || sleeveType === 'short' || sleeveType === 'none';
  const gatheredHemOffset = fabricMod.gatheredHemOffset ?? -20;
  const applyGatheredHem = gatheredHem && (type === 'hoodie' || type === 'sweater');

  const out = {};
  for (const [sizeName, baseDims] of Object.entries(baseTemplate.sizes)) {
    const chest = roundHalf((baseDims.chest || 0) + chestDelta);
    const waist = roundHalf((baseDims.waist || 0) + waistDelta);
    const shoulder = roundHalf((baseDims.shoulder || 0) + shoulderDelta);
    const length = roundHalf((baseDims.length || 0) * lengthFactor);
    const sleeve = isSleevelessOrShort
      ? 0
      : Math.max(0, roundHalf((baseDims.sleeve || 0) + sleeveDelta));
    const hem = applyGatheredHem
      ? roundHalf(chest + gatheredHemOffset)
      : roundHalf((baseDims.hem || 0) + hemDelta);

    out[sizeName] = { chest, waist, shoulder, sleeve, length, hem };
  }

  return out;
}

/**
 * Non-blocking sanity check for a size chart.
 * Returns an array of human-readable warning strings.
 */
export function checkChartSanity(sizes) {
  const warnings = [];
  if (!sizes) return warnings;

  for (const sizeName of CHART_SIZES) {
    const row = sizes[sizeName];
    if (!row) continue;

    if (row.chest > 0 && row.hem > 0 && row.hem < row.chest - 30) {
      warnings.push(`Size ${sizeName}: hem (${row.hem} cm) is more than 30 cm narrower than chest (${row.chest} cm).`);
    }
    if (row.sleeve > 70) {
      warnings.push(`Size ${sizeName}: sleeve (${row.sleeve} cm) is unusually long (> 70 cm).`);
    }
    if (row.length > 0 && row.length < 30) {
      warnings.push(`Size ${sizeName}: length (${row.length} cm) is unusually short (< 30 cm).`);
    }
  }

  return warnings;
}

/**
 * Map a header token to one of the 6 canonical fields (or 'size' / null).
 */
function mapHeaderToken(token) {
  const t = token.toLowerCase().replace(/[^a-z]/g, '');
  if (!t) return null;
  if (t === 'size' || t === 'sz') return 'size';
  if (t.includes('chest') || t.includes('bust')) return 'chest';
  if (t.includes('waist')) return 'waist';
  if (t.includes('shoulder')) return 'shoulder';
  if (t.includes('sleeve')) return 'sleeve';
  if (t.includes('length') || t === 'len') return 'length';
  if (t.includes('hem') || t.includes('hip') || t.includes('bottom')) return 'hem';
  return null;
}

/** The size label at the start of a line: "S", "S-M", "S / M", "3XL", "44" (what the shop printed). */
function firstLabelOf(line) {
  const m = /^\s*([A-Za-z0-9]+(?:\s*[-\/–]\s*[A-Za-z0-9]+)?)(?=[\s,;:\t]|$)/.exec(line);
  return m ? m[1] : '';
}

/**
 * Parse a pasted size chart (multi-row table OR single-size "Chest: 96, Waist: 80" text).
 * If only one size is provided, derives the remaining sizes using templateSizes steps.
 *
 * @param {string} text
 * @param {object} templateSizes - Optional { S, M, L, XL } used to derive missing sizes/fields
 * @returns {{ sizes: object, parsedCount: number, derived: boolean }}
 */
export function parseSizeChartText(text, templateSizes = null) {
  if (!text || !text.trim()) {
    throw new Error('Paste a size chart first.');
  }

  const lines = text
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  // Detect key-value format like "Chest: 96, Waist: 80" (no multi-row S/M/L/XL table)
  const hasColonPairs = /(chest|bust|waist|shoulder|sleeve|length|hem|hip)\s*[:=]\s*\d/i.test(text);
  const sizeRowCount = lines.filter(l => isSizeLabel(firstLabelOf(l))).length;

  const parsed = {};

  if (hasColonPairs && sizeRowCount <= 1) {
    // Single-size key:value list
    let targetSize = 'M';
    const sizeMatch = text.match(/\bsize\s*[:=]?\s*([a-z0-9]+(?:\s*[-\/]\s*[a-z0-9]+)?)/i);
    if (sizeMatch && isSizeLabel(sizeMatch[1])) targetSize = normalizeLabel(sizeMatch[1]);
    else { const first = firstLabelOf(lines[0] || ''); if (isSizeLabel(first)) targetSize = normalizeLabel(first); }

    const row = {};
    const pairRegex = /([a-zA-Z]+)\s*[:=]\s*(\d+(?:\.\d+)?)/g;
    let m;
    while ((m = pairRegex.exec(text)) !== null) {
      const field = mapHeaderToken(m[1]);
      if (field && field !== 'size') {
        row[field] = parseFloat(m[2]);
      }
    }

    if (Object.keys(row).length === 0) {
      throw new Error('Could not find any measurement values (e.g. Chest: 96, Waist: 80).');
    }
    parsed[targetSize] = row;
  } else {
    // Table format (tab / comma / multi-space / space separated)
    let columns = null; // array of field names (excluding leading 'size')

    for (const line of lines) {
      const labelText = firstLabelOf(line);
      const tokens = (isSizeLabel(labelText) ? [labelText, ...line.slice(line.indexOf(labelText) + labelText.length).split(/[\t,;]+|\s+/)] : line.split(/[\t,;]+|\s+/)).map(t => t.trim()).filter(Boolean);
      if (tokens.length === 0) continue;

      // Check if this line is a header row
      const mappedHeaders = tokens.map(mapHeaderToken);
      const recognizedFields = mappedHeaders.filter(f => f && f !== 'size');
      if (recognizedFields.length >= 2 && !isSizeLabel(tokens[0])) {
        columns = mappedHeaders.filter(f => f !== 'size');
        continue;
      }

      // Check if the line starts with a size label as printed by the shop: S, M-L, XXL, 3XL, 44 ...
      if (!isSizeLabel(tokens[0])) continue;
      const firstUpper = normalizeLabel(tokens[0]);

      const nums = tokens.slice(1).map(t => parseFloat(t.replace(/[^\d.]/g, ''))).filter(n => !isNaN(n));
      if (nums.length === 0) continue;

      const fieldOrder = columns && columns.length > 0 ? columns : CHART_FIELDS;
      const row = {};
      for (let i = 0; i < Math.min(nums.length, fieldOrder.length); i++) {
        const field = fieldOrder[i];
        if (field) row[field] = nums[i];
      }
      if (Object.keys(row).length > 0) {
        parsed[firstUpper] = row;
      }
    }
  }

  const parsedSizes = Object.keys(parsed);
  if (parsedSizes.length === 0) {
    throw new Error('Could not parse any size rows. Start each row with its size label (S, M-L, XL, 3XL ...) or "Chest: 96, Waist: 80".');
  }

  // Fill missing fields within parsed rows from templateSizes if available
  if (templateSizes) {
    for (const s of parsedSizes) {
      const baseRow = templateRowFor(templateSizes, s, parsedSizes.indexOf(s), parsedSizes.length);
      for (const f of CHART_FIELDS) {
        if (parsed[s][f] === undefined && baseRow[f] !== undefined) {
          parsed[s][f] = baseRow[f];
        }
      }
    }
  }

  // Derive missing sizes when only ONE size was pasted: the usual S, M, L, XL around it using template steps.
  let derived = false;
  if (parsedSizes.length === 1 && templateSizes) {
    derived = true;
    const refSize = parsedSizes[0];
    const refParsed = parsed[refSize];
    const refBase = templateRowFor(templateSizes, refSize, 0, 1);

    for (const s of CHART_SIZES) {
      if (parsed[s]) continue;
      const targetBase = templateRowFor(templateSizes, s, 0, 1);
      const row = {};
      for (const f of CHART_FIELDS) {
        const refVal = refParsed[f];
        if (refVal === undefined) continue;
        if (f === 'sleeve' && refVal === 0) {
          row[f] = 0;
        } else {
          const step = (targetBase[f] ?? 0) - (refBase[f] ?? 0);
          row[f] = Math.max(0, roundHalf(refVal + step));
        }
      }
      parsed[s] = row;
    }
  }

  return { sizes: parsed, parsedCount: parsedSizes.length, derived, order: sortLabels(Object.keys(parsed)) };
}
