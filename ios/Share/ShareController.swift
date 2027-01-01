import SwiftUI
import UniformTypeIdentifiers

final class ShareController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        guard let context = extensionContext else { return }
        let providers = context.inputItems.compactMap { $0 as? NSExtensionItem }.flatMap { $0.attachments ?? [] }
        Task {
            do {
                var parts: [String] = []
                for provider in providers {
                    if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                       let url = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL,
                       ["https", "http"].contains(url.scheme) {
                        parts.append(url.absoluteString)
                    } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                              let text = try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                        parts.append(text)
                    }
                }
                guard !parts.isEmpty else { throw URLError(.unsupportedURL) }
                let root = UIHostingController(rootView: ShareDraft(text: parts.joined(separator: "\n\n")) {
                    context.completeRequest(returningItems: nil)
                })
                addChild(root)
                root.view.frame = view.bounds
                root.view.autoresizingMask = [.flexibleHeight, .flexibleWidth]
                view.addSubview(root.view)
                root.didMove(toParent: self)
            } catch { context.cancelRequest(withError: error) }
        }
    }
}

private struct ShareDraft: View {
    @State var text: String
    let finish: () -> Void
    @AppStorage("shareHost") private var host = ""
    @State private var password = ""
    @State private var agent = false
    @State private var error: String?
    @State private var busy = false
    @State private var draft = UUID().uuidString.lowercased()

    var body: some View {
        NavigationStack {
            Form {
                Picker("保存到", selection: $agent) {
                    Text("笔记").tag(false)
                    Text("Wiki 新会话").tag(true)
                }.pickerStyle(.segmented)
                TextField("补充想法或要求", text: $text, axis: .vertical).lineLimit(4...10)
                Section("连接 Twig") {
                    TextField("主机地址", text: $host).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("访问密码", text: $password)
                    Text("核对主机后再提交。HTTP 会明文传输内容和密码。发送给 Agent 将启动新任务。").font(.caption)
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .onChange(of: [host, text, String(agent)]) { draft = UUID().uuidString.lowercased() }
            .disabled(busy)
            .navigationTitle("分享到 Twig")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消", action: finish).disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(agent ? "发送" : "保存") { Task { await submit() } }
                        .disabled(busy || text.isEmpty || host.isEmpty || password.isEmpty)
                }
            }
        }
    }

    private func submit() async {
        busy = true
        defer { busy = false }
        do {
            let api = try TwigClient(address: host)
            try await api.login(password: password, device: "Twig 分享")
            do {
                if agent {
                    _ = try await api.send(Outgoing(thread_id: nil, text: text, workspace: "Wiki", client_message_id: draft))
                } else {
                    let library = try await api.library()
                    _ = try await api.create(Note(title: "", content: text, draft_id: draft), library: library.library_id)
                }
            } catch {
                try? await api.logout()
                throw error
            }
            try? await api.logout()
            finish()
        } catch { self.error = error.localizedDescription }
    }
}
