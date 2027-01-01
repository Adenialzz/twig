import WebKit
import Observation

struct WikiRead: Codable, Identifiable {
    let id, view: String
    let at: Date
    let fraction: Double
    var positions: [String: Double]?
    var suffix: String {
        switch view {
        case "source": return "/source"
        case "translation": return "/zh"
        case "reading-note": return "/note"
        default: return ""
        }
    }
    var label: String {
        switch view {
        case "source": return "原文"
        case "translation": return "中文译文"
        case "reading-note": return "阅读笔记"
        default: return "知识卡片"
        }
    }
    var progress: String? {
        guard fraction > 0 else { return nil }
        return fraction >= 0.95 ? "已读完" : fraction.formatted(.percent.precision(.fractionLength(0)))
    }
}

// 阅读器的网页会话是临时的。仅在手机上按主机和知识库保存最近阅读与进度。
@Observable final class WikiHistory: NSObject, WKScriptMessageHandler {
    private(set) var reads: [WikiRead]
    private let key, prefix: String

    init(host: URL, library: Library) {
        key = "wiki.reads.\(host.absoluteString).\(library.library_id)"
        prefix = library.default_library ? "" : "library.\(library.library_id)."
        reads = UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode([WikiRead].self, from: $0) } ?? []
    }

    func install(on configuration: WKWebViewConfiguration) {
        var positions: [String: Double] = [:]
        for read in reads {
            for (view, fraction) in read.positions ?? [read.view: read.fraction] where fraction > 0 {
                positions["wiki.readingPosition.doc:\(read.id):\(view.isEmpty ? "card" : view)"] = fraction
            }
        }
        guard let data = try? JSONEncoder().encode(positions),
              let scope = try? JSONEncoder().encode(prefix) else { return }
        let script = """
        (() => {
          const scope = \(String(decoding: scope, as: UTF8.self));
          const positions = \(String(decoding: data, as: UTF8.self));
          for (const [key, fraction] of Object.entries(positions)) {
            if (!localStorage.getItem(scope+key)) localStorage.setItem(scope+key, JSON.stringify({fraction}));
          }
          let previous, timer;
          function report() {
            const [read] = JSON.parse(localStorage.getItem(scope+'wiki.recentReads') || '[]');
            if (!read) return;
            const key = scope+'wiki.readingPosition.doc:'+read.doc_id+':'+(read.view || 'card');
            const fraction = JSON.parse(localStorage.getItem(key) || '{}').fraction || 0;
            const current = JSON.stringify([read.doc_id, read.view, fraction]);
            if (current === previous) return;
            previous = current;
            window.webkit.messageHandlers.recent.postMessage({id:read.doc_id, view:read.view, fraction});
          }
          window.addEventListener('pagehide', report);
          function schedule() {
            clearTimeout(timer);
            timer = setTimeout(report, 200);
          }
          document.addEventListener('scroll', schedule, true);
          document.addEventListener('scrollend', () => setTimeout(report, 0), true);
          new MutationObserver(schedule).observe(document, {
            subtree:true, childList:true, attributes:true, attributeFilter:['aria-current']
          });
        })()
        """
        let controller = configuration.userContentController
        controller.add(self, contentWorld: .defaultClient, name: "recent")
        controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart,
                                              forMainFrameOnly: true, in: .defaultClient))
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any],
              let id = body["id"] as? String, let view = body["view"] as? String,
              let fraction = body["fraction"] as? Double, (0...1).contains(fraction) else { return }
        let old = reads.first { $0.id == id }
        var positions = old?.positions ?? [:]
        if let old { positions[old.view] = old.fraction }
        positions[view] = fraction
        let read = WikiRead(id: id, view: view, at: Date(), fraction: fraction, positions: positions)
        reads = [read] + reads.filter { $0.id != id }.prefix(19)
        UserDefaults.standard.set(try? JSONEncoder().encode(reads), forKey: key)
    }
}
