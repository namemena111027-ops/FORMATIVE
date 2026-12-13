# per-category / per-element diffs between design.jpg and live.png using cats.json boxes
import json, os, sys
import numpy as np
from PIL import Image
import os
OUT = os.environ.get('OUT', os.getcwd())
DESIGN = os.environ.get('DESIGN', os.path.join(OUT, 'design.jpg'))
LIVE = os.environ.get('LIVE', os.path.join(OUT, 'live.png'))
D = np.asarray(Image.open(DESIGN).convert('L'), dtype=np.int16)
L = np.asarray(Image.open(LIVE).convert('L'), dtype=np.int16)
C = json.load(open(os.path.join(OUT, 'cats.json')))
def m(b, dx=0, dy=0):
    x0, y0, x1, y1 = b
    x0, y0 = max(x0, 1), max(y0, 1); x1, y1 = min(x1, 1439), min(y1, 877)
    if x1 <= x0 or y1 <= y0: return None
    d = D[y0:y1, x0:x1]; l = L[y0 + dy:y1 + dy, x0 + dx:x1 + dx]
    a = np.abs(d - l)
    return a.mean(), (a > 32).mean() * 100
out = {}
for cat, items in C.items():
    rows = []
    for it in items:
        r = m(it['b'])
        if r is None: continue
        best = min((m(it['b'], dx, dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1)), key=lambda t: t[0])
        area = (it['b'][2] - it['b'][0]) * (it['b'][3] - it['b'][1])
        rows.append((it['n'], it['reg'], it['b'], r[0], r[1], best[0], best[1], area))
    if not rows: continue
    A = sum(r[7] for r in rows)
    wm = sum(r[3] * r[7] for r in rows) / A; wp = sum(r[4] * r[7] for r in rows) / A; bm = sum(r[5] * r[7] for r in rows) / A; bp = sum(r[6] * r[7] for r in rows) / A
    out[cat] = dict(n=len(rows), mean=round(wm, 2), mismatch=round(wp, 1), mean_shift1=round(bm, 2), mismatch_shift1=round(bp, 1),
                    worst=[dict(n=r[0], reg=r[1], b=r[2], mean=round(r[3], 1), mis=round(r[4], 1), mis1=round(r[6], 1)) for r in sorted(rows, key=lambda r: -r[6])[:8]])
json.dump(out, open(os.path.join(OUT, 'cats_score.json'), 'w'), ensure_ascii=False, indent=1)
for k, v in out.items():
    print(f"{k:11s} n={v['n']:3d} mean={v['mean']:5.2f} mismatch>32={v['mismatch']:5.1f}%  (best ±1px: mean={v['mean_shift1']:5.2f} mismatch={v['mismatch_shift1']:5.1f}%)")
    for w in v['worst'][:5]: print('     ', w)
