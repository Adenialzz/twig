"""问答回归辅助工具（不调用模型，也不自动判断语义正确性）。

用法：
  uv run python scripts/eval_query.py check
  uv run python scripts/eval_query.py export --case Q01 Q02 > /tmp/questions.json
  uv run python scripts/eval_query.py summary /tmp/results.json

export 默认导出全部题；每个对象只含 case_id、instruction、question。
每题应在独立会话执行，不向被测 Agent 提供题集或评审标准。
导出仅隔离文件内容，不限制 Agent 读取仓库；评审仍须检查泄题。

results.json 是评审记录的 JSON 数组，每条使用题集 result_template 的字段。
缺失记录或 answer 为 null/空白的记录计为未测；invalid 可没有回答。
评审填写 retrieval、answer_check、evidence、outcome 和失败原因。
同一文件只放同一批测试；重跑时替换该题记录，不追加重复题号。
退出码：0 检查成功/导出成功/全部通过；1 有未通过或未测题；2 输入错误。
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

from cli.index import find_cards

from backend.storage import library_root

REPO = library_root()
DEFAULT_SUITE = REPO / "evals/query-regression.json"
CHECKS = ("retrieval", "answer_check", "evidence")
STATUSES = {"pass", "fail", "unscorable", "invalid"}


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def strings(value: object, label: str, *, empty: bool = False) -> list[str]:
    require(isinstance(value, list), f"{label} 必须是数组")
    require(empty or bool(value), f"{label} 不能为空")
    require(all(isinstance(x, str) and x.strip() for x in value),
            f"{label} 必须包含非空字符串")
    return value


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def load_suite(path: Path) -> dict:
    suite = read_json(path)
    require(isinstance(suite, dict), "题集必须是 JSON 对象")
    protocol = suite.get("protocol")
    require(isinstance(protocol, dict), "缺少 protocol")
    instruction = protocol.get("instruction")
    require(isinstance(instruction, str) and bool(instruction.strip()),
            "缺少统一 instruction")
    cases = suite.get("cases")
    require(isinstance(cases, list) and bool(cases), "cases 必须是非空数组")
    docs = {d["doc_id"]: d for d in read_json(REPO / "wiki/index.json")["documents"]}
    seen = set()
    for case in cases:
        require(isinstance(case, dict), "题目必须是对象")
        for field in ("id", "category", "question"):
            value = case.get(field)
            require(isinstance(value, str) and bool(value.strip()), f"缺少题目 {field}")
        cid = case["id"]
        require(cid not in seen, f"重复题号：{cid}")
        seen.add(cid)
        for field in ("must_include", "must_not"):
            strings(case.get(field), f"{cid}.{field}")
        groups = case.get("required_source_groups")
        require(isinstance(groups, list) and bool(groups), f"{cid} 缺少必要来源组")
        sources = strings(case.get("optional_sources"), f"{cid}.optional_sources", empty=True)[:]
        for group in groups:
            sources.extend(strings(group, f"{cid}.required_source_groups"))
        for did in set(sources):
            require(did in docs, f"{cid} 引用未知文档：{did}")
            require(len(find_cards(did, REPO)) == 1,
                    f"{cid} 文档 {did} 的卡片缺失或不唯一")
            doc = docs[did]
            if doc["doc_type"] in ("user_note", "article"):
                require((REPO / doc["source"]).is_file(), f"{cid} 原文缺失：{doc['source']}")
    return suite


def export(suite: dict, selected: list[str] | None) -> None:
    cases = suite["cases"]
    if selected is not None:
        unknown = set(selected) - {c["id"] for c in cases}
        require(not unknown, f"未知题号：{', '.join(sorted(unknown))}")
        cases = [c for c in cases if c["id"] in selected]
    # 白名单导出，绝不复制来源或答案字段。
    print(json.dumps([
        {"case_id": c["id"], "instruction": suite["protocol"]["instruction"],
         "question": c["question"]}
        for c in cases
    ], ensure_ascii=False, indent=2))


def summarize(suite: dict, path: Path) -> int:
    records = read_json(path)
    require(isinstance(records, list), "评审结果必须是 JSON 数组")
    ids = {c["id"] for c in suite["cases"]}
    outcomes = {}
    details = {}
    answered = 0
    for record in records:
        require(isinstance(record, dict), "评审记录必须是对象")
        cid = record.get("case_id")
        require(isinstance(cid, str) and cid in ids, f"未知结果题号：{cid}")
        require(cid not in outcomes, f"重复评审记录：{cid}")
        for field in (*CHECKS, "outcome"):
            value = record.get(field)
            require(isinstance(value, str) and value in STATUSES,
                    f"{cid}.{field} 必须是 {', '.join(sorted(STATUSES))}")
        answer = record.get("answer")
        require(answer is None or isinstance(answer, str), f"{cid}.answer 必须为字符串或 null")
        reasons = strings(record.get("failed_criteria"), f"{cid}.failed_criteria", empty=True)
        notes = record.get("reviewer_notes")
        require(notes is None or isinstance(notes, str), f"{cid}.reviewer_notes 必须为字符串或 null")
        checks = [record[f] for f in CHECKS]
        outcome = record["outcome"]
        has_answer = bool(answer and answer.strip())
        answered += int(has_answer)
        if outcome == "invalid":
            require(bool(reasons or (notes and notes.strip())), f"{cid} 无效记录需说明原因")
        elif not has_answer:
            require(outcome == "unscorable" and all(s == "unscorable" for s in checks),
                    f"{cid} 无回答，不能记录已完成的评审")
            outcome = "untested"
        else:
            expected = ("invalid" if "invalid" in checks else
                        "fail" if "fail" in checks else
                        "unscorable" if "unscorable" in checks else "pass")
            require(outcome == expected, f"{cid} outcome 与分项不一致，应为 {expected}")
            if outcome == "pass":
                require(not reasons, f"{cid} 标记通过但仍有 failed_criteria")
            else:
                require(bool(reasons or (notes and notes.strip())), f"{cid} 未通过需说明原因")
        outcomes[cid] = outcome
        details[cid] = "；".join(reasons + ([notes.strip()] if notes and notes.strip() else []))

    counts = Counter(outcomes.get(c["id"], "untested") for c in suite["cases"])
    print(f"总题数：{len(ids)}；已记录回答：{answered}")
    labels = {"pass": "通过", "fail": "失败", "unscorable": "不可评估",
              "invalid": "无效", "untested": "未测"}
    print("；".join(f"{label}：{counts[status]}" for status, label in labels.items()))
    for case in suite["cases"]:
        cid = case["id"]
        outcome = outcomes.get(cid, "untested")
        if outcome != "pass":
            print(f"- {cid} {labels[outcome]}：{details.get(cid) or '尚无回答或评审结果'}")
    print("这是人工/Agent 评审结果的汇总，不是脚本自动验证的问答准确率。")
    return 0 if counts["pass"] == len(ids) else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--suite", type=Path, default=DEFAULT_SUITE, help="题集路径（放在子命令前）")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("check", help="检查题目字段与来源文件")
    export_parser = commands.add_parser("export", help="仅导出指令和问题，JSON 输出到 stdout")
    export_parser.add_argument("--case", nargs="+", help="指定题号，默认全部")
    summary_parser = commands.add_parser("summary", help="汇总评审结果，缺题计为未测")
    summary_parser.add_argument("results", type=Path, help="评审记录 JSON 数组")
    args = parser.parse_args()
    try:
        suite = load_suite(args.suite)
        if args.command == "check":
            print(f"检查通过：{len(suite['cases'])} 题，字段、文档引用与来源文件有效。")
        elif args.command == "export":
            export(suite, args.case)
        else:
            return summarize(suite, args.results)
    except (OSError, ValueError) as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
