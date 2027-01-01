import SwiftUI
import UIKit

struct JournalEditor: View {
    let book: JournalBook
    let id: String
    let isNew: Bool
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @State private var text = JournalText()
    @State private var ready = false
    @State private var failure: String?
    @State private var editor = MarkdownSession()
    @State private var pending: Task<Void, Never>?
    @State private var copying = false
    @State private var copyID = UUID().uuidString.lowercased()

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let failure {
                Text(failure).foregroundStyle(.red)
                Button("重新读取") { Task { await load() } }
            } else if ready {
                if let error = book.errors[id] {
                    Text(error).font(.footnote).foregroundStyle(.red)
                    if book.conflicts.contains(id) {
                        Button("另存为新随笔", action: saveCopy).disabled(copying)
                    } else {
                        Button("重试保存", action: flush)
                    }
                }
                TextField("标题（可选）", text: binding(\.title), axis: .vertical)
                    .font(.title.bold()).lineLimit(1...3)
                MarkdownField(session: editor, text: binding(\.body), focus: isNew && text.body.isEmpty)
            } else { ProgressView().frame(maxWidth: .infinity) }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 20).padding(.top, 12)
        .disabled(copying)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar).toolbar(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                if ready {
                    Group {
                        if editor.pending { Text("编辑中") }
                        else if book.saving.contains(id) { Text("保存中…") }
                        else if book.drafts[id] != nil { Text("本机草稿") }
                        else if !text.revision.isEmpty || book.revisions[id] != nil {
                            HStack(spacing: 4) { Image(systemName: "checkmark"); Text("已保存") }
                        }
                    }.font(.footnote).foregroundStyle(.secondary)
                }
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Menu {
                    MarkdownModeButton(session: editor, text: binding(\.body))
                    Button("复制 Markdown", systemImage: "doc.on.doc") {
                        Task {
                            if await editor.commit(binding(\.body)) { UIPasteboard.general.string = text.body }
                        }
                    }
                } label: { Image(systemName: "ellipsis") }
                Button("完成") {
                    Task {
                        guard await editor.commit(binding(\.body)) else { return }
                        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                        flush()
                    }
                }.fontWeight(.semibold)
            }
        }
        .task { if !ready { await load() } }
        .onDisappear { if book.errors[id] == nil { flush() } }
        .onChange(of: phase) { _, next in
            if next == .background && book.errors[id] == nil { flush() }
        }
    }

    private func binding(_ key: WritableKeyPath<JournalText, String>) -> Binding<String> {
        Binding(get: { text[keyPath: key] }, set: { value in
            guard value != text[keyPath: key] else { return }
            text[keyPath: key] = value
            text.revision = book.revisions[id] ?? text.revision
            pending?.cancel()
            if text == JournalText() && !book.saving.contains(id) {
                do { try book.clear(id) } catch { book.errors[id] = error.localizedDescription }
                return
            }
            book.stage(text, id: id)
            guard book.errors[id] == nil else { return }
            pending = Task {
                try? await Task.sleep(for: .milliseconds(750))
                if !Task.isCancelled { flush() }
            }
        })
    }

    private func flush() {
        pending?.cancel()
        guard book.drafts[id] != nil else { return }
        Task { await book.save(id) }
    }

    private func load() async {
        failure = nil
        do {
            if let draft = book.drafts[id] { text = draft }
            else if !isNew {
                text = try await book.api.journal(.init(name: "id", value: id), library: book.library)
                book.revisions[id] = text.revision
            }
            ready = true
        } catch { failure = error.localizedDescription }
    }

    private func saveCopy() {
        copying = true
        Task {
            defer { copying = false }
            do {
                let copy = JournalText(title: text.title, body: text.body)
                _ = try await book.api.saveJournal(copy, id: copyID, library: book.library)
                try book.clear(id)
                dismiss()
            } catch { book.errors[id] = error.localizedDescription }
        }
    }
}
