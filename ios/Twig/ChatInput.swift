import SwiftUI

struct ChatInput: View {
    @Bindable var model: Workspace
    let id: String
    let session: Session?
    let active, retry, steer, busy: Bool
    @FocusState.Binding var composing: Bool
    @State private var pickingDocument = false
    @State private var pickingModel = false
    @State private var restriction: String?

    private var runtime: String { id.isEmpty ? model.runtime : session?.runtime ?? "codex" }
    private var choice: Generation {
        if let draft = model.choices[id] { return draft }
        return model.snapshot?.generation(runtime, session: session) ?? Generation()
    }

    var body: some View {
        let expanded = composing || pickingModel
        VStack(spacing: 0) {
            if let article = model.attachments[id] {
                HStack {
                    Label(article.title, systemImage: "doc.text").lineLimit(1)
                    Spacer()
                    Button { model.attachments[id] = nil } label: {
                        Image(systemName: "xmark.circle.fill").frame(width: 40, height: 40)
                    }.accessibilityLabel("移除引用").disabled(retry)
                }.font(.subheadline).padding(.leading, 12).foregroundStyle(twigAccent)
            }
            HStack(spacing: 2) {
                if !expanded { attach }
                TextField(steer ? "补充当前任务的要求" : "发送消息…", text: Binding(
                    get: { model.drafts[id] ?? "" }, set: { model.drafts[id] = $0 }
                ), axis: .vertical)
                .focused($composing)
                .lineLimit(1...(expanded ? 6 : 1))
                .padding(.horizontal, expanded ? 12 : 2).padding(.vertical, 10)
                .disabled(retry || model.operating.contains(id))
                if !expanded { send }
            }
            if expanded {
                HStack(spacing: 4) {
                    attach
                    GenerationControls(api: model.client, state: model.snapshot,
                        runtime: id.isEmpty ? $model.runtime : .constant(runtime), choice: choice,
                        pickingModel: $pickingModel, canSwitch: id.isEmpty, locked: active || retry,
                        onDismiss: { composing = true }, chooseGeneration: { model.choices[id] = $0 })
                    Spacer(minLength: 0)
                    send
                }.font(.subheadline)
            }
        }
        .padding(4)
        .background(Color.secondary.opacity(0.10), in: RoundedRectangle(cornerRadius: 26))
        .sheet(isPresented: $pickingDocument, onDismiss: { composing = true }) {
            if let api = model.client {
                DocumentPicker(api: api) { article in
                    model.attachments[id] = article
                    pickingDocument = false
                }
            }
        }
        .alert("暂时无法引用资料", isPresented: Binding(
            get: { restriction != nil }, set: { if !$0 { restriction = nil } }
        )) { Button("好") {} } message: { Text(restriction ?? "") }
    }

    private var attach: some View {
        Button {
            if active { restriction = "插话只支持文字，等本轮结束后可以引用资料。" }
            else if (session?.workspace ?? model.project) != "Wiki" { restriction = "请在 Wiki 项目中引用知识库资料。" }
            else { pickingDocument = true }
        } label: {
            Image(systemName: "plus").font(.title3).frame(width: 44, height: 44)
        }.accessibilityLabel("引用资料").disabled(retry)
    }

