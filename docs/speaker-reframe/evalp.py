import numpy as np, json, sys
d=json.load(open(sys.argv[1])); rows=d["rows"]; fps=d["fps"]
f0=np.load(sys.argv[2])
t=np.array([r["t"] for r in rows])
m=[np.array([r.get(f"m{k}") if r.get(f"m{k}") is not None else np.nan for r in rows]) for k in range(2)]
print("timing",{k:round(v,1) if isinstance(v,float) else v for k,v in d["timing"].items()})
for k in range(2): print("person",k,"face found",round(1-np.isnan(m[k]).mean(),3))
def act(k,a,b,mode):
    s=m[k][(t>=a)&(t<b)]; s=s[~np.isnan(s)]
    if len(s)<4: return np.nan
    return np.std(s) if mode=="std" else np.mean(np.abs(np.diff(s)))
def label(a,b):
    w=f0[(f0[:,0]>=a)&(f0[:,0]<b)]; v=w[w[:,2]>0,2]
    if len(w)==0 or len(v)<0.4*len(w): return None
    M=((v>=95)&(v<=140)).mean(); F=((v>=165)&(v<=300)).mean()
    return "M" if M>=0.75 else "F" if F>=0.75 else None
for W in (0.5,1.0,2.0):
  for mode in ("std","diff"):
    ok=n=0; conf={"F":[0,0],"M":[0,0]}
    for a in np.arange(t[0],t[-1]-W,W/2):
        L=label(a,a+W)
        if not L: continue
        s0,s1=act(0,a,a+W,mode),act(1,a,a+W,mode)
        if np.isnan(s0) or np.isnan(s1): continue
        P="F" if s0>s1 else "M"; n+=1; ok+=P==L; conf[L][P==L]+=1
    print(f"window {W}s {mode}: {ok}/{n} = {ok/max(1,n):.3f}  F ok/miss {conf['F'][1]}/{conf['F'][0]}  M ok/miss {conf['M'][1]}/{conf['M'][0]}")
# turns: runs of same pitch label on a 0.5 s grid (gaps of unlabeled <=1 s bridged)
grid=np.arange(t[0],t[-1]-0.5,0.5); labs=[label(a,a+0.5) for a in grid]
turns=[]; cur=None
for a,L in zip(grid,labs):
    if L is None: continue
    if cur and cur[2]==L and a-cur[1]<=1.0: cur[1]=a+0.5
    else:
        cur=[a,a+0.5,L]; turns.append(cur)
turns=[x for x in turns if x[1]-x[0]>=1.0]
ok=0; bad=[]
for a,b,L in turns:
    s0,s1=act(0,a,b,"diff"),act(1,a,b,"diff")
    if np.isnan(s0) or np.isnan(s1): continue
    P="F" if s0>s1 else "M"; ok+=P==L
    if P!=L: bad.append((round(a,1),round(b,1),L,round(float(s0),4),round(float(s1),4)))
print(f"turns (>=1 s): {ok}/{len(turns)} = {ok/max(1,len(turns)):.3f}; total speech in turns {sum(b-a for a,b,_ in turns):.0f}s; median turn {np.median([b-a for a,b,_ in turns]):.1f}s")
print("wrong turns:",bad[:25])
json.dump([[float(a),float(b),L] for a,b,L in turns],open(sys.argv[3],"w"))
