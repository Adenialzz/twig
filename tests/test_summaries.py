"""总结只在临时知识库中测试。"""
import http.client
import json
import os
import tempfile
import threading
import unittest
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from backend import server
from backend.agent import AgentError
from backend.summaries import summary, recent_summaries


class SummaryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / 'wiki').mkdir()
        self.index = self.root / 'wiki/index.json'
        self.index.write_text(json.dumps({'documents': [{'doc_id': 'abc', 'title': '原题'}]}))

    def test_save_updates_document_time_and_preserves_conflict_and_rename_behavior(self):
        original = summary(self.root, 'abc')
        saved = summary(self.root, 'abc', {**original, 'body': '# 我的理解\n\n中文 **总结**'})
        updated_at = saved.pop('updated_at')
        self.assertEqual(json.loads(self.index.read_text())['documents'],
                         [{'doc_id': 'abc', 'title': '原题', 'updated_at': updated_at}])
        self.assertEqual(summary(self.root, 'abc'), saved)
        self.assertEqual(summary(self.root, 'abc', saved), saved)
        self.assertEqual(json.loads(self.index.read_text())['documents'][0]['updated_at'], updated_at)
        with self.assertRaises(AgentError) as error:
            summary(self.root, 'abc', {**original, 'body': '旧标签页'})
        self.assertEqual(error.exception.status, 409)
        self.assertEqual(summary(self.root, 'abc'), saved)
        self.index.write_text(json.dumps({'documents': [{'doc_id': 'abc', 'title': '新题'}]}))
        self.assertEqual(summary(self.root, 'abc'), saved)
        cleared = summary(self.root, 'abc', {**saved, 'body': ''})
        self.assertEqual(cleared['body'], '')
        self.assertEqual(json.loads(self.index.read_text())['documents'][0]['updated_at'], cleared['updated_at'])

    def test_invalid_document_and_symlink(self):
        for doc_id in ('../abc', None, 'missing'):
            with self.assertRaises(AgentError):
                summary(self.root, doc_id)
        directory = self.root / 'wiki/summaries'
        directory.mkdir()
        (directory / 'abc.md').symlink_to(self.index)
        with self.assertRaises(AgentError):
            summary(self.root, 'abc')

    def test_recent_summaries_use_file_times_and_skip_empty_removed_and_symlinks(self):
        directory = self.root / 'wiki/summaries'
        directory.mkdir()
        self.index.write_text(json.dumps({'documents': [{'doc_id': key} for key in ('abc', 'new', 'empty', 'link')]}))
        for key, body in [('abc', '旧总结'), ('new', '新总结' * 200), ('empty', '  \n'), ('removed', '已移除')]:
            (directory / f'{key}.md').write_text(body)
        (directory / 'link.md').symlink_to(self.index)
        os.utime(directory / 'abc.md', (1000, 1000))
        os.utime(directory / 'new.md', (2000, 2000))
        before = self.index.read_bytes()
        items = recent_summaries(self.root)
        self.assertEqual([item['doc_id'] for item in items], ['new', 'abc'])
        self.assertEqual(len(items[0]['excerpt']), 300)
        self.assertEqual(items[1]['updated_at'], '1970-01-01T00:16:40+00:00')
        self.assertEqual(self.index.read_bytes(), before)

    def test_http_guards_and_storage(self):
        self.enterContext(patch.object(server, 'ROOT', self.root))
        web = server.ThreadingHTTPServer(('127.0.0.1', 0), partial(server.Handler, directory=str(self.root)))
        web.agent = SimpleNamespace(action_lock=threading.Lock(), active=False)
        threading.Thread(target=web.serve_forever, daemon=True).start()
        self.addCleanup(web.server_close)
        self.addCleanup(web.shutdown)

        def request(method, path='/api/summary', data=None, headers=None):
            conn = http.client.HTTPConnection('127.0.0.1', web.server_port)
            conn.request(method, path, json.dumps(data) if data else None, headers or {})
            response = conn.getresponse()
            result = response.status, response.read()
            conn.close()
            return result

        original = json.loads(request('GET', '/api/summary?doc_id=abc')[1])
        payload = {**original, 'doc_id': 'abc', 'body': '总结'}
        headers = {'X-Wiki-Request': 'agent-wiki'}
        self.assertEqual(request('POST', data=payload)[0], 403)
        self.assertEqual(request('POST', data=payload, headers={**headers, 'Origin': 'https://evil.example'})[0], 403)
        web.agent.active = True
        self.assertEqual(request('POST', data=payload, headers=headers)[0], 409)
        web.agent.active = False
        self.assertEqual(request('POST', data=payload, headers=headers)[0], 200)
        self.assertEqual(request('POST', data=payload, headers=headers)[0], 409)
        status, recent = request('GET', '/api/summaries/recent')
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(recent)[0]['excerpt'], '总结')
        for method in ('GET', 'HEAD'):
            self.assertEqual(request(method, '/wiki/summaries/abc.md')[0], 404)
