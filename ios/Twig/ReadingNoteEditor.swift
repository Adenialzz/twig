import SwiftUI

struct ReadingNoteEditor: View {
    let api: TwigClient
    let doc: Article
    let library: String
    var editsSource = false
    var onSaved: () -> Void = {}
    @State private var editor = MarkdownSession()
    @Environment(\.dismiss) private var dismiss
    @State private var original: ReadingNote?
    @State private var draft = ""
    @State private var error: String?
    @State private var busy = false
    @State private var confirmDiscard = false

    private var changed: Bool { editor.pending || (original != nil && draft != original?.body) }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading) {
                Text(doc.title).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                Divider()
                if let error { Text(error).font(.callout).foregroundStyle(.red) }
                if original != nil {
                    MarkdownField(session: editor, text: $draft, focus: !editsSource && draft.isEmpty).disabled(busy)
                } else if error != nil {
                    Button("重新读取") { Task { await load() } }
                } else { ProgressView() }
                Spacer(minLength: 0)
            }
            .padding(.horizontal)
            .navigationTitle(editsSource ? "编辑原文" : "阅读笔记")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .interactiveDismissDisabled(changed || busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") {
                        if changed { confirmDiscard = true } else { dismiss() }
                    }.disabled(busy)
                    .confirmationDialog("放弃未保存的修改？", isPresented: $confirmDiscard) {
                        Button("放弃修改", role: .destructive) { dismiss() }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu { MarkdownModeButton(session: editor, text: $draft) } label: { Image(systemName: "ellipsis") }
                        .disabled(busy || original == nil)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { Task { await save() } }.disabled(busy || !changed)
                }
            }
            .task { if original == nil { await load() } }
        }
    }

    private func load() async {
        error = nil
        do {
            let note = try await api.readingNote(doc.id, library: library, original: editsSource)
            draft = note.body
            original = note
        } catch { self.error = error.localizedDescription }
    }

    private func save() async {
        guard let original, !busy else { return }
        busy = true
        defer { busy = false }
        guard await editor.commit($draft) else { return }
        do {
            try await api.saveReadingNote(ReadingNote(body: draft, revision: original.revision), id: doc.id, library: library, original: editsSource)
            onSaved()
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

struct ReadingQuestion: View {
    let api: TwigClient
    let doc: Article
    let quote: String
    @Environment(\.dismiss) private var dismiss
    @State private var question = ""
    @State private var requestID = UUID().uuidString
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Text(doc.title).font(.headline)
                if !quote.isEmpty { Text(quote).font(.callout).foregroundStyle(.secondary) }
                TextField("想问什么？", text: $question, axis: .vertical).lineLimit(3...8)
                Text("发送后在工作台的 Wiki 新会话查看回复。").font(.footnote)
                if let error { Text(error).foregroundStyle(.red) }
            }
            .disabled(busy)
            .interactiveDismissDisabled(busy || !question.isEmpty)
            .onChange(of: question) { requestID = UUID().uuidString }
            .navigationTitle("围绕此文提问")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("发送") {
                        busy = true
                        let text = "资料《\(doc.title)》（doc_id: \(doc.id)）\n\(quote)\n\(question)"
                        Task {
                            defer { busy = false }
                            do {
                                _ = try await api.send(Outgoing(thread_id: nil, text: text, workspace: "Wiki", client_message_id: requestID))
                                dismiss()
                            } catch { self.error = error.localizedDescription }
                        }
                    }.disabled(busy || question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}
