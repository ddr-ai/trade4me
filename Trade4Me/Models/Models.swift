import Foundation

enum TradeMode: String, Codable {
    case paper
    case live
}

enum Signal: String {
    case buy
    case sell
    case hold
}

struct TickerPrice: Codable {
    let symbol: String
    let price: String
}

struct TradeLogEntry: Identifiable, Equatable {
    let id = UUID()
    let timestamp: Date
    let message: String
}
