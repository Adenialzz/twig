import Foundation

@main
struct Smoke {
    static func main() async throws {
        let fixture = #"{"topics":[],"default_library":true,"library_id":"test","documents":[],"cards":{},"summaries":{},"snapshots":{"zh":{"path":"source.md","translation":{"path":"translation.zh.md"}},"en":{"path":"source.md"}}}"#
        let versions = try JSONDecoder().decode(Library.self, from: Data(fixture.utf8))
        for (id, suffix) in [("zh", "/zh"), ("en", "/source"), ("missing", "")] {
            let doc = Article(doc_id: id, title: id, source: "", doc_type: "external_resource", updated_at: nil,
                              ingested_at: nil, resource_type: nil, topics: nil, collections: nil)
            precondition(versions.readingVersion(doc).suffix == suffix)
        }
        let client = try TwigClient(address: CommandLine.arguments[1])
        do {
            _ = try await client.state(nil)
            fatalError("未授权访问成功")
        } catch let error as ServerError where error.status == 401 {}
        try await client.login(password: "测试+&=%")
        let remote = try TwigClient(address: "https://example.org/")
        precondition(remote.origin.absoluteString == "https://example.org")
        let initial = try await client.library()
        let journalID = UUID().uuidString.lowercased()
        let draft = JournalText(body: "JournalSmokeExample 第一段")
        let saved = try await client.saveJournal(draft, id: journalID, library: initial.library_id)
        let fetched: JournalText = try await client.journal(.init(name: "id", value: journalID), library: initial.library_id)
        let matches: [JournalRow] = try await client.journal(.init(name: "q", value: "JournalSmokeExample"), library: initial.library_id)
        precondition(fetched == saved && !saved.revision.isEmpty && matches.first?.name == draft.body)
        do {
            _ = try await client.saveJournal(JournalText(body: "旧版本"), id: journalID, library: initial.library_id)
            fatalError("旧版本不应覆盖新随笔")
        } catch let error as ServerError where error.status == 409 {}
        let note = Note(title: "跨端测试", content: "TwigOfflineSample 离线正文")
        let created = try await client.create(note, library: initial.library_id)
        let retry = try await client.create(note, library: initial.library_id)
        let library = try await client.library()
        precondition(created.id == retry.id && library.documents.count == 1)
        precondition(library.readingVersion(created) == .source)
        let hits = try await client.search("TwigOfflineSample")
        precondition(hits.first?.doc_id == created.id)
        let notes = try await client.search("TwigOfflineSample", type: "user_note")
        let papers = try await client.search("TwigOfflineSample", type: "resource:paper")
        let scoped = try await client.search("TwigOfflineSample", topic: "unknown", collection: "test")
        precondition(notes.first?.doc_id == created.id && papers.isEmpty && scoped.isEmpty)
        let original = try await client.readingNote(created.id, library: library.library_id)
        let edited = ReadingNote(body: "阅读笔记测试", revision: original.revision)
        try await client.saveReadingNote(edited, id: created.id, library: library.library_id)
        let stored = try await client.readingNote(created.id, library: library.library_id)
        precondition(stored.body == edited.body && stored.revision != original.revision)
        do {
            try await client.saveReadingNote(original, id: created.id, library: library.library_id)
            fatalError("旧版本不应覆盖新笔记")
        } catch let error as ServerError where error.status == 409 {}
        let copy = try await client.offlineCopy(created, in: library)
        precondition(copy.card.contains("跨端测试") && copy.source?.contains("离线正文") == true)
        let folder = URL(filePath: CommandLine.arguments[2]).appending(path: "offline")
        try copy.save(in: folder)
        let files = try SavedArticle.all(in: folder)
        precondition(files.first?.source == copy.source)
        let source = try await client.readingNote(created.id, library: library.library_id, original: true)
        let markdown = ReadingNote(body: "## 小标题\n\n**正文**\n\n- [x] 完成\n", revision: source.revision)
        try await client.saveReadingNote(markdown, id: created.id, library: library.library_id, original: true)
        let updatedSource = try await client.readingNote(created.id, library: library.library_id, original: true)
        let summary = try await client.readingNote(created.id, library: library.library_id)
        precondition(updatedSource.body.contains(markdown.body.trimmingCharacters(in: .newlines)) && summary.body == stored.body)
        do {
            try await client.saveReadingNote(source, id: created.id, library: library.library_id, original: true)
            fatalError("旧版本不应覆盖笔记原文")
        } catch let error as ServerError where error.status == 409 {}
        let list = try await client.state(nil)
        let id = list.sessions[0].id
        precondition(list.recent.first?.id == id && list.workspaces.contains("Demo"))
        let workspace = Workspace()
        workspace.client = client
        let models = try await client.models("codex")
        precondition(models.first?.fast_tier == "priority" && models.first?.efforts == ["medium", "high"])
        let refreshed = try await client.models("codex", refresh: true)
        precondition(refreshed.last?.model == "other-model" && refreshed.last?.fast_tier == nil)
        workspace.attachments[""] = created
        workspace.project = "Demo"
        precondition(workspace.attachments[""] == nil)
        workspace.choices[""] = Generation(model: "test-model", effort: "medium", fast: true)
        workspace.runtime = "dsh"
        precondition(workspace.choices[""] == nil)
        workspace.runtime = "codex"
        workspace.attachments[id] = created
        workspace.choices[id] = Generation(model: "test-model", effort: "high", fast: true)
        workspace.drafts[id] = "继续"
        await workspace.send(in: id)
        precondition(workspace.pending[id]?.context_doc == created.id && workspace.drafts[id] == "继续")
        await workspace.send(in: id)
        precondition(workspace.pending[id] == nil && workspace.drafts[id] == nil)
        precondition(workspace.attachments[id] == nil && workspace.choices[id] == nil)
        workspace.selectedID = id
        let watch = Task { await workspace.watch(client, thread: id) }
        while workspace.snapshot?.thread?.turns.last?.items.last?.text != "开始同步" {
            try await Task.sleep(for: .milliseconds(20))
        }
        precondition(workspace.snapshot?.thread?.turns.count == 2)
        watch.cancel()
        await watch.value
        let active = try await client.state(id)
        precondition(active.running.first?.canSteer == true)
        precondition(active.running.first?.effort == "high" && active.running.first?.service_tier == "priority")
        do {
            try await client.steer(thread: id, turn: "1", text: "过期")
            fatalError("过期插话被接受")
        } catch let error as ServerError where error.status == 409 {}
        try await client.steer(thread: id, turn: "2", text: "先确认")
        workspace.drafts[id] = "未发送的补充"
        let resumed = Task { await workspace.watch(client, thread: id) }
        while workspace.snapshot?.requests.isEmpty != false {
            try await Task.sleep(for: .milliseconds(20))
        }
        let waiting = workspace.snapshot!
        precondition(workspace.drafts[id] == "未发送的补充")
        precondition(waiting.waiting.first?.id == id && waiting.running.isEmpty)
        let prompt = waiting.requests[0]
        let answers = ["scope": "全文", "style": "简洁"]
        do {
            try await client.answer(prompt, turn: "2", stream: "old", answers: answers)
            fatalError("旧服务的回答被接受")
        } catch let error as ServerError where error.status == 409 {}
        try await client.answer(prompt, turn: "2", stream: waiting.stream_id, answers: answers)
        while workspace.snapshot?.requests.isEmpty != true {
            try await Task.sleep(for: .milliseconds(20))
        }
        resumed.cancel()
        await resumed.value
        precondition(workspace.snapshot?.running.first?.id == id)
        do {
            try await client.answer(prompt, turn: "2", stream: waiting.stream_id, answers: answers)
            fatalError("回答被重复执行")
        } catch let error as ServerError where error.status == 409 {}
        workspace.selectedID = nil
        workspace.project = "Demo"
        workspace.drafts[""] = "手机新建会话"
        await workspace.send(in: "")
        precondition(workspace.pending[""] != nil)
        await workspace.send(in: "")
        let updated = try await client.state(workspace.selectedID)
        precondition(updated.running.count == 2 && updated.waiting.isEmpty)
        precondition(updated.sessions.first { $0.id == workspace.selectedID }?.workspace == "Demo")
        do {
            try await client.stop(thread: id, turn: "1")
            fatalError("过期停止被接受")
        } catch let error as ServerError where error.status == 409 {}
        try await client.stop(thread: id, turn: "2")
        try await client.logout()
        do {
            _ = try await client.state(nil)
            fatalError("退出后仍能访问")
        } catch let error as ServerError where error.status == 401 {}
        print("Wiki、笔记、搜索、离线副本、登录、续聊、重试、增量、插话、追问、新建会话、停止与退出验证通过")
    }
}
