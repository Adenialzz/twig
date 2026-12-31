import unittest
from functools import partial
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from tempfile import TemporaryDirectory
from threading import Thread

from backend.lan import LanLogin
from backend.server import Handler, ROOT


class PeerServer(ThreadingHTTPServer):
    """Simulate the accepted peer without requiring a 127.0.0.2 alias on macOS."""
    peer = "127.0.0.2"

    def get_request(self):
        conn, (_, port) = super().get_request()
        return conn, (self.peer, port)


class LanAccessTest(unittest.TestCase):
    def test_session_lifecycle(self):
        with TemporaryDirectory() as directory, patch("backend.server.ROOT", Path(directory).resolve()):
            directory = str(Path(directory).resolve())
            index = Path(directory) / "web/dist/index.html"
            index.parent.mkdir(parents=True)
            index.write_text("Wiki")
            server = PeerServer(("127.0.0.1", 0), partial(Handler, directory=directory))
            port = server.server_port
            host = f"127.0.0.1:{port}"
            server.lan = LanLogin("test-password", port)
            Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)

            def request(method, path, headers=None, body=None, peer="127.0.0.2"):
                server.peer = peer
                conn = HTTPConnection("127.0.0.1", port)
                try:
                    conn.request(method, path, body, headers or {})
                    response = conn.getresponse()
                    response.read()
                    return response.status, response.getheader("Set-Cookie")
                finally:
                    conn.close()

            self.assertEqual(request("GET", "/", peer="127.0.0.1")[0], 200)
            self.assertEqual(request("GET", "/api/agent/state", {"X-Forwarded-For": "127.0.0.1"})[0], 401)
            self.assertEqual(request("HEAD", "/README.md")[0], 401)
            self.assertEqual(request("POST", "/api/agent/send")[0], 401)
            self.assertEqual(request("POST", "/login", body="password=test-password")[0], 403)
            origin = {"Origin": f"http://{host}"}
            self.assertEqual(request("POST", "/login", origin, "password=bad")[0], 401)
            def login():
                status, cookie = request("POST", "/login", origin, "password=test-password")
                self.assertEqual(status, 303)
                return {**origin, "Cookie": cookie.split(";")[0]}
            session = login()
            self.assertEqual(request("GET", "/", session)[0], 200)
            self.assertEqual(request("POST", "/api/notes", session)[0], 403)
            self.assertEqual(request("POST", "/logout", session)[0], 303)
            self.assertEqual(request("GET", "/api/library", session)[0], 401)
            server.public_origin = "http://192.168.1.20:8080"
            forwarded = {"Host": "192.168.1.20:8080", "Origin": server.public_origin}
            def tunnel(method, path, headers=None, body=None):
                return request(method, path, headers, body, peer="127.0.0.1")
            self.assertEqual(tunnel("GET", "/api/library")[0], 401)
            self.assertEqual(tunnel("GET", "/api/library", forwarded)[0], 401)
            self.assertEqual(tunnel("GET", "/", {"Host": "unlisted.example"})[0], 403)
            self.assertEqual(tunnel("POST", "/login", {**forwarded, **origin}, "password=test-password")[0], 403)
            status, cookie = tunnel("POST", "/login", forwarded, "password=test-password")
            self.assertEqual(status, 303)
            authenticated = {**forwarded, "Cookie": cookie.split(";")[0]}
            self.assertEqual(tunnel("GET", "/", authenticated)[0], 200)
            self.assertEqual(tunnel("POST", "/api/notes", authenticated)[0], 403)
            self.assertEqual(tunnel("POST", "/logout", authenticated)[0], 303)
            server.public_origin = "https://my-host.tail1234.ts.net"
            https_forwarded = {"Host": "my-host.tail1234.ts.net", "Origin": server.public_origin}
            status, https_cookie = tunnel("POST", "/login", https_forwarded, "password=test-password")
            self.assertEqual(status, 303)
            self.assertIn("; Secure", https_cookie)
            status, lan_cookie = request("POST", "/login", origin, "password=test-password")
            self.assertEqual(status, 303)
            self.assertNotIn("; Secure", lan_cookie)
            session = login()
            server.lan = LanLogin("test-password", port)
            self.assertEqual(request("GET", "/api/library", session)[0], 401)

    def test_loopback_public_origin_without_lan(self):
        with TemporaryDirectory() as directory, patch("backend.server.ROOT", Path(directory).resolve()):
            directory = str(Path(directory).resolve())
            index = Path(directory) / "web/dist/index.html"
            index.parent.mkdir(parents=True)
            index.write_text("Wiki")
            server = PeerServer(("127.0.0.1", 0), partial(Handler, directory=directory))
            port = server.server_port
            server.public_origin = "https://my-host.tail1234.ts.net"
            Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)

            def request(method, path, headers=None, peer="127.0.0.1"):
                server.peer = peer
                conn = HTTPConnection("127.0.0.1", port)
                try:
                    conn.request(method, path, None, headers or {})
                    response = conn.getresponse()
                    response.read()
                    return response.status
                finally:
                    conn.close()

            forwarded = {"Host": "my-host.tail1234.ts.net", "Origin": server.public_origin}
            self.assertEqual(request("GET", "/"), 200)
            self.assertEqual(request("GET", "/", forwarded), 200)
            self.assertEqual(request("GET", "/", forwarded, peer="127.0.0.2"), 403)
            self.assertEqual(request("GET", "/", {"Host": "other.example"}), 403)
            self.assertEqual(request("GET", "/", {"Host": "my-host.tail1234.ts.net", "Origin": "https://evil.example"}), 403)
            self.assertEqual(request("POST", "/api/notes", forwarded), 403)

    def test_public_icons_without_login(self):
        server = PeerServer(("127.0.0.1", 0), partial(Handler, directory=str(ROOT)))
        port = server.server_port
        server.lan = LanLogin("test-password", port)
        Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        def request(method, path, headers=None):
            conn = HTTPConnection("127.0.0.1", port)
            try:
                conn.request(method, path, None, headers or {})
                response = conn.getresponse()
                body = response.read()
                return response.status, response.getheader("Content-Type"), body
            finally:
                conn.close()

        for path in ("/web/apple-touch-icon.png", "/apple-touch-icon.png"):
            status, content_type, body = request("GET", path)
            self.assertEqual(status, 200)
            self.assertEqual(content_type, "image/png")
            self.assertTrue(body.startswith(b"\x89PNG"))
            self.assertEqual(request("HEAD", path)[0], 200)
        self.assertEqual(request("GET", "/web/favicon.svg")[0], 200)
        self.assertEqual(request("GET", "/web/apple-touch-icon.png", {"Host": "evil.example"})[0], 403)
        self.assertEqual(request("HEAD", "/web/index.html")[0], 401)
