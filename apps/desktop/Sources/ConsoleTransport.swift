import Foundation

/// Fixed Console bridge transport for WebKit, which blocks HTTPS-to-HTTP fetch.
/// Destination comes only from the private runtime pipe, never a page-provided URL.
final class ConsoleTransport: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    static let paths: Set<String> = ["/session", "/account", "/account/complete", "/request", "/disconnect"]

    func request(entry: URL, origin: URL, path: String, token: String?, body: String?) async throws -> [String: Any] {
        guard WebPolicy.isConsoleEntry(entry), Self.paths.contains(path),
              (body?.utf8.count ?? 0) <= 1_048_576,
              token == nil || token!.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else {
            throw URLError(.badURL)
        }
        var components = URLComponents(url: entry, resolvingAgainstBaseURL: false)!
        components.path = "/local-console/bridge/v1" + path
        components.fragment = nil
        var request = URLRequest(url: components.url!)
        request.httpMethod = "POST"
        request.timeoutInterval = 670
        request.setValue(origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")), forHTTPHeaderField: "Origin")
        if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        request.httpBody = body?.data(using: .utf8)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(for: request)
        guard let response = response as? HTTPURLResponse, (200...599).contains(response.statusCode),
              !(300...399).contains(response.statusCode) else { throw URLError(.badServerResponse) }
        var data = Data()
        for try await byte in bytes {
            guard data.count < 8_388_608 else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        guard let text = String(data: data, encoding: .utf8) else { throw URLError(.cannotDecodeContentData) }
        return ["status": response.statusCode, "body": text]
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
