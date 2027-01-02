import Foundation

struct Article: Decodable, Identifiable, Hashable {
    let doc_id, title, source, doc_type: String
    let updated_at, ingested_at, resource_type: String?
    let topics, collections: [String]?
    var id: String { doc_id }
}

struct Library: Decodable {
    struct Topic: Decodable, Identifiable, Hashable {
        let slug, description: String
        var id: String { slug }
        var name: String { String(description.prefix { $0 != "：" && $0 != ":" }) }
    }
    let topics: [Topic]
    let default_library: Bool
    struct Snapshot: Decodable {
        struct Translation: Decodable { let path: String }
        let path: String
        let translation: Translation?
    }
    let library_id: String
    let documents: [Article]
    let cards, summaries: [String: String]
    let snapshots: [String: Snapshot]

    func readingVersion(_ doc: Article) -> ReadingVersion {
        guard doc.doc_type == "external_resource" else { return .source }
        guard let snapshot = snapshots[doc.id] else { return .card }
        return snapshot.translation == nil ? .source : .translation
    }
}

enum ReadingVersion: String {
    case card = "", source, translation

    var suffix: String {
        switch self {
        case .card: ""
        case .source: "/source"
        case .translation: "/zh"
        }
    }

    var label: String {
        switch self {
        case .card: "知识卡片"
        case .source: "原文"
        case .translation: "中文译文"
        }
    }
}

struct SearchResult: Decodable {
    struct Hit: Decodable { let doc_id, snippet: String }
    let results: [Hit]
}

struct Note: Encodable {
    let title, content: String
    var draft_id = UUID().uuidString.lowercased()
}

struct SavedArticle: Codable, Identifiable {
    let id: UUID
    let title, host, card: String
    let source: String?
    let date: Date

    static var directory: URL { URL.applicationSupportDirectory.appending(path: "Offline", directoryHint: .isDirectory) }
    var file: URL { Self.directory.appending(path: id.uuidString + ".json") }

    static func all(in directory: URL = Self.directory) throws -> [SavedArticle] {
        guard FileManager.default.fileExists(atPath: directory.path) else { return [] }
        return try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }
            .map { try JSONDecoder().decode(Self.self, from: Data(contentsOf: $0)) }
            .sorted { $0.date > $1.date }
    }

    func save(in directory: URL = Self.directory) throws {
        var folder = directory
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        try JSONEncoder().encode(self).write(to: folder.appending(path: id.uuidString + ".json"),
                                           options: [.atomic, .completeFileProtection])
    }
}

extension TwigClient {
    func library() async throws -> Library {
        let (data, response) = try await session.data(from: origin.appending(path: "api/library"))
        try check(response, data)
        return try JSONDecoder().decode(Library.self, from: data)
    }

    func search(_ query: String, type: String = "", topic: String = "", collection: String = "") async throws -> [SearchResult.Hit] {
        let url = origin.appending(path: "api/search").appending(queryItems: [
            .init(name: "q", value: query), .init(name: "type", value: type),
            .init(name: "topic", value: topic), .init(name: "collection", value: collection)
        ])
        let (data, response) = try await session.data(from: url)
        try check(response, data)
        return try JSONDecoder().decode(SearchResult.self, from: data).results
    }

    func create(_ note: Note, library: String) async throws -> Article {
        let data = try await post("api/notes", JSONEncoder().encode(note), expected: 201, library: library)
        return try JSONDecoder().decode(Article.self, from: data)
    }

    func offlineCopy(_ doc: Article, in library: Library) async throws -> SavedArticle {
        func read(_ path: String) async throws -> String {
            guard path.hasSuffix(".md"), !path.split(separator: "/").contains(".."),
                  path.hasPrefix("wiki/cards/") || path.hasPrefix("source/") else { throw URLError(.badURL) }
            var request = URLRequest(url: origin.appending(path: path))
            request.setValue(library.library_id, forHTTPHeaderField: "X-Wiki-Library")
            let (data, response) = try await session.data(for: request)
            try check(response, data)
            return String(decoding: data, as: UTF8.self)
        }
        guard let path = library.cards[doc.id] else { throw URLError(.fileDoesNotExist) }
        let card = try await read(path)
        let original = doc.doc_type == "external_resource" ? library.snapshots[doc.id]?.path : doc.source
        var source: String?
        if let original { source = try await read(original) }
        return SavedArticle(id: UUID(), title: doc.title, host: origin.absoluteString,
                            card: card, source: source, date: Date())
    }
}

struct ReadingNote: Codable {
    var body: String
    let revision: String
}

extension TwigClient {
    func readingNote(_ id: String, library: String, original: Bool = false) async throws -> ReadingNote {
        let url = origin.appending(path: original ? "api/source" : "api/summary").appending(queryItems: [.init(name: "doc_id", value: id)])
        var request = URLRequest(url: url)
        request.setValue(library, forHTTPHeaderField: "X-Wiki-Library")
        let (data, response) = try await session.data(for: request)
        try check(response, data)
        return try JSONDecoder().decode(ReadingNote.self, from: data)
    }

    func saveReadingNote(_ note: ReadingNote, id: String, library: String, original: Bool = false) async throws {
        let payload = ["doc_id": id, "body": note.body, "revision": note.revision]
        _ = try await post(original ? "api/source" : "api/summary", JSONEncoder().encode(payload), library: library)
    }
}
