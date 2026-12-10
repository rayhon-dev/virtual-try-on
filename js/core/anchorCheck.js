/**
 * anchorCheck.js — sanity check + automatic repair of the garment anchor points found by the cut step.
 *
 * Why: the anchors are detected from the cut mask (a guess). A wrong anchor used to stay wrong until someone
 * noticed it. Here every anchor is checked against the mannequin's own joints (MediaPipe, reliable): the shoulder
 * must sit next to the shoulder joint, the cuff next to the wrist, the collar near the neck, the hem below the
 * armpits, left/right at similar heights. An anchor that fails (or is missing) is replaced by a default derived from
 * the joints, and reported, so the admin never has to fix points by hand.
 *
 * Pure functions (no DOM) so they can be tested in Node. Coordinates are garment-image px: anchors = {name: [x, y]},
 * rp = mannequin landmarks {l11..l16, l23, l24: {x, y}}. S = shoulder-joint span, T = shoulder-to-hip height.
 * "L" is the viewer's left side (smaller x), "R" the right side.
 */

export function checkAnchors(anchors, rp, sleeveType = 'long') {
  const out = { ...(anchors || {}) };
  const repaired = [];
  if (!rp || !rp.l11 || !rp.l12) return { anchors: out, repaired, notes: ['no mannequin pose: anchors not checked'] };

  const jL = rp.l11.x < rp.l12.x ? rp.l11 : rp.l12; // shoulder joint on the viewer's left
  const jR = rp.l11.x < rp.l12.x ? rp.l12 : rp.l11;
  const elL = rp.l11.x < rp.l12.x ? rp.l13 : rp.l14;
  const wrL = rp.l11.x < rp.l12.x ? rp.l15 : rp.l16;
  const wrR = rp.l11.x < rp.l12.x ? rp.l16 : rp.l15;
  const Mx = (jL.x + jR.x) / 2, My = (jL.y + jR.y) / 2;
  const S = Math.hypot(jR.x - jL.x, jR.y - jL.y) || 1;
  const hipOk = rp.l23 && rp.l24;
  const hipY = hipOk ? (rp.l23.y + rp.l24.y) / 2 : My + 1.3 * S;
  const T = Math.max(1, hipY - My);
  const sides = [
    { n: 'L', sg: -1, j: jL, wr: wrL },
    { n: 'R', sg: +1, j: jR, wr: wrR },
  ];
  const ok = (v) => Array.isArray(v) && Number.isFinite(v[0]) && Number.isFinite(v[1]);
  const fix = (name, value, why) => { out[name] = [Math.round(value[0]), Math.round(value[1])]; repaired.push(`${name} (${why})`); };
  const between = (v, a, b) => v >= Math.min(a, b) && v <= Math.max(a, b);

  // A pair detected on the wrong sides (L on the right, R on the left) is swapped, not rebuilt: the positions are good.
  for (const key of ['shoulder', 'collar', 'armpit', 'hem']) {
    const a = out[key + 'L'], b = out[key + 'R'];
    if (ok(a) && ok(b) && a[0] > Mx && b[0] < Mx) {
      out[key + 'L'] = b; out[key + 'R'] = a;
      repaired.push(`${key}L/${key}R (swapped sides)`);
    }
  }

  for (const { n, sg, j, wr } of sides) {
    // shoulder: outer shoulder point, next to the joint, on the outer side
    const sh = out['shoulder' + n];
    const shDef = [j.x + sg * 0.10 * S, j.y];
    if (!ok(sh)) fix('shoulder' + n, shDef, 'missing');
    else if (sg * (sh[0] - j.x) < -0.08 * S || Math.abs(sh[0] - j.x) > 0.32 * S || Math.abs(sh[1] - j.y) > 0.20 * T) fix('shoulder' + n, shDef, 'not at the shoulder');

    // collar tip: near the neck, around the shoulder line or above it
    const co = out['collar' + n];
    const coDef = [Mx + sg * 0.16 * S, My - 0.10 * T];
    if (!ok(co)) fix('collar' + n, coDef, 'missing');
    else if (!between(sg * (co[0] - Mx), 0.02 * S, 0.45 * S) || !between(co[1], My - 0.55 * T, My + 0.10 * T)) fix('collar' + n, coDef, 'not at the neck');

    // armpit: between the torso centre and the arm, a third of the way down the torso
    const ap = out['armpit' + n];
    const apDef = [j.x + (Mx - j.x) * 0.15, My + 0.35 * T];
    if (!ok(ap)) fix('armpit' + n, apDef, 'missing');
    else if (!between(sg * (ap[0] - Mx), 0.08 * S, 0.80 * S) || !between(ap[1], My + 0.08 * T, My + 0.62 * T)) fix('armpit' + n, apDef, 'not at the armpit');

    // hem: below the armpit, not absurdly far down, on the correct side
    const hm = out['hem' + n];
    const hmDef = [Mx + sg * 0.55 * S, hipY + 0.15 * T];
    if (!ok(hm)) fix('hem' + n, hmDef, 'missing');
    else if (!between(sg * (hm[0] - Mx), 0.15 * S, 1.5 * S) || !between(hm[1], My + 0.55 * T, My + 2.8 * T)) fix('hem' + n, hmDef, 'not at the hem');

    // cuff (long sleeves only): near the wrist
    if (sleeveType === 'long' && wr) {
      const cO = out['cuffOuter' + n], cI = out['cuffInner' + n];
      const cODef = [wr.x + sg * 0.05 * S, wr.y + 0.03 * T], cIDef = [wr.x - sg * 0.05 * S, wr.y + 0.03 * T];
      const near = (c) => ok(c) && Math.abs(c[0] - wr.x) <= 0.55 * S && Math.abs(c[1] - wr.y) <= 0.32 * T;
      if (near(cO) && near(cI) && sg * (cO[0] - cI[0]) <= 0) {
        out['cuffOuter' + n] = cI; out['cuffInner' + n] = cO; // both are fine, only the order is wrong
        repaired.push(`cuffOuter${n}/cuffInner${n} (outer and inner swapped)`);
      } else if (!near(cO) || !near(cI)) {
        fix('cuffOuter' + n, cODef, 'not at the wrist');
        fix('cuffInner' + n, cIDef, 'paired with the outer cuff');
      }
    }
  }

  // left/right pairs must be at similar heights; repair the one that is further from the expected default height
  const heightDefault = { shoulder: My, collar: My - 0.10 * T, armpit: My + 0.35 * T, hem: hipY + 0.15 * T };
  for (const key of Object.keys(heightDefault)) {
    const a = out[key + 'L'], b = out[key + 'R'];
    if (ok(a) && ok(b) && Math.abs(a[1] - b[1]) > 0.22 * T) {
      const badSide = Math.abs(a[1] - heightDefault[key]) > Math.abs(b[1] - heightDefault[key]) ? 'L' : 'R';
      const good = badSide === 'L' ? b : a;
      fix(key + badSide, [out[key + badSide][0], good[1]], 'left/right heights differ');
    }
  }
  return { anchors: out, repaired, notes: [] };
}
