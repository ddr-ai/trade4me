# DadoTrader backtest

Real data: Alpaca SIP 5-minute bars (split/dividend adjusted) for SPY and QQQ, Jan 2016 to Dec 2026.
Costs: $0 commission, 1 bp slippage per side, SEC fee on sells; stress test at 2 bp.

Strategy: noise-band intraday momentum (after Zarattini, Aziz & Barbon, 2024). Every 30 min from 10:00 to 15:30 ET,
long above the day's upper noise band, short below the lower band, exit at the band/VWAP, flat by the close.
Volatility-sized, never more than 1x equity gross (no leverage), half SPY and half QQQ.

Results live in `results.json` (shown in the app's Backtest panel). Headline: a small, real-looking edge
(walk-forward 2019-2026 about 5% a year, Sharpe ~0.75, max drawdown ~9%) that trails buy-and-hold SPY on
return, beats it on drawdown, and mostly disappears at 2 bp slippage or under the PDT rule (< $25k).
Past results do not predict future returns.

Reproduce:
```
pip install pandas numpy pyarrow
DT_TOKEN=<a paired device token> python3 dl.py SPY && DT_TOKEN=... python3 dl.py QQQ
python3 load.py && python3 results.py
```
