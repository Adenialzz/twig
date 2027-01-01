"""仅用临时目录、回环监听与模拟 APNs 测试手机连接。"""
from functools import partial
from http.client import HTTPConnection
import json
from pathlib import Path
import socket
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

from backend.agent import AgentError, AgentService
from backend.lan import LanLogin
from backend.mobile import Mobile, mobile_settings
from backend.push import ApplePush
from backend.server import Handler
from tests.test_lan import PeerServer


class MobileTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / ".agent-wiki").mkdir()
        self.agent = AgentService(self.root)
        self.addCleanup(self.agent.close)
        self.main = SimpleNamespace(agent=self.agent, app_root=self.root, public_origin=None,
                                    server_port=0, RequestHandlerClass=partial(Handler, directory=temp.name))
        self.lan = LanLogin("test", 8765)

    def login(self, name):
        return self.lan.cookie + "=" + self.lan.login("test", "192.168.0.10", name)

    def test_control_socket_only_revokes_selected_session(self):
        self.main.lan = self.lan
        one, two = self.login("一"), self.login("二")
        self.lan.subscribe(one, "aa" * 32)
        path = self.root / ".agent-wiki/mobile.sock"

        def request(**data):
            with socket.socket(socket.AF_UNIX) as client:
                client.connect(str(path))
                client.sendall(json.dumps(data).encode() + b"\n")
                with client.makefile("rb") as stream:
                    return json.load(stream)

        with mobile_settings(self.main, self.root):
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            status = request(action="status")
            self.assertTrue(status["fixed"])
            self.assertEqual([d["name"] for d in status["devices"]], ["一", "二"])
            self.assertNotIn(one.split("=")[1], str(status))
            request(action="revoke", device=status["devices"][0]["id"])
            self.assertFalse(self.lan.valid(one))
            self.assertTrue(self.lan.valid(two))
            self.assertFalse(self.lan.subscribers())
        self.assertFalse(path.exists())

    def test_toggle_listener_shares_service_and_closes_sessions(self):
        mobile = Mobile(self.main)
        self.addCleanup(mobile.stop)
        for address in ("127.0.0.1", "0.0.0.0", "8.8.8.8"):
            with self.assertRaises(AgentError):
                mobile.handle(dict(action="enable", address=address, password="x"))
        def local(_, handler):
            return PeerServer(("127.0.0.1", 0), handler)
        with patch("backend.mobile.ThreadingHTTPServer", side_effect=local):
            mobile.handle(dict(action="enable", address="192.168.1.4", password="test"))
        server = mobile.listener
        self.assertIs(server.agent, self.agent)
        conn = HTTPConnection("127.0.0.1", server.server_port, timeout=3)
        self.addCleanup(conn.close)
        header = {"Cookie": server.lan.cookie + "=" + server.lan.login("test", "phone")}
        conn.request("GET", "/api/agent/state", headers=header)
        response = conn.getresponse()
        self.assertEqual(response.status, 200)
        response.read()
        mobile.handle({"action": "disable"})
        conn.request("GET", "/api/agent/state", headers=header)
        response = conn.getresponse()
        self.assertEqual(response.status, 401)
        response.read()
        with self.assertRaises(AgentError):
            server.lan.login("test", "phone")
        self.assertFalse(self.agent.closed)

    def test_awake_only_during_work(self):
        mobile = Mobile(self.main)
        with patch("backend.mobile.subprocess.Popen") as popen:
            popen.return_value.poll.return_value = None
            mobile.handle({"action": "awake", "enabled": True})
            popen.assert_not_called()
            self.agent.active["task"] = "Wiki"
            mobile.update_sleep()
            mobile.update_sleep()
            popen.assert_called_once()
            self.agent.active.clear()
            mobile.update_sleep()
            popen.return_value.terminate.assert_called_once()

    def test_push_expiry_and_invalid_device(self):
        header = self.login("一")
        with self.assertRaises(AgentError):
            self.lan.subscribe(header, "../bad")
        token = "ff" * 32
        self.lan.subscribe(header, token)
        push = ApplePush.__new__(ApplePush)
        push.lan = self.lan
        push.topic = "example.twig"
        push.client = MagicMock()
        push.authorization = MagicMock(return_value="bearer test")
        push.client.post.return_value.status_code = 410
        with self.assertLogs(level="WARNING"):
            push.send(token, "有任务已结束")
        push.send(token, "已撤销")
        push.client.post.assert_called_once()
        self.assertFalse(self.lan.subscribers())
        self.assertEqual(push.client.post.call_args.kwargs["headers"]["apns-topic"], "example.twig")

    def test_proxy_login_bound_to_loopback(self):
        import os
        import subprocess
        import sys
        from backend.storage import initialize

        target = self.root / "library"
        initialize(target)
        (self.root / "web/dist").mkdir(parents=True)
        (self.root / "web/dist/index.html").write_text("Twig")
        script = """
from pathlib import Path
import getpass, runpy
from backend import storage
storage.PROJECT = Path.cwd()
getpass.getpass = lambda _: "temporary"
runpy.run_module("backend.server", run_name="__main__")
"""
        env = {**os.environ, "AGENTIC_WIKI_HOME": str(target), "AGENTIC_WIKI_WEB_PORT": "0",
               "PYTHONPATH": str(Path(__file__).resolve().parents[1]), "TWIG_APNS_KEY": ""}
        with subprocess.Popen([sys.executable, "-c", script, "--proxy-login", "--public-origin",
                               "https://twig.example", "--desktop-child"],
                              env=env, cwd=self.root, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              text=True) as process:
            try:
                # 读取服务实际绑定的端口，避免固定测试端口。
                line = process.stdout.readline()
                self.assertIn("所有入口均需登录", line)
                self.assertIn("127.0.0.1", process.stdout.readline())
                if sys.platform != "darwin":
                    return
                with socket.socket(socket.AF_UNIX) as client:
                    client.connect(str(self.root / ".agent-wiki/desktop.sock"))
                    with client.makefile("rb") as stream:
                        port = json.load(stream)["port"]
                conn = HTTPConnection("127.0.0.1", port, timeout=3)
                self.addCleanup(conn.close)
                headers = {"Host": "twig.example", "Origin": "https://twig.example"}
                conn.request("GET", "/api/library", headers=headers)
                response = conn.getresponse()
                self.assertEqual(response.status, 401)
                response.read()
                conn.request("POST", "/login", "password=temporary", headers)
                response = conn.getresponse()
                response.read()
                self.assertEqual(response.status, 303)
                cookie = response.getheader("Set-Cookie")
                self.assertIn("Secure", cookie)
                headers["Cookie"] = cookie.split(";")[0]
                conn.request("GET", "/api/library", headers=headers)
                response = conn.getresponse()
                response.read()
                self.assertEqual(response.status, 200)
            finally:
                process.stdin.close()
                process.wait(timeout=8)

    def test_apns_delivery_with_optional_push_extra(self):
        import importlib.util
        import os
        if not importlib.util.find_spec("jwt") or not importlib.util.find_spec("h2"):
            self.skipTest("需要 uv run --extra push")
        import httpx
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat

        key_file = self.root / "test.p8"
        key_file.write_bytes(ec.generate_private_key(ec.SECP256R1()).private_bytes(
            Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()))
        header = self.login("手机")
        device = "ab" * 32
        self.lan.subscribe(header, device)
        with patch.dict(os.environ, TWIG_APNS_TEAM="unit", TWIG_APNS_TOPIC="org.example.twig",
                        TWIG_APNS_KEY_ID="test", TWIG_APNS_KEY=str(key_file), TWIG_APNS_ENV="development"):
            push = ApplePush(self.lan)
        with patch.object(push.client, "post", return_value=httpx.Response(200)) as post:
            push.notify("有任务需要你处理。")
            push.worker.submit(lambda: None).result(timeout=3)
            self.lan.logout(header)
            push.notify("已注销")
            push.close()
            post.assert_called_once()
            self.assertEqual(post.call_args.args[0], "/3/device/" + device)
            self.assertTrue(post.call_args.kwargs["headers"]["authorization"].startswith("bearer "))
            self.assertEqual(post.call_args.kwargs["json"]["aps"]["alert"]["body"], "有任务需要你处理。")
