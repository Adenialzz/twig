"""只读检查原文变化及复核范围。

uv run python scripts/check_maintenance.py [--json] [--check-remote]
退出码：0 无待维护项；1 有待维护项或远端检查失败；2 状态文件或输入错误。
默认不联网，外部资源只展示已有核验记录；--check-remote 比较 Git 远端 HEAD 与已核验 commit。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from cli.index import find_cards

from backend.storage import library_root

ROOT = library_root()


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def source_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def repo_head(url: str) -> str:
    result = subprocess.run(
        ["git", "-c", "credential.interactive=never", "ls-remote", "--symref", url, "HEAD"],
        capture_output=True, text=True, timeout=20,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
    )
    if result.returncode:
        raise ValueError(result.stderr.strip() or f"git ls-remote 退出码 {result.returncode}")
    for line in result.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) == 2 and parts[1] == "HEAD" and re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", parts[0]):
            return parts[0]
    raise ValueError("远端未返回 HEAD commit")


def check(root: Path, *, check_remote: bool = False) -> dict:
    index = read_json(root / "wiki/index.json")
    docs = {d["doc_id"]: d for d in index["documents"]}
    state_path = root / "wiki/maintenance.json"
    state = read_json(state_path) if state_path.exists() else {
        "version": 1, "documents": {}, "external_resources": {}
    }
    if not isinstance(state, dict) or state.get("version") != 1:
        raise ValueError("maintenance.json 需要 version=1")
    baselines = state.get("documents")
    external = state.get("external_resources")
    if not isinstance(baselines, dict) or not isinstance(external, dict):
        raise ValueError("documents 和 external_resources 必须是对象")
    for did, entry in baselines.items():
        if (not isinstance(entry, dict)
                or not isinstance(entry.get("source_sha256"), str)
                or not re.fullmatch(r"[0-9a-f]{64}", entry["source_sha256"])
                or not isinstance(entry.get("maintained_at"), str)
                or not entry["maintained_at"].strip()):
            raise ValueError(f"{did} 的本地基线缺少有效 source_sha256 / maintained_at")
    for did, entry in external.items():
        attempt = entry.get("last_attempt") if isinstance(entry, dict) else None
        if (not isinstance(attempt, dict)
                or attempt.get("status") not in ("success", "failed")
                or not isinstance(attempt.get("at"), str) or not attempt["at"].strip()
                or not isinstance(attempt.get("note"), str) or not attempt["note"].strip()):
            raise ValueError(f"{did} 的外部记录需要 last_attempt.at / status / note")
        commit = entry.get("last_verified_commit")
        if commit is not None and (not isinstance(commit, str)
                                   or not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", commit)):
            raise ValueError(f"{did} 的 last_verified_commit 无效")

    items = []
    def impact(doc):
        did = doc["doc_id"]
        related = set(doc.get("related_to", []))
        related.update(other_id for other_id, other in docs.items()
                       if did in other.get("related_to", []))
        related.discard(did)
        related &= docs.keys()
        return {
            "required_cards": [str(p.relative_to(root)) for p in find_cards(did, root)],
            "related_doc_ids": sorted(related),
            "topic_pages": [f"wiki/topics/{t}.md" for t in sorted(doc["topics"])],
        }

    registered = set()
    unchanged = 0
    for did, doc in docs.items():
        if doc["doc_type"] not in ("user_note", "article"):
            continue
        source = doc["source"]
        registered.add(source)
        path = root / source
        old_hash = baselines.get(did, {}).get("source_sha256")
        current_hash = source_hash(path) if path.is_file() else None
        status = ("missing" if current_hash is None else
                  "no_baseline" if old_hash is None else
                  "changed" if current_hash != old_hash else "unchanged")
        if status == "unchanged":
            unchanged += 1
            continue
        items.append({
            "status": status, "doc_id": did, "source": source,
            "previous_sha256": old_hash, "current_sha256": current_hash,
            **impact(doc),
        })

    for did, doc in docs.items():
        if not check_remote or doc["doc_type"] != "external_resource" or doc.get("resource_type") != "git_repo":
            continue
        verified = external.get(did, {}).get("last_verified_commit")
        try:
            current = repo_head(doc["source"])
            status = "no_baseline" if verified is None else "changed" if current != verified else None
            if status:
                items.append({"status": status, "doc_id": did, "source": doc["source"],
                              "verified_commit": verified, "current_commit": current, **impact(doc)})
        except (OSError, subprocess.TimeoutExpired, ValueError) as exc:
            items.append({"status": "check_failed", "doc_id": did, "source": doc["source"],
                          "verified_commit": verified, "error": str(exc), **impact(doc)})

    local_paths = [p for p in (root / "source/notes").glob("*.md") if p.name != "index.md"]
    local_paths.extend((root / "source/articles").rglob("*.md"))
    for path in sorted(local_paths):
        source = str(path.relative_to(root))
        if source not in registered:
            items.append({"status": "new", "source": source,
                          "current_sha256": source_hash(path)})
    for section, kinds in ((baselines, ("user_note", "article")), (external, ("external_resource",))):
        for did in sorted(section):
            if did not in docs or docs[did]["doc_type"] not in kinds:
                items.append({"status": "orphan_state", "doc_id": did})

    affected = set()
    for item in items:
        if "doc_id" in item:
            affected.add(item["doc_id"])
        affected.update(item.get("related_doc_ids", []))
    suite_path = root / "evals/query-regression.json"
    regression = None
    if suite_path.exists():
        regression = []
        for case in read_json(suite_path)["cases"]:
            sources = set(case["optional_sources"])
            for group in case["required_source_groups"]:
                sources.update(group)
            if sources & affected:
                regression.append(case["id"])
    return {
        "check_remote": check_remote,
        "unchanged": unchanged, "pending": items,
        "regression_cases": regression,
        "external_resources": [
            {"doc_id": did, "source": doc["source"], "record": external.get(did)}
            for did, doc in docs.items() if doc["doc_type"] == "external_resource"
        ],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="输出结构化报告及当前原文哈希")
    parser.add_argument("--check-remote", action="store_true", help="联网检查已收录 Git 仓库的远端 HEAD（默认跳过）")
    args = parser.parse_args()
    try:
        report = check(ROOT, check_remote=args.check_remote)
    except (OSError, ValueError) as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(f"本地未变更：{report['unchanged']}；待维护：{len(report['pending'])}")
        names = {"new": "新增未登记", "changed": "原文变化", "missing": "原文缺失",
                 "no_baseline": "缺少完成基线", "orphan_state": "孤立维护记录",
                 "check_failed": "远端检查失败"}
        for item in report["pending"]:
            print(f"- {names[item['status']]}：{item.get('doc_id', '')} {item.get('source', '')}")
            if "required_cards" in item:
                print("  必查卡片：" + (", ".join(item["required_cards"]) or "缺失，请跑 wiki-lint"))
                print("  主题候选：" + ", ".join(item["topic_pages"]))
                print("  关联候选：" + (", ".join(item["related_doc_ids"]) or "无"))
            if "current_commit" in item:
                print("  Git commit：" + str(item["verified_commit"]) + " → " + item["current_commit"])
            if "error" in item:
                print("  错误：" + item["error"])
        cases = report["regression_cases"]
        print("回归候选：" + ("未找到题集" if cases is None else ", ".join(cases) or "无匹配题"))
        remote_status = "Git 远端 HEAD 已尝试检查，失败见待维护项" if report["check_remote"] else "Git 远端 HEAD 未检查"
        print(f"外部资源已有核验记录（普通资源未抓取，{remote_status}）：")
        for item in report["external_resources"]:
            record = item["record"]
            status = record["last_attempt"]["status"] if record else "尚无核验记录"
            print(f"- {item['doc_id']}：{status}")
        print("扫描未修改任何基线；候选列表用于复核，不表示全部需要重写。")
    return 1 if report["pending"] else 0


if __name__ == "__main__":
    sys.exit(main())
