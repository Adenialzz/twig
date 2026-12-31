"""Read-only discovery for the Mac app. No desktop commands on the HTTP API."""
from contextlib import contextmanager, nullcontext
import json
import os
from pathlib import Path
import socket
import shutil
import sys
import threading

from backend.storage import server_lock


def snapshot(server):
    agent = server.agent
    with agent.condition:
        return {
            "protocol": 1,
            "pid": os.getpid(),
            "port": server.server_port,
            "library": str(agent.root),
            "fixed_library": getattr(server, "fixed_library", False),
            "active": len(set(agent.active) | agent.dispatching),
            "completed": agent.completed_count,
            "failed": agent.failed_count,
        }


@contextmanager
def publish(root, server, *, locked=False):
    # Lock before removing a stale socket. A second port must not create a
    # second AgentService writing the same sessions and queues.
    folder = (Path(".") if Path.cwd() == root else root) / ".agent-wiki"
    folder.mkdir(exist_ok=True)
    path = folder / "desktop.sock"
    with nullcontext() if locked else server_lock(folder), socket.socket(socket.AF_UNIX) as listener:
        if path.is_socket():
            path.unlink()
        listener.bind(str(path))
        path.chmod(0o600)
        listener.listen()
        listener.settimeout(0.25)
        stopping = threading.Event()
        tools = {"Python": sys.executable, **{
            name: shutil.which(name) for name in ("uv", "git", "node", "codex", "dsh", "agy")
        }}

        def respond():
            while not stopping.is_set():
                try:
                    conn, _ = listener.accept()
                except TimeoutError:
                    continue
                with conn:
                    try:
                        conn.settimeout(1)
                        conn.sendall(json.dumps({**snapshot(server), "tools": tools}).encode())
                    except OSError:
                        pass

        thread = threading.Thread(target=respond, daemon=True)
        thread.start()
        try:
            yield
        finally:
            stopping.set()
            thread.join()
            path.unlink(missing_ok=True)


def follow_parent(server, pipe):
    # Only the desktop-owned child gets a pipe. On EOF drain in-flight work,
    # including auto-dispatched turns, before shutting down the HTTP loop.
    pipe.read()
    agent = server.agent
    with agent.condition:
        agent.condition.wait_for(lambda: not agent.active and not agent.dispatching)
        agent.closed = True
    server.shutdown()
