"""SSE 与旧客户端共用同一工作台，测试只使用临时目录和模拟运行时。"""
from functools import partial
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase
from unittest.mock import patch

from backend.agent import AgentService
from backend.lan import LanLogin
from backend.server import Handler
from backend.workbench.events import Changes
from backend.workbench.transcript import append_output
from tests.test_agent import FakeRPC


class ChangeTests(TestCase):
    def test_bound_and_reset_on_non_append(self):
        changes = Changes()
        for i in range(300):
            changes.advance({"text": str(i), "thread_id": "t", "updated_at": i})
        self.assertIsNone(changes.delta("t", 0))
        self.assertIsNone(changes.delta("t", 301))
        self.assertEqual(changes.delta("t", 299)["appends"][0]["text"], "299")
        self.assertEqual(changes.delta(None, 299)["appends"], [])
        changes.advance()
        self.assertIsNone(changes.delta("t", 299))
        changes.advance({"text": "a"*9000})
        self.assertIsNone(changes.delta("t", 301))

    def test_truncation_and_implicit_creation_need_snapshot(self):
        items = []
        params = {"turnId": "turn", "itemId": "item", "delta": "123"}
        self.assertIsNone(append_output(items, params, "text"))
        self.assertEqual(append_output(items, params, "text")["text"], "123")
        self.assertEqual(items[0]["text"], "123123")
        with patch("backend.workbench.transcript.MAX_OUTPUT_CHARS", 2):
            self.assertIsNone(append_output(items, params, "aggregatedOutput"))
            self.assertTrue(items[0]["aggregatedOutput"].endswith("23"))


class StreamTests(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(root)))
        self.agent = self.server.agent = AgentService(root, FakeRPC)
        self.addCleanup(self.agent.close)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        Thread(target=self.server.serve_forever, kwargs={"poll_interval": .02}, daemon=True).start()

    def get(self, path, headers=None):
        conn = HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        self.addCleanup(conn.close)
        conn.request("GET", path, headers=headers or {})
        response = conn.getresponse()
        self.addCleanup(response.close)
        return response

    def stream(self, query="", headers=None):
        response = self.get("/api/agent/events?" + query, headers)
        self.assertEqual(response.status, 200)
        self.assertIn("text/event-stream", response.getheader("Content-Type"))
        self.assertIsNone(response.getheader("Content-Encoding"))
        self.assertEqual(response.getheader("X-Accel-Buffering"), "no")
        self.read_event(response, "ping")
        return response

    def read_event(self, response, name):
        self.assertEqual(response.readline(), f"event: {name}\n".encode())
        line = response.readline()
        self.assertTrue(line.startswith(b"data: "))
        self.assertEqual(response.readline(), b"\n")
        return json.loads(line[6:])

    def test_catch_up_isolation_and_legacy_poll(self):
        agent = self.agent
        tid = agent.send({"text": "stream"})["thread_id"]
        other = agent.send({"text": "other"})["thread_id"]

        def emit(t, method, **params):
            agent._message({"method": method, "params": {
                "threadId": t, "turnId": agent.records[t]["turn_id"], **params}})

        for t in (tid, other):
            emit(t, "item/started", item={"type": "agentMessage", "id": "a", "text": ""})
        base = agent.state(tid)
        # Change between GET and EventSource construction. Both readers catch up.
        emit(tid, "item/agentMessage/delta", itemId="a", delta="你好\n世界")
        emit(other, "item/agentMessage/delta", itemId="a", delta="private")
        cursor = f"after={base['revision']}&stream_id={base['stream_id']}"
        first = self.stream(f"thread_id={tid}&{cursor}", {"Accept-Encoding": "gzip"})
        second = self.stream(f"thread_id={other}&{cursor}")
        update = self.read_event(first, "delta")
        self.assertEqual(update["base"], base["revision"])
        self.assertEqual(set(update["updated"]), {tid, other})
        self.assertEqual([a["text"] for a in update["appends"]], ["你好\n世界"])
        self.assertEqual(self.read_event(second, "delta")["appends"][0]["text"], "private")
        self.assertNotIn("thread", update)
        agent.queue({"thread_id": tid, "action": "add", "text": "queued"})
        snapshot = self.read_event(first, "state")
        self.assertEqual(snapshot["queue"][0]["text"], "queued")
        self.assertFalse(self.read_event(second, "state")["queue"])
        legacy = self.get(f"/api/agent/state?thread_id={tid}&after={base['revision']}")
        self.assertEqual(json.load(legacy), snapshot)
        self.assertEqual(snapshot["thread"]["turns"][0]["items"][0]["text"], "你好\n世界")

    def test_restart_and_delete(self):
        self.agent.records["t"] = {"id": "t", "state": "completed", "updated_at": 1}
        self.agent.threads["t"] = {"id": "t", "turns": []}
        response = self.stream("thread_id=t&after=0&stream_id=previous")
        self.assertEqual(self.read_event(response, "state"), self.agent.state("t"))
        self.agent.manage_session({"thread_id": "t", "action": "delete"})
        self.assertEqual(self.read_event(response, "reset"), {"status": 404})
        self.assertFalse(response.readline())

    def test_guards_and_logout_of_open_stream(self):
        path = "/api/agent/events"
        self.assertEqual(self.get(path+"?after=no").status, 400)
        self.assertEqual(self.get(path+"?thread_id=missing").status, 404)
        self.assertEqual(self.get(path, {"Origin": "https://evil.example"}).status, 403)
        self.assertEqual(self.get(path, {"Host": "bad.example"}).status, 403)
        self.server.public_origin = "https://wiki.example"
        lan = self.server.lan = LanLogin("pw", self.server.server_port)
        self.assertEqual(self.get(path).status, 401)
        cookie = lan.cookie + "=" + lan.login("pw", "peer")
        response = self.stream(headers={"Cookie": cookie})
        self.read_event(response, "state")
        lan.logout(cookie)
        self.agent._notify_changed()
        self.assertEqual(self.read_event(response, "reset"), {"status": 401})
        self.assertFalse(response.readline())

    def test_idle_heartbeat_and_shutdown(self):
        with patch("backend.workbench.stream.HEARTBEAT", .05):
            response = self.stream()
            self.read_event(response, "state")
            self.read_event(response, "ping")
            self.agent.close()
            self.assertFalse(response.readline())
            self.assertEqual(self.get("/api/agent/state?after=0").status, 503)
            self.assertEqual(self.get("/api/agent/events").status, 503)

    def test_idle_stream_notices_new_cli(self):
        with patch("backend.workbench.stream.HEARTBEAT", .05), patch("backend.agent.shutil.which", return_value=None) as which:
            response = self.stream()
            self.assertEqual(self.read_event(response, "state")["installed"], [])
            which.side_effect = lambda name: "/bin/dsh" if name == "dsh" else None
            self.agent._installed_cache = (float("-inf"), [])
            self.read_event(response, "ping")
            self.assertEqual(self.read_event(response, "state")["installed"], ["dsh"])
