import Foundation

/// Personal presentation preference only. Never enters a Host request or model context.
enum NativeLanguage {
    static let key = "tenso.user-language"
    static var preference: String {
        let value = UserDefaults.standard.string(forKey: key) ?? "system"
        return ["system", "en", "zh-Hans"].contains(value) ? value : "system"
    }
    static var isChinese: Bool {
        if preference != "system" { return preference == "zh-Hans" }
        return Locale.preferredLanguages.first?.lowercased().hasPrefix("zh") == true
    }
    private static let chinese: [String: String] = {
        guard let url = Bundle.main.url(forResource: "ui-zh-Hans", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let copy = try? JSONDecoder().decode([String: String].self, from: data) else { return [:] }
        return copy
    }()
    static func text(_ source: String) -> String { isChinese ? chinese[source] ?? source : source }
    static func set(_ value: String) -> Bool {
        guard ["system", "en", "zh-Hans"].contains(value) else { return false }
        UserDefaults.standard.set(value, forKey: key)
        return true
    }
}
