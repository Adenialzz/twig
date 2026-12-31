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
