"""本地知识库 Web UI（阅读、图谱与 Codex 对话）：uv run python -m backend.server。"""

import argparse
import getpass
import gzip
import hashlib
import socket
import sys
import json
import logging
import os
import re
import threading
from contextlib import nullcontext
from functools import lru_cache, partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from backend.storage import DEFAULT, ENV, PROJECT, library_id, prepare, server_lock
from backend.desktop import follow_parent, publish
from backend.agent import AgentError, AgentService
from backend.workbench.stream import cursor, serve_events
from backend.lan import LanLogin, LOGIN_PAGE
from backend.mobile import mobile_settings
from backend.search import SearchIndex
from backend.annotations import annotations, recent_annotations
from backend.journal import journal
from backend.notes import create_note
from backend.preview import markdown_lines
from backend.source_editor import edit_source
from backend.summaries import summary, recent_summaries
from backend.workspace_files import search_workspace_files, list_workspace_dir, read_workspace_file, read_workspace_raw

ROOT = PROJECT  # Overridden once at service startup. Tests supply a temporary root.
SEARCH = SearchIndex()


def file_version(path):
    stat = path.stat()
    return path, stat.st_mtime_ns, stat.st_size, stat.st_ino


@lru_cache(maxsize=4096)
def snapshot_metadata(version):
    return json.loads(version[0].read_text())


@lru_cache(maxsize=4096)
def source_digest(version):
    return hashlib.sha256(version[0].read_bytes()).hexdigest()


@lru_cache(maxsize=4096)
def card_entry(version):
    text = version[0].read_text()
    return text, card_summary(text)


@lru_cache(maxsize=4096)
def text_entry(version):
    return version[0].read_text()


def card_summary(text):
    match = re.search(r"^## (?:TL;DR|核心观点 / 结论)[ \t]*\r?\n(.*?)(?=^## |\Z)", text, re.M | re.S)
    section = match[1].strip() if match else ""
    # 首页依据待整理标记识别新笔记。先取下标记，让正文首行按 Markdown 解析。
    pending = "正文预览（待整理）："
    prefix = pending if section.startswith(pending) else ""
    section = re.sub(r"(?m)^\[完整原文\]\(.*\)\s*\Z", "", section[len(prefix):])
    summary = " ".join(markdown_lines(section[:4096]))
    return (prefix + summary)[:300] or "打开卡片，查看内容提要与关联资料。"


@lru_cache(maxsize=1)
def indexed_cards(root, index_version, card_versions):
    data = json.loads(index_version[0].read_text())
    cards, texts, summaries = {}, {}, {}
    for version in card_versions:
        path = version[0]
        doc_id = path.name.split("-", 1)[0]
        cards[doc_id] = path.relative_to(root).as_posix()
        text, summary_text = card_entry(version)
        texts[doc_id] = text
        summaries[doc_id] = summary_text
    return {**data, "card_texts": texts}, cards, summaries


def card_data():
    return indexed_cards(
        ROOT, file_version(ROOT / "wiki/index.json"),
        tuple(file_version(path) for path in sorted((ROOT / "wiki/cards").glob("*.md"))),
    )


def dir_versions(directory):
    if not directory.is_dir():
        return ()
    return tuple(file_version(path) for path in sorted(directory.glob("*.md"))
                 if not path.is_symlink() and path.is_file())


@lru_cache(maxsize=1)
def indexed_search(root, index_version, card_versions, note_versions, summary_versions):
    indexed = indexed_cards(root, index_version, card_versions)[0]
    notes = {v[0].relative_to(root).as_posix(): text_entry(v) for v in note_versions}
    summaries = {v[0].stem: text_entry(v) for v in summary_versions}
    user_texts = {}
    for doc in indexed["documents"]:
        parts = []
        if doc["doc_type"] == "user_note" and doc.get("source") in notes:
            parts.append(notes[doc["source"]])
        if doc["doc_id"] in summaries:
            parts.append(summaries[doc["doc_id"]])
        if parts:
            user_texts[doc["doc_id"]] = "\n\n".join(parts)
    return {**indexed, "user_texts": user_texts}


