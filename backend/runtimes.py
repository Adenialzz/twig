"""本机 CLI 适配器。每轮独占子进程，原生会话 ID 跨轮保留。"""
from collections import deque
import json
import os
from pathlib import Path
import signal
import subprocess
import threading
from tempfile import NamedTemporaryFile
from contextlib import contextmanager
from uuid import uuid4

from dotenv import dotenv_values


def runtime_env(root):
    env = os.environ.copy()
    proxy = dotenv_values(Path(root) / ".env").get("PROXY_URL")
    if proxy:
        env.update(http_proxy=proxy, https_proxy=proxy,
                   no_proxy=",".join(filter(None, [env.get("no_proxy") or env.get("NO_PROXY"),
                                                   "localhost,127.0.0.1,::1"])))
    return env


@contextmanager
def dsh_patch(rows):
    if not rows:
        yield ["dsh", "headless"]
        return
    with NamedTemporaryFile(mode="w", suffix=".yml", encoding="utf-8") as patch:
        json.dump(rows, patch, ensure_ascii=False)
        patch.flush()
        yield ["dsh", "--profile", "headless", "--patch", patch.name]


def dsh_catalog(root, cwd, *, skills=False):
    plugin = Path(__file__).with_name("dsh_models.mjs").resolve()
    rows = [{"id": "headless-runner", "disabled": True},
            {"insert": [{"id": "wiki-models", "name": str(plugin), "config": {"skills": skills}}]}]
    with dsh_patch(rows) as args:
        result = subprocess.run([*args, "-"], cwd=cwd, env=runtime_env(root),
                                input="", capture_output=True, text=True, timeout=25)
    if result.returncode:
        raise RuntimeError("DSH 无法读取原生目录，请检查本机 headless 配置。")
    return json.loads(result.stdout)


def dsh_models(root):
    return dsh_catalog(root, root)


def agy_models(root):
    result = subprocess.run(["agy", "models"], cwd=root, env=runtime_env(root),
                            capture_output=True, text=True, timeout=20)
    if result.returncode:
        raise RuntimeError(result.stderr or "agy models 执行失败")
    return [{"model": key, "name": name} for line in result.stdout.splitlines()
            if "\t" in line for key, name in [line.split("\t", 1)]]


class CliTurn:
    def __init__(self, record, emit, bind):
        self.record = record
        self.emit = emit
        self.bind = bind
        self.process = None
        self.stopped = False
        self.tools = {}

    def tool(self, key, name=None, status="inProgress", result=None):
        item = self.tools.setdefault(key, {"type": "mcpToolCall", "id": "tool-" + key,
                                           "server": self.record["runtime"], "tool": name or key})
        item["status"] = status
        if result is not None:
            item["result"] = result
        self.emit(item.copy())

    def terminate(self):
        proc = self.process
        if proc and proc.poll() is None:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass

    def stop(self):
        self.stopped = True
        self.terminate()

    def run(self, root, prompt):
        self.launch(root, prompt, self.command())

    def launch(self, root, prompt, command):
        if self.stopped:
            return
        with subprocess.Popen(command, cwd=self.record["cwd"], env=runtime_env(root),
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              start_new_session=True, text=True, encoding="utf-8", errors="replace") as proc:
            self.process = proc
            errors = deque(maxlen=12)
            reader = threading.Thread(target=lambda: errors.extend(proc.stderr), daemon=True)
            reader.start()
            try:
                if not self.stopped:
                    return self.exchange(prompt)
            except (EOFError, BrokenPipeError):
                reader.join(timeout=0.3)
                raise RuntimeError("".join(errors)[-2000:] or "运行时提前退出，请检查本机登录和配置。") from None
            finally:
                self.terminate()
                reader.join(timeout=1)


class DeepSeek(CliTurn):
    def run(self, root, prompt):
        rows = []
        if self.record.get("model"):
            provider, model = json.loads(self.record["model"])
            config = {"provider": provider, "model": model}
            if self.record.get("effort"):
                config["reasoningEffort"] = self.record["effort"]
            rows.append({"id": "agent-default-model", "config": config})
        with dsh_patch(rows) as args:
            args.extend(["--json", "--permission-mode", "danger-full-access", "--approval-policy", "never"])
            if self.record.get("native_id"):
                args.extend(["--session-id", self.record["native_id"]])
            self.launch(root, prompt, [*args, "-"])

    def exchange(self, prompt):
        proc = self.process
        proc.stdin.write(prompt)
        proc.stdin.close()
        final = None
        texts = []
        for line in proc.stdout:
            event = json.loads(line)
            kind = event["type"]
            if kind == "session":
                self.bind(event["sessionId"])
            elif kind == "text":
                texts.append(event["text"])
                self.emit({"type": "agentMessage", "id": str(len(texts)), "text": event["text"]})
            elif kind == "tool_call":
                self.tool(event["callId"], event["tool"], result=event.get("input"))
            elif kind == "tool_result":
                self.tool(event["callId"], status="failed" if event["status"] == "error" else "completed",
                          result=event.get("error") or event.get("result"))
            elif kind == "error":
                raise RuntimeError(event["message"])
            elif kind == "final":
                final = event
        if not final:
            raise EOFError
        reason = final.get("reason") or {}
        if proc.wait(timeout=10) or reason.get("kind") != "completed":
            raise RuntimeError((reason.get("error") or {}).get("message") or f"DSH 未完成任务 {reason}")
        answer = final["text"]
        if answer and answer not in ("".join(texts), "\n".join(texts), *texts[-1:]):
            self.emit({"type": "agentMessage", "id": "final", "text": answer})


