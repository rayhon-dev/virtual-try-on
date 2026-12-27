// Node tests for js/core/garmentAI.js (no network: canned model answers). Run: node tests/garmentAI.test.mjs
import { analyzeGarmentPhoto, normalizeGarment, parseSizeLabels, chartFromExtraction, completeWithTemplate, chartPlausibility, chartFromKnownSize, bodyChestsFromSizeNumbers, chartFromBodyChests, buildDressingPrompt, chooseSuitColor, detectSuitColor, suitClashes } from '../js/core/garmentAI.js';

const enums = {
  category: ['tops', 'outerwear'], type: ['sweater', 't-shirt', 'cardigan', 'hoodie', 'shirt', 'jacket', 'coat'],
  gender: ['female', 'male', 'unisex'], designFit: ['regular', 'fitted', 'relaxed', 'oversized'],
  sleeveType: ['long', 'short', 'none'], sleeveStyle: ['set-in', 'drop'], lengthStyle: ['regular', 'cropped', 'long'],
  neckline: ['closed', 'crew', 'openV', 'collar'],
};
let failed = 0;
const test = (name, fn) => { try { fn(); console.log('PASS: ' + name); } catch (e) { failed++; console.log('FAIL: ' + name + ' -> ' + e.message); } };
const ok = (c, m) => { if (!c) throw new Error(m); };

test('1. size labels: grouped parts, 2XL = XXL, 3XL/4XL kept', () => {
  ok(JSON.stringify(parseSizeLabels('M / L')) === '["M","L"]', 'M / L');
  ok(JSON.stringify(parseSizeLabels('XL / 2XL')) === '["XL","XXL"]', 'XL / 2XL');
  ok(JSON.stringify(parseSizeLabels('3XL / 4XL')) === '["3XL","4XL"]', '3XL/4XL');
  ok(JSON.stringify(parseSizeLabels('xs, s')) === '["XS","S"]', 'xs, s');
});

