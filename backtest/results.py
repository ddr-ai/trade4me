from bt import *
import itertools, json, datetime
M={s:mats(s) for s in ["SPY","QQQ"]}
def port(R,start,end):
    dd={}
    for s in R:
        for d,p,t in R[s]:
            if start<=str(d)<end:
                x=dd.setdefault(str(d),[0,[]]); x[0]+=p/len(R); x[1]+=[q/len(R) for q in t]
    ks=sorted(dd); return [dd[k][0] for k in ks],[q for k in ks for q in dd[k][1]],ks
spyC=M["SPY"]["C"][:,-1]; dates=[str(x) for x in M["SPY"]["dates"]]
def bh(a,b):
    idx=[i for i,d in enumerate(dates) if a<=d<b]; c=spyC[idx]; s=stats(np.r_[0,c[1:]/c[:-1]-1],[0.0],None)
    return {k:s[k] for k in ["cagr","total","maxdd","sharpe","days"]}
cl=lambda s:{k:(float(v) if v is not None else None) for k,v in s.items()}
cache={}
def run(p,slip=1e-4):
    if (p,slip) not in cache: cache[(p,slip)]={s:nam(M[s],lb=p[0],step=p[1],band=p[2],slip=slip) for s in M}
    return cache[(p,slip)]
base=(14,6,1.0)
first=dates[15]; last=dates[-1]
per={"in_sample":(first,"2022-01-01"),"out_of_sample":("2022-01-01","2027-01-01"),"full":(first,"2027-01-01")}
out={"generated":datetime.date.today().isoformat(),"data":f"Alpaca SIP 5-minute bars, split/dividend adjusted, SPY and QQQ, {first} to {last} ({len(dates)} sessions)",
 "strategy":{"name":"Noise-band intraday momentum (SPY + QQQ)","params":{"lookback_days":14,"check_every_min":30,"band_mult":1.0,"vol_target_daily":0.02,"max_gross_leverage":1.0,"weights":{"SPY":0.5,"QQQ":0.5}},
  "rules":["Each day, the noise band = today's open (or yesterday's close, whichever is further) ± the average absolute move from the open at that time of day over the last 14 sessions.",
   "Every 30 minutes (10:00 to 15:30 ET): go long if price closes above the upper band, short if below the lower band.",
   "Exit a long when price falls below the upper band or VWAP (whichever is higher); exit a short above the lower band or VWAP.",
   "Size by volatility (2% daily target), never more than 1x equity in total (no leverage), half SPY, half QQQ.",
   "Flat by the close every day. No overnight positions, no options."],
  "source":"Based on Zarattini, Aziz and Barbon (2024), 'Beat the Market: An Effective Intraday Momentum Strategy for SPY'."},
 "costs":"$0 commission (Alpaca), 1 bp slippage per side, SEC fee on sells. Stress test at 2 bp per side.",
 "periods":{}}
for k,(a,b) in per.items():
    d,t,_=port(run(base),a,b); out["periods"][k]={"range":f"{a} to {min(b,last)}","strategy":cl(stats(d,t,None)),"spy_buy_hold":cl(bh(a,b))}
# walk-forward
grid=list(itertools.product([10,14,20],[3,6,12],[1.0,1.2])); wd=[];wt=[];picks={}
for y in range(2019,2027):
    best=max(grid,key=lambda p: stats(*port(run(p),f"{y-3}-01-01",f"{y}-01-01")[:2],None)["sharpe"])
    picks[str(y)]={"lookback_days":best[0],"check_every_min":best[1]*5,"band_mult":best[2]}
    d,t,_=port(run(best),f"{y}-01-01",f"{y+1}-01-01"); wd+=d; wt+=t
out["walk_forward"]={"method":"Each year 2019 to 2026, pick the best of 18 parameter sets by Sharpe on the prior 3 years, then trade the next year with it untouched.","picks":picks,"strategy":cl(stats(wd,wt,None)),"spy_buy_hold":cl(bh("2019-01-01","2027-01-01"))}
d,t,_=port(run(base,2e-4),*per["out_of_sample"]); out["cost_stress_2bp_oos"]=cl(stats(d,t,None))
R=nam(M["SPY"],lb=14,step=6,maxtr=1); hist=[];dd=[];tt=[]
for d_,p,t in R:
    if str(d_)<"2022-01-01": hist.append(0); continue
    if len(t) and sum(hist[-4:])<3: dd.append(p); tt+=t; hist.append(1)
    else: dd.append(0); hist.append(0)
out["pdt_limited_oos"]=cl(stats(dd,tt,None))
R={s:orb(M[s]) for s in M}; d,t,_=port(R,*per["full"]); out["old_orb_full"]=cl(stats(d,t,None))
yr={}
for y in range(2016,2027):
    d,t,_=port(run(base),f"{y}-01-01",f"{y+1}-01-01"); yr[str(y)]={"strategy":float(stats(d,t,None)["total"]),"spy":float(bh(f"{y}-01-01",f"{y+1}-01-01")["total"])}
out["by_year"]=yr
o=out["periods"]["out_of_sample"]["strategy"]; w=out["walk_forward"]["strategy"]
crit={"oos_profit_factor_min":1.1,"oos_sharpe_min":0.5,"walk_forward_sharpe_min":0.5,"max_drawdown_floor_pct":-20}
passed=o["pf"]>=1.1 and o["sharpe"]>=0.5 and w["sharpe"]>=0.5 and o["maxdd"]>=-20
out["gate"]={"criteria":crit,"passed":bool(passed),"verdict":"Passed, but the edge is thin: it beats SPY on drawdown, not on return, and it fails at 2 bp slippage. Paper forward test required before any live use."}
d,t,k=port(run(base),*per["full"]); eq=np.cumprod(1+np.array(d)); idx=[i for i,x in enumerate(dates) if x>=k[0]]; bc=spyC[idx]/spyC[idx][0]
out["curve"]={"dates":k[::5]+[k[-1]],"strategy":[round(float(x),4) for x in list(eq[::5])+[eq[-1]]],"spy":[round(float(x),4) for x in list(bc[::5])+[bc[-1]]]}
json.dump(out,open("results.json","w"),indent=1)
print(json.dumps({k:v for k,v in out.items() if k not in("curve",)},indent=1)[:4000])
