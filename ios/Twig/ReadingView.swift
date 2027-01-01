import SwiftUI
import WebKit

struct ReadingStyle: Codable, Equatable {
    let dark, serif: Bool
    let size, leading: Double
    let paper: String
}

@Observable final class ReadingControls: NSObject, WKScriptMessageHandler {
    @ObservationIgnored weak var webView: WKWebView?
    var version = ""
    var versions: [String] = []
    var hasContents = false
    var hasAnnotations = false
    var hasRelated = false
    var hidden = false
    var overlay = false
    var percent = 0
    var route: String?
    var quote: String?
    var error: String?

    func install(on config: WKWebViewConfiguration, style: ReadingStyle) {
        let controller = config.userContentController
        controller.add(self, contentWorld: .defaultClient, name: "reading")
        do {
            func resource(_ ext: String) throws -> String {
                guard let url = Bundle.main.url(forResource: "ReadingPane", withExtension: ext) else {
                    throw CocoaError(.fileNoSuchFile)
                }
                return try String(contentsOf: url, encoding: .utf8)
            }
            let css = try JSONEncoder().encode(resource("css"))
            let appearance = try JSONEncoder().encode(style)
            let theme = "localStorage.setItem('sspace.theme', '\(style.dark ? "dark" : "light")')"
            controller.addUserScript(WKUserScript(source: theme, injectionTime: .atDocumentStart,
                                                  forMainFrameOnly: true, in: .defaultClient))
            let script = """
            const initialStyle = \(String(decoding: appearance, as: UTF8.self));
            const sheet = document.createElement('style');
            sheet.textContent = \(String(decoding: css, as: UTF8.self));
            document.head.append(sheet);
            \(try resource("js"))
            """
            controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd,
                                                  forMainFrameOnly: true, in: .defaultClient))
        } catch { self.error = error.localizedDescription }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let state = message.body as? [String: Any] else { return }
        if let target = state["route"] as? String { route = target; return }
        if let selection = state["quote"] as? String { quote = selection; return }
        version = state["version"] as? String ?? ""
        versions = state["versions"] as? [String] ?? []
        hasContents = state["toc"] as? Bool == true
        hasAnnotations = state["annotations"] as? Bool == true
        hasRelated = state["related"] as? Bool == true
        hidden = state["hidden"] as? Bool == true
        overlay = state["overlay"] as? Bool == true
        percent = state["percent"] as? Int ?? 0
    }

    @MainActor func perform(_ action: String, value: String = "", style: ReadingStyle? = nil) {
        guard let webView else { return }
        Task {
            do {
                var args: [String: Any] = ["action": action, "value": value]
                if let style {
                    args["value"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(style))
                }
                _ = try await webView.callAsyncJavaScript("window.twigReader?.(action,value)",
                    arguments: args, in: nil, contentWorld: .defaultClient)
            } catch { self.error = error.localizedDescription }
        }
    }
}

struct ReadingView: View {
    let doc: Article
    let history: WikiHistory
    let api: TwigClient
    let library: Library
    let path: String
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    private static let defaultSize = 17.0
    private static let defaultLeading = 1.6
    @AppStorage("reader.fontSize") private var size = Self.defaultSize
    @AppStorage("reader.leading") private var leading = Self.defaultLeading
    @AppStorage("reader.serif") private var serif = false
    @AppStorage("reader.background") private var paper = "跟随系统"
    @Environment(\.dismiss) private var dismiss
    @State private var controls = ReadingControls()
    @State private var formatting = false
    @State private var editing = false
    @State private var editingSource = false
    @State private var saving = false

    private var dark: Bool { paper == "深色" || (paper == "跟随系统" && scheme == .dark) }
    private var style: ReadingStyle {
        ReadingStyle(dark: dark, serif: serif, size: size, leading: leading,
                     paper: dark ? "#151715" : paper == "纯白" ? "#ffffff" : "#fbfaf6")
    }
    private var background: Color {
        dark ? Color(red: 0.082, green: 0.09, blue: 0.082) :
            paper == "纯白" ? .white : Color(red: 0.984, green: 0.98, blue: 0.965)
    }
    private var immersed: Bool { controls.hidden && !voiceOver && !controls.overlay }
    private var version: String {
        switch controls.version {
        case "卡片": "知识卡片"
        case "正文": "原文"
        case "": "阅读"
        default: controls.version
        }
    }

