"""同一版本号驱动长轮询与 SSE。只缓存最近连续的文本追加，其他修改由快照覆盖。"""
from collections import deque
from uuid import uuid4


class Changes:
    """Read and write under AgentService.condition. Never queue work per client."""

    def __init__(self):
        self.stream_id = uuid4().hex
        self.revision = 0
        self.tail = deque(maxlen=256)

    def advance(self, append=None):
        self.revision += 1
        if append is None or len(append["text"]) > 8192:
            self.tail.clear()
        else:
            self.tail.append(append)

    def delta(self, thread_id, after):
        count = self.revision - after
        if not 0 < count <= len(self.tail):
            return None
        updated, appends = {}, []
        for entry in list(self.tail)[-count:]:
            tid = entry["thread_id"]
            updated[tid] = entry["updated_at"]
            if tid == thread_id:
                appends.append(entry)
        return {"base": after, "revision": self.revision, "updated": updated, "appends": appends}
