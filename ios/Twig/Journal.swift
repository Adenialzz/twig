import Foundation

struct JournalRow: Decodable, Identifiable {
    let id, title, preview: String
    let modified: Double
    var name: String {
        let text = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? (preview.isEmpty ? "无标题" : preview) : text
    }
}

struct JournalText: Codable, Equatable {
    var title = ""
    var body = ""
    var revision = ""
}

extension TwigClient {
    func journal<T: Decodable>(_ item: URLQueryItem, library: String) async throws -> T {
        var request = URLRequest(url: origin.appending(path: "api/journal").appending(queryItems: [item]))
        request.setValue(library, forHTTPHeaderField: "X-Wiki-Library")
        let (data, response) = try await session.data(for: request)
        try check(response, data)
        return try JSONDecoder().decode(T.self, from: data)
    }

    func saveJournal(_ text: JournalText, id: String, library: String) async throws -> JournalText {
        let payload = ["id": id, "title": text.title, "body": text.body, "revision": text.revision]
        let data = try await post("api/journal", JSONEncoder().encode(payload), library: library)
        return try JSONDecoder().decode(JournalText.self, from: data)
    }
}
