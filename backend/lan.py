"""局域网登录状态，随服务进程结束而失效。"""

import hashlib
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
        self.failures = {}
        self.lock = Lock()

    def _prune_locked(self, now):
        expired = [t for t, until in self.sessions.items() if now >= until]
        for t in expired:
            self.sessions.pop(t, None)
        stale = [p for p, (_, until) in self.failures.items() if now >= until]
        for p in stale:
            self.failures.pop(p, None)

    def login(self, password, peer):
        with self.lock:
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
            return token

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
                self.sessions.pop(token, None)
                return False
            return True

    def logout(self, header):
        token = self.token(header)
        if token:
            with self.lock:
                self.sessions.pop(token, None)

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
