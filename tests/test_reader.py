"""阅读器按 ID 解析文件，只有可读的成功快照才能进入原文入口。"""

import hashlib
import json
import http.client
import os
import tempfile
import threading
import unittest
from functools import partial
from pathlib import Path
from unittest.mock import patch

from backend import server


class ReaderTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        (self.root / "wiki/cards").mkdir(parents=True)
        (self.root / "wiki/index.json").write_text(json.dumps({
            "topics": [], "documents": [{"doc_id": "aaaaaa", "doc_type": "external_resource", "title": "新标题"}]
        }))
        (self.root / "wiki/cards/aaaaaa-新标题.md").write_text("# 新标题\n\n## TL;DR\n卡片摘要。")
        self.enterContext(patch.object(server, "ROOT", self.root))

    def snapshot(self, doc_id, folder, status="success", body=True):
        path = self.root / "source/external" / folder
        path.mkdir(parents=True)
        (path / "snapshot.json").write_text(json.dumps({
            "doc_id": doc_id, "status": status, "fetched_at": "2026-10-05",
            "version": "v1", "note": "图片未完整保存"
        }))
        if body:
            (path / "source.md").write_text("# 原文\n正文")

    def test_snapshot_identity_uses_id_not_title(self):
        self.snapshot("aaaaaa", "旧标题（来源后缀）")
        data = server.reader_data()
        self.assertEqual(data["cards"]["aaaaaa"], "wiki/cards/aaaaaa-新标题.md")
        self.assertEqual(data["summaries"]["aaaaaa"], "卡片摘要。")
        self.assertNotIn("card_texts", data)
        snapshot = data["snapshots"]["aaaaaa"]
        self.assertEqual(snapshot["path"], "source/external/旧标题（来源后缀）/source.md")
        self.assertEqual(snapshot["note"], "图片未完整保存")
        self.assertEqual(snapshot["version"], "v1")
        self.assertEqual(snapshot["fetched_at"], "2026-10-05")

    def test_card_summary_extracts_visible_text_before_joining_lines(self):
        text = """# 文章

## TL;DR

### 设计 **取舍**
> **结论：**采用 [C#](https://example.org/wiki/C_(Sharp)) 和 `user_id`。

- [x] 记录 #42

```python
print("不要显示")
```

| 方案 | 结果 |
| --- | --- |
| A | 可用 |

## 关联资料
不属于摘要。
"""
        self.assertEqual(server.card_summary(text), "设计 取舍 结论：采用 C# 和 user_id。 记录 #42 方案 结果 A 可用")

    def test_note_preview_preserves_pending_status_without_markdown_or_footer(self):
        text = "## TL;DR\n\n正文预览（待整理）：## 小标题\n- **正文**\n\n[完整原文](<../../source/notes/a.md>)\n"
        self.assertEqual(server.card_summary(text), "正文预览（待整理）：小标题 正文")
        self.assertEqual(server.card_summary("## TL;DR\n### " + "字" * 400), "字" * 300)

    def test_search_data_reuses_cards_and_tracks_file_changes(self):
        with patch.object(server, "snapshot_metadata", side_effect=AssertionError("search read a snapshot")):
            self.snapshot("aaaaaa", "无需读取")
            original = server.search_data()
            self.assertIs(server.search_data(), original)
            card = self.root / "wiki/cards/aaaaaa-新标题.md"
            card.write_text("## TL;DR\n更新后的摘要。")
            self.assertIsNot(server.search_data(), original)
            self.assertEqual(server.card_data()[2]["aaaaaa"], "更新后的摘要。")
            renamed = card.with_name("aaaaaa-改名.md")
            card.rename(renamed)
            self.assertEqual(server.card_data()[1]["aaaaaa"], "wiki/cards/aaaaaa-改名.md")
            renamed.unlink()
            self.assertEqual(server.search_data()["card_texts"], {})

    def test_registered_translation_reports_staleness(self):
        self.snapshot("aaaaaa", "有译文")
        folder = self.root / "source/external/有译文"
        (folder / "translation.zh.md").write_text("# 译文\n正文")
        meta = json.loads((folder / "snapshot.json").read_text())
        meta["files"] = {"translation.zh.md": {"translated_from": hashlib.sha256((folder / "source.md").read_bytes()).hexdigest()}}
        (folder / "snapshot.json").write_text(json.dumps(meta))
        self.assertEqual(server.reader_data()["snapshots"]["aaaaaa"]["translation"],
                         {"path": "source/external/有译文/translation.zh.md", "stale": False})
        with patch.object(Path, "read_bytes", side_effect=AssertionError("warm library reread source")):
            self.assertFalse(server.reader_data()["snapshots"]["aaaaaa"]["translation"]["stale"])
        (folder / "source.md").write_text("# 原文\n重新抓取")
        self.assertTrue(server.reader_data()["snapshots"]["aaaaaa"]["translation"]["stale"])

    def test_unregistered_translation_is_hidden(self):
        self.snapshot("aaaaaa", "未登记")
        (self.root / "source/external/未登记/translation.zh.md").write_text("# 译文")
        self.assertNotIn("translation", server.reader_data()["snapshots"]["aaaaaa"])

    def test_missing_and_failed_snapshots_are_not_readable(self):
        self.snapshot("aaaaaa", "未保存正文", body=False)
        self.snapshot("bbbbbb", "抓取失败", status="failed")
        self.assertEqual(server.reader_data()["snapshots"], {})

    def test_reader_does_not_write(self):
        before = {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        server.reader_data()
        after = {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        self.assertEqual(before, after)

    def start_server(self):
        web_server = server.ThreadingHTTPServer(("127.0.0.1", 0), partial(server.Handler, directory=str(self.root)))
        threading.Thread(target=web_server.serve_forever, daemon=True).start()
        self.addCleanup(web_server.server_close)
        self.addCleanup(web_server.shutdown)

        def request(method="GET", headers=None, path="/wiki/cards/cache.md"):
            connection = http.client.HTTPConnection("127.0.0.1", web_server.server_port)
            connection.request(method, path, headers=headers or {})
            response = connection.getresponse()
            result = response.status, response.headers, response.read()
            connection.close()
            return result

        return request

    def test_interactive_source_is_plain_text_and_rejects_symlinks(self):
        request = self.start_server()
        folder = self.root / "wiki/figures/aaaaaa"
        folder.mkdir(parents=True)
        (folder / "demo.html").write_text("<script>1</script>")
        status, headers, body = request(path="/wiki/figures/aaaaaa/demo.html")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "text/plain; charset=utf-8")
        self.assertEqual(body, b"<script>1</script>")
        (folder / "link.html").symlink_to(self.root / "wiki/index.json")
        self.assertEqual(request(path="/wiki/figures/aaaaaa/link.html")[0], 404)

    def test_markdown_utf8_and_cache_revalidation(self):
        document = self.root / "wiki/cards/cache.md"
        document.write_text("# 中文正文\n引用 [9]", encoding="utf-8")
        os.utime(document, (1700000000, 1700000000))
        request = self.start_server()
        status, headers, body = request()
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "text/plain; charset=utf-8")
        self.assertEqual(headers["Cache-Control"], "no-cache")
        self.assertEqual(body.decode("utf-8"), "# 中文正文\n引用 [9]")
        conditional = {"If-Modified-Since": headers["Last-Modified"]}
        status, headers, body = request(headers=conditional)
        self.assertEqual(status, 304)
        self.assertEqual(headers["Cache-Control"], "no-cache")
        self.assertEqual(body, b"")

        document.write_text("# 更新后的中文正文\n引用 [8]", encoding="utf-8")
        os.utime(document, (1700000002, 1700000002))
        status, headers, body = request(headers=conditional)
        self.assertEqual(status, 200)
        self.assertIn("更新后的中文正文", body.decode("utf-8"))
        status, headers, body = request("HEAD")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "text/plain; charset=utf-8")
        self.assertEqual(headers["Cache-Control"], "no-cache")
        self.assertEqual(body, b"")