// The unisex down jacket table of the Uzum screenshot: garment length + chest circumference, plus body hints.
const jacket = {
  tableKind: 'mixed', unit: 'cm', measurementsAreHalf: false,
  rows: [
    { sizeLabel: 'M / L', length: { min: 68, max: 70 }, chest: { min: 122, max: 126 }, bodyWeight: { min: 55, max: 70 }, bodyHeight: { min: 160, max: 175 } },
    { sizeLabel: 'XL / 2XL', length: { min: 72, max: 74 }, chest: { min: 130, max: 134 }, bodyWeight: { min: 70, max: 85 } },
    { sizeLabel: '3XL / 4XL', length: { min: 76, max: 78 }, chest: { min: 138, max: 142 } },
  ],
};
test('2. mixed table with RANGES (the Uzum down jacket): each grouped row is split, low end to the first size', () => {
  const r = chartFromExtraction(jacket);
  ok(r.usable && r.kind === 'mixed', 'usable');
  ok(r.sizes.M.chest === 122 && r.sizes.L.chest === 126, 'M/L chest ' + JSON.stringify([r.sizes.M, r.sizes.L]));
  ok(r.sizes.XL.chest === 130 && r.sizes.XXL.chest === 134, 'XL/XXL chest');
  ok(r.sizes['3XL'].chest === 138 && r.sizes['4XL'].chest === 142, '3XL/4XL now supported');
  ok(r.sizes.M.length === 68 && r.sizes.L.length === 70 && r.sizes.XL.length === 72 && r.sizes.XXL.length === 74, 'lengths');
  ok(r.order.join() === 'M,L,XL,XXL,3XL,4XL', 'order ' + r.order);
  ok(r.sizes.M.waist === undefined, 'no invented waist');
});
test('3. body-only tables (TEGO height/weight, kids by age) are NOT used as garment charts', () => {
  const tego = { tableKind: 'body', rows: [{ sizeLabel: 'L', bodyHeight: { min: 170, max: 175 }, bodyWeight: { min: 55, max: 65 } }] };
  const r = chartFromExtraction(tego);
  ok(!r.usable && r.kind === 'body' && Object.keys(r.sizes).length === 0, JSON.stringify(r));
  ok(!chartFromExtraction({ tableKind: 'none', rows: [] }).usable, 'none');
});
test('4. inches and flat (pit-to-pit) widths are converted to cm circumferences', () => {
  const r = chartFromExtraction({ tableKind: 'garment', unit: 'inch', measurementsAreHalf: true, rows: [{ sizeLabel: 'M', chest: { min: 20, max: 20 }, length: { min: 26, max: 26 } }] });
  ok(r.sizes.M.chest === 101.5, 'chest ' + r.sizes.M.chest);   // 20 in x 2.54 x 2 = 101.6 -> 101.5
  ok(r.sizes.M.length === 66, 'length ' + r.sizes.M.length);   // 26 in = 66.04 cm (length is not halved)
});
test('5. missing columns are filled from the template, scaled by the real chest, and reported', () => {
  const tpl = { M: { chest: 116, waist: 110, shoulder: 45, sleeve: 59, length: 56, hem: 110 }, L: { chest: 120, waist: 114, shoulder: 46, sleeve: 60, length: 58, hem: 114 } };
  const r = completeWithTemplate({ M: { chest: 122, length: 68 }, L: { chest: 126, length: 70 } }, tpl, ['M', 'L']);
  ok(r.sizes.M.chest === 122 && r.sizes.M.length === 68, 'given values kept');
  ok(r.sizes.M.waist > 110 && r.sizes.M.shoulder >= 45 && r.sizes.M.sleeve === 59, JSON.stringify(r.sizes.M));
  ok(r.estimated.M.includes('waist') && !r.estimated.M.includes('chest'), 'estimated list');
});
test('6. plausibility: half-widths, body-sized chests and decreasing sizes are flagged', () => {
  ok(chartPlausibility({ M: { chest: 52 } }).length === 1, 'half width');
  ok(chartPlausibility({ M: { chest: 100 }, L: { chest: 96 } }).some((w) => /smaller/.test(w)), 'order');
  ok(chartPlausibility({ M: { chest: 110, length: 60 }, L: { chest: 114, length: 62 } }).length === 0, 'clean chart');
});
test('7. garment analysis: values outside the dropdown lists are replaced and flagged with low confidence', () => {
  const r = normalizeGarment({ category: 'outerwear', type: 'blazer', gender: 'female', designFit: 'oversized', sleeveType: 'long', sleeveStyle: 'drop', lengthStyle: 'cropped', neckline: 'collar',
    colorHex: '#5A4636', stretch: 0.02, confidence: { type: 0.9, designFit: 0.7 } }, enums);
  ok(r.fields.type === 'jacket' && r.confidence.type <= 0.2, 'type fallback ' + r.fields.type);
  ok(r.fields.designFit === 'oversized' && r.fields.colorHex === '#5a4636', 'kept valid');
  ok(r.warnings.some((w) => /type/.test(w)), 'warning');
});
test('8. consistency: sleeveless -> set-in; "long coat" length is not allowed for tops', () => {
  const r = normalizeGarment({ category: 'tops', type: 'sweater', gender: 'female', designFit: 'regular', sleeveType: 'none', sleeveStyle: 'drop', lengthStyle: 'long', neckline: 'crew' }, enums);
  ok(r.fields.sleeveStyle === 'set-in' && r.fields.lengthStyle === 'regular', JSON.stringify(r.fields));
});
test('9. a table printed as XS, S-M, M-L, XL (one number per column) keeps exactly those four sizes', () => {
  const r1 = (a) => ({ min: a, max: a });
  const ext = { tableKind: 'garment', unit: 'cm', rows: [
    { sizeLabel: 'XS', chest: r1(96), length: r1(56), sleeve: r1(47) }, { sizeLabel: 'S-M', chest: r1(102), length: r1(58), sleeve: r1(48) },
    { sizeLabel: 'M-L', chest: r1(106), length: r1(60), sleeve: r1(49) }, { sizeLabel: 'XL', chest: r1(111), length: r1(62), sleeve: r1(50) }] };
  const c = chartFromExtraction(ext);
  ok(c.order.join() === 'XS,S-M,M-L,XL', 'order ' + c.order);
  ok(c.sizes['S-M'].chest === 102 && c.sizes['M-L'].length === 60 && c.sizes.XL.sleeve === 50, JSON.stringify(c.sizes));
  const tpl = { S: { chest: 100, waist: 92, shoulder: 40, sleeve: 60, length: 60, hem: 96 }, M: { chest: 104, waist: 96, shoulder: 41, sleeve: 61, length: 62, hem: 100 }, L: { chest: 108, waist: 100, shoulder: 42, sleeve: 62, length: 64, hem: 104 }, XL: { chest: 112, waist: 104, shoulder: 43, sleeve: 63, length: 66, hem: 108 } };
  const d = completeWithTemplate(c.sizes, tpl, c.order);
  ok(Object.keys(d.sizes).join() === 'XS,S-M,M-L,XL' && d.sizes['S-M'].waist > 0 && d.estimated['S-M'].includes('waist') && !d.estimated['S-M'].includes('chest'), JSON.stringify(d.estimated));
});
const TPL = { S: { chest: 100, waist: 90, shoulder: 44, sleeve: 62, length: 60, hem: 100 }, M: { chest: 104, waist: 94, shoulder: 45, sleeve: 63, length: 62, hem: 104 },
  L: { chest: 108, waist: 98, shoulder: 46, sleeve: 64, length: 64, hem: 108 }, XL: { chest: 112, waist: 102, shoulder: 47, sleeve: 65, length: 66, hem: 112 } };
