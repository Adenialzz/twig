"""eval_query 的 export 防泄题白名单与 summarize 一致性校验测试。"""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from scripts import eval_query


class EvalQueryTests(unittest.TestCase):
    def setUp(self):
        self.suite = {
            "protocol": {"instruction": "仅按 wiki 回答"},
            "cases": [
                {
                    "id": "Q01",
                    "category": "fact",
                    "question": "问题一",
                    "must_include": ["答案要点"],
                    "must_not": ["禁止项"],
                    "required_source_groups": [["abc123"]],
                    "optional_sources": [],
                },
                {
                    "id": "Q02",
                    "category": "fact",
                    "question": "问题二",
                    "must_include": ["要点二"],
                    "must_not": ["禁忌"],
                    "required_source_groups": [["abc123"]],
                    "optional_sources": [],
                },
            ],
        }

    def test_export_whitelists_fields_and_rejects_unknown_case(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            eval_query.export(self.suite, ["Q01"])
        exported = json.loads(buf.getvalue())
        self.assertEqual(exported, [{"case_id": "Q01", "instruction": "仅按 wiki 回答", "question": "问题一"}])
        with self.assertRaisesRegex(ValueError, "未知题号"):
            eval_query.export(self.suite, ["Q99"])

    def test_summarize_counts_and_rejects_inconsistent_records(self):
        with tempfile.TemporaryDirectory() as directory:
            results = Path(directory) / "results.json"
            good = [
                {"case_id": "Q01", "answer": "回答一", "retrieval": "pass", "answer_check": "pass",
                 "evidence": "pass", "outcome": "pass", "failed_criteria": [], "reviewer_notes": ""},
                {"case_id": "Q02", "answer": "回答二", "retrieval": "pass", "answer_check": "pass",
                 "evidence": "pass", "outcome": "pass", "failed_criteria": [], "reviewer_notes": ""},
            ]
            results.write_text(json.dumps(good), encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(eval_query.summarize(self.suite, results), 0)

            # 少一题应返回 1（含未测）
            results.write_text(json.dumps([good[0]]), encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(eval_query.summarize(self.suite, results), 1)

            # 分项含 fail 但 outcome 写成 pass 应报 ValueError
            bad = [{**good[0], "answer_check": "fail"}]
            results.write_text(json.dumps(bad), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "outcome 与分项不一致"):
                eval_query.summarize(self.suite, results)


if __name__ == "__main__":
    unittest.main()
