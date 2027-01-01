import SwiftUI
import WebKit

struct WikiView: View {
    let api: TwigClient
    @State private var library: Library?
    @State private var query = ""
    @State private var hits: [SearchResult.Hit]?
    @State private var error: String?
    @State private var selected: Article?
    @State private var writing = false
    @State private var offline = false

    var body: some View {
        List {
            Section {
                Button("记一篇笔记", systemImage: "square.and.pencil") { writing = true }
                    .disabled(library == nil)
                Button("离线阅读", systemImage: "arrow.down.circle") { offline = true }
            }
            if let error { Text(error).foregroundStyle(.red) }
            if let library {
                if query.isEmpty {
                    ForEach(library.documents) { doc in row(doc, library.summaries[doc.id]) }
                } else if let hits {
                    let docs = Dictionary(uniqueKeysWithValues: library.documents.map { ($0.id, $0) })
                    if hits.isEmpty { Text("未找到相关资料") }
                    ForEach(hits, id: \.doc_id) { hit in
                        if let doc = docs[hit.doc_id] { row(doc, hit.snippet) }
                    }
                } else if error == nil { ProgressView() }
            } else if error == nil { ProgressView() }
        }
        .searchable(text: $query, prompt: "搜索 Wiki")
        .task { await reload() }
        .refreshable { await reload() }
        .task(id: query) {
            hits = nil
            guard !query.isEmpty else { return }
            do {
                try await Task.sleep(for: .milliseconds(280))
                let results = try await api.search(query)
                try Task.checkCancellation()
                hits = results
                error = nil
            } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
        .sheet(item: $selected) { doc in
            if let library { ReadingView(api: api, library: library, doc: doc) }
        }
        .sheet(isPresented: $offline) { OfflineView() }
        .sheet(isPresented: $writing) {
            if let library {
                NoteView(api: api, library: library.library_id) {
                    writing = false
                    query = ""
                    Task { await reload() }
                }
            }
        }
    }

    private func row(_ doc: Article, _ summary: String?) -> some View {
        Button { selected = doc } label: {
            VStack(alignment: .leading, spacing: 6) {
                Text(doc.title).font(.headline).foregroundStyle(.primary)
                if let summary { Text(summary).font(.subheadline).foregroundStyle(.secondary).lineLimit(3) }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 4)
        }.buttonStyle(.plain)
    }

    private func reload() async {
        do {
            let data = try await api.library()
            library = data
            error = nil
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}

private struct NoteView: View {
    let api: TwigClient
    let library: String
    let done: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var text = ""
    @State private var error: String?
    @State private var busy = false
    @State private var pending: Note?

    var body: some View {
        NavigationStack {
            VStack {
                TextField("标题（可选）", text: $title).font(.headline)
                Divider()
                TextEditor(text: $text)
                if let error { Text(error).foregroundStyle(.red) }
            }
            .padding().disabled(busy)
            .navigationTitle("记一篇笔记")
            .interactiveDismissDisabled(busy || !text.isEmpty)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        busy = true
                        if pending?.title != title || pending?.content != text { pending = Note(title: title, content: text) }
                        Task {
                            defer { busy = false }
                            do { _ = try await api.create(pending!, library: library); done() }
                            catch { self.error = error.localizedDescription }
                        }
                    }.disabled(busy || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}

private struct ReadingView: View {
    let api: TwigClient
    let library: Library
    let doc: Article
    @Environment(\.dismiss) private var dismiss
    @State private var result: String?
    @State private var saving = false
    var body: some View {
        NavigationStack {
            VStack {
                if let result { Text(result).font(.caption) }
                Reader(api: api, doc: doc)
            }.navigationTitle(doc.title)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } }
                    ToolbarItem(placement: .primaryAction) {
                        Button("保存离线副本", systemImage: "arrow.down.circle") {
                            saving = true
                            Task {
                                defer { saving = false }
                                do {
                                    let copy = try await api.offlineCopy(doc, in: library)
                                    try copy.save()
                                    result = "已保存 Markdown 副本，退出登录后仍可阅读。"
                                } catch { result = error.localizedDescription }
                            }
                        }.disabled(saving)
                    }
                }
        }
    }
}

#if os(iOS)
private typealias ReaderRepresentable = UIViewRepresentable
#else
private typealias ReaderRepresentable = NSViewRepresentable
#endif

private struct Reader: ReaderRepresentable {
    let api: TwigClient
    let doc: Article

    final class Navigation: NSObject, WKNavigationDelegate {
        let origin: URL
        init(_ origin: URL) { self.origin = origin }
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { decisionHandler(.cancel); return }
            let local = url.host == origin.host && url.scheme == origin.scheme && url.port == origin.port
            let frame = action.targetFrame?.isMainFrame == false && url.scheme == "about"
            decisionHandler(local || frame ? .allow : .cancel)
        }
    }
    func makeCoordinator() -> Navigation { Navigation(api.origin) }
    private func make(_ context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        Task { @MainActor in
            for cookie in api.session.configuration.httpCookieStorage?.cookies(for: api.origin) ?? [] {
                await config.websiteDataStore.httpCookieStore.setCookie(cookie)
            }
            view.load(URLRequest(url: api.origin.appending(path: "doc").appending(component: doc.id)))
        }
        return view
    }
    #if os(iOS)
    func makeUIView(context: Context) -> WKWebView { make(context) }
    func updateUIView(_ view: WKWebView, context: Context) {}
    #else
    func makeNSView(context: Context) -> WKWebView { make(context) }
    func updateNSView(_ view: WKWebView, context: Context) {}
    #endif
}

struct OfflineView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var items: [SavedArticle] = []
    @State private var error: String?
    var body: some View {
        NavigationStack {
            List {
                Text("仅保留手动保存的 Markdown 快照。离线副本不会同步更新，退出登录或撤销设备后仍保留在本机。")
                    .font(.footnote).foregroundStyle(.secondary)
                if let error { Text(error).foregroundStyle(.red) }
                ForEach(items) { item in
                    NavigationLink {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 16) {
                                Text(item.card).textSelection(.enabled)
                                if let source = item.source {
                                    Divider()
                                    Text(source).textSelection(.enabled)
                                }
                            }.padding()
                        }.navigationTitle(item.title)
                    } label: {
                        VStack(alignment: .leading) {
                            Text(item.title)
                            Text(item.host + " · " + item.date.formatted()).font(.caption)
                        }
                    }.swipeActions {
                        Button("删除", role: .destructive) {
                            do {
                                try FileManager.default.removeItem(at: item.file)
                                items.removeAll { $0.id == item.id }
                            } catch { self.error = error.localizedDescription }
                        }
                    }
                }
            }.navigationTitle("离线阅读")
                .toolbar { Button("完成") { dismiss() } }
                .task {
                    do { items = try SavedArticle.all() } catch { self.error = error.localizedDescription }
                }
        }
    }
}
