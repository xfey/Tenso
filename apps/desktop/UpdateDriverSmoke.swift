import Foundation
import Sparkle

@main struct UpdateDriverSmoke {
    @MainActor static func main() {
        let driver = UpdateDriver()
        var changes = 0, cancelled = 0, installed = 0, acknowledged = 0
        driver.onChange = { changes += 1 }
        driver.showUserInitiatedUpdateCheck { cancelled += 1 }
        precondition(driver.stage == .checking && driver.snapshot["visible"] as? Bool == true)
        driver.dismiss()
        precondition(cancelled == 0, "Closing the panel must not cancel the native operation")
        driver.present(); driver.cancel(); driver.cancel()
        precondition(cancelled == 1 && driver.stage == .none)
        driver.showDownloadInitiated { cancelled += 1 }
        driver.showDownloadDidReceiveData(ofLength: 10)
        precondition(driver.snapshot["progress"] == nil)
        driver.showDownloadDidReceiveExpectedContentLength(100)
        precondition(driver.snapshot["progress"] as? Int == 10)
        let before = changes
        driver.showDownloadDidReceiveData(ofLength: 0)
        precondition(changes == before, "Progress invalidations must be bounded")
        driver.showDownloadDidReceiveData(ofLength: 200)
        precondition(driver.snapshot["progress"] as? Int == 100)
        driver.showDownloadDidStartExtractingUpdate()
        driver.cancel()
        precondition(cancelled == 1 && driver.stage == .extracting)
        driver.showExtractionReceivedProgress(.nan)
        precondition(driver.snapshot["progress"] == nil)
        driver.showReady { choice in precondition(choice == .install); installed += 1 }
        precondition(driver.perform() && !driver.perform() && installed == 1)
        driver.setStage(.waiting)
        driver.showInstallingUpdate(withApplicationTerminated: false, retryTerminatingApplication: {})
        precondition(driver.stage == .waiting)
        driver.dismissUpdateInstallation()
        precondition(driver.stage == .waiting, "Background installer readiness survives the check cycle")
        driver.showUserInitiatedUpdateCheck {}
        driver.showUpdateNotFoundWithError(NSError(domain: "fixture", code: 0, userInfo: [SPUNoUpdateFoundReasonKey: SPUNoUpdateFoundReason.onLatestVersion.rawValue])) { acknowledged += 1 }
        driver.dismissUpdateInstallation()
        precondition(driver.stage == .current && driver.snapshot["visible"] as? Bool == true)
        driver.showUpdateNotFoundWithError(NSError(domain: "fixture", code: 0, userInfo: [SPUNoUpdateFoundReasonKey: SPUNoUpdateFoundReason.systemIsTooOld.rawValue])) { acknowledged += 1 }
        precondition(driver.stage == .unsupported)
        driver.showUpdaterError(URLError(.networkConnectionLost)) { acknowledged += 1 }
        driver.dismissUpdateInstallation()
        precondition(driver.stage == .error && acknowledged == 3)
        precondition(!driver.perform())
        print("Update driver: cancellation, progress, single-use actions and terminal states passed")
    }
}
