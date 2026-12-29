// Opening Range Breakout paper-trading bot for Alpaca.
// Runs every few minutes from GitHub Actions on weekdays. No dependencies (Node 20+).
//
// Strategy (one trade per day max):
//   1. Opening range = high/low of the first 15 minutes (9:30-9:45 ET).
//   2. From 9:45 to 11:30 ET, if price breaks above the range -> buy; below -> short.
//   3. Bracket order: stop at the range midpoint, target at 2x the risk.
//   4. Everything is flattened at 3:50 PM ET.
//   Position size risks RISK_PCT of equity per trade (min 1 share if affordable).

const KEY = process.env.APCA_API_KEY_ID;
const SECRET = process.env.APCA_API_SECRET_KEY;
const SYMBOL = (process.env.SYMBOL || "SPY").toUpperCase();
const RISK_PCT = Number(process.env.RISK_PCT || "0.01");
const OR_MINUTES = Number(process.env.OR_MINUTES || "15");
const ENTRY_CUTOFF = process.env.ENTRY_CUTOFF || "11:30"; // ET
const FLATTEN_AT = process.env.FLATTEN_AT || "15:50"; // ET
const REWARD_R = Number(process.env.REWARD_R || "2");

const TRADE = "https://paper-api.alpaca.markets";
const DATA = "https://data.alpaca.markets";

if (!KEY || !SECRET) {
  console.error("Missing APCA_API_KEY_ID / APCA_API_SECRET_KEY secrets.");
  process.exit(1);
}

const headers = {
  "APCA-API-KEY-ID": KEY,
  "APCA-API-SECRET-KEY": SECRET,
  "Content-Type": "application/json",
};

async function api(base, path, opts = {}) {
  const res = await fetch(base + path, { ...opts, headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`${opts.method || "GET"} ${path} -> ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

// ---- New York time helpers ----
function etParts(date = new Date()) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  const hour = p.hour === "24" ? "00" : p.hour;
  return { ymd: `${p.year}-${p.month}-${p.day}`, hm: `${hour}:${p.minute}`, mins: Number(hour) * 60 + Number(p.minute) };
}
const toMins = (hm) => { const [h, m] = hm.split(":").map(Number); return h * 60 + m; };
const round2 = (n) => Math.round(n * 100) / 100;

async function main() {
  const clock = await api(TRADE, "/v2/clock");
  if (!clock.is_open) { console.log("Market closed. Nothing to do."); return; }

  const now = etParts();
  const tag = `orb-${now.ymd.replaceAll("-", "")}`;
  console.log(`ET ${now.ymd} ${now.hm} | ${SYMBOL}`);

  // 1) End of day: flatten.
  if (now.mins >= toMins(FLATTEN_AT)) {
    await api(TRADE, "/v2/orders", { method: "DELETE" });
    await api(TRADE, "/v2/positions?cancel_orders=true", { method: "DELETE" });
    console.log("Flattened all positions for the day.");
    return;
  }

  const orStart = toMins("09:30");
  const orEnd = orStart + OR_MINUTES;
  if (now.mins < orEnd) { console.log("Opening range still forming."); return; }
  if (now.mins > toMins(ENTRY_CUTOFF)) { console.log("Past entry window. Managing only."); return; }

  // 2) One trade per day.
  const todayOrders = await api(TRADE, `/v2/orders?status=all&symbols=${SYMBOL}&after=${encodeURIComponent(toUtc(`${now.ymd}T00:00:00`))}&limit=100`);
  if (todayOrders.some((o) => (o.client_order_id || "").startsWith(tag))) {
    console.log("Already traded today.");
    return;
  }
  const positions = await api(TRADE, "/v2/positions");
  if (positions.some((p) => p.symbol === SYMBOL)) { console.log("Position already open."); return; }

  // 3) Opening range from 1-minute bars.
  const startIso = new Date(clock.timestamp);
  const dayStart = `${now.ymd}T09:30:00`;
  const bars = await api(DATA, `/v2/stocks/${SYMBOL}/bars?timeframe=1Min&feed=iex&limit=1000&start=${encodeURIComponent(toUtc(dayStart))}`);
  const list = bars.bars || [];
  const orEndUtc = new Date(toUtc(dayStart)).getTime() + OR_MINUTES * 60000;
  const orBars = list.filter((b) => new Date(b.t).getTime() < orEndUtc);
  if (orBars.length < 3) { console.log("Not enough opening-range bars yet."); return; }
  const orHigh = Math.max(...orBars.map((b) => b.h));
  const orLow = Math.min(...orBars.map((b) => b.l));
  const mid = (orHigh + orLow) / 2;
  console.log(`Opening range ${orLow.toFixed(2)} - ${orHigh.toFixed(2)} (${startIso.toISOString()})`);

  // 4) Latest price.
  const lt = await api(DATA, `/v2/stocks/${SYMBOL}/trades/latest?feed=iex`);
  const price = lt.trade.p;
  let side = null;
  if (price > orHigh) side = "buy";
  else if (price < orLow) side = "sell";
  if (!side) { console.log(`No breakout. Price ${price}.`); return; }

  const stop = round2(mid);
  const risk = Math.abs(price - stop);
  if (risk <= 0.01) { console.log("Range too tight; skipping."); return; }
  const target = round2(side === "buy" ? price + REWARD_R * risk : price - REWARD_R * risk);

  // 5) Size.
  const acct = await api(TRADE, "/v2/account");
  const equity = Number(acct.equity);
  const bp = Number(acct.buying_power);
  let qty = Math.floor((equity * RISK_PCT) / risk);
  // No leverage: cap the position at the smaller of equity and every buying-power figure Alpaca reports.
  const cap = Math.min(equity, bp, Number(acct.regt_buying_power) || bp, Number(acct.daytrading_buying_power) || bp);
  const maxAffordable = Math.floor((cap * 0.95) / price);
  qty = Math.min(Math.max(qty, 1), maxAffordable);
  if (qty < 1) { console.log("Not enough buying power for 1 share."); return; }

  const order = {
    symbol: SYMBOL,
    qty: String(qty),
    side,
    type: "market",
    time_in_force: "day",
    order_class: "bracket",
    take_profit: { limit_price: String(target) },
    stop_loss: { stop_price: String(stop) },
    client_order_id: `${tag}-${side}`,
  };
  const placed = await api(TRADE, "/v2/orders", { method: "POST", body: JSON.stringify(order) });
  console.log(`Placed ${side} ${qty} ${SYMBOL} @~${price}, stop ${stop}, target ${target}. id=${placed.id}`);
}

// Convert a New York wall-clock time (YYYY-MM-DDTHH:mm:ss) to a UTC ISO string.
function nyOffsetMs(date) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, Number(x.value)]));
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000; // negative in NY
}
function toUtc(nyLocal) {
  const [d, t] = nyLocal.split("T");
  const [y, mo, da] = d.split("-").map(Number);
  const [h, mi, se] = t.split(":").map(Number);
  const naive = Date.UTC(y, mo - 1, da, h, mi, se || 0);
  const off = nyOffsetMs(new Date(naive));
  return new Date(naive - off).toISOString();
}

main().catch((e) => { console.error(e.message); process.exit(1); });