    var body: some View {
        @Bindable var controls = controls
        Reader(controls: controls, style: style, history: history, api: api,
               path: path.hasSuffix("/note") ? "doc/" + doc.id : path)
            .background(background.ignoresSafeArea())
            .overlay(alignment: .top) {
                if !immersed && !controls.overlay {
                    navigation.transition(barTransition(.top))
                }
            }
            .overlay(alignment: .bottom) {
                if !controls.overlay {
                    if immersed {
                        HStack {
                            Text(doc.title).lineLimit(1)
                            Spacer()
                            Text("\(controls.percent)%").monospacedDigit()
                        }
                        .font(.caption).foregroundStyle(.secondary).padding(.horizontal, 20)
                        .padding(.vertical, 6).background(background.opacity(0.96))
                        .allowsHitTesting(false)
                    } else {
                        tools.transition(barTransition(.bottom))
                    }
                }
            }
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: immersed)
            .environment(\.colorScheme, dark ? .dark : .light)
            .onChange(of: style) { _, newStyle in
                controls.perform("style", style: newStyle)
            }
            .task { if path.hasSuffix("/note") { editing = true } }
            .navigationTitle("")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(.hidden, for: .tabBar)
            .toolbar(.hidden, for: .navigationBar)
            .background(ReaderPopGesture(blocked: controls.overlay))
            #endif
            .sheet(isPresented: $formatting) { settings }
            .sheet(isPresented: $editingSource) {
                ReadingNoteEditor(api: api, doc: doc, library: library.library_id, editsSource: true) {
                    controls.webView?.reload()
                }
            }
            .sheet(isPresented: $editing) {
                ReadingNoteEditor(api: api, doc: doc, library: library.library_id)
                    .presentationDetents([.medium, .large])
            }
            .sheet(isPresented: Binding(get: { controls.quote != nil }, set: { if !$0 { controls.quote = nil } })) {
                ReadingQuestion(api: api, doc: doc, quote: controls.quote ?? "")
            }
            .navigationDestination(item: $controls.route) { route in
                let parts = route.split(separator: "?").first?.split(separator: "/") ?? []
                if parts.first == "doc", parts.count > 1, let target = library.documents.first(where: { $0.id == parts[1] }) {
                    ReadingView(doc: target, history: history, api: api, library: library,
                                path: parts.joined(separator: "/"))
                } else {
                    WikiPage(api: api, title: parts.first == "topic" ? "主题" : "资料", path: String(route.dropFirst()), history: history)
                }
            }
            .alert("阅读提示", isPresented: Binding(get: { controls.error != nil }, set: { if !$0 { controls.error = nil } })) {
                Button("好") { controls.error = nil }
            } message: { Text(controls.error ?? "") }
    }

    private func barTransition(_ edge: Edge) -> AnyTransition {
        reduceMotion ? .identity : .move(edge: edge).combined(with: .opacity)
    }

    private var navigation: some View {
        HStack {
            Button { dismiss() } label: {
                Image(systemName: "chevron.backward").font(.title3.weight(.medium))
                    .frame(width: 44, height: 44)
            }.accessibilityLabel("返回")
            Spacer()
            Menu {
                ForEach(controls.versions, id: \.self) { item in
                    Button { controls.perform("version", value: item) } label: {
                        let name = item == "卡片" ? "知识卡片" : item == "正文" ? "原文" : item
                        if item == controls.version { Label(name, systemImage: "checkmark") }
                        else { Text(name) }
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    Text(version).font(.headline)
                    if controls.versions.count > 1 { Image(systemName: "chevron.down").font(.caption.bold()) }
                }.foregroundStyle(.primary).frame(minHeight: 44)
            }.disabled(controls.versions.count < 2)
            Spacer()
            more.labelStyle(.iconOnly).frame(width: 44, height: 44)
        }
        .padding(.horizontal, 10).frame(height: 54)
        .background(background.opacity(0.97))
    }

    private var tools: some View {
        HStack(spacing: 0) {
            Button { controls.perform("toc") } label: {
                Label("目录", systemImage: "list.bullet").frame(maxWidth: .infinity, minHeight: 48)
            }.disabled(!controls.hasContents)
            Button { controls.perform("annotations") } label: {
                Label("批注", systemImage: "bubble.left").frame(maxWidth: .infinity, minHeight: 48)
            }.disabled(!controls.hasAnnotations)
            Button { editing = true } label: {
                Label("阅读笔记", systemImage: "square.and.pencil").frame(maxWidth: .infinity, minHeight: 48)
            }
        }
        .font(.subheadline.weight(.medium)).buttonStyle(.plain).lineLimit(1).minimumScaleFactor(0.75)
        .padding(.horizontal, 5).background(.regularMaterial, in: Capsule())
        .shadow(color: .black.opacity(0.12), radius: 10, y: 3)
        .frame(maxWidth: 500).padding(.horizontal, 14).padding(.bottom, 6)
    }

    private var more: some View {
        Menu {
            if doc.doc_type == "user_note" {
                Button("编辑原文", systemImage: "pencil") { editingSource = true }
            }
            Button("排版", systemImage: "textformat.size") { formatting = true }
            if controls.hasRelated {
                Button("关联资料", systemImage: "link") { controls.perform("related") }
            }
            Button("围绕此文提问", systemImage: "bubble.left.and.bubble.right") { controls.quote = "" }
            if doc.doc_type == "external_resource", let url = URL(string: doc.source), ["http","https"].contains(url.scheme) {
                Link(destination: url) { Label("访问原站", systemImage: "safari") }
            }
            Button("保存离线副本", systemImage: "arrow.down.circle") {
                saving = true
                Task {
                    defer { saving = false }
                    do {
                        let copy = try await api.offlineCopy(doc, in: library)
                        try copy.save()
                        controls.error = "已保存 Markdown 副本，退出登录后仍可阅读。"
                    } catch { controls.error = error.localizedDescription }
                }
            }.disabled(saving)
        } label: { Label("更多", systemImage: "ellipsis") }
    }

    private var settings: some View {
        NavigationStack {
            Form {
                Stepper("字号  \(Int(size))", value: $size, in: 14...28)
                Picker("字体", selection: $serif) {
                    Text("宋体").tag(true)
                    Text("系统字体").tag(false)
                }
                Picker("行距", selection: $leading) {
                    Text("紧凑").tag(1.5)
                    Text("标准").tag(Self.defaultLeading)
                    Text("舒展").tag(1.75)
                    Text("宽松").tag(1.9)
                    Text("更宽松").tag(2.0)
                }
                Picker("背景", selection: $paper) {
                    ForEach(["跟随系统", "暖白", "纯白", "深色"], id: \.self) { Text($0).tag($0) }
                }
                Button("恢复默认字体、字号和行距") {
                    serif = false
                    size = Self.defaultSize
                    leading = Self.defaultLeading
                }
            }
            .navigationTitle("排版")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar { Button("完成") { formatting = false } }
        }.presentationDetents([.medium, .large])
    }
}

