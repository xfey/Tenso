import AppKit
import WebKit
import UserNotifications

@MainActor final class WebWorkspace: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply, WKDownloadDelegate, UNUserNotificationCenterDelegate {
    let webView: WKWebView
    private let policy: WebPolicy
    private let consoleEntry: (@escaping (String?) -> Void) -> Void
    private let external: (URL) -> Void
    var onFailure: ((String) -> Void)?
    var onReady: (() -> Void)?
    var readSettings: (() -> [String: Any])?
    var setOpenAtLogin: ((Bool) throws -> [String: Any])?
    var checkUpdates: (() throws -> Void)?
    var readUpdateStatus: (() -> [String: Any])?
    var performUpdate: (() -> Void)?
    var dismissUpdate: (() -> Void)?
    var cancelUpdate: (() -> Void)?
    var languageChanged: (() -> Void)?
    var quitApp: (() -> Void)?
    var revealFolder: (URL) -> Void = { NSWorkspace.shared.activateFileViewerSelecting([$0]) }
    // Only WKDownloads admitted by a real main-frame product link may show a save panel.
    private var resultDownloads: Set<ObjectIdentifier> = []
    private var redirectedResultDownloads: Set<ObjectIdentifier> = []
    var chooseDownloadDestination: ((String, @escaping (URL?) -> Void) -> Void)?
    private var connecting = false
    private var consoleURL: URL?
    private var consoleRequests = 0
    private let consoleTransport = ConsoleTransport()
    private var consoleGeneration = 0
    private var accountToken: String?
    private var folders: [String: URL] = [:]
    private var mouseMonitor: Any?
    private var mouseDownEvent: NSEvent?
    private var navigationGeneration = 0
    private var notificationAccount = ""
    private var notificationGeneration = 0
    private var notificationReceipts: Set<String> = []

    init(policy: WebPolicy, dataStore: WKWebsiteDataStore,
         consoleEntry: @escaping (@escaping (String?) -> Void) -> Void,
         external: @escaping (URL) -> Void = { NSWorkspace.shared.open($0) }) {
        self.policy = policy
        self.consoleEntry = consoleEntry
        self.external = external
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = dataStore
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "tensoDesktop")
        // Page-world adapter; every native request is independently checked below.
        configuration.userContentController.addUserScript(WKUserScript(source: """
          Object.defineProperty(window, 'tensoDesktop', {value: Object.freeze({
            version: 1,
            languagePreference: '\(NativeLanguage.preference)',
            capabilities: Object.freeze(['app_settings', 'app_updates', 'app_update_ui', 'reveal_folder', 'drag_window', 'quit_app', 'language_preference', 'notifications']),
            request: (message) => window.webkit.messageHandlers.tensoDesktop.postMessage(message)
          }), writable: false, configurable: false});
          """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        if Bundle.main.bundleIdentifier != nil { UNUserNotificationCenter.current().delegate = self }
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.setValue(false, forKey: "drawsBackground")
        mouseMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) { [weak self] event in
            guard let self else { return event }
            if event.type == .leftMouseDown, let window = self.webView.window, event.window === window {
                self.mouseDownEvent = event
            } else { self.mouseDownEvent = nil }
            return event
        }
    }

    deinit { if let mouseMonitor { NSEvent.removeMonitor(mouseMonitor) } }

    func open(reload: Bool = false, destination: String? = nil) {
        navigationGeneration += 1
        let generation = navigationGeneration
        if let destination, let target = policy.projectNavigation(destination) {
            if !reload, !webView.isLoading, policy.isProduct(webView.url) {
                // Keep the current account-bound Console connection when switching projects.
                Task { @MainActor [weak self] in
                    guard let self, generation == self.navigationGeneration else { return }
                    do {
                        _ = try await self.webView.callAsyncJavaScript("window.history.pushState({}, '', target); window.dispatchEvent(new PopStateEvent('popstate'));",
                            arguments: ["target": target.absoluteString], in: nil, contentWorld: .page)
                    } catch {
                        if generation == self.navigationGeneration { self.webView.load(URLRequest(url: target)) }
                    }
                }
            } else { webView.load(URLRequest(url: target)) }
        }
        else if webView.url == nil { webView.load(URLRequest(url: policy.origin.appendingPathComponent("projects"))) }
        else if reload { webView.reload() }
    }

