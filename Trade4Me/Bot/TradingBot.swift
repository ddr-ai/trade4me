import Foundation
import Combine

@MainActor
final class TradingBot: ObservableObject {
    @Published var isRunning = false
    @Published var mode: TradeMode = .paper
    @Published var useSandbox = true
    @Published var lastPrice: Double?
    @Published var referencePrice: Double?
    @Published var holding = false
    @Published var dailyPnL: Double = 0
    @Published var halted = false
    @Published var log: [TradeLogEntry] = []

    private(set) var config = StrategyConfig()
    private(set) var riskConfig = RiskConfig()
    private var strategy: PriceTrackerStrategy
    private var risk: RiskManager
    private var task: Task<Void, Never>?

    // Paper wallet state (USD 1000 starting balance)
    private var paperQuote: Double = 1000
    private var paperBase: Double = 0
    private var entryCost: Double = 0

    init() {
        self.strategy = PriceTrackerStrategy(config: StrategyConfig())
        self.risk = RiskManager(config: RiskConfig())
    }

    func configure(config: StrategyConfig, risk: RiskConfig) {
        self.config = config
        self.riskConfig = risk
        self.strategy = PriceTrackerStrategy(config: config)
        self.risk = RiskManager(config: risk)
        self.paperQuote = 1000
        self.paperBase = 0
        self.entryCost = 0
        self.dailyPnL = 0
        self.halted = false
    }

    private func makeClient() -> GeminiClient {
        let key = KeychainHelper.load("gemini_api_key") ?? ""
        let secret = KeychainHelper.load("gemini_api_secret") ?? ""
        let base = useSandbox ? GeminiClient.sandbox : GeminiClient.production
        return GeminiClient(baseURL: base, apiKey: key, apiSecret: secret)
    }

    func start() {
        guard !isRunning else { return }
        strategy.reset()
        risk.reset()
        dailyPnL = 0
        halted = false
        holding = false
        isRunning = true
        appendLog("Bot started in \(mode == .live ? "LIVE" : "PAPER") mode on Gemini \(useSandbox ? "SANDBOX" : "production")")
        task = Task { [weak self] in
            await self?.runLoop()
        }
    }

    func stop() {
        task?.cancel()
        task = nil
        isRunning = false
        appendLog("Bot stopped")
    }

    private func runLoop() async {
        while !Task.isCancelled {
            await tick()
            if risk.halted {
                appendLog("RISK HALT: \(risk.haltReason ?? "") — stopping bot")
                halted = true
                stop()
                break
            }
            let seconds = UInt64(max(1, config.pollIntervalSeconds) * 1_000_000_000)
            try? await Task.sleep(nanoseconds: seconds)
        }
    }

    private func tick() async {
        let client = makeClient()
        do {
            let price = try await client.fetchPrice(symbol: config.symbol)
            lastPrice = price
            let signal = strategy.update(price: price)
            referencePrice = strategy.referencePrice
            holding = strategy.holding
            switch signal {
            case .buy:
                appendLog(String(format: "Signal BUY @ %.2f (ref %.2f)", price, strategy.referencePrice ?? 0))
                await executeBuy(client: client, price: price)
            case .sell:
                appendLog(String(format: "Signal SELL @ %.2f (entry %.2f)", price, strategy.entryPrice ?? 0))
                await executeSell(client: client, price: price)
            case .hold:
                break
            }
            dailyPnL = risk.dailyPnL
        } catch {
            appendLog("Error: \(error.localizedDescription)")
        }
    }

    private func executeBuy(client: GeminiClient, price: Double) async {
        guard price > 0 else { return }
        if mode == .paper {
            let amount = risk.clampBuyAmount(quoteAvailable: paperQuote, requested: config.tradeAmount)
            guard risk.canBuy(quoteAvailable: paperQuote, requested: amount) else {
                appendLog("Buy blocked by risk manager (reserve/limit)")
                return
            }
            paperQuote -= amount
            paperBase += amount / price
            entryCost = amount
            appendLog(String(format: "[PAPER] BUY %.8f %@ @ %.2f", amount / price, config.baseCurrency, price))
            return
        }
        do {
            let balances = try await client.fetchBalances()
            let quoteAvailable = balances[config.quoteCurrency] ?? 0
            let amount = risk.clampBuyAmount(quoteAvailable: quoteAvailable, requested: config.tradeAmount)
            guard risk.canBuy(quoteAvailable: quoteAvailable, requested: amount) else {
                appendLog(String(format: "Buy blocked by risk manager (available %@ %.2f)", config.quoteCurrency, quoteAvailable))
                return
            }
            let buyPrice = price * 1.005
            let quantity = amount / buyPrice
            let response = try await client.placeOrder(symbol: config.symbol, side: "buy", amount: quantity, price: buyPrice)
            entryCost = amount
            appendLog("[LIVE] BUY order: \(response)")
        } catch {
            appendLog("Buy error: \(error.localizedDescription)")
        }
    }

    private func executeSell(client: GeminiClient, price: Double) async {
        guard price > 0 else { return }
        if mode == .paper {
            guard risk.canSell(baseAvailable: paperBase, quantity: paperBase), paperBase > 0 else {
                appendLog("Sell blocked by risk manager")
                return
            }
            let proceeds = paperBase * price
            risk.recordSell(proceeds: proceeds, entryCost: entryCost)
            appendLog(String(format: "[PAPER] SELL %.8f %@ @ %.2f (+%.2f realized)", paperBase, config.baseCurrency, price, proceeds - entryCost))
            paperQuote += proceeds
            paperBase = 0
            entryCost = 0
            return
        }
        do {
            let balances = try await client.fetchBalances()
            let baseAvailable = balances[config.baseCurrency] ?? 0
            guard risk.canSell(baseAvailable: baseAvailable, quantity: baseAvailable), baseAvailable > 0 else {
                appendLog("Sell blocked by risk manager (no base balance)")
                return
            }
            let sellPrice = price * 0.995
            let response = try await client.placeOrder(symbol: config.symbol, side: "sell", amount: baseAvailable, price: sellPrice)
            risk.recordSell(proceeds: baseAvailable * sellPrice, entryCost: entryCost)
            entryCost = 0
            appendLog("[LIVE] SELL order: \(response)")
        } catch {
            appendLog("Sell error: \(error.localizedDescription)")
        }
    }

    private func appendLog(_ message: String) {
        let entry = TradeLogEntry(timestamp: Date(), message: message)
        log.insert(entry, at: 0)
        if log.count > 200 { log.removeLast() }
    }
}
