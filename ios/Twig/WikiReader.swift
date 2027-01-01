import SwiftUI
import WebKit

struct NoteView: View {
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

struct ReadingView: View {
    let doc: Article
    let history: WikiHistory
    let api: TwigClient
    let library: Library
    let path: String
    @Environment(\.dismiss) private var dismiss
    @State private var result: String?
    @State private var saving = false
    var body: some View {
        NavigationStack {
            VStack {
                if let result { Text(result).font(.caption) }
                Reader(history: history, api: api, path: path)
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
typealias ReaderRepresentable = UIViewRepresentable
#else
typealias ReaderRepresentable = NSViewRepresentable
#endif

struct Reader: ReaderRepresentable {
    var history: WikiHistory? = nil
    let api: TwigClient
    let path: String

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
        history?.install(on: config)
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        Task { @MainActor in
            for cookie in api.session.configuration.httpCookieStorage?.cookies(for: api.origin) ?? [] {
                await config.websiteDataStore.httpCookieStore.setCookie(cookie)
            }
            view.load(URLRequest(url: api.origin.appending(path: path)))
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
