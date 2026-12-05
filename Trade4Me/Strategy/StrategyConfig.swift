import Foundation

struct StrategyConfig: Equatable {
    var symbol: String = "BTCUSDT"
    var pollIntervalSeconds: Double = 15
    var lookbackWindow: Int = 40
    var buyDropPct: Double = 0.03
    var takeProfitPct: Double = 0.05
    var stopLossPct: Double = 0.04
    var tradeAmount: Double = 20
}