test('10. one known size (M: chest 108, length 70) fills the other sizes with the template step', () => {
  const r = chartFromKnownSize({ label: 'M', chest: 108, length: 70 }, TPL, ['S', 'M', 'L', 'XL']);
  ok(r.sizes.M.chest === 108 && r.sizes.M.length === 70, 'known size kept');
  ok(r.sizes.S.chest === 104 && r.sizes.XL.chest === 116 && r.sizes.L.length === 72, JSON.stringify(r.sizes));
  ok(r.estimated.M.includes('waist') && !r.estimated.M.includes('chest'), 'waist flagged as estimated, chest not');
});
test('11. dressing prompt: universal, names the suit colour, keeps mannequin and garment unchanged', () => {
  const g = buildDressingPrompt({ suit: 'green' });
  const m = buildDressingPrompt({ suit: 'magenta', belted: true });
  ok(/KEEP IMAGE 1 EXACTLY/.test(g) && /COPY THE GARMENT/.test(g) && /green t-shirt/.test(g) && !/magenta/.test(g), 'green prompt');
  ok(/magenta t-shirt/.test(m) && /magenta leggings/.test(m) && !/green/.test(m) && /belt/.test(m), 'magenta prompt');
});
test('11b. suit colour: green-ish garments get the magenta suit, everything else green; detection from pixel counts', () => {
  ok(chooseSuitColor('#9aa98a') === 'magenta', 'sage green');
  ok(chooseSuitColor('#2e7d32') === 'magenta' && chooseSuitColor('#0f766e') === 'magenta', 'green, teal');
  ok(['#5a4636', '#111111', '#f5f5f5', '#b00020', '#1e3a8a', '#c026d3', '#d4a373'].every((c) => chooseSuitColor(c) === 'green'), 'brown, black, white, red, navy, magenta, beige');
  ok(chooseSuitColor(undefined) === 'green' && chooseSuitColor('#808080') === 'green', 'unknown / grey');
  ok(detectSuitColor({ green: 5000, magenta: 20 }) === 'green' && detectSuitColor({ green: 40, magenta: 9000 }) === 'magenta' && detectSuitColor({ green: 5, magenta: 3 }) === null, 'detect');
});
test('11c. clash check: green garment on green suit, purple garment on magenta suit', () => {
  ok(suitClashes('green', '#9aa98a') && !suitClashes('green', '#5a4636') && !suitClashes('magenta', '#9aa98a'), 'green');
  ok(suitClashes('magenta', '#c026d3') && !suitClashes('magenta', '#111111'), 'magenta');
});
test('12. single values under grouped labels (M/L, XL/2XL, 3XL, 4XL) stay as the shop printed them', () => {
  const r = (a) => ({ min: a, max: a });
  const ext = { tableKind: 'mixed', unit: 'cm', measurementsAreHalf: false, rows: [
    { sizeLabel: 'M/L', chest: r(114), length: r(66) }, { sizeLabel: 'XL/2XL', chest: r(122), length: r(69) },
    { sizeLabel: '3XL', chest: r(130), length: r(71.5) }, { sizeLabel: '4XL', chest: r(140), length: r(74) },
    { sizeLabel: 'M/L', bodyHeight: { min: 160, max: 175 } }] };
  const c = chartFromExtraction(ext);
  ok(c.order.join() === 'M-L,XL-XXL,3XL,4XL', 'order ' + c.order);
  ok(c.sizes['M-L'].chest === 114 && c.sizes['XL-XXL'].chest === 122 && c.sizes['4XL'].length === 74, JSON.stringify(c.sizes));
});
test('13. one known size with a 4 cm chest step and a typed shoulder', () => {
  const tpl = { S: { chest: 100, waist: 90, shoulder: 44, sleeve: 62, length: 60, hem: 100 }, M: { chest: 106, waist: 96, shoulder: 45, sleeve: 63, length: 62, hem: 106 },
    L: { chest: 112, waist: 102, shoulder: 46, sleeve: 64, length: 64, hem: 112 }, XL: { chest: 118, waist: 108, shoulder: 47, sleeve: 65, length: 66, hem: 118 } };
  const r = chartFromKnownSize({ label: 'M', chest: 108, length: 70, shoulder: 47 }, tpl, ['S', 'M', 'L', 'XL'], { chestStep: 4 });
  ok(r.sizes.S.chest === 104 && r.sizes.L.chest === 112 && r.sizes.XL.chest === 116, 'chest step 4: ' + JSON.stringify(r.sizes));
  ok(r.sizes.M.shoulder === 47 && r.sizes.S.shoulder === 46 && r.sizes.XL.shoulder === 49, 'shoulder: ' + JSON.stringify(r.sizes.XL));
  ok(r.sizes.L.length === 72, 'length keeps the template step');
  ok(!r.estimated.M.includes('shoulder') && r.estimated.M.includes('sleeve'), 'typed fields are not "estimated"');
});
test('14. known size in a custom chart: S-M typed, XS and 3XL extrapolated in order', () => {
  const labels = ['XS', 'S-M', 'M-L', 'XL', '3XL'];
  const r = chartFromKnownSize({ label: 'S-M', chest: 102, length: 58 }, TPL, labels, { chestStep: 4 });
  ok(r.sizes['S-M'].chest === 102 && r.sizes.XS.chest === 98 && r.sizes['3XL'].chest === 114, 'chest (step per row) ' + labels.map((l) => r.sizes[l].chest));
  ok(labels.every((l) => r.sizes[l].waist > 0), 'waist filled for every row');
});

