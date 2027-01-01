import SwiftUI
import CryptoKit

@MainActor @Observable
final class JournalBook {
    let api: TwigClient
    let library: String
    let key: String
    let directory: URL
    var rows: [JournalRow] = []
    var drafts: [String: JournalText] = [:]
    var saving: Set<String> = []
    var errors: [String: String] = [:]
    var revisions: [String: String] = [:]
    var conflicts: Set<String> = []
    var pins: [String] { didSet { UserDefaults.standard.set(pins, forKey: key + ".pins") } }
    var order: [String] { didSet { UserDefaults.standard.set(order, forKey: key + ".order") } }
    var sort: String { didSet { UserDefaults.standard.set(sort, forKey: key + ".sort") } }

    init(api: TwigClient, library: String) throws {
        self.api = api
        self.library = library
        let hash = SHA256.hash(data: Data("\(api.origin)|\(library)".utf8)).map { String(format: "%02x", $0) }.joined()
        let scope = "journal." + hash
        key = scope
        pins = UserDefaults.standard.stringArray(forKey: scope + ".pins") ?? []
        order = UserDefaults.standard.stringArray(forKey: scope + ".order") ?? []
        sort = UserDefaults.standard.string(forKey: scope + ".sort") ?? "最近编辑"
        var folder = URL.applicationSupportDirectory.appending(path: scope, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        directory = folder
        for file in try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            where UUID(uuidString: file.lastPathComponent) != nil {
            drafts[file.lastPathComponent] = try JSONDecoder().decode(JournalText.self, from: Data(contentsOf: file))
        }
    }

    func stage(_ text: JournalText, id: String) {
        drafts[id] = text
        do {
            try JSONEncoder().encode(text).write(to: directory.appending(path: id), options: [.atomic, .completeFileProtection])
        } catch { errors[id] = "本机草稿保存失败：" + error.localizedDescription }
    }

    func clear(_ id: String) throws {
        let file = directory.appending(path: id)
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
        drafts[id] = nil
        errors[id] = nil
        conflicts.remove(id)
    }

    func save(_ id: String) async {
        guard !saving.contains(id), !conflicts.contains(id) else { return }
        saving.insert(id)
        defer { saving.remove(id) }
        errors[id] = nil
        // 保存过程中继续输入时，只推进版本号，保留最新的本机正文。
        while let sent = drafts[id] {
            do {
                let result = try await api.saveJournal(sent, id: id, library: library)
                revisions[id] = result.revision
                if drafts[id] == sent {
                    try clear(id)
                    return
                }
                if var newer = drafts[id] {
                    newer.revision = result.revision
                    stage(newer, id: id)
                }
            } catch {
                if (error as? ServerError)?.status == 409 { conflicts.insert(id) }
                errors[id] = error.localizedDescription
                return
            }
        }
    }
}

struct JournalView: View {
    let api: TwigClient
    @Environment(\.scenePhase) private var phase
    @State private var book: JournalBook?
    @State private var error: String?
    @State private var query = ""
    @State private var path: [String] = []
    @State private var loading = false

    var body: some View {
        NavigationStack(path: $path) {
            VStack(spacing: 0) {
                HStack(alignment: .firstTextBaseline) {
                    Text("随笔").font(.largeTitle.bold())
                    if let book, query.isEmpty {
                        Text("\(Set(book.rows.map(\.id)).union(book.drafts.keys).count) 篇")
                            .font(.subheadline).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if let book {
                        Menu {
                            Picker("排序", selection: Bindable(book).sort) {
                                ForEach(["最近编辑", "按标题", "手动排序"], id: \.self) { Text($0) }
                            }
                        } label: {
                            Image(systemName: "arrow.up.arrow.down").font(.title3).frame(width: 44, height: 44)
                        }.accessibilityLabel("排序")
                    }
                }.padding(.horizontal, 20).padding(.top, 10)
                WikiSearchField(placeholder: "搜索随笔标题或正文", query: $query)
                    .padding(.horizontal, 20).padding(.vertical, 12)
                if let error {
                    Button(error + "  重试") { Task { await load() } }.font(.footnote).padding(.horizontal)
                }
                if let book {
                    JournalList(book: book, query: query, loading: loading) { path.append($0) }
                        .refreshable { await load() }
                        .overlay(alignment: .bottomTrailing) {
                            Button {
                                path.append(UUID().uuidString.lowercased())
                            } label: {
                                Image(systemName: "square.and.pencil").font(.title2)
                                    .foregroundStyle(.white).frame(width: 54, height: 54)
                                    .background(wikiAccent, in: Circle()).shadow(color: .black.opacity(0.17), radius: 5, y: 3)
                            }.accessibilityLabel("新建随笔").padding(.trailing, 20).padding(.bottom, 12)
                        }
                } else {
                    Spacer()
                    if loading { ProgressView() }
                    Spacer()
                }
            }
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: String.self) { id in
                if let book { JournalEditor(book: book, id: id, isNew: !book.rows.contains { $0.id == id }) }
            }
            .task(id: query) {
                if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
                if !Task.isCancelled { await load() }
            }
            .onChange(of: phase) { _, value in
                if value == .active && path.isEmpty { Task { await load() } }
            }
            .onChange(of: book?.saving) { _, value in
                if value?.isEmpty == true && path.isEmpty { Task { await load() } }
            }
        }
        .toolbar(path.isEmpty ? .visible : .hidden, for: .tabBar)
    }

