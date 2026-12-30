/* DadoTrader PWA: live Alpaca chart, paper/live account dashboard, bot analysis, backtest. No build step. */
(() => {
  "use strict";
  const TRADE = "https://paper-api.alpaca.markets";
  const DATA = "https://data.alpaca.markets";
  const WS = "wss://stream.data.alpaca.markets/v2/iex";
  // How far back to load per timeframe (keeps 1-minute history light on a phone).
  const LOOKBACK_DAYS = { "1Min": 7, "5Min": 45, "15Min": 120, "30Min": 240, "1Hour": 365, "4Hour": 730, "1Day": 1825 };
  const TF_LABEL = { "1Min": "1-minute", "5Min": "5-minute", "15Min": "15-minute", "30Min": "30-minute", "1Hour": "1-hour", "4Hour": "4-hour", "1Day": "daily" };
  const TF_SEC = { "1Min": 60, "5Min": 300, "15Min": 900, "30Min": 1800, "1Hour": 3600, "4Hour": 14400, "1Day": 86400 };
  const $ = (id) => document.getElementById(id);

  const state = {
    symbol: localStorage.getItem("pt.symbol") || "SPY",
    tf: localStorage.getItem("pt.tf") || "5Min",
    bars: [],          // {time, open, high, low, close, volume} (time = ET wall-clock seconds)
    ema20: [], ema50: [], atr: [], tr: [],
    fills: [], trades: [], positions: [], openOrders: [], lastPx: null, loading: true,
    ws: null, wsRetry: 0, loadToken: 0,
  };

  // ---------- private proxy (holds every key; this device only holds a revocable device token) ----------
  const PROXY = "https://trade4me-proxy.ddr-ai.workers.dev";
  ["pt.keyId", "pt.secret", "pt.proxy"].forEach((k) => localStorage.removeItem(k)); // no keys on the phone, ever
  const token = () => localStorage.getItem("dt.token") || "";
  const ready = () => !!token();
  state.mode = localStorage.getItem("dt.mode") === "live" ? "live" : "paper";
  async function req(path, opts = {}) {
    const r = await fetch(PROXY + path, { ...opts, headers: { Authorization: `Bearer ${token()}` } });
    if (r.status === 401) { needPair(); throw new Error("This device isn't paired yet."); }
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    return r.json();
  }
  const api = (base, path) => req((base === TRADE ? (state.mode === "live" ? "/live/trade" : "/trade") : "/data") + path);
  let pairShown = false;
  function needPair() {
    if (pairShown) return; pairShown = true;
    $("loading").classList.remove("hide"); $("loading").textContent = "Pair this device in ⚙︎ settings to load your data.";
    openSettings();
  }

  // ---------- New York time ----------
  const nyFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const offCache = new Map();
  function nyOffsetSec(utcSec) { // seconds to add to UTC to get NY wall clock
    const key = Math.floor(utcSec / 3600);
    if (offCache.has(key)) return offCache.get(key);
    const p = Object.fromEntries(nyFmt.formatToParts(new Date(key * 3600 * 1000)).map((x) => [x.type, Number(x.value)]));
    const off = (Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) / 1000) - key * 3600;
    offCache.set(key, off);
    return off;
  }
  const parseTs = (iso) => Date.parse(iso.replace(/(\.\d{3})\d+/, "$1")) / 1000;
  const toChartTime = (utcSec) => Math.floor(utcSec + nyOffsetSec(utcSec));
  const nyToday = () => {
    const p = Object.fromEntries(nyFmt.formatToParts(new Date()).map((x) => [x.type, x.value]));
    return { y: +p.year, m: +p.month, d: +p.day, ymd: `${p.year}-${p.month}-${p.day}` };
  };
  function nyLocalToUtcIso(y, m, d, h, mi) {
    const naive = Date.UTC(y, m - 1, d, h, mi) / 1000;
    return new Date((naive - nyOffsetSec(naive)) * 1000).toISOString();
  }
  const fmtTime = (t) => { // chart time (NY wall clock) -> label
    const d = new Date(t * 1000);
    return d.toLocaleString("en-US", { timeZone: "UTC", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  };
  const money = (n) => (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // ---------- charts ----------
  const LW = window.LightweightCharts;
  const baseOpts = {
    autoSize: true,
    layout: { background: { color: "#0b0f14" }, textColor: "#8b98a5", fontSize: 11 },
    grid: { vertLines: { color: "#141b24" }, horzLines: { color: "#141b24" } },
    rightPriceScale: { borderColor: "#1f2833" },
    timeScale: { borderColor: "#1f2833", timeVisible: true, secondsVisible: false, rightOffset: 6 },
    crosshair: { mode: LW.CrosshairMode.Normal },
    localization: { timeFormatter: fmtTime },
  };
  const chart = LW.createChart($("chart"), baseOpts);
  const candles = chart.addCandlestickSeries({
    upColor: "#26a69a", downColor: "#ef5350", borderVisible: false, wickUpColor: "#26a69a", wickDownColor: "#ef5350",
  });
  const volume = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
  chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
  candles.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.22 } });
  const line = (color, w = 1.5) => chart.addLineSeries({ color, lineWidth: w, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  const ema20S = line("#f5c542"), ema50S = line("#b37bff");
  const bbU = line("rgba(79,140,255,.7)", 1), bbL = line("rgba(79,140,255,.7)", 1);

  const atrChart = LW.createChart($("atr"), { ...baseOpts, timeScale: { ...baseOpts.timeScale, visible: false } });
  const atrS = atrChart.addLineSeries({ color: "#ff6b9a", lineWidth: 1.5, priceLineVisible: false });

  let syncing = false;
  const sync = (src, dst) => src.timeScale().subscribeVisibleLogicalRangeChange((r) => {
    if (syncing || !r) return; syncing = true; dst.timeScale().setVisibleLogicalRange(r); syncing = false;
  });
  sync(chart, atrChart); sync(atrChart, chart);

  let orLines = [];

  // ---------- indicators ----------
  const A20 = 2 / 21, A50 = 2 / 51;
  function computeAll() {
    const b = state.bars, n = b.length;
    state.ema20 = new Array(n); state.ema50 = new Array(n); state.tr = new Array(n); state.atr = new Array(n);
    for (let i = 0; i < n; i++) computeAt(i);
  }
  function computeAt(i) {
    const b = state.bars, c = b[i].close;
    state.ema20[i] = i === 0 ? c : A20 * c + (1 - A20) * state.ema20[i - 1];
    state.ema50[i] = i === 0 ? c : A50 * c + (1 - A50) * state.ema50[i - 1];
    const pc = i ? b[i - 1].close : b[i].open;
    state.tr[i] = Math.max(b[i].high - b[i].low, Math.abs(b[i].high - pc), Math.abs(b[i].low - pc));
    if (i < 13) state.atr[i] = null;
    else if (i === 13) { let s = 0; for (let k = 0; k <= 13; k++) s += state.tr[k]; state.atr[i] = s / 14; }
    else state.atr[i] = (state.atr[i - 1] * 13 + state.tr[i]) / 14;
  }
  function bbAt(i) {
    if (i < 19) return null;
    let s = 0, s2 = 0;
    for (let k = i - 19; k <= i; k++) { const c = state.bars[k].close; s += c; s2 += c * c; }
    const m = s / 20, sd = Math.sqrt(Math.max(0, s2 / 20 - m * m));
    return { u: m + 2 * sd, l: m - 2 * sd };
  }
  const volPoint = (b) => ({ time: b.time, value: b.volume, color: b.close >= b.open ? "rgba(38,166,154,.45)" : "rgba(239,83,80,.45)" });

  function renderAll(keepRange) {
    const range = keepRange ? chart.timeScale().getVisibleLogicalRange() : null;
    const b = state.bars;
    candles.setData(b);
    volume.setData(b.map(volPoint));
    ema20S.setData(b.map((x, i) => ({ time: x.time, value: state.ema20[i] })));
    ema50S.setData(b.map((x, i) => ({ time: x.time, value: state.ema50[i] })));
    const U = [], L = [];
    b.forEach((x, i) => { const bb = bbAt(i); if (bb) { U.push({ time: x.time, value: bb.u }); L.push({ time: x.time, value: bb.l }); } else { U.push({ time: x.time }); L.push({ time: x.time }); } });
    bbU.setData(U); bbL.setData(L);
    atrS.setData(b.map((x, i) => (state.atr[i] == null ? { time: x.time } : { time: x.time, value: state.atr[i] })));
    const n = b.length;
    if (range) chart.timeScale().setVisibleLogicalRange(range);
    else if (n) chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 150), to: n + 5 });
    updateAtrLabel();
    applyMarkers();
  }
  function renderLast() {
    const i = state.bars.length - 1, x = state.bars[i];
    computeAt(i);
    candles.update(x); volume.update(volPoint(x));
    ema20S.update({ time: x.time, value: state.ema20[i] });
    ema50S.update({ time: x.time, value: state.ema50[i] });
    const bb = bbAt(i);
    bbU.update(bb ? { time: x.time, value: bb.u } : { time: x.time });
    bbL.update(bb ? { time: x.time, value: bb.l } : { time: x.time });
    atrS.update(state.atr[i] == null ? { time: x.time } : { time: x.time, value: state.atr[i] });
    updateAtrLabel();
  }
  function updateAtrLabel() {
    const a = state.atr[state.atr.length - 1], c = state.bars.at(-1)?.close;
    $("atrVal").textContent = a ? `${a.toFixed(2)} (${((a / c) * 100).toFixed(2)}%)` : "--";
  }

  // ---------- history ----------
  async function loadHistory() {
    const token = ++state.loadToken;
    state.loading = true;
    $("loading").classList.remove("hide");
    $("loading").textContent = `Loading ${TF_LABEL[state.tf]} candles…`;
    const start = new Date(Date.now() - LOOKBACK_DAYS[state.tf] * 86400 * 1000).toISOString();
    const out = [];
    let page = null, pages = 0;
    try {
      do {
        const q = new URLSearchParams({ timeframe: state.tf, start, limit: "10000", feed: "iex", adjustment: "split", sort: "asc" });
        if (page) q.set("page_token", page);
        const r = await api(DATA, `/v2/stocks/${state.symbol}/bars?${q}`);
        if (token !== state.loadToken) return;
        for (const b of r.bars || []) {
          out.push(toBar(b));
        }
        page = r.next_page_token; pages++;
        $("loading").textContent = `Loading candles… ${out.length.toLocaleString()}`;
      } while (page && pages < 40);
    } catch (e) {
      $("loading").textContent = ready() ? `Couldn't load data: ${e.message}` : "Pair this device in ⚙︎ settings to load your data.";
      return;
    }
    // de-dupe / sort (DST edges)
    out.sort((a, b) => a.time - b.time);
    state.bars = out.filter((b, i) => i === 0 || b.time !== out[i - 1].time);
    computeAll();
    renderAll();
    state.loading = false;
    $("loading").classList.add("hide");
    loadBands();
  }
  const toBar = (b) => { const u = parseTs(b.t); return { time: toChartTime(u), u, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }; };

  // Every 15 s, pull the latest bars at the selected timeframe and merge them in.
  // Keeps the chart right even when the stream is quiet, drops, or the phone slept.
  async function pollBars() {
    if (state.loading || !ready() || document.hidden || !state.bars.length) return;
    const token = state.loadToken, tf = state.tf, P = TF_SEC[tf];
    const last = state.bars.at(-1);
    const start = new Date((last.u - 3 * P) * 1000).toISOString();
    try {
      const r = await api(DATA, `/v2/stocks/${state.symbol}/bars?${new URLSearchParams({ timeframe: tf, start, limit: "1000", feed: "iex", adjustment: "split", sort: "asc" })}`);
      if (token !== state.loadToken || tf !== state.tf) return;
      let full = false;
      for (const raw of r.bars || []) {
        const nb = toBar(raw), b = state.bars, end = b.at(-1);
        if (nb.time > end.time) {
          b.push(nb); state.ema20.push(0); state.ema50.push(0); state.tr.push(0); state.atr.push(null);
          if (!full) renderLast();
        } else {
          let i = b.length - 1; while (i > 0 && b[i].time > nb.time) i--;
          if (b[i].time !== nb.time) continue;
          const isLast = i === b.length - 1;
          // The live candle may already hold newer stream ticks than REST: keep its close, widen its range.
          if (isLast) { nb.high = Math.max(nb.high, b[i].high); nb.low = Math.min(nb.low, b[i].low); nb.close = b[i].close; nb.volume = Math.max(nb.volume, b[i].volume); }
          b[i] = nb;
          if (isLast && !full) renderLast(); else full = true;
        }
      }
      if (full) { computeAll(); renderAll(true); }
    } catch (e) { console.warn("poll", e); }
  }

  // ---------- live stream ----------
  function connectWs() {
    if (state.ws) { state.ws.onclose = null; state.ws.close(); }
    if (!ready()) return;
    const ws = new WebSocket(PROXY.replace(/^http/, "ws") + "/stream?t=" + encodeURIComponent(token()));
    state.ws = ws;
    ws.onmessage = (ev) => {
      for (const m of JSON.parse(ev.data)) {
        if (m.T === "success" && m.msg === "authenticated") {
          ws.send(JSON.stringify({ action: "subscribe", trades: [state.symbol] }));
          $("live").classList.add("on"); state.wsRetry = 0;
        } else if (m.T === "t" && m.S === state.symbol) onTrade(m.p, m.s, parseTs(m.t));
        else if (m.T === "error") console.warn("stream error", m);
      }
    };
    ws.onclose = () => {
      $("live").classList.remove("on");
      const wait = Math.min(30000, 1000 * 2 ** state.wsRetry++);
      setTimeout(connectWs, wait);
    };
  }

  function onTrade(price, size, utcSec) {
    $("last").textContent = price.toFixed(2);
    state.lastPx = price;
    scheduleOpen();
    const b = state.bars;
    if (!b.length || state.loading) return;
    const t = toChartTime(utcSec), P = TF_SEC[state.tf], last = b[b.length - 1];
    let bucket;
    if (state.tf === "1Day") bucket = Math.floor(t / 86400) * 86400;
    else if (P <= 3600) bucket = Math.floor(t / P) * P; // NY wall-clock aligned, like Alpaca's bars
    else bucket = t >= last.time ? last.time + Math.floor((t - last.time) / P) * P : -1;
    if (bucket < last.time) return; // late print
    if (bucket === last.time) {
      last.high = Math.max(last.high, price); last.low = Math.min(last.low, price);
      last.close = price; last.volume += size;
    } else {
      b.push({ time: bucket, u: utcSec - (t - bucket), open: price, high: price, low: price, close: price, volume: size });
      state.ema20.push(0); state.ema50.push(0); state.tr.push(0); state.atr.push(null);
    }
    scheduleRender();
  }
  let raf = 0;
  const scheduleRender = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; renderLast(); }); };

  // ---------- noise band (same math as the bot) ----------
  async function loadBands() {
    orLines.forEach((l) => candles.removePriceLine(l)); orLines = [];
    try {
      const start = new Date(Date.now() - 35 * 864e5).toISOString(), out = [];
      let page = null;
      do {
        const q = new URLSearchParams({ timeframe: "5Min", start, limit: "10000", feed: "iex", adjustment: "all" });
        if (page) q.set("page_token", page);
        const r = await api(DATA, `/v2/stocks/${state.symbol}/bars?${q}`); out.push(...(r.bars || [])); page = r.next_page_token;
      } while (page);
      const days = new Map();
      for (const b of out) {
        const u = parseTs(b.t), t = toChartTime(u), d = new Date(t * 1000).toISOString().slice(0, 10);
        const mins = Math.floor((t % 86400) / 60), k = Math.floor((mins - 570) / 5);
        if (k < 0 || k > 77) continue;
        if (!days.has(d)) days.set(d, []);
        days.get(d)[k] = b;
      }
      const list = [...days.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
      const today = nyToday().ymd, todayBars = (list.find(([d]) => d === today) || [null, null])[1];
      const past = list.filter(([d, b]) => d < today && b.filter(Boolean).length >= 60).slice(-15);
      if (past.length < 15) { state.band = null; renderAnalysis(); return; }
      const at = (bars, i) => { for (let j = i; j >= 0; j--) if (bars[j]) return bars[j].c; return null; };
      const lastClose = (bars) => at(bars, 77);
      const prevClose = lastClose(past[14][1]), win = past.slice(-14);
      const now = Object.fromEntries(nyFmt.formatToParts(new Date()).map((x) => [x.type, +x.value]));
      const mins = now.hour * 60 + now.minute;
      const live = !!(todayBars && todayBars[0]);
      // band for the next checkpoint (or the 10:00 one before the open)
      const nextCp = Math.min(71, Math.max(5, Math.ceil(((mins - 570) / 5 + 1) / 6) * 6 - 1));
      const sigma = win.reduce((a, [, b]) => a + Math.abs(at(b, nextCp) / b.find(Boolean).o - 1), 0) / win.length;
      const open = live ? todayBars[0].o : prevClose;
      const ub = Math.max(open, prevClose) * (1 + sigma), lb = Math.min(open, prevClose) * (1 - sigma);
      let pv = 0, vv = 0; if (live) todayBars.forEach((b) => { if (b) { pv += b.vw * b.v; vv += b.v; } });
      const cpMin = 570 + (nextCp + 1) * 5;
      state.band = { ub, lb, sigma, vwap: vv ? pv / vv : null, live, cp: `${Math.floor(cpMin / 60) > 12 ? Math.floor(cpMin / 60) - 12 : Math.floor(cpMin / 60)}:${String(cpMin % 60).padStart(2, "0")}` };
      renderAnalysis();
      if (state.tf !== "1Day") {
        const o = { color: "#ff9f43", lineWidth: 1, lineStyle: LW.LineStyle.Dashed, axisLabelVisible: true };
        orLines.push(candles.createPriceLine({ ...o, price: ub, title: "Upper band" }));
        orLines.push(candles.createPriceLine({ ...o, price: lb, title: "Lower band" }));
      }
    } catch (e) { console.warn("bands", e); }
  }

  // ---------- account, orders, trades ----------
  async function refreshAccount() {
    if (!ready()) return;
    try {
      const [acct, positions, clock, open] = await Promise.all([api(TRADE, "/v2/account"), api(TRADE, "/v2/positions"), api(TRADE, "/v2/clock"), api(TRADE, "/v2/orders?status=open&nested=true&limit=100")]);
      state.acct = acct; state.positions = positions; state.openOrders = open;
      renderOpen();
      const eq = +acct.equity, pl = eq - +acct.last_equity;
      $("equity").textContent = money(eq);
      $("pl").textContent = (pl >= 0 ? "+" : "") + money(pl);
      $("pl").className = "v " + (pl >= 0 ? "up" : "down");
      $("bp").textContent = money(+acct.buying_power);
      state.clock = clock; renderAnalysis();
      $("market").textContent = clock.is_open ? "Market open" : "Closed";
      $("market").classList.toggle("open", clock.is_open);
      state.liveOff = false;
    } catch (e) {
      console.warn(e);
      if (state.mode === "live" && /404/.test(e.message)) {
        state.liveOff = true;
        ["equity", "pl", "bp"].forEach((id) => ($(id).textContent = "--"));
        state.positions = []; state.openOrders = []; renderOpen();
        $("openView").innerHTML = '<div class="muted pad">Live mode is off. Add your own Alpaca live keys as repo secrets and set LIVE_TRADING_ENABLED, then the bot unlocks Live only after the paper forward test passes.</div>';
      }
    }
  }

  async function refreshSnapshot() {
    if (!ready()) return;
    try {
      const s = await api(DATA, `/v2/stocks/${state.symbol}/snapshot?feed=iex`);
      const last = s.latestTrade?.p ?? s.dailyBar?.c, prev = s.prevDailyBar?.c;
      if (last) $("last").textContent = last.toFixed(2);
      if (last && prev) {
        const ch = last - prev, pct = (ch / prev) * 100;
        $("change").textContent = `${ch >= 0 ? "+" : ""}${ch.toFixed(2)} (${pct.toFixed(2)}%)`;
        $("change").className = ch >= 0 ? "up" : "down";
      }
    } catch { /* ignore */ }
  }

  async function refreshTrades() {
    if (!ready()) return;
    try {
      const after = new Date(Date.now() - 365 * 86400 * 1000).toISOString();
      const orders = await api(TRADE, `/v2/orders?status=closed&symbols=${state.symbol}&limit=500&nested=true&direction=asc&after=${after}`);
      const fills = [];
      const walk = (o) => {
        if (+o.filled_qty > 0 && o.filled_at) fills.push({ t: parseTs(o.filled_at), side: o.side, qty: +o.filled_qty, px: +o.filled_avg_price });
        (o.legs || []).forEach(walk);
      };
      orders.forEach(walk);
      fills.sort((a, b) => a.t - b.t);
      // Pair fills into round trips by net position.
      const trades = []; let pos = 0, cur = null;
      for (const f of fills) {
        const signed = f.side === "buy" ? f.qty : -f.qty;
        if (pos === 0) cur = { dir: signed > 0 ? "long" : "short", entryT: f.t, qty: Math.abs(signed), cost: f.px * Math.abs(signed), exitVal: 0, exitQty: 0, exitT: null };
        else if (Math.sign(signed) === Math.sign(pos)) { cur.qty += Math.abs(signed); cur.cost += f.px * Math.abs(signed); }
        else { cur.exitQty += Math.abs(signed); cur.exitVal += f.px * Math.abs(signed); cur.exitT = f.t; }
        pos += signed;
        if (pos === 0 && cur) {
          const entryPx = cur.cost / cur.qty, exitPx = cur.exitVal / cur.exitQty;
          cur.entryPx = entryPx; cur.exitPx = exitPx;
          cur.pnl = (cur.dir === "long" ? exitPx - entryPx : entryPx - exitPx) * cur.qty;
          trades.push(cur); cur = null;
        }
      }
      if (cur) { cur.entryPx = cur.cost / cur.qty; cur.open = true; trades.push(cur); }
      state.trades = trades;
      renderTrades(); applyMarkers();
    } catch (e) { console.warn(e); }
  }

  function barTimeFor(utcSec) {
    const t = toChartTime(utcSec), b = state.bars;
    let lo = 0, hi = b.length - 1, ans = null;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (b[mid].time <= t) { ans = b[mid].time; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  }

  function applyMarkers() {
    if (!state.bars.length) return;
    const mk = [];
    for (const tr of state.trades) {
      const et = barTimeFor(tr.entryT);
      if (et != null) mk.push({
        time: et, position: tr.dir === "long" ? "belowBar" : "aboveBar",
        color: tr.dir === "long" ? "#26a69a" : "#ef5350", shape: tr.dir === "long" ? "arrowUp" : "arrowDown",
        text: `${tr.dir === "long" ? "Buy" : "Short"} ${tr.entryPx.toFixed(2)}`,
      });
      if (tr.exitT && !tr.open) {
        const xt = barTimeFor(tr.exitT);
        if (xt != null) mk.push({
          time: xt, position: tr.dir === "long" ? "aboveBar" : "belowBar",
          color: tr.pnl >= 0 ? "#4f8cff" : "#ff9f43", shape: "circle",
          text: `${tr.pnl >= 0 ? "+" : "-"}$${Math.abs(tr.pnl).toFixed(0)}`,
        });
      }
    }
    mk.sort((a, b) => a.time - b.time);
    candles.setMarkers(mk);
  }

  function renderTrades() {
    const closed = state.trades.filter((t) => !t.open);
    const list = [...closed].reverse();
    $("tradeCount").textContent = list.length ? list.length : "";
    const wins = closed.filter((t) => t.pnl > 0).length, total = closed.reduce((s, t) => s + t.pnl, 0);
    if (!list.length) { $("trades").innerHTML = '<div class="muted pad">No closed trades yet. The bot checks every 30 min, 10:00 AM–3:30 PM ET, on market days.</div>'; return; }
    const head = `<div class="trade"><span></span><span class="muted">Win rate ${closed.length ? Math.round((wins / closed.length) * 100) : 0}% · ${closed.length} closed</span><span class="pnl ${total >= 0 ? "up" : "down"}">${total >= 0 ? "+" : ""}${money(total)}</span></div>`;
    $("trades").innerHTML = head + list.map((t, i) => {
      const inT = fmtTime(toChartTime(t.entryT)), outT = t.open ? "open" : fmtTime(toChartTime(t.exitT));
      const pnl = t.open ? '<span class="pnl muted">Open</span>' : `<span class="pnl ${t.pnl >= 0 ? "up" : "down"}">${t.pnl >= 0 ? "+" : ""}${money(t.pnl)}</span>`;
      return `<div class="trade clickable" data-t="${t.entryT}">
        <span class="side-tag ${t.dir}">${t.dir.toUpperCase()}</span>
        <span>${t.qty} @ ${t.entryPx.toFixed(2)}${t.open ? "" : ` → ${t.exitPx.toFixed(2)}`}<div class="times">In ${inT} ET · Out ${outT}${t.open ? "" : " ET"}</div></span>
        ${pnl}</div>`;
    }).join("");
  }

  // ---------- current trades: open positions + open orders, live P&L ----------
  let openRaf = 0;
  const scheduleOpen = () => { if (!openRaf) openRaf = requestAnimationFrame(() => { openRaf = 0; renderOpen(); }); };
  const sgn = (n) => (n >= 0 ? "+" : "");
  function livePos(p) {
    const qty = +p.qty, avg = +p.avg_entry_price;
    const mark = p.symbol === state.symbol && state.lastPx ? state.lastPx : +p.current_price;
    const upl = qty * (mark - avg), pct = (mark / avg - 1) * 100 * Math.sign(qty);
    return { qty, avg, mark, upl, pct };
  }
  // ---------- live bot analysis: what the bot sees right now ----------
  function renderAnalysis() {
    const el = $("analysis"); if (!el) return;
    const px = state.lastPx ?? state.bars.at(-1)?.close, bd = state.band, clock = state.clock;
    const pos = (state.positions || []).find((x) => x.symbol === state.symbol);
    let status, detail = "";
    if (!["SPY", "QQQ"].includes(state.symbol)) status = "The bot trades SPY and QQQ. Switch the symbol to follow it.";
    else if (state.bot?.killed) status = "Kill switch is ON. The bot is stopped and flat until you resume it.";
    else if (pos) {
      const L = livePos(pos);
      status = `In a ${L.qty > 0 ? "long" : "short"} of ${Math.abs(L.qty)} ${state.symbol} from ${L.avg.toFixed(2)}, ${L.upl >= 0 ? "+" : ""}${money(L.upl)} live.`;
      if (bd) detail = L.qty > 0 ? `Exits at the next check if price is under ${Math.max(bd.ub, bd.vwap || 0).toFixed(2)} (band or VWAP).` : `Exits at the next check if price is over ${Math.min(bd.lb, bd.vwap || 1e9).toFixed(2)} (band or VWAP).`;
    } else if (clock && !clock.is_open) status = "Market closed. The bot wakes at 9:25 AM ET on the next trading day.";
    else if (!bd) status = "Loading the noise band…";
    else if (px) {
      if (px > bd.ub) status = `Above the upper band (${bd.ub.toFixed(2)}). Long signal at the ${bd.cp} check if it holds.`;
      else if (px < bd.lb) status = `Below the lower band (${bd.lb.toFixed(2)}). Short signal at the ${bd.cp} check if it holds.`;
      else status = `Inside the noise band. Long above ${bd.ub.toFixed(2)} (+${(bd.ub - px).toFixed(2)}), short below ${bd.lb.toFixed(2)} (-${(px - bd.lb).toFixed(2)}).`;
      detail = `Next check ${bd.cp} ET. Flat by 3:50 PM.`;
    }
    const atr = state.atr.at(-1);
    el.innerHTML = `<div class="an-status">${status}</div>${detail ? `<div class="muted">${detail}</div>` : ""}
      <div class="an-grid"><span class="muted">Price</span><span>${px ? px.toFixed(2) : "--"}</span>
      <span class="muted">Band</span><span>${bd ? `${bd.lb.toFixed(2)} – ${bd.ub.toFixed(2)} (±${(bd.sigma * 100).toFixed(2)}%)` : "--"}</span>
      <span class="muted">VWAP</span><span>${bd?.vwap ? bd.vwap.toFixed(2) : "--"}</span>
      <span class="muted">ATR 14 (${TF_LABEL[state.tf]})</span><span>${atr ? atr.toFixed(2) : "--"}</span></div>`;
  }

  // ---------- kill switch + bot state ----------
  async function refreshBot() {
    if (!ready()) return;
    try {
      state.bot = await req("/bot/state");
      $("botState").textContent = state.bot.killed ? `Kill switch ON since ${new Date(state.bot.killedAt).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ET. Bot stopped.` : `Bot armed · Paper always on · Live ${state.bot.liveConfigured ? "keys added (gated)" : "off"}`;
      $("killBtn").classList.toggle("hide", state.bot.killed); $("armBtn").classList.toggle("hide", !state.bot.killed);
      renderAnalysis();
    } catch (e) { console.warn(e); }
  }
  $("killBtn").addEventListener("click", async () => {
    if (!confirm("Kill switch: cancel all orders, close every position (paper and live), and stop the bot?")) return;
    $("killBtn").disabled = true;
    try { await req("/kill", { method: "POST" }); } catch (e) { alert("Kill failed: " + e.message); }
    $("killBtn").disabled = false; refreshBot(); refreshAccount();
  });
  $("armBtn").addEventListener("click", async () => {
    if (!confirm("Resume the bot? It starts trading again at its next 5-minute run.")) return;
    try { await req("/arm", { method: "POST" }); } catch (e) { alert(e.message); }
    refreshBot();
  });

  // ---------- Paper / Live ----------
  function renderMode() { $("modeBtn").textContent = state.mode === "live" ? "LIVE" : "Paper"; $("modeBtn").classList.toggle("live", state.mode === "live"); }
  $("modeBtn").addEventListener("click", () => {
    const next = state.mode === "live" ? "paper" : "live";
    if (next === "live" && !confirm("Show your LIVE Alpaca account (real money)? Viewing only; trading stays gated.")) return;
    state.mode = next; state.liveOff = false; localStorage.setItem("dt.mode", next); renderMode(); refreshAll();
  });

  // ---------- backtest ----------
  async function loadBacktest() {
    try {
      const r = await (await fetch("backtest/results.json", { cache: "no-cache" })).json();
      const P = r.periods, W = r.walk_forward, pct = (x) => (x == null ? "--" : `${x > 0 ? "+" : ""}${x.toFixed(1)}%`);
      const row = (label, s, b) => `<tr><td>${label}</td><td>${pct(s.cagr)}</td><td>${s.sharpe.toFixed(2)}</td><td>${s.maxdd.toFixed(1)}%</td><td>${b ? pct(b.cagr) : ""}</td><td>${b ? b.sharpe.toFixed(2) : ""}</td><td>${b ? b.maxdd.toFixed(1) + "%" : ""}</td></tr>`;
      const o = P.out_of_sample.strategy, f = P.full.strategy;
      $("backtest").innerHTML = `
        <div class="verdict">${r.gate.passed ? "Gate passed" : "Gate failed"}: ${r.gate.verdict}</div>
        <table><tr><th></th><th>CAGR</th><th>Sharpe</th><th>Max DD</th><th>SPY CAGR</th><th>SPY Sh.</th><th>SPY DD</th></tr>
        ${row("Full 2016–26", f, P.full.spy_buy_hold)}${row("In-sample –2021", P.in_sample.strategy, P.in_sample.spy_buy_hold)}${row("Out-of-sample 2022–26", o, P.out_of_sample.spy_buy_hold)}${row("Walk-forward 2019–26", W.strategy, W.spy_buy_hold)}</table>
        <div class="an-grid"><span class="muted">Win rate</span><span>${f.winrate}% (OOS ${o.winrate}%)</span>
        <span class="muted">Profit factor</span><span>${f.pf} (OOS ${o.pf})</span>
        <span class="muted">Trades/day</span><span>${f.tpd} (${f.trades.toLocaleString()} trades)</span>
        <span class="muted">At 2 bp slippage</span><span>OOS ${pct(r.cost_stress_2bp_oos.cagr)}/yr, Sharpe ${r.cost_stress_2bp_oos.sharpe}</span>
        <span class="muted">Under $25k (PDT)</span><span>OOS ${pct(r.pdt_limited_oos.cagr)}/yr, Sharpe ${r.pdt_limited_oos.sharpe}</span>
        <span class="muted">Old ORB bot</span><span>${pct(r.old_orb_full.cagr)}/yr, Sharpe ${r.old_orb_full.sharpe}</span></div>
        <div class="curve" id="btCurve"></div>
        <div class="muted small">Growth of $1: strategy (blue) vs SPY buy-and-hold (grey). ${r.costs} ${r.data}. Past results don't predict future returns.</div>`;
      const c = LW.createChart($("btCurve"), { ...baseOpts, localization: {}, timeScale: { borderColor: "#1f2833" }, handleScroll: false, handleScale: false });
      const s1 = c.addLineSeries({ color: "#4f8cff", lineWidth: 2, priceLineVisible: false });
      const s2 = c.addLineSeries({ color: "#8b98a5", lineWidth: 1, priceLineVisible: false });
      s1.setData(r.curve.dates.map((d, i) => ({ time: d, value: r.curve.strategy[i] })));
      s2.setData(r.curve.dates.map((d, i) => ({ time: d, value: r.curve.spy[i] })));
      c.timeScale().fitContent();
    } catch (e) { $("backtest").innerHTML = `<div class="muted pad">Backtest unavailable: ${e.message}</div>`; }
  }

  // ---------- market context (Alpha Vantage free tier, cached by the proxy) ----------
  async function loadNews() {
    if (!ready()) return;
    try {
      const n = await req("/av/context");
      n.note = n.note || n.rsi?.note;
      const rsi = Object.entries(n.rsi || {}).map(([s, r]) => `<span class="muted">${s} RSI 14 (daily)</span><span>${r.value.toFixed(1)} ${r.value >= 70 ? "· overbought" : r.value <= 30 ? "· oversold" : ""}<span class="muted"> · ${r.date}</span></span>`).join("");
      const act = (n.active || []).map((x) => `${x.ticker} ${x.change}`).join(" · ");
      $("news").innerHTML = (rsi ? `<div class="an-grid">${rsi}</div>` : "") + (act ? `<div><span class="muted">Most active:</span> ${act}</div>` : "") +
        (!rsi && !act ? `<div class="muted">${n.note || "Alpha Vantage data loads after its daily limit resets."}</div>` : "") +
        `<div class="muted small">Context only; the bot trades on Alpaca 5-minute bars.</div>`;
    } catch (e) { $("news").innerHTML = `<div class="muted pad">Market context unavailable.</div>`; }
  }

  function renderOpen() {
    renderAnalysis();
    const pos = state.positions || [], ords = [];
    const flat = (o) => { if (["new", "accepted", "held", "pending_new", "partially_filled", "accepted_for_bidding"].includes(o.status)) ords.push(o); (o.legs || []).forEach(flat); };
    (state.openOrders || []).forEach(flat);
    $("openCount").textContent = pos.length + ords.length || "";
    // Position card follows the selected symbol, live.
    const cur = pos.find((x) => x.symbol === state.symbol);
    if (cur) { const L = livePos(cur); $("pos").textContent = `${L.qty} @ ${L.avg.toFixed(2)}`; $("pos").className = "v " + (L.upl >= 0 ? "up" : "down"); }
    else { $("pos").textContent = "Flat"; $("pos").className = "v"; }
    if (state.mode === "live" && state.liveOff) { $("openView").innerHTML = '<div class="muted pad">Live mode is off. Add your own Alpaca live keys as repo secrets and set LIVE_TRADING_ENABLED, then the bot unlocks Live only after the paper forward test passes.</div>'; return; }
    if (!pos.length && !ords.length) { $("openView").innerHTML = '<div class="muted pad">No open positions or orders. The bot is flat.</div>'; return; }
    let total = 0;
    const pRows = pos.map((p) => {
      const L = livePos(p); total += L.upl; const dir = L.qty > 0 ? "long" : "short";
      return `<div class="trade clickable" data-sym="${p.symbol}">
        <span class="side-tag ${dir}">${dir.toUpperCase()}</span>
        <span>${p.symbol} · ${Math.abs(L.qty)} @ ${L.avg.toFixed(2)}<div class="times">Mark ${L.mark.toFixed(2)} · ${sgn(L.pct)}${L.pct.toFixed(2)}%</div></span>
        <span class="pnl ${L.upl >= 0 ? "up" : "down"}">${sgn(L.upl)}${money(L.upl)}</span></div>`;
    }).join("");
    const oRows = ords.map((o) => {
      const px = o.limit_price ? `limit ${(+o.limit_price).toFixed(2)}` : o.stop_price ? `stop ${(+o.stop_price).toFixed(2)}` : o.type;
      const role = o.type === "limit" && o.order_class === "bracket" ? "Target" : o.type === "stop" ? "Stop" : "Order";
      return `<div class="trade">
        <span class="side-tag ${o.side === "buy" ? "long" : "short"}">${o.side.toUpperCase()}</span>
        <span>${o.symbol} · ${+o.qty - +o.filled_qty} ${px}<div class="times">${role} · ${o.status.replace("_", " ")} · ${fmtTime(toChartTime(parseTs(o.submitted_at || o.created_at)))} ET</div></span>
        <span class="pnl muted">${o.time_in_force.toUpperCase()}</span></div>`;
    }).join("");
    $("openView").innerHTML =
      (pos.length ? `<div class="trade"><span></span><span class="muted">Unrealized · live</span><span class="pnl ${total >= 0 ? "up" : "down"}">${sgn(total)}${money(total)}</span></div>` + pRows : "") +
      (ords.length ? `<div class="sub-h">Open orders</div>` + oRows : "");
  }

  $("tradeTabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tab]"); if (!b) return;
    document.querySelectorAll("#tradeTabs button").forEach((x) => x.classList.toggle("on", x === b));
    $("openView").classList.toggle("hide", b.dataset.tab !== "open");
    $("trades").classList.toggle("hide", b.dataset.tab !== "history");
  });
  $("openView").addEventListener("click", (e) => {
    const row = e.target.closest("[data-sym]"); if (!row || row.dataset.sym === state.symbol) return;
    $("symbol").value = row.dataset.sym; $("symbol").dispatchEvent(new Event("change"));
  });

  $("trades").addEventListener("click", (e) => {
    const row = e.target.closest("[data-t]"); if (!row) return;
    const t = barTimeFor(+row.dataset.t); if (t == null) return;
    const idx = state.bars.findIndex((b) => b.time === t);
    chart.timeScale().setVisibleLogicalRange({ from: idx - 60, to: idx + 60 });
  });

  // ---------- UI ----------
  function setTf(tf) {
    state.tf = tf; localStorage.setItem("pt.tf", tf);
    document.querySelectorAll("#tfs button").forEach((b) => b.classList.toggle("on", b.dataset.tf === tf));
    loadHistory();
  }
  $("tfs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setTf(b.dataset.tf); });

  $("symbol").value = state.symbol;
  $("symbol").addEventListener("change", () => {
    const s = $("symbol").value.trim().toUpperCase(); if (!s) return;
    state.symbol = s; state.lastPx = null; localStorage.setItem("pt.symbol", s);
    loadHistory(); connectWs(); refreshAll();
  });

  function openSettings() {
    $("pairState").textContent = ready() ? "This device is paired." : "This device isn't paired yet.";
    $("unpairBtn").classList.toggle("hide", !ready());
    if (!$("settings").open) $("settings").showModal();
  }
  $("settingsBtn").addEventListener("click", openSettings);
  let pairTimer = 0;
  $("pairBtn").addEventListener("click", async () => {
    clearInterval(pairTimer);
    try {
      const r = await (await fetch(PROXY + "/pair/request", { method: "POST" })).json();
      $("pairCode").textContent = r.code; $("pairCode").classList.remove("hide");
      $("pairState").textContent = "Send this code to Hark. Waiting for approval…";
      const until = Date.now() + r.expiresInSec * 1000;
      pairTimer = setInterval(async () => {
        if (Date.now() > until) { clearInterval(pairTimer); $("pairState").textContent = "Code expired. Tap Pair again."; $("pairCode").classList.add("hide"); return; }
        try {
          const st = await (await fetch(`${PROXY}/pair/status?code=${r.code}&poll=${encodeURIComponent(r.poll)}`)).json();
          if (st.status === "approved" && st.token) {
            clearInterval(pairTimer); localStorage.setItem("dt.token", st.token); pairShown = false;
            $("pairState").textContent = "Paired. Loading your data…"; $("pairCode").classList.add("hide");
            setTimeout(() => $("settings").close(), 800); boot();
          } else if (st.status === "expired") { clearInterval(pairTimer); $("pairState").textContent = "Code expired. Tap Pair again."; }
        } catch {}
      }, 3000);
    } catch (e) { $("pairState").textContent = "Couldn't reach the proxy: " + e.message; }
  });
  $("unpairBtn").addEventListener("click", () => { if (confirm("Forget this device? You'll need to pair again.")) { localStorage.removeItem("dt.token"); location.reload(); } });

  function refreshAll() { refreshAccount(); refreshSnapshot(); refreshTrades(); refreshBot(); }
  function boot() { loadHistory(); connectWs(); refreshAll(); loadNews(); }

  // boot
  renderMode(); loadBacktest();
  document.querySelectorAll("#tfs button").forEach((b) => b.classList.toggle("on", b.dataset.tf === state.tf));
  if (!ready()) setTimeout(needPair, 300);
  else boot();
  setInterval(() => { if (!document.hidden && ready()) refreshAccount(); }, 5000);
  setInterval(() => { if (!document.hidden && ready()) refreshSnapshot(); }, 30000);
  setInterval(pollBars, 15000);
  setInterval(() => { if (!document.hidden && ready()) { refreshTrades(); refreshBot(); loadBands(); } }, 30000);
  setInterval(() => { if (!document.hidden) loadNews(); }, 30 * 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && ready()) { refreshAll(); pollBars(); if (!state.ws || state.ws.readyState > 1) connectWs(); } });

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();