test('15 sizes given only as clothing size numbers (S/M 44-48 ...)', () => {
  const R = (l, a, b) => ({ sizeLabel: l, sizeNumber: a === b ? String(a) : `${a}–${b}` });
  const ext = { tableKind: 'none', rows: [R('S/M', 44, 48), R('L/XL', 50, 52), R('XXL (2XL)', 54, 54), R('XXXL (3XL)', 56, 56)] };
  const n = bodyChestsFromSizeNumbers(ext);
  ok(n && n.order.join() === 'S-M,L-XL,XXL,3XL', 'labels ' + (n && n.order));
  ok(n.bodyChests['S-M'] === 92 && n.bodyChests['L-XL'] === 102 && n.bodyChests.XXL === 108 && n.bodyChests['3XL'] === 112, 'body chests ' + JSON.stringify(n.bodyChests));
  const r = chartFromBodyChests(n, TPL, 'oversized');
  ok(r.sizes['S-M'].chest === 116 && r.sizes['L-XL'].chest === 126 && r.sizes['3XL'].chest === 136, 'garment chests ' + n.order.map((l) => r.sizes[l].chest));
  ok(n.order.every((l) => r.sizes[l].waist > 0 && r.sizes[l].length > 0 && r.sizes[l].sleeve > 0), 'other columns filled');
  ok(bodyChestsFromSizeNumbers({ rows: [R('M', 8, 10)] }) === null, 'US numbers are not guessed');
  ok(bodyChestsFromSizeNumbers({ rows: [{ sizeLabel: 'M', chest: { min: 100, max: 104 }, sizeNumber: '46' }] }) === null, 'real cm table wins');
});

