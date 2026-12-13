# overall + per-region mean abs diff (luma) between design and live
import sys,os
from PIL import Image, ImageChops, ImageStat
import os
OUT = os.environ.get('OUT', os.getcwd())
DESIGN = os.environ.get('DESIGN', os.path.join(OUT, 'design.jpg'))
LIVE = os.environ.get('LIVE', os.path.join(OUT, 'live.png'))
d=Image.open(DESIGN).convert('L'); l=Image.open(sys.argv[1] if len(sys.argv)>1 else LIVE).convert('L')
R={'all':(0,0,1440,878),'menubar':(0,0,1440,31),'control':(0,31,1440,66),'tabrow':(82,66,1128,98),'toolbar':(0,66,82,878),'canvas':(82,98,1128,830),'status':(82,830,1128,878),'strip':(1128,66,1175,878),'dock':(1175,66,1440,878)}
out=[]
for k,b in R.items():
    diff=ImageChops.difference(d.crop(b),l.crop(b)); out.append(f'{k}={ImageStat.Stat(diff).mean[0]:.2f}')
print(' '.join(out))
