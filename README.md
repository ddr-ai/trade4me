# trade4me

An iOS app that runs an automated crypto trading bot on your device, 24/7.
It uses a Coinrule-style **Price Tracker** strategy against the free Binance
API and ships as an unsigned `.ipa` you can sign yourself (e.g. with esign)
and sideload.

> **Risk warning:** automated trading can and does lose money. This software
> is provided as-is, without warranty, and is not financial advice. Start on
> the Binance **testnet in paper mode**, and only ever enable live trading
> with funds you can afford to lose completely.

## How it works

- **Exchange:** Binance (free, crypto markets are 24/7). Public price data
  needs no credentials; orders are HMAC-SHA256 signed with your own API key.
- **Strategy — Price Tracker** (`Trade4Me/Strategy/PriceTrackerStrategy.swift`):
  trails the highest price seen over a rolling lookback window as its
  reference. When the price dips a configured % below that reference it buys;
  while holding it sells at a take-profit or stop-loss % from the entry price.
- **Safety defaults:** the app starts in **paper mode** (signals are logged,
  no orders are placed) against the **Binance testnet**. Switching to live
  mode requires an explicit confirmation. API keys are entered at runtime and
  stored only in the iOS Keychain — they are never committed to this repo.

## Project layout

```
Trade4Me/                  iOS app (SwiftUI)
  Exchange/BinanceClient.swift    public prices + signed order endpoints
  Exchange/KeychainHelper.swift   credential storage
  Strategy/                       pure, unit-tested strategy logic
  Bot/TradingBot.swift            polling loop, paper/live execution
Trade4MeTests/             XCTest suite for the strategy
.github/workflows/build-ipa.yml  CI: unit tests + unsigned IPA artifact
```

## Build the IPA (GitHub Actions)

1. Push to `main` or trigger the **Build IPA** workflow manually
   (*Actions → Build IPA → Run workflow*).
2. The `test` job runs the strategy unit tests on a macOS runner.
3. The `build-ipa` job archives the app with `CODE_SIGNING_ALLOWED=NO`,
   packages `Trade4Me-unsigned.ipa`, and uploads it as the
   `Trade4Me-unsigned-ipa` artifact.

## Sign and sideload

1. Download the `Trade4Me-unsigned-ipa` artifact from the workflow run.
2. On your iPhone, open **esign**, import the `.ipa`, and sign it with a
   certificate.
3. Install the signed app (esign installs it directly, or use your usual
   sideload flow). Re-sign every ~7 days when the certificate expires.

## Configure the bot

1. Create a Binance API key (testnet first: <https://testnet.binance.vision>)
   with spot trading enabled.
2. In the app, paste the key/secret and tap **Save credentials** (Keychain).
3. Adjust the symbol, poll interval, dip %, take-profit %, stop-loss %, and
   trade amount.
4. Keep **testnet + paper mode** on while testing, then enable live mode only
   when ready.

## Local development

Open `Trade4Me.xcodeproj` in Xcode 15+, run the `Trade4Me` scheme on an iOS
17+ simulator or device, and run `Trade4MeTests` for the strategy tests.
