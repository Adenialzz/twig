"""工作台只读文件树、文件预览与图片接口的安全边界与行为测试。"""
import http.client
import json
import os
import tempfile
import threading
import unittest
from functools import partial
from pathlib import Path
from urllib.parse import urlencode

from backend import server
from backend.agent import AgentError, AgentService
from backend.workspace_files import (
    MAX_TEXT_BYTES,
    search_workspace_files,
    list_workspace_dir,
    read_workspace_file,
    read_workspace_raw,
)


class FakeRPC:
    def __init__(self, root, on_message, on_exit):
        pass

    def close(self):
        pass


class WorkspaceFilesTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.root = self.base / "project"
        self.root.mkdir()
        (self.root / "src").mkdir()
        (self.root / "src/app.py").write_text("print('hi')\nprint('ok')\n", encoding="utf-8")
        (self.root / "README.md").write_text("# 标题\n\n![图](chart.png)\n", encoding="utf-8")
        (self.root / "chart.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 16)
        (self.root / "diagram.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"></svg>', encoding="utf-8")
        (self.root / "bin.dat").write_bytes(b"\x00\x01\x02\xff")
        (self.root / "page.html").write_text("<script>alert(1)</script>", encoding="utf-8")
        (self.root / ".git").mkdir()
        (self.root / ".git/config").write_text("[core]\n", encoding="utf-8")
        (self.root / ".agent-wiki").mkdir()
        (self.root / ".agent-wiki/sessions.json").write_text("{}", encoding="utf-8")
        (self.root / "node_modules").mkdir()
        (self.root / "node_modules/pkg.js").write_text("module.exports = 1;\n", encoding="utf-8")
        (self.root / "wiki").mkdir()
        (self.root / "wiki/annotations.json").write_text("{}", encoding="utf-8")
        self.outside = self.base / "secret.txt"
        self.outside.write_text("top-secret", encoding="utf-8")
        os.symlink(self.outside, self.root / "escape.txt")

    def test_recursive_file_search(self):
        for name in [".git", ".agent-wiki", "node_modules", ".venv", "wiki"]:
            folder = self.root / name
            folder.mkdir(exist_ok=True)
            (folder / "annotations.json").write_text("private")
        (self.root / "outside").symlink_to(self.base, target_is_directory=True)
        (self.root / "alias.py").symlink_to(self.root / "src/app.py")
        def paths(q):
            return [f["path"] for f in search_workspace_files(self.root, q)["entries"]]
        for query in ("APP.py", "appy", "src/ap", "app src"):
            self.assertIn("src/app.py", paths(query))
        for query in ("annotations.json", "outside", "alias.py"):
            self.assertEqual(paths(query), [])

    def test_list_dir_filters_internal_noisy_and_escaping_entries(self):
        result = list_workspace_dir(self.root, "")
        self.assertEqual(result["path"], "")
        names = [entry["name"] for entry in result["entries"]]
        self.assertEqual(names[0:2], ["src", "wiki"])
        self.assertIn("README.md", names)
        self.assertIn("chart.png", names)
        self.assertNotIn(".git", names)
        self.assertNotIn(".agent-wiki", names)
        self.assertNotIn("node_modules", names)
        self.assertNotIn("escape.txt", names)

    def test_read_code_markdown_image_binary_and_large(self):
        py = read_workspace_file(self.root, "src/app.py")
        self.assertEqual(py["kind"], "code")
        self.assertEqual(py["language"], "python")
        self.assertEqual(py["path"], "src/app.py")
        self.assertIn("print('hi')", py["content"])

        abs_md = read_workspace_file(self.root, f"file://{self.root}/README.md")
        self.assertEqual(abs_md["kind"], "markdown")
        self.assertEqual(abs_md["path"], "README.md")

        img = read_workspace_file(self.root, str(self.root / "chart.png"))
        self.assertEqual(img["kind"], "image")
        self.assertEqual(img["mime"], "image/png")

        binary = read_workspace_file(self.root, "bin.dat")
        self.assertEqual(binary["kind"], "binary")

        big = self.root / "big.txt"
        big.write_bytes(b"a" * (MAX_TEXT_BYTES + 1))
        too_large = read_workspace_file(self.root, "big.txt")
        self.assertEqual(too_large["kind"], "too_large")

    def test_security_blocks_traversal_symlink_and_internal_dirs(self):
        for bad in ("../secret.txt", str(self.outside), "escape.txt", ".git/config", ".agent-wiki/sessions.json", "wiki/annotations.json"):
            with self.assertRaises(AgentError) as ctx:
                read_workspace_file(self.root, bad)
            self.assertEqual(ctx.exception.status, 403, bad)

    def test_raw_image_only_allows_image_mime(self):
        data, mime, etag = read_workspace_raw(self.root, "diagram.svg")
        self.assertEqual(mime, "image/svg+xml")
        self.assertTrue(etag.startswith('"'))
        self.assertIn(b"<svg", data)

        for non_img in ("page.html", "src/app.py"):
            with self.assertRaises(AgentError) as ctx:
                read_workspace_raw(self.root, non_img)
            self.assertEqual(ctx.exception.status, 415)


class WorkspaceHttpTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        (self.root / "docs").mkdir()
        (self.root / "docs/hello.md").write_text("# Hello\n", encoding="utf-8")
        (self.root / "docs/pic.png").write_bytes(b"\x89PNG\r\n\x1a\n1234")
        httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), partial(server.Handler, directory=str(self.root)))
        httpd.agent = AgentService(self.root, rpc_factory=FakeRPC)
        self.addCleanup(httpd.agent.close)
        self.addCleanup(httpd.server_close)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(httpd.shutdown)
        self.port = httpd.server_port

    def _get(self, path, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.request("GET", path, headers=headers or {})
        res = conn.getresponse()
        body = res.read()
        hdrs = dict(res.getheaders())
        conn.close()
        return res.status, hdrs, body

    def test_http_files_file_and_raw_endpoints(self):
        status, _, body = self._get("/api/agent/files?" + urlencode({"workspace": "Wiki", "path": "docs"}))
        self.assertEqual(status, 200)
        entries = json.loads(body)["entries"]
        self.assertEqual([e["name"] for e in entries], ["hello.md", "pic.png"])

        status, _, body = self._get("/api/agent/file?" + urlencode({"workspace": "Wiki", "path": "docs/hello.md"}))
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["content"], "# Hello\n")

        status, hdrs, body = self._get("/api/agent/raw?" + urlencode({"workspace": "Wiki", "path": "docs/pic.png"}))
        self.assertEqual(status, 200)
        self.assertEqual(hdrs["Content-Type"], "image/png")
        self.assertEqual(hdrs["X-Content-Type-Options"], "nosniff")
        self.assertIn("default-src 'none'", hdrs["Content-Security-Policy"])
        self.assertEqual(body, b"\x89PNG\r\n\x1a\n1234")

        status304, _, _ = self._get(
            "/api/agent/raw?" + urlencode({"workspace": "Wiki", "path": "docs/pic.png"}),
            headers={"If-None-Match": hdrs["ETag"]},
        )
        self.assertEqual(status304, 304)

        status403, _, _ = self._get("/api/agent/file?" + urlencode({"workspace": "Wiki", "path": "../outside"}))
        self.assertEqual(status403, 403)


if __name__ == "__main__":
    unittest.main()
