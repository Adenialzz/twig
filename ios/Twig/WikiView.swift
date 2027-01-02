import SwiftUI

private enum Shortcut: String {
    case graph = "关系图谱", annotations = "批注与阅读笔记", offline = "离线阅读"
}

private enum HomeSection: String, CaseIterable {
    case all = "全部", resources = "外部资料", articles = "专题文章", notes = "笔记"

    var type: String {
        switch self {
        case .all: ""
        case .resources: "external_resource"
        case .notes: "user_note"
        case .articles: "article"
        }
    }
}

private enum Overview: String {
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
    @State private var section: HomeSection? = .resources
    @State private var lastCategory: HomeSection = .resources
    @State private var overview: Overview?
    @State private var shortcut: Shortcut?
    @State private var topic: Library.Topic?
    @State private var selected: Article?
    @Binding var refreshWiki: Bool
    @State private var query = ""
    @FocusState private var searchFocused: Bool
    @State private var error: String?

    private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(spacing: 0) {
            header
            if let error {
                Button(error + "  重试") { Task { await reload() } }.font(.footnote).padding(.horizontal)
            }
            if let library {
                pages(library)
                    .onChange(of: term.isEmpty) { _, empty in
                        section = empty ? lastCategory : .all
                    }
                    .onChange(of: section) { _, page in
                        if let page, page != .all { lastCategory = page }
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
        .task(id: refreshWiki) {
            if refreshWiki {
                searchFocused = false
                query = ""
                lastCategory = .notes
                section = .notes
                await reload()
                if !Task.isCancelled { refreshWiki = false }
            } else if library == nil { await reload() }
        }
        .navigationDestination(item: $shortcut) { item in
            switch item {
            case .offline: OfflineView().wikiSectionTitle(item.rawValue)
            case .graph, .annotations:
                WikiPage(api: api, title: item.rawValue, path: item == .graph ? "graph" : "annotations", history: history)
            }
        }
        .navigationDestination(item: $overview) { page in
            if let library, let history {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        overviewRows(library, history, page)
                    }.padding(.horizontal, 20)
                }
                .refreshable { await reload() }
                .wikiSectionTitle(page.rawValue)
            }
        }
        .navigationDestination(item: $topic) { topic in
            WikiPage(api: api, title: topic.name, path: "topic/" + topic.slug, history: history)
        }
        .navigationDestination(item: $selected) { doc in
            if let library, let history {
                ReadingView(doc: doc, history: history, api: api, library: library, path: "doc/" + doc.id + library.readingVersion(doc).suffix)
            }
        }
    }

