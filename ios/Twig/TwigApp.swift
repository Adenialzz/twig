import SwiftUI

let twigGreen = Color(red: 0.04, green: 0.40, blue: 0.27)
let twigAccent = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark ? .systemMint : UIColor(twigGreen)
})

@main
struct TwigApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(PushRegistration.self) private var push
    #endif
    var body: some Scene {
        WindowGroup { RootView().tint(twigAccent) }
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
    @State private var tab = 0
    @State private var showMenu = false
    @State private var action: CreateAction?
    @State private var collecting = false
    @State private var writing = false
    @State private var newJournal = false
    @State private var refreshWiki = false
    @State private var showingHistory = false
    @State private var scanning = false
    @State private var showingHelp = false
    @State private var showingPassword = false

    var body: some View {
        if let api = model.client {
            Group {
                if let state = model.snapshot {
                    TabView(selection: Binding(get: { tab }, set: { next in
                        if next == 4 { showMenu = true } else { tab = next }
                    })) {
                        NavigationStack { WikiView(api: api, refreshWiki: $refreshWiki) }
                            .tabItem { Label("Wiki", systemImage: "books.vertical") }.tag(0)
                        JournalView(api: api, newJournal: $newJournal)
                            .tabItem { Label("随笔", systemImage: "book") }.tag(1)
                        Color.clear.tabItem {
                            Image(uiImage: CreateMenu.icon).renderingMode(.original).accessibilityLabel("新建或收录")
                        }.tag(4)
                        NavigationStack { Dashboard(model: model, state: state, showingHistory: $showingHistory) }
                            .tabItem { Label("工作台", systemImage: "bubble.left.and.bubble.right") }
                            .badge(state.waiting.count).tag(2)
                        NavigationStack { settings(api) }.tabItem { Label("设置", systemImage: "gearshape") }.tag(3)
                    }
                    .sheet(isPresented: $showMenu, onDismiss: openAction) {
                        CreateMenu { item in
                            action = item
                            showMenu = false
                        }
                    }
                    .sheet(isPresented: $collecting) {
                        CollectLink(api: api, state: state) { thread in
                            collecting = false
                            showingHistory = false
                            model.selectedID = thread
                            tab = 2
                        }
                    }
                    .sheet(isPresented: $writing) {
                        NoteView(api: api) {
                            writing = false
                            refreshWiki = true
                        }
                    }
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
            .task(id: WatchKey(thread: model.selectedID, active: phase == .active, refresh: model.refresh)) {
                if phase == .active { await model.watch(api, thread: model.selectedID) }
            }
        } else {
            login
        }
    }

    private func openAction() {
        switch action {
        case .collect: collecting = true
        case .note: writing = true
        case .journal:
            newJournal = true
            tab = 1
        case .chat:
            showingHistory = false
            model.selectedID = nil
            tab = 2
        case nil: break
        }
        action = nil
    }

    private func settings(_ api: TwigClient) -> some View {
        VStack(spacing: 0) {
            List {
                Section("连接") {
                    LabeledContent("当前主机", value: api.origin.absoluteString)
                    LabeledContent("连接状态") {
                        HStack(spacing: 6) {
                            Circle().frame(width: 7, height: 7)
                            Text(model.warning == nil ? "已连接" : "重新连接中")
                        }
                        .font(.subheadline)
                        .foregroundStyle(model.warning == nil ? twigAccent : .orange)
                    }
                }
                #if os(iOS)
                Section("通知") {
                    Button(push.enabled ? "关闭任务通知" : "开启任务通知") {
                        Task { await push.toggle(api) }
                    }.disabled(push.busy)
                    if !push.status.isEmpty { Text(push.status).font(.caption).foregroundStyle(.secondary) }
                }
                #endif
                Section {
                    Button("退出登录", role: .destructive) {
                        Task {
                            do {
                                try await api.logout()
                                model = Workspace()
                                tab = 0
                                refreshWiki = false
                                newJournal = false
                                showingHistory = false
                            } catch { model.warning = error.localizedDescription }
                        }
                    }
                }
            }
            .listStyle(.plain).listSectionSpacing(4)
            .environment(\.defaultMinListRowHeight, 54)
        }
        .toolbar(.hidden, for: .navigationBar)
    }

    private struct WatchKey: Equatable {
        let thread: String?
        let active: Bool
        let refresh: Int
    }

    private enum LoginTab: String, CaseIterable {
        case connect = "连接工作台", offline = "离线阅读"
    }

    @State private var loginTab = LoginTab.connect

    private var login: some View {
        NavigationStack {
            VStack(spacing: 0) {
                HStack(spacing: 0) {
                    ForEach(LoginTab.allCases, id: \.self) { item in
                        let active = loginTab == item
                        Button {
                            withAnimation(.snappy) { loginTab = item }
                        } label: {
                            Text(item.rawValue)
                                .font(.body.weight(active ? .semibold : .regular))
                                .foregroundStyle(active ? twigAccent : .primary)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .accessibilityAddTraits(active ? .isSelected : [])
                    }
                }
                .overlay(alignment: .bottom) { Divider() }
                .overlay(alignment: .bottom) {
                    GeometryReader { proxy in
                        Capsule().fill(twigAccent).frame(width: 64, height: 3)
                            .position(x: proxy.size.width * (loginTab == .connect ? 0.25 : 0.75),
                                      y: proxy.size.height - 1.5)
                    }.allowsHitTesting(false)
                }
                .padding(.horizontal, 12).padding(.top, 8)
                TabView(selection: $loginTab) {
                    connectionForm.tag(LoginTab.connect)
                    OfflineView().tag(LoginTab.offline)
                }
                .tabViewStyle(.page(indexDisplayMode: .never))
                .onChange(of: loginTab) { _, _ in showingPassword = false }
            }
            .disabled(connecting)
            .toolbar(.hidden, for: .navigationBar)
        }
    }

    private var connectionForm: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 0) {
                    Image(systemName: "desktopcomputer").foregroundStyle(.secondary)
                        .frame(width: 22).padding(.trailing, 8)
                    TextField("主机地址", text: $host)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                    Button {
                        password = ""
                        scanning = true
                    } label: {
                        Image(systemName: "qrcode.viewfinder").frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel("扫码填写主机地址")
                    .sheet(isPresented: $scanning) { Scanner(host: $host) }
                    Button { showingHelp = true } label: {
                        Image(systemName: "questionmark.circle").font(.title3)
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel("连接与安全说明")
                }
                .padding(.leading, 12)
                .background(Color.secondary.opacity(0.13), in: RoundedRectangle(cornerRadius: 12))
                HStack(spacing: 8) {
                    Image(systemName: "lock").foregroundStyle(.secondary).frame(width: 22)
                    Group {
                        if showingPassword {
                            TextField("局域网密码", text: $password)
                                .autocorrectionDisabled().textInputAutocapitalization(.never)
                        } else {
                            SecureField("局域网密码", text: $password)
                        }
                    }.textContentType(.password)
                    Button { showingPassword.toggle() } label: {
                        Image(systemName: showingPassword ? "eye.slash" : "eye")
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel(showingPassword ? "隐藏密码" : "显示密码")
                }
                .padding(.leading, 12)
                .background(Color.secondary.opacity(0.13), in: RoundedRectangle(cornerRadius: 12))
                if let warning = model.warning { Text(warning).font(.footnote).foregroundStyle(.red) }
                Button {
                    showingPassword = false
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
                    Group {
                        if connecting { ProgressView() } else { Text("连接").bold() }
                    }
                    .frame(maxWidth: .infinity, minHeight: 36)
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.roundedRectangle(radius: 12))
                .disabled(password.isEmpty || host.isEmpty)
            }
            .padding(.horizontal, 20).padding(.top, 20)
        }
        .scrollDismissesKeyboard(.interactively)
        .alert("连接与安全说明", isPresented: $showingHelp) {
            Button("知道了", role: .cancel) {}
        } message: {
            Text("在 Mac 上开启局域网访问，让手机与 Mac 连接同一 Wi-Fi。扫码或手动填写主机地址（如 192.168.1.10:8765），核对地址后输入密码。也可以填写可信的 HTTPS 地址。\n\nHTTP 会明文传输密码和会话内容，请仅在可信网络中使用。登录后可通过 Agent 操作 Mac 上的文件和执行命令。")
        }
    }
}
