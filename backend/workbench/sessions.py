"""本地会话、待发消息和历史文件的存储边界。"""
from collections import OrderedDict
import hashlib
import json

from backend.file_writes import write_files
from .errors import AgentError

MAX_THREADS_CACHED = 24


class SessionStore:
    """调用方持有服务的 condition，确保磁盘、索引和缓存一起更新。"""

    def __init__(self, root):
        self.registry = root / ".agent-wiki/sessions.json"
        self.records = json.loads(self.registry.read_text()) if self.registry.exists() else {}
        self.threads = OrderedDict()
        self.queue_file = self.registry.with_name("queues.json")
        self.queues = json.loads(self.queue_file.read_text()) if self.queue_file.exists() else {}
        for record in self.records.values():
            record.setdefault("workspace", "Wiki")
            record.setdefault("runtime", "codex")
            if record["state"] in ("running", "waiting", "verifying"):
                record.update(state="interrupted", error="Web 服务重启，上一轮未被确认完成。请查看记录后继续。")

    def persist(self):
        write_files({self.registry: json.dumps(self.records, ensure_ascii=False, indent=2)})

    def cache_thread(self, thread_id, thread, active):
        self.threads[thread_id] = thread
        self.threads.move_to_end(thread_id)
        while len(self.threads) > MAX_THREADS_CACHED:
            oldest = next((tid for tid in self.threads if tid != thread_id and tid not in active), None)
            if oldest is None:
                break
            self.threads.pop(oldest, None)

    def record(self, thread_id):
        if not isinstance(thread_id, str) or thread_id not in self.records:
            raise AgentError("找不到本网页创建的会话。", 404)
        return self.records[thread_id]

    def manage(self, tid, payload, busy):
        action = payload.get("action")
        record = self.record(tid)
        if action not in ("rename", "archive", "restore", "delete", "pin", "unpin", "read"):
            raise AgentError("未知会话操作。")
        if action in ("archive", "restore", "delete") and busy:
            raise AgentError("请等待此会话执行结束，或先停止任务。", 409)
        records = self.records.copy()
        changes = {}
        if action == "delete":
            del records[tid]
        elif action in ("pin", "unpin"):
            changes["pinned"] = action == "pin"
        elif action == "read":
            if record.get("turn_id") != payload.get("turn_id"):
                return False
            changes["unread"] = False
        elif action == "rename":
            title = payload.get("title")
            if not isinstance(title, str) or not title.strip() or len(title.strip().splitlines()) != 1:
                raise AgentError("请输入非空的单行会话名称。")
            changes["title"] = title.strip()
        else:
            changes["archived"] = action == "archive"
        if changes:
            records[tid] = {**record, **changes}

        # 先保存工作台索引和历史，再更新内存。运行中的任务持有原 record 引用。
        writes = {self.registry: json.dumps(records, ensure_ascii=False, indent=2)}
        if action == "delete" and self.history(tid).exists():
            writes[self.history(tid)] = None
        if action == "delete" and tid in self.queues:
            writes[self.queue_file] = json.dumps({k:v for k,v in self.queues.items() if k != tid}, ensure_ascii=False)
        write_files(writes)
        if action == "delete":
            self.queues.pop(tid, None)
            del self.records[tid]
            self.threads.pop(tid, None)
        else:
            record.update(changes)
        return True

    def history(self, tid):
        return self.registry.parent / "history" / (hashlib.sha256(tid.encode()).hexdigest() + ".json")

    def save_thread(self, tid):
        write_files({self.history(tid): json.dumps(self.threads[tid], ensure_ascii=False)})

    def save_queue(self, tid, items):
        queues = {**self.queues, tid: items}
        if not items:
            queues.pop(tid)
        write_files({self.queue_file: json.dumps(queues, ensure_ascii=False)})
        self.queues = queues
