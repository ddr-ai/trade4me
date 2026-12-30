# Paper Trader

A phone- and tablet-friendly PWA that shows live market data from Alpaca and a bot that paper-trades an
**Opening Range Breakout** strategy with fake money on real-time quotes, Monday to Friday.

## What you get
- Live candlestick chart with volume, EMA 20/50 trend lines, Bollinger Bands, and an ATR(14) volatility pane
- One year of history, candles from 1 minute to 1 day, updating live from Alpaca's real-time IEX feed
- Today's opening range drawn on the chart
- Every trade marked on the chart: entry arrow (buy/short) and exit dot with P/L
- Trade list with entry/exit times (ET), win rate and total P/L; tap a trade to jump to it
- Account cards: equity, today's P/L, buying power, open position
- Installable (Add to Home Screen), dark UI, chart-left/panels-right layout on tablets

## Strategy (bot/orb-bot.mjs)
1. Opening range = high/low from 9:30 to 9:45 AM ET.
2. 9:45 to 11:30 AM ET: price above the range buys, below it shorts. One trade a day.
3. Bracket order: stop at the range midpoint, target at 2x the risk.
4. Everything is closed at 3:50 PM ET.
5. Size risks 1% of equity per trade (at least 1 share if affordable).

No strategy wins every trade. Paper results also skip slippage and fees, so treat them as a test.

## Setup (about 10 minutes)
1. **Alpaca paper account**: sign up free at https://app.alpaca.markets, open your Paper account, and
   generate API keys (Key ID + Secret). Optional: create a new paper account with a small balance like $500
   to match your real capital.
2. **GitHub repo**: create a new repo (e.g. `paper-trader`) and upload every file in this folder,
   including the hidden `.github` folder.
3. **Bot secrets**: repo → Settings → Secrets and variables → Actions → New repository secret:
   - `APCA_API_KEY_ID` = your paper Key ID
   - `APCA_API_SECRET_KEY` = your paper Secret
   Optional variables (Variables tab): `SYMBOL` (default SPY), `RISK_PCT` (default 0.01).
4. **Turn on the bot**: Actions tab → enable workflows. It runs every 5 minutes on weekdays during market
   hours. Use "Run workflow" to test it any time.
5. **Host the app**: repo → Settings → Pages → Deploy from branch → `main` / root. Your app lives at
   `https://<your-username>.github.io/paper-trader/`.
6. **Install it**: open that link in Safari → Share → Add to Home Screen. Open it, tap ⚙︎, paste the same
   paper keys. They stay on your device only.

## Notes
- Free Alpaca data is the IEX feed, so volume is IEX volume (a slice of the whole market); prices track the market closely.
- GitHub's scheduler can run a few minutes late; the bot's bracket orders protect each trade between runs.
- Keys in the app are stored in your browser's local storage. Only use paper keys here.
