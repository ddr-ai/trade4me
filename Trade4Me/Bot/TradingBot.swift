import Foundation
import Combine

@MainActor
final class TradingBot: ObservableObject {
    @Published var isRunning = false
    @Published var mode: TradeMode = .paper
    @Published var useTestnet = true
    @Published var lastPrice: Double?
    @Published var referencePrice: Double?
    @Published var holding = false
    @Published var log: [TradeLogEntry] = []

    private(set) var config = StrategyConfig()
    private var strategy: PriceTrackerStrategy
    private var task: Task<Void, Never>?

    init() {
        self.strategy = PriceTrackerStrategy(config: StrategyConfig())
    }

    func configure(config: StrategyConfig, apiKey: String, apiSecret: String) {
        self.config = config
        self.strategy = PriceTrackerStrategy(config: config)
    }

    private func makeClient() -> BinanceClient? {
        let key = KeychainHelper.load("binance_api_key") ?? ""
        let secret = KeychainHelper.load("binance_api_secret") ?? ""
        let base = useTestnet ? BinanceClient.testnet : BinanceClient.production
        return BinanceClient(baseURL: base, apiKey: key, apiSecret: secret)
    }

    func start() {
        guard !isRunning else { return }
        strategy.reset()
        holding = false
        isRunning = true
        appendLog("Bot started in \(mode == .live ? "LIVE" : "PAPER") mode on \(useTestnet ? "testnet" : "production")")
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
            let seconds = UInt64(max(1, config.pollIntervalSeconds) * 1_000_000_000)
            try? await Task.sleep(nanoseconds: seconds)
        }
    }

    private func tick() async {
        guard let client = makeClient() else { return }
        do {
            let price = try await client.fetchPrice(symbol: config.symbol)
            lastPrice = price
            let signal = strategy.update(price: price)
            referencePrice = strategy.referencePrice
            holding = strategy.holding
            switch signal {
            case .buy:
                appendLog(String(format: "Signal BUY @ %.8f (ref %.8f)", price, strategy.referencePrice ?? 0))
                try await execute(client: client, side: "BUY", price: price)
            case .sell:
                appendLog(String(format: "Signal SELL @ %.8f (entry %.8f)", price, strategy.entryPrice ?? 0))
                try await execute(client: client, side: "SELL", price: price)
            case .hold:
                break
            }
        } catch {
            appendLog("Error: \(error.localizedDescription)")
        }
    }

    private func execute(client: BinanceClient, side: String, price: Double) async throws {
        guard price > 0 else { return }
        if mode == .paper {
            appendLog("[PAPER] \(side) \(config.symbol) @ \(String(format: "%.8f", price))")
            return
        }
        if side == "BUY" {
            let response = try await client.placeMarketBuy(symbol: config.symbol, quoteOrderQty: config.tradeAmount)
            appendLog("[LIVE] BUY order response: \(response)")
        } else {
            let quantity = config.tradeAmount / price
            let response = try await client.placeMarketSell(symbol: config.symbol, quantity: quantity)
            appendLog("[LIVE] SELL order response: \(response)")
        }
    }

    private func appendLog(_ message: String) {
        let entry = TradeLogEntry(timestamp: Date(), message: message)
        log.insert(entry, at: 0)
        if log.count > 200 { log.removeLast() }
    }
}
