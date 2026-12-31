"""保存用户笔记；网页与对话共用的本地登记入口。"""

import argparse
import hashlib
import json
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path

import yaml

from backend.file_writes import wiki_write_lock, write_files
from cli.index import ROOT, slugify


def normalize_collections(value) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise ValueError("资料集必须是列表。")
    result = []
    for item in value:
        if not isinstance(item, str):
            raise ValueError("资料集名称必须是文本。")
        name = item.strip()
        if not name or len(name) > 60 or "\n" in name or "\r" in name or "," in name or "[" in name or "]" in name:
            raise ValueError("资料集名称须为单行非空文本，最多 60 字，不能包含逗号或方括号。")
        if name not in result:
            result.append(name)
    return result


def create_note(root: Path, payload: dict) -> dict:
    draft_id = payload.get("draft_id")
    receipt = None
    if draft_id is not None:
        if not isinstance(draft_id, str) or not re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', draft_id):
            raise ValueError("草稿标识无效。")
        receipt = root / '.agent-wiki/note-drafts' / f'{draft_id}.json'
    fields = {}
    for name in ("content", "title", "summary"):
        value = payload.get(name, "")
        if not isinstance(value, str):
            raise ValueError(f"{name} 必须是文本。")
        fields[name] = value.strip()
    content, title = fields["content"], fields["title"]
    collections = normalize_collections(payload.get("collections"))
    if not content or len(content) > 20000:
        raise ValueError("请填写正文，最多 20000 字。")
    if len(title) > 80 or "\n" in title or "\r" in title:
        raise ValueError("标题须为一行，最多 80 字。")
    title = title or re.sub(r"[#*>`\[\]]", "", content.splitlines()[0]).strip()[:40] or "笔记"
    slug = slugify(title, "笔记")
    # 标题已有独立字段；粘贴完整 Markdown 时去掉正文开头的同名标题。
    heading = re.match(r'\A\s*# ([^\r\n]+)\r?\n', content)
    if heading and heading[1].strip() == title:
        content = content[heading.end():].lstrip('\r\n')
    if not content.strip():
        raise ValueError('请填写标题之外的正文。')
    with wiki_write_lock(root):
        if receipt is not None and receipt.exists():
            return json.loads(receipt.read_text())
        index_path = root / "wiki/index.json"
        index = json.loads(index_path.read_text())
        ids = {d["doc_id"] for d in index["documents"]}
        while True:
            doc_id = secrets.token_hex(3)
            source = f"source/notes/{slug.lstrip('.') or '笔记'}-{doc_id}.md"
            card = f"wiki/cards/{doc_id}-{slug}.md"
            if doc_id not in ids and not (root / source).exists() and not (root / card).exists():
                break
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        meta = {"create_time": now}
        original = "---\n" + yaml.safe_dump(meta, allow_unicode=True, sort_keys=False) + f"---\n\n# {title}\n\n{content}\n"
        summary = fields["summary"] or "正文预览（待整理）：" + content.split("\n\n", 1)[0][:200]
        collection_line = f"- **collections**: [{', '.join(collections)}]\n" if collections else ""
        card_text = f"# {title}\n\n- **type**: user_note\n- **topics**: []\n{collection_line}- **source**: {source}\n\n## TL;DR\n\n{summary}\n\n[完整原文](<../../{source}>)\n"
        document = dict(doc_id=doc_id, doc_type="user_note", title=title, topics=[], source=source,
                        ingested_at=now, updated_at=now, source_created_at=now, related_to=[])
        if collections:
            document["collections"] = collections
        index["documents"].append(document)
        maintenance_path = root / "wiki/maintenance.json"
        maintenance = json.loads(maintenance_path.read_text()) if maintenance_path.exists() else {"version": 1, "documents": {}, "external_resources": {}}
        revision = hashlib.sha256(original.encode()).hexdigest()
        maintenance["documents"][doc_id] = dict(source_sha256=revision, maintained_at=now)
        log_path = root / "wiki/CHANGELOG.md"
        log = log_path.read_text()
        entry = (f"## {now[:10]} — 记录笔记\n\n- 新增：[{title}](<cards/{Path(card).name}>)（`{doc_id}`），"
                 "保存用户自己的记录及最小卡片，主题与关联留待整理。"
                 "登记基线仅对应原文与卡片一致性，不表示观点已核验。\n\n")
        position = log.find("\n## ")
        position = position + 1 if position >= 0 else len(log)
        log = log[:position] + "\n" + entry + log[position:]
        writes = {root / source: original, root / card: card_text, index_path: json.dumps(index, ensure_ascii=False, indent=2) + "\n",
                  maintenance_path: json.dumps(maintenance, ensure_ascii=False, indent=2) + "\n", log_path: log}
        result = {**document, "revision": revision}
        if receipt is not None:
            # 与原文一起落盘：首次响应丢失后，重试仍返回同一篇笔记和最初的版本。
            writes[receipt] = json.dumps(result, ensure_ascii=False) + '\n'
        write_files(writes)
        return result


def main():
    parser = argparse.ArgumentParser(description="记录一篇笔记并登记到 wiki")
    parser.add_argument("--content", required=True)
    for name in ("title", "summary"):
        parser.add_argument("--" + name, default="")
    parser.add_argument("--collection", dest="collections", action="append", default=[])
    document = create_note(ROOT, vars(parser.parse_args()))
    print(json.dumps(document, ensure_ascii=False))


if __name__ == "__main__":
    main()
