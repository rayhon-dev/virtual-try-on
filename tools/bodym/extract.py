import csv
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2] / 'data' / 'bodym'
SPLITS = ['train', 'testA', 'testB']
FRACTIONS = [round(0.20 + 0.02 * i, 2) for i in range(19)]        # 0.20 ... 0.56 of the height below the head top
TARGETS = ['chest', 'waist', 'hip', 'shoulder-breadth', 'arm-length', 'thigh']
AVG_ROWS = 2                                                      # rows above and below that are averaged (noise)


def load_mask(path):
    return np.array(Image.open(path).convert('L')) > 127


def extent(mask):
    rows = np.where(mask.any(axis=1))[0]
    return int(rows[0]), int(rows[-1])


def run_width_at(mask, y, cx):
    """Width in px of the run of body pixels in row y that contains (or is nearest to) column cx."""
    row = mask[y]
    if not row.any():
        return 0
    xs = np.flatnonzero(row)
    # split into runs
    breaks = np.where(np.diff(xs) > 1)[0]
    starts = np.concatenate(([xs[0]], xs[breaks + 1]))
    ends = np.concatenate((xs[breaks], [xs[-1]]))
    inside = np.where((starts <= cx) & (ends >= cx))[0]
    if len(inside):
        i = inside[0]
    else:
        centres = (starts + ends) / 2
        i = int(np.argmin(np.abs(centres - cx)))
    return int(ends[i] - starts[i] + 1)


def profile(mask, height_cm):
    top, bottom = extent(mask)
    px_per_cm = (bottom - top + 1) / height_cm
    # body centre: mean column of the torso band
    band = mask[top + int(0.3 * (bottom - top)): top + int(0.55 * (bottom - top))]
    cx = np.flatnonzero(band.any(axis=0)).mean()
    out = []
    for f in FRACTIONS:
        y0 = top + f * (bottom - top)
        ws = [run_width_at(mask, int(round(y0)) + d, cx) for d in range(-AVG_ROWS, AVG_ROWS + 1)]
        out.append(float(np.mean(ws)) / px_per_cm)
    return out


def read_csv(path):
    with open(path, newline='') as fh:
        return list(csv.DictReader(fh))


def main():
    header = (['split', 'subject', 'photo', 'gender', 'height', 'weight'] + [f'T_{t}' for t in TARGETS]
              + [f'W{int(f * 100)}' for f in FRACTIONS] + [f'D{int(f * 100)}' for f in FRACTIONS])
    out_path = ROOT / 'features.csv'
    n_ok = n_bad = 0
    with open(out_path, 'w', newline='') as fh:
        w = csv.writer(fh)
        w.writerow(header)
        for split in SPLITS:
            meta = {r['subject_id']: r for r in read_csv(ROOT / split / 'hwg_metadata.csv')}
            tape = {r['subject_id']: r for r in read_csv(ROOT / split / 'measurements.csv')}
            photos = read_csv(ROOT / split / 'subject_to_photo_map.csv')
            for i, p in enumerate(photos):
                sid, pid = p['subject_id'], p['photo_id']
                if sid not in meta or sid not in tape:
                    n_bad += 1
                    continue
                f_front, f_side = ROOT / split / 'mask' / f'{pid}.png', ROOT / split / 'mask_left' / f'{pid}.png'
                if not f_front.exists() or not f_side.exists():
                    n_bad += 1
                    continue
                height = float(meta[sid]['height_cm'])
                try:
                    W = profile(load_mask(f_front), height)
                    D = profile(load_mask(f_side), height)
                except Exception as exc:                      # a broken mask: skip, but count it
                    n_bad += 1
                    print('skip', pid, exc, file=sys.stderr)
                    continue
                w.writerow([split, sid, pid, meta[sid]['gender'], height, meta[sid]['weight_kg']]
                           + [float(tape[sid][t]) for t in TARGETS] + W + D)
                n_ok += 1
                if n_ok % 1000 == 0:
                    print(f'{n_ok} done', flush=True)
    print(f'written {out_path}: {n_ok} photos, {n_bad} skipped')


if __name__ == '__main__':
    main()
