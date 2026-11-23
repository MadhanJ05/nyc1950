import random, json
from lib import *
from PIL import Image, ImageDraw, ImageFont
from concurrent.futures import ThreadPoolExecutor
random.seed(2026)
plan=[("NY","New York",20,"Manhattan","man"),("MA","Boston, Suffolk",20,"Boston","bos")]
samples=[]
for st,place,n,city,pre in plan:
    pool=[e for c,e in eds(st) if c==place and "Bounded" in e["description"] and len(e["schedule_image"]["files"])>=4]
    for e in random.sample(pool,n):
        k=len(e["schedule_image"]["files"])-1
        samples.append({"id":f"{pre}{len(samples):02d}","state":st,"city":city,"ed":e["ed"],"idx":random.randint(1,max(1,int(0.7*k)))})
def render(s):
    _,e=find_ed(s["state"],s["ed"]); return crop(page_path(e,s["idx"]),(4,19,20,50),max_edge=1900,max_px=9e9)
with ThreadPoolExecutor(8) as ex: ims=list(ex.map(render,samples))
font=ImageFont.load_default(size=40)
for k in range(0,len(samples),3):
    grp=list(zip(samples[k:k+3],ims[k:k+3]))
    W=sum(i.size[0] for _,i in grp)+30*len(grp); H=max(i.size[1] for _,i in grp)+60
    sh=Image.new("L",(W,H),255); d=ImageDraw.Draw(sh); x=0
    for s,i in grp:
        d.text((x+10,5),s["id"],fill=0,font=font); sh.paste(i,(x,60)); x+=i.size[0]+30
    sh.save(f"../tests/results/nb_{k//3:02d}.jpg",quality=85)
json.dump(samples,open("../tests/results/nb_samples.json","w"),indent=1)
print(len(samples),"samples")
