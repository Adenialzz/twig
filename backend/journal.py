"""独立随笔，每篇保存为带标题元信息的 Markdown。"""
import hashlib
import json
import logging
import re
from functools import lru_cache
from pathlib import Path
from threading import Lock

from backend.agent import AgentError
from backend.file_writes import write_files
from backend.preview import markdown_lines

_lock = Lock()
_id = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")


def _entry(path):
    raw = path.read_bytes()
    header, body = raw.decode().split("\n---\n", 1)
    title = json.loads(header.removeprefix("---\ntitle: "))
    return dict(title=title, body=body, revision=hashlib.sha256(raw).hexdigest())


@lru_cache(maxsize=512)
def _preview(title, prefix):
    lines = markdown_lines(prefix)
    first = next(lines, "")
    if title and first == title:
        first = next(lines, "")
    # 无标题随笔用第一条可见行充当列表标题。
    text = " ".join([first, *lines]) if title else first
    return text[:120].rstrip()


def journal(root: Path, entry_id=None, payload=None):
    directory = root / "journal"
    with _lock:
        if directory.is_symlink() or not directory.resolve().is_relative_to(root.resolve()):
            raise AgentError("随笔路径无效。")
        if entry_id is None and payload is None:
            rows = []
            for path in directory.glob("*.md"):
                if not _id.fullmatch(path.stem) or path.is_symlink():
                    continue
                try:
                    entry = _entry(path)
                except (ValueError, UnicodeDecodeError):
                    logging.warning("Skipping malformed journal entry: %s", path.name)
                    continue
                # 列表在自动保存后会刷新，只解析并缓存每篇开头的一小段。
                preview = _preview(entry["title"].strip(), entry["body"][:2048])
                rows.append(dict(id=path.stem, title=entry["title"], preview=preview,
                                 modified=path.stat().st_mtime))
            return sorted(rows, key=lambda row: row["modified"], reverse=True)
        if not isinstance(entry_id, str) or not _id.fullmatch(entry_id):
            raise AgentError("随笔编号无效。")
        path = directory / f"{entry_id}.md"
        if path.is_symlink():
            raise AgentError("随笔路径无效。")
        if path.exists():
            try:
                entry = _entry(path)
            except (ValueError, UnicodeDecodeError):
                raise AgentError("随笔文件格式无效。", 422) from None
        else:
            entry = dict(title="", body="", revision="")
        if payload is None:
            return entry
        title, body = payload.get("title"), payload.get("body")
        if not isinstance(title, str) or len(title) > 200 or not isinstance(body, str) or len(body) > 200000:
            raise AgentError("随笔标题或正文无效。")
        if (title, body) == (entry["title"], entry["body"]):
            return entry
        if payload.get("revision") != entry["revision"]:
            raise AgentError("随笔已在其他页面修改，请保留当前内容后重新打开。", 409)
        write_files({path: f"---\ntitle: {json.dumps(title, ensure_ascii=False)}\n---\n{body}"})
        return _entry(path)
