"""Codex app-server 的 stdio 传输与请求生命周期。"""
from collections import deque
from concurrent.futures import Future, TimeoutError
import json
import logging
import os
import signal
import subprocess
import threading

from backend.runtimes import runtime_env
from .errors import AgentError


class CodexRPC:
    def __init__(self, root, on_message, on_exit):
        self.on_message = on_message
        self.on_exit = on_exit
        self.pending = {}
        self.lock = threading.Lock()
        self.counter = 0
        self.closing = False
        env = runtime_env(root)
        self.process = subprocess.Popen(
            ["codex", "app-server", "--stdio"], cwd=root,
            env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", bufsize=1, start_new_session=True,
        )
        self.stderr_tail = deque(maxlen=32)
        threading.Thread(target=self._read_stderr, daemon=True).start()
        threading.Thread(target=self._read, daemon=True).start()

    def _read_stderr(self):
        try:
            for line in self.process.stderr:
                self.stderr_tail.append(line.rstrip())
        except Exception:
            pass

    def _write(self, message):
        with self.lock:
            if self.process.poll() is not None:
                raise AgentError("Codex 服务已断开，请重新连接。", 503)
            self.process.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
            self.process.stdin.flush()

    def call(self, method, params, timeout=45):
        with self.lock:
            self.counter += 1
            request_id = self.counter
            future = Future()
            self.pending[request_id] = future
        try:
            self._write({"id": request_id, "method": method, "params": params})
            return future.result(timeout=timeout)
        except TimeoutError:
            # An unanswered mutation may still be running; close the transport rather
            # than let the UI retry it and accidentally start a duplicate task.
            if method != "account/rateLimits/read":
                self.close()
                self.on_exit(f"Codex 请求超时：{method}；连接已关闭，请重新连接。")
            raise AgentError(f"Codex 请求超时：{method}", 504) from None
        finally:
            with self.lock:
                self.pending.pop(request_id, None)

    def notify(self, method):
        self._write({"method": method})

    def respond(self, request_id, result=None, error=None):
        self._write({"id": request_id, **({"error": error} if error else {"result": result})})

    def _read(self):
        reason = "Codex App Server 已退出，请重新连接。"
        try:
            for line in self.process.stdout:
                message = json.loads(line)
                if "method" in message:
                    self.on_message(message)
                else:
                    with self.lock:
                        future = self.pending.get(message.get("id"))
                    if future and not future.done():
                        if "error" in message:
                            future.set_exception(AgentError(message["error"].get("message", "Codex 请求失败"), 502))
                        else:
                            future.set_result(message.get("result", {}))
        except Exception as error:
            reason = f"Codex 通信中断：{error}"
            logging.exception("Codex transport failed")
        finally:
            with self.lock:
                futures = list(self.pending.values())
            for future in futures:
                if not future.done():
                    future.set_exception(AgentError(reason, 503))
            if not self.closing:
                self.close()
                self.on_exit(reason)

    def close(self):
        with self.lock:
            if self.closing:
                return
            self.closing = True
        if self.process.poll() is None:
            try:
                os.killpg(self.process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(self.process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                self.process.wait()
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            if stream:
                try:
                    stream.close()
                except OSError:
                    pass
