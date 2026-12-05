import SwiftUI

@main
struct Trade4MeApp: App {
    @StateObject private var bot = TradingBot()

    var body: some Scene {
        WindowGroup {
            ContentView(bot: bot)
        }
    }
}
