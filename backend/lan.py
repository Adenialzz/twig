"""局域网登录状态，随服务进程结束而失效。"""

import hashlib
import re
import secrets
from http.cookies import SimpleCookie, CookieError
from threading import Lock
from time import monotonic

from backend.agent import AgentError


class LanLogin:
    def __init__(self, password, port, ttl=7 * 86400):
        self.digest = hashlib.sha256(password.encode()).digest()
        self.cookie = f"wiki_session_{port}"
        self.ttl = ttl
        self.sessions = {}
        self.devices = {}
        self.push = {}
        self.closed = False
        self.failures = {}
        self.lock = Lock()

    def _prune_locked(self, now):
        expired = [t for t, until in self.sessions.items() if now >= until]
        for t in expired:
                self._remove(t)
        stale = [p for p, (_, until) in self.failures.items() if now >= until]
        for p in stale:
            self.failures.pop(p, None)

    def _remove(self, token):
        self.sessions.pop(token, None)
        self.devices.pop(token, None)
        self.push.pop(token, None)

    def login(self, password, peer, name="浏览器"):
        with self.lock:
            if self.closed:
                raise AgentError("局域网服务已关闭。", 403)
            now = monotonic()
            self._prune_locked(now)
            count, until = self.failures.get(peer, (0, 0))
            if now >= until:
                count, until = 0, now + 60
            if count >= 5:
                raise AgentError("尝试次数过多，请稍后再试。", 429)
            if not secrets.compare_digest(hashlib.sha256(password.encode()).digest(), self.digest):
                self.failures[peer] = (count + 1, until)
                raise AgentError("密码错误。", 401)
            self.failures.pop(peer, None)
            token = secrets.token_urlsafe(32)
            self.sessions[token] = now + self.ttl
            self.devices[token] = {"id": secrets.token_hex(12), "name": name[:48], "peer": peer}
            return token

    def list_devices(self):
        with self.lock:
            self._prune_locked(monotonic())
            return list(self.devices.values())

    def subscribe(self, header, device):
        token = self.token(header)
        if not isinstance(device, str) or (device and not re.fullmatch(r"(?:[0-9a-f]{2}){16,256}", device)):
            raise AgentError("无效的推送设备标识。")
        with self.lock:
            self._prune_locked(monotonic())
            if token not in self.sessions:
                raise AgentError("请重新登录。", 401)
            self.push.pop(token, None)
            if device:
                self.push[token] = device

    def subscribers(self):
        with self.lock:
            self._prune_locked(monotonic())
            return set(self.push.values())

    def unsubscribe(self, device):
        with self.lock:
            self.push = {key: value for key, value in self.push.items() if value != device}

    def revoke(self, device):
        with self.lock:
            for token, info in self.devices.items():
                if info["id"] == device:
                    self._remove(token)
                    return
            raise AgentError("该登录已失效。", 404)

    def close(self):
        with self.lock:
            self.closed = True
            self.sessions.clear()
            self.devices.clear()
            self.push.clear()

    def valid(self, header):
        token = self.token(header)
        if not token:
            return False
        with self.lock:
            now = monotonic()
            until = self.sessions.get(token)
            if until is None:
                return False
            if now >= until:
                self._remove(token)
                return False
            return True

    def logout(self, header):
        token = self.token(header)
        if token:
            with self.lock:
                self._remove(token)

    def token(self, header):
        cookies = SimpleCookie()
        try:
            cookies.load(header)
        except CookieError:
            return ""
        value = cookies.get(self.cookie)
        return value.value if value else ""


LOGIN_PAGE = """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" type="image/svg+xml" href="/web/favicon.svg">
<link rel="apple-touch-icon" sizes="180x180" href="/web/apple-touch-icon.png">
<title>登录知识库</title>
<main><h1>登录知识库</h1><form method="post" action="/login">
<label>访问密码 <input type="password" name="password" autocomplete="current-password" required></label>
<button>登录</button></form><p role="alert">{message}</p></main></html>"""
