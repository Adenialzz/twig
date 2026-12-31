import io
import json
import socket
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

from backend.agent import AgentError, AgentService
from backend.desktop import follow_parent, publish, snapshot


class DesktopTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.agent = AgentService(self.root)
        self.addCleanup(self.agent.close)
        self.server = SimpleNamespace(agent=self.agent, server_port=12345, shutdown=Mock())

    def test_existing_server_discovery_lock_and_cleanup(self):
        path = self.root / ".agent-wiki/desktop.sock"
        with publish(self.root, self.server):
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(ValueError), publish(self.root, self.server):
                self.fail("A second backend claimed the same library")
            with socket.socket(socket.AF_UNIX) as client:
                client.settimeout(2)
                client.connect(str(path))
                with client.makefile("rb") as stream:
                    state = json.load(stream)
                self.assertIn("Python", state.pop("tools"))
                self.assertEqual(state, snapshot(self.server))
        self.assertFalse(path.exists())

    def test_shutdown_drains_active_and_queued_work(self):
        self.agent.active["a"] = "Wiki"
        self.agent.dispatching.add("b")
        self.assertEqual(snapshot(self.server)["active"], 2)
        worker = threading.Thread(target=follow_parent, args=(self.server, io.BytesIO()), daemon=True)
        worker.start()
        with self.agent.condition:
            self.agent.active.clear()
            self.agent.condition.notify_all()
        worker.join(.05)
        self.server.shutdown.assert_not_called()
        with self.agent.condition:
            self.agent.dispatching.clear()
            self.agent.condition.notify_all()
        worker.join(2)
        self.server.shutdown.assert_called_once()
        with self.assertRaisesRegex(AgentError, "正在退出"):
            self.agent.send({"text": "已关闭"})

    def test_notify_once_for_current_turn_without_session_content(self):
        self.agent.records["t"] = {"turn_id": "1", "title": "Private"}
        self.agent._finish("t", "old", "completed")
        self.assertEqual(snapshot(self.server)["completed"], 0)
        self.agent._finish("t", "1", "completed")
        self.assertEqual(snapshot(self.server)["completed"], 1)
        self.assertNotIn("Private", str(snapshot(self.server)))
        self.agent.records["t"]["turn_id"] = "2"
        self.agent._finish("t", "2", "failed")
        self.assertEqual(snapshot(self.server)["failed"], 1)
