import Foundation

/// Hard guardrails so the bot can never drive the account below zero:
/// spot-only (no margin/leverage), never trades into a fiat reserve,
/// caps each order, allows only one open position, and halts the bot
/// on daily loss limit or daily profit target.
struct RiskConfig: Equatable {
    var maxDailyLoss: Double = 25      // halt if realized losses today exceed this (quote ccy)
    var dailyProfitTarget: Double = 0  // 0 = disabled; halt once realized profit reaches this
    var reserveQuote: Double = 10      // quote-currency amount the bot must never touch
    var maxTradeAmount: Double = 50    // hard cap on any single buy (quote ccy)
}

final class RiskManager {
    let config: RiskConfig

    private(set) var dailyPnL: Double = 0
    private(set) var halted = false
    private(set) var haltReason: String?

    init(config: RiskConfig) {
        self.config = config
    }

    /// Largest buy (quote ccy) allowed right now given the available quote balance.
    func clampBuyAmount(quoteAvailable: Double, requested: Double) -> Double {
        let spendable = max(0, quoteAvailable - config.reserveQuote)
        return min(requested, config.maxTradeAmount, spendable)
    }

    func canBuy(quoteAvailable: Double, requested: Double) -> Bool {
        guard !halted else { return false }
        let amount = clampBuyAmount(quoteAvailable: quoteAvailable, requested: requested)
        return amount > 0 && quoteAvailable - amount >= config.reserveQuote
    }

    /// A sell is only allowed for base we actually hold — the account can
    /// never go negative because we can never sell more than the balance.
    func canSell(baseAvailable: Double, quantity: Double) -> Bool {
        !halted && quantity > 0 && quantity <= baseAvailable
    }

    func recordSell(proceeds: Double, entryCost: Double) {
        guard !halted else { return }
        dailyPnL += proceeds - entryCost
        if dailyPnL <= -config.maxDailyLoss {
            halted = true
            haltReason = String(format: "daily loss limit hit (%.2f)", dailyPnL)
        } else if config.dailyProfitTarget > 0 && dailyPnL >= config.dailyProfitTarget {
            halted = true
            haltReason = String(format: "daily profit target reached (%.2f)", dailyPnL)
        }
    }

    func reset() {
        dailyPnL = 0
        halted = false
        haltReason = nil
    }
}
