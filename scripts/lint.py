"""agentic-wiki wiki 硬规则 lint。运行：uv run python scripts/lint.py

覆盖 schema FK、文件系统对齐、卡片小节结构等机械可判的检查。
语义级检查（卡片是否写得好、相关性是否合理、脉络是否最新）不在此脚本里，由 lint skill 主导。
"""
from __future__ import annotations

import json
import re
import sys
from datetime import datetime
from collections import Counter
from pathlib import Path

import yaml

from cli.index import slugify

from backend.storage import library_root

REPO = library_root()
INDEX = REPO / "wiki" / "index.json"
CARDS_DIR = REPO / "wiki" / "cards"
TOPICS_DIR = REPO / "wiki" / "topics"
USER_NOTES_DIR = REPO / "source/notes"

DOC_ID_RE = re.compile(r"^[a-z0-9]{6}$")
CARD_NAME_RE = re.compile(r"^([a-z0-9]{6})-(.*)\.md$")
URL_RE = re.compile(r"^https?://")

RESOURCE_TYPES = {"paper", "article", "docs", "product", "git_repo"}

REQUIRED_DOC_FIELDS = ["doc_id", "doc_type", "title", "topics", "source", "ingested_at"]
EXT_SECTIONS = [
    "## 体裁 / 深度",
    "## 覆盖范围",
    "## 核心观点 / 结论",
    "## 关键术语",
    "## 与其他 doc 的关系",
    "## 未涉及 / 何时需回抓",
]
GIT_REPO_SECTIONS = [
    "## 定位与架构概览",
    "## 关键技术点拆解",
    "## 关键术语",
    "## 与其他 doc 的关系",
    "## 未覆盖范围",
]
USER_SECTIONS = ["## TL;DR", "## 覆盖范围", "## 关键术语", "## 与其他 doc 的关系"]


def _iso_time(value: str) -> bool:
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return False
    return parsed.tzinfo is not None


class Report:
    def __init__(self) -> None:
        self.errors: list[tuple[str, str]] = []
        self.warnings: list[tuple[str, str]] = []

    def error(self, code: str, msg: str) -> None:
        self.errors.append((code, msg))

    def warn(self, code: str, msg: str) -> None:
        self.warnings.append((code, msg))


def check_article(path: Path, doc: dict, report: Report) -> None:
    """文章原文的元信息与收录索引必须一致；只检查，不改写。"""
    text = path.read_text(encoding="utf-8")
    match = re.match(r"\A---\n(.*?)\n---(?:\n|$)", text, re.DOTALL)
    try:
        metadata = yaml.safe_load(match.group(1)) if match else None
    except yaml.YAMLError as exc:
        report.error("article-frontmatter", f"{doc['doc_id']} YAML 无效: {exc}")
        return
    if not isinstance(metadata, dict):
        report.error("article-frontmatter", f"{doc['doc_id']} 缺少 YAML 元信息对象")
        return
    for field in ("title", "abstract"):
        if not isinstance(metadata.get(field), str) or not metadata[field].strip():
            report.error("article-field", f"{doc['doc_id']} {field} 必须是非空字符串")
    for field in ("topics", "contributors"):
        value = metadata.get(field)
        if (not isinstance(value, list) or not value
                or any(not isinstance(item, str) or not item.strip() for item in value)):
            report.error("article-field", f"{doc['doc_id']} {field} 必须是非空字符串列表")
    for field in ("title", "topics"):
        if metadata.get(field) != doc.get(field):
            report.error("article-index-mismatch", f"{doc['doc_id']} {field} 与索引不一致，请重新 ingest")
    if metadata.get("status") not in ("draft", "final"):
        report.error("article-status", f"{doc['doc_id']} status 必须是 draft 或 final")
    times = {}
    for field in ("create_time", "update_time"):
        value = metadata.get(field)
        try:
            value = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            report.error("article-time", f"{doc['doc_id']} {field} 必须是 ISO 8601 时间")
            continue
        if value.tzinfo is None:
            report.error("article-time", f"{doc['doc_id']} {field} 必须包含时区")
        else:
            times[field] = value
    if len(times) == 2 and times["update_time"] < times["create_time"]:
        report.error("article-time", f"{doc['doc_id']} update_time 早于 create_time")


