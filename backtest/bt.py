import pandas as pd,numpy as np,json,sys
SLIP=1e-4; SEC=0.278e-4  # per side slippage, SEC fee on sells
def mats(sym):
    df=pd.read_parquet(sym+".pq")
    piv=lambda col: df.pivot_table(index="date",columns="mod",values=col,aggfunc="last").reindex(columns=range(78))
    C=piv("c"); O=piv("o"); V=piv("v"); VW=piv("vw")
    C=C.ffill(axis=1); O=O.fillna(C); V=V.fillna(0); VW=VW.fillna(C)
    ok=C.notna().all(axis=1)&(df.groupby("date").size()>=70)
    C,O,V,VW=C[ok],O[ok],V[ok],VW[ok]
    vwap=(VW*V).cumsum(1)/V.cumsum(1).replace(0,np.nan); vwap=vwap.ffill(axis=1).fillna(C)
    return dict(dates=np.array(C.index),C=C.values,O=O.values,VWAP=vwap.values)
def nam(m,lb=14,step=6,band=1.0,tvol=0.02,maxlev=1.0,maxtr=99,slip=None):
    global SLIP
    if slip is not None: SLIP=slip
    """Noise-area intraday momentum (Zarattini, Aziz, Barbon 2024 style). step in 5-min bars between checks."""
    C,O,VW,dates=m["C"],m["O"],m["VWAP"],m["dates"]
    n=len(C); op=O[:,0]; close=C[:,-1]
    move=np.abs(C/op[:,None]-1)
    dret=np.r_[np.nan,close[1:]/close[:-1]-1]
    out=[]
    for i in range(lb+1,n):
        sig=move[i-lb:i].mean(0)*band
        pc=close[i-1]; ub=max(op[i],pc)*(1+sig); lb_=min(op[i],pc)*(1-sig)
        vol=np.nanstd(dret[i-lb:i]); lev=min(maxlev,tvol/vol) if vol>0 else maxlev
        pos=0; entry=0; pnl=0.0; ntr=0; trades=[]
        checks=list(range(step-1,77,step))
        for k in range(78):
            px=C[i,k]
            if k in checks and k<77:
                newpos=pos
                if pos==1 and px<max(ub[k],VW[i,k]): newpos=0
                if pos==-1 and px>min(lb_[k],VW[i,k]): newpos=0
                if newpos==0 or pos==0:
                    if len(trades)+(1 if pos!=0 else 0)<maxtr:
                        if px>ub[k]: newpos=1
                        elif px<lb_[k]: newpos=-1
                if newpos!=pos:
                    if pos!=0:
                        r=pos*(px/entry-1)-2*SLIP-SEC; pnl+=r; trades.append(r); 
                    pos=newpos; entry=px
            if k==77 and pos!=0:
                r=pos*(px/entry-1)-2*SLIP-SEC; pnl+=r; trades.append(r); pos=0
        out.append((dates[i],pnl*lev,[t*lev for t in trades]))
    return out
def orb(m,orbars=3,rr=2.0,lastentry=24,maxlev=1.0):
    C,O,dates=m["C"],m["O"],m["dates"]; out=[]
    for i in range(1,len(C)):
        hi=C[i,:orbars].max(); lo=C[i,:orbars].min()  # approx with closes
        hi=max(hi,O[i,0]); lo=min(lo,O[i,0])
        pos=0; trades=[]
        for k in range(orbars,78):
            px=C[i,k]
            if pos==0 and k<=lastentry and not trades:
                if px>hi: pos,entry,stop=1,px,lo; tgt=px+rr*(px-lo)
                elif px<lo: pos,entry,stop=-1,px,hi; tgt=px-rr*(hi-px)
            elif pos!=0:
                hit=(pos==1 and (px<=stop or px>=tgt)) or (pos==-1 and (px>=stop or px<=tgt)) or k==77
                if hit: trades.append(pos*(px/entry-1)-2*SLIP-SEC); pos=0
        out.append((dates[i],sum(trades)*maxlev,trades))
    return out
def stats(daily,trades,dates,eq0=1.0):
    r=np.array(daily); eq=np.cumprod(1+r); yrs=len(r)/252
    cagr=eq[-1]**(1/yrs)-1 if yrs>0 else 0
    dd=(eq/np.maximum.accumulate(eq)-1).min()
    sh=r.mean()/r.std()*np.sqrt(252) if r.std()>0 else 0
    t=np.array(trades); w=t[t>0].sum(); l=-t[t<0].sum()
    return dict(cagr=round(cagr*100,2),total=round((eq[-1]-1)*100,1),maxdd=round(dd*100,2),sharpe=round(sh,2),
        winrate=round((t>0).mean()*100,1) if len(t) else 0,pf=round(w/l,2) if l>0 else None,trades=len(t),tpd=round(len(t)/len(r),2),days=len(r))
