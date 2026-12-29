import base64
import csv
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import extract                      # noqa: E402
import fit                          # noqa: E402

ROOT = extract.ROOT
model = json.loads((ROOT / 'model.json').read_text())
meta = {r['subject_id']: r for r in extract.read_csv(ROOT / 'testB' / 'hwg_metadata.csv')}
photos = extract.read_csv(ROOT / 'testB' / 'subject_to_photo_map.csv')
seen, picks = set(), []
for p in photos:                    # two women and two men, different people
    g = meta[p['subject_id']]['gender']
    if p['subject_id'] in seen or sum(1 for q in picks if q['gender'] == g) >= 2:
        continue
    seen.add(p['subject_id']); picks.append({**p, 'gender': g})
    if len(picks) == 4:
        break

cases = []
for p in picks:
    m = meta[p['subject_id']]
    h, kg = float(m['height_cm']), float(m['weight_kg'])
    masks = {k: extract.load_mask(ROOT / 'testB' / d / f"{p['photo_id']}.png") for k, d in (('front', 'mask'), ('side', 'mask_left'))}
    W, D = extract.profile(masks['front'], h), extract.profile(masks['side'], h)
    x = np.array(W + D + [h, kg, kg / (h / 100) ** 2])
    pred = {}
    for t in fit.TARGETS:
        mm = model['models'][p['gender']][t]
        pred[t] = float(((x - np.array(mm['mu'])) / np.array(mm['sd'])) @ np.array(mm['coef']) + mm['intercept'])
    cases.append({'gender': p['gender'], 'height': h, 'weight': kg, 'W': W, 'D': D, 'pred': pred,
                  'masks': {k: {'w': int(v.shape[1]), 'h': int(v.shape[0]), 'bits': base64.b64encode(np.packbits(v.ravel()).tobytes()).decode()} for k, v in masks.items()}})
(ROOT / 'js_fixture.json').write_text(json.dumps(cases))
print('written', ROOT / 'js_fixture.json', len(cases), 'cases')
