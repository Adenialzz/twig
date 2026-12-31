"""Read-only SSE transport for the same per-thread view as /api/agent/state."""
import json
import logging
import time

from .errors import AgentError

HEARTBEAT = 12
FRAME_INTERVAL = 0.04


def cursor(query):
    raw = query.get("after", [None])[0]
    if raw is None:
        return None
    if not raw.isdecimal() or len(raw) > 20:
        raise AgentError("无效的状态版本。")
    return int(raw)


def _send(handler, event, data):
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    handler.wfile.write(f"event: {event}\ndata: {body}\n\n".encode())
    handler.wfile.flush()


def _updates(agent, thread_id, after):
    # No per-reader backlog. Slow consumers catch up from the bounded suffix,
    # or take a fresh snapshot if a structural change intervened.
    while True:
        with agent.condition:
            agent.condition.wait_for(lambda: agent.closed or agent.revision != after, HEARTBEAT)
            if agent.closed:
                return
            if thread_id:
                agent.store.record(thread_id)
            idle = agent.revision == after
            delta = None if idle or after is None else agent.changes.delta(thread_id, after)
        if idle:
            yield "ping", {}
            agent.installed_runtimes()
            continue
        if delta is not None:
            event, payload = "delta", delta
        else:
            event, payload = "state", agent.state(thread_id)
        after = payload["revision"]
        yield event, payload
        # Batch streaming tokens without holding the service lock during sleep or I/O.
        time.sleep(FRAME_INTERVAL)


def serve_events(handler, query):
    """Called after the regular Host/Origin/session checks, before any headers."""
    agent = handler.server.agent
    thread_id = query.get("thread_id", [None])[0]
    after = cursor(query)
    with agent.condition:
        if agent.closed:
            raise AgentError("工作台已关闭。", 503)
        if thread_id:
            agent.store.record(thread_id)
        if query.get("stream_id", [None])[0] != agent.changes.stream_id:
            after = None

    # A close-delimited response works with BaseHTTPRequestHandler HTTP/1.1.
    handler.close_connection = True
    handler.send_response(200)
    handler.send_header("Content-Type", "text/event-stream; charset=utf-8")
    handler.send_header("Cache-Control", "no-store, no-transform")
    handler.send_header("X-Accel-Buffering", "no")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.send_header("Connection", "close")
    handler.end_headers()
    try:
        _send(handler, "ping", {})
        for event, data in _updates(agent, thread_id, after):
            handler._local()  # A LAN cookie can expire or be revoked while waiting.
            _send(handler, event, data)
    except AgentError as exc:
        # The HTTP status is committed. Let the client re-read state (401/404).
        try:
            _send(handler, "reset", {"status": exc.status})
        except OSError:
            pass
    except OSError:
        pass  # Browser closed, switched thread, or stopped consuming data.
    except Exception:
        logging.exception("Agent SSE stream ended")
