/* DadoTrader proxy: holds the Alpaca keys (paper, and live when Dado adds them) and the Alpha Vantage key,
   so the phone never does. Every data/account route needs a device token (paired once per device).
   Secrets: APCA_API_KEY_ID, APCA_API_SECRET_KEY (paper), APCA_LIVE_KEY_ID, APCA_LIVE_SECRET_KEY (optional, live),
            GH_DISPATCH_TOKEN, ALPHAVANTAGE_API_KEY, ADMIN_TOKEN.  KV: STATE.  Var: ALLOWED_ORIGIN. */
const PAPER = "https://paper-api.alpaca.markets";
const LIVE = "https://api.alpaca.markets";
const DATA = "https://data.alpaca.markets";
const STREAM = "wss://stream.data.alpaca.markets/v2/iex";
const ALLOW = [
  /^\/v2\/(account|positions|clock|calendar)$/,
  /^\/v2\/orders$/,
  /^\/v2\/account\/activities(\/FILL)?$/,
];
const DATA_ALLOW = /^\/data\/v2\/stocks\/[A-Z.]{1,10}\/(bars|snapshot)$/;

const origins = (env) => (env.ALLOWED_ORIGIN || "https://ddr-ai.github.io").split(",");
function cors(env, req) {
  const origin = req.headers.get("Origin") || "";
  return origins(env).includes(origin)
    ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "GET,POST", "Access-Control-Allow-Headers": "Authorization,Content-Type", "Vary": "Origin" }
    : { "Vary": "Origin" };
}
const json = (obj, status, h) => new Response(JSON.stringify(obj), { status: status || 200, headers: { ...h, "Content-Type": "application/json", "Cache-Control": "no-store" } });

async function sha256(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function randToken(n = 32) {
  const a = new Uint8Array(n); crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" }[c]));
}
function tokenOf(req, url) {
  const a = req.headers.get("Authorization") || "";
  return a.startsWith("Bearer ") ? a.slice(7).trim() : (url.searchParams.get("t") || "");
}
function safeEq(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0;
}
async function authed(env, tok) {
  if (!tok) return null;
  if (safeEq(tok, env.ADMIN_TOKEN || "")) return { admin: true, name: "admin" };
  const dev = await env.STATE.get("dev:" + (await sha256(tok)), "json");
  return dev ? { admin: false, ...dev } : null;
}

const liveReady = (env) => !!(env.APCA_LIVE_KEY_ID && env.APCA_LIVE_SECRET_KEY);
const keysFor = (env, live) => live
  ? { "APCA-API-KEY-ID": env.APCA_LIVE_KEY_ID, "APCA-API-SECRET-KEY": env.APCA_LIVE_SECRET_KEY }
  : { "APCA-API-KEY-ID": env.APCA_API_KEY_ID, "APCA-API-SECRET-KEY": env.APCA_API_SECRET_KEY };

// ---- kill switch: cancel every order and close every position, on paper and live ----
async function flattenAll(env, live) {
  const base = live ? LIVE : PAPER, h = keysFor(env, live);
  const a = await fetch(base + "/v2/orders", { method: "DELETE", headers: h });
  const b = await fetch(base + "/v2/positions?cancel_orders=true", { method: "DELETE", headers: h });
  return { orders: a.status, positions: b.status };
}

// ---- Alpha Vantage, cached so the free tier (25 calls/day) is never exceeded ----
async function alphaVantage(env, params, ttlSec) {
  const key = "av:" + new URLSearchParams(params).toString();
  const hit = await env.STATE.get(key, "json");
  if (hit && Date.now() - hit.at < ttlSec * 1000) return hit.body;
  if (await env.STATE.get("avblock")) return hit ? hit.body : { note: "Alpha Vantage daily limit reached; back later." };
  const day = new Date().toISOString().slice(0, 10), countKey = "avcount:" + day;
  const used = Number((await env.STATE.get(countKey)) || 0);
  if (used >= 20) return hit ? hit.body : { note: "Alpha Vantage daily budget used; try tomorrow." };
  await new Promise((r) => setTimeout(r, 1200)); // free tier: max 1 request per second
  const r = await fetch("https://www.alphavantage.co/query?" + new URLSearchParams({ ...params, apikey: env.ALPHAVANTAGE_API_KEY }));
  const body = await r.json();
  await env.STATE.put(countKey, String(used + 1), { expirationTtl: 172800 });
  if (body.Information || body.Note) {
    if (/per day|daily/i.test(body.Information || body.Note || "")) await env.STATE.put("avblock", "1", { expirationTtl: 3 * 3600 });
    return hit ? hit.body : { note: "Alpha Vantage is rate limiting; showing nothing new." };
  }
  await env.STATE.put(key, JSON.stringify({ at: Date.now(), body }));
  return body;
}
async function marketContext(env) {
  // Free-tier Alpha Vantage only (news sentiment is premium): daily RSI 14 for SPY and QQQ, and the most active US tickers.
  // Cached 6 h each, so at most ~12 calls a day against the 25/day limit.
  const out = { rsi: {}, active: [] };
  for (const sym of ["SPY", "QQQ"]) {
    const r = await alphaVantage(env, { function: "RSI", symbol: sym, interval: "daily", time_period: "14", series_type: "close" }, 6 * 3600);
    const ta = r["Technical Analysis: RSI"]; const day = ta && Object.keys(ta).sort().pop();
    if (day) out.rsi[sym] = { date: day, value: Number(ta[day].RSI) };
  }
  const m = await alphaVantage(env, { function: "TOP_GAINERS_LOSERS" }, 6 * 3600);
  out.active = (m.most_actively_traded || []).slice(0, 5).map((x) => ({ ticker: x.ticker, price: Number(x.price), change: x.change_percentage }));
  out.asOf = m.last_updated || null;
  if (!Object.keys(out.rsi).length && !out.active.length) out.note = m.note || "Alpha Vantage daily limit reached; back later.";
  return out;
}

// ---- cron: dispatch the bot every 5 min in market hours unless the kill switch is on ----
function etMinutes(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", weekday: "short", hour: "2-digit", minute: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { wd: p.weekday, min: Number(p.hour) * 60 + Number(p.minute) };
}
async function dispatchBot(env) {
  const r = await fetch("https://api.github.com/repos/ddr-ai/trade4me/actions/workflows/bot.yml/dispatches", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "dadotrader-proxy", "X-GitHub-Api-Version": "2022-11-28" },
    body: JSON.stringify({ ref: "main", inputs: { armed: "yes" } }),
  });
  return r.status;
}

