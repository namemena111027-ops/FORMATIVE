# reference points for the category metric: the design against itself moved 1 px, and against an empty box (the element missing)
import json, numpy as np
from PIL import Image
import os
OUT = os.environ.get('OUT', os.getcwd())
DESIGN = os.environ.get('DESIGN', os.path.join(OUT, 'design.jpg'))
LIVE = os.environ.get('LIVE', os.path.join(OUT, 'live.png'))
D=np.asarray(Image.open(DESIGN).convert('L'),dtype=np.int16)
C=json.load(open(os.path.join(OUT, 'cats.json')))
for cat,items in C.items():
    tot=[0,0,0,0,0]
    for it in items:
        x0,y0,x1,y1=it['b']; x0,y0=max(x0,1),max(y0,1); x1,y1=min(x1,1438),min(y1,876)
        if x1<=x0 or y1<=y0: continue
        d=D[y0:y1,x0:x1]; s=D[y0:y1,x0+1:x1+1]
        border=np.concatenate([D[y0-1,x0:x1],D[y1,x0:x1],D[y0:y1,x0-1],D[y0:y1,x1]])
        blank=np.full_like(d,int(np.median(border)))
        a=d.size
        tot[0]+=np.abs(d-s).mean()*a; tot[1]+=(np.abs(d-s)>32).mean()*a; tot[2]+=np.abs(d-blank).mean()*a; tot[3]+=(np.abs(d-blank)>32).mean()*a; tot[4]+=a
    if tot[4]: print(f"{cat:11s} design vs itself moved 1px: mean={tot[0]/tot[4]:.2f} mismatch={100*tot[1]/tot[4]:.1f}%   design vs empty box: mean={tot[2]/tot[4]:.2f} mismatch={100*tot[3]/tot[4]:.1f}%")
