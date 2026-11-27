import AppKit
import ServiceManagement
import Sparkle
import Darwin
import WebKit

@MainActor private final class DraggableStatusView: NSView {
    override var mouseDownCanMoveWindow: Bool { true }
    override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
}

@MainActor final class TensoApp: NSObject, NSApplicationDelegate, SPUUpdaterDelegate {
    private let runtime = RuntimeClient()
    private var window: NSWindow!
    private var workspace: WebWorkspace!
    private var statusPanel: NSView!
    private let detail = NSTextField(wrappingLabelWithString: NativeLanguage.text("Preparing Tenso on this Mac…"))
    private let state = NSTextField(labelWithString: NativeLanguage.text("Getting ready"))
    private let preparing = StartupProgressView()
    private let startupStage = NSTextField(labelWithString: "")
    private var progressTimer: Timer?
    private var progressStarted = Date()
    private var statusButtons: NSStackView!
    private var openButton: NSButton!
    private var statusItem: NSStatusItem!
    private weak var loginMenuItem: NSMenuItem?
    private var updater: SPUUpdater!
    private let updateDriver = UpdateDriver()
    private var timer: Timer?
    private var ready = false
    private var exiting = false
    private var servicesStopped = false
    private var started = false
    private var pendingURL: String?
    private var diagnostic = "starting"
    private var lockFD: Int32 = -1
    private var installUpdate: (() -> Void)?
    private var readyUpdate: (() -> Void)?
    private var updateWaiting = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Kernel-owned lock survives neither app crash nor reboot; no stale PID deletion.
        let testHome = Bundle.main.object(forInfoDictionaryKey: "TensoDevelopmentBuild") as? Bool == true ? ProcessInfo.processInfo.environment["TENSO_DESKTOP_TEST_HOME"] : nil
        let directory = testHome.map { URL(fileURLWithPath: $0).appendingPathComponent("desktop") } ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".tutti/desktop")
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            lockFD = Darwin.open(directory.appendingPathComponent("app.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0o600)
            guard lockFD >= 0, flock(lockFD, LOCK_EX | LOCK_NB) == 0 else {
                NSWorkspace.shared.runningApplications.first(where: { $0.bundleIdentifier == Bundle.main.bundleIdentifier && $0.processIdentifier != ProcessInfo.processInfo.processIdentifier })?.activate(options: [])
                NSApp.terminate(nil)
                return
            }
        } catch { NSApp.terminate(nil); return }
        makeWindow()
        makeMenu()
        runtime.onProgress = { [weak self] stage in
            guard let self, !self.preparing.isHidden else { return }
            self.startupStage.stringValue = NativeLanguage.text(stage == "restoring_projects" ? "Resuming projects…" : "Starting local service…")
        }
        runtime.onFailure = { [weak self] in
            guard let self, !self.servicesStopped else { return }
            self.showFailure("service_unavailable")
        }
        let development = Bundle.main.object(forInfoDictionaryKey: "TensoDevelopmentBuild") as? Bool == true
        updateDriver.onChange = { [weak self] in self?.workspace?.notifyUpdateChanged() }
        updateDriver.onFocus = { [weak self] in self?.showWindow() }
        updater = SPUUpdater(hostBundle: .main, applicationBundle: .main, userDriver: updateDriver, delegate: self)
        updater.automaticallyChecksForUpdates = true
        updater.automaticallyDownloadsUpdates = true
        updater.sendsSystemProfile = false
        if !development {
            do { try updater.start() }
            catch { updateDriver.setStage(.error) }
        }
        started = true
        showWindow()
        openRuntime(pendingURL)
        pendingURL = nil
        timer = Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.refresh() }
        }
    }

    private func makeWindow() {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "Tenso"
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 800, height: 600)
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = true
        window.backgroundColor = .windowBackgroundColor
        window.setFrameAutosaveName("TensoWorkspace")
        window.center()
        let development = Bundle.main.object(forInfoDictionaryKey: "TensoDevelopmentBuild") as? Bool == true
        let origin = development ? WebPolicy.developmentOrigin(ProcessInfo.processInfo.environment["TENSO_DESKTOP_TEST_WEB_ORIGIN"]) : nil
        workspace = WebWorkspace(policy: WebPolicy(origin: origin ?? URL(string: "https://tenso.work")!),
            dataStore: development && ProcessInfo.processInfo.environment["TENSO_DESKTOP_TEST_HOME"] != nil ? .nonPersistent() : .default(),
            consoleEntry: { [weak self] callback in
                guard let self, !self.exiting else { callback(nil); return }
                self.runtime.send("open") { reply in callback(reply.status == "ready" ? reply.open_url : nil) }
            })
        workspace.readSettings = { [weak self] in self?.appSettings() ?? [:] }
        workspace.setOpenAtLogin = { [weak self] enabled in
            guard let self else { throw URLError(.cancelled) }
            try self.updateOpenAtLogin(enabled)
            return self.appSettings()
        }
        workspace.checkUpdates = { [weak self] in
            guard let self, self.appSettings()["can_check_updates"] as? Bool == true else { throw URLError(.unsupportedURL) }
            self.checkUpdates()
        }
        workspace.readUpdateStatus = { [weak self] in self?.updateDriver.snapshot ?? ["stage": "none"] }
        workspace.dismissUpdate = { [weak self] in self?.updateDriver.dismiss() }
        workspace.cancelUpdate = { [weak self] in self?.updateDriver.cancel() }
        workspace.performUpdate = { [weak self] in
            guard let self, !self.exiting, self.appSettings()["can_check_updates"] as? Bool == true,
                  self.updateDriver.stage == .available || self.updateDriver.stage == .ready else { return }
            self.updateDriver.present()
            if let install = self.readyUpdate {
                self.readyUpdate = nil
                self.installUpdate = install
                self.prepareUpdate()
            } else if !self.updateDriver.perform() {
                self.checkUpdates()
            }
        }
        workspace.languageChanged = { [weak self] in self?.makeMenu() }
        workspace.quitApp = { [weak self] in self?.quit() }
        workspace.onFailure = { [weak self] code in self?.showFailure(code) }
        workspace.onReady = { [weak self] in
            self?.progressTimer?.invalidate()
            self?.preparing.doubleValue = 1
            self?.statusPanel.isHidden = true
        }
        let webView = workspace.webView
        webView.translatesAutoresizingMaskIntoConstraints = false
        window.contentView!.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: window.contentView!.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: window.contentView!.trailingAnchor),
            webView.topAnchor.constraint(equalTo: window.contentView!.topAnchor),
            webView.bottomAnchor.constraint(equalTo: window.contentView!.bottomAnchor)
        ])
        statusPanel = DraggableStatusView()
        statusPanel.wantsLayer = true
        statusPanel.layer?.backgroundColor = NSColor.white.cgColor
        statusPanel.translatesAutoresizingMaskIntoConstraints = false
        window.contentView!.addSubview(statusPanel)
        NSLayoutConstraint.activate([
            statusPanel.leadingAnchor.constraint(equalTo: webView.leadingAnchor),
            statusPanel.trailingAnchor.constraint(equalTo: webView.trailingAnchor),
            statusPanel.topAnchor.constraint(equalTo: webView.topAnchor),
            statusPanel.bottomAnchor.constraint(equalTo: webView.bottomAnchor)
        ])
        state.font = .systemFont(ofSize: 18, weight: .medium)
        detail.textColor = .secondaryLabelColor
        detail.alignment = .center
        detail.maximumNumberOfLines = 4
        detail.preferredMaxLayoutWidth = 365
        openButton = NSButton(title: NativeLanguage.text("Open Tenso"), target: self, action: #selector(openTenso))
        openButton.bezelStyle = .rounded
        openButton.keyEquivalent = "\r"
        openButton.isEnabled = false
        statusButtons = NSStackView(views: [openButton])
        statusButtons.spacing = 8
        preparing.translatesAutoresizingMaskIntoConstraints = false
        preparing.widthAnchor.constraint(equalToConstant: 260).isActive = true
        preparing.heightAnchor.constraint(equalToConstant: 4).isActive = true
        startupStage.font = .systemFont(ofSize: 12, weight: .regular)
        startupStage.textColor = .secondaryLabelColor
        startupStage.alignment = .center
        startupStage.maximumNumberOfLines = 1
        let stack = NSStackView(views: [state, detail, preparing, startupStage, statusButtons])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 18
        stack.setCustomSpacing(10, after: preparing)
        stack.translatesAutoresizingMaskIntoConstraints = false
        statusPanel.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: window.contentView!.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: window.contentView!.centerYAnchor),
            stack.widthAnchor.constraint(equalToConstant: 420)
        ])
        beginProgress()
    }

    private func item(_ title: String, _ action: Selector, key: String = "") -> NSMenuItem {
        let item = NSMenuItem(title: NativeLanguage.text(title), action: action, keyEquivalent: key)
        item.target = self
        return item
    }

    private func makeMenu() {
        let menu = NSMenu()
        menu.addItem(item("Open Tenso", #selector(openTenso)))

        menu.addItem(.separator())
        menu.addItem(item("Check for Updates…", #selector(checkUpdates)))
        let login = item("Open at Login", #selector(toggleLogin(_:)))
        loginMenuItem = login
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
        menu.addItem(login)
        menu.addItem(item("Copy Diagnostics", #selector(copyDiagnostics)))
        menu.addItem(item("Help", #selector(openHelp)))
        menu.addItem(.separator())
        menu.addItem(item("Quit Tenso", #selector(quit), key: "q"))
        if statusItem == nil { statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength) }
        let statusImage = NSImage(named: "TensoStatusTemplate")
            ?? NSImage(systemSymbolName: "waveform.path", accessibilityDescription: "Tenso")
        statusImage?.size = NSSize(width: 18, height: 18)
        statusImage?.isTemplate = true
        statusImage?.accessibilityDescription = "Tenso"
        statusItem.button?.image = statusImage
        statusItem.button?.toolTip = "Tenso"
        statusItem.button?.target = self
        statusItem.button?.action = #selector(openTenso)
        let root = NSMenu(), rootItem = NSMenuItem()
        root.addItem(rootItem)
        rootItem.submenu = menu
        root.addItem(WindowMenu.make())
        let editRoot = NSMenuItem(title: NativeLanguage.text("Edit"), action: nil, keyEquivalent: "")
        let edit = NSMenu(title: NativeLanguage.text("Edit"))
        for (title, action, key) in [("Undo", "undo:", "z"), ("Redo", "redo:", "Z"), ("Cut", "cut:", "x"), ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")] {
            edit.addItem(NSMenuItem(title: NativeLanguage.text(title), action: Selector(action), keyEquivalent: key))
        }
        editRoot.submenu = edit
        root.addItem(editRoot)
        let viewRoot = NSMenuItem(title: NativeLanguage.text("View"), action: nil, keyEquivalent: "")
        let view = NSMenu(title: NativeLanguage.text("View"))
        view.addItem(item("Reload", #selector(reloadWorkspace), key: "r"))
        view.addItem(item("Back", #selector(goBack), key: "["))
        view.addItem(item("Forward", #selector(goForward), key: "]"))
        viewRoot.submenu = view
        root.addItem(viewRoot)
        NSApp.mainMenu = root
    }

    @objc private func showWindow() { window?.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }
    @objc private func openTenso() {
        showWindow()
        if ready && statusPanel.isHidden { return }
        openRuntime(nil)
    }
    @objc private func quit() { NSApp.terminate(nil) }
    @objc private func reloadWorkspace() { workspace?.open(reload: true) }
    @objc private func goBack() { if workspace.webView.canGoBack { workspace.webView.goBack() } }
    @objc private func goForward() { if workspace.webView.canGoForward { workspace.webView.goForward() } }
    @objc private func openHelp() { NSWorkspace.shared.open(URL(string: "https://how.tenso.work/start/install-tenso")!) }
    @objc private func checkUpdates() {
        guard appSettings()["can_check_updates"] as? Bool == true else { return }
        updateDriver.present()
        if readyUpdate != nil || installUpdate != nil { return }
        if updater?.canCheckForUpdates == true { updater.checkForUpdates() }
    }
    @objc private func copyDiagnostics() {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown"
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("Tenso \(version) · macOS \(ProcessInfo.processInfo.operatingSystemVersionString) · \(diagnostic)", forType: .string)
    }
    @objc private func toggleLogin(_ sender: NSMenuItem) {
        do {
            try updateOpenAtLogin(SMAppService.mainApp.status != .enabled)
            sender.state = SMAppService.mainApp.status == .enabled ? .on : .off
        } catch { alert("Couldn’t change login settings", "You can manage Tenso in System Settings → General → Login Items.") }
    }

    private func appSettings() -> [String: Any] {
        ["version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown",
         "build": Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown",
         "open_at_login": SMAppService.mainApp.status == .enabled,
         "login_approval_required": SMAppService.mainApp.status == .requiresApproval,
         "can_check_updates": Bundle.main.object(forInfoDictionaryKey: "TensoDevelopmentBuild") as? Bool != true]
    }

    private func updateOpenAtLogin(_ enabled: Bool) throws {
        if enabled && SMAppService.mainApp.status != .enabled { try SMAppService.mainApp.register() }
        else if !enabled && SMAppService.mainApp.status != .notRegistered { try SMAppService.mainApp.unregister() }
        if SMAppService.mainApp.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
        loginMenuItem?.state = SMAppService.mainApp.status == .enabled ? .on : .off
        NSApp.mainMenu?.items.first?.submenu?.items.first(where: { $0.action == #selector(toggleLogin(_:)) })?.state = SMAppService.mainApp.status == .enabled ? .on : .off
    }

    private func openRuntime(_ url: String?) {
        guard !exiting else { return }
        if statusPanel?.isHidden == false { beginProgress() }
        openButton?.isEnabled = false
        runtime.send(url == nil ? "open" : "protocol", url: url) { [weak self] reply in
            guard let self else { return }
            self.openButton.isEnabled = true
            guard reply.status == "ready" else { self.showFailure(reply.reason ?? "service_unavailable"); return }
            self.ready = true
            self.servicesStopped = false
            self.state.stringValue = NativeLanguage.text("Opening Tenso")
            self.detail.stringValue = (reply.restore_failed ?? 0) > 0 ? NativeLanguage.text("Some projects couldn’t resume. Review them in Projects.") : ""
            self.openButton.title = NativeLanguage.text("Open Tenso")
            self.diagnostic = "ready"
            self.startupStage.stringValue = NativeLanguage.text("Loading workspace…")
            self.workspace.open(reload: !self.statusPanel.isHidden, destination: reply.open_url)
            self.showWindow()
        }
    }

    private func refresh() {
        guard ready, !exiting else { return }
        runtime.send("status") { [weak self] reply in
            guard let self else { return }
            self.diagnostic = reply.reason ?? reply.status
            self.statusItem.button?.toolTip = reply.reason == "host_busy" ? NativeLanguage.text("Tenso is working") : "Tenso"
            if reply.status == "error" || reply.reason == "recovery_required" { self.showFailure(reply.reason ?? "service_unavailable") }
        }
    }

    private func beginProgress() {
        progressTimer?.invalidate()
        progressStarted = Date()
        preparing.doubleValue = 0.04
        preparing.isHidden = false
        startupStage.isHidden = false
        startupStage.stringValue = NativeLanguage.text("Starting local service…")
        state.isHidden = true
        detail.isHidden = true
        statusButtons.isHidden = true
        progressTimer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.preparing.doubleValue = 0.04 + 0.88 * (1 - exp(-Date().timeIntervalSince(self.progressStarted) / 12))
            }
        }
    }

    private func showFailure(_ code: String) {
        progressTimer?.invalidate()
        preparing.isHidden = true
        startupStage.isHidden = true
        state.isHidden = false
        detail.isHidden = false
        statusButtons.isHidden = false
        diagnostic = code
        statusPanel?.isHidden = false
        state.stringValue = NativeLanguage.text("Tenso needs your attention")
        detail.stringValue = code == "previous_installation_running" ? NativeLanguage.text("An earlier Tenso installation is still open. Close it before switching to this app. Your projects are safe.") : code == "host_busy" || code == "console_busy" ? NativeLanguage.text("Tenso is still working. Finish the current work and try again.") : NativeLanguage.text("Tenso couldn’t finish preparing. Try again, or copy diagnostics from the menu for help.")
        openButton?.title = NativeLanguage.text("Try Again")
        openButton?.isEnabled = true
        showWindow()
    }

    private func alert(_ title: String, _ message: String) {
        let alert = NSAlert()
        alert.messageText = NativeLanguage.text(title)
        alert.informativeText = NativeLanguage.text(message)
        alert.addButton(withTitle: NativeLanguage.text("OK"))
        alert.runModal()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { openTenso(); return false }
    func application(_ application: NSApplication, open urls: [URL]) {
        guard let url = urls.first, urls.count == 1, url.scheme == "tenso", url.absoluteString.utf8.count < 4096 else { return }
        if started { openRuntime(url.absoluteString) } else { pendingURL = url.absoluteString }
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if lockFD < 0 || !started || !ready || servicesStopped { return .terminateNow }
        if exiting { return .terminateCancel }
        exiting = true
        runtime.send("quit") { [weak self] reply in
            guard let self else { return }
            self.exiting = false
            self.servicesStopped = reply.status == "stopped"
            if !self.servicesStopped {
                if self.workspace.showExitBlocked(reason: reply.reason, projectIDs: reply.busy_project_ids ?? []) {
                    self.statusPanel.isHidden = true
                    self.showWindow()
                } else {
                    self.showFailure(reply.reason ?? "service_unavailable")
                    self.state.stringValue = NativeLanguage.text("Projects are still working")
                    self.detail.stringValue = NativeLanguage.text("Wait for the current work to finish before quitting. Open Tenso to view your projects.")
                    self.openButton.title = NativeLanguage.text("Open Tenso")
                }
            }
            NSApp.reply(toApplicationShouldTerminate: self.servicesStopped)
        }
        return .terminateLater
    }
    func applicationWillTerminate(_ notification: Notification) {
        timer?.invalidate()
        progressTimer?.invalidate()
        runtime.close()
        if lockFD >= 0 { Darwin.close(lockFD) }
    }
    func updaterShouldPromptForPermissionToCheck(forUpdates updater: SPUUpdater) -> Bool { false }
    func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
        updateDriver.setStage(.available, version: item.displayVersionString)
    }
    func updater(_ updater: SPUUpdater, willDownloadUpdate item: SUAppcastItem, with request: NSMutableURLRequest) {
        updateDriver.setStage(.downloading, version: item.displayVersionString)
    }
    func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock installHandler: @escaping () -> Void) -> Bool {
        // Sparkle has prepared the verified update. Installation still passes through
        // our existing idle-only shutdown, never a webpage-supplied URL or command.
        readyUpdate = installHandler
        updateDriver.setStage(.ready, version: item.displayVersionString)
        return true
    }
    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: Error?) {
        // The custom driver retains the final result until the product dialog is closed.
    }
    func updater(_ updater: SPUUpdater, userDidMake choice: SPUUserUpdateChoice, forUpdate item: SUAppcastItem, state: SPUUserUpdateState) {
        if choice == .skip {
            readyUpdate = nil
            updateDriver.setStage(.none)
        } else if choice == .install {
            readyUpdate = nil
        }
    }
    func updater(_ updater: SPUUpdater, didAbortWithError error: Error) {
        installUpdate = nil
        readyUpdate = nil
        updateWaiting = false
        // Error presentation belongs to UpdateDriver, without native alert windows.
        if servicesStopped { openRuntime(nil) }
    }
    func updater(_ updater: SPUUpdater, shouldPostponeRelaunchForUpdate item: SUAppcastItem, untilInvokingBlock installHandler: @escaping () -> Void) -> Bool {
        // A sidebar installation may already have completed the same shutdown gate.
        if servicesStopped { return false }
        readyUpdate = nil
        installUpdate = installHandler
        prepareUpdate()
        return true
    }
    private func prepareUpdate() {
        guard !exiting, installUpdate != nil else { return }
        if !updateWaiting { updateDriver.setStage(.installing) }
        exiting = true
        runtime.send("quit") { [weak self] reply in
            guard let self else { return }
            self.exiting = false
            // An update can be cancelled while shutdown is in flight.
            guard self.installUpdate != nil else {
                if reply.status == "stopped" { self.servicesStopped = true; self.openRuntime(nil) }
                return
            }
            if reply.status == "stopped" {
                self.servicesStopped = true
                self.updateDriver.setStage(.installing)
                let install = self.installUpdate
                self.installUpdate = nil
                install?()
            } else {
                self.updateDriver.setStage(.waiting)
                if !self.updateWaiting {
                    self.updateWaiting = true
                    self.updateDriver.present()
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in self?.prepareUpdate() }
            }
        }
    }
}

@main struct TensoMain {
    @MainActor static func main() {
        let application = NSApplication.shared
        let delegate = TensoApp()
        application.delegate = delegate
        application.setActivationPolicy(.regular)
        application.run()
        withExtendedLifetime(delegate) {}
    }
}
