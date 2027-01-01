import SwiftUI

private enum Shortcut: String, CaseIterable, Identifiable {
    case resources = "外部资料", articles = "专题文章", notes = "笔记"
    case graph = "关系图谱", annotations = "批注与阅读笔记", offline = "离线阅读"
    var id: String { rawValue }
    var symbol: String {
        switch self {
        case .resources: "books.vertical"
        case .articles: "doc.text"
        case .notes: "square.and.pencil"
        case .graph: "point.3.connected.trianglepath.dotted"
        case .annotations: "underline"
        case .offline: "arrow.down.circle"
        }
    }
}

private enum HomeSection: String, CaseIterable {
    case reads = "最近阅读", updates = "最近更新", pending = "待整理", topics = "主题"
}

private struct PageBounds: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

struct WikiView: View {
    let api: TwigClient
    @State private var library: Library?
    @State private var history: WikiHistory?
    @State private var section: HomeSection? = .reads
    @State private var expanded: Set<HomeSection> = []
    @State private var shortcut: Shortcut?
    @State private var topic: Library.Topic?
    @State private var selected: Article?
    @State private var writing = false
    @State private var collecting = false
    @State private var query = ""
    @State private var error: String?

    private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(spacing: 0) {
            header
            if let error {
                Button(error + "  重试") { Task { await reload() } }.font(.footnote).padding(.horizontal)
            }
            if let library, let history {
                if term.isEmpty {
                    pages(library, history)
                } else {
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            WikiResults(api: api, library: library, query: term) { selected = $0 }
                        }.padding(.horizontal, 20)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .refreshable { await reload() }
                }
            } else {
                if error == nil { ProgressView().padding() }
                Spacer()
            }
        }
        .navigationTitle("Wiki")
        #if os(iOS)
        .toolbar(.hidden, for: .navigationBar)
        #endif
        .task { if library == nil { await reload() } }
        .navigationDestination(item: $shortcut) { item in
            switch item {
            case .offline: OfflineView()
            case .graph, .annotations:
                WikiPage(api: api, title: item.rawValue, path: item == .graph ? "graph" : "annotations", history: history)
            default:
                if let library, let history {
                    let type = item == .resources ? "external_resource" : item == .articles ? "article" : "user_note"
                    WikiCategory(api: api, library: library, history: history, title: item.rawValue, type: type)
                }
            }
        }
        .navigationDestination(item: $topic) { topic in
            WikiPage(api: api, title: topic.name, path: "topic/" + topic.slug, history: history)
        }
        .navigationDestination(item: $selected) { doc in
            if let library, let history {
                let suffix = term.isEmpty && section == .reads ? history.reads.first { $0.id == doc.id }?.suffix : nil
                ReadingView(doc: doc, history: history, api: api, library: library, path: "doc/" + doc.id + (suffix ?? ""))
            }
        }
        .sheet(isPresented: $collecting) { CollectLink(api: api) }
        .sheet(isPresented: $writing) {
            if let library {
                NoteView(api: api, library: library.library_id) {
                    writing = false
                    query = ""
                    section = .updates
                    Task { await reload() }
                }
            }
        }
    }

    private var header: some View {
        VStack(spacing: 10) {
            HStack(spacing: 0) {
                ForEach(Shortcut.allCases) { item in
                    if item == .graph { Divider().frame(height: 26) }
                    Button { shortcut = item } label: {
                        Image(systemName: item.symbol).font(.system(size: 21, weight: .medium))
                            .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel(item.rawValue)
                    .contextMenu { Button(item.rawValue, systemImage: item.symbol) { shortcut = item } }
                    .disabled(library == nil && item != .offline)
                }
            }.padding(.horizontal, 20)
            HStack(spacing: 8) {
                WikiSearchField(query: $query)
                Menu {
                    Button("记一篇笔记", systemImage: "square.and.pencil") { writing = true }
                    Button("收录外部资料", systemImage: "link") { collecting = true }
                } label: {
                    Image(systemName: "plus").font(.title2).frame(width: 44, height: 44)
                }.accessibilityLabel("新建或收录").disabled(library == nil)
            }.padding(.horizontal, 20)
        }.padding(.top, 8).padding(.bottom, 15)
    }

    private func pages(_ library: Library, _ history: WikiHistory) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                ForEach(HomeSection.allCases, id: \.self) { item in
                    Button {
                        withAnimation(.snappy) { section = item }
                    } label: {
                        Text(item.rawValue).font(.body.weight(item == section ? .semibold : .regular))
                            .lineLimit(1).minimumScaleFactor(0.75)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .foregroundStyle(item == section ? twigAccent : .primary)
                            .contentShape(Rectangle())
                    }.accessibilityAddTraits(item == section ? .isSelected : [])
                }
            }.overlay(alignment: .bottom) { Divider() }.padding(.horizontal, 12)
            ScrollViewReader { reader in
                ScrollView(.horizontal) {
                    HStack(spacing: 0) {
                        ForEach(HomeSection.allCases, id: \.self) { page in
                            GeometryReader { viewport in
                                ScrollView {
                                    overview(library, history, page, height: viewport.size.height)
                                        .padding(.horizontal, 20)
                                }
                                .refreshable { await reload() }
                                .scrollDismissesKeyboard(.interactively)
                            }
                            .containerRelativeFrame(.horizontal)
                            .id(page)
                        }
                    }
                    .scrollTargetLayout()
                    .anchorPreference(key: PageBounds.self, value: .bounds) { $0 }
                }
                .scrollIndicators(.hidden, axes: .horizontal)
                .scrollTargetBehavior(.paging)
                .scrollPosition(id: $section)
                .onAppear {
                    if let section { reader.scrollTo(section, anchor: .leading) }
                }
            }
        }
        .overlayPreferenceValue(PageBounds.self) { anchor in
            GeometryReader { proxy in
                if let anchor, proxy.size.width > 0 {
                    // 直接读取分页容器的位置，拖动时无需逐帧重算四个列表。
                    let bounds = proxy[anchor]
                    let last = CGFloat(HomeSection.allCases.count - 1)
                    let progress = min(last, max(0, -bounds.minX / proxy.size.width))
                    let slot = (proxy.size.width - 24) / (last + 1)
                    Capsule().fill(twigAccent)
                        .frame(width: min(64, slot * 0.75), height: 3)
                        .position(x: 12 + (progress + 0.5) * slot, y: bounds.minY - 1.5)
                }
            }.allowsHitTesting(false)
        }
    }

    @ViewBuilder private func overview(_ library: Library, _ history: WikiHistory, _ page: HomeSection, height: CGFloat) -> some View {
        switch page {
        case .reads:
            let docs = Dictionary(uniqueKeysWithValues: library.documents.map { ($0.id, $0) })
            let reads = history.reads.filter { docs[$0.id] != nil }
            preview(page, height, reads, empty: "还没有阅读记录") { read in
                if let doc = docs[read.id] {
                    WikiRow(title: doc.title, symbol: read.view.isEmpty ? "square.on.square" : "doc.text") {
                        selected = doc
                    } detail: {
                        Text(read.label)
                        if let progress = read.progress { Text("·"); Text(progress).foregroundStyle(twigAccent) }
                        Text("·")
                        TimelineView(.periodic(from: read.at, by: 60)) { context in
                            Text(context.date.timeIntervalSince(read.at) < 60 ? "刚刚" :
                                read.at.formatted(.relative(presentation: .numeric).locale(Locale(identifier: "zh_CN"))))
                        }
                    }
                }
            }
        case .updates:
            preview(page, height, library.documents.sorted(by: Article.latest), empty: "还没有资料") { doc in
                WikiRow(title: doc.title) { selected = doc } detail: { Text(doc.dateLabel) }
            }
        case .pending:
            let pending = library.documents.filter { !library.pendingReason($0).isEmpty }
                .sorted { ($0.ingested_at ?? "") > ($1.ingested_at ?? "") }
            preview(page, height, pending, empty: "笔记都已整理") { doc in
                WikiRow(title: doc.title, symbol: "square.and.pencil") { selected = doc } detail: {
                    Text(library.pendingReason(doc))
                }
            }
        case .topics:
            let counts = library.documents.flatMap { $0.topics ?? [] }.reduce(into: [String: Int]()) { $0[$1, default: 0] += 1 }
            let topics = library.topics.sorted {
                let a = counts[$0.slug, default: 0], b = counts[$1.slug, default: 0]
                return a == b ? $0.name.localizedStandardCompare($1.name) == .orderedAscending : a > b
            }
            preview(page, height, topics, empty: "还没有主题") { item in
                WikiRow(title: item.name, symbol: "folder") { topic = item } detail: {
                    Text("\(counts[item.slug, default: 0]) 篇")
                }
            }
        }
    }

    @ViewBuilder private func preview<Item: Identifiable, Row: View>(
        _ page: HomeSection, _ height: CGFloat, _ items: [Item], empty: String,
        @ViewBuilder row: @escaping (Item) -> Row
    ) -> some View {
        if items.isEmpty {
            Text(empty).foregroundStyle(.secondary).padding(30)
        } else if expanded.contains(page) {
            LazyVStack(spacing: 0) {
                ForEach(items, content: row)
                expansionButton(page)
            }
        } else {
            // 只尝试首屏可能放下的条数，按实际行高和按钮高度选择最长的完整列表。
            let limit = min(items.count, Int(height / 44))
            ViewThatFits(in: .vertical) {
                ForEach((0...limit).reversed(), id: \.self) { count in
                    VStack(spacing: 0) {
                        ForEach(items.prefix(count), content: row)
                        Spacer(minLength: 0)
                        if count < items.count { expansionButton(page) }
                    }
                }
            }
            .frame(height: height, alignment: .top)
        }
    }

    private func expansionButton(_ page: HomeSection) -> some View {
        let isExpanded = expanded.contains(page)
        return Button {
            if isExpanded { expanded.remove(page) } else { expanded.insert(page) }
        } label: {
            HStack {
                Text(isExpanded ? "收起" : "展开全部")
                Image(systemName: isExpanded ? "chevron.up" : "chevron.down").font(.subheadline)
            }
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
    }

    private func reload() async {
        do {
            let data = try await api.library()
            if library?.library_id != data.library_id {
                let local = WikiHistory(host: api.origin, library: data)
                history = local
                expanded.removeAll()
                section = local.reads.contains { read in data.documents.contains { $0.id == read.id } } ? .reads : .updates
            }
            library = data
            error = nil
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}

extension Library {
    func pendingReason(_ doc: Article) -> String {
        guard doc.doc_type == "user_note" else { return "" }
        var reasons: [String] = []
        if doc.topics?.isEmpty != false { reasons.append("未归主题") }
        if summaries[doc.id]?.hasPrefix("正文预览（待整理）") == true { reasons.append("卡片待整理") }
        return reasons.joined(separator: " · ")
    }
}

struct WikiRow<Detail: View>: View {
    let title: String
    var symbol = "doc.text"
    let action: () -> Void
    @ViewBuilder let detail: () -> Detail
    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: symbol).font(.title3).foregroundStyle(.secondary).frame(width: 24)
                VStack(alignment: .leading, spacing: 5) {
                    Text(title).font(.body.weight(.medium)).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 5, content: detail).font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
            }.padding(.vertical, 14).contentShape(Rectangle())
        }.buttonStyle(.plain)
        Divider()
    }
}

struct WikiSearchField: View {
    var placeholder = "搜索资料"
    @Binding var query: String
    @FocusState private var searching: Bool

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField(placeholder, text: $query).focused($searching).submitLabel(.search)
                .autocorrectionDisabled().onSubmit { searching = false }
            if !query.isEmpty {
                Button("清除搜索", systemImage: "xmark.circle.fill") { query = "" }
                    .labelStyle(.iconOnly).foregroundStyle(.secondary)
            }
        }.padding(.horizontal, 12).frame(minHeight: 44)
            .background(Color.secondary.opacity(0.13), in: RoundedRectangle(cornerRadius: 12))
    }
}

extension View {
    func wikiSectionTitle(_ title: String) -> some View {
        #if os(iOS)
        self.navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if #available(iOS 26, *) {
                    ToolbarItem(placement: .topBarTrailing) {
                        Text(title).font(.headline).accessibilityAddTraits(.isHeader)
                    }.sharedBackgroundVisibility(.hidden)
                } else {
                    ToolbarItem(placement: .topBarTrailing) {
                        Text(title).font(.headline).accessibilityAddTraits(.isHeader)
                    }
                }
            }
        #else
        navigationTitle(title)
        #endif
    }
}
