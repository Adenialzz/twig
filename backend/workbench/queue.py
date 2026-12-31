"""会话内消息排队、插话与队首认领。"""
import threading
from uuid import uuid4

from .errors import AgentError


class TurnQueue:
    def __init__(self, service):
        self.service = service
        self.dispatching = set()

    def _save_queue(self, tid, items):
        self.service.store.save_queue(tid, items)
        self.service._changed()

    def handle(self, payload):
        tid, action = payload.get("thread_id"), payload.get("action")
        with self.service.condition:
            record = self.service.store.record(tid)
            items = list(self.service.store.queues.get(tid, []))
            text = payload.get("text", "")
            if action in ("add", "edit", "steer") and (
                    not isinstance(text, str) or not text.strip() or len(text) > 60000):
                raise AgentError("请输入 1–60000 字的内容。")
            if action == "steer":
                turn = record.get("turn_id")
                if (record["runtime"] != "codex" or record["state"] != "running"
                        or not turn or turn != payload.get("turn_id")):
                    raise AgentError("当前轮次不支持插话，请重新确认任务状态。", 409)
            elif action == "add":
                if payload.get("turn_id") and payload["turn_id"] != record.get("turn_id"):
                    raise AgentError("执行轮次已经变化，请确认后重试。", 409)
                if tid not in self.service.active and tid not in self.dispatching:
                    raise AgentError("任务已经结束，请直接发送。", 409)
                items.append({"id": uuid4().hex, "text": text, "skills": payload.get("skills", [])})
            elif action == "resume":
                if not items or tid in self.service.active or tid in self.dispatching:
                    raise AgentError("队列状态已变化。", 409)
                self._dispatch(tid)
                return {"ok": True}
            else:
                i = next((i for i, item in enumerate(items) if item["id"] == payload.get("id")), None)
                if i is None or (tid in self.dispatching and i == 0):
                    raise AgentError("消息已发送或正在发送。", 409)
                if action == "edit":
                    items[i] = {**items[i], "text": text}
                elif action == "remove":
                    items.pop(i)
                elif action == "move":
                    j = next((j for j, item in enumerate(items) if item["id"] == payload.get("target")), None)
                    if j is None or (tid in self.dispatching and j == 0):
                        raise AgentError("目标消息已变化。", 409)
                    items.insert(j, items.pop(i))
                else:
                    raise AgentError("未知队列操作。")
            if action != "steer":
                self._save_queue(tid, items)
                return {"ok": True}
        skills = self.service._skill_inputs(text, payload.get("skills", []), record["workspace"], "codex")
        self.service.rpc.call("turn/steer", {"threadId": tid, "expectedTurnId": turn,
                                     "input": [{"type": "text", "text": text}, *skills]})
        return {"ok": True}

    def _dispatch(self, tid):
        # 持锁认领队首，RPC 在锁外执行。服务重启后保留未确认的消息，交由用户恢复。
        if self.service.closed or tid in self.dispatching or not self.service.store.queues.get(tid):
            return
        self.dispatching.add(tid)
        self.service._changed()

        def run():
            item = self.service.store.queues[tid][0]
            try:
                self.service.send({"thread_id": tid, **item}, queued=True)
                with self.service.condition:
                    self._save_queue(tid, self.service.store.queues[tid][1:])
            except Exception as exc:
                with self.service.condition:
                    self.dispatching.remove(tid)
                    record = self.service.records[tid]
                    if tid not in self.service.active:
                        record["state"] = "failed"
                    record.update(error=f"队列暂停：{exc}", unread=True)
                    self.service._changed(persist=True)
                return
            with self.service.condition:
                self.dispatching.remove(tid)
                self.service._changed()
                if tid not in self.service.active:
                    self.continue_if_ready(tid)

        threading.Thread(target=run, daemon=True).start()

    def continue_if_ready(self, tid):
        record = self.service.records[tid]
        if record["state"] == "completed" and (record.get("checks") or {}).get("ok", True):
            self._dispatch(tid)
