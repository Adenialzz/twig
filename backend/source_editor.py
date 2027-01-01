"""用户笔记的正文编辑；卡片维护仍由 wiki-ingest 完成。"""

import hashlib
import json
import re
import os
from contextlib import nullcontext
from datetime import datetime, timezone
from urllib.parse import quote
from pathlib import Path

from backend.agent import AgentError
from backend.file_writes import wiki_write_lock, write_files
from backend.notes import normalize_collections
from cli.index import find_cards, slugify


def sync_card_collections(card_text: str, collections: list[str]) -> str:
    line = f"- **collections**: [{', '.join(collections)}]" if collections else ""
    pattern = re.compile(r"^- \*\*collections\*\*:.*(?:\r?\n)?", re.M)
    if pattern.search(card_text):
        return pattern.sub(line + "\n" if line else "", card_text, count=1)
    if not line:
        return card_text
    if re.search(r"^- \*\*source\*\*:", card_text, re.M):
        return re.sub(r"(?m)^(- \*\*source\*\*:)", lambda m: f"{line}\n{m[1]}", card_text, count=1)
    return card_text.rstrip("\n") + f"\n{line}\n"


def split_body(text: str) -> tuple[str, str]:
    """保留文件开头的元信息和一级标题，编辑其后的正文。"""
    match = re.match(r'\A(?:---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$))?(?:\s*# [^\r\n]*(?:\r?\n|$))?', text)
    return text[:match.end()], text[match.end():]


def editable_source(root: Path, doc: dict) -> tuple[Path, bytes]:
    if doc['doc_type'] != 'user_note':
        raise AgentError('只支持编辑笔记。', 403)
    allowed = root / 'source/notes'
    path = (root / doc['source']).resolve()
    if not path.is_relative_to(allowed) or path.suffix != '.md' or any(part.startswith('.') for part in path.relative_to(allowed).parts):
        raise AgentError('原文路径不允许编辑。', 403)
    if not path.is_file():
        raise AgentError('原文不存在。', 404)
    original = path.read_bytes()
    return path, original


def rename_links(text: str, file: Path, moves: dict[Path, Path], root: Path) -> str:
    """更新 Markdown 行内链接与引用式定义，保留显示文字及锚点。"""
    for old, new in moves.items():
        for before, after in ((os.path.relpath(old, file.parent), os.path.relpath(new, file.parent)),
                              ('/' + old.relative_to(root).as_posix(), '/' + new.relative_to(root).as_posix())):
            for source, target in ((before, after), (quote(before), quote(after))):
                pattern = r'(\]\(<?|^\s*\[[^]\n]+\]:\s*<?)' + re.escape(source) + r'(?=[>#)\s]|$)'
                text = re.sub(pattern, lambda m: m[1] + (target if m[1].endswith('<') else quote(after)), text, flags=re.M)
    return text


def rename_document(root: Path, doc: dict, path: Path, text: str, title: str, now: str) -> dict[Path, str | None]:
    slug = slugify(title, '笔记')
    suffix = f"-{doc['doc_id']}" if path.stem.endswith(f"-{doc['doc_id']}") else ''
    target = path.with_name((slug.lstrip('.') or '笔记') + suffix + '.md')
    cards = find_cards(doc['doc_id'], root)
    if len(cards) != 1:
        raise AgentError('卡片缺失或不唯一，请先整理资料。', 409)
    card = cards[0]
    new_card = card.with_name(f"{doc['doc_id']}-{slug}.md")
    moves = {old: new for old, new in ((path, target), (card, new_card)) if old != new}
    if any(new.exists() for new in moves.values()):
        raise AgentError('新标题对应的文件已经存在，请换一个标题。', 409)
    old_title, old_source = doc['title'], doc['source']
    doc.update(title=title, source=target.relative_to(root).as_posix())
    card_text = re.sub(r'\A# [^\n]*', lambda _: '# ' + title, card.read_text(), count=1)
    card_text = card_text.replace('- **source**: ' + old_source, '- **source**: ' + doc['source'])
    writes = {path: text, card: card_text}
    # 同步本地正文、卡片、主题与历史日志中的链接；外部快照保持原样。
    files = list((root / 'wiki').rglob('*.md'))
    for directory in ('notes', 'articles'):
        files.extend((root / 'source' / directory).rglob('*.md'))
    for file in files:
        before = writes.get(file, file.read_text())
        after = rename_links(before, file, moves, root)
        if after != before:
            writes[file] = after
    for old, new in moves.items():
        writes[new] = writes.pop(old)
        writes[old] = None
    log_path = root / 'wiki/CHANGELOG.md'
    log = writes.get(log_path, log_path.read_text())
    entry = (f"## {now[:10]} — 网页修改标题\n\n- 修改：[{title}](<cards/{new_card.name}>)（`{doc['doc_id']}`），"
             f"原题为「{old_title}」，按用户输入同步标题、路径和本地链接；正文与卡片的内容核验留待整理，维护基线保持不变。\n\n")
    position = log.find('\n## ')
    position = position + 1 if position >= 0 else len(log)
    writes[log_path] = log[:position] + '\n' + entry + log[position:]
    return writes


