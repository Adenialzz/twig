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
    @State private var preview = false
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
                if preview {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 6) {
                            if !text.title.isEmpty { Text(text.title).font(.title.bold()) }
                            ForEach(Array(text.body.components(separatedBy: "\n").enumerated()), id: \.offset) { _, line in
                                previewLine(line)
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
                    }
                } else {
                    TextField("标题（可选）", text: binding(\.title), axis: .vertical)
                        .font(.title.bold()).lineLimit(1...3)
                    JournalBody(value: binding(\.body), focus: isNew && text.body.isEmpty)
                }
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
                        if book.saving.contains(id) { Text("保存中…") }
                        else if book.drafts[id] != nil { Text("本机草稿") }
                        else if !text.revision.isEmpty || book.revisions[id] != nil {
                            HStack(spacing: 4) { Image(systemName: "checkmark"); Text("已保存") }
                        }
                    }.font(.footnote).foregroundStyle(.secondary)
                }
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Menu {
                    Button(preview ? "编辑 Markdown 源码" : "预览", systemImage: preview ? "pencil" : "eye") {
                        preview.toggle()
                    }
                    Button("复制 Markdown", systemImage: "doc.on.doc") { UIPasteboard.general.string = text.body }
                } label: { Image(systemName: "ellipsis") }
                Button("完成") {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    flush()
                }.fontWeight(.semibold)
            }
        }
        .task { if !ready { await load() } }
        .onDisappear { if book.errors[id] == nil { flush() } }
        .onChange(of: phase) { _, next in
            if next == .background && book.errors[id] == nil { flush() }
        }
    }

    private func previewLine(_ line: String) -> some View {
        let prefixes = ["### ", "## ", "# ", "- [ ] ", "- [x] ", "- ", "> "]
        let prefix = prefixes.first(where: line.hasPrefix) ?? ""
        let marker = ["- [ ] ": "☐ ", "- [x] ": "☑ ", "- ": "• ", "> ": "│ "][prefix] ?? ""
        let content = marker + String(line.dropFirst(prefix.count))
        return Text(.init(content.isEmpty ? " " : content))
            .font(prefix.hasPrefix("#") ? .title3.bold() : .body).lineSpacing(6)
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

private struct JournalBody: UIViewRepresentable {
    @Binding var value: String
    let focus: Bool

    func makeCoordinator() -> Coordinator { Coordinator(value: $value) }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.delegate = context.coordinator
        view.accessibilityLabel = "随笔正文"
        view.textContainer.lineFragmentPadding = 0
        view.keyboardDismissMode = .interactive
        view.adjustsFontForContentSizeCategory = true
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = 6
        view.attributedText = NSAttributedString(string: value, attributes: [
            .font: UIFontMetrics.default.scaledFont(for: .systemFont(ofSize: 18)),
            .foregroundColor: UIColor.label, .paragraphStyle: paragraph
        ])
        if value.isEmpty {
            view.font = UIFontMetrics.default.scaledFont(for: .systemFont(ofSize: 18))
            view.typingAttributes[.paragraphStyle] = paragraph
        }
        view.inputAccessoryView = tools(view)
        if focus { DispatchQueue.main.async { view.becomeFirstResponder() } }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if view.markedTextRange == nil && view.text != value { view.text = value }
    }

    class Coordinator: NSObject, UITextViewDelegate {
        let value: Binding<String>
        init(value: Binding<String>) { self.value = value }
        func textViewDidChange(_ view: UITextView) { value.wrappedValue = view.text }
    }

    private func tools(_ view: UITextView) -> UIView {
        let bar = UIStackView(frame: CGRect(x: 0, y: 0, width: 375, height: 44))
        bar.autoresizingMask = .flexibleWidth
        bar.distribution = .fillEqually
        bar.backgroundColor = .systemBackground
        func action(_ name: String, _ icon: String, _ run: @escaping (UITextView) -> Void) -> UIAction {
            UIAction(title: name, image: UIImage(systemName: icon)) { [weak view] _ in
                if let view { run(view) }
            }
        }
        func format(_ name: String, _ icon: String, _ prefix: String, _ suffix: String = "") -> UIAction {
            action(name, icon) { field in
                guard let range = field.selectedTextRange else { return }
                let selected = field.text(in: range) ?? ""
                let start = field.selectedRange.location
                field.replace(range, withText: prefix + selected + suffix)
                field.selectedRange = NSRange(location: start + prefix.utf16.count, length: selected.utf16.count)
            }
        }
        let styles = UIMenu(children: [
            format("小标题", "textformat.size", "## "), format("粗体", "bold", "**", "**"),
            format("斜体", "italic", "*", "*"), format("引用", "text.quote", "> ")
        ])
        func add(_ item: UIAction) {
            let button = UIButton(type: .system)
            button.setImage(item.image, for: .normal)
            button.tintColor = .label
            button.accessibilityLabel = item.title
            button.addAction(item, for: .touchUpInside)
            bar.addArrangedSubview(button)
        }
        add(action("撤销", "arrow.uturn.backward") { $0.undoManager?.undo() })
        add(action("重做", "arrow.uturn.forward") { $0.undoManager?.redo() })
        let style = UIButton(type: .system)
        style.setTitle("Aa", for: .normal)
        style.tintColor = .label
        style.menu = styles
        style.showsMenuAsPrimaryAction = true
        bar.addArrangedSubview(style)
        add(format("列表", "list.bullet", "- "))
        add(format("待办", "checklist", "- [ ] "))
        add(format("链接", "link", "[", "]()"))
        add(action("收起键盘", "keyboard.chevron.compact.down") { $0.resignFirstResponder() })
        return bar
    }
}
