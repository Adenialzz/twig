import SwiftUI

struct Dashboard: View {
    let state: Workbench
    let search: String?

    var body: some View {
        List {
            if let search {
                let matches = state.sessions.filter {
                    search.isEmpty || $0.title.localizedCaseInsensitiveContains(search)
                        || $0.workspace.localizedCaseInsensitiveContains(search)
                }
                let groups = Dictionary(grouping: matches, by: \.workspace)
                ForEach(groups.keys.sorted(), id: \.self) { project in
                    Section(project) { rows(groups[project] ?? []) }
                }
                if matches.isEmpty {
                    ContentUnavailableView("没有匹配的会话", systemImage: "bubble.left.and.bubble.right",
                                           description: Text("可以新建会话或更换搜索词。"))
                }
            } else {
                group("需要你处理", "bubble.left.and.exclamationmark.bubble.right", .orange, state.waiting)
                group("正在运行", "waveform", twigAccent, state.running)
                group("最近结束", "clock", .secondary, state.recent)
            }
        }
        .listStyle(.plain).listSectionSpacing(4)
        .scrollDismissesKeyboard(.immediately)
    }

    private func group(_ title: String, _ icon: String, _ color: Color, _ sessions: [Session]) -> some View {
        Section {
            if sessions.isEmpty {
                Text("暂无任务").font(.subheadline).foregroundStyle(.secondary)
            } else { rows(sessions) }
        } header: {
            HStack {
                Label(title, systemImage: icon).foregroundStyle(color)
                Spacer()
                Text(String(sessions.count)).monospacedDigit().foregroundStyle(.secondary)
            }
        }
    }

    private func rows(_ sessions: [Session]) -> some View {
        ForEach(sessions) { session in
            NavigationLink(value: session.id) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(session.title).font(.headline).lineLimit(2)
                    HStack {
                        if session.unread == true { Circle().fill(twigAccent).frame(width: 7) }
                        if search == nil { Text(session.workspace).lineLimit(1) }
                        Text(session.archived == true ? "已归档" : session.status)
                        Spacer()
                        Text(Date(timeIntervalSince1970: session.updated_at), style: .relative)
                    }.font(.caption).foregroundStyle(.secondary)
                    if let error = session.error {
                        Text(error).font(.caption).foregroundStyle(.red).lineLimit(2)
                    }
                }.padding(.vertical, 4)
            }
        }
    }
}

struct NewChat: View {
    @Bindable var model: Workspace
    let state: Workbench

    var body: some View {
        let busy = model.sending.contains("")
        let retry = model.pending[""] != nil
        NavigationStack {
            Form {
                Section("工作目录和运行时") {
                    Picker("项目", selection: $model.project) {
                        ForEach(state.workspaces, id: \.self) { Text($0) }
                    }
                    Picker("运行时", selection: $model.runtime) {
                        Text("Codex").tag("codex")
                        ForEach(state.installed, id: \.self) { Text($0 == "agy" ? "Antigravity" : "DSH") }
                    }
                }.disabled(retry)
                Section("第一条消息") {
                    TextField("希望 Agent 做什么？", text: Binding(
                        get: { model.drafts[""] ?? "" }, set: { model.drafts[""] = $0 }
                    ), axis: .vertical).lineLimit(4...12).disabled(retry)
                }
                if let error = model.failures[""] ?? model.warning {
                    Text(error).foregroundStyle(.red)
                }
                if retry && !busy {
                    Text("发送结果未确认。请先查看工作台，重试会沿用原消息编号。")
                    Button("取消重试，保留草稿") {
                        model.pending[""] = nil
                        model.failures[""] = nil
                    }
                }
            }
            .formStyle(.grouped)
            .navigationTitle("新建会话")
            .interactiveDismissDisabled(busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { model.creating = false }.disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "发送中" : retry ? "重试" : "发送") {
                        Task { await model.send(in: "") }
                    }.disabled(busy || model.warning != nil || !state.workspaces.contains(model.project)
                               || (model.drafts[""] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}