def search_data():
    return indexed_search(
        ROOT, file_version(ROOT / "wiki/index.json"),
        tuple(file_version(path) for path in sorted((ROOT / "wiki/cards").glob("*.md"))),
        dir_versions(ROOT / "source/notes"),
        dir_versions(ROOT / "wiki/summaries"),
    )


def reader_data():
    indexed, cards, summaries = card_data()
    data = {key: value for key, value in indexed.items() if key != "card_texts"}
    data.update(root=str(ROOT), library_id=library_id(ROOT), default_library=ROOT == DEFAULT.resolve(), cards=cards, summaries=summaries)
    data["snapshots"] = {}
    for path in (ROOT / "source/external").glob("*/snapshot.json"):
        snapshot = snapshot_metadata(file_version(path))
        source = path.with_name("source.md")
        if source.exists() and snapshot.get("status") == "success":
            data["snapshots"][snapshot["doc_id"]] = {
                "path": source.relative_to(ROOT).as_posix(),
                "fetched_at": snapshot.get("fetched_at"),
                "version": snapshot.get("version"),
                "note": snapshot.get("note"),
            }
            entry = snapshot.get("files", {}).get("translation.zh.md")
            translation = path.with_name("translation.zh.md")
            if entry and translation.exists():
                data["snapshots"][snapshot["doc_id"]]["translation"] = {
                    "path": translation.relative_to(ROOT).as_posix(),
                    "stale": entry["translated_from"] != source_digest(file_version(source)),
                }
    return data


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".md": "text/plain; charset=utf-8"}
    PUBLIC_ICONS = {"/web/apple-touch-icon.png", "/web/favicon.svg", "/apple-touch-icon.png"}
    APP_PAGES = {
        "/", "/library", "/graph", "/journal", "/annotations", "/agent", "/note-new",
        "/notes", "/articles", "/resources",
    }
    APP_PATH = re.compile(
        r"/doc/[A-Za-z0-9_-]+(?:/(?:source|zh|note|edit))?"
        r"|/(?:journal|agent)/[A-Za-z0-9_-]+"
        r"|/resources/(?:paper|article|docs|product|git_repo)"
    )

    def setup(self):
        super().setup()
        self.connection.settimeout(45)

    def handle_one_request(self):
        try:
            super().handle_one_request()
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def end_headers(self):
        if getattr(self, "_static_cache", None):
            self.send_header("Cache-Control", self._static_cache)
            self._static_cache = None
        super().end_headers()

    @property
    def app_root(self):
        return getattr(self.server, "app_root", ROOT)

    def _prepare_static_cache(self):
        path = Path(self.translate_path(self.path)).resolve()
        if path.is_relative_to(self.app_root / "web/dist/assets"):
            self._static_cache = "public, max-age=31536000, immutable"
        elif path.suffix.lower() == ".md" or path == self.app_root / "web/dist/index.html":
            self._static_cache = "no-cache"
        else:
            self._static_cache = None

    def guess_type(self, path):
        resolved = Path(path).resolve()
        if resolved.is_relative_to(ROOT / "wiki/figures") and resolved.suffix.lower() == ".html":
            return "text/plain; charset=utf-8"
        return super().guess_type(path)

    @classmethod
    def _is_app_page(cls, page):
        if page.startswith("/topic/"):
            try:
                slug = unquote(page.removeprefix("/topic/"), errors="strict")
            except UnicodeDecodeError:
                return False
            return slug not in ("", ".", "..") and not re.search(r"[/\\\0]", slug)
        return page in cls.APP_PAGES or cls.APP_PATH.fullmatch(page) is not None

    def translate_path(self, path):
        page = urlsplit(path).path
        if self._is_app_page(page):
            path = "/web/index.html"
        elif page == "/apple-touch-icon.png":
            path = "/web/apple-touch-icon.png"
        resolved = Path(super().translate_path(path))
        web = ROOT / "web"
        if resolved.is_relative_to(web):
            return str(self.app_root / "web/dist" / resolved.relative_to(web))
        if resolved in (ROOT / "README.md", ROOT / "AGENTS.md", ROOT / "DESIGN.md"):
            return str(self.app_root / resolved.name)
        return str(resolved)

    def _local(self, write=False, login_form=False, public=False):
        host = self.headers.get("Host", "")
        port = self.server.server_port
        suffix = "" if port == 80 and ":" not in host else f":{port}"
        local = (self.client_address[0] == "127.0.0.1"
                 and host in (f"127.0.0.1{suffix}", f"localhost{suffix}"))
        lan = getattr(self.server, "lan", None)
        public_origin = getattr(self.server, "public_origin", None)
        forwarded = bool(public_origin and host == urlsplit(public_origin).netloc)
        allowed = (local
                   or (forwarded and self.client_address[0] == "127.0.0.1")
                   or (lan and (forwarded or host == f"{self.connection.getsockname()[0]}{suffix}")))
        if not allowed:
            raise AgentError("无效的访问地址。", 403)
        expected_origin = public_origin if forwarded else f"http://{host}"
        origin = self.headers.get("Origin")
        if origin and origin != expected_origin:
            raise AgentError("不允许跨站访问。", 403)
        if login_form:
            if origin != expected_origin:
                raise AgentError("登录请求来源无效。", 403)
            return forwarded
        requires_login = not public and bool(lan) and (not local or bool(public_origin))
        if requires_login and not lan.valid(self.headers.get("Cookie", "")):
            raise AgentError("请先登录知识库。", 401)
        if write and self.headers.get("X-Wiki-Request") != "agent-wiki":
            raise AgentError("缺少本地请求标记。", 403)

        requested_library = self.headers.get("X-Wiki-Library")
        if requested_library and requested_library != library_id(ROOT):
            raise AgentError("知识库已切换，请保留未保存内容并刷新页面。", 409)
        return requires_login

    def _login_page(self, message="", status=200):
        body = LOGIN_PAGE.format(message=message).encode()
        if status >= 400:
            self.close_connection = True
        self.send_response(status)
        if status >= 400:
            self.send_header("Connection", "close")
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _session_form(self, path):
        forwarded = self._local(login_form=True)
        lan = self.server.lan
        cookie = f"{lan.cookie}=; Max-Age=0"
        if path == "/login":
            length = self.headers.get("Content-Length", "")
            if not length.isdecimal() or not 0 < int(length) <= 4096:
                raise AgentError("密码表单大小无效。", 400)
            fields = parse_qs(self.rfile.read(int(length)).decode())
            try:
                token = lan.login(fields.get("password", [""])[0], self.client_address[0],
                                  fields.get("device", ["浏览器"])[0])
            except AgentError as error:
                self._login_page(str(error), error.status)
                return
            cookie = f"{lan.cookie}={token}"
        else:
            lan.logout(self.headers.get("Cookie", ""))
        public_origin = getattr(self.server, "public_origin", None)
        secure = "; Secure" if forwarded and public_origin and public_origin.startswith("https://") else ""
        self.send_response(303)
        self.send_header("Location", "/")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Set-Cookie", cookie + f"; Path=/; HttpOnly; SameSite=Strict{secure}")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _json(self, data, status=200, etag=False):
        raw = json.dumps(data, ensure_ascii=False).encode()
        tag = None
        if etag and status == 200:
            tag = f'"{hashlib.sha1(raw).hexdigest()[:16]}"'
            if self.headers.get("If-None-Match") == tag:
                self.send_response(304)
                self.send_header("ETag", tag)
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                return
        accept = self.headers.get("Accept-Encoding", "")
        use_gzip = "gzip" in accept and len(raw) >= 1024
        body = gzip.compress(raw, compresslevel=5) if use_gzip else raw
        if status >= 400:
            self.close_connection = True
        self.send_response(status)
        if status >= 400:
            self.send_header("Connection", "close")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if tag:
            self.send_header("ETag", tag)
            self.send_header("Cache-Control", "no-cache")
        else:
            self.send_header("Cache-Control", "no-store")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # Navigation can cancel a pending long poll.

    def _raw(self, data, mime, etag):
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _error(self, error):
        if (isinstance(error, AgentError) and error.status == 401 and self.command == "GET"
                and not urlsplit(self.path).path.startswith("/api/")):
            self._login_page()
        elif isinstance(error, AgentError):
            self._json({"error": str(error)}, error.status)
        else:
            logging.exception("Web request failed")
            self._json({"error": "服务器内部错误。"}, 500)

    def _static_allowed(self):
        requested = Path(self.translate_path(self.path))
        path = requested.resolve()
        if requested != path:
            return False
        if path.is_relative_to(self.app_root / "web/dist"):
            return path.is_file() and not any(p.startswith(".") for p in path.relative_to(self.app_root).parts)
        if path.parent == self.app_root and path.name in ("README.md", "AGENTS.md", "DESIGN.md"):
            return path.is_file()
        if not path.is_relative_to(ROOT):
            return False
        if path == ROOT / "wiki/annotations.json":
            return False
        if path.is_relative_to(ROOT / "wiki/summaries"):
            return False
        parts = path.relative_to(ROOT).parts
        if not parts or any(part.startswith(".") for part in parts):
            return False
        return path.is_file() and parts[0] in ("wiki", "source")

    def do_HEAD(self):
        try:
            self._local(public=urlsplit(self.path).path in self.PUBLIC_ICONS)
            if not self._static_allowed():
                self.send_error(404)
                return
            self._prepare_static_cache()
            super().do_HEAD()
        except Exception as error:
            self._error(error)

    def do_GET(self):
        try:
            url = urlsplit(self.path)
            requires_login = self._local(public=url.path in self.PUBLIC_ICONS)
            query = parse_qs(url.query)
            if url.path == "/api/journal":
                self._json(journal(ROOT, query.get("id", [None])[0], query=query.get("q", [""])[0]))
            elif url.path == "/api/library":
                self._json({**reader_data(), "requires_login": requires_login}, etag=True)
            elif url.path == "/api/annotations/recent":
                self._json(recent_annotations(ROOT))
            elif url.path == "/api/summaries/recent":
                self._json(recent_summaries(ROOT))
            elif url.path == "/api/annotations":
                self._json(annotations(ROOT, query.get("key", [""])[0]))
            elif url.path == "/api/source":
                self._json(edit_source(ROOT, query.get("doc_id", [""])[0]))
            elif url.path == "/api/summary":
                self._json(summary(ROOT, query.get("doc_id", [""])[0]))
            elif url.path == "/api/search":
                self._json(SEARCH.search(search_data(), query.get("q", [""])[0],
                                         query.get("topic", [""])[0],
                                         query.get("type", [""])[0], query.get("collection", [""])[0]))
            elif url.path == "/api/agent/state":
                state = self.server.agent.state(query.get("thread_id", [None])[0], cursor(query))
                if requires_login:
                    self._local()  # Login can expire during the long poll.
                self._json(state)
            elif url.path == "/api/agent/events":
                serve_events(self, query)
            elif url.path == "/api/agent/models":
                self._json(self.server.agent.models(query.get("runtime", ["codex"])[0]))
            elif url.path == "/api/agent/skills":
                self._json(self.server.agent.skills(query.get("workspace", ["Wiki"])[0], query.get("runtime", ["codex"])[0]))
            elif url.path == "/api/agent/files":
                root = self.server.agent.workspace_root(query.get("workspace", ["Wiki"])[0])
                if "q" in query:
                    self._json(search_workspace_files(root, query["q"][0]))
                else:
                    self._json(list_workspace_dir(root, query.get("path", [""])[0]))
            elif url.path == "/api/agent/file":
                root = self.server.agent.workspace_root(query.get("workspace", ["Wiki"])[0])
                self._json(read_workspace_file(root, query.get("path", [""])[0]))
            elif url.path == "/api/agent/raw":
                root = self.server.agent.workspace_root(query.get("workspace", ["Wiki"])[0])
                data, mime, etag = read_workspace_raw(root, query.get("path", [""])[0])
                self._raw(data, mime, etag)
            elif self._static_allowed():
                self._prepare_static_cache()
                super().do_GET()
            else:
                self.send_error(404)
        except Exception as error:
            self._error(error)

    def do_POST(self):
        try:
            path = urlsplit(self.path).path
            if getattr(self.server, "lan", None) and path in ("/login", "/logout"):
                self._session_form(path)
                return
            self._local(write=True)
            length = self.headers.get("Content-Length", "")
            if not length.isdecimal() or not 0 < int(length) <= 3_000_000:
                raise AgentError("请求内容为空或过大。", 413)
            try:
                payload = json.loads(self.rfile.read(int(length)))
            except (ValueError, UnicodeError):
                raise AgentError("请求必须是 JSON。") from None
            if not isinstance(payload, dict):
                raise AgentError("请求必须是 JSON 对象。")
            if path == "/api/push":
                if not getattr(self.server, "lan", None) or not self.server.agent.push:
                    raise AgentError("主机未配置 Apple 推送。", 503)
                self.server.lan.subscribe(self.headers.get("Cookie", ""), payload.get("token"))
                self._json({"ok": True})
                return
            if path == "/api/annotations":
                self._json(annotations(ROOT, payload.get("key"), payload))
                return
            if path == "/api/journal":
                self._json(journal(ROOT, payload.get("id"), payload))
                return
            agent = self.server.agent
            if path in ("/api/summary", "/api/source", "/api/notes"):
                with agent.action_lock:
                    with getattr(agent, "condition", nullcontext()):
                        busy = bool(agent.active)
                    if busy:
                        label = {"/api/summary": "总结", "/api/source": "正文", "/api/notes": "笔记"}[path]
                        raise AgentError(f"Agent 正在执行任务，请在任务结束后保存{label}。", 409)
                    if path == "/api/summary":
                        result = summary(ROOT, payload.get("doc_id"), payload)
                    elif path == "/api/source":
                        result = edit_source(ROOT, payload.get("doc_id"), payload)
                    else:
                        try:
                            result = create_note(ROOT, payload)
                        except ValueError as error:
                            raise AgentError(str(error)) from None
                self._json(result, 201 if path == "/api/notes" else 200)
                return
            routes = {
                "/api/agent/connect": lambda: (agent.connect() or {"ok": True}),
                "/api/agent/models/refresh": lambda: agent.models(payload.get("runtime"), refresh=True),
                "/api/agent/projects": lambda: agent.projects(payload),
                "/api/agent/sessions": lambda: agent.manage_session(payload),
                "/api/agent/queue": lambda: agent.queue(payload),
                "/api/agent/send": lambda: agent.send(payload),
                "/api/agent/stop": lambda: agent.stop(payload.get("thread_id"), payload.get("turn_id")),
                "/api/agent/answer": lambda: agent.answer(payload),
            }
            action = routes.get(path)
            if not action:
                raise AgentError("接口不存在。", 404)
            self._json(action())
        except Exception as error:
            self._error(error)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="启动本地知识库 Web UI（阅读、图谱与 Codex 对话）")
    parser.add_argument("--lan", action="store_true", help="允许局域网设备使用密码登录")
    parser.add_argument("--proxy-login", action="store_true", help="仅监听回环地址，对 HTTPS 反向代理强制密码登录")
    parser.add_argument("--public-origin", metavar="URL", help="反向代理或 Tailscale Serve 的对外 HTTP(S) 地址；单独使用时仅监听 127.0.0.1 且免密码")
    parser.add_argument("--desktop-child", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    public_origin = None
    if args.public_origin is not None:
        try:
            origin = urlsplit(args.public_origin)
            public_port = origin.port
            if (origin.scheme not in ("http", "https") or not origin.hostname or origin.username is not None
                    or origin.path not in ("", "/") or origin.query or origin.fragment
                    or any(c.isspace() for c in args.public_origin)):
                raise ValueError
            name = origin.hostname
            if ":" in name:
                name = f"[{name}]"
            default_port = 443 if origin.scheme == "https" else 80
            public_origin = f"{origin.scheme}://{name}"
            if public_port is not None and public_port != default_port:
                public_origin += f":{public_port}"
        except ValueError:
            parser.error("--public-origin 应为完整 HTTP(S) 地址，例如 http://192.168.1.20:8080")
    if args.proxy_login and (args.lan or not (public_origin or "").startswith("https://")):
        parser.error("--proxy-login 需要 HTTPS --public-origin，且不能同时使用 --lan")
    authenticated = args.lan or args.proxy_login
    port = int(os.environ.get("AGENTIC_WIKI_WEB_PORT", "8765"))
    if not (PROJECT / "web/dist/index.html").is_file():
        parser.error("前端尚未构建：先运行 npm --prefix web ci，再运行 npm --prefix web run build。")
    password = getpass.getpass("本次访问密码：") if authenticated else ""
    if authenticated and not password.strip():
        parser.error("局域网访问密码不能为空")
    from contextlib import ExitStack
    with ExitStack() as locks:
        try:
            locks.enter_context(server_lock(PROJECT / ".agent-wiki"))
            ROOT = prepare()
            locks.enter_context(server_lock(ROOT / ".agent-wiki"))
        except (OSError, ValueError) as exc:
            parser.error(str(exc))
        fixed_library = bool(os.environ.get(ENV))
        os.environ[ENV] = str(ROOT)
        server = ThreadingHTTPServer(
            ("0.0.0.0" if args.lan else "127.0.0.1", port), partial(Handler, directory=str(ROOT))
        )
        server.app_root = PROJECT
        server.fixed_library = fixed_library
        server.public_origin = public_origin
        if authenticated:
            if public_origin:
                print(f"转发访问地址：{public_origin}（所有入口均需登录）", flush=True)
            server.lan = LanLogin(password, server.server_port)
            del password
        if args.lan:
            try:
                addresses = socket.gethostbyname_ex(socket.gethostname())[2]
            except OSError:
                addresses = []
            for address in sorted(set(addresses)):
                if not address.startswith("127."):
                    print(f"局域网入口：http://{address}:{port}", flush=True)
            print(f"其他设备请使用本机局域网 IPv4 地址及端口 {port} 登录。", flush=True)
        elif public_origin and not authenticated:
            print(f"转发访问地址：{public_origin}（仅监听 127.0.0.1，免密码）", flush=True)
        server.agent = AgentService(ROOT, program=PROJECT)
        if authenticated and os.environ.get("TWIG_APNS_KEY"):
            from backend.push import ApplePush
            server.agent.push = ApplePush(server.lan)
            locks.callback(server.agent.push.close)
        locks.callback(server.server_close)
        locks.callback(server.agent.close)
        if sys.platform == "darwin":
            locks.enter_context(publish(PROJECT, server, locked=True))
            locks.enter_context(mobile_settings(server, PROJECT))
        if args.desktop_child:
            threading.Thread(target=follow_parent, args=(server, sys.stdin.buffer), daemon=True).start()
        threading.Thread(target=lambda: SEARCH.warm(search_data()), daemon=True).start()
        print(f"知识库阅读器：http://127.0.0.1:{port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
