# trade4me

An iOS app that runs an automated crypto trading bot on your device, 24/7.
It uses a Coinrule-style **Price Tracker** strategy and ships as an unsigned
`.ipa` you can sign yourself (e.g. with esign) and sideload.

> **Risk warning:** automated trading can and does lose money. This software
> is provided as-is, without warranty, and is not financial advice. Start on
> the Gemini **sandbox in paper mode**, and only ever enable live trading
> with funds you can afford to lose completely.

## Exchange: legal for New York residents, free to connect

The bot trades on **Gemini** (`api.gemini.com`). Gemini Trust Company, LLC is
chartered by the New York State Department of Financial Services (NYDFS) as a
limited purpose trust company and is available in **all 50 states, including
New York**. The API is free to use; you create an API key + secret in your own
Gemini account and enter them in the app (stored only in the iOS Keychain —
never committed). A **sandbox** (`api.sandbox.gemini.com`) is used by default
for safe testing.

Note: Binance/Binance.US and Kraken do **not** serve New York residents (no
BitLicense / NY charter), so they are not usable from NY. Coinbase (BitLicense
since 2017) is the other major NY-legal option if you prefer it.

## Strategy — Price Tracker (Coinrule-style)

`Trade4Me/Strategy/PriceTrackerStrategy.swift` trails the highest price seen
over a rolling lookback window as its reference:

- **Buy** when the price dips a configured % below the reference.
- **Sell** while holding when price hits take-profit % above entry, or
  stop-loss % below entry.
- After each sell the bot is flat again and waits for the next dip — so it
  cycles through **multiple buy/sell profit-taking rounds throughout the
  day**, like Coinrule's price-tracker rules.

## Risk guardrails ("never below zero")

`Trade4Me/Risk/RiskManager.swift` enforces, on every tick:

- **Spot only** — no margin, leverage, or derivatives, so a negative balance
  is impossible by construction.
- **Balance checks before every order** — buys are clamped to
  `available quote − reserve`; sells can never exceed the held base balance.
- **USD reserve** — a configurable amount the bot never trades into.
- **Max single trade** — hard cap on each order.
- **One position at a time** — no stacking exposure.
- **Daily loss limit** — bot halts for the day when realized losses exceed
  the limit.
- **Daily profit target (optional)** — bot halts once the day's realized
  profit target is reached, locking in gains.

These guarantee the *account balance* can't go below zero, but market moves
can still reduce its value — that's why paper/sandbox testing comes first.

## Project layout

```
Trade4Me/                  iOS app (SwiftUI)
  Exchange/GeminiClient.swift     public prices + HMAC-SHA384 signed orders/balances
  Exchange/KeychainHelper.swift   credential storage
  Strategy/                       pure, unit-tested Price Tracker logic
  Risk/RiskManager.swift          guardrails (balance clamps, daily limits)
  Bot/TradingBot.swift            polling loop, paper/live execution
Trade4MeTests/             XCTest suites for strategy + risk manager
.github/workflows/build-ipa.yml  CI: unit tests + unsigned IPA artifact
```

## Build the IPA (GitHub Actions)

1. Push to `main`, open a PR, or trigger the **Build IPA** workflow manually
   (*Actions → Build IPA → Run workflow*).
2. The `test` job runs the unit tests on a macOS runner.
3. The `build-ipa` job archives the app with `CODE_SIGNING_ALLOWED=NO`,
   packages `Trade4Me-unsigned.ipa`, and uploads it as the
   `Trade4Me-unsigned-ipa` artifact.

## Sign and sideload

1. Download the `Trade4Me-unsigned-ipa` artifact from the workflow run.
2. On your iPhone, open **esign**, import the `.ipa`, and sign it with a
   certificate.
3. Install the signed app (esign installs it directly, or use your usual
   sideload flow). Re-sign about every 7 days when the certificate expires.

## Configure the bot

1. Create a Gemini account and an API key/secret (sandbox first:
   <https://exchange.sandbox.gemini.com>).
2. In the app, paste the key/secret and tap **Save credentials** (Keychain).
3. Set the symbol (e.g. `BTCUSD`), poll interval, dip %, take-profit %,
   stop-loss %, trade amount, and the risk guardrails.
4. Keep **sandbox + paper mode** on while testing, then enable live mode only
   when ready.

## Local development

Open `Trade4Me.xcodeproj` in Xcode 15+, run the `Trade4Me` scheme on an iOS
17+ simulator or device, and run `Trade4MeTests` for the tests.
