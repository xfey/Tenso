import Foundation

struct RuntimeReply: Decodable {
    let id: Int
    let status: String
    let reason: String?
    let open_url: String?
    let running_projects: Int?
    let restore_failed: Int?
    var stage: String? = nil
    var busy_project_ids: [String]? = nil
}

@MainActor final class RuntimeClient {
    private var process: Process?
    private var input: FileHandle?
    private var buffer = Data()
    private var nextID = 0
    private var callbacks: [Int: (RuntimeReply) -> Void] = [:]
    var onFailure: (() -> Void)?
    var onProgress: ((String) -> Void)?

    func start() throws {
        if process?.isRunning == true { return }
        let resources = Bundle.main.resourceURL!
        let child = Process()
        child.executableURL = resources.appendingPathComponent("runtime/bin/node")
        child.arguments = [resources.appendingPathComponent("host/dist/server-shell/cli/cli.js").path, "internal", "desktop-runtime"]
        child.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        child.environment = [
            "HOME": home, "USER": NSUserName(), "LOGNAME": NSUserName(),
            "LANG": "en_US.UTF-8", "TMPDIR": NSTemporaryDirectory(),
            "PATH": resources.appendingPathComponent("runtime/bin").path + ":" + resources.appendingPathComponent("git/bin").path + ":/usr/bin:/bin:/usr/sbin:/sbin"
        ]
        // Isolated development smoke never imports a production Home or Relay override by accident.
        if Bundle.main.object(forInfoDictionaryKey: "TensoDevelopmentBuild") as? Bool == true,
           let testHome = ProcessInfo.processInfo.environment["TENSO_DESKTOP_TEST_HOME"], testHome.hasPrefix("/") {
            child.environment?["TUTTI_HOME"] = testHome
            if let origin = WebPolicy.developmentOrigin(ProcessInfo.processInfo.environment["TENSO_DESKTOP_TEST_WEB_ORIGIN"]) {
                child.environment?["TUTTI_RELAY_URL"] = origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            }
        }
        let stdinPipe = Pipe(), stdoutPipe = Pipe()
        child.standardInput = stdinPipe
        child.standardOutput = stdoutPipe
        child.standardError = FileHandle.nullDevice
        stdoutPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            Task { @MainActor [weak self] in self?.receive(data) }
        }
        child.terminationHandler = { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.input = nil
                let pending = self.callbacks
                self.callbacks.removeAll()
                for (id, callback) in pending { callback(RuntimeReply(id: id, status: "error", reason: "service_unavailable", open_url: nil, running_projects: nil, restore_failed: nil)) }
                self.onFailure?()
            }
        }
        try child.run()
        process = child
        input = stdinPipe.fileHandleForWriting
    }

    func send(_ action: String, url: String? = nil, completion: @escaping (RuntimeReply) -> Void) {
        nextID += 1
        let id = nextID
        do {
            try start()
            var message: [String: Any] = ["id": id, "action": action]
            if let url { message["url"] = url }
            var data = try JSONSerialization.data(withJSONObject: message)
            data.append(10)
            callbacks[id] = completion
            try input?.write(contentsOf: data)
            DispatchQueue.main.asyncAfter(deadline: .now() + 330) { [weak self] in
                guard let callback = self?.callbacks.removeValue(forKey: id) else { return }
                callback(RuntimeReply(id: id, status: "error", reason: "service_timeout", open_url: nil, running_projects: nil, restore_failed: nil))
            }
        } catch {
            callbacks.removeValue(forKey: id)
            completion(RuntimeReply(id: id, status: "error", reason: "runtime_unavailable", open_url: nil, running_projects: nil, restore_failed: nil))
        }
    }

    private func receive(_ data: Data) {
        guard !data.isEmpty else { return }
        buffer.append(data)
        guard buffer.count <= 65536 else { process?.terminate(); return }
        while let newline = buffer.firstIndex(of: 10) {
            let line = buffer.prefix(upTo: newline)
            buffer.removeSubrange(...newline)
            if let reply = try? JSONDecoder().decode(RuntimeReply.self, from: line) {
                if reply.status == "progress" {
                    if callbacks[reply.id] != nil, let stage = reply.stage { onProgress?(stage) }
                } else {
                    callbacks.removeValue(forKey: reply.id)?(reply)
                }
            }
        }
    }

    func close() { input?.closeFile(); input = nil }
}
