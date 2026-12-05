import SwiftUI

struct ContentView: View {
    @ObservedObject var bot: TradingBot

    @State private var symbol = "BTCUSDT"
    @State private var pollInterval = "15"
    @State private var buyDropPct = "3.0"
    @State private var takeProfitPct = "5.0"
    @State private var stopLossPct = "4.0"
    @State private var tradeAmount = "20"
    @State private var apiKey = ""
    @State private var apiSecret = ""
    @State private var showLiveConfirm = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Safety") {
                    Toggle("Use Binance testnet", isOn: $bot.useTestnet)
                        .disabled(bot.isRunning)
                    Toggle("LIVE trading (real money)", isOn: Binding(
                        get: { bot.mode == .live },
                        set: { newValue in
                            if newValue { showLiveConfirm = true } else { bot.mode = .paper }
                        }
                    ))
                    .disabled(bot.isRunning)
                    .tint(.red)
                    Text("Paper mode is the default. Live mode places real orders with real funds. Only invest what you can afford to lose.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Section("Binance API (stored in Keychain only)") {
                    TextField("API key", text: $apiKey)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                    SecureField("API secret", text: $apiSecret)
                    Button("Save credentials") {
                        _ = KeychainHelper.save(apiKey, for: "binance_api_key")
                        _ = KeychainHelper.save(apiSecret, for: "binance_api_secret")
                    }
                }

                Section("Price Tracker strategy") {
                    TextField("Symbol", text: $symbol)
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
                    TextField("Trade amount (quote currency)", text: $tradeAmount)
                        .keyboardType(.decimalPad)
                }

                Section("Status") {
                    HStack {
                        Text("Price"); Spacer()
                        Text(bot.lastPrice.map { String(format: "%.8f", $0) } ?? "—")
                    }
                    HStack {
                        Text("Reference"); Spacer()
                        Text(bot.referencePrice.map { String(format: "%.8f", $0) } ?? "—")
                    }
                    HStack {
                        Text("Position"); Spacer()
                        Text(bot.holding ? "LONG" : "FLAT")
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
                Text("This will place real orders on Binance with real funds. Make sure you are on the testnet first.")
            }
            .onAppear {
                apiKey = KeychainHelper.load("binance_api_key") ?? ""
            }
        }
    }

    private func applyConfig() {
        bot.configure(config: StrategyConfig(
            symbol: symbol.uppercased(),
            pollIntervalSeconds: Double(pollInterval) ?? 15,
            lookbackWindow: 40,
            buyDropPct: (Double(buyDropPct) ?? 3) / 100,
            takeProfitPct: (Double(takeProfitPct) ?? 5) / 100,
            stopLossPct: (Double(stopLossPct) ?? 4) / 100,
            tradeAmount: Double(tradeAmount) ?? 20
        ), apiKey: apiKey, apiSecret: apiSecret)
    }
}
