import numpy as np, json, sys
a=np.fromfile(sys.argv[1],np.int16).astype(np.float32)/32768
SR=16000; hop=int(SR*0.02); win=int(SR*0.05)
out=[]
for i in range(0,len(a)-win,hop):
    x=a[i:i+win]; x=x-x.mean(); e=float(np.sqrt((x*x).mean()))
    f0=0.0
    if e>0.01:
        ac=np.correlate(x,x,"full")[win-1:]; ac=ac/(ac[0]+1e-9)
        lo,hi=SR//350,SR//70
        k=lo+int(np.argmax(ac[lo:hi]))
        if ac[k]>0.5: f0=SR/k
    out.append((i/SR,e,f0))
out=np.array(out); np.save(sys.argv[2],out)
v=out[out[:,2]>0,2]
print("voiced frames",len(v),"of",len(out))
h,edges=np.histogram(v,bins=np.arange(70,351,10))
for c,e in zip(h,edges): print(int(e),"#"*int(60*c/h.max()))
