import Foundation

struct Session: Decodable, Identifiable {
    let id, title, workspace, state: String
    let archived, unread: Bool?
    let error, runtime, turn_id: String?
    let model, effort, service_tier: String?
    var updated_at: Double

    var canSteer: Bool { runtime == "codex" && state == "running" && turn_id != nil }

    var status: String {
        ["running": "运行中", "waiting": "等待回答", "verifying": "检查中",
         "failed": "失败", "completed": "已完成", "interrupted": "已中断"][state] ?? state
    }
}

struct Prompt: Decodable, Identifiable {
    struct Question: Decodable, Identifiable {
        struct Option: Decodable { let label: String; let description: String? }
        let id, question: String
        let isSecret: Bool?
        let options: [Option]?
    }
    struct Params: Decodable {
        let threadId: String
        let turnId: String?
        let questions: [Question]?
    }
    let id, method: String
    let params: Params

    enum CodingKeys: CodingKey { case id, method, params }
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        if let number = try? fields.decode(Int.self, forKey: .id) {
            id = String(number)
        } else {
            id = try fields.decode(String.self, forKey: .id)
        }
        method = try fields.decode(String.self, forKey: .method)
        params = try fields.decode(Params.self, forKey: .params)
    }
}

struct Message: Decodable, Identifiable {
    struct Change: Decodable { let path: String; let diff: String? }
    let changes: [Change]?
    struct Part: Decodable { let text: String? }
    let id, type: String
    let content: [Part]?
    let command, tool, query: String?
    var text, aggregatedOutput: String?

    var body: String {
        switch type {
        case "userMessage": return content?.compactMap(\.text).joined(separator: "\n") ?? ""
        case "commandExecution": return [command, aggregatedOutput].compactMap { $0 }.joined(separator: "\n")
        case "mcpToolCall": return tool ?? "调用工具"
        case "webSearch": return query ?? "搜索网页"
        case "fileChange": return "修改文件"
        default: return text ?? ""
        }
    }
}

struct Turn: Decodable, Identifiable {
    let id: String
    var items: [Message]
}

struct Conversation: Decodable {
    let id: String
    var turns: [Turn]
}

struct Delta: Decodable {
    struct Append: Decodable {
        let thread_id, turn, item, field, text: String
    }
    let base, revision: Int
    let updated: [String: Double]
    let appends: [Append]
}

struct Workbench: Decodable {
    let stream_id: String
    let model, effort, service_tier: String?
    let cli_defaults: [String: Generation]?
    let model_versions: [String: Int]?
    var revision: Int
    var sessions: [Session]
    var thread: Conversation?
    let active: [String]
    let workspaces, installed: [String]
    let requests: [Prompt]

    var waiting: [Session] { sessions.filter { $0.state == "waiting" } }

    func generation(_ runtime: String, session: Session? = nil) -> Generation {
        let defaults = cli_defaults?[runtime]
        let codex = runtime == "codex"
        let tier = session?.service_tier ?? service_tier
        return Generation(model: session?.model ?? (codex ? model : defaults?.model),
                          effort: session?.effort ?? (codex ? effort : defaults?.effort),
                          fast: codex ? ["priority", "fast"].contains(tier ?? "") : nil)
    }
    var running: [Session] { sessions.filter { $0.state != "waiting" && active.contains($0.id) } }
    var recent: [Session] {
        Array(sessions.lazy.filter { $0.archived != true && ["completed", "failed", "interrupted"].contains($0.state) }.prefix(8))
    }

    mutating func apply(_ delta: Delta) throws {
        guard delta.base == revision, delta.revision > revision else { throw URLError(.badServerResponse) }
        for op in delta.appends {
            guard thread?.id == op.thread_id,
                  let t = thread?.turns.firstIndex(where: { $0.id == op.turn }),
                  let i = thread?.turns[t].items.firstIndex(where: { $0.id == op.item }),
                  let message = thread?.turns[t].items[i] else { throw URLError(.badServerResponse) }
            switch (message.type, op.field) {
            case ("agentMessage", "text"), ("plan", "text"):
                thread?.turns[t].items[i].text = (message.text ?? "") + op.text
            case ("commandExecution", "aggregatedOutput"):
                thread?.turns[t].items[i].aggregatedOutput = (message.aggregatedOutput ?? "") + op.text
            default: throw URLError(.badServerResponse)
            }
        }
        for i in sessions.indices {
            if let time = delta.updated[sessions[i].id] { sessions[i].updated_at = time }
        }
        sessions.sort { $0.updated_at > $1.updated_at }
        revision = delta.revision
    }
}

struct Generation: Codable, Equatable {
    var model, effort: String?
    var fast: Bool?
}

struct ModelOption: Decodable, Identifiable {
    let model, name: String
    let efforts: [String]?
    let default_effort, fast_tier: String?
    let selected: Bool?
    var id: String { model }

    // Antigravity 把推理档位同时写入模型 ID 和显示名称。
    var variant: (family: String, name: String, level: String)? {
        guard let level = model.split(separator: "-").last.map(String.init),
              ["off", "none", "minimal", "low", "medium", "high", "xhigh", "max"].contains(level),
              name.lowercased().hasSuffix(" (" + level + ")") else { return nil }
        return (String(model.dropLast(level.count + 1)), String(name.dropLast(level.count + 3)), level)
    }
}
