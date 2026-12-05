import Foundation

struct StrategyConfig: Equatable {
    var symbol: String = "BTCUSD"      // Gemini product symbol, e.g. BTCUSD, ETHUSD
    var quoteCurrency: String = "USD"
    var pollIntervalSeconds: Double = 15
    var lookbackWindow: Int = 40
    var buyDropPct: Double = 0.03
    var takeProfitPct: Double = 0.05
    var stopLossPct: Double = 0.04
    var tradeAmount: Double = 20      // quote currency per buy

    var baseCurrency: String {
        symbol.uppercased().hasSuffix(quoteCurrency.uppercased())
            ? String(symbol.uppercased().dropLast(quoteCurrency.count))
            : symbol.uppercased()
    }
}
