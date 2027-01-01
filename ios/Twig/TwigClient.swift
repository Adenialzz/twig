import Foundation

struct ServerError: LocalizedError {
    let status: Int
    let message: String
    var errorDescription: String? { message }
}

struct Outgoing: Encodable {
    let thread_id: String?
    let text: String
    var workspace, runtime: String?
    var model, effort, context_doc: String?
    var fast: Bool?
    var client_message_id = UUID().uuidString
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

final class TwigClient: Sendable {
    let origin: URL
    let session: URLSession

    init(address: String) throws {
        let input = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: input.contains("://") ? input : "http://" + input),
              let scheme = url.scheme, ["http", "https"].contains(scheme), let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.isEmpty || url.path == "/", let port = url.port ?? (scheme == "https" ? 443 : nil),
              (1...65535).contains(port),
              let base = URL(string: "\(scheme)://\(host)" + (port == (scheme == "https" ? 443 : 80) ? "" : ":\(port)")) else {
            throw ServerError(status: 0, message: "请输入 Mac 的局域网地址和端口。")
        }
        origin = base
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 35
        config.urlCache = nil
        session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    func post(_ path: String, _ data: Data, form: Bool = false, expected: Int = 200, library: String? = nil) async throws -> Data {
        var request = URLRequest(url: origin.appending(path: path))
        request.httpMethod = "POST"
        request.httpBody = data
        if let library { request.setValue(library, forHTTPHeaderField: "X-Wiki-Library") }
        request.setValue(origin.absoluteString, forHTTPHeaderField: "Origin")
        request.setValue("agent-wiki", forHTTPHeaderField: "X-Wiki-Request")
        request.setValue(form ? "application/x-www-form-urlencoded" : "application/json", forHTTPHeaderField: "Content-Type")
        let (body, response) = try await session.data(for: request)
        try check(response, body, expected: form ? 303 : expected)
        return body
    }

    func check(_ response: URLResponse, _ body: Data, expected: Int = 200) throws {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status != expected else { return }
        let detail = try? JSONDecoder().decode([String: String].self, from: body)
        let fallback = status == 401 ? "密码错误或登录已过期。" : "连接失败（HTTP \(status)）"
        throw ServerError(status: status, message: detail?["error"] ?? fallback)
    }

    func login(password: String, device: String = "Twig iOS") async throws {
        let value = password.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        let name = device.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        _ = try await post("login", Data("password=\(value)&device=\(name)".utf8), form: true)
    }

    func logout() async throws {
        _ = try await post("logout", Data(), form: true)
    }

    func models(_ runtime: String, refresh: Bool = false) async throws -> [ModelOption] {
        struct Catalog: Decodable { let models: [ModelOption] }
        let data: Data
        if refresh {
            data = try await post("api/agent/models/refresh", JSONEncoder().encode(["runtime": runtime]))
        } else {
            let url = origin.appending(path: "api/agent/models").appending(queryItems: [.init(name: "runtime", value: runtime)])
            let (body, response) = try await session.data(from: url)
            try check(response, body)
            data = body
        }
        return try JSONDecoder().decode(Catalog.self, from: data).models
    }

    func send(_ message: Outgoing) async throws -> String {
        let result = try await post("api/agent/send", JSONEncoder().encode(message))
        let receipt = try JSONDecoder().decode([String: String].self, from: result)
        guard let id = receipt["thread_id"], !id.isEmpty,
              message.thread_id == nil || message.thread_id == id else { throw URLError(.badServerResponse) }
        return id
    }

    func stop(thread: String, turn: String) async throws {
        _ = try await post("api/agent/stop", JSONEncoder().encode(["thread_id": thread, "turn_id": turn]))
    }

    func steer(thread: String, turn: String, text: String) async throws {
        _ = try await post("api/agent/queue", JSONEncoder().encode([
            "action": "steer", "thread_id": thread, "turn_id": turn, "text": text
        ]))
    }

    func answer(_ prompt: Prompt, turn: String, stream: String, answers: [String: String]) async throws {
        let data = try JSONSerialization.data(withJSONObject: [
            "thread_id": prompt.params.threadId, "turn_id": turn, "stream_id": stream,
            "request_id": prompt.id, "answers": answers
        ])
        _ = try await post("api/agent/answer", data)
    }

    private func endpoint(_ path: String, thread: String?, after: Int?, stream: String? = nil) -> URL {
        var query: [URLQueryItem] = []
        if let thread { query.append(.init(name: "thread_id", value: thread)) }
        if let after { query.append(.init(name: "after", value: String(after))) }
        if let stream { query.append(.init(name: "stream_id", value: stream)) }
        return origin.appending(path: "api/agent/" + path).appending(queryItems: query)
    }

    func state(_ thread: String?, after: Int? = nil) async throws -> Workbench {
        let (body, response) = try await session.data(from: endpoint("state", thread: thread, after: after))
        try check(response, body)
        let snapshot = try JSONDecoder().decode(Workbench.self, from: body)
        guard snapshot.thread?.id == thread else { throw URLError(.badServerResponse) }
        return snapshot
    }

    func subscribe(_ initial: Workbench, publish: @MainActor (Workbench) -> Void) async throws {
        var state = initial
        let url = endpoint("events", thread: state.thread?.id, after: state.revision, stream: state.stream_id)
        let (bytes, response) = try await session.bytes(from: url)
        defer { bytes.task.cancel() }
        try check(response, Data())
        var event = ""
        for try await line in bytes.lines {
            try Task.checkCancellation()
            if line.hasPrefix("event: ") { event = String(line.dropFirst(7)) }
            guard line.hasPrefix("data: ") else { continue }
            let data = Data(line.dropFirst(6).utf8)
            switch event {
            case "ping": continue
            case "state":
                let next = try JSONDecoder().decode(Workbench.self, from: data)
                guard next.stream_id == state.stream_id, next.revision > state.revision,
                      next.thread?.id == state.thread?.id else { return }
                state = next
            case "delta": try state.apply(JSONDecoder().decode(Delta.self, from: data))
            default: return
            }
            await publish(state)
        }
    }
}
