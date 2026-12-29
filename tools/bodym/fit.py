import csv
import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2] / 'data' / 'bodym'
TARGETS = ['chest', 'waist', 'hip', 'shoulder-breadth']


def load():
    with open(ROOT / 'features.csv', newline='') as fh:
        rows = list(csv.DictReader(fh))
    cols = list(rows[0].keys())
    return rows, cols


def ellipse(w, d):                                   # Ramanujan, same as bodyMeasure.js
    a, b = w / 2, d / 2
    return np.pi * (3 * (a + b) - np.sqrt((3 * a + b) * (a + 3 * b)))


def feature_matrix(rows, wcols, dcols):
    W = np.array([[float(r[c]) for c in wcols] for r in rows])
    D = np.array([[float(r[c]) for c in dcols] for r in rows])
    h = np.array([float(r['height']) for r in rows])
    kg = np.array([float(r['weight']) for r in rows])
    bmi = kg / (h / 100) ** 2
    X = np.hstack([W, D, h[:, None], kg[:, None], bmi[:, None]])
    return X, W, D


def ridge_fit(X, y, lam):
    mu, sd = X.mean(0), X.std(0) + 1e-9
    Z = (X - mu) / sd
    ym = y.mean()
    A = Z.T @ Z + lam * np.eye(Z.shape[1])
    coef = np.linalg.solve(A, Z.T @ (y - ym))
    return mu, sd, coef, ym


def ridge_predict(model, X):
    mu, sd, coef, ym = model
    return ((X - mu) / sd) @ coef + ym


def main():
    rows, cols = load()
    wcols = [c for c in cols if c.startswith('W')]
    dcols = [c for c in cols if c.startswith('D')]
    result = {'wcols': wcols, 'dcols': dcols, 'models': {}}
    print(f'{len(rows)} photos\n')
    for gender in ('female', 'male'):
        sub = [r for r in rows if r['gender'] == gender]
        sp = {s: [r for r in sub if r['split'] == s] for s in ('train', 'testA', 'testB')}
        print(f'=== {gender}: train {len(sp["train"])}  testA {len(sp["testA"])}  testB {len(sp["testB"])} photos')
        data = {s: feature_matrix(sp[s], wcols, dcols) for s in sp}
        result['models'][gender] = {}
        for t in TARGETS:
            y = {s: np.array([float(r[f'T_{t}']) for r in sp[s]]) for s in sp}
            # 1) plain ellipse, best single row (optimistic baseline)
            best = None
            for i, (wc, dc) in enumerate(zip(wcols, dcols)):
                pred = ellipse(data['testA'][1][:, i], data['testA'][2][:, i])
                err = np.abs(pred - y['testA']).mean()
                if best is None or err < best[0]:
                    best = (err, i)
            i = best[1]
            e_pred = ellipse(data['testB'][1][:, i], data['testB'][2][:, i])
            e_err = np.abs(e_pred - y['testB']).mean(); e_bias = (e_pred - y['testB']).mean()
            # 2) ridge, lambda chosen on testA, reported on testB
            scores = []
            for lam in (0.1, 1, 10, 100, 1000):
                m = ridge_fit(data['train'][0], y['train'], lam)
                scores.append((np.abs(ridge_predict(m, data['testA'][0]) - y['testA']).mean(), lam))
            lam = min(scores)[1]
            model = ridge_fit(data['train'][0], y['train'], lam)
            r_pred = ridge_predict(model, data['testB'][0])
            r_err = np.abs(r_pred - y['testB']).mean(); r_bias = (r_pred - y['testB']).mean()
            # 3) ridge WITHOUT weight (to see what the weight gives)
            keep = [k for k in range(data['train'][0].shape[1]) if k not in (data['train'][0].shape[1] - 2, data['train'][0].shape[1] - 1)]
            m2 = ridge_fit(data['train'][0][:, keep], y['train'], lam)
            n_err = np.abs(ridge_predict(m2, data['testB'][0][:, keep]) - y['testB']).mean()
            print(f'  {t:17s} ellipse(best row {wcols[i]}): {e_err:5.2f} cm (bias {e_bias:+.2f}) | ridge no weight: {n_err:5.2f} | ridge+weight: {r_err:5.2f} cm (bias {r_bias:+.2f}) lambda={lam}')
            mu, sd, coef, ym = model
            result['models'][gender][t] = {'mu': mu.tolist(), 'sd': sd.tolist(), 'coef': coef.tolist(), 'intercept': float(ym),
                                           'testB_mae_cm': float(r_err), 'ellipse_testB_mae_cm': float(e_err)}
        print()
    (ROOT / 'model.json').write_text(json.dumps(result))
    print('written', ROOT / 'model.json')


if __name__ == '__main__':
    main()
