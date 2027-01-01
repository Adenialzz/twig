import SwiftUI
import WebKit

@MainActor @Observable
final class MarkdownSession {
    @ObservationIgnored weak var web: WKWebView?
    var source = false
    var focused = false
    var pending = false
    var ready = false
    var notice: String?

    func fallback(_ reason: String) {
        source = true
        focused = false
        pending = false
        notice = reason
    }

    func run(_ action: String) {
        web?.callAsyncJavaScript("TwigEditor.command(action)", arguments: ["action": action],
                                 in: nil, in: .defaultClient) { [weak self] result in
            if case .failure(let error) = result { self?.notice = error.localizedDescription }
        }
    }

    func commit(_ value: Binding<String>) async -> Bool {
        if source { return true }
        guard ready, let web else { return false }
        do {
            let result = try await web.callAsyncJavaScript("return TwigEditor.commit()", arguments: [:],
                                                          in: nil, contentWorld: .defaultClient)
            guard let text = result as? String else {
                notice = "请先修正未完成的 Markdown。"
                return false
            }
            if text != value.wrappedValue { value.wrappedValue = text }
            return true
        } catch {
            notice = error.localizedDescription
            return false
        }
    }
}

struct MarkdownModeButton: View {
    let session: MarkdownSession
    @Binding var text: String

    var body: some View {
        Button(session.source ? "可视编辑" : "编辑 Markdown 源码",
               systemImage: session.source ? "textformat" : "chevron.left.forwardslash.chevron.right") {
            if session.source {
                session.ready = false
                session.notice = nil
                session.source = false
            } else {
                Task {
                    if await session.commit($text) {
                        session.focused = false
                        session.source = true
                    }
                }
            }
        }
    }
}

struct MarkdownField: View {
    let session: MarkdownSession
    @Binding var text: String
    var focus = false

    var body: some View {
        VStack(spacing: 0) {
            if let notice = session.notice {
                HStack {
                    Text(notice).font(.footnote).foregroundStyle(.secondary)
                    Spacer()
                    Button("关闭提示", systemImage: "xmark") { session.notice = nil }.labelStyle(.iconOnly)
                }.padding(.vertical, 6)
            }
            if session.source {
                TextEditor(text: $text).font(.system(.body, design: .monospaced))
                    .autocorrectionDisabled().textInputAutocapitalization(.never)
                    .accessibilityLabel("Markdown 源码")
            } else {
                VisualField(session: session, text: $text, focus: focus)
                    .overlay { if !session.ready { ProgressView() } }
                if session.focused { tools }
            }
        }
    }

    private func command(_ title: String, _ icon: String, _ action: String) -> some View {
        Button { session.run(action) } label: {
            Label(title, systemImage: icon).frame(maxWidth: .infinity, minHeight: 44)
        }
    }

    private var tools: some View {
        HStack(spacing: 0) {
            command("撤销", "arrow.uturn.backward", "undo")
            command("重做", "arrow.uturn.forward", "redo")
            Menu {
                Group {
                    command("正文", "text.alignleft", "heading-0")
                    command("一级标题", "textformat.size.larger", "heading-1")
                    command("二级标题", "textformat.size", "heading-2")
                    command("粗体", "bold", "bold")
                    command("斜体", "italic", "italic")
                    command("删除线", "strikethrough", "strike")
                    command("引用", "text.quote", "quote")
                    command("有序列表", "list.number", "ordered")
                    command("行内代码", "chevron.left.forwardslash.chevron.right", "inline-code")
                    command("代码块", "curlybraces", "code")
                    command("公式", "function", "math")
                    command("表格", "tablecells", "table")
                }.labelStyle(.titleAndIcon)
            } label: { Text("Aa").frame(maxWidth: .infinity, minHeight: 44) }
            command("列表", "list.bullet", "bullet")
            command("待办", "checklist", "task")
            command("链接", "link", "link")
            Button { session.web?.endEditing(true) } label: {
                Label("收起键盘", systemImage: "keyboard.chevron.compact.down").frame(maxWidth: .infinity, minHeight: 44)
            }
        }.labelStyle(.iconOnly).buttonStyle(.plain).background(.background)
    }
}

private struct VisualField: UIViewRepresentable {
    let session: MarkdownSession
    @Binding var text: String
    let focus: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(context.coordinator, contentWorld: .defaultClient, name: "editor")
        let view = WKWebView(frame: .zero, configuration: config)
        session.web = view
        view.navigationDelegate = context.coordinator
        view.isOpaque = false
        view.scrollView.keyboardDismissMode = .interactive
        do {
            func resource(_ ext: String) throws -> String {
                guard let file = Bundle.main.url(forResource: "Editor", withExtension: ext, subdirectory: "MobileEditor")
                else { throw CocoaError(.fileNoSuchFile) }
                return try String(contentsOf: file, encoding: .utf8)
            }
            config.userContentController.addUserScript(WKUserScript(source: try resource("js"),
                injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
            // 文档内容只通过参数传入，编辑器没有登录 Cookie 或网络访问权限。
            let html = """
            <!doctype html><html lang="zh"><head><meta charset="utf-8">
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
            <style>\(try resource("css"))</style></head><body><main></main></body></html>
            """
            view.loadHTMLString(html, baseURL: URL(string: "https://twig.invalid/"))
        } catch { Task { session.fallback(error.localizedDescription) } }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "editor", contentWorld: .defaultClient)
        view.navigationDelegate = nil
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        let field: VisualField
        init(_ field: VisualField) { self.field = field }

        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(action.navigationType == .other && action.request.url?.host == "twig.invalid" ? .allow : .cancel)
        }

        func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
            let session = field.session
            Task {
                do {
                    let result = try await view.callAsyncJavaScript("return await TwigEditor.open(value)",
                        arguments: ["value": field.text], in: nil, contentWorld: .defaultClient)
                    guard session.web === view else { return }
                    if let reason = result as? String, !reason.isEmpty { session.fallback(reason); return }
                    session.ready = true
                    if field.focus { session.run("focus") }
                } catch { session.fallback("可视编辑器加载失败，已保留源码。" + error.localizedDescription) }
            }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            field.session.fallback("编辑器已中断，已保留最近同步的源码。")
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, message.webView === field.session.web,
                  let data = message.body as? [String: Any] else { return }
            if let value = data["text"] as? String { field.text = value }
            if let focused = data["focused"] as? Bool { field.session.focused = focused }
            if let pending = data["pending"] as? Bool { field.session.pending = pending }
            if let notice = data["notice"] as? String { field.session.notice = notice }
        }
    }
}
