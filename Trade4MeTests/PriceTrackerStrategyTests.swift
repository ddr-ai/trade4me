import XCTest
@testable import Trade4Me

final class PriceTrackerStrategyTests: XCTestCase {
    private func makeConfig() -> StrategyConfig {
        StrategyConfig(
            symbol: "BTCUSDT",
            pollIntervalSeconds: 15,
            lookbackWindow: 10,
            buyDropPct: 0.03,
            takeProfitPct: 0.05,
            stopLossPct: 0.04,
            tradeAmount: 20
        )
    }

    func testBuySignalWhenPriceDropsBelowReference() {
        let strategy = PriceTrackerStrategy(config: makeConfig())
        XCTAssertEqual(strategy.update(price: 100), .hold)
        XCTAssertEqual(strategy.update(price: 105), .hold)
        XCTAssertEqual(strategy.update(price: 101.8), .buy) // >3% below 105
        XCTAssertTrue(strategy.holding)
        XCTAssertEqual(strategy.entryPrice, 101.8)
    }

    func testNoBuyWhenDropIsBelowThreshold() {
        let strategy = PriceTrackerStrategy(config: makeConfig())
        XCTAssertEqual(strategy.update(price: 100), .hold)
        XCTAssertEqual(strategy.update(price: 103), .hold)
        XCTAssertEqual(strategy.update(price: 100.5), .hold) // only ~2.4% below 103
        XCTAssertFalse(strategy.holding)
    }

    func testSellOnTakeProfit() {
        let strategy = PriceTrackerStrategy(config: makeConfig())
        strategy.update(price: 100)
        strategy.update(price: 110)
        XCTAssertEqual(strategy.update(price: 106.4), .buy) // 3.09% below 110
        XCTAssertEqual(strategy.update(price: 112.0), .sell) // >5% above entry 106.4
        XCTAssertFalse(strategy.holding)
    }

    func testSellOnStopLoss() {
        let strategy = PriceTrackerStrategy(config: makeConfig())
        strategy.update(price: 100)
        strategy.update(price: 110)
        XCTAssertEqual(strategy.update(price: 106.4), .buy)
        XCTAssertEqual(strategy.update(price: 102.0), .sell) // >4% below entry 106.4
        XCTAssertFalse(strategy.holding)
    }

    func testWindowIsTrimmedToLookback() {
        let strategy = PriceTrackerStrategy(config: makeConfig())
        for i in 0..<30 {
            strategy.update(price: Double(100 + i))
        }
        // After climbing to 129, a drop to 125.9 is only ~2.4% below the
        // reference, so no buy should trigger once the window has moved on.
        XCTAssertEqual(strategy.update(price: 125.9), .hold)
    }

    func testResetClearsState() {
        let strategy = PriceTrackerStrategy(config: makeConfig())
        strategy.update(price: 100)
        strategy.update(price: 90)
        strategy.reset()
        XCTAssertFalse(strategy.holding)
        XCTAssertNil(strategy.entryPrice)
        XCTAssertNil(strategy.referencePrice)
    }
}
