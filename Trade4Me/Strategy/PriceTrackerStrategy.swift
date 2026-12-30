import Foundation

/// Coinrule-style "Price Tracker" strategy.
///
/// The strategy trails the highest price observed over a rolling lookback
/// window as its reference. It buys when the current price dips a configured
/// percentage below that reference, and once holding it sells on take-profit
/// or stop-loss measured from the entry price.
final class PriceTrackerStrategy {
    let config: StrategyConfig

    private var window: [Double] = []
    private(set) var referencePrice: Double?
    private(set) var entryPrice: Double?
    private(set) var holding: Bool = false

    init(config: StrategyConfig) {
        self.config = config
    }

    private var currentReference: Double? {
        window.isEmpty ? nil : window.max()
    }

    @discardableResult
    func update(price: Double) -> Signal {
        guard price > 0 else { return .hold }

        window.append(price)
        if window.count > config.lookbackWindow {
            window.removeFirst()
        }
        referencePrice = currentReference

        if !holding {
            guard let reference = referencePrice else { return .hold }
            if price <= reference * (1 - config.buyDropPct) {
                holding = true
                entryPrice = price
                return .buy
            }
            return .hold
        } else {
            guard let entry = entryPrice else { return .hold }
            if price >= entry * (1 + config.takeProfitPct) {
                holding = false
                entryPrice = nil
                return .sell
            }
            if price <= entry * (1 - config.stopLossPct) {
                holding = false
                entryPrice = nil
                return .sell
            }
            return .hold
        }
    }

    func reset() {
        window.removeAll()
        referencePrice = nil
        entryPrice = nil
        holding = false
    }
}
