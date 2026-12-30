import XCTest
@testable import Trade4Me

final class RiskManagerTests: XCTestCase {
    private func makeRisk() -> RiskManager {
        RiskManager(config: RiskConfig(
            maxDailyLoss: 25,
            dailyProfitTarget: 0,
            reserveQuote: 10,
            maxTradeAmount: 50
        ))
    }

    func testBuyClampedToReserve() {
        let risk = makeRisk()
        // 100 available, 10 reserve -> at most 90 spendable, but cap is 50
        XCTAssertEqual(risk.clampBuyAmount(quoteAvailable: 100, requested: 20), 20)
        XCTAssertEqual(risk.clampBuyAmount(quoteAvailable: 100, requested: 200), 50)
        XCTAssertEqual(risk.clampBuyAmount(quoteAvailable: 30, requested: 20), 20)
        XCTAssertEqual(risk.clampBuyAmount(quoteAvailable: 15, requested: 20), 5)
        XCTAssertTrue(risk.canBuy(quoteAvailable: 100, requested: 20))
        XCTAssertFalse(risk.canBuy(quoteAvailable: 10, requested: 20)) // would eat reserve
        XCTAssertFalse(risk.canBuy(quoteAvailable: 5, requested: 20))
    }

    func testSellRequiresSufficientBaseBalance() {
        let risk = makeRisk()
        XCTAssertTrue(risk.canSell(baseAvailable: 0.5, quantity: 0.5))
        XCTAssertFalse(risk.canSell(baseAvailable: 0.4, quantity: 0.5)) // can never oversell
        XCTAssertFalse(risk.canSell(baseAvailable: 0.5, quantity: 0))
    }

    func testDailyLossLimitHalts() {
        let risk = makeRisk()
        risk.recordSell(proceeds: 90, entryCost: 100)  // -10
        XCTAssertFalse(risk.halted)
        risk.recordSell(proceeds: 80, entryCost: 100)  // -20 total... -30 cumulative
        XCTAssertTrue(risk.halted)
        XCTAssertNotNil(risk.haltReason)
        XCTAssertFalse(risk.canBuy(quoteAvailable: 1000, requested: 20))
    }

    func testDailyProfitTargetHalts() {
        let risk = RiskManager(config: RiskConfig(
            maxDailyLoss: 25, dailyProfitTarget: 30, reserveQuote: 10, maxTradeAmount: 50))
        risk.recordSell(proceeds: 115, entryCost: 100) // +15
        XCTAssertFalse(risk.halted)
        risk.recordSell(proceeds: 115, entryCost: 100) // +30 total
        XCTAssertTrue(risk.halted)
    }

    func testResetClearsHalt() {
        let risk = makeRisk()
        risk.recordSell(proceeds: 50, entryCost: 100)
        XCTAssertTrue(risk.halted)
        risk.reset()
        XCTAssertFalse(risk.halted)
        XCTAssertEqual(risk.dailyPnL, 0)
    }
}
