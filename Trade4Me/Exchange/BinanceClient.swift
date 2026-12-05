import Foundation
import CryptoKit

enum ExchangeError: Error, LocalizedError {
    case missingCredentials
    case httpError(Int, String)
    case decoding
    case apiError(String)

    var errorDescription: String? {
        switch self {
        case .missingCredentials:
            return "API key/secret not configured"
        case .httpError(let code, let message):
            return "HTTP \(code): \(message)"
        case .decoding:
            return "Failed to decode exchange response"
        case .apiError(let message):
            return message
        }
    }
}

/// Minimal Binance REST client. Public market data needs no credentials;
/// trading endpoints are HMAC-SHA256 signed with the user's own API key.
final class BinanceClient {
    static let production = URL(string: "https://api.binance.com")!
    static let testnet = URL(string: "https://testnet.binance.vision")!

    let baseURL: URL
    private let apiKey: String
    private let apiSecret: String
    private let session: URLSession

    init(baseURL: URL, apiKey: String, apiSecret: String, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.apiKey = apiKey
        self.apiSecret = apiSecret
        self.session = session
    }

    func fetchPrice(symbol: String) async throws -> Double {
        var components = URLComponents(
            url: baseURL.appendingPathComponent("/api/v3/ticker/price"),
            resolvingAgainstBaseURL: false
        )!
        components.queryItems = [URLQueryItem(name: "symbol", value: symbol)]
        let (data, response) = try await session.data(for: URLRequest(url: components.url!))
        guard let http = response as? HTTPURLResponse else {
            throw ExchangeError.httpError(-1, "No response")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw ExchangeError.httpError(http.statusCode, String(data: data, encoding: .utf8) ?? "")
        }
        let ticker = try JSONDecoder().decode(TickerPrice.self, from: data)
        guard let price = Double(ticker.price) else { throw ExchangeError.decoding }
        return price
    }

    private func signedRequest(path: String, params: [String: String]) async throws -> Data {
        guard !apiKey.isEmpty, !apiSecret.isEmpty else {
            throw ExchangeError.missingCredentials
        }
        var all = params
        all["timestamp"] = String(Int(Date().timeIntervalSince1970 * 1000))
        let query = all
            .sorted { $0.key < $1.key }
            .map { "\($0.key)=\($0.value)" }
            .joined(separator: "&")
        let key = SymmetricKey(data: Data(apiSecret.utf8))
        let signature = HMAC<Insecure.SHA256>.authenticationCode(for: Data(query.utf8), symmetricKey: key)
        let signedQuery = query + "&signature=" + signature.map { String(format: "%02x", $0) }.joined()

        var request = URLRequest(url: baseURL.appendingPathComponent(path + "?" + signedQuery))
        request.httpMethod = "POST"
        request.setValue(apiKey, forHTTPHeaderField: "X-MBX-APIKEY")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw ExchangeError.httpError(-1, "No response")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw ExchangeError.apiError(String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)")
        }
        return data
    }

    func placeMarketBuy(symbol: String, quoteOrderQty: Double) async throws -> String {
        let data = try await signedRequest(path: "/api/v3/order", params: [
            "symbol": symbol,
            "side": "BUY",
            "type": "MARKET",
            "quoteOrderQty": String(format: "%.8f", quoteOrderQty)
        ])
        return String(data: data, encoding: .utf8) ?? ""
    }

    func placeMarketSell(symbol: String, quantity: Double) async throws -> String {
        let data = try await signedRequest(path: "/api/v3/order", params: [
            "symbol": symbol,
            "side": "SELL",
            "type": "MARKET",
            "quantity": String(format: "%.8f", quantity)
        ])
        return String(data: data, encoding: .utf8) ?? ""
    }

    func validateOrder(symbol: String, side: String, quoteOrderQty: Double) async throws {
        var params: [String: String] = [
            "symbol": symbol,
            "side": side,
            "type": "MARKET"
        ]
        if side == "BUY" {
            params["quoteOrderQty"] = String(format: "%.8f", quoteOrderQty)
        } else {
            params["quantity"] = String(format: "%.8f", quoteOrderQty)
        }
        _ = try await signedRequest(path: "/api/v3/order/test", params: params)
    }
}
