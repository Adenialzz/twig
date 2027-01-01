import SwiftUI

struct ChatView: View {
    @Bindable var model: Workspace
    let id: String
    @State private var stopping: String?
    @FocusState private var composing: Bool

    var body: some View {
        let session = model.snapshot?.sessions.first { $0.id == id }
        Group {
            if id.isEmpty {
                Text("有什么可以帮你？").font(.title2.weight(.semibold))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .contentShape(Rectangle())
                    .onTapGesture { composing = false }
                    .safeAreaInset(edge: .bottom) { composer(nil) }
            } else if let thread = model.snapshot?.thread, thread.id == id {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 16) {
                        ForEach(thread.turns) { turn in
                            ForEach(turn.items) { item in
                                if !item.body.isEmpty { message(item) }
                            }
                        }
                        if let error = session?.error { Text(error).foregroundStyle(.red) }
                        if let state = model.snapshot, let turn = session?.turn_id {
                            ForEach(state.requests) { prompt in
                                PromptView(model: model, prompt: prompt, turn: turn, stream: state.stream_id)
                                    .id([state.stream_id, turn, prompt.id])
                            }
                        }
                    }.padding()
                }
                .defaultScrollAnchor(.bottom)
                .scrollDismissesKeyboard(.interactively)
                .safeAreaInset(edge: .bottom) { composer(session) }
            } else { ProgressView("正在读取历史") }
        }
        .confirmationDialog("停止当前任务？", isPresented: Binding(
            get: { stopping != nil }, set: { if !$0 { stopping = nil } }
        ), titleVisibility: .visible, presenting: stopping) { turn in
            Button("停止任务", role: .destructive) {
                Task { await model.perform(in: id) { try await $0.stop(thread: id, turn: turn) } }
            }
        }
    }

    @ViewBuilder private func message(_ item: Message) -> some View {
        if item.type == "userMessage" {
            Text(item.body).textSelection(.enabled).padding(12)
                .background(twigAccent.opacity(0.13), in: RoundedRectangle(cornerRadius: 16))
                .frame(maxWidth: .infinity, alignment: .trailing)
        } else if item.type == "agentMessage" || item.type == "plan" {
            VStack(alignment: .leading, spacing: 6) {
                Label(item.type == "plan" ? "计划" : "Agent", systemImage: "leaf")
                    .font(.caption.bold()).foregroundStyle(twigAccent)
                Text(item.body).textSelection(.enabled)
            }
        } else if let changes = item.changes, !changes.isEmpty {
            ForEach(changes.indices, id: \.self) { index in
                let change = changes[index]
                DisclosureGroup(change.path) {
                    ScrollView(.horizontal) {
                        Text(verbatim: change.diff ?? "暂无差异").font(.system(.caption, design: .monospaced))
                            .textSelection(.enabled)
                    }
                }
            }
        } else {
            DisclosureGroup {
                Text(item.body).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
            } label: {
                Label(item.command ?? item.body, systemImage: "terminal")
                    .font(.caption).lineLimit(1).foregroundStyle(.secondary)
            }
        }
    }

    private func composer(_ session: Session?) -> some View {
        let active = model.snapshot?.active.contains(id) == true
        let retry = model.pending[id] != nil
        let sending = model.sending.contains(id)
        let invalidProject = id.isEmpty && model.snapshot?.workspaces.contains(model.project) != true
        let busy = invalidProject || model.operating.contains(id) || sending || model.warning != nil
        let steer = active && session?.canSteer == true && !retry
        return VStack(alignment: .leading, spacing: 8) {
            if let error = model.operationErrors[id] ?? model.failures[id] {
                Text(error).font(.caption).foregroundStyle(.red)
            }
            if active {
                HStack {
                    ProgressView().controlSize(.small)
                    Text(session?.status ?? "运行中")
                    Spacer()
                    if let turn = session?.turn_id, session?.state != "verifying" {
                        Button("停止", role: .destructive) { stopping = turn }.disabled(busy)
                    }
                }.font(.subheadline)
            }
            if retry && !sending {
                Text("回执未确认。核对会话后可用原编号重试。").font(.caption)
                Button("取消重试，保留草稿") {
                    model.pending[id] = nil
                    model.failures[id] = nil
                }.font(.caption)
            }
            VStack(alignment: .leading, spacing: 8) {
                TextField(steer ? "补充当前任务的要求" : "给 Agent 发送消息…", text: Binding(
                    get: { model.drafts[id] ?? "" }, set: { model.drafts[id] = $0 }
                ), axis: .vertical)
                    .focused($composing).lineLimit(1...6).padding(.horizontal, 6).disabled(retry || model.operating.contains(id))
                HStack {
                    if id.isEmpty {
                        Picker("运行时", selection: $model.runtime) {
                            Text("Codex").tag("codex")
                            ForEach(model.snapshot?.installed ?? [], id: \.self) { runtime in
                                Text(runtime == "agy" ? "Antigravity" : "DSH").tag(runtime)
                            }
                        }.disabled(retry)
                    }
                    Spacer()
                    Button {
                        if steer, let turn = session?.turn_id, let text = model.drafts[id] {
                            Task {
                                await model.perform(in: id) { api in
                                    try await api.steer(thread: id, turn: turn, text: text)
                                    if model.drafts[id] == text { model.drafts[id] = nil }
                                }
                            }
                        } else {
                            Task { await model.send(in: id) }
                        }
                    } label: {
                        if steer || retry {
                            Text(steer ? "插话" : sending ? "发送中" : "重试")
                        } else {
                            Image(systemName: "arrow.up.circle.fill").font(.largeTitle)
                        }
                    }
                    .accessibilityLabel(steer ? "插话" : retry ? "重试" : "发送")
                    .disabled(busy || (active && !retry && !steer) ||
                              model.drafts[id, default: ""].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .padding(10)
            .background(Color.secondary.opacity(0.10), in: RoundedRectangle(cornerRadius: 22))
        }.padding(.horizontal).padding(.vertical, 10).background(.background)
    }
}

private struct PromptView: View {
    let model: Workspace
    let prompt: Prompt
    let turn, stream: String
    @State private var answers: [String: String] = [:]

    var body: some View {
        let id = prompt.params.threadId
        GroupBox {
            if prompt.method == "item/tool/requestUserInput", let questions = prompt.params.questions,
               !questions.isEmpty, !questions.contains(where: { $0.isSecret == true }) {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(questions) { question in
                        Text(question.question).font(.headline)
                        ForEach(question.options ?? [], id: \.label) { option in
                            Button {
                                answers[question.id] = option.label
                            } label: {
                                HStack {
                                    Image(systemName: answers[question.id] == option.label ? "checkmark.circle.fill" : "circle")
                                    VStack(alignment: .leading) {
                                        Text(option.label)
                                        if let detail = option.description {
                                            Text(detail).font(.caption).foregroundStyle(.secondary)
                                        }
                                    }
                                }.frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                        TextField("输入回答", text: Binding(
                            get: { answers[question.id] ?? "" }, set: { answers[question.id] = $0 }
                        ), axis: .vertical).textFieldStyle(.roundedBorder)
                    }
                    Button("提交回答") {
                        let submitted = answers
                        Task {
                            await model.perform(in: id) {
                                try await $0.answer(prompt, turn: turn, stream: stream, answers: submitted)
                            }
                        }
                    }.buttonStyle(.borderedProminent)
                        .disabled(model.warning != nil || model.operating.contains(id) || questions.contains {
                            (answers[$0.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        })
                }
            } else {
                Label("请在 Mac 上处理这项请求", systemImage: "desktopcomputer")
            }
        }
    }
}
