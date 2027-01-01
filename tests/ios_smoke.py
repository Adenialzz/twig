"""uv run python -m tests.ios_smoke，使用本机 Swift SDK 和临时工作台。"""
from functools import partial
from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory
from threading import Thread

from backend import server
from backend.agent import AgentService
from backend.lan import LanLogin
from tests.test_agent import FakeRPC
from tests.test_lan import PeerServer


def smoke(root):
    executable = root / "smoke"
    run(["swiftc", "ios/Twig/TwigClient.swift", "ios/Twig/Workbench.swift",
         "ios/Twig/Journal.swift", "ios/Twig/Workspace.swift", "ios/Twig/Library.swift", "ios/Tests/Smoke.swift", "-o", executable], check=True)
    server.ROOT = root
    (root / "wiki").mkdir()
    (root / "wiki/index.json").write_text('{"documents": [], "topics": []}')
    (root / "wiki/CHANGELOG.md").write_text("# 测试\n")
    agent = AgentService(root, FakeRPC)
    project = root / "Demo"
    project.mkdir()
    agent.projects({"action": "open", "name": "Demo", "path": str(project)})
    tid = agent.send({"text": "桌面会话"})["thread_id"]

    def emit(method, **params):
        agent._message({"method": method, "params": {"threadId": tid, **params}})

    emit("turn/completed", turn={"id": "1", "status": "completed", "items": []})
    with agent.condition:
        assert agent.condition.wait_for(lambda: not agent.active, timeout=3)

    class Handler(server.Handler):
        def _json(self, data, status=200, etag=False):
            if self.path == "/api/agent/send" and status == 200 and data["thread_id"] not in self.server.dropped:
                self.server.dropped.add(data["thread_id"])
                self.close_connection = True
                return
            if self.path == "/api/agent/queue" and status == 200:
                agent._message({"id": 7, "method": "item/tool/requestUserInput", "params": {
                    "threadId": tid, "turnId": "2", "questions": [
                        {"id": "scope", "question": "范围？", "options": [{"label": "全文"}]},
                        {"id": "style", "question": "风格？"}]}})
            super()._json(data, status, etag)

        def do_GET(self):
            if self.path.startswith(f"/api/agent/state?thread_id={tid}") and not self.server.started:
                self.server.started = True
                emit("item/started", turnId="2", item={"type": "agentMessage", "id": "a", "text": "开始"})
            elif self.path.startswith("/api/agent/events?") and not self.server.streamed:
                self.server.streamed = True
                emit("item/agentMessage/delta", turnId="2", itemId="a", delta="同步")
            super().do_GET()

    with PeerServer(("127.0.0.1", 0), partial(Handler, directory=str(root))) as http:
        http.lan = LanLogin("测试+&=%", http.server_port)
        http.agent = agent
        http.dropped = set()
        http.started = False
        http.streamed = False
        Thread(target=http.serve_forever, daemon=True).start()
        try:
            run([executable, f"127.0.0.1:{http.server_port}", root], check=True, timeout=30)
            assert agent.rpc.next_turn == 3
            followup = [args for method, args in agent.rpc.calls if method == "turn/start"][1]
            assert followup["model"] == "test-model" and followup["effort"] == "high"
            assert followup["serviceTier"] == "priority"
            assert "本次围绕资料：跨端测试（doc_id:" in followup["input"][0]["text"]
            assert agent.rpc.answers == [(7, {"answers": {
                "scope": {"answers": ["全文"]}, "style": {"answers": ["简洁"]}}}, None)]
            assert [args for method, args in agent.rpc.calls if method == "turn/interrupt"] == [
                {"threadId": tid, "turnId": "2"}]
            assert [args["expectedTurnId"] for method, args in agent.rpc.calls if method == "turn/steer"] == ["2"]
        finally:
            agent.close()
            http.shutdown()


if __name__ == "__main__":
    with TemporaryDirectory() as folder:
        smoke(Path(folder).resolve())
