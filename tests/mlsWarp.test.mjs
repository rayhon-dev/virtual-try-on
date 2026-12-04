import assert from 'node:assert/strict';
import { mlsWarp, hasFlippedTriangles } from '../js/core/mlsWarp.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

const squareSrc = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 0, y: 100 },
  { x: 100, y: 100 },
];

test('1. Identity when src == dst', () => {
  for (const pt of [{ x: 25, y: 40 }, { x: 50, y: 50 }, { x: 80, y: 15 }]) {
    const res = mlsWarp(squareSrc, squareSrc, pt);
    assert.ok(Math.abs(res.x - pt.x) < 1e-6);
    assert.ok(Math.abs(res.y - pt.y) < 1e-6);
    assert.ok(!Number.isNaN(res.x) && !Number.isNaN(res.y));
  }
});

test('2. Exact interpolation at control points', () => {
  const dst = [
    { x: 10, y: 5 },
    { x: 120, y: 10 },
    { x: 5, y: 115 },
    { x: 130, y: 110 },
  ];
  for (let i = 0; i < squareSrc.length; i++) {
    const res = mlsWarp(squareSrc, dst, squareSrc[i]);
    assert.ok(Math.abs(res.x - dst[i].x) < 1e-6);
    assert.ok(Math.abs(res.y - dst[i].y) < 1e-6);
  }
});

test('3. Pure translation', () => {
  const dst = squareSrc.map(p => ({ x: p.x + 25, y: p.y - 12 }));
  const res = mlsWarp(squareSrc, dst, { x: 37, y: 63 });
  assert.ok(Math.abs(res.x - 62) < 1e-6);
  assert.ok(Math.abs(res.y - 51) < 1e-6);
});

test('4. Uniform scaling', () => {
  const dst = squareSrc.map(p => ({ x: p.x * 1.5, y: p.y * 1.5 }));
  const res = mlsWarp(squareSrc, dst, { x: 40, y: 60 });
  assert.ok(Math.abs(res.x - 60) < 1e-6);
  assert.ok(Math.abs(res.y - 90) < 1e-6);
});

test('5. No NaN and monotonic (no flip) for a simple shear', () => {
  const dst = [
    { x: 15, y: 0 },
    { x: 115, y: 0 },
    { x: 0, y: 100 },
    { x: 100, y: 100 },
  ];
  const rows = 8;
  const cols = 8;
  const verts = [];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const res = mlsWarp(squareSrc, dst, { x: (c / cols) * 100, y: (r / rows) * 100 });
      assert.ok(Number.isFinite(res.x) && Number.isFinite(res.y));
      verts.push(res);
    }
  }
  assert.equal(hasFlippedTriangles(verts, rows, cols), false);
});

console.log(`\nAll ${passed} mlsWarp tests passed.`);
