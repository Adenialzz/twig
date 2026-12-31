"""Resolve one knowledge directory per process. Only the local CLI/native picker changes it."""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
from contextlib import contextmanager, nullcontext
import shutil
from tempfile import TemporaryDirectory

from backend.file_writes import write_files

PROJECT = Path(__file__).resolve().parents[1]
TREES = ("source", "wiki", "journal")
SUITE = Path("evals/query-regression.json")
DEFAULT = Path.home() / ".twig" / "wiki"
CONFIG = Path.home() / ".config/agentic-wiki/storage.json"
ENV = "AGENTIC_WIKI_HOME"


def config():
    if not CONFIG.exists():
        return {}
    cfg = json.loads(CONFIG.read_text())
    if not isinstance(cfg, dict) or not isinstance(cfg.get("path"), str) or not Path(cfg["path"]).is_absolute():
        raise ValueError(f"知识库配置无效，请检查 {CONFIG}")
    return cfg


def library_root():
    override = os.environ.get(ENV)
    return Path(override or config().get("path", DEFAULT)).expanduser().resolve()


def library_id(root):
    return hashlib.sha256(os.fsencode(root)).hexdigest()[:24]


def validate(root):
    for name in (*TREES, ".agent-wiki", "wiki/index.json"):
        if (root / name).is_symlink():
            raise ValueError(f"知识库入口不能是符号链接：{root / name}")
    index = root / "wiki/index.json"
    if not index.is_file():
        raise ValueError(f"找不到知识库索引 {index}，请检查磁盘挂载或重新选择目录。")
    data = json.loads(index.read_text())
    if not isinstance(data, dict) or not all(isinstance(data.get(k), list) for k in ("documents", "topics")):
        raise ValueError(f"知识库索引格式有误：{index}")
    if not (root / "wiki/CHANGELOG.md").is_file():
        raise ValueError(f"知识库缺少 wiki/CHANGELOG.md：{root}")
    return len(data["documents"])


def manifest(root):
    """Hash every file, including attachments and unindexed notes."""
    result = {}
    for name in TREES:
        base = root / name
        if base.is_symlink():
            raise ValueError(f"不复制符号链接：{base}")
        for path in base.rglob("*"):
            if path.is_symlink():
                raise ValueError(f"不复制符号链接：{path}")
            if path.is_dir():
                continue
            if not path.is_file():
                raise ValueError(f"无法复制特殊文件：{path}")
            result[path.relative_to(root)] = hashlib.sha256(path.read_bytes()).digest()
    if (root / "evals").is_symlink() or (root / SUITE).is_symlink():
        raise ValueError("不复制符号链接形式的题集。")
    if (root / SUITE).is_file():
        result[SUITE] = hashlib.sha256((root / SUITE).read_bytes()).digest()
    return result


def check_target(target, source=None):
    if target.is_relative_to(PROJECT):
        raise ValueError("请选择程序仓库之外的知识库目录。")
    if source and (target.is_relative_to(source) or source.is_relative_to(target)):
        raise ValueError("新旧目录不能相同或互相嵌套。")
    if target.exists() and (not target.is_dir() or any(target.iterdir())):
        raise ValueError("目标必须是空目录，已有文件不会被覆盖。")


def initialize(target, source=None):
    """Publish a verified tree in one rename. Never merge with a nonempty directory."""
    check_target(target, source)
    target.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=target.parent, prefix=".wiki-import-") as temp:
        staged = Path(temp) / "library"
        staged.mkdir(mode=0o700)
        if source:
            validate(source)
            before = manifest(source)
            for name in TREES:
                if (source / name).is_dir():
                    shutil.copytree(source / name, staged / name, symlinks=True)
            if SUITE in before:
                (staged / SUITE.parent).mkdir()
                shutil.copy2(source / SUITE, staged / SUITE)
            if before != manifest(staged) or before != manifest(source):
                raise ValueError("复制期间原件发生变化或校验失败，未切换知识库。")
        else:
            write_files({
                staged / "wiki/index.json": '{"documents": [], "topics": []}\n',
                staged / "wiki/maintenance.json": '{"version": 1, "documents": {}, "external_resources": {}}\n',
                staged / "wiki/README.md": "# 知识库\n",
                staged / "wiki/CHANGELOG.md": "# Wiki 维护日志\n",
            })
        for folder in ("source/notes", "source/articles", "source/external", "wiki/cards",
                       "wiki/topics", "wiki/figures", "wiki/summaries", "journal"):
            (staged / folder).mkdir(parents=True, exist_ok=True)
        validate(staged)
        check_target(target, source)
        staged.rename(target)


def save(cfg):
    write_files({CONFIG: json.dumps(cfg, ensure_ascii=False, indent=2) + "\n"})


def switch(target, action, current, *, defer=False):
    target = target.expanduser().resolve()
    if target.is_relative_to(PROJECT):
        raise ValueError("请选择程序仓库之外的知识库目录。")
    if target != current and (target.is_relative_to(current) or current.is_relative_to(target)):
        raise ValueError("新旧知识库不能互相嵌套。")
    source = current if action == "copy" else None
    if action == "open":
        validate(target)
    else:
        check_target(target, source)
    if defer:
        save({"path": str(current), "next": {"action": action, "path": str(target)}})
        return
    if action != "open":
        initialize(target, source)
    save({"path": str(target)})


def prepare():
    """Called once at startup under the server lock, before serving any request."""
    if os.environ.get(ENV):
        root = library_root()
        validate(root)
        return root
    cfg = config()
    if "next" in cfg:
        pending = cfg["next"]
        if not isinstance(pending, dict) or not isinstance(pending.get("path"), str) or pending.get("action") not in ("open", "new", "copy"):
            raise ValueError("未知的知识库切换操作")
        switch(Path(pending["path"]), pending["action"], Path(cfg["path"]))
    elif not cfg:
        if not DEFAULT.exists() or not any(DEFAULT.iterdir()):
            initialize(DEFAULT)
        validate(DEFAULT)
        save({"path": str(DEFAULT.resolve())})
    root = library_root()
    validate(root)
    return root


@contextmanager
def server_lock(folder):
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / "server.lock").open("a+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("已有服务运行。请先退出服务或使用 --next。") from None
        yield


def main():
    parser = argparse.ArgumentParser(description="选择独立知识库。切换前请停止服务，或用 --next 在下次启动时切换。")
    parser.add_argument("action", choices=("path", "open", "new", "copy", "init", "import"), nargs="?", default="path")
    parser.add_argument("directory", nargs="?", type=Path)
    parser.add_argument("--next", action="store_true")
    args = parser.parse_args()
    try:
        if args.action == "path":
            print(library_root())
            return
        if os.environ.get(ENV):
            raise ValueError(f"当前由 {ENV} 指定目录，请先取消该变量。")
        if args.next and args.action in ("init", "import"):
            parser.error("初始化与首次迁移必须在服务停止时进行")
        with nullcontext() if args.next else server_lock(PROJECT / ".agent-wiki"):
            if args.action == "import":
                if not args.directory or CONFIG.exists():
                    raise ValueError("首次迁移需指定旧知识库目录，且不能覆盖已有配置。")
                root = DEFAULT
                switch(root, "copy", args.directory.expanduser().resolve())
            elif args.action == "init":
                root = prepare()
            else:
                if not args.directory:
                    parser.error("需要指定目录")
                root = args.directory.expanduser().resolve()
                switch(root, args.action, library_root(), defer=args.next)
            print(("下次启动使用 " if args.next else "当前知识库 ") + str(root))
    except (OSError, ValueError) as err:
        parser.error(str(err))


if __name__ == "__main__":
    main()
