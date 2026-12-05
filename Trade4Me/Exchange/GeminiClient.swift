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

/// Gemini REST client. Gemini Trust Company, LLC is a NYDFS-chartered limited
/// purpose trust company available in all 50 states, including New York.
/// Public market data needs no credentials; private endpoints are signed with
/// HMAC-SHA384 over a base64 JSON payload using the account's API key/secret.
final class GeminiClient {
    static let production = URL(string: "https://api.gemini.com")!
    static let sandbox = URL(string: "https://api.sandbox.gemini.com")!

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
        let url = baseURL.appendingPathComponent("/v1/pubticker/\(symbol.lowercased())")
        let (data, response) = try await session.data(for: URLRequest(url: url))
        guard let http = response as? HTTPURLResponse else {
            throw ExchangeError.httpError(-1, "No response")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw ExchangeError.httpError(http.statusCode, String(data: data, encoding: .utf8) ?? "")
        }
        struct Ticker: Codable { let last: String }
        let ticker = try JSONDecoder().decode(Ticker.self, from: data)
        guard let price = Double(ticker.last) else { throw ExchangeError.decoding }
        return price
    }

    private func signedPOST(path: String, params: [String: Any]) async throws -> Data {
        guard !apiKey.isEmpty, !apiSecret.isEmpty else {
            throw ExchangeError.missingCredentials
        }
        var payload: [String: Any] = [
            "request": path,
            "nonce": String(Int(Date().timeIntervalSince1970 * 1000))
        ]
        for (key, value) in params { payload[key] = value }
        let json = try JSONSerialization.data(withJSONObject: payload)
        let payloadB64 = json.base64EncodedString()
        let key = SymmetricKey(data: Data(apiSecret.utf8))
        let signature = HMAC<SHA384>.authenticationCode(for: Data(payloadB64.utf8), symmetricKey: key)
        let signatureHex = signature.map { String(format: "%02x", $0) }.joined()

        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.httpMethod = "POST"
        request.setValue(apiKey, forHTTPHeaderField: "X-GEMINI-APIKEY")
        request.setValue(payloadB64, forHTTPHeaderField: "X-GEMINI-PAYLOAD")
        request.setValue(signatureHex, forHTTPHeaderField: "X-GEMINI-SIGNATURE")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw ExchangeError.httpError(-1, "No response")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw ExchangeError.apiError(String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)")
        }
        return data
    }

    /// Returns available balance per currency, e.g. ["USD": 1000.0, "BTC": 0.01]
    func fetchBalances() async throws -> [String: Double] {
        let data = try await signedPOST(path: "/v1/balances", params: [:])
        struct Balance: Codable { let currency: String; let available: String }
        let balances = try JSONDecoder().decode([Balance].self, from: data)
        var result: [String: Double] = [:]
        for balance in balances {
            result[balance.currency] = Double(balance.available) ?? 0
        }
        return result
    }

    /// Places an immediate-or-cancel limit order (acts as a market order).
    func placeOrder(symbol: String, side: String, amount: Double, price: Double) async throws -> String {
        let params: [String: Any] = [
            "symbol": symbol.lowercased(),
            "amount": String(format: "%.8f", amount),
            "price": String(format: "%.2f", price),
            "side": side,
            "type": "exchange limit",
            "options": ["immediate-or-cancel"]
        ]
        let data = try await signedPOST(path: "/v1/order/new", params: params)
        return String(data: data, encoding: .utf8) ?? ""
    }
}
