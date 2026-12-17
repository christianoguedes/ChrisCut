import subprocess, sys, time, json, numpy as np, onnxruntime as ort
V=sys.argv[5]; D=sys.argv[6].rstrip("/")+"/"
START=float(sys.argv[1]); LEN=float(sys.argv[2]); FPS=float(sys.argv[3]); OUT=sys.argv[4]
W,H=1280,720
so=ort.SessionOptions(); so.intra_op_num_threads=4
yolo=ort.InferenceSession(D+"yolox_s.onnx",so); det=ort.InferenceSession(D+"face_detector.onnx",so); lm=ort.InferenceSession(D+"face_landmarks_detector.onnx",so)
T={"yolo":0,"det":0,"lm":0,"n_det":0,"n_lm":0,"n_yolo":0}

def yolox(rgb):
    r=640/max(W,H); nw,nh=int(W*r),int(H*r)
    ys=(np.arange(nh)/r).astype(int); xs=(np.arange(nw)/r).astype(int)
    small=rgb[ys][:,xs]
    img=np.full((640,640,3),114,np.float32); img[:nh,:nw]=small[:,:,::-1]
    t=time.time(); out=yolo.run(None,{yolo.get_inputs()[0].name:img.transpose(2,0,1)[None]})[0][0]; T["yolo"]+=time.time()-t; T["n_yolo"]+=1
    grids=[];strides=[]
    for s in (8,16,32):
        g=640//s; yy,xx=np.meshgrid(np.arange(g),np.arange(g),indexing="ij")
        grids.append(np.stack([xx,yy],-1).reshape(-1,2)); strides.append(np.full((g*g,1),s))
    grids=np.concatenate(grids); strides=np.concatenate(strides)
    xy=(out[:,:2]+grids)*strides; wh=np.exp(out[:,2:4])*strides; sc=out[:,4]*out[:,5]
    k=sc>0.4; b=np.concatenate([xy[k]-wh[k]/2,xy[k]+wh[k]/2],1)/r; sc=sc[k]
    order=np.argsort(-sc); keep=[]
    for i in order:
        ok=True
        for j in keep:
            ix=max(0,min(b[i,2],b[j,2])-max(b[i,0],b[j,0])); iy=max(0,min(b[i,3],b[j,3])-max(b[i,1],b[j,1]))
            inter=ix*iy; u=(b[i,2]-b[i,0])*(b[i,3]-b[i,1])+(b[j,2]-b[j,0])*(b[j,3]-b[j,1])-inter
            if inter/u>0.5: ok=False;break
        if ok: keep.append(i)
    return [(b[i],sc[i]) for i in keep]

def crop(rgb,cx,cy,side,size):
    # square crop centred (cx,cy), zero padded, nearest resize
    xs=(cx-side/2+(np.arange(size)+0.5)*side/size).astype(int); ys=(cy-side/2+(np.arange(size)+0.5)*side/size).astype(int)
    vx=(xs>=0)&(xs<W); vy=(ys>=0)&(ys<H)
    out=np.zeros((size,size,3),np.float32)
    out[np.ix_(vy,vx)]=rgb[np.ix_(ys[vy],xs[vx])]
    return out

ANCH=[]
for g,n in ((16,2),(8,6)):
    for y in range(g):
        for x in range(g):
            for _ in range(n): ANCH.append(((x+0.5)/g,(y+0.5)/g))
ANCH=np.array(ANCH,np.float32)

def blaze(rgb,cx,cy,side):
    c=crop(rgb,cx,cy,side,128)/127.5-1
    t=time.time(); reg,cls=det.run(None,{"input":c[None]}); T["det"]+=time.time()-t; T["n_det"]+=1
    names=[o.name for o in det.get_outputs()]
    if names[0]!="regressors": reg,cls=cls,reg
    s=1/(1+np.exp(-np.clip(cls[0,:,0],-50,50))); i=int(np.argmax(s))
    if s[i]<0.5: return None
    r=reg[0,i]; fx=r[0]/128+ANCH[i,0]; fy=r[1]/128+ANCH[i,1]; fw=r[2]/128; fh=r[3]/128
    return (cx-side/2+fx*side, cy-side/2+fy*side, max(fw,fh)*side, float(s[i]))

def landmarks(rgb,cx,cy,side):
    c=crop(rgb,cx,cy,side,256)/255.0
    t=time.time(); o=lm.run(None,{lm.get_inputs()[0].name:c[None]}); T["lm"]+=time.time()-t; T["n_lm"]+=1
    pts=o[0].reshape(478,3); pres=1/(1+np.exp(-float(o[1].reshape(-1)[0])))
    p=np.stack([cx-side/2+pts[:,0]*side/256, cy-side/2+pts[:,1]*side/256],1)
    return p,pres

n=int(LEN*FPS)
p=subprocess.Popen(["ffmpeg","-v","error","-ss",str(START),"-t",str(LEN),"-i",V,"-vf",f"fps={FPS}","-f","rawvideo","-pix_fmt","rgb24","-"],stdout=subprocess.PIPE)
roi=[None,None]; boxes=[None,None]; rows=[]
t0=time.time()
for f in range(n):
    buf=p.stdout.read(W*H*3)
    if len(buf)<W*H*3: break
    rgb=np.frombuffer(buf,np.uint8).reshape(H,W,3)
    ppl=[b for b,s in yolox(rgb) if (b[3]-b[1])>0.3*H]
    ppl=sorted(ppl,key=lambda b:b[0]+b[2])[:2]
    row={"t":START+f/FPS}
    for k in range(2):
        if k<len(ppl): boxes[k]=ppl[k]
        b=boxes[k]; val=None; face=None
        if b is None: row[f"m{k}"]=None; continue
        if roi[k] is not None:
            # the tracked face must still be inside this person's box
            if not (b[0]-20<roi[k][0]<b[2]+20): roi[k]=None
        if roi[k] is None:
            bw=b[2]-b[0]; side=bw*0.8
            fb=blaze(rgb,(b[0]+b[2])/2,b[1]+side*0.42,side)
            if fb: roi[k]=(fb[0],fb[1],fb[2]*1.6)
        if roi[k] is not None:
            pts,pres=landmarks(rgb,*roi[k])
            if pres>0.5:
                fh=np.linalg.norm(pts[10]-pts[152]); mo=np.linalg.norm(pts[13]-pts[14]); mw=np.linalg.norm(pts[61]-pts[291])
                val=float(mo/fh); face=float(fh)
                mn=pts.min(0); mx=pts.max(0); c=(mn+mx)/2; roi[k]=(float(c[0]),float(c[1]),float(max(mx-mn))*1.5)
                row[f"w{k}"]=float(mw/fh); row[f"yaw{k}"]=float((pts[1][0]-(pts[234][0]+pts[454][0])/2)/max(1,abs(pts[454][0]-pts[234][0])))
            else: roi[k]=None
        row[f"m{k}"]=val; row[f"fh{k}"]=face
    rows.append(row)
el=time.time()-t0
T["frames"]=len(rows); T["elapsed"]=el
json.dump({"rows":rows,"timing":T,"fps":FPS,"start":START,"len":LEN},open(OUT,"w"))
print(json.dumps(T)); 
for k in range(2):
    v=[r.get(f"m{k}") for r in rows]; print(k,"found",sum(x is not None for x in v),"/",len(v),"face px",np.nanmedian([r.get(f"fh{k}") or np.nan for r in rows]))
