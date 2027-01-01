import Foundation
import Observation

@MainActor @Observable
final class Workspace {
    var lastOrigin: URL?
    var client: TwigClient?
    var snapshot: Workbench?
    var selectedID: String?
    var warning: String?
    var drafts: [String: String] = [:]
    var pending: [String: Outgoing] = [:]
    var sending = Set<String>()
    var failures: [String: String] = [:]
    var attachments: [String: Article] = [:]
    var choices: [String: Generation] = [:]
    var project = "Wiki" {
        didSet { if project != "Wiki" { attachments[""] = nil } }
    }
    var runtime = "codex" {
        didSet { if runtime != oldValue { choices[""] = nil } }
    }
    var refresh = 0
    var operating = Set<String>()
    var operationErrors: [String: String] = [:]

    func perform(in id: String, action: (TwigClient) async throws -> Void) async {
        guard let client, operating.insert(id).inserted else { return }
        defer { operating.remove(id) }
        operationErrors[id] = nil
        do {
            try await action(client)
        } catch {
            operationErrors[id] = error.localizedDescription
            refresh += 1
        }
    }

    func watch(_ api: TwigClient, thread: String?) async {
        var pollUntil = Date.distantPast
        var after: Int?
        while !Task.isCancelled {
            do {
                let state = try await api.state(thread, after: after)
                try Task.checkCancellation()
                guard client === api, selectedID == thread else { return }
                snapshot = state
                warning = nil
                if Date() < pollUntil {
                    after = state.revision
                    continue
                }
                after = nil
                do {
                    try await api.subscribe(state) { next in
                        if !Task.isCancelled, self.client === api, self.selectedID == thread {
                            self.snapshot = next
                        }
                    }
                } catch is CancellationError { return }
                catch { /* 断流时先重取完整快照，再短暂切换到长轮询。 */ }
                pollUntil = Date().addingTimeInterval(30)
            } catch {
                guard !Task.isCancelled, client === api, selectedID == thread else { return }
                warning = error.localizedDescription
                if let error = error as? ServerError {
                    if error.status == 401 {
                        lastOrigin = api.origin
                        client = nil
                        snapshot = nil
                        return
                    }
                    if error.status == 404 { selectedID = nil; return }
                }
                after = nil
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    func send(in id: String) async {
        guard let client, !sending.contains(id) else { return }
        let text = drafts[id, default: ""].trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        let choice = choices[id]
        let message = pending[id] ?? Outgoing(
            thread_id: id.isEmpty ? nil : id, text: text,
            workspace: id.isEmpty ? project : nil, runtime: id.isEmpty ? runtime : nil,
            model: choice?.model, effort: choice?.effort, context_doc: attachments[id]?.id, fast: choice?.fast)
        pending[id] = message
        sending.insert(id)
        failures[id] = nil
        defer { sending.remove(id) }
        do {
            let thread = try await client.send(message)
            drafts[id] = nil
            attachments[id] = nil
            choices[id] = nil
            pending[id] = nil
            if id.isEmpty && selectedID == nil {
                selectedID = thread
            }
        } catch {
            failures[id] = error.localizedDescription
            if let failure = error as? ServerError, (400..<500).contains(failure.status), failure.status != 401 {
                pending[id] = nil
            }
            refresh += 1
        }
    }
}
