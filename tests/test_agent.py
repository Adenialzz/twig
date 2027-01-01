"""本地 Codex 桥接的生命周期、写入边界与 HTTP 防护。无需模型请求。"""
import copy
import http.client
import json
import os
import tempfile
import threading
import unittest
from functools import partial
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from backend.agent import AgentError, AgentService, CodexRPC
from backend import server


class FakeRPC:
    def __init__(self, root, on_message, on_exit):
        self.on_message, self.on_exit = on_message, on_exit
        self.calls, self.answers, self.threads = [], [], {}
        self.next_turn = 0
        self.skills = [
            {"name": "wiki-ingest", "description": "收录资料", "path": "/skills/wiki-ingest/SKILL.md", "enabled": True},
            {"name": "hidden", "description": "已禁用", "path": "/skills/hidden/SKILL.md", "enabled": False},
        ]

    def call(self, method, params, **kwargs):
        self.calls.append((method, params))
        if method == "model/list":
            models = [
                {"model": "test-model", "displayName": "Test", "serviceTiers": [{"id": "priority", "description": "Faster"}], "supportedReasoningEfforts": [{"reasoningEffort": "medium"}, {"reasoningEffort": "high"}], "defaultReasoningEffort": "medium"},
                {"model": "other-model", "displayName": "Other", "serviceTiers": [], "supportedReasoningEfforts": [{"reasoningEffort": "low"}], "defaultReasoningEffort": "low"},
            ]
            return {"data": models, "nextCursor": None}
        if method == "skills/list":
            return {"data": [{"cwd": params["cwds"][0], "skills": self.skills, "errors": []}]}
        if method == "initialize":
            return {}
        if method == "config/read":
            return {"config": {"model": "test-model", "model_reasoning_effort": "medium"}}
        if method == "thread/start":
            thread = {"id": f"thread-{len(self.threads) + 1}", "turns": []}
            self.threads[thread["id"]] = copy.deepcopy(thread)
            return {"thread": thread, "model": params["model"]}
        if method in ("thread/read", "thread/resume"):
            return {"thread": copy.deepcopy(self.threads[params["threadId"]])}
        if method == "turn/start":
            self.next_turn += 1
            turn = {"id": str(self.next_turn), "status": "inProgress", "items": []}
            self.on_message({"method": "turn/started", "params": {"threadId": params["threadId"], "turn": turn}})
            return {"turn": turn}
        return {}

    def notify(self, method):
        pass

    def respond(self, request_id, result=None, error=None):
        self.answers.append((request_id, result, error))

    def close(self):
        pass


class ProxyTests(unittest.TestCase):
    def test_dotenv_proxy_is_passed_only_to_codex(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / ".env").write_text('PROXY_URL="http://proxy.example:8080"\n')
            with patch.dict(os.environ, {"http_proxy": "http://old:80", "no_proxy": "internal.example"}, clear=True), patch("backend.workbench.rpc.subprocess.Popen") as popen, patch("backend.workbench.rpc.threading.Thread.start"):
                CodexRPC(root, lambda message: None, lambda reason: None)
                env = popen.call_args.kwargs["env"]
                self.assertEqual(env["http_proxy"], "http://proxy.example:8080")
                self.assertEqual(env["https_proxy"], "http://proxy.example:8080")
                self.assertEqual(env["no_proxy"], "internal.example,localhost,127.0.0.1,::1")
                self.assertEqual(os.environ["http_proxy"], "http://old:80")
                self.assertNotIn("https_proxy", os.environ)

    def test_missing_dotenv_preserves_existing_environment(self):
        with tempfile.TemporaryDirectory() as folder:
            with patch.dict(os.environ, {"https_proxy": "http://existing:8080"}, clear=True), patch("backend.workbench.rpc.subprocess.Popen") as popen, patch("backend.workbench.rpc.threading.Thread.start"):
                CodexRPC(Path(folder), lambda message: None, lambda reason: None)
                self.assertEqual(popen.call_args.kwargs["env"], dict(os.environ))


class AgentTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.agent = AgentService(self.root, FakeRPC)
        self.addCleanup(self.agent.close)

    def start(self):
        return self.agent.send({"text": "范围受限的任务"})["thread_id"]

    def emit(self, method, thread, **params):
        self.agent._message({"method": method, "params": {"threadId": thread, **params}})

    def finish(self, thread, status="completed"):
        self.emit("turn/completed", thread, turn={"id": "1", "status": status, "items": [], "error": None})
        with self.agent.condition:
            self.assertTrue(self.agent.condition.wait_for(lambda: not self.agent.active, timeout=2))

    def test_retry_after_lost_send_response(self):
        tid = self.start()
        self.finish(tid)
        payload = dict(thread_id=tid, text="继续", client_message_id="phone-1")
        result = self.agent.send(payload)
        self.assertEqual(result, {"thread_id": tid})
        self.assertEqual(self.agent.send(payload), result)
        self.assertEqual(self.agent.rpc.next_turn, 2)
        with self.assertRaisesRegex(AgentError, "不同请求"):
            self.agent.send(dict(payload, text="新问题"))
        self.agent.close()
        restored = AgentService(self.root, FakeRPC)
        self.addCleanup(restored.close)
        self.assertEqual(restored.send(payload), result)
        self.assertIsNone(restored.rpc)

    def test_incomplete_send_receipt(self):
        payload = dict(text="继续", client_message_id="phone-2")
        with patch.object(self.agent, "_send", side_effect=RuntimeError("中断")) as send:
            with self.assertRaises(RuntimeError):
                self.agent.send(payload)
            with self.assertRaisesRegex(AgentError, "尚未确认"):
                self.agent.send(payload)
            send.assert_called_once()

    def test_concurrent_send_receipt(self):
        payload = dict(text="继续", client_message_id="phone-3")
        started, release = threading.Event(), threading.Event()

        def dispatch(*args, **kwargs):
            started.set()
            release.wait(timeout=3)
            return {"thread_id": "thread-1"}

        with patch.object(self.agent, "_send", side_effect=dispatch) as send, ThreadPoolExecutor(1) as pool:
            first = pool.submit(self.agent.send, payload)
            self.assertTrue(started.wait(timeout=2))
            with self.assertRaisesRegex(AgentError, "尚未确认"):
                self.agent.send(payload)
            release.set()
            self.assertEqual(first.result(), self.agent.send(payload))
            send.assert_called_once()

    def test_queue_edits_dispatch_and_steer(self):
        tid = self.start()
        def queue(action, **args):
            self.agent.queue(dict(thread_id=tid, action=action, **args))

        queue("steer", turn_id="1", text="补充")
        self.assertEqual(self.agent.rpc.calls[-1][0], "turn/steer")
        self.assertEqual(self.agent.rpc.calls[-1][1]["expectedTurnId"], "1")
        with self.assertRaises(AgentError):
            queue("steer", turn_id="old", text="过期")
        queue("add", text="任务一")
        queue("add", text="任务二")
        first, second = self.agent.state(tid)["queue"]
        queue("move", id=second["id"], target=first["id"])
        queue("edit", id=second["id"], text="修改后的任务")
        self.assertEqual(AgentService(self.root, FakeRPC).queues[tid][0]["text"], "修改后的任务")
        self.emit("turn/completed", tid, turn={"id":"1","status":"completed","items":[]})
        with self.agent.condition:
            self.assertTrue(self.agent.condition.wait_for(
                lambda: self.agent.records[tid]["turn_id"] == "2" and tid not in self.agent.dispatching, timeout=3))
        self.assertEqual(self.agent.rpc.calls[-1][1]["input"][0]["text"], "修改后的任务")
        self.assertEqual(self.agent.state(tid)["queue"], [first])
        queue("remove", id=first["id"])
        self.assertEqual(self.agent.state(tid)["queue"], [])

    def test_queue_pause_pin_and_read(self):
        tid = self.start()
        self.agent.manage_session({"thread_id":tid,"action":"pin"})
        self.agent.queue({"thread_id":tid,"action":"add","text":"稍后处理"})
        self.finish(tid, "interrupted")
        self.assertEqual(len(self.agent.state(tid)["queue"]), 1)
        self.assertTrue(self.agent.records[tid]["pinned"])
        self.agent.manage_session({"thread_id":tid,"action":"read","turn_id":"old"})
        self.assertTrue(self.agent.records[tid]["unread"])
        self.agent.manage_session({"thread_id":tid,"action":"read","turn_id":"1"})
        self.assertFalse(self.agent.records[tid]["unread"])
        self.agent.queue({"thread_id":tid,"action":"resume"})
        with self.agent.condition:
            self.assertTrue(self.agent.condition.wait_for(lambda: tid not in self.agent.dispatching, timeout=3))
        self.assertEqual(self.agent.state(tid)["queue"], [])
        self.assertEqual(self.agent.records[tid]["turn_id"], "2")

    def test_session_management_and_archive_resume(self):
        tid = self.start()
        manage = self.agent.manage_session
        for action in ("archive", "delete", "restore"):
            with self.assertRaises(AgentError) as caught:
                manage({"thread_id": tid, "action": action})
            self.assertEqual(caught.exception.status, 409)
        manage({"thread_id": tid, "action": "rename", "title": "  新名称  "})
        self.finish(tid)
        timestamp = self.agent.records[tid]["updated_at"]
        for title in ("   ", "a\nb", None):
            with self.assertRaises(AgentError):
                manage({"thread_id": tid, "action": "rename", "title": title})
        manage({"thread_id": tid, "action": "archive"})
        restored = AgentService(self.root, FakeRPC)
        record = restored.state(tid)["sessions"][0]
        self.assertTrue(record["archived"])
        self.assertEqual(record["title"], "新名称")
        self.assertEqual(record["updated_at"], timestamp)
        manage({"thread_id": tid, "action": "restore"})
        self.assertFalse(self.agent.records[tid]["archived"])
        manage({"thread_id": tid, "action": "archive"})
        self.agent.send({"thread_id": tid, "text": "继续"})
        self.assertFalse(self.agent.records[tid].get("archived"))

    def test_delete_is_local_only_and_rolls_back_on_failure(self):
        tid = self.start()
        self.finish(tid)
        history = self.agent._history(tid)
        self.assertTrue(history.exists())
        payload = {"thread_id": tid, "action": "delete"}
        unlink = Path.unlink
        def fail_delete(path, *args, **kwargs):
            if path == history:
                raise PermissionError()
            return unlink(path, *args, **kwargs)
        with patch.object(Path, "unlink", fail_delete), self.assertRaises(PermissionError):
            self.agent.manage_session(payload)
        self.assertIn(tid, self.agent.records)
        self.assertIn(tid, AgentService(self.root, FakeRPC).records)
        self.assertTrue(history.exists())
        calls = list(self.agent.rpc.calls)
        self.agent.manage_session(payload)
        self.assertEqual(self.agent.rpc.calls, calls)
        self.assertIn(tid, self.agent.rpc.threads)
        self.assertFalse(history.exists())
        self.assertNotIn(tid, self.agent.threads)
        self.assertNotIn(tid, self.agent.loaded)
        self.assertNotIn(tid, AgentService(self.root, FakeRPC).records)
        with self.assertRaises(AgentError):
            self.agent.send({"thread_id": tid, "text": "无法继续"})

    def test_delete_while_loading_legacy_history_cannot_recreate_file(self):
        tid = self.start()
        self.finish(tid)
        self.agent.threads.clear()
        self.agent._history(tid).unlink()
        def read(method, params):
            self.agent.manage_session({"thread_id": tid, "action": "delete"})
            return {"thread": {"id": tid, "turns": []}}
        with patch.object(self.agent.rpc, "call", side_effect=read), self.assertRaises(AgentError):
            self.agent.state(tid)
        self.assertFalse(self.agent._history(tid).exists())
        self.assertNotIn(tid, self.agent.threads)

    def test_project_threads_keep_their_directory_after_restart(self):
        config = self.agent.registry.with_name("workspaces.json")
        config.parent.mkdir()
        projects = {name: str(self.root / name) for name in ("A", "B")}
        for path in projects.values():
            Path(path).mkdir()
        config.write_text(json.dumps(projects))
        self.agent = AgentService(self.root, FakeRPC)
        threads = {}
        with patch.object(self.agent, "_content_hashes") as hashes:
            for number, (name, path) in enumerate(projects.items(), 1):
                thread = self.agent.send({"workspace": name, "text": "/test pwd"})["thread_id"]
                threads[name] = thread
                rpc = self.agent.rpc
                self.assertEqual(rpc.calls[-3][1]["cwds"], [path])
                self.assertNotIn("developerInstructions", rpc.calls[-2][1])
                self.assertEqual(rpc.calls[-2][1]["cwd"], path)
                self.assertEqual(rpc.calls[-1][1]["cwd"], path)
                self.emit("turn/completed", thread, turn={"id": str(number), "status": "completed", "items": []})
                with self.agent.condition:
                    self.assertTrue(self.agent.condition.wait_for(lambda: not self.agent.active, timeout=2))
            hashes.assert_not_called()
        self.assertNotEqual(threads["A"], threads["B"])
        restored = AgentService(self.root, lambda *args: rpc)
        restored.send({"thread_id": threads["A"], "text": "继续"})
        method, resume = rpc.calls[-2]
        self.assertEqual(method, "thread/resume")
        self.assertEqual(resume["threadId"], threads["A"])
        self.assertEqual(resume["cwd"], projects["A"])
        self.assertNotIn("developerInstructions", resume)
        self.assertEqual(rpc.calls[-1][1]["cwd"], projects["A"])

    def test_project_lifecycle_keeps_files_and_history(self):
        projects = self.agent.projects
        parent = str(self.root)
        project = self.root / "项目甲"
        revision = self.agent.revision
        projects({"action": "create", "path": parent, "name": project.name})
        self.assertGreater(self.agent.revision, revision)
        self.assertEqual(projects({"action": "browse", "path": parent})["folders"], [project.name])
        (project / "note").write_text("保留")
        thread = self.agent.send({"text": "pwd", "workspace": project.name})["thread_id"]
        remove = {"action": "remove", "name": project.name}
        with self.assertRaises(AgentError):
            projects(remove)
        self.finish(thread)
        projects(remove)
        self.assertEqual((project / "note").read_text(), "保留")
        self.assertIn(thread, self.agent.records)
        with self.assertRaisesRegex(AgentError, "已移除"):
            self.agent.send({"thread_id": thread, "text": "pwd"})
        projects({"action": "open", "path": str(project), "name": project.name})
        restored = AgentService(self.root, FakeRPC)
        self.assertEqual(restored._cwd(project.name, restored.records[thread]), str(project))

    def test_project_creation_rejects_conflicts_and_rolls_back(self):
        projects = self.agent.projects
        (self.root / "existing").mkdir()
        for name in ("Wiki", "", "../escape", "/tmp", "existing"):
            with self.assertRaises(AgentError):
                projects({"action": "create", "path": str(self.root), "name": name})
        with self.assertRaises(AgentError):
            projects({"action": "remove", "name": "Wiki"})
        with patch("backend.workbench.catalogs.write_files", side_effect=PermissionError()), self.assertRaises(AgentError):
            projects({"action": "create", "path": str(self.root), "name": "rollback"})
        self.assertFalse((self.root / "rollback").exists())
        self.assertEqual(list(self.agent.workspaces), ["Wiki"])

    def test_invalid_workspace_never_falls_back(self):
        self.agent.workspaces["A"] = self.root / "missing"
        for name in ("A", str(self.root), "removed"):
            with self.assertRaises(AgentError):
                self.agent.send({"workspace": name, "text": "pwd"})
        self.agent.workspaces["A"] = self.root
        self.agent.records["old"] = {"workspace": "A", "cwd": "/old"}
        with self.assertRaisesRegex(AgentError, "路径已变化"):
            self.agent.send({"thread_id": "old", "text": "pwd"})
        with self.assertRaisesRegex(AgentError, "不能切换"):
            self.agent.send({"thread_id": "old", "workspace": "Wiki", "text": "pwd"})
        with self.assertRaisesRegex(AgentError, "知识库资料"):
            self.agent.send({"workspace": "A", "context_doc": "abc", "text": "pwd"})
        self.assertIsNone(self.agent.rpc)

    def test_rate_limits_initial_read_and_sparse_account_notification(self):
        original = FakeRPC.call
        def with_usage(rpc, method, params, **kwargs):
            if method == "account/rateLimits/read":
                return {"rateLimitsByLimitId": {"codex": {
                    "primary": {"usedPercent": 20, "windowDurationMins": 300, "resetsAt": 1900000000},
                    "secondary": {"usedPercent": 50, "windowDurationMins": 10080},
                }, "other": {"limitName": "Other", "primary": {"usedPercent": 10}}}}
            return original(rpc, method, params, **kwargs)
        with patch.object(FakeRPC, "call", with_usage):
            self.agent.connect()
        before = self.agent.state()
        self.agent._message({"method": "account/rateLimits/updated", "params": {"rateLimits": {
            "limitId": "codex", "primary": {"usedPercent": 32, "resetsAt": None}, "secondary": None,
        }}})
        state = self.agent.state()
        self.assertGreater(state["revision"], before["revision"])
        quota = state["rate_limits"]["codex"]
        self.assertEqual(quota["primary"], {"usedPercent": 32, "windowDurationMins": 300, "resetsAt": 1900000000})
        self.assertEqual(quota["secondary"]["usedPercent"], 50)
        self.assertIn("other", state["rate_limits"])
        self.assertEqual(before["rate_limits"]["codex"]["primary"]["usedPercent"], 20)

    def test_unavailable_rate_limits_do_not_block_chat(self):
        original = FakeRPC.call
        def unavailable(rpc, method, params, **kwargs):
            if method == "account/rateLimits/read":
                raise AgentError("Usage unavailable")
            return original(rpc, method, params, **kwargs)
        with patch.object(FakeRPC, "call", unavailable):
            thread = self.start()
        state = self.agent.state()
        self.assertTrue(state["connected"])
        self.assertEqual(state["active"], [thread])
        self.assertEqual(state["rate_limits"], {})
        self.assertEqual(state["rate_limits_error"], "Usage unavailable")

    def test_stream_completion_history_resume_and_followup_write_request(self):
        thread = self.start()
        call = next(p for m, p in self.agent.rpc.calls if m == "turn/start")
        start = next(p for m, p in self.agent.rpc.calls if m == "thread/start")
        self.assertEqual(start["model"], "gpt-6-luna")
        self.assertEqual(call["effort"], "low")
        self.assertEqual(self.agent.records[thread]["effort"], "low")
        self.assertEqual(self.agent.state()["model"], "gpt-6-luna")
        self.assertEqual(self.agent.records[thread]["model"], "gpt-6-luna")
        self.assertNotIn("approvalsReviewer", start)
        self.assertEqual(start["approvalPolicy"], "never")
        self.assertEqual(start["sandbox"], "danger-full-access")
        self.assertEqual(call["sandboxPolicy"], {"type": "dangerFullAccess"})
        self.assertEqual(call["approvalPolicy"], "never")
        self.assertEqual([item["type"] for item in call["input"]], ["text"])
        self.emit("item/started", thread, turnId="1", item={"id": "a", "type": "agentMessage", "text": ""})
        self.emit("item/agentMessage/delta", thread, turnId="1", itemId="a", delta="有出处的回答")
        self.emit("turn/completed", thread, turn={"id": "1", "status": "completed", "items": [{"id": "final", "type": "agentMessage", "text": "最终答复"}]})
        with self.agent.condition:
            self.assertTrue(self.agent.condition.wait_for(lambda: not self.agent.active, timeout=2))
        history = self.agent.state(thread)["thread"]
        self.assertEqual([item["text"] for item in history["turns"][0]["items"]], ["有出处的回答", "最终答复"])
        self.agent.rpc.threads[thread] = history
        self.agent.records[thread]["mode"] = "query"
        with self.agent.condition:
            self.agent._changed(persist=True)
        restored = AgentService(self.root, lambda *args: self.agent.rpc)
        self.assertEqual(restored.state(thread)["thread"], history)
        restored.send({"thread_id": thread, "text": "请将刚才的结论收录到知识库"})
        self.assertTrue(any(m == "thread/resume" for m, _ in self.agent.rpc.calls))
        resumed = next(p for m, p in self.agent.rpc.calls if m == "thread/resume")
        self.assertNotIn("model", resumed)
        self.assertNotIn("model", self.agent.rpc.calls[-1][1])
        self.assertEqual(self.agent.rpc.calls[-1][1]["effort"], "low")
        self.assertEqual(resumed["sandbox"], "danger-full-access")
        self.assertNotIn("approvalsReviewer", resumed)
        self.assertEqual(resumed["approvalPolicy"], "never")
        self.assertEqual(self.agent.rpc.calls[-1][1]["sandboxPolicy"], {"type": "dangerFullAccess"})
        self.assertEqual(self.agent.rpc.calls[-1][1]["approvalPolicy"], "never")
        self.assertIn("不受历史会话类型限制", resumed["developerInstructions"])
        self.assertIn("普通问答和核验只读", resumed["developerInstructions"])
        self.assertEqual(self.agent.rpc.calls[-1][1]["threadId"], thread)

    def test_model_and_fast_can_change_on_existing_thread(self):
        thread = self.start()
        self.finish(thread)
        self.agent.send({"thread_id": thread, "text": "继续", "model": "test-model", "fast": True})
        options = self.agent.rpc.calls[-1][1]
        self.assertEqual((options["model"], options["serviceTier"], options["effort"]), ("test-model", "priority", "medium"))
        self.assertEqual(self.agent.records[thread]["service_tier"], "priority")
        turn_id = self.agent.records[thread]["turn_id"]
        self.emit("turn/completed", thread, turn={"id": turn_id, "status": "completed", "items": []})
        with self.agent.condition:
            self.assertTrue(self.agent.condition.wait_for(lambda: not self.agent.active, timeout=2))
        self.agent.send({"thread_id": thread, "text": "换模型", "model": "other-model", "fast": False})
        options = self.agent.rpc.calls[-1][1]
        self.assertEqual((options["model"], options["serviceTier"], options["effort"]), ("other-model", "default", "low"))
        saved = json.loads(self.agent.registry.read_text())[thread]
        self.assertEqual((saved["model"], saved["service_tier"]), ("other-model", "default"))
        self.assertEqual(sum(method == "thread/start" for method, _ in self.agent.rpc.calls), 1)

    def test_codex_selected_effort_is_sent_and_saved(self):
        thread = self.agent.send({"text": "开始", "model": "test-model", "effort": "high"})["thread_id"]
        self.assertEqual(self.agent.rpc.calls[-1][1]["effort"], "high")
        self.assertEqual(self.agent.records[thread]["effort"], "high")

    def test_invalid_model_or_unsupported_fast_does_not_start_a_thread(self):
        for options in ({"model": "test-model", "effort": "max"}, {"model": "missing"}, {"fast": "yes"}, {"model": "other-model", "fast": True}):
            with self.subTest(options=options), self.assertRaises(AgentError):
                self.agent.send({"text": "你好", **options})
        self.assertFalse(any(method == "thread/start" for method, _ in self.agent.rpc.calls))

    def test_model_cache_keeps_old_list_during_refresh_and_after_failure(self):
        started, release = threading.Event(), threading.Event()

        def slow_refresh(root):
            started.set()
            self.assertTrue(release.wait(3))
            return [{"model": "new"}]

        with patch("backend.agent.agy_models", return_value=[{"model": "old"}]) as fetch:
            old = self.agent.models("agy")
            self.assertEqual(self.agent.models("agy"), old)
            fetch.assert_called_once()
            self.assertEqual(self.agent.model_timers["agy"].interval, 86400)
            self.assertNotEqual(self.agent.models(), old)
            fetch.side_effect = slow_refresh
            with ThreadPoolExecutor(1) as pool:
                pending = pool.submit(self.agent._models._refresh_bg, "agy")
                self.assertTrue(started.wait(2))
                self.assertEqual(self.agent.models("agy"), old)
                release.set()
                pending.result()
            self.assertEqual(self.agent.state()["model_versions"], {"agy": 1})
            fetch.side_effect = RuntimeError("offline")
            with self.assertRaises(AgentError):
                self.agent.models("agy", refresh=True)
            self.assertEqual(self.agent.models("agy")["models"], [{"model": "new"}])
            self.assertEqual(fetch.call_count, 3)
            self.agent.close()
            self.assertFalse(self.agent.model_timers)

    def test_first_load_coalesces_and_failed_first_request_can_retry(self):
        with patch("backend.agent.dsh_models", side_effect=RuntimeError("offline")):
            with self.assertRaises(AgentError):
                self.agent.models("dsh")
        started, release = threading.Event(), threading.Event()

        def load(root):
            started.set()
            self.assertTrue(release.wait(3))
            return [{"model": "test"}]

        with patch("backend.agent.dsh_models", side_effect=load) as fetch, ThreadPoolExecutor(2) as pool:
            first = pool.submit(self.agent.models, "dsh")
            self.assertTrue(started.wait(2))
            second = pool.submit(self.agent.models, "dsh")
            release.set()
            self.assertEqual(first.result(), second.result())
            fetch.assert_called_once()

    def test_model_list_collects_all_pages(self):
        self.agent.connect()
        original = self.agent.rpc.call
        pages = []
        def paged(method, params):
            if method != "model/list":
                return original(method, params)
            pages.append(params["cursor"])
            result = original(method, params)
            index = 0 if params["cursor"] is None else 1
            return {"data": [result["data"][index]], "nextCursor": "next" if index == 0 else None}
        with patch.object(self.agent.rpc, "call", side_effect=paged):
            models = self.agent.models()["models"]
        self.assertEqual(pages, [None, "next"])
        self.assertEqual([model["model"] for model in models], ["test-model", "other-model"])
        self.assertIsNone(models[1]["fast_tier"])

    def test_skill_discovery_and_explicit_invocation(self):
        listed = self.agent.skills()
        self.assertEqual([item["name"] for item in listed["skills"]], ["wiki-ingest"])
        self.assertEqual(self.agent.rpc.calls[-1][1], {"cwds": [str(self.root)], "forceReload": True})
        self.agent.send({"text": "/wiki-ingest 请收录链接", "skills": listed["skills"]})
        inputs = self.agent.rpc.calls[-1][1]["input"]
        self.assertEqual(inputs[0]["text"], "/wiki-ingest 请收录链接")
        self.assertEqual(inputs[1], {"type": "skill", "name": "wiki-ingest", "path": "/skills/wiki-ingest/SKILL.md"})

    def test_manual_mentions_deleted_markers_and_literal_dollars(self):
        self.agent.connect()
        selected = [{"name": "wiki-ingest", "path": "/skills/wiki-ingest/SKILL.md"}]
        self.assertEqual(len(self.agent._skill_inputs("/wiki-ingest /wiki-ingest 请收录", [])), 1)
        for message in ("普通提问", "/wiki-ingestion", "$100", "$wiki-ingest", r"\/wiki-ingest", "//wiki-ingest", "a/wiki-ingest",
                        "/wiki-ingest/file", "https://example.org/wiki-ingest", "/wiki-ingest.md"):
            self.assertEqual(self.agent._skill_inputs(message, selected), [], message)

    def test_selected_skill_must_be_enabled_and_match_server_path(self):
        self.agent.connect()
        for selection in ([{"name": "wiki-ingest", "path": "/etc/passwd"}], [{"name": "hidden", "path": "/skills/hidden/SKILL.md"}], ["wiki-ingest"]):
            with self.subTest(selection=selection), self.assertRaises(AgentError):
                self.agent.send({"text": "/wiki-ingest /hidden", "skills": selection})
        self.assertFalse(any(method == "thread/start" for method, _ in self.agent.rpc.calls))

    def test_duplicate_skill_names_require_a_selection(self):
        self.agent.connect()
        self.agent.rpc.skills.append({"name": "wiki-ingest", "description": "另一个", "path": "/other/wiki-ingest/SKILL.md", "enabled": True})
        with self.assertRaisesRegex(AgentError, "多个同名技能"):
            self.agent._skill_inputs("/wiki-ingest 收录", [])
        inputs = self.agent._skill_inputs("/wiki-ingest 收录", [{"name": "wiki-ingest", "path": "/other/wiki-ingest/SKILL.md"}])
        self.assertEqual(inputs[0]["path"], "/other/wiki-ingest/SKILL.md")

    def test_codex_concurrent_threads_and_local_history(self):
        first, second = self.start(), self.start()
        self.assertEqual(set(self.agent.state()["active"]), {first, second})
        self.emit("turn/completed", first, turn={"id": "1", "status": "completed", "items": []})
        with self.agent.condition:
            self.assertTrue(self.agent.condition.wait_for(lambda: first not in self.agent.active, 2))
        self.assertIn(second, self.agent.active)
        self.agent._disconnected("断线")
        restored = AgentService(self.root, FakeRPC)
        self.assertEqual(restored.state(first)["thread"]["turns"][0]["status"], "completed")
        self.assertEqual(restored.state(second)["thread"]["turns"][0]["status"], "interrupted")
        self.assertIsNone(restored.rpc)

    def test_one_active_turn_stop_and_disconnect(self):
        thread = self.start()
        with self.assertRaisesRegex(AgentError, "已有任务"):
            self.agent.send({"thread_id": thread, "text": "再发"})
        with self.assertRaisesRegex(AgentError, "执行轮次已变化"):
            self.agent.stop(thread, "old")
        self.agent.stop(thread)
        self.assertEqual(self.agent.rpc.calls[-1], ("turn/interrupt", {"threadId": thread, "turnId": "1"}))
        self.agent._disconnected("连接中断")
        self.assertFalse(self.agent.active)
        self.assertEqual(self.agent.state()["sessions"][0]["state"], "interrupted")
        self.assertFalse(self.agent.connected)

    def test_phone_answer_is_bound_to_the_displayed_request(self):
        thread = self.start()
        self.agent._message({"id": 7, "method": "item/tool/requestUserInput", "params": {
            "threadId": thread, "turnId": "1", "questions": [{"id": "scope", "question": "范围？"}]}})
        state = self.agent.state(thread)
        phone = dict(thread_id=thread, stream_id=state["stream_id"], turn_id="1",
                     request_id="7", answers={"scope": "全文"})
        for key in ("stream_id", "thread_id", "turn_id"):
            with self.subTest(key=key), self.assertRaises(AgentError) as error:
                self.agent.answer({**phone, key: "other"})
            self.assertEqual(error.exception.status, 409)
        self.assertFalse(self.agent.rpc.answers)
        self.agent.answer({"request_id": 7, "answers": {"scope": "第一章"}})
        with self.assertRaisesRegex(AgentError, "失效"):
            self.agent.answer(phone)
        self.assertEqual(len(self.agent.rpc.answers), 1)
        self.assertFalse(self.agent.state(thread)["requests"])

    def test_pending_requests_require_explicit_valid_response(self):
        thread = self.start()
        self.agent._message({"id": 7, "method": "item/tool/requestUserInput", "params": {
            "threadId": thread, "questions": [{"id": "scope", "question": "范围？"}]}})
        self.assertEqual(self.agent.state(thread)["sessions"][0]["state"], "waiting")
        self.assertFalse(self.agent.rpc.answers)
        with self.assertRaisesRegex(AgentError, "每个问题"):
            self.agent.answer({"request_id": 7, "answers": {}})
        self.agent.answer({"request_id": 7, "answers": {"scope": "仅这篇"}})
        self.assertEqual(self.agent.rpc.answers[-1][1], {"answers": {"scope": {"answers": ["仅这篇"]}}})
        self.agent._message({"id": 8, "method": "item/commandExecution/requestApproval", "params": {"threadId": thread, "command": "a command"}})
        self.agent.answer({"request_id": 8, "decision": "decline"})
        self.assertEqual(self.agent.rpc.answers[-1][1], {"decision": "decline"})
        with self.assertRaisesRegex(AgentError, "失效"):
            self.agent.answer({"request_id": 8, "decision": "accept"})

    def test_approval_choices_and_permission_grants_are_scoped(self):
        thread = self.start()
        self.agent._message({"id": 9, "method": "item/commandExecution/requestApproval", "params": {
            "threadId": thread, "availableDecisions": ["accept", "cancel"]}})
        with self.assertRaisesRegex(AgentError, "无效"):
            self.agent.answer({"request_id": 9, "decision": "decline"})
        self.agent.answer({"request_id": 9, "decision": "cancel"})
        self.agent._message({"id": 10, "method": "item/permissions/requestApproval", "params": {
            "threadId": thread, "permissions": {"network": {"enabled": True}}}})
        self.agent.answer({"request_id": 10, "decision": "accept"})
        self.assertEqual(self.agent.rpc.answers[-1][1], {"permissions": {"network": {"enabled": True}}, "scope": "turn"})

    def test_start_failure_releases_active_task_and_reports_error(self):
        self.agent.connect()
        original = self.agent.rpc.call
        def fail_start(method, params):
            if method == "turn/start":
                raise AgentError("登录已过期", 502)
            return original(method, params)
        with patch.object(self.agent.rpc, "call", side_effect=fail_start):
            with self.assertRaisesRegex(AgentError, "登录已过期"):
                self.start()
        self.assertFalse(self.agent.active)
        self.assertEqual(self.agent.state()["sessions"][0]["state"], "failed")

    def test_write_completion_verifies_and_reports_without_claiming_deep_pass(self):
        original = self.root / "source/notes/existing.md"
        original.parent.mkdir(parents=True)
        original.write_text("已有未提交内容")
        thread = self.start()
        original.write_text("本轮修改后的内容")
        call = next(p for m, p in self.agent.rpc.calls if m == "turn/start")
        self.assertEqual(call["sandboxPolicy"], {"type": "dangerFullAccess"})
        self.assertEqual(call["approvalPolicy"], "never")
        with patch.object(self.agent, "check_structure", return_value={"ok": False, "output": "缺失卡片"}):
            self.finish(thread)
        record = self.agent.state()["sessions"][0]
        self.assertEqual(record["state"], "completed")
        self.assertFalse(record["checks"]["ok"])
        self.assertEqual(record["workspace_changes"], "修改  source/notes/existing.md")

    def test_unchanged_content_does_not_run_checks_even_with_existing_files(self):
        original = self.root / "wiki/cards/existing.md"
        original.parent.mkdir(parents=True)
        original.write_text("已有改动")
        thread = self.start()
        with patch.object(self.agent, "check_structure") as check:
            self.finish(thread)
        check.assert_not_called()
        self.assertIsNone(self.agent.records[thread]["checks"])

    def test_created_and_deleted_content_is_detected_on_interrupted_turns(self):
        for operation in ("create", "delete"):
            with self.subTest(operation=operation):
                path = self.root / "wiki/new.md"
                path.parent.mkdir(exist_ok=True)
                thread = self.start()
                if operation == "create":
                    path.write_text("新增资料")
                else:
                    path.unlink()
                turn_id = self.agent.records[thread]["turn_id"]
                with patch.object(self.agent, "check_structure", return_value={"ok": True, "output": "通过"}):
                    self.emit("turn/completed", thread, turn={"id": turn_id, "status": "interrupted", "items": []})
                    with self.agent.condition:
                        self.assertTrue(self.agent.condition.wait_for(lambda: not self.agent.active, timeout=2))
                self.assertTrue(self.agent.records[thread]["checks"]["ok"])
                self.assertEqual(self.agent.records[thread]["state"], "interrupted")

    def test_restart_does_not_claim_an_unfinished_turn_completed(self):
        self.start()
        restored = AgentService(self.root, FakeRPC)
        self.assertEqual(restored.state()["sessions"][0]["state"], "interrupted")
        self.assertFalse(restored.active)


class HTTPTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.enterContext(patch.object(server, "ROOT", root))
        for path in ("web/dist/index.html", "wiki/card.md", ".git/config", ".agent-wiki/sessions.json", "source/.hidden.md"):
            file = root / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("{}")
        (root / "web/dist/leak").symlink_to(root / ".git/config")
        self.server = server.ThreadingHTTPServer(("127.0.0.1", 0), partial(server.Handler, directory=str(root)))
        self.server.agent = AgentService(root, FakeRPC)
        self.addCleanup(self.server.agent.close)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, method, path, headers=None, body=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port)
        connection.request(method, path, body=body, headers=headers or {})
        response = connection.getresponse()
        status, content = response.status, response.read()
        connection.close()
        return status, content

    def test_app_routes_serve_index_for_direct_navigation(self):
        index = self.request("GET", "/web/index.html")
        self.assertEqual(index[0], 200)
        for path in (
            "/", "/agent", "/graph", "/journal", "/library?topic=agent",
            "/library", "/annotations", "/note-new",
            "/doc/Abc_1-2", "/doc/a/source?anchor=intro", "/doc/a/zh", "/doc/a/note", "/doc/a/edit",
            "/topic/ai-agents", "/topic/%E4%B8%BB%E9%A2%98%20v1.2", "/journal/entry-1", "/agent/thread_1",
            "/notes", "/articles", "/resources",
            "/resources/paper", "/resources/article", "/resources/docs", "/resources/product", "/resources/git_repo",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.request("GET", path), index)
                self.assertEqual(self.request("HEAD", path), (200, b""))
        for path in (
            "/unknown", "/api/unknown", "/source-edit?doc=abc123", "/doc/a/b", "/doc/a/source/extra", "/doc/a.md", "/doc//note",
            "/topic/a%2Fb", "/topic/a%5Cb", "/topic/a/b", "/topic/%FF", "/journal/entry.md", "/agent/a/b",
            "/resources/unknown", "/resources/paper/edit",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.request("GET", path)[0], 404)
                self.assertEqual(self.request("HEAD", path)[0], 404)

    def test_static_hidden_traversal_symlink_and_directory_boundaries(self):
        self.assertEqual(self.request("GET", "/wiki/card.md")[0], 200)
        for path in ("/.git/config", "/.agent-wiki/sessions.json", "/source/.hidden.md", "/web/leak", "/web/src/App.tsx", "/web/package.json", "/wiki/", "/web/%2e%2e/.git/config"):
            with self.subTest(path=path):
                self.assertEqual(self.request("GET", path)[0], 404)
                self.assertEqual(self.request("HEAD", path)[0], 404)

    def test_manual_model_refresh_requires_local_write_header(self):
        path = "/api/agent/models/refresh"
        payload = json.dumps({"runtime": "agy"})
        self.assertEqual(self.request("POST", path, body=payload)[0], 403)
        headers = {"X-Wiki-Request": "agent-wiki", "Origin": f"http://127.0.0.1:{self.server.server_port}"}
        with patch("backend.agent.agy_models", side_effect=[[{"model": "a"}], [{"model": "b"}]]) as fetch:
            get = "/api/agent/models?runtime=agy"
            self.assertEqual(json.loads(self.request("GET", get)[1])["models"][0]["model"], "a")
            self.assertEqual(self.request("POST", path, headers, payload)[0], 200)
            self.assertEqual(json.loads(self.request("GET", get)[1])["models"][0]["model"], "b")
            self.assertEqual(fetch.call_count, 2)

    def test_post_requires_local_origin_and_custom_header(self):
        endpoint = "/api/agent/connect"
        self.assertEqual(self.request("POST", endpoint, body="{}")[0], 403)
        headers = {"X-Wiki-Request": "agent-wiki", "Origin": "https://evil.example"}
        self.assertEqual(self.request("POST", endpoint, headers, "{}")[0], 403)
        headers["Origin"] = f"http://127.0.0.1:{self.server.server_port}"
        self.assertEqual(self.request("POST", endpoint, headers, "{}")[0], 200)
        headers["Host"] = f"evil.example:{self.server.server_port}"
        self.assertEqual(self.request("GET", "/api/agent/state", headers)[0], 403)
