import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildChart, checkChartSanity, parseSizeChartText } from '../js/core/chartBuilder.js';

const defaultCharts = JSON.parse(fs.readFileSync(new URL('../data/defaultCharts.json', import.meta.url), 'utf8'));
const modifiers = defaultCharts._modifiers;
const templates = defaultCharts.templates;

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

test('1. Regular blouse/shirt keeps the exact base numbers', () => {
  const base = templates.female_shirt;
  const result = buildChart(base, modifiers, {
    designFit: 'regular',
    lengthStyle: 'regular',
    sleeveType: 'long',
    stretch: base.stretch,
    type: 'shirt',
    gatheredHem: false,
  });
  assert.deepEqual(result, base.sizes);
});

test('2. Oversized hoodie M chest = base + 20, shoulder +5, sleeve -3, hem +14', () => {
  const base = templates.female_hoodie;
  const result = buildChart(base, modifiers, {
    designFit: 'oversized',
    lengthStyle: 'regular',
    sleeveType: 'long',
    stretch: 0.05,
    type: 'hoodie',
    gatheredHem: false,
  });
  assert.equal(result.M.chest, base.sizes.M.chest + 20);
  assert.equal(result.M.waist, base.sizes.M.waist + 20);
  assert.equal(result.M.shoulder, base.sizes.M.shoulder + 5);
  assert.equal(result.M.sleeve, base.sizes.M.sleeve - 3);
  assert.equal(result.M.hem, base.sizes.M.hem + 14);
  // Size-to-size step stays identical to base template
  assert.equal(result.L.chest - result.M.chest, base.sizes.L.chest - base.sizes.M.chest);
});

test('3. Long coat length is ~1.85x base (rounded to 0.5 cm)', () => {
  const base = templates.female_coat;
  const result = buildChart(base, modifiers, {
    designFit: 'regular',
    lengthStyle: 'long',
    sleeveType: 'long',
    stretch: 0.02,
    type: 'coat',
  });
  const expectedM = Math.round(base.sizes.M.length * 1.85 * 2) / 2;
  assert.equal(result.M.length, expectedM);
  assert.ok(result.M.length >= 90 && result.M.length <= 125);
});

test('4. Cropped length is ~0.82x base (rounded to 0.5 cm)', () => {
  const base = templates.female_jacket;
  const result = buildChart(base, modifiers, {
    designFit: 'regular',
    lengthStyle: 'cropped',
    sleeveType: 'long',
    stretch: 0.02,
    type: 'jacket',
  });
  const expectedM = Math.round(base.sizes.M.length * 0.82 * 2) / 2;
  assert.equal(result.M.length, expectedM);
});

test('5. Short sleeve / sleeveless gives sleeve = 0', () => {
  const base = templates.female_shirt;
  const shortRes = buildChart(base, modifiers, {
    designFit: 'regular',
    lengthStyle: 'regular',
    sleeveType: 'short',
    stretch: 0.05,
    type: 'shirt',
  });
  const noneRes = buildChart(base, modifiers, {
    designFit: 'oversized',
    lengthStyle: 'regular',
    sleeveType: 'none',
    stretch: 0.05,
    type: 'shirt',
  });
  for (const s of ['S', 'M', 'L', 'XL']) {
    assert.equal(shortRes[s].sleeve, 0);
    assert.equal(noneRes[s].sleeve, 0);
  }
});

test('6. Knit fabric (stretch >= 0.08) reduces chest/waist/hem ease by 2 cm', () => {
  const base = templates.female_sweater;
  const nonKnit = buildChart(base, modifiers, { designFit: 'regular', stretch: 0.05, type: 'sweater' });
  const knit = buildChart(base, modifiers, { designFit: 'regular', stretch: 0.08, type: 'sweater' });
  assert.equal(knit.M.chest, nonKnit.M.chest - 2);
  assert.equal(knit.M.waist, nonKnit.M.waist - 2);
  assert.equal(knit.M.hem, nonKnit.M.hem - 2);
});

test('7. Gathered / ribbed hem sets hem = chest - 20 for hoodie/sweater only', () => {
  const hoodie = buildChart(templates.female_hoodie, modifiers, {
    designFit: 'oversized',
    stretch: 0.05,
    type: 'hoodie',
    gatheredHem: true,
  });
  assert.equal(hoodie.M.hem, hoodie.M.chest - 20);

  const jacket = buildChart(templates.female_jacket, modifiers, {
    designFit: 'regular',
    stretch: 0.02,
    type: 'jacket',
    gatheredHem: true,
  });
  assert.equal(jacket.M.hem, templates.female_jacket.sizes.M.hem);
});

test('8. parseSizeChartText parses multi-row table and single-size key:value list', () => {
  const tableText = `
    Size  Bust  Waist  Shoulder  Sleeve  Length  Hem
    S     88    78     38        58      60      88
    M     94    84     39.5      59      62      94
    L     100   90     41        60      64      100
    XL    106   96     42.5      61      66      106
  `;
  const parsedTable = parseSizeChartText(tableText, templates.female_shirt.sizes);
  assert.equal(parsedTable.parsedCount, 4);
  assert.equal(parsedTable.derived, false);
  assert.equal(parsedTable.sizes.M.chest, 94);
  assert.equal(parsedTable.sizes.XL.hem, 106);

  const singleText = 'Chest: 96, Waist: 82, Length: 63';
  const parsedSingle = parseSizeChartText(singleText, templates.female_shirt.sizes);
  assert.equal(parsedSingle.parsedCount, 1);
  assert.equal(parsedSingle.derived, true);
  assert.equal(parsedSingle.sizes.M.chest, 96);
  // L step in female_shirt is +7 for chest (100 - 93)
  assert.equal(parsedSingle.sizes.L.chest, 96 + (templates.female_shirt.sizes.L.chest - templates.female_shirt.sizes.M.chest));
});

test('9. checkChartSanity warns on hem < chest - 30, sleeve > 70, length < 30', () => {
  const warnings = checkChartSanity({
    S: { chest: 100, waist: 90, shoulder: 40, sleeve: 72, length: 28, hem: 65 },
    M: { chest: 100, waist: 90, shoulder: 40, sleeve: 60, length: 60, hem: 95 },
  });
  assert.equal(warnings.length, 3);
});

console.log(`\nAll ${passed} chartBuilder tests passed.`);
