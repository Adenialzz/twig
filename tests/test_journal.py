"""随笔读写、冲突检测与路径安全测试（临时目录）。"""
import tempfile
import unittest
from pathlib import Path

from backend.agent import AgentError
from backend.journal import journal


class JournalTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.entry_id = "12345678-1234-1234-1234-123456789abc"

    def test_create_update_conflict_and_list(self):
        initial = journal(self.root, self.entry_id)
        self.assertEqual(initial, {"title": "", "body": "", "revision": ""})
        saved = journal(self.root, self.entry_id, {"title": "今日随笔", "body": "第一段", "revision": ""})
        self.assertEqual(saved["title"], "今日随笔")
        self.assertTrue(saved["revision"])
        rows = journal(self.root)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["preview"], "第一段")
        with self.assertRaises(AgentError) as caught:
            journal(self.root, self.entry_id, {"title": "旧版", "body": "冲突", "revision": "stale"})
        self.assertEqual(caught.exception.status, 409)

    def test_search_title_and_full_body(self):
        body = "开头" * 1100 + "\n\n山里的松鼠"
        saved = journal(self.root, self.entry_id, {"title": "旅行", "body": body, "revision": ""})
        self.assertEqual(journal(self.root, query="旅行")[0]["id"], self.entry_id)
        self.assertIn("松鼠", journal(self.root, query="松鼠")[0]["preview"])
        journal(self.root, self.entry_id, {**saved, "body": "回家了"})
        self.assertEqual(journal(self.root, query="松鼠"), [])

    def test_preview_omits_duplicate_title_and_keeps_source_intact(self):
        body = "## 今日随笔\n\n### 散步\n\n沿着**河边**走，见[路线](https://example.org/map)。"
        saved = journal(self.root, self.entry_id, {"title": "今日随笔", "body": body, "revision": ""})
        row, = journal(self.root)
        self.assertEqual(row["title"], "今日随笔")
        self.assertEqual(row["preview"], "散步 沿着河边走，见路线。")
        self.assertEqual(journal(self.root, self.entry_id), saved)
        self.assertEqual(saved["body"], body)

    def test_untitled_preview_uses_first_visible_line_and_refreshes_after_edit(self):
        body = "---\n\n```md\n## 示例\n```\n\n> **第一行**\n> 第二行"
        saved = journal(self.root, self.entry_id, {"title": "", "body": body, "revision": ""})
        self.assertEqual(journal(self.root)[0]["preview"], "第一行")
        journal(self.root, self.entry_id, {"title": "", "body": "## " + "字" * 199997, "revision": saved["revision"]})
        self.assertEqual(journal(self.root)[0]["preview"], "字" * 120)

    def test_rejects_bad_id_symlink_and_malformed_entry(self):
        with self.assertRaises(AgentError):
            journal(self.root, "../escape")
        outside = self.root / "outside.md"
        outside.write_text("secret")
        (self.root / "journal").mkdir()
        (self.root / "journal" / f"{self.entry_id}.md").symlink_to(outside)
        with self.assertRaises(AgentError):
            journal(self.root, self.entry_id)
        bad_id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
        (self.root / "journal" / f"{bad_id}.md").write_text("not frontmatter")
        self.assertEqual(journal(self.root), [])
        with self.assertRaises(AgentError) as caught:
            journal(self.root, bad_id)
        self.assertEqual(caught.exception.status, 422)


if __name__ == "__main__":
    unittest.main()
