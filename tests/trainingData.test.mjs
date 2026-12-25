// Node test for js/core/trainingData.js (buildSample only; IndexedDB needs a browser). Run: node tests/trainingData.test.mjs
import { buildSample } from '../js/core/trainingData.js';
let failed = 0;
const ok = (c, m) => { if (!c) { failed++; console.log('FAIL:', m); } else console.log('PASS:', m); };

const s = buildSample({
  id: 'a', imageDataUrl: 'data:image/jpeg;base64,xx', width: 100, height: 80, pxPerMm: 2,
  autoPts: { shL: { x: 10, y: 10 }, axL: { x: 50, y: 50 } }, finalPts: { shL: { x: 10, y: 30 }, axL: { x: 50, y: 50 }, top: { x: 5, y: 5 } },
  measurements: { chest: 99 }, garmentType: 'cardigan', sleeveType: 'long', hood: false, now: 1,
});
ok(s.movedCm.shL === 1 && s.movedCm.axL === 0, 'movedCm = how far the admin dragged each suggested point (20 px / 2 px per mm = 1 cm)');
ok(!('top' in s.movedCm), 'a point without a suggestion has no movedCm');
ok(s.points.top.x === 5 && s.autoPoints.shL.y === 10 && s.measurements.chest === 99 && s.garmentType === 'cardigan', 'points, auto points and metadata are kept');
ok(s.createdAt === 1 && s.pxPerMm === 2, 'timestamp and scale kept');
console.log(failed ? `${failed} test(s) FAILED` : 'All trainingData tests passed.');
process.exit(failed ? 1 : 0);
