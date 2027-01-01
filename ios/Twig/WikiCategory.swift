import SwiftUI

extension Article {
    var dateLabel: String {
        if let updated_at, !updated_at.isEmpty { return "更新 " + updated_at.prefix(10) }
        return ingested_at.map { "收录 " + $0.prefix(10) } ?? ""
    }

    static func latest(_ a: Article, _ b: Article) -> Bool {
        if a.updated_at == b.updated_at { return a.title.localizedStandardCompare(b.title) == .orderedAscending }
        return (a.updated_at ?? "") > (b.updated_at ?? "")
    }
}

struct WikiResults: View {
    let api: TwigClient
    let library: Library
    let query: String
    var type = ""
    var topic = ""
    var collection = ""
    var sort = "相关度"
    let open: (Article) -> Void
    @State private var loaded: [String]?
    @State private var hits: [SearchResult.Hit]?
    @State private var error: String?

    var body: some View {
        let request = [query, type, topic, collection]
        Group {
            if let error { Text(error).foregroundStyle(.red).padding() }
            else if let hits {
                let byID = Dictionary(uniqueKeysWithValues: library.documents.map { ($0.id, $0) })
                let snippets = Dictionary(uniqueKeysWithValues: hits.map { ($0.doc_id, $0.snippet) })
                let docs = hits.compactMap { byID[$0.doc_id] }.ordered(sort)
                if docs.isEmpty { Text("未找到相关资料").foregroundStyle(.secondary).padding() }
                ForEach(docs) { doc in
                    WikiRow(title: doc.title) { open(doc) } detail: {
                        if let snippet = snippets[doc.id], !snippet.isEmpty, snippet != doc.title {
                            Text(snippet).lineLimit(3)
                        } else {
                            Text(doc.dateLabel)
                        }
                    }
                }
            } else { ProgressView().padding() }
        }
        .task(id: request) {
            guard loaded != request else { return }
            loaded = nil
            hits = nil
            error = nil
            do {
                try await Task.sleep(for: .milliseconds(280))
                let results = try await api.search(query, type: type, topic: topic, collection: collection)
                try Task.checkCancellation()
                loaded = request
                hits = results
            } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
    }
}

private extension Array where Element == Article {
    func ordered(_ sort: String) -> Self {
        switch sort {
        case "标题排序": sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        case "最近收录": sorted { ($0.ingested_at ?? "") > ($1.ingested_at ?? "") }
        case "最近更新": sorted(by: Article.latest)
        default: self
        }
    }
}

struct WikiCategory: View {
    let api: TwigClient
    let library: Library
    let history: WikiHistory
    let title, type: String
    @State private var topic = ""
    @State private var collection = ""
    @State private var resource = ""
    @State private var query = ""
    @State private var sort = "最近更新"
    @State private var selected: Article?
    private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        let docs = library.documents.filter { $0.doc_type == type }
        let filtered = docs.filter {
            (topic.isEmpty || $0.topics?.contains(topic) == true) &&
            (collection.isEmpty || $0.collections?.contains(collection) == true) &&
            (resource.isEmpty || $0.resource_type == resource)
        }
        ScrollView {
            LazyVStack(spacing: 0) {
                HStack {
                    Menu {
                        Picker("主题", selection: $topic) {
                            Text("全部主题").tag("")
                            ForEach(library.topics) { Text($0.name).tag($0.slug) }
                        }
                        Picker("资料集", selection: $collection) {
                            Text("全部资料集").tag("")
                            ForEach(Set(docs.flatMap { $0.collections ?? [] }).sorted(), id: \.self) { Text($0).tag($0) }
                        }
                        if type == "external_resource" {
                            Picker("类型", selection: $resource) {
                                Text("全部外部资料").tag("")
                                Text("研究论文").tag("paper")
                                Text("文章").tag("article")
                                Text("参考文档").tag("docs")
                                Text("产品介绍").tag("product")
                                Text("Git 仓库").tag("git_repo")
                            }
                        }
                        Button("清除筛选") { topic = ""; collection = ""; resource = "" }
                    } label: {
                        Label(topic.isEmpty && collection.isEmpty && resource.isEmpty ? "筛选" : "已筛选", systemImage: "slider.horizontal.3")
                    }.pickerStyle(.menu)
                    Spacer()
                    if term.isEmpty { Text("\(filtered.count) 篇").foregroundStyle(.secondary) }
                    Spacer()
                    Menu {
                        Picker("排序", selection: $sort) {
                            if !term.isEmpty { Text("相关度").tag("相关度") }
                            ForEach(["最近更新", "最近收录", "标题排序"], id: \.self) { Text($0).tag($0) }
                        }
                    } label: { Label(sort, systemImage: "arrow.up.arrow.down") }
                }.font(.subheadline).frame(minHeight: 44)
                Divider()
                if term.isEmpty {
                    if filtered.isEmpty { Text("没有匹配的资料").foregroundStyle(.secondary).padding() }
                    ForEach(filtered.ordered(sort)) { doc in
                        WikiRow(title: doc.title) { selected = doc } detail: {
                            VStack(alignment: .leading, spacing: 6) {
                                if let summary = library.summaries[doc.id] { Text(summary).lineLimit(2) }
                                Text(doc.dateLabel).font(.caption)
                            }
                        }
                    }
                } else {
                    WikiResults(api: api, library: library, query: term, type: resource.isEmpty ? type : "resource:" + resource,
                                topic: topic, collection: collection, sort: sort) { selected = $0 }
                }
            }.padding(.horizontal, 18)
        }
        .wikiSectionTitle(title)
        .safeAreaInset(edge: .top, spacing: 0) {
            WikiSearchField(query: $query).padding(.horizontal, 18).padding(.vertical, 6).background(.background)
        }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: term.isEmpty) { _, empty in sort = empty ? "最近更新" : "相关度" }
        .navigationDestination(item: $selected) { doc in
            ReadingView(doc: doc, history: history, api: api, library: library, path: "doc/" + doc.id)
        }
    }
}

