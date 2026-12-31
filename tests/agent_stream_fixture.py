"""Browser fixture. Run from the repository root with python -m tests.agent_stream_fixture."""
from functools import partial
from http.server import ThreadingHTTPServer
import pathlib
import shutil
import sys
from tempfile import TemporaryDirectory
from threading import Thread

from backend import server
from backend.agent import AgentService
from tests.test_agent import FakeRPC


def run(root):
    shutil.copytree(server.ROOT / "web/dist", root / "web/dist")
    server.ROOT = root
    (root / "wiki").mkdir()
    (root / "wiki/index.json").write_text('{"documents":[],"topics":[]}')
    handler = partial(server.Handler, directory=str(root))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as http:
        agent = http.agent = AgentService(root, FakeRPC)
        tid = agent.send({"text": "测试会话"})["thread_id"]

        def emit(method, **params):
            agent._message({"method": method, "params": {
                "threadId": tid, "turnId": agent.records[tid]["turn_id"], **params}})

        emit("item/started", item={"type": "agentMessage", "id": "answer", "text": "开始"})
        Thread(target=http.serve_forever, daemon=True).start()
        try:
            print(f"http://127.0.0.1:{http.server_port}/agent?thread={tid}", flush=True)
            for command in sys.stdin:
                if command.strip() == "append":
                    emit("item/agentMessage/delta", itemId="answer", delta="同步")
                elif command.strip() == "rename":
                    agent.manage_session({"thread_id": tid, "action": "rename", "title": "同步后的会话名"})
        finally:
            agent.close()
            http.shutdown()


if __name__ == "__main__":
    with TemporaryDirectory() as folder:
        run(pathlib.Path(folder).resolve())