export default {
  async scheduled(event, env) {
    const { wd, min } = etMinutes(new Date(event.scheduledTime));
    if (wd === "Sat" || wd === "Sun") return;
    if (min < 9 * 60 + 25 || min > 16 * 60 + 5) return; // the bot skips holidays via Alpaca's clock
    if (await env.STATE.get("killed")) { console.log("kill switch on: not dispatching"); return; }
    console.log(`dispatch bot.yml -> ${await dispatchBot(env)}`);
  },

  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    const h = cors(env, req);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    const origin = req.headers.get("Origin");
    if (origin && !h["Access-Control-Allow-Origin"]) return new Response("origin not allowed", { status: 403, headers: h });
    if (p === "/health") return new Response("ok", { headers: h });

    // Pairing: the app asks for a short code, Hark (admin) approves it, the app collects its device token.
    if (p === "/pair/request" && req.method === "POST") {
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
      const poll = randToken(18);
      await env.STATE.put("pair:" + code, JSON.stringify({ poll, status: "pending", at: Date.now(), ua: (req.headers.get("User-Agent") || "").slice(0, 120) }), { expirationTtl: 900 });
      return json({ code, poll, expiresInSec: 900 }, 200, h);
    }
    if (p === "/pair/status" && req.method === "GET") {
      const code = url.searchParams.get("code") || "", rec = await env.STATE.get("pair:" + code, "json");
      if (!rec || !safeEq(rec.poll, url.searchParams.get("poll") || "")) return json({ status: "expired" }, 404, h);
      if (rec.status !== "approved") return json({ status: rec.status }, 200, h);
      await env.STATE.delete("pair:" + code);
      return json({ status: "approved", token: rec.token }, 200, h);
    }

    const who = await authed(env, tokenOf(req, url));
    if (!who) return new Response("unauthorized: pair this device in DadoTrader settings", { status: 401, headers: h });

    if (p.startsWith("/admin/")) {
      if (!who.admin) return new Response("forbidden", { status: 403, headers: h });
      if (p === "/admin/pending") {
        const list = await env.STATE.list({ prefix: "pair:" }); const out = [];
        for (const k of list.keys) { const r = await env.STATE.get(k.name, "json"); if (r) out.push({ code: k.name.slice(5), status: r.status, at: r.at, ua: r.ua }); }
        return json(out, 200, h);
      }
      if (p === "/admin/approve" && req.method === "POST") {
        const code = url.searchParams.get("code") || "", rec = await env.STATE.get("pair:" + code, "json");
        if (!rec || rec.status !== "pending") return json({ ok: false, error: "no pending request for that code" }, 404, h);
        const token = randToken();
        await env.STATE.put("dev:" + (await sha256(token)), JSON.stringify({ name: url.searchParams.get("name") || "iPhone", created: Date.now() }));
        await env.STATE.put("pair:" + code, JSON.stringify({ ...rec, status: "approved", token }), { expirationTtl: 900 });
        return json({ ok: true }, 200, h);
      }
      if (p === "/admin/issue" && req.method === "POST") { // e.g. the Home panel
        const token = randToken();
        await env.STATE.put("dev:" + (await sha256(token)), JSON.stringify({ name: url.searchParams.get("name") || "device", created: Date.now() }));
        return json({ token }, 200, h);
      }
      if (p === "/admin/avtest") {
        const r = await fetch("https://www.alphavantage.co/query?function=RSI&symbol=SPY&interval=daily&time_period=14&series_type=close&apikey=" + encodeURIComponent(env.ALPHAVANTAGE_API_KEY || ""));
        const t = await r.text();
        return json({ status: r.status, keyLen: (env.ALPHAVANTAGE_API_KEY || "").length, head: t.slice(0, 300).split(env.ALPHAVANTAGE_API_KEY || "@@none@@").join("***") }, 200, h);
      }
      if (p === "/admin/devices") {
        const list = await env.STATE.list({ prefix: "dev:" }); const out = [];
        for (const k of list.keys) { const r = await env.STATE.get(k.name, "json"); out.push({ id: k.name.slice(4, 16), ...r }); }
        return json(out, 200, h);
      }
      if (p === "/admin/revoke" && req.method === "POST") {
        const id = url.searchParams.get("id") || ""; const list = await env.STATE.list({ prefix: "dev:" + id });
        for (const k of list.keys) await env.STATE.delete(k.name);
        return json({ revoked: list.keys.length }, 200, h);
      }
      return new Response("not found", { status: 404, headers: h });
    }

    // Kill switch (any paired device). POST /kill flattens paper + live and stops the bot; POST /arm resumes it.
    if (p === "/kill" && req.method === "POST") {
      await env.STATE.put("killed", JSON.stringify({ at: Date.now(), by: who.name }));
      const paper = await flattenAll(env, false);
      const live = liveReady(env) ? await flattenAll(env, true) : null;
      return json({ killed: true, paper, live }, 200, h);
    }
    if (p === "/arm" && req.method === "POST") { await env.STATE.delete("killed"); return json({ killed: false }, 200, h); }
    if (p === "/bot/state") {
      const killed = await env.STATE.get("killed", "json");
      return json({ killed: !!killed, killedAt: killed?.at || null, liveConfigured: liveReady(env) }, 200, h);
    }
    if (p === "/av/context") return json(await marketContext(env), 200, h);

    if (req.method !== "GET") return new Response("read-only", { status: 405, headers: h });
    if (p === "/stream") return stream(req, env);

    // /trade/... = paper (default), /live/trade/... = live account (only when Dado added live keys)
    let live = false, rest = null;
    if (p.startsWith("/trade/")) rest = p.slice(6);
    else if (p.startsWith("/live/trade/")) { live = true; rest = p.slice(11); }
    if (rest !== null) {
      if (live && !liveReady(env)) return json({ message: "Live mode is off: no live keys on the proxy." }, 404, h);
      if (!ALLOW.some((re) => re.test(rest))) return new Response("not found", { status: 404, headers: h });
      const up = await fetch((live ? LIVE : PAPER) + rest + url.search, { headers: keysFor(env, live) });
      return new Response(up.body, { status: up.status, headers: { ...h, "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    if (DATA_ALLOW.test(p)) {
      const q = new URLSearchParams(url.search); q.delete("t");
      const up = await fetch(DATA + p.slice(5) + (q.toString() ? "?" + q : ""), { headers: keysFor(env, false) });
      return new Response(up.body, { status: up.status, headers: { ...h, "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    return new Response("not found", { status: 404, headers: h });
  },
};

// Relay Alpaca's trade stream. The Worker authenticates upstream; the client only subscribes.
async function stream(req, env) {
  if (req.headers.get("Upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
  const up = await fetch(STREAM.replace("wss://", "https://"), { headers: { Upgrade: "websocket" } });
  const upstream = up.webSocket;
  if (!upstream) return new Response("upstream failed", { status: 502 });
  upstream.accept();
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  upstream.send(JSON.stringify({ action: "auth", key: env.APCA_API_KEY_ID, secret: env.APCA_API_SECRET_KEY }));
  upstream.addEventListener("message", (e) => { try { server.send(e.data); } catch {} });
  server.addEventListener("message", (e) => {
    try { const m = JSON.parse(e.data); if (m.action === "subscribe" || m.action === "unsubscribe") upstream.send(JSON.stringify({ action: m.action, trades: m.trades || [] })); } catch {}
  });
  const close = () => { try { upstream.close(); } catch {} try { server.close(); } catch {} };
  upstream.addEventListener("close", close); server.addEventListener("close", close);
  return new Response(null, { status: 101, webSocket: client });
}