struct WikiPage: View {
    let api: TwigClient
    let title, path: String
    let history: WikiHistory?
    var body: some View {
        Reader(history: history, api: api, path: path)
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
    }
}

struct CollectLink: View {
    let api: TwigClient
    let state: Workbench
    let opened: (String) -> Void
    private struct Selection: Codable, Equatable {
        var runtime: String
        var choice: Generation
    }
    @State private var selection: Selection
    @State private var pickingModel = false
    @Environment(\.dismiss) private var dismiss
    @State private var link = ""
    @State private var detail = ""
    @State private var busy = false
    @State private var error: String?
    @State private var requestID = UUID().uuidString

    init(api: TwigClient, state: Workbench, opened: @escaping (String) -> Void) {
        self.api = api
        self.state = state
        self.opened = opened
        let saved = UserDefaults.standard.data(forKey: "collect." + api.origin.absoluteString)
        if let saved, let previous = try? JSONDecoder().decode(Selection.self, from: saved),
           previous.runtime == "codex" || state.installed.contains(previous.runtime) {
            _selection = State(initialValue: previous)
        } else {
            _selection = State(initialValue: Selection(runtime: "codex", choice: state.generation("codex")))
        }
    }

    private var valid: Bool {
        guard let url = URL(string: link), ["https", "http"].contains(url.scheme), url.host != nil else { return false }
        return true
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("网页、论文或仓库链接", text: $link)
                        #if os(iOS)
                        .keyboardType(.URL).textInputAutocapitalization(.never)
                        #endif
                        .autocorrectionDisabled()
                    TextField("补充说明（可选）", text: $detail, axis: .vertical)
                }
                Section {
                    GenerationControls(api: api, state: state, runtime: Binding(
                        get: { selection.runtime }, set: { selection = Selection(runtime: $0, choice: state.generation($0)) }
                    ), choice: selection.choice, pickingModel: $pickingModel, canSwitch: true, locked: busy,
                       chooseGeneration: { selection.choice = $0 }, spread: true)
                        .font(.subheadline).buttonStyle(.borderless)
                        .listRowInsets(EdgeInsets(top: 2, leading: 6, bottom: 2, trailing: 16))
                } footer: { Text("提交后将打开工作台中的收录会话。") }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .onChange(of: [link, detail]) { requestID = UUID().uuidString }
            .onChange(of: selection) { requestID = UUID().uuidString }
            .onChange(of: state.model) {
                if !busy && selection.runtime == "codex" && selection.choice.model == nil {
                    selection.choice = state.generation("codex")
                }
            }
            .disabled(busy).interactiveDismissDisabled(busy)
            .navigationTitle("收录外部资料")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("收录") {
                        busy = true
                        let text = "请收录外部资料 " + link + (detail.isEmpty ? "" : "\n" + detail)
                        Task {
                            defer { busy = false }
                            do {
                                let choice = selection.choice
                                let data = try JSONEncoder().encode(selection)
                                let thread = try await api.send(Outgoing(thread_id: nil, text: text, workspace: "Wiki",
                                    runtime: selection.runtime, model: choice.model, effort: choice.effort,
                                    fast: choice.fast, client_message_id: requestID))
                                UserDefaults.standard.set(data, forKey: "collect." + api.origin.absoluteString)
                                opened(thread)
                            } catch { self.error = error.localizedDescription }
                        }
                    }.disabled(!valid || busy)
                }
            }
        }
    }
}