#if os(iOS)
// 自定义阅读栏隐藏了导航栏。仅在阅读页接管返回手势的开始条件，转场仍由系统驱动。
private struct ReaderPopGesture: UIViewControllerRepresentable {
    let blocked: Bool

    func makeUIViewController(context: Context) -> Controller { Controller() }
    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.blocked = blocked
    }

    final class Controller: UIViewController, UIGestureRecognizerDelegate {
        var blocked = false
        private var restore: [() -> Void] = []

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard let nav = navigationController, restore.isEmpty else { return }
            attach(nav.interactivePopGestureRecognizer)
            if #available(iOS 26, *) { attach(nav.interactiveContentPopGestureRecognizer) }
        }

        private func attach(_ gesture: UIGestureRecognizer?) {
            guard let gesture else { return }
            let enabled = gesture.isEnabled
            restore.append { [weak gesture, weak delegate = gesture.delegate, weak self] in
                guard let gesture, gesture.delegate === self else { return }
                gesture.delegate = delegate
                gesture.isEnabled = enabled
            }
            gesture.delegate = self
            gesture.isEnabled = true
        }

        override func viewDidDisappear(_ animated: Bool) {
            super.viewDidDisappear(animated)
            restore.forEach { $0() }
            restore.removeAll()
        }

        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            !blocked && touch.location(in: gesture.view).x <= 24
        }

        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let nav = navigationController else { return false }
            return !blocked && nav.viewControllers.count > 1 && nav.transitionCoordinator == nil
        }
    }
}
#endif
