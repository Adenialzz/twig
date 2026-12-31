"""工作目录注册和按运行时缓存的模型目录。"""
from concurrent.futures import Future
import json
import logging
import os
from pathlib import Path
import threading

from backend.file_writes import wiki_write_lock, write_files
from backend.runtimes import ADAPTERS
from .errors import AgentError

MODEL_REFRESH_SECONDS = 24 * 60 * 60


class ProjectRegistry:
    """管理 .agent-wiki/workspaces.json 与工作目录校验。"""

    def __init__(self, root: Path, config_path: Path):
        self.root = root
        self.config_path = config_path
        projects = json.loads(config_path.read_text()) if config_path.exists() else {}
        if not isinstance(projects, dict) or any(
            not name.strip() or name != name.strip() or name == "Wiki"
            or not isinstance(path, str) or not Path(path).is_absolute()
            for name, path in projects.items()
        ):
            raise ValueError("workspaces.json 需将项目名映射到绝对路径，Wiki 为保留名称。")
        self.saved = projects
        self.workspaces = {"Wiki": root, **{name: Path(path) for name, path in projects.items()}}

    def names(self):
        return list(self.workspaces)

    def cwd(self, workspace, record=None):
        if not isinstance(workspace, str) or workspace not in self.workspaces:
            raise AgentError("工作目录未配置或已移除。")
        path = self.workspaces[workspace]
        if not path.is_dir():
            raise AgentError(f"工作目录 {workspace} 不存在或不可访问。")
        cwd = str(path.resolve())
        if record and record.get("cwd", cwd) != cwd:
            raise AgentError("工作目录路径已变化，请恢复原配置或新建会话。")
        return cwd

    def handle(self, payload, action_lock, is_active, on_change):
        action = payload.get("action")
        if action not in ("browse", "open", "create", "remove"):
            raise AgentError("未知项目操作。")
        try:
            if action != "remove":
                raw = payload.get("path", str(self.root.parent) if action == "browse" else "")
                if not isinstance(raw, str) or not Path(raw).is_absolute() or "\x00" in raw:
                    raise AgentError("请选择服务器上的目录。")
                path = Path(raw).resolve(strict=True)
                if not path.is_dir() or not os.access(path, os.R_OK | os.X_OK):
                    raise AgentError("目录不存在或不可访问。")
                if action == "browse":
                    folders = sorted(child.name for child in path.iterdir()
                                     if not child.name.startswith(".") and child.is_dir())
                    return {"path": str(path), "parent": str(path.parent), "folders": folders}

            name = payload.get("name")
            if not isinstance(name, str) or not name or name != name.strip() or name == "Wiki":
                raise AgentError("请输入有效项目名，Wiki 为内置项目。")
            with action_lock, wiki_write_lock(self.root):
                saved = json.loads(self.config_path.read_text()) if self.config_path.exists() else {}
                if saved != self.saved:
                    raise AgentError("项目配置已在外部修改，请重启服务后重试。", 409)
                projects = saved.copy()
                if action == "remove":
                    if name not in projects:
                        raise AgentError("项目已移除。")
                    if is_active(name):
                        raise AgentError("请等待项目任务结束后再移除。", 409)
                    del projects[name]
                else:
                    if name in projects:
                        raise AgentError("项目名已存在，请换一个名称。")
                    if action == "create":
                        if name.startswith(".") or "/" in name or "\x00" in name:
                            raise AgentError("请输入单个非隐藏文件夹名称。")
                        path = path / name
                    if any(path == folder.resolve() for folder in self.workspaces.values()):
                        raise AgentError("此目录已经添加到工作台。")
                    if action == "create":
                        path.mkdir()
                    projects[name] = str(path)
                try:
                    write_files({self.config_path: json.dumps(projects, ensure_ascii=False, indent=2) + "\n"})
                except OSError:
                    if action == "create":
                        path.rmdir()
                    raise
                self.saved = projects
                self.workspaces = {"Wiki": self.root, **{k: Path(v) for k, v in projects.items()}}
                on_change()
                return {"workspace": name}
        except FileExistsError:
            raise AgentError("同名文件或目录已存在，请使用打开已有项目。") from None
        except OSError as error:
            raise AgentError(f"项目操作失败，请检查目录和权限（{error.strerror}）。") from None


class ModelCatalog:
    """按运行时缓存模型目录、合并并发查询，并每 24 小时后台刷新。"""

    def __init__(self, fetcher, on_change):
        self._fetch = fetcher
        self._on_change = on_change
        self._lock = threading.Lock()
        self.cache = {}
        self.requests = {}
        self.timers = {}
        self.versions = {}
        self.closed = False

    def get(self, runtime="codex", *, refresh=False):
        if runtime not in ("codex", *ADAPTERS):
            raise AgentError("未知运行时。")
        with self._lock:
            if self.closed:
                raise AgentError("工作台已关闭。", 503)
            if not refresh and runtime in self.cache:
                return self.cache[runtime]
            pending = self.requests.get(runtime)
            if pending is None:
                self.requests[runtime] = request = Future()
        if pending is not None:
            return pending.result()

        try:
            result = self._fetch(runtime)
            changed = False
            with self._lock:
                if runtime in self.cache and self.cache[runtime] != result:
                    self.versions[runtime] = self.versions.get(runtime, 0) + 1
                    changed = True
                self.cache[runtime] = result
                request.set_result(result)
            if changed:
                self._on_change()
            return result
        except Exception as error:
            request.set_exception(error)
            raise
        finally:
            with self._lock:
                self.requests.pop(runtime, None)
                if not self.closed and runtime in self.cache:
                    previous = self.timers.get(runtime)
                    if previous:
                        previous.cancel()
                    timer = threading.Timer(MODEL_REFRESH_SECONDS, self._refresh_bg, args=(runtime,))
                    timer.daemon = True
                    self.timers[runtime] = timer
                    timer.start()

    def _refresh_bg(self, runtime):
        try:
            self.get(runtime, refresh=True)
        except Exception:
            logging.warning("%s 模型列表更新失败，保留上次结果", runtime, exc_info=True)

    def close(self):
        with self._lock:
            self.closed = True
            for timer in self.timers.values():
                timer.cancel()
            self.timers.clear()
