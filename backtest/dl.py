import os,json,subprocess,urllib.parse,sys,time,gzip,re
sym=sys.argv[1]
base="https://trade4me-proxy.ddr-ai.workers.dev/data/v2/stocks/%s/bars"%sym
tok=None; out=[]
def parse(t):
    m=re.match(r"\w+ (\d{4}-\d\d-\d\d) (\d+):(\d\d) (AM|PM)",t)
    if m:
        h=int(m.group(2))%12+(12 if m.group(4)=="PM" else 0)
        return "%s %02d:%s"%(m.group(1),h,m.group(3))
    return t
while True:
    q={"timeframe":"5Min","start":"2016-01-01T00:00:00Z","end":"2026-12-30T00:00:00Z","limit":"10000","feed":"sip","adjustment":"all"}
    if tok: q["page_token"]=tok
    for a in range(6):
        try:
            r=subprocess.run(["curl","-s","-m","90","-H","Authorization: Bearer "+os.environ["DT_TOKEN"],base+"?"+urllib.parse.urlencode(q)],capture_output=True,text=True)
            d=json.loads(r.stdout); break
        except Exception as e: print(e,r.stdout[:200],file=sys.stderr); time.sleep(3)
    out+=[(parse(b["t"]),b["o"],b["h"],b["l"],b["c"],b["v"],b.get("vw",b["c"])) for b in d.get("bars") or []]
    tok=d.get("next_page_token")
    if not tok: break
json.dump(out,gzip.open(sym+".json.gz","wt"))
print(sym,len(out),out[0][0],out[-1][0])
