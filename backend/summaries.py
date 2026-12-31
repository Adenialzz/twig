"""按文档 ID 保存用户自己的 Markdown 阅读笔记。"""
import hashlib
import json
import re
from contextlib import nullcontext
from datetime import datetime, timezone
from threading import Lock

from backend.agent import AgentError
from backend.file_writes import wiki_write_lock, write_files

_lock = Lock()


def recent_summaries(root):
    with _lock:
        index = json.loads((root / 'wiki/index.json').read_text())
        directory = root.resolve() / 'wiki/summaries'
        items = []
        for doc in index['documents']:
            doc_id = doc['doc_id']
            if not re.fullmatch(r'[A-Za-z0-9_-]+', doc_id):
                continue
            path = directory / f'{doc_id}.md'
            if path.is_symlink() or not path.resolve().is_relative_to(directory) or not path.is_file():
                continue
            with path.open("r", encoding="utf-8") as stream:
                body = stream.read(4096).strip()
            if body:
                items.append({'doc_id': doc_id, 'excerpt': body[:300],
                              'updated_at': datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat()})
        return sorted(items, key=lambda item: item['updated_at'], reverse=True)


def summary(root, doc_id, payload=None):
    if not isinstance(doc_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]+', doc_id):
        raise AgentError('无效的文档 ID。')
    with _lock, (wiki_write_lock(root) if payload is not None else nullcontext()):
        index_path = root / 'wiki/index.json'
        index = json.loads(index_path.read_text())
        doc = next((doc for doc in index['documents'] if doc['doc_id'] == doc_id), None)
        if doc is None:
            raise AgentError('文档已不存在。', 404)
        path = root / 'wiki/summaries' / f'{doc_id}.md'
        if not path.resolve().is_relative_to(root.resolve() / 'wiki/summaries') or path.is_symlink():
            raise AgentError('阅读笔记路径不允许访问。', 403)
        content = path.read_bytes() if path.exists() else b''
        revision = hashlib.sha256(content).hexdigest()
        updated_at = None
        if payload is not None:
            body = payload.get('body')
            if not isinstance(body, str) or len(body) > 200000:
                raise AgentError('阅读笔记必须为文本，且最多 200000 字。')
            if payload.get('revision') != revision:
                raise AgentError('阅读笔记已在其他页面或本地修改，请保留当前输入，重新打开阅读笔记后合并。', 409)
            new_content = body.encode('utf-8')
            if new_content != content:
                updated_at = datetime.now(timezone.utc).isoformat(timespec='milliseconds')
                doc['updated_at'] = updated_at
                write_files({path: body, index_path: json.dumps(index, ensure_ascii=False, indent=2) + '\n'})
                content = new_content
                revision = hashlib.sha256(content).hexdigest()
        result = {'body': content.decode('utf-8'), 'revision': revision}
        if updated_at is not None:
            result['updated_at'] = updated_at
        return result
