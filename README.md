# DadoTrader

Phone-first trading dashboard (PWA, GitHub Pages) plus an intraday bot on Alpaca. Paper by default; Live is gated.

- **App**: https://ddr-ai.github.io/trade4me/ — live chart (1m–1D), Paper/Live switch, open positions and orders with live P&L, trade history with chart markers, bot analysis, kill switch, backtest results, Alpha Vantage news sentiment.
- **Proxy** (`worker/`): Cloudflare Worker `trade4me-proxy`. Holds every key (Alpaca paper/live, Alpha Vantage). Every route needs a device token; devices pair with a 6-digit code approved by the owner. Its cron dispatches the bot every 5 minutes in market hours unless the kill switch is on.
- **Bot** (`bot/dadotrader-bot.mjs`, `.github/workflows/bot.yml`): noise-band intraday momentum on SPY + QQQ. See `backtest/`.

## Safety
- Live is OFF by default. To turn it on, Dado must (1) add his own `APCA_LIVE_KEY_ID` / `APCA_LIVE_SECRET_KEY` repo secrets, (2) set the repo variable `LIVE_TRADING_ENABLED=true`. The bot then still refuses Live until the backtest gate passed, the paper forward test (from `FORWARD_TEST_START`) has 20+ sessions, 20+ closed trades and profit factor >= 1.0, and live equity is at least $25,000.
- Market orders in SPY/QQQ only (no options), gross exposure capped below 1x equity (no leverage; Live defaults to 0.5x and 25% per symbol), max daily loss (2% paper, 1% live) flattens and stops for the day, flat by 3:50 PM ET, PDT guard under $25k.
- Kill switch in the app: cancels all orders, closes all positions (paper and live), and stops the cron until resumed.