    func notifyUpdateChanged() {
        guard policy.isProduct(webView.url) else { return }
        // Invalidation only; the page reads the authoritative native snapshot.
        webView.evaluateJavaScript("window.dispatchEvent(new Event('tenso-update-status-changed'))")
    }

    // Native lifecycle notice only; the account-bound Web controller resolves project names.
    func showExitBlocked(reason: String?, projectIDs: [String]) -> Bool {
        guard policy.isProduct(webView.url) else { return false }
        let ids = projectIDs.filter { $0.range(of: "^prj_[0-9A-HJKMNP-TV-Z]{26}$", options: .regularExpression) != nil }
        let payload: [String: Any] = ["projects": Array(ids.prefix(100)), "busy": reason == "host_busy" || reason == "console_busy"]
        guard let data = try? JSONSerialization.data(withJSONObject: payload), let json = String(data: data, encoding: .utf8) else { return false }
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('tenso-exit-blocked', {detail: " + json + "}))")
        return true
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.webView === webView, message.frameInfo.isMainFrame,
              policy.isProduct(message.frameInfo.request.url), policy.isProduct(webView.url),
              let body = message.body as? [String: Any], let action = body["action"] as? String else {
            replyHandler(nil, "untrusted_request"); return
        }
        if action == "drag_window", body.count == 1 {
            // Only a fresh real mouse-down in this window can move it. The page cannot supply coordinates or events.
            guard let event = mouseDownEvent, let window = webView.window, event.window === window,
                  NSEvent.pressedMouseButtons & 1 == 1,
                  ProcessInfo.processInfo.systemUptime - event.timestamp < 0.5,
                  !window.styleMask.contains(.fullScreen) else { replyHandler(nil, "drag_unavailable"); return }
            mouseDownEvent = nil
            replyHandler(["started": true], nil)
            window.performDrag(with: event)
        } else if ["notification_permission", "request_notifications"].contains(action), body.count == 1 {
            guard Bundle.main.bundleIdentifier != nil else { replyHandler("unsupported", nil); return }
            Task { @MainActor in
                let center = UNUserNotificationCenter.current()
                if action == "request_notifications" {
                    do { _ = try await center.requestAuthorization(options: [.alert, .sound]) }
                    catch { replyHandler(nil, "notification_permission_failed"); return }
                }
                let settings = await center.notificationSettings()
                replyHandler(settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional ? "granted" : settings.authorizationStatus == .notDetermined ? "default" : "denied", nil)
            }
        } else if action == "notification_account", body.count == 2, let account = body["account"] as? String,
                  account.isEmpty || account.range(of: "^relay_account_[0-9A-HJKMNP-TV-Z]{26}$", options: .regularExpression) != nil {
            if notificationAccount != account {
                notificationAccount = account
                notificationGeneration += 1
                notificationReceipts.removeAll()
                if Bundle.main.bundleIdentifier != nil {
                    UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
                    UNUserNotificationCenter.current().removeAllDeliveredNotifications()
                }
            }
            replyHandler(["updated": true], nil)
        } else if action == "show_notification", body.count == 6,
                  let account = body["account"] as? String, !account.isEmpty, account == notificationAccount,
                  let id = body["id"] as? String, id.range(of: "^[A-Za-z0-9_:-]{1,256}$", options: .regularExpression) != nil,
                  let title = body["title"] as? String, title.utf8.count <= 512,
                  let text = body["body"] as? String, text.utf8.count <= 1024,
                  let path = body["path"] as? String, notificationDestination(path) != nil,
                  Bundle.main.bundleIdentifier != nil {
            guard !notificationReceipts.contains(id) else { replyHandler(["delivered": false], nil); return }
            let generation = notificationGeneration
            Task { @MainActor in
                let center = UNUserNotificationCenter.current()
                let settings = await center.notificationSettings()
                guard generation == notificationGeneration, settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { replyHandler(["delivered": false], nil); return }
                let content = UNMutableNotificationContent()
                content.title = title; content.body = text; content.sound = .default
                content.userInfo = ["account": account, "path": path]
                do {
                    try await center.add(UNNotificationRequest(identifier: account + ":" + id, content: content, trigger: nil))
                    if generation != notificationGeneration { center.removeDeliveredNotifications(withIdentifiers: [account + ":" + id]) }
                    else { if notificationReceipts.count >= 1000 { notificationReceipts.removeAll() }; notificationReceipts.insert(id) }
                    replyHandler(["delivered": true], nil)
                } catch { replyHandler(nil, "notification_delivery_failed") }
            }
        } else if action == "console_entry", body.count == 1 {
            guard !connecting else { replyHandler(nil, "connection_pending"); return }
            connecting = true
            consoleEntry { [weak self] value in
                self?.connecting = false
                guard let value, let url = URL(string: value), WebPolicy.isConsoleEntry(url) else {
                    replyHandler(nil, "console_unavailable"); return
                }
                self?.consoleURL = url
                replyHandler(["access_url": value], nil)
            }
        } else if action == "console_request", Set(body.keys).isSubset(of: ["action", "path", "port", "token", "body"]),
                  let path = body["path"] as? String, ConsoleTransport.paths.contains(path),
                  body["token"] == nil || body["token"] is String,
                  body["body"] == nil || body["body"] is String,
                  let entry = consoleURL, let port = body["port"] as? Int, port == entry.port, consoleRequests < 32 {
            consoleRequests += 1
            if path == "/session" || (path == "/disconnect" && body["token"] as? String == accountToken) {
                consoleGeneration += 1
                accountToken = nil
                folders.removeAll()
            }
            let generation = consoleGeneration
            Task { @MainActor in
                defer { consoleRequests -= 1 }
                do {
                    let result = try await consoleTransport.request(entry: entry, origin: policy.origin, path: path,
                        token: body["token"] as? String, body: body["body"] as? String)
                    if generation == consoleGeneration, result["status"] as? Int == 200 {
                        if path == "/account/complete" { accountToken = body["token"] as? String }
                        if path == "/request", let token = accountToken, token == body["token"] as? String {
                            rememberFolders(request: body["body"] as? String, response: result["body"] as? String)
                        }
                    } else if generation == consoleGeneration, result["status"] as? Int == 401,
                              body["token"] as? String == accountToken {
                        consoleGeneration += 1
                        accountToken = nil
                        folders.removeAll()
                    }
                    replyHandler(result, nil)
                } catch { replyHandler(nil, "console_transport_failed") }
            }
        } else if action == "set_language", body.count == 2, let preference = body["preference"] as? String, NativeLanguage.set(preference) {
            languageChanged?()
            replyHandler(["preference": NativeLanguage.preference], nil)
        } else if action == "app_settings", body.count == 1, let readSettings {
            replyHandler(readSettings(), nil)
        } else if action == "set_open_at_login", body.count == 2,
                  let value = body["enabled"] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID(), let setOpenAtLogin {
            do { replyHandler(try setOpenAtLogin(value.boolValue), nil) }
            catch { replyHandler(nil, "login_setting_unavailable") }
        } else if action == "check_updates", body.count == 1, let checkUpdates {
            do { try checkUpdates(); replyHandler(["opened": true], nil) }
            catch { replyHandler(nil, "updates_unavailable") }
        } else if action == "update_status", body.count == 1, let readUpdateStatus {
            replyHandler(readUpdateStatus(), nil)
        } else if action == "perform_update", body.count == 1, let performUpdate {
            replyHandler(["requested": true], nil)
            // Updating can enter the same nested termination loop as Quit.
            RunLoop.main.perform(inModes: [.common]) { performUpdate() }
        } else if action == "dismiss_update", body.count == 1, let dismissUpdate {
            dismissUpdate(); replyHandler(["dismissed": true], nil)
        } else if action == "cancel_update", body.count == 1, let cancelUpdate {
            replyHandler(["requested": true], nil)
            RunLoop.main.perform(inModes: [.common]) { cancelUpdate() }
        } else if action == "quit_app", body.count == 1, let quitApp {
            replyHandler(["requested": true], nil)
            // terminateLater pumps a nested AppKit run loop. Enter outside a main-queue
            // block so RuntimeClient's MainActor reply can run while termination waits.
            // This retains the same idle-only application lifecycle as Cmd-Q.
            RunLoop.main.perform(inModes: [.common]) { quitApp() }
        } else if action == "reveal_folder", body.count == 2, let key = body["key"] as? String,
                  accountToken != nil, let url = folders[key] {
            guard FileManager.default.fileExists(atPath: url.path) else { replyHandler(nil, "folder_unavailable"); return }
            revealFolder(url)
            replyHandler(["opened": true], nil)
        } else if action == "open_external", body.count == 2, let value = body["url"] as? String,
                  value.utf8.count <= 8192, let url = URL(string: value), policy.isExternal(url) {
            external(url)
            replyHandler(["opened": true], nil)
        } else { replyHandler(nil, "invalid_request") }
    }

    private func notificationDestination(_ path: String) -> URL? {
        guard path == "/projects?panel=account" || path.range(of: "^/projects\\?open=[0-9A-HJKMNP-TV-Z]{26}$", options: .regularExpression) != nil else { return nil }
        return URL(string: path, relativeTo: policy.origin)?.absoluteURL
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let account = response.notification.request.content.userInfo["account"] as? String
        let path = response.notification.request.content.userInfo["path"] as? String
        Task { @MainActor [weak self] in
            defer { completionHandler() }
            guard let self, account == self.notificationAccount, let path, let url = self.notificationDestination(path) else { return }
            if path == "/projects?panel=account" { self.webView.load(URLRequest(url: url)) }
            else { self.open(destination: url.absoluteString) }
            self.webView.window?.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    // Only paths returned by the authenticated, native-bound Console can reach Finder.
    // The webpage supplies an opaque project ID, never a filesystem path.
    private func rememberFolders(request: String?, response: String?) {
        guard let input = request?.data(using: .utf8), let output = response?.data(using: .utf8),
              let command = (try? JSONSerialization.jsonObject(with: input)) as? [String: Any],
              command["method"] as? String == "GET",
              let data = (try? JSONSerialization.jsonObject(with: output)) as? [String: Any] else { return }
        func folder(_ value: Any?) -> URL? {
            guard let path = value as? String, path.hasPrefix("/"), path.utf8.count <= 4096, !path.contains("\0") else { return nil }
            return URL(fileURLWithPath: path, isDirectory: true).standardizedFileURL
        }
        if command["path"] as? String == "/bootstrap" {
            folders["projects"] = folder(data["default_projects_directory"])
        } else if command["path"] as? String == "/projects", let projects = data["projects"] as? [[String: Any]] {
            let root = folders["projects"]
            folders.removeAll()
            folders["projects"] = root
            for project in projects {
                if let id = project["project_id"] as? String, id.hasPrefix("prj_"), id.count <= 128 {
                    folders[id] = folder(project["workspace_path"])
                }
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if navigationAction.shouldPerformDownload {
            let trusted = navigationAction.sourceFrame.isMainFrame && policy.isProduct(navigationAction.sourceFrame.request.url)
            decisionHandler(.cancel)
            guard trusted && policy.isResultDownload(url) else { return }
            // Explicit WKDownload keeps a cross-origin attachment redirect in the download
            // lifecycle; HTML download navigation may turn it into a cancelled page load.
            webView.startDownload(using: navigationAction.request) { [weak self] download in
                guard let self else { download.cancel { _ in }; return }
                self.resultDownloads.insert(ObjectIdentifier(download))
                download.delegate = self
            }
            return
        }
        if navigationAction.targetFrame == nil {
            // The UI delegate owns popup handoff; do not open a link twice.
            let trusted = navigationAction.sourceFrame.isMainFrame && policy.isProduct(navigationAction.sourceFrame.request.url)
            decisionHandler(trusted && (policy.isProduct(url) || policy.isExternal(url)) ? .allow : .cancel)
            return
        }
        // Isolated preview frames have their own sandbox and no native authority.
        if navigationAction.targetFrame?.isMainFrame == false { decisionHandler(.allow); return }
        if policy.isProduct(url) { decisionHandler(.allow); return }
        if navigationAction.navigationType == .linkActivated && policy.isExternal(url) { external(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard navigationAction.sourceFrame.isMainFrame, policy.isProduct(navigationAction.sourceFrame.request.url),
              let url = navigationAction.request.url else { return nil }
        if policy.isProduct(url) { webView.load(URLRequest(url: url)) }
        else if policy.isExternal(url) { external(url) }
        return nil
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard frame.isMainFrame, policy.isProduct(frame.request.url), let window = webView.window else {
            completionHandler(nil); return
        }
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        guard navigationAction.sourceFrame.isMainFrame, policy.isProduct(navigationAction.sourceFrame.request.url),
              let url = navigationAction.request.url, policy.isResultDownload(url) else { download.cancel { _ in }; return }
        resultDownloads.insert(ObjectIdentifier(download))
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard resultDownloads.contains(ObjectIdentifier(download)), let url = response.url,
              (policy.isResultDownload(url) || (redirectedResultDownloads.contains(ObjectIdentifier(download)) && policy.isResultObjectDownload(url))),
              (response as? HTTPURLResponse)?.statusCode == 200 else {
            resultDownloads.remove(ObjectIdentifier(download)); redirectedResultDownloads.remove(ObjectIdentifier(download)); completionHandler(nil); return
        }
        let name = URL(fileURLWithPath: suggestedFilename).lastPathComponent
        if let chooseDownloadDestination { chooseDownloadDestination(name, completionHandler); return }
        guard let window = webView.window else { completionHandler(nil); return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.url : nil) }
    }

    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        let id = ObjectIdentifier(download)
        guard resultDownloads.contains(id), !redirectedResultDownloads.contains(id),
              let source = response.url, policy.isResultDownload(source),
              let destination = request.url, policy.isResultObjectDownload(destination),
              request.httpMethod == "GET" else { decisionHandler(.cancel); return }
        redirectedResultDownloads.insert(id)
        decisionHandler(.allow)
    }
    func downloadDidFinish(_ download: WKDownload) { resultDownloads.remove(ObjectIdentifier(download)); redirectedResultDownloads.remove(ObjectIdentifier(download)) }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        resultDownloads.remove(ObjectIdentifier(download))
        redirectedResultDownloads.remove(ObjectIdentifier(download))
        // A cancelled save is an ordinary user action. Never persist opaque resume data.
        if (error as NSError).code != NSURLErrorCancelled {
            let alert = NSAlert()
            alert.messageText = NativeLanguage.text("Download failed")
            alert.informativeText = NativeLanguage.text("Check the project connection and try again.")
            if let window = webView.window { alert.beginSheetModal(for: window) }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { onReady?() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { onFailure?("page_unavailable") }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { onFailure?("page_unavailable") }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { onFailure?("page_unavailable") }
}
