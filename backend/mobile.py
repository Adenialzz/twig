"""Mac 独占的局域网控制通道。与主服务共用同一个 AgentService。"""
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from ipaddress import IPv4Address
import json
import os
from pathlib import Path
from socketserver import StreamRequestHandler, UnixStreamServer
import subprocess
from threading import Thread

from backend.agent import AgentError
from backend.lan import LanLogin


class Mobile:
    def __init__(self, main):
        self.main = main
        self.listener = None
        self.keep_awake = False
        self.assertion = None

    def stop(self):
        if self.listener:
            self.listener.lan.close()
            self.listener.shutdown()
            self.listener.server_close()
            self.listener = None

    def update_sleep(self):
        with self.main.agent.condition:
            needed = self.keep_awake and bool(self.main.agent.active or self.main.agent.dispatching)
        if self.assertion and (not needed or self.assertion.poll() is not None):
            self.assertion.terminate()
            self.assertion.wait()
            self.assertion = None
        if needed and not self.assertion:
            self.assertion = subprocess.Popen(["/usr/bin/caffeinate", "-i", "-w", str(os.getpid())])

    def handle(self, data):
        action = data.get("action")
        fixed = getattr(self.main, "lan", None)
        if action == "enable":
            if fixed or self.listener or self.main.public_origin:
                raise AgentError("已启用局域网或反向代理，请检查启动参数。")
            address = IPv4Address(data["address"])
            if not address.is_private or address.is_loopback or address.is_unspecified or address.is_multicast:
                raise AgentError("请选择本机局域网 IPv4 地址。")
            password = data["password"]
            if not password.strip():
                raise AgentError("请输入访问密码。")
            remote = ThreadingHTTPServer((str(address), self.main.server_port), self.main.RequestHandlerClass)
            remote.agent = self.main.agent
            remote.app_root = self.main.app_root
            remote.public_origin = None
            remote.lan = LanLogin(password, remote.server_port)
            self.listener = remote
            Thread(target=remote.serve_forever, daemon=True).start()
        elif action == "disable":
            self.stop()
        elif action == "awake":
            self.keep_awake = data["enabled"]
            self.update_sleep()
        lan = fixed or (self.listener and self.listener.lan)
        if action == "revoke" and lan:
            lan.revoke(data["device"])
        return {"fixed": bool(fixed or self.main.public_origin), "port": self.main.server_port,
                "proxy": self.main.public_origin, "authenticated": bool(lan),
                "address": self.listener.server_address[0] if self.listener else None,
                "awake": self.keep_awake, "devices": lan.list_devices() if lan else []}


@contextmanager
def mobile_settings(main, root):
    control = Mobile(main)

    class Request(StreamRequestHandler):
        timeout = 2

        def handle(self):
            try:
                reply = control.handle(json.loads(self.rfile.readline(4096)))
            except (AgentError, ValueError, KeyError, TypeError, OSError) as error:
                reply = {"error": str(error)}
            self.wfile.write(json.dumps(reply).encode())

    path = (Path(".") if Path.cwd() == root else root) / ".agent-wiki/mobile.sock"
    if path.is_socket():
        path.unlink()
    with UnixStreamServer(str(path), Request, bind_and_activate=False) as sock:
        sock.server_bind()
        path.chmod(0o600)
        sock.server_activate()
        sock.service_actions = control.update_sleep
        thread = Thread(target=sock.serve_forever, daemon=True)
        thread.start()
        try:
            yield
        finally:
            sock.shutdown()
            thread.join()
            control.stop()
            control.keep_awake = False
            control.update_sleep()
            path.unlink(missing_ok=True)