class Antigravity(CliTurn):
    instructions = ""

    def command(self):
        return ["agy", "acp", "--stdio", "--dangerously-skip-permissions"]

    def write(self, **data):
        self.process.stdin.write(json.dumps({"jsonrpc": "2.0", **data}) + "\n")
        self.process.stdin.flush()

    def call(self, method, *, wait_commands=False, **params):
        key = uuid4().hex
        self.write(id=key, method=method, params=params)
        reply = None
        for line in self.process.stdout:
            msg = json.loads(line)
            if msg.get("id") == key:
                if "error" in msg:
                    raise RuntimeError(msg["error"]["message"])
                reply = msg
            elif "id" in msg:
                self.write(id=msg["id"], error={"code": -32601, "message": "当前不支持此 ACP 请求"})
            elif msg.get("method") == "session/update":
                update = msg["params"]["update"]
                if wait_commands and update["sessionUpdate"] == "available_commands_update":
                    self.commands = update["availableCommands"]
                elif method == "session/prompt":
                    self.update(update)
            # ACP 的命令通知可能先于或晚于 session/new 响应。
            if reply is not None and (not wait_commands or self.commands is not None):
                return reply["result"]
        raise EOFError

    def update(self, event):
        kind = event["sessionUpdate"]
        if kind == "agent_message_chunk" and event["content"]["type"] == "text":
            self.emit({"id": self.message_id, "delta": event["content"]["text"]})
        elif kind in ("tool_call", "tool_call_update"):
            self.message_id = uuid4().hex
            status = event.get("status")
            self.tool(event["toolCallId"], event.get("title"),
                      status if status in ("completed", "failed") else "inProgress",
                      event.get("content") or event.get("rawOutput") or event.get("rawInput"))

    def exchange(self, prompt):
        self.message_id = uuid4().hex
        timer = threading.Timer(60, self.terminate)
        timer.start()
        try:
            self.call("initialize", protocolVersion=1, clientCapabilities={})
            sid = self.record.get("native_id")
            params = {"cwd": self.record["cwd"], "mcpServers": []}
            if self.instructions:
                params["_meta"] = {"antigravity": {"systemPrompt": {"append": self.instructions}}}
            if sid:
                opened = self.call("session/resume", sessionId=sid, **params)
            else:
                opened = self.call("session/new", **params)
                sid = opened["sessionId"]
                self.bind(sid)
            model = self.record.get("model")
            if model:
                family, _, effort = model.rpartition("-")
                config = next((o for o in opened.get("configOptions", []) if o["id"] == "model"), {})
                if any(o.get("value") == family for o in config.get("options", [])):
                    self.call("session/set_config_option", sessionId=sid, configId="model", value=family)
                    self.call("session/set_config_option", sessionId=sid, configId="thought_level", value=effort)
                else:
                    self.call("session/set_model", sessionId=sid, modelId=model)
        finally:
            timer.cancel()
        result = self.call("session/prompt", sessionId=sid, prompt=[{"type": "text", "text": prompt}])
        if result["stopReason"] != "end_turn":
            raise RuntimeError("Antigravity 提前结束 " + result["stopReason"])


class AntigravityCatalog(Antigravity):
    """只打开 ACP 会话读取原生命令，不发送模型请求。"""

    def exchange(self, prompt):
        self.commands = None
        timer = threading.Timer(25, self.terminate)
        timer.start()
        try:
            hello = self.call("initialize", protocolVersion=1, clientCapabilities={})
            opened = self.call("session/new", wait_commands=True, cwd=self.record["cwd"], mcpServers=[])
            if hello.get("agentCapabilities", {}).get("sessionCapabilities", {}).get("close"):
                self.call("session/close", sessionId=opened["sessionId"])
            return {"skills": [{"name": cmd["name"], "description": cmd.get("description") or "", "path": ""}
                               for cmd in self.commands], "errors": []}
        finally:
            timer.cancel()


def agy_skills(root, cwd):
    job = AntigravityCatalog({"cwd": cwd}, None, None)
    return job.launch(root, None, ["agy", "acp", "--stdio"])


ADAPTERS = {"dsh": DeepSeek, "agy": Antigravity}
