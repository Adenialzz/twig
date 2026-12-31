"""批注写操作在临时知识库运行，不触碰真实资料。"""
import http.client
import json
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path
from unittest.mock import patch

from backend import server
from backend.annotations import annotations, recent_annotations
from backend.agent import AgentService


class AnnotationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.anchor = dict(quote="选中文字", prefix="", suffix="", start=0)

    def create(self, key="doc:a:card"):
        return annotations(self.root, key, dict(action="create", anchor=self.anchor, text="评论"))[-1]

    def test_persistence_and_separate_views(self):
        item = self.create()
        self.assertEqual(annotations(self.root, "doc:a:card")[0], item)
        self.assertEqual(annotations(self.root, "doc:a:source"), [])
        updated = annotations(self.root, "doc:a:card", dict(action="comment", id=item["id"], text="第二条"))
        self.assertEqual(len(updated[0]["comments"]), 2)
        updated = annotations(self.root, "doc:a:card", dict(action="delete_comment", id=item["id"], comment_id=item["comments"][0]["id"]))
        self.assertEqual(updated[0]["comments"][0]["text"], "第二条")
        self.assertEqual(annotations(self.root, "doc:a:card", dict(action="delete", id=item["id"])), [])
        self.assertEqual([p.relative_to(self.root).as_posix() for p in self.root.rglob("*") if p.is_file()], ["wiki/annotations.json"])

    def test_annotations_do_not_count_as_knowledge_changes(self):
        service = AgentService(self.root)
        self.addCleanup(service.close)
        before = service._content_hashes()
        self.create()
        (self.root / "wiki/.annotations.json.tmp").write_text("{}")
        (self.root / "wiki/.annotations.json.abc123.tmp").write_text("{}")
        self.assertEqual(service._content_hashes(), before)
        (self.root / "wiki/index.json").write_text("{}")
        self.assertNotEqual(service._content_hashes(), before)

    def test_recent_activity_orders_across_documents_and_supports_old_records(self):
        first = self.create("doc:a:card")
        second = self.create("doc:b:translation")
        self.assertEqual(recent_annotations(self.root)[0]["id"], second["id"])
        annotations(self.root, "doc:a:card", dict(action="comment", id=first["id"], text="新评论"))
        recent = recent_annotations(self.root)
        self.assertEqual(recent[0]["id"], first["id"])
        self.assertEqual(recent[0]["key"], "doc:a:card")
        self.assertEqual(recent[0]["created_at"], first["created_at"])
        path = self.root / "wiki/annotations.json"
        data = json.loads(path.read_text())
        del data["doc:b:translation"][0]["updated_at"]
        path.write_text(json.dumps(data))
        self.assertEqual(recent_annotations(self.root)[1]["id"], second["id"])

    def test_concurrent_writes_preserve_each_annotation(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: self.create(), range(12)))
        self.assertEqual(len(annotations(self.root, "doc:a:card")), 12)

    def test_http_local_guard_validation_and_hidden_storage(self):
        self.enterContext(patch.object(server, "ROOT", self.root))
        web_server = server.ThreadingHTTPServer(("127.0.0.1", 0), partial(server.Handler, directory=str(self.root)))
        threading.Thread(target=web_server.serve_forever, daemon=True).start()
        self.addCleanup(web_server.server_close)
        self.addCleanup(web_server.shutdown)

        def request(method, path="/api/annotations", data=None, headers=None):
            connection = http.client.HTTPConnection("127.0.0.1", web_server.server_port)
            connection.request(method, path, json.dumps(data) if data else None, headers or {})
            response = connection.getresponse()
            status, body = response.status, response.read()
            connection.close()
            return status, body

        payload = dict(key="doc:a:card", action="create", anchor=self.anchor)
        self.assertEqual(request("POST", data=payload)[0], 403)
        headers = {"X-Wiki-Request": "agent-wiki"}
        self.assertEqual(request("POST", data=payload, headers={**headers, "Origin": "https://evil.example"})[0], 403)
        self.assertEqual(request("POST", data=payload, headers=headers)[0], 200)
        self.assertEqual(len(json.loads(request("GET", "/api/annotations?key=doc:a:card")[1])), 1)
        self.assertEqual(json.loads(request("GET", "/api/annotations/recent")[1])[0]["key"], "doc:a:card")
        self.assertEqual(request("GET", "/wiki/annotations.json")[0], 404)
        self.assertEqual(request("HEAD", "/wiki/annotations.json")[0], 404)
        (self.root / "wiki/.annotations.json.tmp").write_text("{}")
        self.assertEqual(request("GET", "/wiki/.annotations.json.tmp")[0], 404)
        payload["anchor"] = {"quote": ""}
        self.assertEqual(request("POST", data=payload, headers=headers)[0], 400)
