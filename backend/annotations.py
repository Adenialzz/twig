"""个人阅读批注，与知识内容和会话索引分开保存。"""
import json
from datetime import datetime, timezone
from threading import Lock
from uuid import uuid4

from backend.agent import AgentError
from backend.file_writes import write_files

_lock = Lock()


def annotations(root, key, payload=None):
    if not isinstance(key, str) or not key.strip() or len(key) > 2000:
        raise AgentError("无效的批注对象。")
    path = root / "wiki/annotations.json"
    with _lock:
        data = json.loads(path.read_text()) if path.exists() else {}
        items = data.get(key, [])
        if payload is None:
            return items
        now = datetime.now(timezone.utc).isoformat()
        action = payload.get("action")
        if action == "create":
            anchor = payload.get("anchor")
            if (not isinstance(anchor, dict)
                    or any(not isinstance(anchor.get(k), str) for k in ("quote", "prefix", "suffix"))
                    or not anchor["quote"].strip() or len(anchor["quote"]) > 20000
                    or len(anchor["prefix"]) > 64 or len(anchor["suffix"]) > 64
                    or type(anchor.get("start")) is not int or anchor["start"] < 0):
                raise AgentError("无效的文字定位信息。")
            item = {"id": uuid4().hex, "anchor": anchor, "comments": [],
                    "created_at": now, "updated_at": now}
            comment = payload.get("text", "")
            if not isinstance(comment, str) or len(comment) > 20000:
                raise AgentError("评论内容无效或过长。")
            if comment.strip():
                item["comments"].append({"id": uuid4().hex, "text": comment.strip()})
            items.append(item)
        else:
            item = next((i for i in items if i["id"] == payload.get("id")), None)
            if item is None:
                raise AgentError("批注已不存在，请刷新。", 404)
            if action == "delete":
                items.remove(item)
            elif action == "comment":
                comment = payload.get("text")
                if not isinstance(comment, str) or not comment.strip() or len(comment) > 20000:
                    raise AgentError("评论不能为空，且最多 20000 字。")
                item["comments"].append({"id": uuid4().hex, "text": comment.strip()})
            elif action == "delete_comment":
                item["comments"] = [c for c in item["comments"] if c["id"] != payload.get("comment_id")]
            else:
                raise AgentError("未知批注操作。")
        if action != "delete":
            item["updated_at"] = now
        if items:
            data[key] = items
        else:
            data.pop(key, None)
        write_files({path: json.dumps(data, ensure_ascii=False, indent=2)})
        return items


def recent_annotations(root):
    path = root / "wiki/annotations.json"
    with _lock:
        data = json.loads(path.read_text()) if path.exists() else {}
    items = [{**item, "key": key} for key, entries in data.items() for item in entries]
    return sorted(items, key=lambda item: datetime.fromisoformat(
        item.get("updated_at") or item["created_at"]), reverse=True)
