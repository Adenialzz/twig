"""用临时知识库验证维护状态，不触碰用户原文。"""
import contextlib
import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import check_maintenance as maintenance


class MaintenanceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        for folder in ("source/notes", "wiki/cards", "wiki/topics", "evals"):
            (self.root / folder).mkdir(parents=True)
        self.docs = [
            {"doc_id": did, "doc_type": "user_note", "source": f"source/notes/{did}.md",
             "topics": ["topic"], "related_to": related}
            for did, related in (("aaaaaa", ["bbbbbb"]), ("bbbbbb", []), ("cccccc", ["aaaaaa"]))
        ]
        self.docs.append({"doc_id": "eeeeee", "doc_type": "external_resource",
                          "source": "https://example.org/note", "topics": ["topic"], "related_to": []})
        self.state = {"version": 1, "documents": {}, "external_resources": {}}
        for doc in self.docs[:3]:
            path = self.root / doc["source"]
            path.write_text("原文第一版", encoding="utf-8")
            (self.root / f"wiki/cards/{doc['doc_id']}-card.md").write_text("卡片", encoding="utf-8")
            self.state["documents"][doc["doc_id"]] = {
                "source_sha256": maintenance.source_hash(path), "maintained_at": "2026-10-04T00:00:00+08:00"
            }
        self.write("wiki/index.json", {"documents": self.docs, "topics": [{"slug": "topic"}]})
        self.write_state()
        self.write("evals/query-regression.json", {"cases": [
            {"id": "Q01", "required_source_groups": [["bbbbbb"]], "optional_sources": []},
            {"id": "Q02", "required_source_groups": [["eeeeee"]], "optional_sources": ["cccccc"]},
            {"id": "Q03", "required_source_groups": [["eeeeee"]], "optional_sources": []},
        ]})

    def write(self, name, value):
        (self.root / name).write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")

    def write_state(self):
        self.write("wiki/maintenance.json", self.state)

    def scan(self, *, check_remote=False):
        return maintenance.check(self.root, check_remote=check_remote)

    def test_changes_remain_pending_until_explicit_completion(self):
        self.assertEqual(self.scan()["pending"], [])
        state_before = (self.root / "wiki/maintenance.json").read_bytes()
        note = self.root / "source/notes/aaaaaa.md"
        note.write_text("原文第二版", encoding="utf-8")
        for _ in range(2):
            self.assertEqual(self.scan()["pending"][0]["status"], "changed")
        self.assertEqual((self.root / "wiki/maintenance.json").read_bytes(), state_before)
        (self.root / "wiki/cards/aaaaaa-card.md").write_text("卡片只完成了一半", encoding="utf-8")
        self.assertEqual(self.scan()["pending"][0]["status"], "changed")
        self.state["documents"]["aaaaaa"]["source_sha256"] = maintenance.source_hash(note)
        self.write_state()  # 模拟 Agent 完成内容及验证后的显式确认。
        self.assertEqual(self.scan()["pending"], [])

    def test_new_missing_and_rename_do_not_delete_or_reassign(self):
        (self.root / "source/notes/aaaaaa.md").rename(self.root / "source/notes/改名.md")
        before = (self.root / "wiki/index.json").read_bytes()
        items = self.scan()["pending"]
        self.assertEqual({x["status"] for x in items}, {"new", "missing"})
        self.assertEqual(next(x for x in items if x["status"] == "missing")["doc_id"], "aaaaaa")
        self.assertTrue((self.root / "wiki/cards/aaaaaa-card.md").exists())
        self.assertEqual((self.root / "wiki/index.json").read_bytes(), before)

    def test_missing_state_does_not_initialize_by_scanning(self):
        (self.root / "wiki/maintenance.json").unlink()
        self.assertEqual([x["status"] for x in self.scan()["pending"]], ["no_baseline"] * 3)
        self.assertFalse((self.root / "wiki/maintenance.json").exists())

    def test_impact_uses_both_relation_directions_and_regression_sources(self):
        (self.root / "source/notes/aaaaaa.md").write_text("修改", encoding="utf-8")
        report = self.scan()
        item = report["pending"][0]
        self.assertEqual(item["related_doc_ids"], ["bbbbbb", "cccccc"])
        self.assertEqual(item["required_cards"], ["wiki/cards/aaaaaa-card.md"])
        self.assertEqual(item["topic_pages"], ["wiki/topics/topic.md"])
        self.assertEqual(report["regression_cases"], ["Q01", "Q02"])

    def test_source_changed_during_maintenance_stays_pending(self):
        note = self.root / "source/notes/aaaaaa.md"
        note.write_text("已处理第二版", encoding="utf-8")
        processed_hash = self.scan()["pending"][0]["current_sha256"]
        note.write_text("尚未处理第三版", encoding="utf-8")
        self.state["documents"]["aaaaaa"]["source_sha256"] = processed_hash
        self.write_state()
        self.assertEqual(self.scan()["pending"][0]["status"], "changed")

    def test_external_failure_preserves_success_and_is_not_local_freshness(self):
        self.state["external_resources"]["eeeeee"] = {
            "last_attempt": {"at": "2026-10-04", "status": "failed", "note": "403"},
            "last_verified_at": "2026-09-01", "last_verified_source": "https://example.org/note"
        }
        self.write_state()
        before = (self.root / "wiki/maintenance.json").read_bytes()
        report = self.scan()
        self.assertEqual(report["pending"], [])
        record = report["external_resources"][0]["record"]
        self.assertEqual(record["last_attempt"]["status"], "failed")
        self.assertEqual(record["last_verified_at"], "2026-09-01")
        self.assertEqual((self.root / "wiki/maintenance.json").read_bytes(), before)

    def test_git_repo_head_change_requires_review_and_does_not_advance_baseline(self):
        self.docs[-1]["resource_type"] = "git_repo"
        self.write("wiki/index.json", {"documents": self.docs, "topics": [{"slug": "topic"}]})
        old, new = "a" * 40, "b" * 40
        self.state["external_resources"]["eeeeee"] = {
            "last_attempt": {"at": "2026-10-04", "status": "success", "note": "已复核"},
            "last_verified_at": "2026-10-04", "last_verified_source": "https://example.org/note",
            "last_verified_commit": old,
        }
        self.write_state()
        before = (self.root / "wiki/maintenance.json").read_bytes()
        with patch.object(maintenance, "repo_head", return_value=new):
            report = self.scan(check_remote=True)
        item = report["pending"][0]
        self.assertEqual((item["status"], item["verified_commit"], item["current_commit"]),
                         ("changed", old, new))
        self.assertEqual(report["regression_cases"], ["Q02", "Q03"])
        self.assertEqual((self.root / "wiki/maintenance.json").read_bytes(), before)
        with patch.object(maintenance, "repo_head", return_value=old):
            self.assertEqual(self.scan(check_remote=True)["pending"], [])

    def test_git_repo_missing_baseline_and_network_failure(self):
        self.docs[-1]["resource_type"] = "git_repo"
        self.write("wiki/index.json", {"documents": self.docs, "topics": [{"slug": "topic"}]})
        with patch.object(maintenance, "repo_head", return_value="a" * 40):
            self.assertEqual(self.scan(check_remote=True)["pending"][0]["status"], "no_baseline")
        with patch.object(maintenance, "repo_head", side_effect=ValueError("无法连接")):
            item = self.scan(check_remote=True)["pending"][0]
        self.assertEqual((item["status"], item["error"]), ("check_failed", "无法连接"))

    def test_remote_check_is_opt_in_for_api_and_cli(self):
        self.docs[-1]["resource_type"] = "git_repo"
        self.write("wiki/index.json", {"documents": self.docs, "topics": [{"slug": "topic"}]})
        before = (self.root / "wiki/maintenance.json").read_bytes()
        with patch.object(maintenance, "repo_head") as remote:
            self.assertEqual(self.scan()["pending"], [])
            remote.assert_not_called()
        for enabled in (False, True):
            for as_json in (False, True):
                argv = ["check"] + (["--check-remote"] if enabled else []) + (["--json"] if as_json else [])
                with self.subTest(enabled=enabled, as_json=as_json), \
                        patch.object(maintenance, "ROOT", self.root), patch("sys.argv", argv), \
                        patch.object(maintenance, "repo_head", side_effect=ValueError("无法连接")) as remote:
                    output = io.StringIO()
                    with contextlib.redirect_stdout(output):
                        self.assertEqual(maintenance.main(), 1 if enabled else 0)
                    self.assertEqual(remote.call_count, int(enabled))
                    if as_json:
                        report = json.loads(output.getvalue())
                        self.assertEqual(report["check_remote"], enabled)
                        self.assertEqual(len(report["pending"]), int(enabled))
                    else:
                        self.assertIn("已尝试检查" if enabled else "Git 远端 HEAD 未检查", output.getvalue())
        self.assertEqual((self.root / "wiki/maintenance.json").read_bytes(), before)

    def test_repo_head_reads_git_output(self):
        sha = "c" * 40
        output = f"ref: refs/heads/main\tHEAD\n{sha}\tHEAD\n"
        with patch.object(maintenance.subprocess, "run",
                          return_value=subprocess.CompletedProcess([], 0, output, "")) as run:
            self.assertEqual(maintenance.repo_head("https://example.org/repo.git"), sha)
        self.assertEqual(run.call_args.args[0][-2:], ["https://example.org/repo.git", "HEAD"])

    def test_removed_index_record_is_reported_without_cleaning_state(self):
        self.write("wiki/index.json", {"documents": self.docs[1:], "topics": []})
        items = self.scan()["pending"]
        self.assertIn({"status": "orphan_state", "doc_id": "aaaaaa"}, items)
        self.assertIn("aaaaaa", maintenance.read_json(self.root / "wiki/maintenance.json")["documents"])

    def test_cli_exit_codes_and_json(self):
        with patch.object(maintenance, "ROOT", self.root), patch("sys.argv", ["check", "--json"]):
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.assertEqual(maintenance.main(), 0)
            self.assertEqual(json.loads(output.getvalue())["pending"], [])
            (self.root / "source/notes/aaaaaa.md").unlink()
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(maintenance.main(), 1)
            self.state["documents"]["aaaaaa"]["source_sha256"] = "错误哈希"
            self.write_state()
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(maintenance.main(), 2)


if __name__ == "__main__":
    unittest.main()
