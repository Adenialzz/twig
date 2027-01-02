import SwiftUI
import WebKit

struct NoteView: View {
    let api: TwigClient
    @State private var library: String?
    let done: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var text = ""
    @State private var error: String?
    @State private var busy = false
    @State private var pending: Note?
    @State private var editor = MarkdownSession()

    private func loadLibrary() async {
        error = nil
        do { library = try await api.library().library_id }
        catch { self.error = error.localizedDescription }
    }

    var body: some View {
        NavigationStack {
            VStack {
                TextField("标题（可选）", text: $title).font(.headline)
                Divider()
                MarkdownField(session: editor, text: $text, focus: true)
                if let error {
                    Text(error).foregroundStyle(.red)
                    if library == nil { Button("重新连接知识库") { Task { await loadLibrary() } } }
                }
            }
            .padding().disabled(busy)
            .navigationTitle("新建笔记")
            .task { await loadLibrary() }
            .interactiveDismissDisabled(busy || editor.pending || !text.isEmpty)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu { MarkdownModeButton(session: editor, text: $text) } label: { Image(systemName: "ellipsis") }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        guard let library else { return }
                        busy = true
                        Task {
                            defer { busy = false }
                            guard await editor.commit($text) else { return }
                            if pending?.title != title || pending?.content != text { pending = Note(title: title, content: text) }
                            do { _ = try await api.create(pending!, library: library); done() }
                            catch { self.error = error.localizedDescription }
                        }
                    }.disabled(library == nil || busy || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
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
    var controls: ReadingControls? = nil
    var style: ReadingStyle? = nil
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
        if let style { controls?.install(on: config, style: style) }
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        controls?.webView = view
        #if os(iOS)
        if controls != nil { view.isOpaque = false }
        #endif
        Task { @MainActor in
            for cookie in api.session.configuration.httpCookieStorage?.cookies(for: api.origin) ?? [] {
                await config.websiteDataStore.httpCookieStore.setCookie(cookie)
            }
            let url = URL(string: path, relativeTo: api.origin)?.absoluteURL
            if let url, url.host == api.origin.host, url.scheme == api.origin.scheme, url.port == api.origin.port {
                view.load(URLRequest(url: url))
            }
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
    @State private var items: [SavedArticle] = []
    @State private var error: String?
    var body: some View {
        List {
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
                    HStack(spacing: 12) {
                        Image(systemName: "doc.text").font(.title3).foregroundStyle(.secondary)
                        VStack(alignment: .leading, spacing: 5) {
                            Text(item.title).font(.body.weight(.medium)).lineLimit(2)
                            Text(item.host + " · " + item.date.formatted(date: .numeric, time: .omitted))
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                    }.padding(.vertical, 6)
                }.swipeActions {
                    Button("删除", role: .destructive) {
                        do {
                            try FileManager.default.removeItem(at: item.file)
                            items.removeAll { $0.id == item.id }
                        } catch { self.error = error.localizedDescription }
                    }
                }
            }
            if !items.isEmpty {
                Text("离线副本不会自动更新，退出登录或撤销设备后仍保留在本机。")
                    .font(.footnote).foregroundStyle(.secondary).listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .contentMargins(.horizontal, 20, for: .scrollContent)
        .overlay {
            if items.isEmpty && error == nil {
                ContentUnavailableView("暂无离线资料", systemImage: "arrow.down.circle",
                    description: Text("在线阅读时，点右上角的「⋯」，选择「保存离线副本」。"))
            }
        }
        .task {
            do { items = try SavedArticle.all() } catch { self.error = error.localizedDescription }
        }
    }
}
