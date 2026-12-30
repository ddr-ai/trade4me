import SwiftUI

struct ContentView: View {
    @ObservedObject var bot: TradingBot

    @State private var symbol = "BTCUSD"
    @State private var pollInterval = "15"
    @State private var buyDropPct = "3.0"
    @State private var takeProfitPct = "5.0"
    @State private var stopLossPct = "4.0"
    @State private var tradeAmount = "20"
    @State private var maxDailyLoss = "25"
    @State private var dailyProfitTarget = "0"
    @State private var reserveQuote = "10"
    @State private var maxTradeAmount = "50"
    @State private var apiKey = ""
    @State private var apiSecret = ""
    @State private var showLiveConfirm = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Safety") {
                    Toggle("Use Gemini sandbox", isOn: $bot.useSandbox)
                        .disabled(bot.isRunning)
                    Toggle("LIVE trading (real money)", isOn: Binding(
                        get: { bot.mode == .live },
                        set: { newValue in
                            if newValue { showLiveConfirm = true } else { bot.mode = .paper }
                        }
                    ))
                    .disabled(bot.isRunning)
                    .tint(.red)
                    Text("Paper mode is the default. Spot-only trading with balance checks means the account can never go below zero, but market losses can still reduce its value. Only invest what you can afford to lose.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Section("Gemini API (stored in Keychain only)") {
                    Text("Gemini is NYDFS-chartered and available in all 50 states, including New York. Create an API key/secret in your Gemini account settings.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    TextField("API key", text: $apiKey)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                    SecureField("API secret", text: $apiSecret)
                    Button("Save credentials") {
                        _ = KeychainHelper.save(apiKey, for: "gemini_api_key")
                        _ = KeychainHelper.save(apiSecret, for: "gemini_api_secret")
                    }
                }

                Section("Price Tracker strategy") {
                    TextField("Symbol (e.g. BTCUSD)", text: $symbol)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.characters)
                    TextField("Poll interval (s)", text: $pollInterval)
                        .keyboardType(.numberPad)
                    TextField("Buy when price drops % below reference", text: $buyDropPct)
                        .keyboardType(.decimalPad)
                    TextField("Take profit %", text: $takeProfitPct)
                        .keyboardType(.decimalPad)
                    TextField("Stop loss %", text: $stopLossPct)
                        .keyboardType(.decimalPad)
                    TextField("Trade amount (USD)", text: $tradeAmount)
                        .keyboardType(.decimalPad)
                }

                Section("Risk guardrails") {
                    TextField("Max daily loss (USD)", text: $maxDailyLoss)
                        .keyboardType(.decimalPad)
                    TextField("Daily profit target (USD, 0=off)", text: $dailyProfitTarget)
                        .keyboardType(.decimalPad)
                    TextField("USD reserve (never traded)", text: $reserveQuote)
                        .keyboardType(.decimalPad)
                    TextField("Max single trade (USD)", text: $maxTradeAmount)
                        .keyboardType(.decimalPad)
                }

                Section("Status") {
                    HStack {
                        Text("Price"); Spacer()
                        Text(bot.lastPrice.map { String(format: "%.2f", $0) } ?? "—")
                    }
                    HStack {
                        Text("Reference"); Spacer()
                        Text(bot.referencePrice.map { String(format: "%.2f", $0) } ?? "—")
                    }
                    HStack {
                        Text("Position"); Spacer()
                        Text(bot.holding ? "LONG" : "FLAT")
                    }
                    HStack {
                        Text("Daily PnL"); Spacer()
                        Text(String(format: "%.2f USD", bot.dailyPnL))
                            .foregroundStyle(bot.dailyPnL >= 0 ? .green : .red)
                    }
                    if bot.halted {
                        Text("HALTED by risk manager")
                            .foregroundStyle(.red)
                            .font(.caption)
                    }
                    Button(bot.isRunning ? "Stop bot" : "Start bot") {
                        applyConfig()
                        if bot.isRunning { bot.stop() } else { bot.start() }
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(bot.isRunning ? .red : .green)
                }

                Section("Log") {
                    ForEach(bot.log) { entry in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(entry.message).font(.caption)
                            Text(entry.timestamp, style: .time).font(.caption2).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .navigationTitle("Trade4Me")
            .alert("Enable LIVE trading?", isPresented: $showLiveConfirm) {
                Button("Enable live", role: .destructive) { bot.mode = .live }
                Button("Cancel", role: .cancel) { bot.mode = .paper }
            } message: {
                Text("This will place real orders on Gemini with real funds. Test on the sandbox in paper mode first.")
            }
            .onAppear {
                apiKey = KeychainHelper.load("gemini_api_key") ?? ""
            }
        }
    }

    private func applyConfig() {
        bot.configure(
            config: StrategyConfig(
                symbol: symbol.uppercased(),
                quoteCurrency: "USD",
                pollIntervalSeconds: Double(pollInterval) ?? 15,
                lookbackWindow: 40,
                buyDropPct: (Double(buyDropPct) ?? 3) / 100,
                takeProfitPct: (Double(takeProfitPct) ?? 5) / 100,
                stopLossPct: (Double(stopLossPct) ?? 4) / 100,
                tradeAmount: Double(tradeAmount) ?? 20
            ),
            risk: RiskConfig(
                maxDailyLoss: Double(maxDailyLoss) ?? 25,
                dailyProfitTarget: Double(dailyProfitTarget) ?? 0,
                reserveQuote: Double(reserveQuote) ?? 10,
                maxTradeAmount: Double(maxTradeAmount) ?? 50
            )
        )
    }
}
