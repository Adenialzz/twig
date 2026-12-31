"""卡片全文检索：可重建的内存 FTS5 索引，不写入知识库。"""

import re
import sqlite3
import threading

import jieba
from markdown_it import MarkdownIt

MARKDOWN = MarkdownIt()
ASCII_WORDS = re.compile(r"[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*")
WORDS = re.compile(r"[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*|[\u3400-\u9fff]+")
ARXIV_ID = re.compile(r"arxiv\.org/(?:abs|html|pdf)/(\d{4}\.\d{4,5})(v\d+)?", re.I)


def source_identifiers(source):
    match = ARXIV_ID.search(source or '')
    if not match:
        return []
    base, version = match.groups()
    return [base, base + version] if version else [base]


def tokens(text):
    for match in WORDS.finditer(text):
        word = match.group()
        if '\u3400' <= word[0] <= '\u9fff':
            for term, start, end in jieba.tokenize(word, mode='search'):
                yield term, match.start() + start, match.start() + end
        else:
            yield word.lower(), match.start(), match.end()


def plain(text):
    lines = []
    for token in MARKDOWN.parse(text):
        if token.type == 'inline':
            lines.append(''.join('\n' if child.type in ('softbreak', 'hardbreak') else child.content
                                for child in token.children
                                if child.type in ('text', 'code_inline', 'softbreak', 'hardbreak')))
        elif token.type in ('fence', 'code_block'):
            lines.append(token.content)
    return re.sub(r'https?://[^\s<>]+', '', '\n'.join(lines))


def card_body(text):
    body = []
    for section in re.split(r'^##\s+', text, flags=re.M)[1:]:
        heading, _, content = section.partition('\n')
        if heading.startswith(('未涉及', '体裁', '元信息', '与其他', '关联')):
            continue
        body.append(plain(content))
    return '\n'.join(body)


def user_body(text):
    return plain(re.sub(r'\A---\r?\n.*?\r?\n---\r?\n', '', text, flags=re.S)) if text else ''


def excerpt(fields, terms):
    # 优先展示覆盖查询词最多的行，随后按字段优先级选择。
    ascii_terms = {t for t in terms if t and not ('\u3400' <= t[0] <= '\u9fff')}
    cjk_terms = sorted((t for t in terms if t and '\u3400' <= t[0] <= '\u9fff'), key=len, reverse=True)
    cjk_re = re.compile('|'.join(re.escape(t) for t in cjk_terms)) if cjk_terms else None
    candidates = []
    for text in fields:
        if not text:
            continue
        for line in text.splitlines():
            matches = []
            if ascii_terms:
                for m in ASCII_WORDS.finditer(line):
                    low = m.group().lower()
                    if low in ascii_terms:
                        matches.append((low, m.start(), m.end()))
            if cjk_re:
                for m in cjk_re.finditer(line):
                    matches.append((m.group(), m.start(), m.end()))
            if matches:
                matches.sort(key=lambda item: item[1])
                candidates.append((len({term for term, _, _ in matches}), line, matches))
    if not candidates:
        return {'snippet': '', 'highlights': []}
    _, line, matches = max(candidates, key=lambda item: item[0])
    start = max(0, matches[0][1] - 65)
    end = min(len(line), start + 240)
    prefix = '…' if start else ''
    snippet = prefix + line[start:end] + ('…' if end < len(line) else '')
    ranges = sorted(set((max(a, start)-start+len(prefix), min(b, end)-start+len(prefix))
                        for _, a, b in matches if a < end and b > start))
    merged = []
    for a, b in ranges:
        if merged and a <= merged[-1][1]:
            merged[-1][1] = max(b, merged[-1][1])
        else:
            merged.append([a, b])
    # 浏览器字符串使用 UTF-16 下标。
    utf16 = lambda pos: len(snippet[:pos].encode('utf-16-le')) // 2
    return {'snippet': snippet, 'highlights': [[utf16(a), utf16(b)] for a, b in merged]}


