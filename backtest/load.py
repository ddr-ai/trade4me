import gzip,json,pandas as pd,numpy as np
def load(sym):
    d=json.load(gzip.open(sym+".json.gz","rt"))
    df=pd.DataFrame(d,columns="t o h l c v vw".split())
    df["t"]=pd.to_datetime(df.t,utc=True).dt.tz_convert("America/New_York")
    df=df[(df.t.dt.time>=pd.Timestamp("09:30").time())&(df.t.dt.time<pd.Timestamp("16:00").time())]
    df["date"]=df.t.dt.date; df["mod"]=(df.t.dt.hour*60+df.t.dt.minute-570)//5  # bar index 0..77
    return df
for s in ["SPY","QQQ"]:
    df=load(s); df.to_parquet(s+".pq"); print(s,len(df),df.date.nunique(),df.groupby("date").size().describe()[["min","50%"]].tolist())
