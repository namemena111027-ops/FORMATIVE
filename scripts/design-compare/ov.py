# usage: ov.py x0 y0 x1 y1 scale out  -> rows: design / live / 50% blend / |diff|x3 (with grid every 10px)
import sys, os
from PIL import Image, ImageChops, ImageDraw
import os
OUT = os.environ.get('OUT', os.getcwd())
DESIGN = os.environ.get('DESIGN', os.path.join(OUT, 'design.jpg'))
LIVE = os.environ.get('LIVE', os.path.join(OUT, 'live.png'))
x0,y0,x1,y1,k=map(int,sys.argv[1:6]); out=sys.argv[6]
d=Image.open(DESIGN).convert('RGB').crop((x0,y0,x1,y1))
l=Image.open(LIVE).convert('RGB').crop((x0,y0,x1,y1))
bl=Image.blend(d,l,0.5)
df=ImageChops.difference(d,l).point(lambda v: min(255,v*3))
rows=[d,l,bl,df]; W=(x1-x0)*k; H=(y1-y0)*k; pad=18
c=Image.new('RGB',(W+pad,(H+4)*4+pad),(0,0,0)); dr=ImageDraw.Draw(c)
for i,im in enumerate(rows):
    c.paste(im.resize((W,H),Image.NEAREST),(pad,pad+i*(H+4)))
for x in range(x0-x0%10+10,x1,10):
    X=pad+(x-x0)*k; dr.line([(X,pad),(X,c.size[1])],fill=(255,0,255) if x%50==0 else (0,90,160))
    if x%(20 if k<4 else 10)==0: dr.text((X+1,3),str(x),fill=(255,255,0))
for i in range(4):
    for y in range(y0-y0%10+10,y1,10):
        Y=pad+i*(H+4)+(y-y0)*k; dr.line([(pad,Y),(c.size[0],Y)],fill=(255,0,255) if y%50==0 else (0,90,160)); dr.text((1,Y+1),str(y%100),fill=(255,255,0))
c.save(out)
