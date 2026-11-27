import Foundation

/// The native capability is tied to an exact origin, never to page-provided configuration.
struct WebPolicy {
    let origin: URL

    init(origin: URL = URL(string: "https://tenso.work")!) { self.origin = origin }

    func isProduct(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == origin.scheme && url.host == origin.host &&
            (url.port ?? (url.scheme == "https" ? 443 : 80)) == (origin.port ?? (origin.scheme == "https" ? 443 : 80)) &&
            url.user == nil && url.password == nil
    }

    func isResultDownload(_ url: URL) -> Bool {
        guard isProduct(url), url.fragment == nil,
              url.path.range(of: "^/projects/[^/]+/host/api/v1/artifacts/results/(download/)?file$", options: .regularExpression) != nil else { return false }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        return query.count == 2 && Set(query.map(\.name)) == Set(["result_id", "path"]) &&
            query.allSatisfy { !($0.value ?? "").isEmpty }
    }

    // This predicate only permits the destination of an already admitted product download.
    // It never grants navigation, bridge access, or arbitrary R2 downloads.
    func isResultObjectDownload(_ url: URL) -> Bool {
        guard url.scheme == "https", url.user == nil, url.password == nil, url.fragment == nil,
              url.port == nil || url.port == 443,
              url.host?.range(of: "^[a-f0-9]{32}\\.r2\\.cloudflarestorage\\.com$", options: .regularExpression) != nil,
              url.path.range(of: "^/[^/]+/result-downloads/v1/relay_project_[A-Za-z0-9]+/([a-f0-9]{40}|[a-f0-9]{64})-[0-9]+$", options: .regularExpression) != nil else { return false }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard Set(items.map(\.name)).count == items.count else { return false }
        let query = Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
        return query["X-Amz-Algorithm"] == "AWS4-HMAC-SHA256" &&
            query["X-Amz-Signature"]?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil &&
            query["X-Amz-Expires"].flatMap(Int.init).map { (1...300).contains($0) } == true &&
            query["response-content-disposition"]?.hasPrefix("attachment;") == true
    }

    func isExternal(_ url: URL) -> Bool {
        url.scheme == "https" && url.host != nil && url.user == nil && url.password == nil
    }

    // The Host validates the intent; the native shell independently enforces its product origin.
    // Loopback Console credentials are never loaded as a product destination.
    func projectNavigation(_ value: String) -> URL? {
        guard value.utf8.count < 8192, let url = URL(string: value), isProduct(url),
              url.path == "/projects", url.fragment == nil else { return nil }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard Set(items.map(\.name)).count == items.count,
              items.allSatisfy({ ["open", "next", "create"].contains($0.name) }) else { return nil }
        return url
    }

    static func isConsoleEntry(_ url: URL) -> Bool {
        guard url.scheme == "http", url.host == "127.0.0.1", let port = url.port,
              (1...65535).contains(port), url.path == "/console", url.query == nil,
              url.user == nil, url.password == nil, let fragment = url.fragment else { return false }
        let fields = URLComponents(string: "?" + fragment)?.queryItems ?? []
        return fields.count == 1 && fields[0].name == "access_token" && !(fields[0].value ?? "").isEmpty
    }

    static func developmentOrigin(_ value: String?) -> URL? {
        guard let value, let url = URL(string: value), url.scheme == "http",
              url.host == "127.0.0.1", let port = url.port, (1...65535).contains(port),
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.isEmpty || url.path == "/" else { return nil }
        return url
    }
}
