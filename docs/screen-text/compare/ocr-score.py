import json, os, sys, re, unicodedata
from collections import Counter
H=os.path.dirname(os.path.abspath(__file__))
GT=json.load(open(os.path.join(H,"gt.json")))
def fold(w): return "".join(c for c in unicodedata.normalize("NFD",w) if unicodedata.category(c)!="Mn")
def words(s, f=False):
    ws=[w for w in re.findall(r"[\w]+", s.lower())]
    return [fold(w) for w in ws] if f else ws
def score(variant):
    R={}
    for f in (False, True):
        tot=Counter()
        for v,frames in GT.items():
            out=json.load(open(os.path.join(H,"out",variant,v+".json")))
            for sec,g in frames.items():
                ocr=Counter(w for l in out[sec]["lines"] for w in words(l["text"],f))
                for kind in ("main","small"):
                    need=Counter(w for t in g.get(kind,[]) for w in words(t,f))
                    hit=sum((need & ocr).values())
                    tot[kind+"_need"]+=sum(need.values()); tot[kind+"_hit"]+=hit
                allok=Counter(w for k in ("main","small","ok") for t in g.get(k,[]) for w in words(t,f))
                tot["ocr_words"]+=sum(ocr.values()); tot["ocr_right"]+=sum((ocr & allok).values())
                if not any(g.get(k) for k in ("main","small","ok")): 
                    tot["blank_frames"]+=1; tot["blank_with_text"]+= 1 if sum(ocr.values()) else 0
        R["folded" if f else "exact"]=tot
    # accents
    acc=Counter()
    for v,frames in GT.items():
        out=json.load(open(os.path.join(H,"out",variant,v+".json")))
        for sec,g in frames.items():
            ocr=Counter(w for l in out[sec]["lines"] for w in words(l["text"]))
            for t in g.get("main",[])+g.get("small",[]):
                for w in words(t):
                    if fold(w)!=w:
                        acc["need"]+=1
                        if ocr[w]>0: acc["exact"]+=1; ocr[w]-=1
    ms=[];
    for v in GT:
        out=json.load(open(os.path.join(H,"out",variant,v+".json")))
        ms+= [x.get("ms",0) for x in out.values()]
    ms.sort()
    return R, acc, ms
for variant in sys.argv[1:]:
    R,acc,ms=score(variant)
    e,f=R["exact"],R["folded"]
    pct=lambda a,b: f"{100*a/b:.0f}%" if b else "-"
    print(f"{variant:9} main {pct(e['main_hit'],e['main_need'])} (folded {pct(f['main_hit'],f['main_need'])}) | small {pct(e['small_hit'],e['small_need'])} (folded {pct(f['small_hit'],f['small_need'])}) | precision {pct(e['ocr_right'],e['ocr_words'])} (folded {pct(f['ocr_right'],f['ocr_words'])}) | accented words {acc['exact']}/{acc['need']} | blank frames with text {e['blank_with_text']}/{e['blank_frames']} | ms/frame median {ms[len(ms)//2]} p90 {ms[int(len(ms)*.9)]} mean {sum(ms)//len(ms)}")
