import SwiftUI

private struct Entry: Decodable, Hashable {
    let name, kind, path: String
}
private struct Directory: Decodable {
    let entries: [Entry]
    let truncated: Bool
}
private struct Preview: Decodable {
    let kind: String
    let content: String?
    let size: Int
}

struct ProjectFiles: View {
    let api: TwigClient
    let project: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            FilePage(api: api, project: project, item: Entry(name: project, kind: "dir", path: ""))
                .navigationDestination(for: Entry.self) { item in
                    FilePage(api: api, project: project, item: item)
                }.toolbar { Button("完成") { dismiss() } }
        }
    }
}

private struct FilePage: View {
    let api: TwigClient
    let project: String
    let item: Entry
    @State private var directory: Directory?
    @State private var text: String?
    @State private var image: Image?
    @State private var error: String?

    var body: some View {
        Group {
            if let directory {
                List {
                    ForEach(directory.entries, id: \.path) { entry in
                        NavigationLink(value: entry) {
                            Label(entry.name, systemImage: entry.kind == "dir" ? "folder" : "doc")
                        }
                    }
                    if directory.truncated { Text("仅显示部分文件").foregroundStyle(.secondary) }
                    if directory.entries.isEmpty { Text("此目录为空") }
                }
            } else if let text {
                ScrollView([.horizontal, .vertical]) {
                    Text(verbatim: text).font(.system(.caption, design: .monospaced)).textSelection(.enabled).padding()
                }
            } else if let image { image.resizable().scaledToFit() }
            else if let error { Text(error).foregroundStyle(.secondary) }
            else { ProgressView() }
        }
        .navigationTitle(item.name)
        .task(id: item.path) {
            do {
                if item.kind == "dir" {
                    directory = try JSONDecoder().decode(Directory.self, from: await read("files"))
                    return
                }
                let preview = try JSONDecoder().decode(Preview.self, from: await read("file"))
                if let content = preview.content { text = content }
                else if preview.kind == "image", preview.size <= 12_000_000 {
                    let data = try await read("raw")
                    #if os(iOS)
                    if let value = UIImage(data: data) { image = Image(uiImage: value) }
                    #else
                    if let value = NSImage(data: data) { image = Image(nsImage: value) }
                    #endif
                    if image == nil { error = "无法解码图片" }
                } else { error = "文件过大或不支持预览" }
            } catch { self.error = error.localizedDescription }
        }
    }

    private func read(_ endpoint: String) async throws -> Data {
        let url = api.origin.appending(path: "api/agent/" + endpoint)
            .appending(queryItems: [.init(name: "workspace", value: project), .init(name: "path", value: item.path)])
        let (data, response) = try await api.session.data(from: url)
        try api.check(response, data)
        return data
    }
}
