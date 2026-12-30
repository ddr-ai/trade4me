// DadoTrader bot: noise-band intraday momentum on SPY + QQQ (see backtest/README.md).
// Runs every 5 minutes in market hours, dispatched by the Cloudflare Worker cron. No dependencies (Node 20+).
//
// Paper ALWAYS runs (it is the forward test). Live runs only when every gate below passes:
//   - repo variable LIVE_TRADING_ENABLED is exactly "true" (Dado flips it himself)
//   - Dado's own live keys exist as secrets APCA_LIVE_KEY_ID / APCA_LIVE_SECRET_KEY
//   - backtest/results.json says gate.passed = true
//   - the paper forward test since FORWARD_TEST_START has >= MIN_FORWARD_SESSIONS sessions,
//     >= MIN_FORWARD_TRADES closed trades and profit factor >= MIN_FORWARD_PF
//   - live equity >= $25,000 (the strategy loses money when squeezed by the PDT rule; see backtest)
//   - the kill switch is off (the Worker stops dispatching when it is on; manual runs only manage exits)
// Risk rules in every mode: market orders on US stocks/ETFs only (no options), gross exposure <= 1x equity
// (no leverage), per-symbol cap, max daily loss -> flatten and stop for the day, flat by 3:50 PM ET,
// PDT guard for accounts under $25k.
import { readFileSync, appendFileSync } from "node:fs";

const env = process.env;
const SYMBOLS = (env.SYMBOLS || "SPY,QQQ").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
const LOOKBACK = Number(env.LOOKBACK_DAYS || 14);
const CHECK_BARS = Number(env.CHECK_EVERY_MIN || 30) / 5; // checkpoints every 30 min -> every 6th 5-min bar
const BAND = Number(env.BAND_MULT || 1.0);
const VOL_TARGET = Number(env.VOL_TARGET || 0.02);
const ARMED = (env.ARMED || "yes") === "yes"; // manual runs default to "no": exits/flatten only

const MODES = {
  paper: {
    base: "https://paper-api.alpaca.markets", id: env.APCA_API_KEY_ID, secret: env.APCA_API_SECRET_KEY,
    maxPosPct: Number(env.MAX_POSITION_PCT || 0.5), maxGross: 1.0, maxDailyLoss: Number(env.MAX_DAILY_LOSS_PCT || 0.02),
  },
  live: {
    base: "https://api.alpaca.markets", id: env.APCA_LIVE_KEY_ID, secret: env.APCA_LIVE_SECRET_KEY,
    maxPosPct: Number(env.LIVE_MAX_POSITION_PCT || 0.25), maxGross: Math.min(1, Number(env.LIVE_MAX_GROSS || 0.5)), maxDailyLoss: Number(env.LIVE_MAX_DAILY_LOSS_PCT || 0.01),
  },
};
const DATA = "https://data.alpaca.markets";
const FLATTEN_AT = 15 * 60 + 50, LAST_ENTRY = 15 * 60 + 35, OPEN = 9 * 60 + 30;
const summary = [];
const log = (...a) => { const s = a.join(" "); console.log(s); summary.push(s); };

