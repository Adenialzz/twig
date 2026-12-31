"""笔记创建、维护、检索与 HTTP 写入边界，全部使用临时库。"""
import contextlib
import hashlib
import http.client
import io
import json
import tempfile
import threading
import unittest
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from backend import server
from backend.search import SearchIndex
from backend.notes import create_note
from backend.source_editor import edit_source
from scripts import check_maintenance, lint


class NoteTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        (self.root / 'wiki/cards').mkdir(parents=True)
        (self.root / 'wiki/index.json').write_text('{"documents": [], "topics": []}\n')
        (self.root / 'wiki/CHANGELOG.md').write_text('# Wiki 维护日志\n\n说明。\n\n## 旧任务\n\n保留历史。\n')
        self.enterContext(patch.object(server, 'ROOT', self.root))
        for name, value in dict(REPO=self.root, INDEX=self.root/'wiki/index.json',
                                CARDS_DIR=self.root/'wiki/cards', TOPICS_DIR=self.root/'wiki/topics',
                                USER_NOTES_DIR=self.root/'source/notes').items():
            self.enterContext(patch.object(lint, name, value))

    def test_create_search_lint_and_maintenance(self):
        doc = create_note(self.root, {'content': '先记录问题，再寻找分类。', 'collections': ['看山 Agent', 'dots']})
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(lint.main(), 0)
        self.assertEqual(doc['doc_type'], 'user_note')
        self.assertEqual(doc['collections'], ['看山 Agent', 'dots'])
        self.assertTrue(doc['source'].startswith('source/notes/'))
        self.assertEqual(doc['topics'], [])
        edited = edit_source(self.root, doc['doc_id'], {'revision': doc['revision'], 'title': doc['title'], 'body': '\n先记录问题，再寻找分类。\n', 'collections': ['看山 Agent']})
        self.assertEqual(edited['collections'], ['看山 Agent'])
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(lint.main(), 0)
        search = SearchIndex()
        hits = search.search(server.search_data(), '分类', kind='user_note')
        self.addCleanup(search.connection.close)
        self.assertIn(doc['doc_id'], str(hits))
        self.assertEqual(check_maintenance.check(self.root)['pending'], [])
        original = self.root / doc['source']
        original.write_text(original.read_text() + '\n补充新想法。')
        self.assertEqual(check_maintenance.check(self.root)['pending'][0]['status'], 'changed')
        (original.parent/'新想法.md').write_text('未登记')
        self.assertIn('new', [item['status'] for item in check_maintenance.check(self.root)['pending']])
        with contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(lint.main(), 1)
        self.assertIn('user-note-unregistered', output.getvalue())

    def test_same_title_and_summary(self):
        payload = dict(title='一个想法', content='第一段\n\n第二段\n\n> 引用', summary='观点总结。')
        first = create_note(self.root, payload)
        second = create_note(self.root, payload)
        self.assertNotEqual(first['source'], second['source'])
        original = (self.root/first['source']).read_text()
        self.assertIn(payload['content'], original)
        self.assertNotIn('kind:', original)
        self.assertTrue((self.root/second['source']).exists())
        card = next((self.root/'wiki/cards').glob(first['doc_id']+'-*.md')).read_text()
        self.assertIn('观点总结。', card)
        self.assertNotIn('第二段', card)

    def test_creation_retry_keeps_identity_and_original_revision(self):
        payload = dict(draft_id='b53e7d60-03a0-4df4-a5f6-3fa9f78f121a', title='自动保存', content='第一版')
        first = create_note(self.root, payload)
        self.assertEqual(first['revision'], hashlib.sha256((self.root/first['source']).read_bytes()).hexdigest())
        before = {path: path.read_bytes() for path in self.root.rglob('*') if path.is_file()}
        self.assertEqual(create_note(self.root, payload), first)
        self.assertEqual(before, {path: path.read_bytes() for path in self.root.rglob('*') if path.is_file()})
        updated = edit_source(self.root, first['doc_id'], {'title': '已经改名', 'body': '第二版', 'revision': first['revision']})
        retried = create_note(self.root, payload)
        self.assertEqual(retried, first)
        self.assertNotEqual(retried['revision'], updated['revision'])
        self.assertEqual(len(json.loads((self.root/'wiki/index.json').read_text())['documents']), 1)

    def test_creation_receipt_rolls_back_with_failed_write(self):
        payload = dict(draft_id='b53e7d60-03a0-4df4-a5f6-3fa9f78f121a', content='正文')
        replace = Path.replace
        def fail(path, target):
            if target.parent.name == 'note-drafts':
                raise OSError('disk full')
            return replace(path, target)
        with patch.object(Path, 'replace', fail), self.assertRaisesRegex(OSError, 'disk full'):
            create_note(self.root, payload)
        self.assertEqual(json.loads((self.root/'wiki/index.json').read_text())['documents'], [])
        self.assertEqual(list((self.root/'source/notes').iterdir()), [])
        self.assertFalse((self.root/'.agent-wiki/note-drafts'/f"{payload['draft_id']}.json").exists())
        self.assertEqual(create_note(self.root, payload)['doc_type'], 'user_note')

    def test_dot_title_remains_readable(self):
        doc = create_note(self.root, {"title": ".一个想法", "content": "正文"})
        self.assertFalse(Path(doc["source"]).name.startswith("."))
        self.assertTrue((self.root/doc["source"]).exists())

    def test_invalid_input_does_not_write(self):
        before = (self.root/'wiki/index.json').read_bytes()
        for payload in ({'content': ' '}, {'content': []}, {'content': '内容', 'title': 'a\nb'},
                        {'content': '内容', 'draft_id': '../../wiki/index'}, {'content': '内容', 'draft_id': []}):
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                create_note(self.root, payload)
        self.assertEqual((self.root/'wiki/index.json').read_bytes(), before)
        self.assertFalse((self.root/'source').exists())

    def test_write_failure_restores_existing_files(self):
        index = (self.root/'wiki/index.json').read_bytes()
        replace = Path.replace
        def fail(path, target):
            if target.name == 'maintenance.json':
                raise OSError('disk full')
            return replace(path, target)
        with patch.object(Path, 'replace', fail), self.assertRaisesRegex(OSError, 'disk full'):
            create_note(self.root, {'content': '不能留下一半登记'})
        self.assertEqual((self.root/'wiki/index.json').read_bytes(), index)
        self.assertEqual(list((self.root/'wiki/cards').iterdir()), [])
        self.assertEqual(list((self.root/'source/notes').iterdir()), [])

    def test_http_guards_and_busy_agent(self):
        httpd = server.ThreadingHTTPServer(('127.0.0.1', 0), partial(server.Handler, directory=str(self.root)))
        httpd.agent = SimpleNamespace(action_lock=threading.Lock(), active=None)
        worker = threading.Thread(target=httpd.serve_forever, daemon=True)
        worker.start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        def request(headers):
            connection = http.client.HTTPConnection(*httpd.server_address)
            connection.request('POST', '/api/notes', json.dumps({'content': 'HTTP 创建'}), headers)
            response = connection.getresponse()
            status, body = response.status, json.loads(response.read())
            connection.close()
            return status, body
        self.assertEqual(request({})[0], 403)
        headers = {'X-Wiki-Request': 'agent-wiki'}
        self.assertEqual(request({**headers, 'Origin': 'https://other.example'})[0], 403)
        httpd.agent.active = 'running'
        self.assertEqual(request(headers)[0], 409)
        httpd.agent.active = None
        status, doc = request(headers)
        self.assertEqual(status, 201)
        self.assertTrue((self.root/doc['source']).exists())

    def test_pasted_markdown_title_is_not_duplicated(self):
        doc = create_note(self.root, {'title': '一个想法', 'content': '# 一个想法\n\n正文内容'})
        original = (self.root/doc['source']).read_text()
        self.assertEqual(original.count('# 一个想法'), 1)
        card = next((self.root/'wiki/cards').glob(doc['doc_id']+'-*')).read_text()
        self.assertIn('正文预览（待整理）：正文内容', card)

    def test_concurrent_note_writes_preserve_both_index_entries(self):
        import concurrent.futures
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            f1 = pool.submit(create_note, self.root, {'title': '并发一', 'content': '内容一'})
            f2 = pool.submit(create_note, self.root, {'title': '并发二', 'content': '内容二'})
            d1, d2 = f1.result(), f2.result()
        ids = {d['doc_id'] for d in json.loads((self.root / 'wiki/index.json').read_text())['documents']}
        self.assertIn(d1['doc_id'], ids)
        self.assertIn(d2['doc_id'], ids)
