/* Paper Trader proxy: holds the Alpaca PAPER keys so the phone never does.
   Read-only: only GET on an allowlist of paths, plus a relayed market-data stream.
   Secrets: APCA_API_KEY_ID, APCA_API_SECRET_KEY. Var: ALLOWED_ORIGIN. */
const TRADE = "https://paper-api.alpaca.markets";
const DATA = "https://data.alpaca.markets";
const STREAM = "wss://stream.data.alpaca.markets/v2/iex";
const ALLOW = [
  [/^\/trade\/v2\/(account|positions|clock)$/, TRADE, "/trade"],
  [/^\/trade\/v2\/orders$/, TRADE, "/trade"],
  [/^\/data\/v2\/stocks\/[A-Z.]{1,10}\/(bars|snapshot)$/, DATA, "/data"],
];

function cors(env, req) {
  const origin = req.headers.get("Origin") || "";
  const ok = (env.ALLOWED_ORIGIN || "https://ddr-ai.github.io").split(",").includes(origin);
  return ok ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "GET", "Vary": "Origin" } : { "Vary": "Origin" };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const h = cors(env, req);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    if (req.method !== "GET") return new Response("read-only", { status: 405, headers: h });
    if (!h["Access-Control-Allow-Origin"] && req.headers.get("Origin")) return new Response("origin not allowed", { status: 403, headers: h });

    if (url.pathname === "/stream") return stream(req, env);
    if (url.pathname === "/health") return new Response("ok", { headers: h });

    for (const [re, base, prefix] of ALLOW) {
      if (re.test(url.pathname)) {
        const up = await fetch(base + url.pathname.slice(prefix.length) + url.search, {
          headers: { "APCA-API-KEY-ID": env.APCA_API_KEY_ID, "APCA-API-SECRET-KEY": env.APCA_API_SECRET_KEY },
        });
        return new Response(up.body, { status: up.status, headers: { ...h, "Content-Type": "application/json", "Cache-Control": "no-store" } });
      }
    }
    return new Response("not found", { status: 404, headers: h });
  },
};

// Relay Alpaca's trade stream. The Worker authenticates upstream; the client only subscribes.
async function stream(req, env) {
  if (req.headers.get("Upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
  const origin = req.headers.get("Origin") || "";
  if (!(env.ALLOWED_ORIGIN || "https://ddr-ai.github.io").split(",").includes(origin)) return new Response("origin not allowed", { status: 403 });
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