function client(m) {
  const headers = { "APCA-API-KEY-ID": m.id, "APCA-API-SECRET-KEY": m.secret, "Content-Type": "application/json" };
  return async (base, path, opts = {}) => {
    const res = await fetch(base + path, { ...opts, headers });
    const text = await res.text();
    if (!res.ok) throw new Error(`${opts.method || "GET"} ${path} -> ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
}

// ---- New York time ----
function et(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(date).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute) };
}
const barIdx = (iso) => { const t = et(new Date(iso)); return { ymd: t.ymd, k: Math.floor((t.mins - OPEN) / 5) }; };

// ---- data: 5-minute bars grouped by session ----
async function sessions(api, sym) {
  const now = Date.now();
  const hist = [];
  let page = null;
  do { // SIP history, ending 16 min ago (free-plan rule)
    const q = new URLSearchParams({ timeframe: "5Min", start: new Date(now - 35 * 864e5).toISOString(), end: new Date(now - 16 * 6e4).toISOString(), limit: "10000", feed: "sip", adjustment: "all" });
    if (page) q.set("page_token", page);
    const r = await api(DATA, `/v2/stocks/${sym}/bars?${q}`); hist.push(...(r.bars || [])); page = r.next_page_token;
  } while (page);
  const today = et().ymd;
  const tq = new URLSearchParams({ timeframe: "5Min", start: new Date(now - 10 * 3600e3).toISOString(), limit: "1000", feed: "iex" });
  const tb = (await api(DATA, `/v2/stocks/${sym}/bars?${tq}`)).bars || [];
  const days = new Map();
  const add = (b, src) => {
    const { ymd, k } = barIdx(b.t); if (k < 0 || k > 77) return;
    if (ymd === today && src !== "iex") return; // today's session from one feed only (consistent VWAP)
    if (!days.has(ymd)) days.set(ymd, []);
    days.get(ymd)[k] = { o: b.o, c: b.c, v: b.v, vw: b.vw ?? b.c };
  };
  hist.forEach((b) => add(b, "sip")); tb.forEach((b) => add(b, "iex"));
  return { today, days: [...days.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)) };
}

function signal(sess, k) {
  const past = sess.days.filter(([d, bars]) => d < sess.today && bars.filter(Boolean).length >= 70).slice(-(LOOKBACK + 1));
  const todayBars = (sess.days.find(([d]) => d === sess.today) || [null, []])[1];
  if (past.length < LOOKBACK + 1 || !todayBars[0]) return null;
  const closeOf = (bars) => { for (let i = 77; i >= 0; i--) if (bars[i]) return bars[i].c; return null; };
  const at = (bars, i) => { for (let j = i; j >= 0; j--) if (bars[j]) return bars[j].c; return null; };
  const win = past.slice(-LOOKBACK);
  const open = todayBars[0].o, prevClose = closeOf(past[past.length - 1][1]);
  const sigma = win.reduce((s, [, b]) => s + Math.abs(at(b, k) / b.find(Boolean).o - 1), 0) / win.length * BAND;
  const ub = Math.max(open, prevClose) * (1 + sigma), lb = Math.min(open, prevClose) * (1 - sigma);
  let pv = 0, vv = 0;
  for (let i = 0; i <= k; i++) { const b = todayBars[i]; if (b) { pv += b.vw * b.v; vv += b.v; } }
  const px = at(todayBars, k), vwap = vv ? pv / vv : px;
  const closes = past.map(([, b]) => closeOf(b)), rets = closes.slice(1).map((c, i) => c / closes[i] - 1).slice(-LOOKBACK);
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length);
  return { px, ub, lb, vwap, sigma, vol, lev: vol > 0 ? Math.min(1, VOL_TARGET / vol) : 1 };
}

function desired(cur, s) {
  let d = cur;
  if (cur > 0 && s.px < Math.max(s.ub, s.vwap)) d = 0;
  if (cur < 0 && s.px > Math.min(s.lb, s.vwap)) d = 0;
  if (d === 0) d = s.px > s.ub ? 1 : s.px < s.lb ? -1 : 0;
  return d;
}

async function flatten(api, base, why) {
  await api(base, "/v2/orders", { method: "DELETE" });
  await api(base, "/v2/positions?cancel_orders=true", { method: "DELETE" });
  log(`  flattened: ${why}`);
}

async function runMode(name, m, sigs, now) {
  const api = client(m), base = m.base;
  const acct = await api(base, "/v2/account");
  const eq = +acct.equity, dayPl = eq / +acct.last_equity - 1;
  log(`[${name}] equity $${eq.toFixed(2)}, day ${(dayPl * 100).toFixed(2)}%, day trades (5d) ${acct.daytrade_count}`);
  if (acct.trading_blocked || acct.account_blocked) { log("  account blocked by Alpaca; doing nothing"); return; }
  const positions = await api(base, "/v2/positions");
  if (now.mins >= FLATTEN_AT) { if (positions.length) await flatten(api, base, "3:50 PM ET end-of-day"); else log("  flat for the close"); return; }
  if (dayPl <= -m.maxDailyLoss) { if (positions.length) await flatten(api, base, `daily loss limit ${(m.maxDailyLoss * 100).toFixed(1)}% hit`); log("  daily loss limit hit: no new trades today"); return; }
  const open = await api(base, "/v2/orders?status=open&limit=100");
  const k = Math.floor((now.mins - OPEN) / 5) - 1; // last completed bar
  const cp = Math.floor((k + 1) / CHECK_BARS) * CHECK_BARS - 1; // last completed checkpoint bar
  if (cp < CHECK_BARS - 1) { log("  before the first checkpoint (10:00 ET)"); return; }
  const pdtLimited = eq < 25000;
  let gross = positions.reduce((s, p) => s + Math.abs(+p.market_value), 0);
  let dayTrades = +acct.daytrade_count + positions.length; // each open intraday position becomes a day trade at the close
  for (const sym of SYMBOLS) {
    const s = sigs[sym]; if (!s) { log(`  ${sym}: not enough history yet`); continue; }
    if (open.some((o) => o.symbol === sym)) { log(`  ${sym}: order pending, waiting`); continue; }
    const pos = positions.find((p) => p.symbol === sym), qty = pos ? +pos.qty : 0, cur = Math.sign(qty);
    let want = desired(cur, s);
    const tag = `dt-${now.ymd.replaceAll("-", "")}-${cp}-${sym}`;
    log(`  ${sym} @ checkpoint ${cp}: px ${s.px.toFixed(2)} band ${s.lb.toFixed(2)}-${s.ub.toFixed(2)} vwap ${s.vwap.toFixed(2)} | have ${cur} want ${want}`);
    if (want === cur) continue;
    if (want !== 0 && (!ARMED || now.mins > LAST_ENTRY)) { log(`  ${sym}: ${!ARMED ? "manual run: exits only" : "past last entry 3:35 PM"}`); want = 0; if (cur === 0) continue; }
    if (want !== 0 && pdtLimited && dayTrades + 1 > 3) { log(`  ${sym}: PDT guard (under $25k, ${dayTrades} day trades counted): skip entry`); want = 0; if (cur === 0) continue; }
    if (cur !== 0) { // exit (or first half of a flip)
      await api(base, `/v2/positions/${sym}`, { method: "DELETE" });
      gross -= Math.abs(+pos.market_value);
      log(`  ${sym}: closed ${qty}`);
      for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 1000)); if (!(await api(base, "/v2/positions")).some((p) => p.symbol === sym)) break; }
    }
    if (want === 0) continue;
    const weight = 1 / SYMBOLS.length;
    let notional = Math.min(eq * s.lev * weight, eq * m.maxPosPct, eq * m.maxGross - gross);
    const q = Math.floor(notional / s.px);
    if (q < 1) { log(`  ${sym}: size rounds to 0 (exposure cap), skip`); continue; }
    const side = want > 0 ? "buy" : "sell";
    await api(base, "/v2/orders", { method: "POST", body: JSON.stringify({ symbol: sym, qty: String(q), side, type: "market", time_in_force: "day", client_order_id: `${tag}-${side}-${Date.now() % 1e6}` }) });
    gross += q * s.px; dayTrades += 1;
    log(`  ${sym}: ${side.toUpperCase()} ${q} (${want > 0 ? "long" : "short"}, ~$${(q * s.px).toFixed(0)}, ${((q * s.px / eq) * 100).toFixed(0)}% of equity)`);
  }
}

// ---- live gate ----
async function liveGate() {
  const why = [];
  if (env.LIVE_TRADING_ENABLED !== "true") why.push("LIVE_TRADING_ENABLED is not true");
  if (!MODES.live.id || !MODES.live.secret) why.push("no live keys");
  let bt = null; try { bt = JSON.parse(readFileSync(new URL("../backtest/results.json", import.meta.url))); } catch {}
  if (!bt?.gate?.passed) why.push("backtest gate not passed");
  if (why.length) return { ok: false, why };
  const papi = client(MODES.paper), start = env.FORWARD_TEST_START || "2026-12-31";
  const today = et().ymd;
  const cal = await papi(MODES.paper.base, `/v2/calendar?start=${start}&end=${today}`);
  const sessionsDone = cal.filter((d) => d.date < today).length;
  const orders = await papi(MODES.paper.base, `/v2/orders?status=closed&limit=500&direction=asc&after=${start}T00:00:00Z`);
  const fills = orders.filter((o) => +o.filled_qty > 0)
    .map((o) => ({ sym: o.symbol, q: (o.side === "buy" ? 1 : -1) * +o.filled_qty, px: +o.filled_avg_price, t: o.filled_at })).sort((a, b) => (a.t < b.t ? -1 : 1));
  const pos = {}, cost = {}; let gw = 0, gl = 0, n = 0;
  for (const f of fills) { // average-cost round trips
    const p = pos[f.sym] || 0;
    if (p === 0 || Math.sign(p) === Math.sign(f.q)) { cost[f.sym] = ((cost[f.sym] || 0) * Math.abs(p) + f.px * Math.abs(f.q)) / (Math.abs(p) + Math.abs(f.q)); pos[f.sym] = p + f.q; continue; }
    const closeQ = Math.min(Math.abs(p), Math.abs(f.q)), pl = closeQ * (f.px - cost[f.sym]) * Math.sign(p);
    if (pl >= 0) gw += pl; else gl -= pl; pos[f.sym] = p + f.q; if (pos[f.sym] === 0) n++;
  }
  const pf = gl > 0 ? gw / gl : gw > 0 ? Infinity : 0;
  const minS = Number(env.MIN_FORWARD_SESSIONS || 20), minT = Number(env.MIN_FORWARD_TRADES || 20), minPF = Number(env.MIN_FORWARD_PF || 1.0);
  if (sessionsDone < minS) why.push(`paper forward test ${sessionsDone}/${minS} sessions`);
  if (n < minT) why.push(`paper forward trades ${n}/${minT}`);
  if (pf < minPF) why.push(`paper forward profit factor ${pf.toFixed(2)} < ${minPF}`);
  const lacct = await client(MODES.live)(MODES.live.base, "/v2/account");
  if (+lacct.equity < 25000) why.push(`live equity $${(+lacct.equity).toFixed(0)} < $25,000 (PDT)`);
  if (lacct.multiplier && +lacct.multiplier > 1) log("live: account allows margin; the bot still caps gross exposure below 1x equity");
  return { ok: why.length === 0, why, sessionsDone, n, pf };
}

async function main() {
  if (!MODES.paper.id || !MODES.paper.secret) { console.error("Missing APCA_API_KEY_ID / APCA_API_SECRET_KEY secrets."); process.exit(1); }
  const papi = client(MODES.paper);
  const clock = await papi(MODES.paper.base, "/v2/clock");
  if (!clock.is_open) { log("Market closed. Nothing to do."); return; }
  const now = et();
  log(`ET ${now.ymd} ${String(Math.floor(now.mins / 60)).padStart(2, "0")}:${String(now.mins % 60).padStart(2, "0")} | ${SYMBOLS.join(", ")} | ${ARMED ? "armed" : "manual run (exits only)"}`);
  const k = Math.floor((now.mins - OPEN) / 5) - 1, cp = Math.floor((k + 1) / CHECK_BARS) * CHECK_BARS - 1;
  const sigs = {};
  if (cp >= CHECK_BARS - 1 && now.mins < FLATTEN_AT) for (const sym of SYMBOLS) { try { sigs[sym] = signal(await sessions(papi, sym), Math.min(cp, 77)); } catch (e) { log(`${sym}: data error ${e.message}`); } }
  await runMode("paper", MODES.paper, sigs, now);
  let gate;
  try { gate = await liveGate(); } catch (e) { gate = { ok: false, why: [`gate check failed: ${e.message}`] }; }
  if (gate.ok) await runMode("live", MODES.live, sigs, now);
  else if (MODES.live.id && now.mins >= FLATTEN_AT) { // never leave a live position overnight, even if the gate closed mid-day
    try { const lapi = client(MODES.live); if ((await lapi(MODES.live.base, "/v2/positions")).length) await flatten(lapi, MODES.live.base, "live end-of-day (gate closed)"); } catch (e) { log(`live flatten check failed: ${e.message}`); }
    log(`[live] off: ${gate.why.join("; ")}`);
  } else log(`[live] off: ${gate.why.join("; ")}`);
}

export { signal, desired, barIdx, sessions };
if (!env.DT_TEST) main().catch((e) => { log(`ERROR ${e.message}`); process.exitCode = 1; }).finally(() => {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, "```\n" + summary.join("\n") + "\n```\n");
});