def edit_source(root: Path, doc_id: str, payload: dict | None = None) -> dict:
    root = root.resolve()
    with (wiki_write_lock(root) if payload is not None else nullcontext()):
        index_path = root / 'wiki/index.json'
        index = json.loads(index_path.read_text())
        doc = next((doc for doc in index['documents'] if doc['doc_id'] == doc_id), None)
        if doc is None:
            raise AgentError('资料不存在。', 404)
        path, original = editable_source(root, doc)
        text = original.decode('utf-8')
        revision = hashlib.sha256(original).hexdigest()
        prefix, body = split_body(text)
        # 粘贴正文中的同名标题与独立标题字段合并。
        heading = re.match(r'\A\s*# ([^\r\n]+)\r?\n', body)
        if heading and heading[1].strip() == doc['title']:
            body = body[heading.end():].lstrip('\r\n')
        if payload is not None:
            if payload.get('revision') != revision:
                raise AgentError('原文已被其他窗口或本地编辑器修改。请保留当前输入，重新打开原文后合并。', 409)
            body = payload.get('body')
            if not isinstance(body, str):
                raise AgentError('正文必须为文本。')
            title = payload.get('title', doc['title'])
            if not isinstance(title, str) or not title.strip() or len(title.strip()) > 80 or '\n' in title or '\r' in title:
                raise AgentError('标题须为一行，不能为空且最多 80 字。')
            title = title.strip()
            renamed = title != doc['title']
            old_collections = doc.get('collections', [])
            if 'collections' in payload:
                try:
                    new_collections = normalize_collections(payload['collections'])
                except ValueError as error:
                    raise AgentError(str(error)) from None
            else:
                new_collections = old_collections
            collections_changed = new_collections != old_collections
            if renamed:
                if re.search(r'^# ', prefix, re.M):
                    prefix = re.sub(r'^# [^\r\n]*', lambda _: '# ' + title, prefix, count=1, flags=re.M)
                else:
                    prefix += '\n# ' + title + '\n\n'
            text = prefix + body
            if path.read_bytes() != original:
                raise AgentError('原文已变化，请重新打开后合并。', 409)
            content_changed = text.encode('utf-8') != original or renamed
            if content_changed or collections_changed:
                now = datetime.now(timezone.utc).isoformat(timespec='seconds')
                writes = rename_document(root, doc, path, text, title, now) if renamed else ({path: text} if content_changed else {})
                if collections_changed:
                    if new_collections:
                        doc['collections'] = new_collections
                    else:
                        doc.pop('collections', None)
                    cards = find_cards(doc['doc_id'], root)
                    if len(cards) != 1:
                        raise AgentError('卡片缺失或不唯一，请先整理资料。', 409)
                    card = next((p for p in writes if p.parent == root / 'wiki/cards' and p.name.startswith(doc['doc_id'] + '-') and writes[p] is not None), cards[0])
                    card_text = writes[card] if card in writes else card.read_text()
                    writes[card] = sync_card_collections(card_text, new_collections)
                    if not content_changed:
                        log_path = root / 'wiki/CHANGELOG.md'
                        log = writes[log_path] if log_path in writes else log_path.read_text()
                        joined = '、'.join(new_collections) if new_collections else '无'
                        entry = (f"## {now[:10]} — 网页调整资料集\n\n- 调整：[{doc['title']}](<cards/{card.name}>)（`{doc['doc_id']}`），"
                                 f"资料集更新为「{joined}」，保留原内容更新时间。\n\n")
                        position = log.find('\n## ')
                        position = position + 1 if position >= 0 else len(log)
                        writes[log_path] = log[:position] + '\n' + entry + log[position:]
                if content_changed:
                    doc['updated_at'] = now
                writes[index_path] = json.dumps(index, ensure_ascii=False, indent=2) + '\n'
                write_files(writes)
            text = (root / doc['source']).read_bytes().decode('utf-8')
            revision = hashlib.sha256(text.encode('utf-8')).hexdigest()
            _, body = split_body(text)
        return {'title': doc['title'], 'body': body, 'revision': revision, 'text': text, 'source': doc['source'], 'collections': doc.get('collections', [])}
