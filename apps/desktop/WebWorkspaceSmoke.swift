import AppKit
import WebKit
import Darwin

// Exercise AppKit's deferred termination, not only delivery to a stub callback.
@MainActor final class WebWorkspaceQuitProbe: NSObject, NSApplicationDelegate {
    private(set) var requests = 0
    private(set) var cancelled = false

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        requests += 1
        let shouldStop = requests == 2
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 50_000_000)
            if !shouldStop { cancelled = true }
            sender.reply(toApplicationShouldTerminate: shouldStop)
        }
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        precondition(requests == 2 && cancelled)
        print("Native quit lifecycle passed: deferred busy cancellation, then idle termination through the WebKit action.")
    }
}

@main struct WebWorkspaceSmoke {
    @MainActor static func main() {
        setbuf(stdout, nil)
        let savedLanguage = NativeLanguage.preference
        precondition(NativeLanguage.set("zh-Hans"))
        precondition(NativeLanguage.text("Open Tenso") == "打开 Tenso")
        precondition(!NativeLanguage.set("invalid"))
        precondition(NativeLanguage.preference == "zh-Hans")
        precondition(NativeLanguage.set(savedLanguage))
        let app = NSApplication.shared
        let quitProbe = WebWorkspaceQuitProbe()
        app.setActivationPolicy(CommandLine.arguments.contains("--drag") ? .regular : .accessory)
        let origin = URL(string: CommandLine.arguments[1])!
        let foreign = URL(string: CommandLine.arguments[2])!
        let policy = WebPolicy(origin: origin)
        precondition(policy.isProduct(origin))
        precondition(policy.projectNavigation(origin.absoluteString + "/projects?create=1") != nil)
        precondition(policy.projectNavigation(foreign.absoluteString + "/projects?create=1") == nil)
        precondition(policy.projectNavigation(origin.absoluteString + "/projects?open=x&open=y") == nil)
        precondition(policy.projectNavigation(origin.absoluteString + "/projects?token=secret") == nil)
        precondition(policy.projectNavigation(origin.absoluteString + "/projects#access_token=secret") == nil)
        precondition(policy.projectNavigation("http://127.0.0.1:4399/console#access_token=secret") == nil)
        let resultObject = "https://" + String(repeating:"a",count:32) + ".r2.cloudflarestorage.com/bucket/result-downloads/v1/relay_project_TEST/" + String(repeating:"b",count:40) + "-21?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=" + String(repeating:"c",count:64) + "&X-Amz-Expires=300&response-content-disposition=attachment%3B%20filename%3Dx"
        precondition(policy.isResultObjectDownload(URL(string:resultObject)!))
        precondition(!policy.isResultObjectDownload(URL(string:resultObject.replacingOccurrences(of:"https:",with:"http:"))!))
        precondition(!policy.isResultObjectDownload(URL(string:resultObject.replacingOccurrences(of:"/result-downloads/",with:"/uploads/"))!))
        precondition(!policy.isResultObjectDownload(URL(string:resultObject.replacingOccurrences(of:"Expires=300",with:"Expires=86400"))!))
        precondition(!policy.isResultDownload(URL(string:resultObject)!))

        precondition(!policy.isProduct(foreign))
        precondition(!WebPolicy().isProduct(URL(string: "https://tenso.work.evil.test")))
        precondition(!WebPolicy().isProduct(URL(string: "https://user@tenso.work")))
        precondition(!WebPolicy().isExternal(URL(string: "file:///etc/passwd")!))
        precondition(!WebPolicy.isConsoleEntry(URL(string: "http://127.0.0.1:4321/console#access_token=x&extra=y")!))
        var entries = 0
        var opened: [URL] = []
        let workspace = WebWorkspace(policy: policy, dataStore: .nonPersistent(), consoleEntry: { callback in
            entries += 1
            callback(foreign.absoluteString + "/console#access_token=fixture")
        }, external: { opened.append($0) })
        var login = false
        var settingsChanges = 0
        var updateChecks = 0
        var updateRequests = 0
        var updateDismissals = 0
        var updateCancellations = 0
        var updateStage = "none"
        var quitRequests = 0
        var revealed: [URL] = []
        let settings: () -> [String: Any] = { ["version": "fixture", "build": "1", "open_at_login": login, "login_approval_required": false, "can_check_updates": true] }
        workspace.readSettings = settings
        workspace.setOpenAtLogin = { enabled in login = enabled; settingsChanges += 1; return settings() }
        workspace.checkUpdates = { updateChecks += 1 }
        workspace.readUpdateStatus = { ["stage": updateStage] }
        workspace.performUpdate = { updateRequests += 1 }
        workspace.dismissUpdate = { updateDismissals += 1 }
        workspace.cancelUpdate = { updateCancellations += 1 }
        workspace.quitApp = { quitRequests += 1 }
        workspace.revealFolder = { revealed.append($0) }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1024, height: 768), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = workspace.webView
        window.makeKeyAndOrderFront(nil)
        var tested = false
        workspace.onFailure = { code in print("Native WebView failed: \(code)"); exit(1) }
        workspace.onReady = {
            guard !tested else { return }
            tested = true
            Task { @MainActor in
                do {
                    let view = workspace.webView
                    let call: (String) async throws -> Any? = { source in
                        try await view.callAsyncJavaScript(source, arguments: [:], in: nil, contentWorld: .page)
                    }
                    if CommandLine.arguments.contains("--secure-loopback") {
                        let reachable = try await call("""
                            const entry = await tensoDesktop.request({action:'console_entry'});
                            const result = await tensoDesktop.request({action:'console_request',path:'/request',port:Number(new URL(entry.access_url).port),body:'{}'});
                            return result.status === 200 && JSON.parse(result.body).probe === true;
                            """)
                        precondition(reachable as? Bool == true)
                        let rejected = try await call("try { await tensoDesktop.request({action:'console_request',path:'/../../health'}); return false; } catch { return true; }")
                        precondition(rejected as? Bool == true)
                        print("Native WKWebView passed: HTTPS product to fixed HTTP Console transport, arbitrary path denied.")
                        exit(0)
                    }
                    if CommandLine.arguments.contains("--drag") {
                        NSApp.activate(ignoringOtherApps: true)
                        window.setFrameOrigin(NSPoint(x: 120, y: 140))
                        window.makeKeyAndOrderFront(nil)
                        _ = try await call("document.body.style.margin='0'; document.body.style.height='100vh'; document.body.onmousedown=()=>tensoDesktop.request({action:'drag_window'}); return true;")
                        try await Task.sleep(nanoseconds: 200_000_000)
                        guard window.isKeyWindow else { print("Native drag could not acquire the foreground window."); exit(2) }
                        let before = window.frame.origin
                        let savedPointer = NSEvent.mouseLocation
                        let screenHeight = NSScreen.screens[0].frame.height
                        let start = CGPoint(x: before.x + 400, y: screenHeight - before.y - 400)
                        DispatchQueue.global().async {
                            CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: .left)?.post(tap: .cghidEventTap)
                            usleep(100_000)
                            CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left)?.post(tap: .cghidEventTap)
                            usleep(100_000)
                            for offset in 1...5 {
                                CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: CGPoint(x: start.x + Double(offset * 12), y: start.y + Double(offset * 6)), mouseButton: .left)?.post(tap: .cghidEventTap)
                                usleep(50_000)
                            }
                            CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: CGPoint(x: start.x + 60, y: start.y + 30), mouseButton: .left)?.post(tap: .cghidEventTap)
                            CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: savedPointer.x, y: screenHeight - savedPointer.y), mouseButton: .left)?.post(tap: .cghidEventTap)
                        }
                        try await Task.sleep(nanoseconds: 1_200_000_000)
                        precondition(abs(window.frame.origin.x - before.x) >= 40)
                        print("Native window drag passed: trusted WebView press moved the isolated window.")
                        exit(0)
                    }
                    let valid = try await call("const result = await tensoDesktop.request({action:'console_entry'}); return result.access_url.includes('access_token=fixture');")
                    precondition(valid as? Bool == true && entries == 1)
                    let rejected = try await call("try { await tensoDesktop.request({action:'shell',command:'anything'}); return false; } catch { return true; }")
                    precondition(rejected as? Bool == true)
                    let dragRejected = try await call("try { await tensoDesktop.request({action:'drag_window'}); return false; } catch { return true; }")
                    precondition(dragRejected as? Bool == true)
                    let fileRejected = try await call("try { await tensoDesktop.request({action:'open_external',url:'file:///etc/passwd'}); return false; } catch { return true; }")
                    precondition(fileRejected as? Bool == true && opened.isEmpty)
                    _ = try await call("await tensoDesktop.request({action:'open_external',url:'https://how.tenso.work'}); return true;")
                    precondition(opened.count == 1)
                    let priorLanguage = NativeLanguage.preference
                    let language = try await call("return (await tensoDesktop.request({action:'set_language',preference:'zh-Hans'})).preference;")
                    precondition(language as? String == "zh-Hans" && NativeLanguage.preference == "zh-Hans")
                    let invalidLanguage = try await call("try { await tensoDesktop.request({action:'set_language',preference:'arbitrary'}); return false; } catch { return true; }")
                    precondition(invalidLanguage as? Bool == true && NativeLanguage.preference == "zh-Hans")
                    _ = NativeLanguage.set(priorLanguage)
                    let destination = FileManager.default.temporaryDirectory.appendingPathComponent("tenso-result-" + UUID().uuidString + ".txt")
                    defer { try? FileManager.default.removeItem(at: destination) }
                    var savePanels = 0
                    workspace.chooseDownloadDestination = { name, completion in
                        precondition(name == (CommandLine.arguments.contains("--r2-download") ? "报告.txt" : "report.txt"))
                        savePanels += 1
                        completion(destination)
                    }
                    let downloadPath = CommandLine.arguments.contains("--r2-download") ? "projects/relay_prj_fixture/host/api/v1/artifacts/results/download/file" : "projects/relay_prj_fixture/host/api/v1/artifacts/results/file"
                    let downloadURL = origin.appendingPathComponent(downloadPath).absoluteString + "?result_id=run_result_fixture&path=outputs/report.txt"
                    precondition(policy.isResultDownload(URL(string: downloadURL)!))
                    precondition(!policy.isResultDownload(origin.appendingPathComponent("api/v1/other")))
                    _ = try await view.callAsyncJavaScript("const a = document.createElement('a'); a.href=url; a.download='report.txt'; document.body.append(a); a.click(); a.remove(); return true;", arguments: ["url": downloadURL], in: nil, contentWorld: .page)
                    for _ in 0..<100 {
                        if (try? String(contentsOf: destination, encoding: .utf8)) == "Completed checkpoint\n" { break }
                        try await Task.sleep(nanoseconds: 50_000_000)
                    }
                    precondition(savePanels == 1)
                    precondition((try? String(contentsOf: destination, encoding: .utf8)) == "Completed checkpoint\n")
                    workspace.chooseDownloadDestination = nil
                    let appSettings = try await call("return (await tensoDesktop.request({action:'app_settings'})).open_at_login === false;")
                    let notificationBoundary = try await call("""
                        const account='relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV';
                        await tensoDesktop.request({action:'notification_account',account});
                        for (const patch of [{path:'https://foreign.test/'},{account:'relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAW'},{path:'/projects?open=../../etc/passwd'}]) {
                          try { await tensoDesktop.request({action:'show_notification',account,id:'fixture',title:'Fixture',body:'Fixture',path:'/projects?panel=account',...patch}); return false; } catch {}
                        }
                        await tensoDesktop.request({action:'notification_account',account:''});
                        return true;
                        """)
                    precondition(notificationBoundary as? Bool == true)
                    precondition(appSettings as? Bool == true)
                    _ = try await call("await tensoDesktop.request({action:'set_open_at_login',enabled:true}); await tensoDesktop.request({action:'check_updates'}); return true;")
                    precondition(login && settingsChanges == 1 && updateChecks == 1)
                    let updateInitial = try await call("return tensoDesktop.capabilities.includes('app_updates') && (await tensoDesktop.request({action:'update_status'})).stage === 'none';")
                    precondition(updateInitial as? Bool == true)
                    _ = try await call("window.updateInvalidations = 0; window.addEventListener('tenso-update-status-changed', () => window.updateInvalidations++); return true;")
                    updateStage = "ready"
                    workspace.notifyUpdateChanged()
                    let updateReady = try await call("return window.updateInvalidations === 1 && (await tensoDesktop.request({action:'update_status'})).stage === 'ready';")
                    precondition(updateReady as? Bool == true)
                    let badUpdate = try await call("try { await tensoDesktop.request({action:'perform_update',url:'https://other.test/app.zip'}); return false; } catch { return true; }")
                    let badRead = try await call("try { await tensoDesktop.request({action:'update_status',force:true}); return false; } catch { return true; }")
                    precondition(badUpdate as? Bool == true && badRead as? Bool == true && updateRequests == 0)
                    let updateRequested = try await call("return (await tensoDesktop.request({action:'perform_update'})).requested === true;")
                    precondition(updateRequested as? Bool == true && updateRequests == 1)
                    let updateControls = try await call("return tensoDesktop.capabilities.includes('app_update_ui') && (await tensoDesktop.request({action:'dismiss_update'})).dismissed && (await tensoDesktop.request({action:'cancel_update'})).requested;")
                    precondition(updateControls as? Bool == true && updateDismissals == 1 && updateCancellations == 1)
                    let badCancel = try await call("try { await tensoDesktop.request({action:'cancel_update',force:true}); return false; } catch { return true; }")
                    precondition(badCancel as? Bool == true && updateCancellations == 1)
                    let quitRequested = try await call("return (await tensoDesktop.request({action:'quit_app'})).requested === true && tensoDesktop.capabilities.includes('quit_app');")
                    let invalidQuit = try await call("try { await tensoDesktop.request({action:'quit_app',force:true}); return false; } catch { return true; }")
                    precondition(quitRequested as? Bool == true && invalidQuit as? Bool == true && quitRequests == 1)
                    let invalidSetting = try await call("try { await tensoDesktop.request({action:'set_open_at_login',enabled:1}); return false; } catch { return true; }")
                    precondition(invalidSetting as? Bool == true && settingsChanges == 1)
                    let folders = try await call("""
                        const port = Number(new URL((await tensoDesktop.request({action:'console_entry'})).access_url).port);
                        const token = 'a'.repeat(43);
                        const request = (path, body) => tensoDesktop.request({action:'console_request',port,token,path,...(body ? {body:JSON.stringify(body)} : {})});
                        await request('/account/complete');
                        await request('/request', {method:'GET',path:'/bootstrap'});
                        await request('/request', {method:'GET',path:'/projects'});
                        await tensoDesktop.request({action:'reveal_folder',key:'projects'});
                        await tensoDesktop.request({action:'reveal_folder',key:'prj_fixture'});
                        try { await tensoDesktop.request({action:'reveal_folder',key:'/etc'}); return false; } catch {}
                        await request('/disconnect');
                        try { await tensoDesktop.request({action:'reveal_folder',key:'prj_fixture'}); return false; } catch {}
                        return true;
                        """)
                    precondition(folders as? Bool == true && revealed.count == 2)
                    let denied = try await view.callAsyncJavaScript("""
                        return await new Promise(resolve => {
                          const timeout = setTimeout(() => resolve(false), 5000);
                          window.addEventListener('message', event => {
                            if (event.origin === foreign && event.data === 'native-denied') { clearTimeout(timeout); resolve(true); }
                          });
                          const frame = document.createElement('iframe'); frame.src = foreign; document.body.append(frame);
                        });
                        """, arguments: ["foreign": foreign.absoluteString], in: nil, contentWorld: .page)
                    precondition(denied as? Bool == true && entries == 2 && settingsChanges == 1 && revealed.count == 2 && quitRequests == 1)
                    _ = try await call("window.retainedDraft = 'kept'; return true;")
                    let menu = NSMenu()
                    let applicationMenu = NSMenuItem()
                    applicationMenu.submenu = NSMenu()
                    menu.addItem(applicationMenu)
                    menu.addItem(WindowMenu.make())
                    app.mainMenu = menu
                    app.activate(ignoringOtherApps: true)
                    window.makeKeyAndOrderFront(nil)
                    window.makeFirstResponder(view)
                    _ = try await call("const input = document.createElement('textarea'); document.body.append(input); input.focus(); input.value = 'unsent draft'; return true;")
                    guard let closeKey = NSEvent.keyEvent(with: .keyDown, location: .zero,
                        modifierFlags: .command, timestamp: ProcessInfo.processInfo.systemUptime,
                        windowNumber: window.windowNumber, context: nil, characters: "w",
                        charactersIgnoringModifiers: "w", isARepeat: false, keyCode: 13) else {
                        fatalError("Unable to create close-window shortcut")
                    }
                    precondition(menu.performKeyEquivalent(with: closeKey))
                    precondition(!window.isVisible && quitRequests == 1)
                    window.makeKeyAndOrderFront(nil)
                    workspace.open()
                    let retained = try await call("return window.retainedDraft === 'kept' && document.querySelector('textarea')?.value === 'unsent draft';")
                    precondition(retained as? Bool == true)
                    workspace.open(destination: origin.absoluteString + "/projects?create=1")
                    for _ in 0..<100 {
                        if workspace.webView.url?.query == "create=1", !workspace.webView.isLoading { break }
                        try await Task.sleep(nanoseconds: 50_000_000)
                    }
                    precondition(workspace.webView.url?.query == "create=1")
                    workspace.open(destination: foreign.absoluteString + "/projects?create=1")
                    precondition(policy.isProduct(workspace.webView.url))
                    print("Native WKWebView passed: main-frame entry, foreign-frame denial, fixed actions, external URL policy, Cmd-W closes without quitting and retains focused input on reopen.")
                    if CommandLine.arguments.contains("--quit") {
                        app.delegate = quitProbe
                        workspace.quitApp = { app.terminate(nil) }
                        _ = try await call("return (await tensoDesktop.request({action:'quit_app'})).requested;")
                        for _ in 0..<100 {
                            if quitProbe.cancelled { break }
                            try await Task.sleep(nanoseconds: 20_000_000)
                        }
                        precondition(quitProbe.cancelled && quitProbe.requests == 1)
                        _ = try await call("return (await tensoDesktop.request({action:'quit_app'})).requested;")
                        return
                    }
                    exit(0)
                } catch { print("Native WKWebView smoke failed"); exit(1) }
            }
        }
        workspace.open()
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { print("Native WKWebView smoke timed out"); exit(1) }
        app.run()
        withExtendedLifetime(workspace) {}
        withExtendedLifetime(quitProbe) {}
    }
}