    private func load() async {
        let search = query
        loading = true
        defer { if query == search { loading = false } }
        do {
            let current: JournalBook
            if let book { current = book }
            else {
                let library = try await api.library()
                current = try JournalBook(api: api, library: library.library_id)
                book = current
            }
            let rows: [JournalRow] = try await api.journal(.init(name: "q", value: search), library: current.library)
            guard search == query, !Task.isCancelled else { return }
            current.rows = rows
            error = nil
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}

private struct JournalList: View {
    let book: JournalBook
    let query: String
    let loading: Bool
    let open: (String) -> Void

    var body: some View {
        let rows = sortedRows()
        List {
            group(rows.filter { book.pins.contains($0.id) }, pinned: true)
            group(rows.filter { !book.pins.contains($0.id) }, pinned: false)
            Color.clear.frame(height: 62).listRowSeparator(.hidden)
        }
        .listStyle(.plain).listSectionSpacing(4).scrollDismissesKeyboard(.immediately)
        .environment(\.editMode, .constant(book.sort == "手动排序" && query.isEmpty ? .active : .inactive))
        .overlay {
            if rows.isEmpty {
                if loading { ProgressView() }
                else { ContentUnavailableView(query.isEmpty ? "还没有随笔" : "未找到随笔", systemImage: "book") }
            }
        }
    }

    private func sortedRows() -> [JournalRow] {
        var rows = book.rows.filter { book.drafts[$0.id] == nil }
        for (id, text) in book.drafts where query.isEmpty || (text.title + text.body).localizedCaseInsensitiveContains(query) {
            rows.insert(JournalRow(id: id, title: text.title, preview: String(text.body.prefix(120)), modified: 0), at: 0)
        }
        if book.sort == "按标题" { rows.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending } }
        if book.sort == "手动排序" {
            let rank = Dictionary(uniqueKeysWithValues: book.order.enumerated().map { ($1, $0) })
            rows.sort { rank[$0.id, default: .max] < rank[$1.id, default: .max] }
        }
        return rows
    }

    @ViewBuilder private func group(_ rows: [JournalRow], pinned: Bool) -> some View {
        if !rows.isEmpty {
            Section {
                ForEach(rows) { row in
                    Button { open(row.id) } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(row.name).font(.headline).foregroundStyle(.primary).lineLimit(1)
                                Spacer()
                                if book.drafts[row.id] != nil {
                                    Text("草稿").foregroundStyle(.orange)
                                } else {
                                    Text(timestamp(row.modified)).foregroundStyle(.secondary)
                                }
                            }.font(.footnote)
                            if !row.preview.isEmpty && row.name != row.preview {
                                Text(row.preview).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                            }
                        }.padding(.vertical, 2).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .swipeActions { pin(row.id, pinned: pinned).tint(wikiAccent) }
                    .contextMenu { pin(row.id, pinned: pinned) }
                    .moveDisabled(book.sort != "手动排序" || !query.isEmpty)
                }.onMove { from, to in
                    var ids = rows.map(\.id)
                    ids.move(fromOffsets: from, toOffset: to)
                    book.order = ids + book.order.filter { !ids.contains($0) }
                }
            } header: {
                HStack {
                    if pinned { Image(systemName: "pin") }
                    Text(pinned ? "置顶" : book.sort)
                }.font(.subheadline).foregroundStyle(.secondary)
            }
        }
    }

    private func pin(_ id: String, pinned: Bool) -> some View {
        Button(pinned ? "取消置顶" : "置顶", systemImage: pinned ? "pin.slash" : "pin") {
            if pinned { book.pins.removeAll { $0 == id } } else { book.pins.append(id) }
        }
    }

    private func timestamp(_ seconds: Double) -> String {
        let date = Date(timeIntervalSince1970: seconds)
        if Calendar.current.isDateInToday(date) { return date.formatted(.dateTime.hour().minute()) }
        if Calendar.current.isDateInYesterday(date) { return "昨天" }
        return date.formatted(.dateTime.month().day())
    }
}
