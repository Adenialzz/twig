import SwiftUI

struct Dashboard: View {
    @Bindable var model: Workspace
    let state: Workbench
    @State private var showingHistory = false
    @State private var files = false
    @GestureState(resetTransaction: Transaction(animation: .snappy(duration: 0.25))) private var drag: CGFloat = 0

    private var session: Session? { state.sessions.first { $0.id == model.selectedID } }

    var body: some View {
        GeometryReader { proxy in
            let width = max(1, min(proxy.size.width * 0.85, 390))
            let offset = min(width, max(0, (showingHistory ? width : 0) + drag))
            ZStack(alignment: .leading) {
                VStack(spacing: 0) {
                    header
                    ChatView(model: model, id: model.selectedID ?? "").id(model.selectedID)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(.background)
                .accessibilityHidden(showingHistory)
                if showingHistory || offset > 0 {
                    Color.black.opacity(0.22 * offset / width)
                        .ignoresSafeArea(.container, edges: .top)
                        .onTapGesture { toggle(false) }
                    History(state: state, selected: model.selectedID) { id in
                        model.selectedID = id
                        toggle(false)
                    }
                    .frame(width: width)
                    .background(.background)
                    .offset(x: offset - width)
                    .transition(.move(edge: .leading))
                    .zIndex(1)
                    .accessibilityAction(.escape) { toggle(false) }
                }
            }
            .contentShape(Rectangle())
            .simultaneousGesture(
                DragGesture(minimumDistance: 22)
                    .updating($drag) { value, distance, _ in
                        if abs(value.translation.width) > abs(value.translation.height) * 1.5 {
                            distance = value.translation.width
                        }
                    }
                    .onEnded { value in
                        guard abs(value.translation.width) > abs(value.translation.height) * 1.5 else { return }
                        let travel = value.predictedEndTranslation.width * (showingHistory ? -1 : 1)
                        if travel > width * 0.4 { toggle(!showingHistory) }
                    }
            )
        }
        .toolbar(.hidden, for: .navigationBar)
        .sheet(isPresented: $files) {
            if let api = model.client, let session {
                ProjectFiles(api: api, project: session.workspace)
            }
        }
    }

    private func toggle(_ open: Bool) {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        withAnimation(.snappy(duration: 0.25)) { showingHistory = open }
    }

    private var header: some View {
        HStack(spacing: 4) {
            Button { toggle(true) } label: {
                Image(systemName: "sidebar.left").frame(width: 44, height: 44)
            }.accessibilityLabel("历史会话")
            .padding(.trailing, session == nil ? 0 : 48)
            Spacer(minLength: 0)
            if model.selectedID == nil {
                Menu {
                    Picker("项目", selection: $model.project) {
                        ForEach(state.workspaces, id: \.self) { Text($0) }
                    }
                } label: {
                    HStack(spacing: 6) {
                        Text(model.project).font(.headline).lineLimit(1)
                        Image(systemName: "chevron.down").font(.caption.bold())
                    }.frame(minHeight: 44)
                }.disabled(model.pending[""] != nil)
            } else if let session {
                VStack(spacing: 2) {
                    Text(session.title).font(.headline).lineLimit(1)
                    Text(session.workspace).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            if session != nil {
                Button { files = true } label: {
                    Image(systemName: "folder").frame(width: 44, height: 44)
                }.accessibilityLabel("项目文件")
            }
            Button { model.selectedID = nil } label: {
                Image(systemName: "square.and.pencil").frame(width: 44, height: 44)
            }.accessibilityLabel("新建会话")
        }.font(.title3).padding(.horizontal, 14).padding(.top, 8)
    }
}

private struct History: View {
    let state: Workbench
    let selected: String?
    let select: (String?) -> Void
    @State private var query = ""
    @State private var project = ""

    private enum Grouping: String, CaseIterable {
        case waiting = "需要你处理", running = "正在运行"
        case today = "今天", yesterday = "昨天", earlier = "更早", archived = "已归档"
    }

    var body: some View {
        VStack(spacing: 8) {
            HStack {
                Text("历史会话").font(.title2.bold())
                Spacer()
                Button { select(nil) } label: {
                    Image(systemName: "square.and.pencil").font(.title3).frame(width: 44, height: 44)
                }.accessibilityLabel("新建会话")
            }.padding(.top, 8)
            WikiSearchField(placeholder: "搜索项目或会话", query: $query)
            Picker("项目", selection: $project) {
                Text("全部项目").tag("")
                ForEach(state.workspaces, id: \.self) { Text($0) }
            }.frame(maxWidth: .infinity, alignment: .leading)
            TimelineView(.everyMinute) { timeline in
                sessions(at: timeline.date)
            }
        }.padding(.horizontal, 16)
    }

    private func sessions(at now: Date) -> some View {
        let matches = state.sessions.filter {
            (project.isEmpty || $0.workspace == project) &&
            (query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) ||
             $0.workspace.localizedCaseInsensitiveContains(query))
        }.sorted { $0.updated_at > $1.updated_at }
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: now)
        let yesterday = calendar.date(byAdding: .day, value: -1, to: today)!
        let groups = Dictionary(grouping: matches) { session -> Grouping in
            if session.state == "waiting" { return .waiting }
            if state.active.contains(session.id) { return .running }
            if session.archived == true { return .archived }
            let date = Date(timeIntervalSince1970: session.updated_at)
            return date >= today ? .today : date >= yesterday ? .yesterday : .earlier
        }
        return List {
            ForEach(Grouping.allCases, id: \.self) { group in
                if let rows = groups[group] {
                    Section {
                        ForEach(rows) { session in
                            Button { select(session.id) } label: {
                                VStack(alignment: .leading, spacing: 5) {
                                    Text(session.title).font(.body.weight(.medium)).lineLimit(2)
                                    HStack {
                                        if session.unread == true { Circle().fill(twigAccent).frame(width: 7) }
                                        Text(session.workspace).lineLimit(1)
                                        Text(session.status)
                                        Spacer()
                                        Text(Date(timeIntervalSince1970: session.updated_at), style: .relative)
                                    }.font(.caption).foregroundStyle(.secondary)
                                    if let error = session.error {
                                        Text(error).font(.caption).foregroundStyle(.red).lineLimit(2)
                                    }
                                }.padding(.vertical, 5).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                            .listRowBackground(session.id == selected ? twigAccent.opacity(0.10) : Color.clear)
                        }
                    } header: {
                        Text(group.rawValue).foregroundStyle(group == .waiting ? Color.orange :
                            group == .running ? twigAccent : Color.secondary)
                    }
                }
            }.listRowInsets(EdgeInsets(top: 6, leading: 4, bottom: 6, trailing: 4))
        }
        .listStyle(.plain)
        .scrollDismissesKeyboard(.immediately)
        .overlay {
            if matches.isEmpty { Text("暂无匹配的会话").foregroundStyle(.secondary) }
        }
    }
}