class SearchIndex:
    def __init__(self):
        self.lock = threading.Lock()
        self.data = None
        self.connection = None
        self.records = {}
        self.signatures = {}
        self.doc_rowids = {}
        self.next_rowid = 1

    def _sync_locked(self, data):
        if data is self.data and self.connection is not None:
            return
        if self.connection is None:
            self.connection = sqlite3.connect(':memory:', check_same_thread=False)
            self.connection.execute(
                "CREATE VIRTUAL TABLE search USING fts5(title, metadata, user_content, body, tokenize=\"unicode61 tokenchars '._-'\")"
            )
            self.records = {}
            self.signatures = {}
            self.doc_rowids = {}
            self.next_rowid = 1
        topics = {t['slug']: re.split(r'[：:]', t['description'])[0] for t in data['topics']}
        card_texts = data['card_texts']
        user_texts = data.get('user_texts', {})
        seen = set()
        for doc in data['documents']:
            doc_id = doc['doc_id']
            seen.add(doc_id)
            card_text = card_texts.get(doc_id, '')
            user_text = user_texts.get(doc_id, '')
            metadata = ' '.join([*doc.get('collections', []),
                                 *[topics.get(t, t) for t in doc['topics']],
                                 *source_identifiers(doc.get('source'))])
            sig = (doc['title'], metadata, user_text, card_text)
            rowid = self.doc_rowids.get(doc_id)
            if rowid is not None and self.signatures.get(doc_id) == sig:
                self.records[rowid] = (doc, self.records[rowid][1])
                continue
            fields = [doc['title'], metadata, user_body(user_text), card_body(card_text)]
            if rowid is None:
                rowid = self.next_rowid
                self.next_rowid += 1
                self.doc_rowids[doc_id] = rowid
            else:
                self.connection.execute('DELETE FROM search WHERE rowid = ?', (rowid,))
            self.connection.execute(
                'INSERT INTO search(rowid,title,metadata,user_content,body) VALUES (?,?,?,?,?)',
                [rowid, *[' '.join(term for term, _, _ in tokens(text)) for text in fields]],
            )
            self.signatures[doc_id] = sig
            self.records[rowid] = (doc, fields)
        for removed in set(self.doc_rowids) - seen:
            rowid = self.doc_rowids.pop(removed)
            self.signatures.pop(removed, None)
            self.records.pop(rowid, None)
            self.connection.execute('DELETE FROM search WHERE rowid = ?', (rowid,))
        self.data = data

    def warm(self, data):
        with self.lock:
            self._sync_locked(data)

    def search(self, data, query, topic='', kind='', collection=''):
        clauses = []
        terms = []
        for part in query.split():
            part_terms = list(dict.fromkeys(term for term, _, _ in tokens(part)))
            if part_terms:
                clauses.append(part_terms)
                terms.extend(part_terms)
        terms = list(dict.fromkeys(terms))
        if not terms:
            return {'results': []}
        or_expr = ' OR '.join('"' + term + '"' for term in terms)
        if len(clauses) > 1:
            and_expr = ' AND '.join('(' + ' OR '.join('"' + term + '"' for term in group) + ')' for group in clauses)
        else:
            and_expr = or_expr
        def matches_filters(doc):
            if topic and topic not in doc['topics']:
                return False
            if kind and (
                (doc['doc_type'] != 'external_resource' or doc.get('resource_type') != kind[9:])
                if kind.startswith('resource:') else doc['doc_type'] != kind
            ):
                return False
            if collection and collection not in doc.get('collections', []):
                return False
            return True

        with self.lock:
            self._sync_locked(data)
            rows = self.connection.execute(
                'SELECT rowid, bm25(search,5,2,1.5,1) FROM search WHERE search MATCH ? ORDER BY 2,rowid',
                (and_expr,),
            ).fetchall()
            matched = [(score, self.records[rowid]) for rowid, score in rows
                       if rowid in self.records and matches_filters(self.records[rowid][0])]
            if not matched and and_expr != or_expr:
                rows = self.connection.execute(
                    'SELECT rowid, bm25(search,5,2,1.5,1) FROM search WHERE search MATCH ? ORDER BY 2,rowid',
                    (or_expr,),
                ).fetchall()
                matched = [(score, self.records[rowid]) for rowid, score in rows
                           if rowid in self.records and matches_filters(self.records[rowid][0])]
        term_set = set(terms)
        return {'results': [{'doc_id': doc['doc_id'], 'score': -score, **excerpt(fields, term_set)}
                            for score, (doc, fields) in matched]}
