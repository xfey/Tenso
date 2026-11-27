import AppKit

@MainActor enum WindowMenu {
    static func make() -> NSMenuItem {
        let title = NativeLanguage.text("File")
        let root = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        let menu = NSMenu(title: title)
        // A nil target uses the responder chain: close the current window, never terminate the app.
        let close = NSMenuItem(title: NativeLanguage.text("Close Window"),
                               action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        close.keyEquivalentModifierMask = .command
        menu.addItem(close)
        root.submenu = menu
        return root
    }
}