def main() -> int:
    r = Report()
    idx = json.loads(INDEX.read_text(encoding="utf-8"))
    docs = idx["documents"]
    topics = idx["topics"]

    # --- schema 内部一致 ---
    doc_id_cnt = Counter(d["doc_id"] for d in docs)
    for did, c in doc_id_cnt.items():
        if c > 1:
            r.error("doc-id-dup", f"doc_id {did} 出现 {c} 次")
    for d in docs:
        if not DOC_ID_RE.match(d["doc_id"]):
            r.error("doc-id-format", f"doc_id {d['doc_id']} 不符合 6 位小写字母数字")
        topics_optional = d.get("doc_type") == "user_note" or (
            d.get("doc_type") == "external_resource" and d.get("resource_type") == "article"
        )
        for f in REQUIRED_DOC_FIELDS:
            if f == "topics" and topics_optional and d.get(f) == []:
                continue
            if not d.get(f):
                r.error("doc-field-empty", f"{d['doc_id']} 字段 {f} 空")

    topic_slug_cnt = Counter(t["slug"] for t in topics)
    for slug, c in topic_slug_cnt.items():
        if c > 1:
            r.error("topic-slug-dup", f"Topic.slug {slug} 出现 {c} 次")
    topic_slugs = set(topic_slug_cnt)
    doc_ids = set(doc_id_cnt)

    for d in docs:
        for topic in d.get("topics", []):
            if topic not in topic_slugs:
                r.error("topic-fk", f"{d['doc_id']}.topics 含不存在的 slug {topic}")
        for rid in d.get("related_to", []):
            if rid not in doc_ids:
                r.error("related-fk", f"{d['doc_id']}.related_to 含不存在的 doc_id {rid}")

    # --- doc_type ↔ source ---
    for d in docs:
        src = d["source"]
        if d["doc_type"] == "user_note":
            if not src.startswith("source/notes/") or not src.endswith(".md"):
                r.error("source-format", f"{d['doc_id']} user_note 的 source 应是 source/notes/*.md: {src!r}")
            elif not (REPO / src).is_file():
                r.error("source-missing", f"{d['doc_id']} user_note 的 source 文件不存在: {src}")
        elif d["doc_type"] == "article":
            parts = Path(src).parts
            if (len(parts) < 3 or parts[:2] != ("source", "articles")
                    or ".." in parts or not src.endswith(".md")):
                r.error("source-format", f"{d['doc_id']} article 的 source 应在 source/articles/ 下: {src!r}")
            elif not (REPO / src).is_file():
                r.error("source-missing", f"{d['doc_id']} 文章原文不存在: {src}")
            else:
                check_article(REPO / src, d, r)
        elif d["doc_type"] == "external_resource":
            if not URL_RE.match(src):
                r.error("source-format", f"{d['doc_id']} external_resource 的 source 应是 http(s) URL: {src!r}")
        else:
            r.error("doc-type", f"{d['doc_id']} 未知 doc_type: {d['doc_type']!r}")

    # --- 资料集、外部资源分类、自环与时间字段 ---
    for d in docs:
        if d["doc_id"] in d.get("related_to", []):
            r.error("self-relation", f"{d['doc_id']} related_to 包含自身")
        if "project" in d:
            r.error("project-deprecated", f"{d['doc_id']} 不再使用 project 字段，请改用 collections")
        if "collection" in d:
            r.error("collection-deprecated", f"{d['doc_id']} 请将单值 collection 改为列表 collections")
        updated = d.get("updated_at")
        if updated is not None:
            if not isinstance(updated, str) or not _iso_time(updated):
                r.error("updated-at", f"{d['doc_id']} updated_at 必须是含时区 ISO 8601 时间戳: {updated!r}")
            elif d.get("ingested_at") and _iso_time(d["ingested_at"]) and datetime.fromisoformat(updated) < datetime.fromisoformat(d["ingested_at"]):
                r.error("updated-at", f"{d['doc_id']} updated_at 早于 ingested_at")
        collections = d.get("collections")
        if collections is not None:
            if (not isinstance(collections, list) or not collections
                    or any(not isinstance(c, str) or not c.strip() or c != c.strip() or "\n" in c or "\r" in c or "," in c or "[" in c or "]" in c for c in collections)
                    or len(set(collections)) != len(collections)):
                r.error("collections", f"{d['doc_id']} collections 必须是非空、去重、无首尾空格且不含逗号/方括号的字符串列表: {collections!r}")
        kind = d.get("resource_type")
        if d["doc_type"] == "external_resource":
            if kind not in RESOURCE_TYPES:
                r.error("resource-type", f"{d['doc_id']} external_resource 的 resource_type 必须是 paper/article/docs/product/git_repo: {kind!r}")
        elif kind is not None:
            r.error("resource-type", f"{d['doc_id']} 只有 external_resource 可填写 resource_type")

    # --- 卡片文件系统对齐 ---
    card_by_id: dict[str, list[Path]] = {}
    for f in CARDS_DIR.glob("*.md"):
        m = CARD_NAME_RE.match(f.name)
        if not m:
            r.error("card-name-format", f"卡片文件名不合法: {f.name}")
            continue
        card_by_id.setdefault(m.group(1), []).append(f)

    for d in docs:
        cards = card_by_id.get(d["doc_id"], [])
        if len(cards) == 0:
            r.error("card-missing", f"{d['doc_id']} 没有对应卡片")
        elif len(cards) > 1:
            names = ", ".join(c.name for c in cards)
            r.error("card-multi", f"{d['doc_id']} 匹配到 {len(cards)} 张卡片: {names}")

    for cid in card_by_id:
        if cid not in doc_ids:
            r.error("card-orphan", f"卡片 doc_id={cid} 在 schema 里不存在")

    # --- topic 文件对齐 ---
    topic_files = {f.stem: f for f in TOPICS_DIR.glob("*.md")}
    for t in topics:
        if t["slug"] not in topic_files:
            r.error("topic-missing", f"Topic {t['slug']} 缺少 wiki/topics/{t['slug']}.md")
    for n in topic_files:
        if n not in topic_slugs:
            r.error("topic-orphan", f"孤儿 topic 页: wiki/topics/{n}.md")

    # --- source/notes 反向覆盖 ---
    user_note_sources = {d["source"] for d in docs if d["doc_type"] == "user_note"}
    for f in USER_NOTES_DIR.glob("*.md"):
        if f.name == "index.md":
            continue
        rel = f"source/notes/{f.name}"
        if rel not in user_note_sources:
            r.error("user-note-unregistered", f"{rel} 没有对应 Document")

    article_sources = {d["source"] for d in docs if d["doc_type"] == "article"}
    for f in (REPO / "source/articles").rglob("*.md"):
        rel = f.relative_to(REPO).as_posix()
        if rel not in article_sources:
            r.error("article-unregistered", f"{rel} 没有对应 article Document")

    ext_dir = REPO / "source/external"
    if ext_dir.is_dir():
        for folder in sorted(ext_dir.iterdir()):
            if not folder.is_dir():
                continue
            snap = folder / "snapshot.json"
            if not snap.is_file():
                r.warn("external-orphan", f"source/external/{folder.name} 缺少 snapshot.json")
                continue
            try:
                meta = json.loads(snap.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                r.warn("external-orphan", f"source/external/{folder.name}/snapshot.json 解析失败")
                continue
            if meta.get("doc_id") not in doc_ids:
                r.warn("external-orphan", f"source/external/{folder.name} 的 doc_id={meta.get('doc_id')!r} 不在索引中")

    # --- 卡片内容合规 ---
    doc_by_id = {d["doc_id"]: d for d in docs}
    for did, cards in card_by_id.items():
        if len(cards) != 1 or did not in doc_by_id:
            continue
        d = doc_by_id[did]
        f = cards[0]
        text = f.read_text(encoding="utf-8")
        lines = text.splitlines()

        h1 = next((ln for ln in lines if ln.startswith("# ")), None)
        if h1 is None:
            r.error("card-h1-missing", f"{f.name} 缺少一级标题")
        else:
            h1_text = h1[2:].strip()
            if h1_text != d["title"]:
                r.error("card-h1-mismatch", f"{f.name} H1 '{h1_text}' != title '{d['title']}'")

        kinds = re.findall(r"^- \*\*resource_type\*\*: (.*)$", text, re.MULTILINE)
        expected = [d.get("resource_type")] if d["doc_type"] == "external_resource" else []
        if kinds != expected:
            r.error("card-meta-resource-type", f"{f.name} resource_type 元信息与索引不符")
        card_collections = re.findall(r"^- \*\*collections\*\*: (.*)$", text, re.MULTILINE)
        expected = [f"[{', '.join(d['collections'])}]"] if d.get("collections") else []
        if card_collections != expected or re.search(r"^- \*\*collection\*\*: ", text, re.MULTILINE):
            r.error("card-meta-collections", f"{f.name} collections 元信息与索引不符")

        m = CARD_NAME_RE.match(f.name)
        got_slug = m.group(2) if m else ""
        want_slug = slugify(d["title"])
        if got_slug != want_slug:
            r.warn("slug-drift", f"{f.name} 文件名 slug='{got_slug}' 当前 title slug='{want_slug}'")

        if d["doc_type"] == "external_resource":
            sections = GIT_REPO_SECTIONS if d.get("resource_type") == "git_repo" else EXT_SECTIONS
        elif d["doc_type"] == "user_note":
            sections = ["## TL;DR"]
        else:
            sections = USER_SECTIONS
        missing = [h for h in sections if h not in text]
        if missing:
            r.error("card-section-missing", f"{f.name} 缺少小节: {missing}")

    # --- 报告 ---
    n_cards = sum(len(v) for v in card_by_id.values())
    print("=== wiki lint ===")
    print(f"docs={len(docs)} topics={len(topics)} cards={n_cards} topic_pages={len(topic_files)}")
    print()
    print(f"ERRORS ({len(r.errors)}):")
    for code, msg in r.errors:
        print(f"  [{code}] {msg}")
    print()
    print(f"WARNINGS ({len(r.warnings)}):")
    for code, msg in r.warnings:
        print(f"  [{code}] {msg}")

    return 1 if r.errors else 0


if __name__ == "__main__":
    sys.exit(main())
