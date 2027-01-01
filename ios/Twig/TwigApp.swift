import SwiftUI

@main
struct TwigApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(PushRegistration.self) private var push
    #endif
    var body: some Scene {
        WindowGroup { RootView().tint(.teal) }
    }
}


struct RootView: View {
    #if os(iOS)
    @EnvironmentObject private var push: PushRegistration
    #endif
    @Environment(\.scenePhase) private var phase
    @State private var model = Workspace()
    @AppStorage("host") private var host = ""
    @State private var password = ""
    @State private var connecting = false
    @State private var filter = ""
    @State private var tab = 0
    @State private var scanning = false

    var body: some View {
        @Bindable var model = model
        if let api = model.client {
            Group {
                if let state = model.snapshot {
                    TabView(selection: $tab) {
                        dashboard(state, index: 0)
                            .tabItem { Label("首页", systemImage: "house") }
                            .badge(state.waiting.count).tag(0)
                        dashboard(state, index: 1)
                            .tabItem { Label("工作台", systemImage: "bubble.left.and.bubble.right") }.tag(1)
                        NavigationStack { WikiView(api: api) }
                            .tabItem { Label("Wiki", systemImage: "books.vertical") }.tag(2)
                        JournalView(api: api)
                            .tabItem { Label("随笔", systemImage: "book") }.tag(3)
                        NavigationStack {
                            Form {
                                LabeledContent("当前主机", value: api.origin.absoluteString)
                                LabeledContent("连接状态", value: model.warning == nil ? "已连接" : "重新连接中")
                                #if os(iOS)
                                Button(push.enabled ? "关闭任务通知" : "开启任务通知") {
                                    Task { await push.toggle(api) }
                                }.disabled(push.busy)
                                if !push.status.isEmpty { Text(push.status).font(.caption) }
                                #endif
                                Button("退出登录", role: .destructive) {
                                    Task {
                                        do {
                                            try await api.logout()
                                            self.model = Workspace()
                                            filter = ""
                                            tab = 0
                                        } catch { model.warning = error.localizedDescription }
                                    }
                                }
                            }.formStyle(.grouped)
                            .navigationTitle("设置")
                        }.tabItem { Label("设置", systemImage: "gearshape") }.tag(4)
                    }
                    .tint((tab == 2 || tab == 3) ? wikiAccent : .teal)
                    .sheet(isPresented: $model.creating) { NewChat(model: model, state: state) }
                } else {
                    ProgressView("正在读取会话")
                }
            }
            .safeAreaInset(edge: .top) {
                if let warning = model.warning {
                    Label(warning, systemImage: "wifi.exclamationmark")
                        .font(.footnote).padding(8).frame(maxWidth: .infinity).background(.thinMaterial)
                }
            }
            .task(id: WatchKey(thread: model.path.last, active: phase == .active, refresh: model.refresh)) {
                if phase == .active { await model.watch(api, thread: model.path.last) }
            }
        } else {
            login
        }
    }

    private func dashboard(_ state: Workbench, index: Int) -> some View {
        @Bindable var model = model
        return NavigationStack(path: tab == index ? $model.path : .constant([])) {
            Group {
                if index == 0 {
                    Dashboard(state: state, search: nil)
                } else {
                    Dashboard(state: state, search: filter)
                        .searchable(text: $filter, prompt: "搜索项目或会话")
                }
            }
            .navigationTitle(index == 0 ? "任务中心" : "工作台")
            .navigationDestination(for: String.self) { id in
                ChatView(model: model, id: id)
                    #if os(iOS)
                    .toolbar(.hidden, for: .tabBar)
                    #endif
            }
            .toolbar {
                Button("新建会话", systemImage: "square.and.pencil") { model.creating = true }
            }
        }
    }

    private struct WatchKey: Equatable {
        let thread: String?
        let active: Bool
        let refresh: Int
    }

    private var login: some View {
        NavigationStack {
            Form {
                Section {
                    Label("连接 Mac 上的工作台", systemImage: "desktopcomputer")
                        .font(.headline)
                    TextField("192.168.1.10:8765", text: $host)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                        #endif
                    #if os(iOS)
                    Button("扫码填写主机地址", systemImage: "qrcode.viewfinder") { password = ""; scanning = true }
                        .sheet(isPresented: $scanning) { Scanner(host: $host) }
                    #endif
                    SecureField("局域网密码", text: $password)
                } footer: {
                    Text("在 Mac 上启用局域网访问，并连接同一 Wi-Fi，或填写可信的 HTTPS 地址。扫码后先核对主机。HTTP 明文传输密码和会话内容，请仅在可信网络使用。登录后可通过 Agent 操作主机文件和执行命令。")
                }
                if let warning = model.warning { Text(warning).foregroundStyle(.red) }
                Button {
                    connecting = true
                    Task {
                        defer { connecting = false }
                        do {
                            let api = try TwigClient(address: host)
                            try await api.login(password: password)
                            #if os(iOS)
                            push.reset()
                            #endif
                            password = ""
                            if let origin = model.lastOrigin, origin != api.origin {
                                model = Workspace()
                            }
                            model.warning = nil
                            model.client = api
                        } catch { model.warning = error.localizedDescription }
                    }
                } label: {
                    HStack {
                        Spacer()
                        if connecting { ProgressView() } else { Text("连接工作台").bold() }
                        Spacer()
                    }
                }
                .disabled(password.isEmpty || host.isEmpty)
                NavigationLink { OfflineView() } label: {
                    Label("离线阅读", systemImage: "arrow.down.circle")
                }
            }
            .disabled(connecting)
            .formStyle(.grouped)
            .navigationTitle("Twig")
        }
    }

}
