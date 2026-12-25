// Node tests for js/core/sizeLabels.js. Run: node tests/sizeLabels.test.mjs
import { normalizeLabel, isSizeLabel, rankOfLabel, sortLabels, orderedSizeNames, defaultSizeKey, templateRowFor } from '../js/core/sizeLabels.js';

let failed = 0;
const ok = (c, m) => { if (!c) { failed++; console.log('FAIL: ' + m); } };
const test = (name, fn) => { const before = failed; try { fn(); } catch (e) { failed++; console.log('FAIL (threw): ' + name + ' ' + e.message); } console.log((failed === before ? 'PASS' : 'FAIL') + ': ' + name); };

test('1. labels are normalised the way shops print them', () => {
  ok(normalizeLabel(' s / m ') === 'S-M', 's / m');
  ok(normalizeLabel('XL/2XL') === 'XL-XXL', 'XL/2XL ' + normalizeLabel('XL/2XL'));
  ok(normalizeLabel('3xl') === '3XL' && normalizeLabel('M – L') === 'M-L', 'dash + case');
  ok(normalizeLabel('') === '' && normalizeLabel(null) === '', 'empty');
});
test('2. isSizeLabel accepts letter sizes, groups and numbers but not words', () => {
  ok(isSizeLabel('S-M') && isSizeLabel('3XL') && isSizeLabel('44') && isSizeLabel('xxl'), 'valid');
  ok(!isSizeLabel('Chest') && !isSizeLabel('Size') && !isSizeLabel(''), 'invalid');
});
test('3. rank: grouped labels sit between their parts, numbers have none', () => {
  ok(rankOfLabel('S-M') === 2.5 && rankOfLabel('XS') === 1 && rankOfLabel('3XL') === 7, 'ranks');
  ok(rankOfLabel('44') === null, 'numeric');
});
test('4. sortLabels orders XS, S-M, M-L, XL, 3XL; numbers by value; unknown keeps order', () => {
  const s = sortLabels(['XL', '3XL', 'XS', 'M-L', 'S-M']);
  ok(s.join() === 'XS,S-M,M-L,XL,3XL', s.join());
  ok(sortLabels(['48', '44', '46']).join() === '44,46,48', 'numeric');
  ok(sortLabels(['Free', 'Big']).join() === 'Free,Big', 'unknown order kept');
});
test('5. orderedSizeNames honours an explicit sizeOrder (needed for numeric keys)', () => {
  const sizes = { '46': {}, '44': {}, '48': {} };
  ok(orderedSizeNames(sizes, ['44', '46', '48']).join() === '44,46,48', 'explicit');
  ok(orderedSizeNames({ L: {}, S: {}, M: {} }).join() === 'S,M,L', 'derived');
  ok(orderedSizeNames({ S: {}, M: {}, L: {} }, ['L', 'ghost']).join() === 'L,S,M', 'unknown names dropped, rest sorted after');
});
test('6. defaultSizeKey: refSize, else M, else middle', () => {
  ok(defaultSizeKey({ S: 1, M: 1, L: 1 }, null, 'L') === 'L', 'ref');
  ok(defaultSizeKey({ S: 1, M: 1, L: 1 }) === 'M', 'M');
  ok(defaultSizeKey({ XS: 1, 'S-M': 1, 'M-L': 1, XL: 1 }) === 'S-M', 'middle of four = second');
});
test('7. template rows for any label: interpolated, extrapolated, numeric spread', () => {
  const tpl = { S: { chest: 100, length: 60 }, M: { chest: 104, length: 62 }, L: { chest: 108, length: 64 }, XL: { chest: 112, length: 66 } };
  ok(templateRowFor(tpl, 'M').chest === 104, 'exact');
  ok(templateRowFor(tpl, 'S-M').chest === 102, 'between');
  ok(templateRowFor(tpl, 'XXL').chest === 116 && templateRowFor(tpl, 'XS').chest === 96, 'extrapolated');
  ok(templateRowFor(tpl, '3XL').chest === 120, '3XL ' + templateRowFor(tpl, '3XL').chest);
  ok(templateRowFor(tpl, '44', 0, 4).chest === 100 && templateRowFor(tpl, '50', 3, 4).chest === 112, 'numeric spread');
});

console.log(failed ? `${failed} test(s) FAILED` : 'All sizeLabels tests passed.');
process.exit(failed ? 1 : 0);
