"""工作台项目目录内的只读文件与图片读取。"""
from __future__ import annotations

import hashlib
import os
import time
from functools import lru_cache
from heapq import nsmallest
from pathlib import Path
from urllib.parse import unquote, urlsplit

from backend.agent import AgentError

MAX_TEXT_BYTES = 1_000_000
MAX_IMAGE_BYTES = 20_000_000
MAX_DIR_ENTRIES = 500

BLOCKED_PARTS = {".git", ".agent-wiki"}
BLOCKED_REL_PATHS = {("wiki", "annotations.json")}
IGNORED_DIRS = {"node_modules", "__pycache__", ".venv", ".pytest_cache", ".mypy_cache", ".ruff_cache"}

IMAGE_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".bmp": "image/bmp",
    ".ico": "image/x-icon",
    ".avif": "image/avif",
}

LANGUAGE_MAP = {
    ".py": "python",
    ".ts": "typescript",
    ".tsx": "typescript",
    ".mts": "typescript",
    ".cts": "typescript",
    ".js": "javascript",
    ".jsx": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".json": "json",
    ".css": "css",
    ".html": "xml",
    ".htm": "xml",
    ".xml": "xml",
    ".yaml": "yaml",
    ".yml": "yaml",
    ".sh": "bash",
    ".bash": "bash",
    ".zsh": "bash",
    ".rs": "rust",
    ".go": "go",
    ".sql": "sql",
    ".c": "cpp",
    ".cc": "cpp",
    ".cpp": "cpp",
    ".cxx": "cpp",
    ".h": "cpp",
    ".hpp": "cpp",
    ".diff": "diff",
    ".patch": "diff",
    ".md": "markdown",
    ".markdown": "markdown",
}


def resolve_workspace_path(root: Path, raw: str, *, allow_root: bool = False) -> tuple[Path, str]:
    root = Path(root).resolve()
    text = (raw or "").strip()
    if text.startswith("file://"):
        text = unquote(urlsplit(text).path)
    if "\x00" in text:
        raise AgentError("文件路径无效。")
    if not text or text == ".":
        if allow_root:
            return root, ""
        raise AgentError("缺少文件路径。")
    target = Path(text)
    candidate = target.resolve() if target.is_absolute() else (root / target).resolve()
    if not candidate.is_relative_to(root):
        raise AgentError("只能访问当前项目目录内的文件。", 403)
    rel_parts = candidate.relative_to(root).parts
    if any(part in BLOCKED_PARTS for part in rel_parts) or rel_parts in BLOCKED_REL_PATHS:
        raise AgentError("不允许访问该内部目录或受保护文件。", 403)
    return candidate, candidate.relative_to(root).as_posix() if rel_parts else ""