    private var header: some View {
        let expanded = searchFocused || !query.isEmpty
        return HStack(spacing: 0) {
            WikiSearchField(query: $query, focus: $searchFocused)
                .padding(.trailing, 6)
            if expanded {
                Button("取消") {
                    query = ""
                    searchFocused = false
                }
                .fixedSize()
                .frame(minWidth: 44, minHeight: 44)
                .padding(.trailing, 6)
            } else {
                Menu {
                    Section {
                        overviewButton(.reads, "clock")
                        overviewButton(.updates, "clock.arrow.circlepath")
                        shortcutButton(.offline, "arrow.down.circle")
                    }
                    Section {
                        shortcutButton(.annotations, "underline")
                        overviewButton(.pending, "tray")
                    }
                    Section {
                        shortcutButton(.graph, "point.3.connected.trianglepath.dotted")
                        overviewButton(.topics, "folder")
                    }
                } label: {
                    Image(systemName: "ellipsis").font(.title3.bold())
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("更多")
            }
        }
        .padding(.leading, 20).padding(.trailing, 10).padding(.vertical, 8)
        .animation(.snappy, value: expanded)
    }

    private func shortcutButton(_ item: Shortcut, _ symbol: String) -> some View {
        Button(item.rawValue, systemImage: symbol) { shortcut = item }
            .disabled(library == nil && item != .offline)
    }

    private func overviewButton(_ page: Overview, _ symbol: String) -> some View {
        Button(page.rawValue, systemImage: symbol) { overview = page }
            .disabled(library == nil)
    }

    private func pages(_ library: Library) -> some View {
        let sections = HomeSection.allCases.filter { $0 != .all || !term.isEmpty }
        return VStack(spacing: 0) {
            HStack(spacing: 0) {
                ForEach(sections, id: \.self) { item in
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
                        ForEach(sections, id: \.self) { page in
                            Group {
                                if page == .all {
                                    ScrollView {
                                        LazyVStack(spacing: 0) {
                                            WikiResults(api: api, library: library, query: term) { selected = $0 }
                                        }.padding(.horizontal, 20)
                                    }.scrollDismissesKeyboard(.interactively)
                                } else {
                                    WikiCategory(api: api, library: library, type: page.type, term: page == section ? term : "") {
                                        selected = $0
                                    }
                                }
                            }
                            .refreshable { await reload() }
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
                    // 直接读取分页容器的位置，拖动时无需逐帧重算所有列表。
                    let bounds = proxy[anchor]
                    let last = CGFloat(sections.count - 1)
                    let progress = min(last, max(0, -bounds.minX / proxy.size.width))
                    let slot = (proxy.size.width - 24) / (last + 1)
                    Capsule().fill(twigAccent)
                        .frame(width: min(64, slot * 0.75), height: 3)
                        .position(x: 12 + (progress + 0.5) * slot, y: bounds.minY - 1.5)
                }
            }.allowsHitTesting(false)
        }
    }

    @ViewBuilder private func overviewRows(_ library: Library, _ history: WikiHistory, _ page: Overview) -> some View {
        switch page {
        case .reads:
            let docs = Dictionary(uniqueKeysWithValues: library.documents.map { ($0.id, $0) })
            let reads = history.reads.filter { docs[$0.id] != nil }
            rows(reads, empty: "还没有阅读记录") { read in
                if let doc = docs[read.id] {
                    let version = library.readingVersion(doc)
                    WikiRow(title: doc.title, symbol: version == .card ? "square.on.square" : "doc.text") {
                        selected = doc
                    } detail: {
                        Text(version.label)
                        if let progress = read.progress(for: version) { Text("·"); Text(progress).foregroundStyle(twigAccent) }
                        Text("·")
                        TimelineView(.periodic(from: read.at, by: 60)) { context in
                            Text(context.date.timeIntervalSince(read.at) < 60 ? "刚刚" :
                                read.at.formatted(.relative(presentation: .numeric).locale(Locale(identifier: "zh_CN"))))
                        }
                    }
                }
            }
        case .updates:
            rows(library.documents.sorted(by: Article.latest), empty: "还没有资料") { doc in
                WikiRow(title: doc.title) { selected = doc } detail: { Text(doc.dateLabel) }
            }
        case .pending:
            let pending = library.documents.filter { !library.pendingReason($0).isEmpty }
                .sorted { ($0.ingested_at ?? "") > ($1.ingested_at ?? "") }
            rows(pending, empty: "笔记都已整理") { doc in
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
            rows(topics, empty: "还没有主题") { item in
                WikiRow(title: item.name, symbol: "folder") { topic = item } detail: {
                    Text("\(counts[item.slug, default: 0]) 篇")
                }
            }
        }
    }

    @ViewBuilder private func rows<Item: Identifiable, Row: View>(
        _ items: [Item], empty: String,
        @ViewBuilder row: @escaping (Item) -> Row
    ) -> some View {
        if items.isEmpty {
            Text(empty).foregroundStyle(.secondary).padding(30)
        } else {
            ForEach(items, content: row)
        }
    }

    private func reload() async {
        do {
            let data = try await api.library()
            if library?.library_id != data.library_id {
                history = WikiHistory(host: api.origin, library: data)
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
    var focus: FocusState<Bool>.Binding?
    @FocusState private var localFocus: Bool

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField(placeholder, text: $query).focused(focus ?? $localFocus).submitLabel(.search)
                .autocorrectionDisabled().onSubmit { (focus ?? $localFocus).wrappedValue = false }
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
