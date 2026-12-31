"""All tests use independent temporary libraries and configuration files."""
from contextlib import ExitStack
from functools import partial
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase
from unittest.mock import patch

from backend import storage, server
from backend.notes import create_note
from backend.workbench.checks import WikiChecks


class StorageTests(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.base = Path(stack.enter_context(TemporaryDirectory())).resolve()
        self.home = self.base / "默认目录"
        self.other = self.base / "another library"
        self.program = self.base / "program"
        self.program.mkdir()
        stack.enter_context(patch.dict(os.environ))
        os.environ.pop(storage.ENV, None)
        stack.enter_context(patch.multiple(storage, DEFAULT=self.home, CONFIG=self.base / "settings/config.json",
                                           PROJECT=self.program))

    def test_fresh_home_uses_twig_wiki(self):
        path = subprocess.check_output(
            [sys.executable, "-m", "backend.storage", "path"],
            cwd=Path(__file__).resolve().parents[1],
            env=dict(os.environ, HOME=str(self.base)), text=True,
        )
        self.assertEqual(Path(path.strip()), self.base / ".twig/wiki")

    def test_changing_default_keeps_existing_selection(self):
        previous = self.base / ".agentic.wiki"
        storage.switch(previous, "new", self.home)
        self.assertEqual(storage.prepare(), previous)
        self.assertFalse(self.home.exists())

    def test_new_non_git_library_can_write_and_lint(self):
        root = storage.prepare()
        self.assertEqual(root, self.home)
        self.assertEqual(storage.prepare(), root)
        checks = WikiChecks(root, Path(__file__).resolve().parents[1])
        before = checks.content_hashes()
        doc = create_note(root, {"title":"本地测试","content":"内容"})
        self.assertTrue((root / doc["source"]).is_file())
        self.assertIn(doc["source"], checks.diff(before, checks.content_hashes()))
        result = checks.check_structure()
        self.assertTrue(result["ok"], result["output"])
        self.assertFalse((self.program / "wiki").exists())
        self.assertFalse((root / ".git").exists())

    def test_verified_copy_includes_data_only_and_preserves_original(self):
        root = storage.prepare()
        create_note(root, {"content":"一篇笔记"})
        (root / "journal/test.md").write_text("随笔")
        (root / "wiki/annotations.json").write_text("{}")
        (root / "wiki/figures/test.svg").write_text("<svg/>")
        (root / ".env").write_text("private")
        (root / "evals/runs").mkdir(parents=True)
        (root / storage.SUITE).write_text("{}")
        (root / ".agent-wiki/sessions.json").write_text("{}")
        storage.switch(self.other, "copy", root, defer=True)
        self.assertEqual(storage.library_root(), root)
        self.assertFalse(self.other.exists())
        (root / "wiki/summaries/abc.md").write_text("退出前的编辑")
        before = storage.manifest(root)
        self.assertEqual(storage.prepare(), self.other)
        self.assertEqual(storage.manifest(self.other), before)
        self.assertEqual({p.name for p in self.other.iterdir()}, set(storage.TREES) | {"evals"})
        self.assertFalse((self.other / "evals/runs").exists())
        create_note(self.other, {"content":"新库内容"})
        self.assertEqual(storage.manifest(root), before)
        storage.switch(root, "open", self.other)
        self.assertEqual(storage.prepare(), root)

    def test_no_overwrite_no_silent_fallback(self):
        root = storage.prepare()
        self.other.mkdir()
        (self.other / "mine").write_text("keep")
        for action in ("copy","new","open"):
            with self.assertRaises(ValueError):
                storage.switch(self.other, action, root)
        self.assertEqual((self.other / "mine").read_text(), "keep")
        for path in [self.program / "data",root / "source/tmp",root]:
            with self.assertRaises(ValueError):
                storage.switch(path, "copy", root)
        root.rename(self.base / "offline")
        with self.assertRaises(ValueError):
            storage.prepare()
        self.assertFalse(root.exists())

    def test_invalid_source_or_incomplete_copy_does_not_switch(self):
        root = storage.prepare()
        with patch("backend.storage.shutil.copytree", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                storage.switch(self.other, "copy", root)
        self.assertFalse(self.other.exists())
        (root / "source/escape").symlink_to(self.program)
        with self.assertRaises(ValueError):
            storage.switch(self.other, "copy", root)
        self.assertEqual(storage.library_root(), root)

    def test_override_does_not_change_selection(self):
        root = storage.prepare()
        storage.initialize(self.other)
        with patch.dict(os.environ, {storage.ENV:str(self.other)}):
            self.assertEqual(storage.prepare(), self.other)
        self.assertEqual(storage.library_root(), root)

    def test_split_static_assets_and_stale_writes(self):
        root = storage.prepare()
        (self.program / "web/dist").mkdir(parents=True)
        (self.program / "web/dist/index.html").write_text("program")
        (self.program / "source").mkdir()
        (self.program / "source/old.md").write_text("private")
        (root / "source/current.md").write_text("active")
        (root / "wiki/alias.md").symlink_to(self.program / "source/old.md")
        with patch.object(server,"ROOT",root), ThreadingHTTPServer(("127.0.0.1",0),
                partial(server.Handler,directory=str(root))) as http:
            http.app_root=self.program
            Thread(target=http.serve_forever,kwargs={"poll_interval":.02},daemon=True).start()
            conn=HTTPConnection("127.0.0.1",http.server_port,timeout=3)
            try:
                for path,status,content in [("/",200,b"program"),("/source/current.md",200,b"active"),
                        ("/source/old.md",404,None),("/wiki/alias.md",404,None),("/wiki/annotations.json",404,None)]:
                    conn.request("GET",path)
                    response=conn.getresponse()
                    self.assertEqual(response.status,status)
                    data=response.read()
                    if content:self.assertEqual(data,content)
                conn.request("POST","/api/journal",b"{}",{"X-Wiki-Request":"agent-wiki","X-Wiki-Library":"old"})
                self.assertEqual(conn.getresponse().status,409)
                self.assertEqual(list((root / "journal").iterdir()),[])
            finally:
                conn.close()
                http.shutdown()