    private var send: some View {
        let sending = model.sending.contains(id)
        return Button {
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
        .frame(minWidth: 44, minHeight: 44)
        .disabled((steer && model.attachments[id] != nil) || busy || (active && !retry && !steer) ||
                  model.drafts[id, default: ""].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
}

struct GenerationControls: View {
    let api: TwigClient?
    let state: Workbench?
    @Binding var runtime: String
    let choice: Generation
    @Binding var pickingModel: Bool
    let canSwitch, locked: Bool
    var onDismiss: () -> Void = {}
    let chooseGeneration: (Generation) -> Void
    var spread = false
    @State private var options: [ModelOption] = []
    @State private var loadError: String?
    @State private var loading = false

    private var selected: ModelOption? {
        let name = choice.model
        return options.first { name == nil ? $0.selected == true : $0.model == name }
    }

    private var caption: String {
        let name = selected?.name ?? (runtime == "dsh" ? nil : choice.model) ?? "选择模型"
        guard let effort = choice.effort, runtime != "agy" else { return name }
        return name + " · " + effort.capitalized
    }

    var body: some View {
        HStack(spacing: 4) {
            if canSwitch {
                Picker("Harness", selection: $runtime) {
                    Text("Codex").tag("codex")
                    ForEach(state?.installed ?? [], id: \.self) { runtime in
                        Text(runtime == "agy" ? "Antigravity" : "DSH").tag(runtime)
                    }
                }.pickerStyle(.menu).labelsHidden().fixedSize().disabled(locked)
            } else {
                Text(runtime == "codex" ? "Codex" : runtime == "agy" ? "Antigravity" : "DSH")
                    .foregroundStyle(.secondary)
            }
            if spread { Spacer(minLength: 8) }
            Button { pickingModel = true } label: {
                HStack(spacing: 4) {
                    if choice.fast == true { Image(systemName: "bolt.fill") }
                    Text(caption).lineLimit(1).truncationMode(.middle)
                    Image(systemName: "chevron.down").font(.caption2)
                }.frame(minHeight: 44)
            }.accessibilityLabel("模型与推理强度").accessibilityValue(caption).disabled(locked)
        }
        .sheet(isPresented: $pickingModel, onDismiss: onDismiss) {
            settings.presentationDetents([.medium, .large])
        }
        .task(id: "\(runtime)-\(state?.model_versions?[runtime] ?? 0)") {
            options = []
            await load(refresh: false)
        }
    }

    private func load(refresh: Bool) async {
        let harness = runtime
        loading = true
        loadError = nil
        do {
            let items = try await api?.models(harness, refresh: refresh) ?? []
            guard !Task.isCancelled, harness == runtime else { return }
            options = items
        } catch {
            guard !Task.isCancelled, harness == runtime else { return }
            loadError = error.localizedDescription
        }
        loading = false
    }

    private func choose(_ item: ModelOption, effort: String? = nil, fast: Bool? = nil) {
        let level = effort ?? (runtime == "codex" && item.efforts?.contains(choice.effort ?? "") == true
                               ? choice.effort : item.default_effort)
        chooseGeneration(Generation(model: item.model, effort: runtime == "agy" ? nil : level,
            fast: runtime == "codex" ? item.fast_tier != nil && (fast ?? choice.fast ?? false) : nil))
    }

    private var modelChoices: [ModelOption] {
        guard runtime == "agy" else { return options }
        var seen = Set<String>()
        let current = selected
        return options.compactMap { item in
            guard let family = item.variant?.family else { return item }
            guard seen.insert(family).inserted else { return nil }
            return current?.variant?.family == family ? current : item
        }
    }

    private var settings: some View {
        NavigationStack {
            List {
                Section {
                    if loading { ProgressView("正在读取模型") }
                    if let loadError { Text(loadError).foregroundStyle(.red) }
                    if !loading && options.isEmpty && loadError == nil { Text("暂无可用模型") }
                    if !options.isEmpty {
                        Picker("模型", selection: Binding(get: { selected?.id ?? "" }, set: { value in
                            if let item = options.first(where: { $0.id == value }) { choose(item) }
                        })) {
                            if selected == nil { Text("请选择").tag("") }
                            ForEach(modelChoices) { item in
                                Text(runtime == "agy" ? item.variant?.name ?? item.name : item.name).tag(item.id)
                            }
                        }
                    }
                    Button("刷新模型列表") { Task { await load(refresh: true) } }.disabled(loading)
                }
                if let item = selected {
                    if runtime == "agy", let variant = item.variant {
                        Picker("推理强度", selection: Binding(get: { item.id }, set: { value in
                            if let next = options.first(where: { $0.id == value }) { choose(next) }
                        })) {
                            ForEach(options.filter { $0.variant?.family == variant.family }) { option in
                                Text(option.variant?.level.capitalized ?? option.name).tag(option.id)
                            }
                        }
                    } else if let levels = item.efforts, !levels.isEmpty {
                        Picker("推理强度", selection: Binding(get: { choice.effort ?? item.default_effort ?? "" },
                            set: { choose(item, effort: $0) })) {
                            if choice.effort == nil && item.default_effort == nil { Text("默认").tag("") }
                            ForEach(levels, id: \.self) { Text($0.capitalized).tag($0) }
                        }
                    }
                    if runtime == "codex" && item.fast_tier != nil {
                        Section {
                            Toggle("Fast", isOn: Binding(get: { choice.fast == true }, set: { choose(item, fast: $0) }))
                        } footer: { Text("开启 Fast 会增加用量。") }
                    }
                }
            }
            .disabled(locked)
            .navigationTitle("模型与推理强度").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("完成") { pickingModel = false } }
        }
    }
}

private struct DocumentPicker: View {
    let api: TwigClient
    let select: (Article) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var library: Library?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 0) {
                    if let library {
                        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
                        if term.isEmpty {
                            if library.documents.isEmpty { Text("暂无资料").foregroundStyle(.secondary) }
                            ForEach(library.documents.sorted(by: Article.latest)) { article in
                                WikiRow(title: article.title) { select(article) } detail: { Text(article.dateLabel) }
                            }
                        } else {
                            WikiResults(api: api, library: library, query: term, open: select)
                        }
                    } else if let error { Text(error).foregroundStyle(.red) }
                    else { ProgressView() }
                }.padding(.horizontal, 20)
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "搜索 Wiki 资料")
            .navigationTitle("引用资料").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("取消") { dismiss() } }
            .task {
                do { library = try await api.library() }
                catch { self.error = error.localizedDescription }
            }
        }
    }
}