// A model sometimes answers with broken JSON: that must be retried on the next model, not end in "AI auto-fill failed".
{
  const answers = ['{"category": "tops", "type": "sweater" "oops', '{"category":"tops","type":"t-shirt","sleeveType":"short"}'];
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.document = { cookie: 'csrftoken=t' };
  globalThis.fetch = async (url, init) => {
    const model = JSON.parse(init.body).model;   // the browser talks to our proxy, which gets the model name
    calls.push(String(url) + '|' + model);
    const text = answers[Math.min(calls.length - 1, answers.length - 1)];
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) };
  };
  try {
    const r = await analyzeGarmentPhoto({ imageBase64: 'AA==', mimeType: 'image/png', enums, worn: true });
    test('broken JSON from the first model is retried on the next model', () => {
      ok(calls.length === 2, 'two calls, got ' + calls.length);
      ok(calls[0] !== calls[1] && calls.every((c) => c.startsWith('/api/ai/gemini/|')), 'proxy URL, a different model the second time: ' + calls);
      ok(r.fields.type === 't-shirt' && r.fields.sleeveType === 'short', 'the valid answer is used: ' + JSON.stringify(r.fields));
    });
  } finally {
    globalThis.fetch = realFetch;
  }
}
// Our server's refusals must not be retried as if Google were busy; Google's 503 must be.
{
  const realFetch = globalThis.fetch;
  const run = async (status, detail) => {
    let n = 0;
    globalThis.fetch = async () => { n++; return { ok: false, status, json: async () => ({ detail }) }; };
    const err = await analyzeGarmentPhoto({ imageBase64: 'AA==', mimeType: 'image/png', enums }).then(() => null, (e) => e);
    return { n, msg: err && err.message };
  };
  try {
    const noKey = await run(501, 'AI is not set up on the server: put GEMINI_API_KEY into backend/.env and restart.');
    const notStaff = await run(403, 'You do not have permission to perform this action.');
    test('server refusals stop at once and keep their message', () => {
      ok(noKey.n === 1 && /backend\/\.env/.test(noKey.msg), JSON.stringify(noKey));
      ok(notStaff.n === 1 && /permission/.test(notStaff.msg), JSON.stringify(notStaff));
    });
  } finally {
    globalThis.fetch = realFetch;
  }
}
console.log(failed ? `${failed} test(s) FAILED` : 'All garmentAI tests passed.');
process.exit(failed ? 1 : 0);
