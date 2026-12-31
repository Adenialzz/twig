"""用临时知识库验证外部资源分类约束。"""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import lint


class ResourceTypeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for folder in ("source/notes", "wiki/cards", "wiki/topics"):
            (self.root / folder).mkdir(parents=True)
        (self.root / "wiki/topics/agent.md").write_text("# Agent", encoding="utf-8")
        self.doc = dict(doc_id="eeeeee", doc_type="external_resource", resource_type="paper",
                        title="资源", source="https://example.org/resource", topics=["agent"],
                        ingested_at="2026-10-04")
        self.card = "# 资源\n- **resource_type**: paper\n" + "\n".join(lint.EXT_SECTIONS)
        for name, value in dict(REPO=self.root, INDEX=self.root / "wiki/index.json",
                                CARDS_DIR=self.root / "wiki/cards", TOPICS_DIR=self.root / "wiki/topics",
                                USER_NOTES_DIR=self.root / "source/notes").items():
            self.enterContext(patch.object(lint, name, value))

    def run_lint(self):
        (self.root / "wiki/index.json").write_text(json.dumps(
            {"documents": [self.doc], "topics": [{"slug": "agent"}]}, ensure_ascii=False), encoding="utf-8")
        (self.root / "wiki/cards/eeeeee-资源.md").write_text(self.card, encoding="utf-8")
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = lint.main()
        return code, output.getvalue()

    def test_all_five_categories(self):
        for kind in ("paper", "article", "docs", "product", "git_repo"):
            with self.subTest(kind=kind):
                self.doc["resource_type"] = kind
                sections = lint.GIT_REPO_SECTIONS if kind == "git_repo" else lint.EXT_SECTIONS
                self.card = f"# 资源\n- **resource_type**: {kind}\n" + "\n".join(sections)
                self.assertEqual(self.run_lint()[0], 0)

    def test_only_external_articles_allow_empty_topics_among_resources(self):
        self.doc["topics"] = []
        self.assertIn("[doc-field-empty]", self.run_lint()[1])
        self.doc["resource_type"] = "article"
        self.card = self.card.replace("paper", "article")
        self.assertEqual(self.run_lint()[0], 0)
        self.doc.pop("topics")
        self.assertIn("[doc-field-empty]", self.run_lint()[1])

    def test_missing_and_invalid_categories(self):
        for kind in (None, "", "release"):
            with self.subTest(kind=kind):
                self.doc["resource_type"] = kind
                code, report = self.run_lint()
                self.assertEqual(code, 1)
                self.assertIn("[resource-type]", report)
        self.doc.pop("resource_type")
        self.assertIn("[resource-type]", self.run_lint()[1])

    def test_card_category_must_match_once(self):
        original = self.card
        for line in ("", "- **resource_type**: article\n", "- **resource_type**: paper\n" * 2):
            with self.subTest(line=line):
                self.card = original.replace("- **resource_type**: paper\n", line)
                self.assertIn("[card-meta-resource-type]", self.run_lint()[1])

    def test_local_document_has_no_resource_category(self):
        self.doc.update(doc_type="user_note", source="source/notes/资源.md")
        (self.root / self.doc["source"]).write_text("原文", encoding="utf-8")
        self.card = "# 资源\n" + "\n".join(lint.USER_SECTIONS)
        self.assertIn("[resource-type]", self.run_lint()[1])
        self.doc.pop("resource_type")
        self.assertEqual(self.run_lint()[0], 0)
        self.card += "\n- **resource_type**: paper"
        self.assertIn("[card-meta-resource-type]", self.run_lint()[1])

    def test_optional_collections_and_card_consistency(self):
        self.assertEqual(self.run_lint()[0], 0)
        self.doc["collections"] = ["dots", "看山 Agent"]
        self.assertIn("[card-meta-collections]", self.run_lint()[1])
        self.card += "\n- **collections**: [dots, 看山 Agent]"
        self.assertEqual(self.run_lint()[0], 0)
        self.card += "\n- **collections**: [dots, 看山 Agent]"
        self.assertIn("[card-meta-collections]", self.run_lint()[1])
        self.card = self.card.replace("- **collections**: [dots, 看山 Agent]", "- **collections**: [Codex]")
        self.assertIn("[card-meta-collections]", self.run_lint()[1])
        self.doc.pop("collections")
        self.assertIn("[card-meta-collections]", self.run_lint()[1])

    def test_collections_rejects_invalid_and_duplicate_values(self):
        for value in ("dots", [], [""], ["  "], [" dots "], ["dots", "dots"], ["a,b"], ["a[b]"]):
            with self.subTest(value=value):
                self.doc["collections"] = value
                self.assertIn("[collections]", self.run_lint()[1])

    def test_collections_is_available_for_local_documents(self):
        self.doc.update(doc_type="user_note", source="source/notes/资源.md", collections=["dots", "看山 Agent"])
        self.doc.pop("resource_type")
        (self.root / self.doc["source"]).write_text("原文", encoding="utf-8")
        self.card = "# 资源\n- **collections**: [dots, 看山 Agent]\n" + "\n".join(lint.USER_SECTIONS)
        self.assertEqual(self.run_lint()[0], 0)
