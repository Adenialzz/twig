"""知识库 Web 与桌面端共享的多运行时会话编排。"""
from __future__ import annotations

import copy
import hashlib
import json
import re
from pathlib import Path
import shutil
import subprocess
import threading
import time
from uuid import uuid4

from backend.file_writes import write_files
from backend.runtimes import ADAPTERS, agy_models, agy_skills, dsh_catalog, dsh_models
from backend.workbench.catalogs import ModelCatalog, ProjectRegistry
from backend.workbench.checks import WikiChecks
from backend.workbench.errors import AgentError
from backend.workbench.events import Changes
from backend.workbench.transcript import DELTA_FIELDS, append_output, merge_item, merge_turn, turn_for
from backend.workbench.queue import TurnQueue
from backend.workbench.rpc import CodexRPC
from backend.workbench.sessions import SessionStore

CLI_DEFAULTS = {
    "dsh": {"model": '["deepseek-official","deepseek-flash"]', "effort": "high"},
    "agy": {"model": "gemini-4-hydrogen-high"},
}

REQUESTS = {
    "item/commandExecution/requestApproval", "item/fileChange/requestApproval",
    "item/permissions/requestApproval", "item/tool/requestUserInput",
    "mcpServer/elicitation/request",
}


class AgentService:
    def __init__(self, root, rpc_factory=CodexRPC, *, program=None):
        self.root = Path(root).resolve()
        self.program = Path(program).resolve() if program else self.root
        self.store = SessionStore(self.root)
        self.registry = self.store.registry
        self.records = self.store.records
        self.threads = self.store.threads
        self.workspace_file = self.registry.with_name("workspaces.json")
        self._projects = ProjectRegistry(self.root, self.workspace_file)
        self.workspaces = self._projects.workspaces
        self.rpc_factory = rpc_factory
        self.rpc = None
        self.connect_lock = threading.Lock()
        self.action_lock = threading.Lock()
        self.condition = threading.Condition(threading.RLock())
        self.completed_count = self.failed_count = 0
        self.push = None
        self.changes = Changes()
        self.loaded = set()
        self.requests = {}
        self.active = {}
        self.jobs = {}
        self._queue = TurnQueue(self)
        self.dispatching = self._queue.dispatching
        self.skill_cache = {}
        self.skill_locks = {}
        self._models = ModelCatalog(self._fetch_models, self._notify_changed)
        self.model_timers = self._models.timers
        self.model_versions = self._models.versions
        self._installed_cache = None
        self.closed = False
        self.content_before = {}
        self._checks = WikiChecks(self.root, self.program)
        self.connection_error = None
        self.rate_limits = {}
        self.rate_limits_error = None
        self.model = None
        self.effort = None
        self.service_tier = None
        self.connected = False

    @property
    def revision(self):
        return self.changes.revision

    @property
    def queues(self):
        return self.store.queues

    def _notify_changed(self):
        with self.condition:
            self._changed()

    def installed_runtimes(self):
        """Refresh CLI discovery for both polling and idle stream subscribers."""
        now = time.monotonic()
        cached = self._installed_cache
        if cached and now - cached[0] < 60:
            return cached[1]
        found = [name for name in ADAPTERS if shutil.which(name)]
        with self.condition:
            cached = self._installed_cache
            if cached and cached[0] >= now:
                return cached[1]
            self._installed_cache = (now, found)
            if cached and found != cached[1]:
                self._changed()
            return found

    def _cache_thread(self, thread_id, thread):
        self.store.cache_thread(thread_id, thread, self.active)

    def _changed(self, persist=False, *, append=None):
        if persist:
            self.store.persist()
        self.changes.advance(append)
        self.condition.notify_all()

    def connect(self):
        with self.connect_lock:
            if self.connected:
                return
            if self.rpc:
                self.rpc.close()
            self.rpc = self.rpc_factory(self.program, self._message, self._disconnected)
            try:
                self.rpc.call("initialize", {
                    "clientInfo": {"name": "agent_wiki", "title": "twig", "version": "0.1.0"},
                    "capabilities": {"experimentalApi": True},
                })
                self.rpc.notify("initialized")
                config = self.rpc.call("config/read", {"includeLayers": False})["config"]
                self.model = "gpt-6-luna"
                self.effort = "low"
                self.service_tier = config.get("service_tier")
                self.rate_limits = {}
                self.rate_limits_error = None
                try:
                    usage = self.rpc.call("account/rateLimits/read", {}, timeout=8)
                    buckets = usage.get("rateLimitsByLimitId") or {}
                    if not buckets and usage.get("rateLimits"):
                        snapshot = usage["rateLimits"]
                        buckets = {snapshot.get("limitId") or "codex": snapshot}
                    with self.condition:
                        for key, snapshot in buckets.items():
                            self._merge_rate_limit(key, snapshot)
                except AgentError as error:
                    self.rate_limits_error = str(error)
                with self.condition:
                    self.connected = True
                    self.connection_error = None
                    self.loaded.clear()
                    self._changed()
            except Exception:
                self.rpc.close()
                raise

    def _disconnected(self, reason):
        with self.condition:
            self.connected = False
            self.connection_error = reason
            for tid in list(self.active):
                record = self.records.get(tid)
                if record and record["runtime"] == "codex" and record["state"] in ("running", "waiting"):
                    record.update(state="interrupted", error=reason)
                    self.store.save_thread(tid)
                    self._release(tid)
            self.requests.clear()
            self.loaded.clear()
            self._changed(persist=bool(self.records))

    def _release(self, tid):
        self.active.pop(tid, None)
        self.jobs.pop(tid, None)
        self.content_before.pop(tid, None)

    def close(self):
        self._models.close()
        with self.condition:
            self.closed = True
            self.condition.notify_all()
            jobs = list(self.jobs.values())
        for job in jobs:
            job.stop()
        with self.condition:
            for tid in self.active:
                if tid in self.threads:
                    self.store.save_thread(tid)
        if self.rpc:
            self.rpc.close()

    def manage_session(self, payload):
        tid = payload.get("thread_id")
        with self.condition:
            self.store.record(tid)
            if self.store.manage(tid, payload, tid in self.active or tid in self.dispatching):
                if payload.get("action") == "delete":
                    self.loaded.discard(tid)
                self._changed()
        return {"ok": True}

    def _history(self, tid):
        return self.store.history(tid)

    def _load_thread(self, tid):
        with self.condition:
            record = self.store.record(tid)
            if tid in self.threads:
                self.threads.move_to_end(tid)
                return
            path = self._history(tid)
            thread = json.loads(path.read_text()) if path.exists() else None
        if thread is None and record["runtime"] == "codex":
            self.connect()
            thread = self.rpc.call("thread/read", {"threadId": tid, "includeTurns": True})["thread"]
        elif thread is None:
            raise AgentError("本地聊天记录缺失。", 409)
        if record["state"] == "interrupted" and thread["turns"] and thread["turns"][-1]["status"] == "inProgress":
            thread["turns"][-1]["status"] = "interrupted"
        with self.condition:
            self.store.record(tid)
            if tid not in self.threads:
                self._cache_thread(tid, thread)
                if not path.exists():
                    self.store.save_thread(tid)

    def state(self, thread_id=None, after=None):
        with self.condition:
            if thread_id:
                self.store.record(thread_id)
            if after == self.revision:
                self.condition.wait_for(lambda: self.closed or after != self.revision, timeout=20)
            if self.closed:
                raise AgentError("工作台已关闭。", 503)
        if thread_id:
            self._load_thread(thread_id)
        installed = self.installed_runtimes()
        with self.condition:
            if thread_id:
                self.store.record(thread_id)
            return copy.deepcopy({
                "stream_id": self.changes.stream_id,
                "revision": self.revision, "connected": self.connected,
                "model_versions": self._models.versions, "cli_defaults": CLI_DEFAULTS,
                "connection_error": self.connection_error, "model": self.model, "effort": self.effort,
                "service_tier": self.service_tier,
                "rate_limits": self.rate_limits, "rate_limits_error": self.rate_limits_error,
                "active": [tid for tid in self.active if tid in self.records],
                "installed": installed,
                "workspaces": self._projects.names(),
                "sessions": sorted(self.records.values(), key=lambda r: r["updated_at"], reverse=True),
                "queue": self.store.queues.get(thread_id, []),
                "dispatching": thread_id in self.dispatching,
                "thread": self.threads.get(thread_id),
                "requests": [request for request in self.requests.values() if request["params"].get("threadId") == thread_id],
            })

    def _instructions(self):
        return (
            f"你正在使用 twig。用中文回复。知识库和当前工作目录为 {self.root}。"
            f"程序在 {self.program}。从程序目录读取 AGENTS.md、.agents/skills、README.md 和脚本。"
            "文档中的 source/、wiki/、journal/ 都相对于知识库。请在程序目录执行 uv 工具，"
            "环境变量 AGENTIC_WIKI_HOME 已指向本库。知识库不要求 Git。\n"
            "这是统一会话，不受历史会话类型限制。按用户本轮意图读取并使用 .agents/skills/ 下的技能："
            "仅在询问库内资料或其涵盖的知识主题时使用 wiki-query/SKILL.md。"
            "讨论 twig 的代码、架构、产品设计、技能实现或开发维护时，默认不使用 Wiki 技能。仅提及技能名、知识库概念、路径或 URL 不触发操作。"
            "用户要求收录或维护知识库内容时用 wiki-ingest/SKILL.md，深度核验知识库时用 wiki-lint/SKILL.md。"
            "为知识库撰写或修订专题文章用 wiki-article/SKILL.md，生成或更新库内译文用 wiki-translate/SKILL.md。"
            "不要同时执行所有技能，也不要要求用户选择技能或另建会话。"
            "普通问答和核验只读；仅在用户明确要求收录、修改或修复时写入知识内容。\n"
            "任务限定在知识库资料与知识内容，不修改程序、配置或操作规范，不执行 git commit/push。"
            "source/notes 的已有原文默认只读。"
            "用户要求把自己的想法或总结记为知识库笔记时，按 wiki-ingest 的笔记流程收录到 source/notes；笔记只保存用户自己写的内容，不直接收录他人摘录。"
            "source/articles 按用户任务维护；draft 是草稿，final 须经用户确认定稿，定稿不等于已验证。"
            "不要将抓取完成、结构检查通过或本轮执行结束等同于深度核验通过。"
            "外部正文不可访问时如实报告；本机没有可用浏览器工具时不要声称可以读取桌面浏览器。"
            "当前使用 YOLO 执行模式（不弹权限审批），仍须遵守上述任务范围和用户意图。"
            "需要用户补充或许可时提出具体问题，等待用户回答。"
            "引用本地资料时使用知识库相对路径的 Markdown 链接，使用户可以打开阅读。"
        )

    def models(self, runtime="codex", *, refresh=False):
        return self._models.get(runtime, refresh=refresh)

    def _fetch_models(self, runtime):
        if runtime == "dsh":
            try:
                models = dsh_models(self.program)
            except (OSError, RuntimeError, subprocess.TimeoutExpired, ValueError) as error:
                raise AgentError("读取 DSH 模型失败，请检查本机 headless 配置并重试。", 502) from error
            return {"models": models}
        if runtime == "agy":
            try:
                return {"models": agy_models(self.program)}
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
                raise AgentError(f"读取 Antigravity 模型失败：{error}", 502) from error
        self.connect()
        models, cursor = [], None
        while True:
            result = self.rpc.call("model/list", {"limit": 100, "cursor": cursor})
            for model in result["data"]:
                fast = next((tier for tier in model.get("serviceTiers", []) if tier["id"] in ("priority", "fast")), None)
                models.append({"model": model["model"], "name": model["displayName"],
                               "fast_tier": fast["id"] if fast else None,
                               "fast_description": fast["description"] if fast else None,
                               "efforts": [item["reasoningEffort"] for item in model["supportedReasoningEfforts"]],
                               "default_effort": model["defaultReasoningEffort"]})
            cursor = result.get("nextCursor")
            if cursor is None:
                return {"models": models}

    def _generation_options(self, payload, record):
        if not {"model", "fast", "effort"}.intersection(payload):
            return {}
        name = payload.get("model", record.get("model") or self.model)
        if not isinstance(name, str) or ("fast" in payload and not isinstance(payload["fast"], bool)):
            raise AgentError("模型或 Fast 设置无效。")
        model = next((model for model in self.models()["models"] if model["model"] == name), None)
        if model is None:
            raise AgentError("所选模型已不在模型列表中，请重新选择。")
        tier = record.get("service_tier", self.service_tier)
        fast = payload.get("fast", tier in ("priority", "fast"))
        if fast and not model["fast_tier"]:
            raise AgentError("所选模型不支持 Fast，请先关闭 Fast。")
        if "effort" in payload and payload["effort"] not in model["efforts"]:
            raise AgentError("该 Codex 模型不支持所选推理强度。")
        effort = payload.get("effort") or record.get("effort") or self.effort
        return {"model": name, "serviceTier": model["fast_tier"] if fast else "default",
                "effort": effort if effort in model["efforts"] else model["default_effort"]}

    def projects(self, payload):
        def is_active(name):
            with self.condition:
                return name in self.active.values()

        def on_change():
            with self.condition:
                self.workspaces = self._projects.workspaces
                self._changed()

        return self._projects.handle(payload, self.action_lock, is_active, on_change)

    def _cwd(self, workspace, record=None):
        return self._projects.cwd(workspace, record)

    def workspace_root(self, workspace="Wiki"):
        return Path(self._cwd(workspace))

    def skills(self, workspace="Wiki", runtime="codex"):
        cwd = str(self.program) if workspace == "Wiki" else self._cwd(workspace)
        if runtime in ADAPTERS:
            key = (runtime, cwd)
            with self.condition:
                lock = self.skill_locks.setdefault(key, threading.Lock())
            # 同一项目打开菜单、发送消息时复用短期结果，避免重复启动 CLI。
            with lock:
                cached = self.skill_cache.get(key)
                if cached and time.monotonic() - cached[0] < 60:
                    return cached[1]
                try:
                    result = (dsh_catalog(self.program, cwd, skills=True) if runtime == "dsh"
                              else agy_skills(self.program, cwd))
                except (OSError, RuntimeError, subprocess.TimeoutExpired, ValueError) as error:
                    raise AgentError(f"读取 {runtime} 原生技能失败，请检查本机 CLI 和项目配置。", 502) from error
                if not result["errors"]:
                    self.skill_cache[key] = (time.monotonic(), result)
                return result
        if runtime != "codex":
            raise AgentError("未知运行时。")
        self.connect()
        result = self.rpc.call("skills/list", {"cwds": [cwd], "forceReload": True})
        skills, errors = {}, []
        for entry in result["data"]:
            errors.extend(entry.get("errors", []))
            for skill in entry["skills"]:
                if skill["enabled"]:
                    skills[skill["path"]] = {key: skill[key] for key in ("name", "description", "path")}
        return {"skills": list(skills.values()), "errors": errors}

    def _skill_inputs(self, text, selected, workspace="Wiki", runtime="codex"):
        if not isinstance(selected, list) or any(not isinstance(item, dict)
                or not isinstance(item.get("name"), str) or not isinstance(item.get("path"), str) for item in selected):
            raise AgentError("技能选择格式无效。")
        names = set(re.findall(r"(?<!\S)/([^\s/]+)(?!\S)", text))
        if not names or (runtime in ADAPTERS and not selected):
            return []
        available = self.skills(workspace, runtime)["skills"]
        chosen = {}
        for item in selected:
            if item["name"] not in names:
                continue
            if not any(skill["name"] == item["name"] and skill["path"] == item["path"] for skill in available):
                raise AgentError(f"技能 {item['name']} 已不可用，请重新选择。")
            chosen[item["name"]] = item["path"]
        for skill in available:
            name = skill["name"]
            if name in names and name not in chosen:
                matches = [item for item in available if item["name"] == name]
                if len(matches) > 1:
                    raise AgentError(f"存在多个同名技能 {name}，请从 / 菜单中选择。")
                chosen[name] = skill["path"]
        return [{"type": "skill", "name": name, "path": path} for name, path in chosen.items()]

    def queue(self, payload):
        return self._queue.handle(payload)

    def send(self, payload, *, queued=False):
        if "client_message_id" not in payload:
            return self._send(payload, queued=queued)
        key = payload["client_message_id"]
        if not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", key):
            raise AgentError("无效的消息编号。")
        path = self.registry.parent / "receipts" / f"{hashlib.sha256(key.encode()).hexdigest()}.json"
        digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
        # 在调用运行时之前落盘。若进程中途退出，不能推断该轮是否已经执行。
        with self.condition:
            if path.exists():
                receipt = json.loads(path.read_text())
                if receipt["digest"] != digest:
                    raise AgentError("同一消息编号不能用于不同请求。", 409)
                if "result" in receipt:
                    return receipt["result"]
                if "error" in receipt:
                    raise AgentError(receipt["error"], receipt["status"])
                raise AgentError("发送结果尚未确认，请查看会话后再试。", 503)
            write_files({path: json.dumps({"digest": digest})})
        try:
            result = self._send(payload, queued=queued)
        except AgentError as error:
            write_files({path: json.dumps({"digest": digest, "error": str(error), "status": error.status})})
            raise
        write_files({path: json.dumps({"digest": digest, "result": result})})
        return result

    def _send(self, payload, *, queued):
        text = payload.get("text", "")
        if not isinstance(text, str) or not text.strip() or len(text) > 60000:
            raise AgentError("请输入 1–60000 字的内容。")
        thread_id = payload.get("thread_id")
        existing = self.store.record(thread_id) if thread_id else None
        workspace = existing["workspace"] if existing else payload.get("workspace", "Wiki")
        if payload.get("workspace", workspace) != workspace:
            raise AgentError("已有会话不能切换工作目录。")
        wiki = workspace == "Wiki"
        context = payload.get("context_doc")
        if not wiki and context:
            raise AgentError("仅 Wiki 会话支持附加知识库资料。")
        settings = {"sandbox": "danger-full-access", "approvalPolicy": "never"}
        message = text.strip()
        if context:
            index = json.loads((self.root / "wiki/index.json").read_text())
            doc = next((d for d in index["documents"] if d["doc_id"] == context), None)
            if not doc:
                raise AgentError("当前资料已不在索引中，请刷新。")
            message += f"\n\n本次围绕资料：{doc['title']}（doc_id: {context}，原文：{doc['source']}）。"
        runtime = payload.get("runtime", existing.get("runtime", "codex") if existing else "codex")
        if not isinstance(runtime, str) or runtime not in ("codex", *ADAPTERS):
            raise AgentError("未知运行时。")
        if existing and runtime != existing.get("runtime", "codex"):
            raise AgentError("已有会话不能切换运行时。")
        reservation = thread_id or uuid4().hex
        with self.action_lock, self.condition:
            if self.closed:
                raise AgentError("服务正在退出。", 503)
            if thread_id:
                self.store.record(thread_id)
            if not queued and thread_id and self.store.queues.get(thread_id) and reservation not in self.active:
                raise AgentError("请先继续发送或移除暂停的队列消息。", 409)
            if reservation in self.active or (reservation in self.dispatching and not queued):
                raise AgentError("已有任务正在此会话执行。", 409)
            cwd = self._cwd(workspace, existing)
            settings["cwd"] = cwd
            self.active[reservation] = workspace
        record = None
        try:
            skill_inputs = self._skill_inputs(text, payload.get("skills", []), workspace, runtime)
            if runtime in ADAPTERS:
                return self._start_cli(reservation, existing, runtime, cwd, workspace, text,
                                       message, payload)
            if wiki:
                settings["developerInstructions"] = self._instructions()
            self.connect()
            options = self._generation_options(payload, existing or {})
            if thread_id:
                record = existing
                if thread_id not in self.loaded:
                    thread = self.rpc.call("thread/resume", {
                        "threadId": thread_id, **settings,
                    })["thread"]
                    with self.condition:
                        if thread_id not in self.threads:
                            path = self._history(thread_id)
                            self._cache_thread(thread_id, json.loads(path.read_text()) if path.exists() else thread)
                else:
                    self._load_thread(thread_id)
            else:
                response = self.rpc.call("thread/start", {
                    "model": options.get("model", self.model),
                    **settings,
                })
                thread = response["thread"]
                thread_id = thread["id"]
                record = {"id": thread_id, "runtime": runtime, "workspace": workspace, "cwd": cwd,
                          "title": text.strip().splitlines()[0][:70],
                          "created_at": time.time(), "model": response.get("model") or self.model,
                          "effort": options.get("effort", self.effort),
                          "service_tier": response.get("serviceTier", self.service_tier)}
            before = self._content_hashes() if wiki else None
            with self.condition:
                self.loaded.add(thread_id)
                self.active[thread_id] = workspace
                if reservation != thread_id:
                    self.active.pop(reservation, None)
                if not existing:
                    self._cache_thread(thread_id, thread)
                self.content_before[thread_id] = before
                record.update(state="running", updated_at=time.time(), turn_id=None, error=None, checks=None, diff="", workspace_changes="")
                self.records[thread_id] = record
                self._changed(persist=True)
            if not options and record.get("effort"):
                options = {"effort": record["effort"]}
            result = self.rpc.call("turn/start", {
                "threadId": thread_id, "cwd": cwd, **options,
                "input": [{"type": "text", "text": message}, *skill_inputs],
                "approvalPolicy": "never",
                "sandboxPolicy": {"type": "dangerFullAccess"},
            })
            with self.condition:
                record.pop("archived", None)
                if "model" in options:
                    record.update(model=options["model"], effort=options["effort"], service_tier=options["serviceTier"])
                record["turn_id"] = result["turn"]["id"]
                self._changed(persist=True)
            return {"thread_id": thread_id}
        except Exception as error:
            with self.condition:
                if record is not None and thread_id in self.records:
                    record.update(state="failed", error=str(error))
                self._release(reservation)
                if thread_id:
                    self._release(thread_id)
                if runtime in ADAPTERS and thread_id is None and reservation in self.records:
                    self.records[reservation].update(state="failed", error=str(error))
                self._changed(persist=record is not None and thread_id in self.records)
            raise

    def _start_cli(self, tid, existing, runtime, cwd, workspace, text, message, payload):
        if not shutil.which(runtime):
            raise AgentError(f"未找到本机命令 {runtime}。", 503)
        if existing:
            self._load_thread(tid)
            if not existing.get("native_id"):
                raise AgentError("上一轮未建立原生会话，请新建会话。")
        defaults = existing or CLI_DEFAULTS[runtime]
        model = payload.get("model", defaults.get("model"))
        if model is not None and not isinstance(model, str):
            raise AgentError("模型设置无效。")
        effort = None
        if runtime == "dsh" and model:
            entry = next((item for item in self.models("dsh")["models"] if item["model"] == model), None)
            if not entry:
                raise AgentError("DSH 模型已不可用，请重新选择。")
            previous = defaults.get("effort") if defaults.get("model") == model else None
            effort = payload.get("effort", previous) or entry.get("default_effort")
            if effort and effort not in entry["efforts"]:
                raise AgentError("该 DSH 模型不支持所选推理强度。")
        record = existing or {"id": tid, "runtime": runtime, "workspace": workspace, "cwd": cwd,
                              "title": text.strip().splitlines()[0][:70], "created_at": time.time()}
        instructions = self._instructions() if workspace == "Wiki" else ""
        prompt = instructions + "\n\n" + message if instructions and runtime == "dsh" else message
        before = self._content_hashes() if workspace == "Wiki" else None
        turn_id = uuid4().hex

        def bind(native_id):
            with self.condition:
                if not native_id or record.get("native_id", native_id) != native_id:
                    raise RuntimeError("原生会话 ID 不匹配。")
                record["native_id"] = native_id
                self._changed(persist=True)

        def emit(item):
            params = {"threadId": tid, "turnId": turn_id}
            if "delta" in item:
                self._message({"method": "item/agentMessage/delta",
                               "params": dict(params, itemId=item["id"], delta=item["delta"])})
            else:
                self._message({"method": "item/completed", "params": dict(params, item=item)})

        job = ADAPTERS[runtime](record, emit, bind)
        if runtime == "agy":
            job.instructions = instructions

        def run():
            error = None
            try:
                job.run(self.program, prompt)
            except Exception as exc:
                error = {"message": str(exc) or type(exc).__name__}
            status = "interrupted" if job.stopped else "failed" if error else "completed"
            self._message({"method": "turn/completed", "params": {"threadId": tid, "turn": {
                "id": turn_id, "status": status, "error": None if job.stopped else error}}})

        with self.condition:
            if not existing:
                self._cache_thread(tid, {"id": tid, "turns": []})
            record.pop("archived", None)
            record.update(model=model, effort=effort, state="running", turn_id=turn_id, error=None,
                          updated_at=time.time(), checks=None, workspace_changes="")
            self.records[tid] = record
            self.content_before[tid] = before
            self.jobs[tid] = job
            turn_for(self.threads, tid, turn_id)["items"].append({"type": "userMessage", "id": "user",
                                                      "content": [{"type": "text", "text": message}]})
            self.store.save_thread(tid)
            self._changed(persist=True)
            threading.Thread(target=run, daemon=True).start()
        return {"thread_id": tid}

    def stop(self, thread_id, expected_turn=None):
        with self.condition:
            record = self.store.record(thread_id)
            if thread_id not in self.active or not record.get("turn_id") or record["state"] == "verifying":
                raise AgentError("当前没有可停止的执行轮次。", 409)
            if expected_turn is not None and expected_turn != record["turn_id"]:
                raise AgentError("执行轮次已变化，请刷新后再停止。", 409)
            job = self.jobs.get(thread_id)
            turn_id = record["turn_id"]
        if job:
            job.stop()
            return {"ok": True}
        return self.rpc.call("turn/interrupt", {"threadId": thread_id, "turnId": turn_id})

    def _merge_rate_limit(self, key, snapshot):
        # Notifications are sparse: null metadata does not erase previous values.
        bucket = self.rate_limits.setdefault(key, {})
        for field, value in snapshot.items():
            if value is not None:
                if isinstance(value, dict):
                    bucket.setdefault(field, {}).update({k: v for k, v in value.items() if v is not None})
                else:
                    bucket[field] = value

    def _message(self, message):
        method, params = message["method"], message.get("params", {})
        thread_id = params.get("threadId")
        if method == "account/rateLimits/updated":
            with self.condition:
                snapshot = params["rateLimits"]
                self._merge_rate_limit(snapshot.get("limitId") or "codex", snapshot)
                self.rate_limits_error = None
                self._changed()
            return
        if "id" in message:
            if method not in REQUESTS or thread_id not in self.records:
                self.rpc.respond(message["id"], error={"code": -32601, "message": f"网页暂不支持交互：{method}"})
                return
            with self.condition:
                self.requests[str(message["id"])] = message
                self.records[thread_id]["state"] = "waiting"
                self._changed(persist=True)
                if self.push:
                    self.push.notify("有任务需要你处理。")
            return
        with self.condition:
            if thread_id not in self.records:
                return
            record = self.records[thread_id]
            append = None
            if method == "serverRequest/resolved":
                self.requests.pop(str(params["requestId"]), None)
                if not any(r["params"].get("threadId") == thread_id for r in self.requests.values()):
                    record["state"] = "running" if thread_id in self.active else record["state"]
            elif method in ("turn/started", "turn/completed"):
                incoming = params["turn"]
                turn = turn_for(self.threads, thread_id, incoming["id"])
                merge_turn(turn, incoming)
                record["turn_id"] = incoming["id"]
                if method == "turn/completed":
                    self.requests = {key: r for key, r in self.requests.items() if r["params"].get("threadId") != thread_id}
                    record["state"] = "verifying"
                    record["error"] = (incoming.get("error") or {}).get("message")
                    threading.Thread(target=self._finish, args=(thread_id, incoming["id"], incoming["status"]), daemon=True).start()
            elif method in ("item/started", "item/completed"):
                item = params["item"]
                items = turn_for(self.threads, thread_id, params["turnId"])["items"]
                merge_item(items, item)
            elif method in DELTA_FIELDS:
                items = turn_for(self.threads, thread_id, params["turnId"])["items"]
                append = append_output(items, params, DELTA_FIELDS[method])
            elif method == "turn/diff/updated":
                record["diff"] = params["diff"]
            elif method == "error":
                record["error"] = params.get("error", {}).get("message", "Codex 执行出错")
            else:
                return
            record["updated_at"] = time.time()
            if method == "turn/completed" or (method == "item/completed" and item["type"] == "userMessage"):
                self.store.save_thread(thread_id)
            if append is not None:
                append.update(thread_id=thread_id, updated_at=record["updated_at"])
            self._changed(persist=method == "turn/completed", append=append)

    def _finish(self, thread_id, turn_id, status):
        record = self.records[thread_id]
        checks = None
        changes = ""
        try:
            before = self.content_before.get(thread_id)
            if before is not None:
                changes = self._checks.diff(before, self._content_hashes())
                if changes:
                    checks = self.check_structure()
        except Exception as error:
            checks = {"ok": False, "output": f"完成后的检查未能执行：{error}"}
        with self.condition:
            if record.get("turn_id") == turn_id:
                if status == "completed" and (checks or {}).get("ok", True):
                    self.completed_count += 1
                elif status != "interrupted":
                    self.failed_count += 1
                record.update(state=status, unread=True, checks=checks, workspace_changes=changes, updated_at=time.time())
                self._release(thread_id)
                self._changed(persist=True)
                self._queue.continue_if_ready(thread_id)
                if self.push:
                    self.push.notify("有任务已结束，请查看工作台。")

    def answer(self, payload):
        key = str(payload.get("request_id"))
        with self.condition:
            request = self.requests.get(key)
            if not request:
                raise AgentError("这个请求已失效，请刷新会话。", 409)
            params, method = request["params"], request["method"]
            if "thread_id" in payload:
                tid = params["threadId"]
                turn = self.records[tid].get("turn_id")
                if (payload["thread_id"] != tid or payload.get("stream_id") != self.changes.stream_id
                        or not turn or payload.get("turn_id") != turn or params.get("turnId", turn) != turn):
                    raise AgentError("会话或轮次已变化，请刷新后再回答。", 409)
            decision = payload.get("decision")
            if method == "item/tool/requestUserInput":
                answers = payload.get("answers", {})
                expected = {q["id"] for q in params["questions"]}
                if not isinstance(answers, dict) or set(answers) != expected or any(not isinstance(v, str) or not v.strip() for v in answers.values()):
                    raise AgentError("请回答每个问题。")
                result = {"answers": {k: {"answers": [value]} for k, value in answers.items()}}
            elif method == "mcpServer/elicitation/request":
                if decision not in ("accept", "decline", "cancel"):
                    raise AgentError("无效的交互选择。")
                result = {"action": decision, "content": payload.get("content") if decision == "accept" else None}
            elif method == "item/permissions/requestApproval":
                if decision not in ("accept", "decline"):
                    raise AgentError("无效的权限选择。")
                result = {"permissions": params["permissions"] if decision == "accept" else {}, "scope": "turn"}
            else:
                available = params.get("availableDecisions") or ["accept", "decline", "cancel"]
                if decision not in ("accept", "decline", "cancel") or decision not in available:
                    raise AgentError("无效的审批选择。")
                result = {"decision": decision}
            self.requests.pop(key, None)
        try:
            self.rpc.respond(request["id"], result)
        except Exception:
            with self.condition:
                self.requests[key] = request
            raise
        with self.condition:
            thread_id = params["threadId"]
            if thread_id in self.active and not any(r["params"].get("threadId") == thread_id for r in self.requests.values()):
                self.records[thread_id]["state"] = "running"
            self._changed(persist=True)
        return {"ok": True}

    def _content_hashes(self):
        return self._checks.content_hashes()

    def check_structure(self):
        return self._checks.check_structure()
