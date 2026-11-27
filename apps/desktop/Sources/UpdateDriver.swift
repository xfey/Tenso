import Foundation
import Sparkle

/// Sparkle owns downloads, verification and installation. The product WebView only
/// reads this presentation snapshot and invokes fixed, parameter-free actions.
@MainActor final class UpdateDriver: NSObject, SPUUserDriver {
    enum Stage: String { case none, checking, current, available, downloading, extracting, ready, waiting, installing, error, unsupported }
    var onChange: (() -> Void)?
    var onFocus: (() -> Void)?
    private(set) var stage: Stage = .none
    private var visible = false
    private var version: String?
    private var progress: Int?
    private var expected: UInt64 = 0
    private var received: UInt64 = 0
    private var cancellation: (() -> Void)?
    private var choice: ((SPUUserUpdateChoice) -> Void)?

    var snapshot: [String: Any] {
        var result: [String: Any] = ["stage": stage.rawValue, "visible": visible, "can_cancel": cancellation != nil]
        if let version { result["version"] = version }
        if let progress { result["progress"] = progress }
        return result
    }
    func setStage(_ next: Stage, version: String? = nil) {
        if let version { self.version = String(version.prefix(80)) }
        if next != stage { progress = nil }
        stage = next
        onChange?()
    }
    func present() { visible = true; onChange?(); onFocus?() }
    func dismiss() { visible = false; onChange?() }
    func cancel() {
        guard let cancel = cancellation else { return }
        cancellation = nil; choice = nil
        visible = false; setStage(.none)
        cancel()
    }
    @discardableResult func perform() -> Bool {
        guard let reply = choice, stage == .available || stage == .ready else { return false }
        choice = nil
        setStage(stage == .ready ? .installing : .downloading)
        reply(.install)
        return true
    }
    private func updateProgress(_ fraction: Double?) {
        let next = fraction.flatMap { $0.isFinite ? Int(min(1, max(0, $0)) * 100) : nil }
        if next != progress { progress = next; onChange?() }
    }
    func show(_ request: SPUUpdatePermissionRequest, reply: @escaping (SUUpdatePermissionResponse) -> Void) {
        reply(SUUpdatePermissionResponse(automaticUpdateChecks: true, automaticUpdateDownloading: true, sendSystemProfile: false))
    }
    func showUserInitiatedUpdateCheck(cancellation: @escaping () -> Void) {
        self.cancellation = cancellation; choice = nil; version = nil
        setStage(.checking); present()
    }
    func showUpdateFound(with appcastItem: SUAppcastItem, state: SPUUserUpdateState, reply: @escaping (SPUUserUpdateChoice) -> Void) {
        cancellation = nil
        if appcastItem.isInformationOnlyUpdate {
            choice = nil; setStage(.unsupported, version: appcastItem.displayVersionString)
            if state.userInitiated { present() }
            reply(.dismiss)
            return
        }
        choice = reply
        setStage(state.stage == .notDownloaded ? .available : .ready, version: appcastItem.displayVersionString)
        if state.userInitiated { present() }
    }
    func showUpdateReleaseNotes(with downloadData: SPUDownloadData) {}
    func showUpdateReleaseNotesFailedToDownloadWithError(_ error: Error) {}
    func showUpdateNotFoundWithError(_ error: Error, acknowledgement: @escaping () -> Void) {
        cancellation = nil; choice = nil
        let reason = ((error as NSError).userInfo[SPUNoUpdateFoundReasonKey] as? NSNumber)?.int32Value ?? 0
        let current = reason == SPUNoUpdateFoundReason.onLatestVersion.rawValue || reason == SPUNoUpdateFoundReason.onNewerThanLatestVersion.rawValue
        setStage(current ? .current : .unsupported)
        acknowledgement()
    }
    func showUpdaterError(_ error: Error, acknowledgement: @escaping () -> Void) {
        cancellation = nil; choice = nil; setStage(.error)
        acknowledgement()
    }
    func showDownloadInitiated(cancellation: @escaping () -> Void) {
        self.cancellation = cancellation; choice = nil; expected = 0; received = 0
        setStage(.downloading)
    }
    func showDownloadDidReceiveExpectedContentLength(_ expectedContentLength: UInt64) {
        expected = expectedContentLength
        updateProgress(expected > 0 ? Double(received) / Double(expected) : nil)
    }
    func showDownloadDidReceiveData(ofLength length: UInt64) {
        received = received > UInt64.max - length ? UInt64.max : received + length
        updateProgress(expected > 0 ? Double(received) / Double(expected) : nil)
    }
    func showDownloadDidStartExtractingUpdate() { cancellation = nil; setStage(.extracting) }
    func showExtractionReceivedProgress(_ progress: Double) { updateProgress(progress) }
    func showReady(toInstallAndRelaunch reply: @escaping (SPUUserUpdateChoice) -> Void) {
        cancellation = nil; choice = reply; setStage(.ready)
    }
    func showInstallingUpdate(withApplicationTerminated applicationTerminated: Bool, retryTerminatingApplication: @escaping () -> Void) {
        cancellation = nil; choice = nil
        if stage != .waiting { setStage(.installing) }
    }
    func showUpdateInstalledAndRelaunched(_ relaunched: Bool, acknowledgement: @escaping () -> Void) {
        setStage(.current); acknowledgement()
    }
    func dismissUpdateInstallation() {
        cancellation = nil; choice = nil
        // Completion/error copy stays visible until the user closes it. Sparkle can
        // also end its background cycle while the verified installer waits for quit.
        if ![.current, .error, .unsupported, .ready, .waiting, .installing].contains(stage) { setStage(.none) }
        else { onChange?() }
    }
    func showUpdateInFocus() { present() }
}