def _entry_media(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix in IMAGE_MIME:
        return "image"
    if suffix in (".md", ".markdown"):
        return "markdown"
    return "text"


@lru_cache(maxsize=8)
def _workspace_paths(root, interval):
    paths = []
    for folder, dirs, files in os.walk(root):
        base = Path(folder)
        dirs[:] = [d for d in dirs if d not in BLOCKED_PARTS | IGNORED_DIRS and not (base / d).is_symlink()]
        for name in dirs + files:
            path = base / name
            rel = path.relative_to(root)
            if rel.parts in BLOCKED_REL_PATHS or path.is_symlink():
                continue
            if path.is_dir() or path.is_file():
                paths.append((rel.as_posix(), "dir" if path.is_dir() else "file"))
    return paths


def search_workspace_files(root: Path, query: str):
    root = root.resolve()
    q = query.strip().lower()
    words = q.split()
    if not q:
        return list_workspace_dir(root)

    def candidates():
        for path, kind in _workspace_paths(root, int(time.monotonic() // 15)):
            text = path.lower()
            name = text.rsplit("/", 1)[-1]
            if q == name or q == text:
                rank = 0
            elif name.startswith(q) or text.startswith(q):
                rank = 1
            elif q in text:
                rank = 2
            elif all(word in text for word in words):
                rank = 3
            else:
                chars = iter(text)
                if not all(c in chars for c in q if not c.isspace()):
                    continue
                rank = 4
            yield rank, len(path), path, kind

    entries = []
    for _, _, path, kind in nsmallest(20, candidates()):
        target = root / path
        if target.resolve() == target and target.exists():
            entries.append({"path": path, "name": target.name, "kind": kind})
    return {"entries": entries}


def list_workspace_dir(root: Path, raw_path: str = "") -> dict:
    root = Path(root).resolve()
    directory, rel = resolve_workspace_path(root, raw_path, allow_root=True)
    if not directory.exists():
        raise AgentError("目录不存在。", 404)
    if not directory.is_dir():
        raise AgentError("目标不是目录。")
    dirs, files = [], []
    for child in directory.iterdir():
        if child.name in BLOCKED_PARTS:
            continue
        try:
            resolved = child.resolve()
        except OSError:
            continue
        if not resolved.is_relative_to(root):
            continue
        rel_parts = resolved.relative_to(root).parts
        if any(part in BLOCKED_PARTS for part in rel_parts) or rel_parts in BLOCKED_REL_PATHS:
            continue
        if resolved.is_dir():
            if child.name in IGNORED_DIRS:
                continue
            dirs.append({"name": child.name, "path": resolved.relative_to(root).as_posix(), "kind": "dir"})
        elif resolved.is_file():
            try:
                size = resolved.stat().st_size
            except OSError:
                continue
            files.append({
                "name": child.name,
                "path": resolved.relative_to(root).as_posix(),
                "kind": "file",
                "size": size,
                "media": _entry_media(resolved),
            })
    dirs.sort(key=lambda item: item["name"].lower())
    files.sort(key=lambda item: item["name"].lower())
    combined = dirs + files
    truncated = len(combined) > MAX_DIR_ENTRIES
    return {"path": rel, "entries": combined[:MAX_DIR_ENTRIES], "truncated": truncated}


def read_workspace_file(root: Path, raw_path: str) -> dict:
    target, rel = resolve_workspace_path(root, raw_path)
    if not target.exists():
        raise AgentError("文件不存在。", 404)
    if not target.is_file():
        raise AgentError("目标不是普通文件。")
    stat = target.stat()
    size, mtime = stat.st_size, stat.st_mtime_ns
    suffix = target.suffix.lower()
    if suffix in IMAGE_MIME:
        return {"path": rel, "name": target.name, "kind": "image", "mime": IMAGE_MIME[suffix], "size": size, "mtime": mtime}
    if size > MAX_TEXT_BYTES:
        return {"path": rel, "name": target.name, "kind": "too_large", "size": size, "limit": MAX_TEXT_BYTES, "mtime": mtime}
    data = target.read_bytes()
    if b"\x00" in data[:8192]:
        return {"path": rel, "name": target.name, "kind": "binary", "size": size, "mtime": mtime}
    try:
        content = data.decode("utf-8")
    except UnicodeDecodeError:
        return {"path": rel, "name": target.name, "kind": "binary", "size": size, "mtime": mtime}
    kind = "markdown" if suffix in (".md", ".markdown") else "code"
    return {
        "path": rel,
        "name": target.name,
        "kind": kind,
        "language": LANGUAGE_MAP.get(suffix, ""),
        "size": size,
        "mtime": mtime,
        "content": content,
    }


def read_workspace_raw(root: Path, raw_path: str) -> tuple[bytes, str, str]:
    target, _ = resolve_workspace_path(root, raw_path)
    if not target.exists():
        raise AgentError("文件不存在。", 404)
    if not target.is_file():
        raise AgentError("目标不是普通文件。")
    mime = IMAGE_MIME.get(target.suffix.lower())
    if not mime:
        raise AgentError("仅支持预览图片文件。", 415)
    stat = target.stat()
    if stat.st_size > MAX_IMAGE_BYTES:
        raise AgentError("图片文件过大，无法预览。", 413)
    data = target.read_bytes()
    etag = f'"{hashlib.sha1(data).hexdigest()[:16]}"'
    return data, mime, etag
