"""编辑接口仅使用临时知识库，验证冲突、写入范围和维护基线。"""
import http.client
import json
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from backend import server
from backend.agent import AgentError
from backend.source_editor import edit_source
from backend.notes import create_note
from scripts.check_maintenance import check


class SourceEditorTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        (self.root/'wiki').mkdir()
        (self.root/'wiki/index.json').write_text('{"documents": [], "topics": []}')
        (self.root/'wiki/CHANGELOG.md').write_text('# 日志\n')
        self.doc = create_note(self.root, {'content': '原来的正文'})
        self.path = self.root/self.doc['source']
        self.doc_id = self.doc['doc_id']

    def test_save_preserves_metadata_title_and_pending_baseline(self):
        index_path = self.root/'wiki/index.json'
        baseline = {p: p.read_bytes() for p in (self.root/'wiki').rglob('*') if p.is_file()}
        source = edit_source(self.root, self.doc_id)
        prefix = source['text'][:-len(source['body'])]
        edit_source(self.root, self.doc_id, source)
        self.assertEqual(index_path.read_bytes(), baseline[index_path])
        saved_at = datetime(2030, 1, 1, tzinfo=timezone.utc)
        with patch('backend.source_editor.datetime') as clock:
            clock.now.return_value = saved_at
            result = edit_source(self.root, self.doc_id, {**source, 'body': '\n新的正文\n'})
        self.assertEqual(self.path.read_text(), prefix+'\n新的正文\n')
        self.assertEqual(result['text'], self.path.read_text())
        self.assertNotEqual(result['revision'], source['revision'])
        expected_index = json.loads(baseline.pop(index_path))
        expected_index['documents'][0]['updated_at'] = saved_at.isoformat()
        self.assertEqual(json.loads(index_path.read_text()), expected_index)
        for path, content in baseline.items():
            self.assertEqual(path.read_bytes(), content)
        self.assertEqual(check(self.root)['pending'][0]['status'], 'changed')

    def test_conflict_and_invalid_body_do_not_overwrite(self):
        source = edit_source(self.root, self.doc_id)
        external = source['text'] + '\n外部修改'
        self.path.write_text(external)
        with self.assertRaises(AgentError) as caught:
            edit_source(self.root, self.doc_id, {**source, 'body': '覆盖'})
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(self.path.read_text(), external)
        source = edit_source(self.root, self.doc_id)
        with self.assertRaises(AgentError):
            edit_source(self.root, self.doc_id, {**source, 'body': None})
        self.assertEqual(self.path.read_text(), external)

    def test_clearing_existing_body_preserves_title_identity_and_maintenance(self):
        baseline = {p: p.read_bytes() for p in (self.root/'wiki').rglob('*') if p.is_file()}
        index_path = self.root/'wiki/index.json'
        expected_index = json.loads(baseline.pop(index_path))
        source = edit_source(self.root, self.doc_id)
        prefix = source['text'][:-len(source['body'])]
        result = edit_source(self.root, self.doc_id, {**source, 'body': ''})
        self.assertEqual(self.path.read_text(), prefix)
        self.assertEqual(result['body'], '')
        self.assertEqual(edit_source(self.root, self.doc_id)['body'], '')
        self.assertNotEqual(result['revision'], source['revision'])
        index = json.loads(index_path.read_text())
        index['documents'][0].pop('updated_at')
        expected_index['documents'][0].pop('updated_at')
        self.assertEqual(index, expected_index)
        for path, content in baseline.items():
            self.assertEqual(path.read_bytes(), content)
        self.assertEqual(check(self.root)['pending'][0]['status'], 'changed')

    def test_allowed_types_and_paths(self):
        index_path = self.root/'wiki/index.json'
        index = json.loads(index_path.read_text())
        doc = index['documents'][0]
        for kind in ('external_resource', 'article', 'project_doc'):
            doc['doc_type'] = kind
            index_path.write_text(json.dumps(index))
            with self.assertRaises(AgentError) as caught:
                edit_source(self.root, self.doc_id)
            self.assertEqual(caught.exception.status, 403)
        doc['doc_type'] = 'user_note'
        notes = self.root/'source/notes'
        notes.mkdir(exist_ok=True)
        note = notes/'note.md'
        note.write_text('不含标题的正文')
        doc['source'] = 'source/notes/note.md'
        index_path.write_text(json.dumps(index))
        self.assertEqual(edit_source(self.root, self.doc_id)['body'], '不含标题的正文')
        note.unlink()
        outside = self.root/'outside.md'
        outside.write_text('不允许编辑')
        note.symlink_to(outside)
        with self.assertRaises(AgentError):
            edit_source(self.root, self.doc_id)
        doc['source'] = 'source/notes/../../wiki/index.json'
        index_path.write_text(json.dumps(index))
        with self.assertRaises(AgentError):
            edit_source(self.root, self.doc_id)

    def test_http_guards_and_serialized_saves(self):
        self.enterContext(patch.object(server, 'ROOT', self.root))
        httpd = server.ThreadingHTTPServer(('127.0.0.1', 0), partial(server.Handler, directory=str(self.root)))
        httpd.agent = SimpleNamespace(action_lock=threading.Lock(), active=None)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        def request(method, payload=None, headers=None):
            connection = http.client.HTTPConnection(*httpd.server_address)
            connection.request(method, '/api/source?doc_id='+self.doc_id, json.dumps(payload) if payload else None, headers or {})
            response = connection.getresponse()
            result = response.status, json.loads(response.read())
            connection.close()
            return result
        status, source = request('GET')
        self.assertEqual(status, 200)
        payload = {'doc_id': self.doc_id, 'revision': source['revision'], 'body': '新的正文'}
        self.assertEqual(request('POST', payload)[0], 403)
        headers = {'X-Wiki-Request': 'agent-wiki'}
        self.assertEqual(request('POST', payload, {**headers, 'Origin': 'https://elsewhere.example'})[0], 403)
        httpd.agent.active = 'busy'
        self.assertEqual(request('POST', payload, headers)[0], 409)
        httpd.agent.active = None
        self.assertEqual(request('POST', payload, headers)[0], 200)
        self.assertEqual(request('POST', payload, headers)[0], 409)
        _, source = request('GET')
        status, cleared = request('POST', {'doc_id': self.doc_id, 'revision': source['revision'], 'body': ''}, headers)
        self.assertEqual(status, 200)
        self.assertEqual(cleared['body'], '')

    def test_rename_updates_paths_links_and_preserves_identity(self):
        source = edit_source(self.root, self.doc_id)
        card = next((self.root/'wiki/cards').glob(self.doc_id+'-*'))
        topic = self.root/'wiki/topic.md'
        topic.write_text(f'[卡片](<cards/{card.name}>)\n[正文](<../{self.doc["source"]}#段落>)\n')
        annotation = self.root/'wiki/annotations.json'
        annotation.write_text('{"keep": "doc:'+self.doc_id+':source"}')
        baseline = (self.root/'wiki/maintenance.json').read_bytes()
        result = edit_source(self.root, self.doc_id, {**source, 'title': '新标题 / 带空格', 'body': source['body']})
        index = json.loads((self.root/'wiki/index.json').read_text())['documents'][0]
        self.assertEqual(index['doc_id'], self.doc_id)
        self.assertEqual(index['ingested_at'], self.doc['ingested_at'])
        self.assertEqual(index['title'], '新标题 / 带空格')
        self.assertFalse(self.path.exists())
        self.assertTrue((self.root/index['source']).exists())
        self.assertIn('# 新标题 / 带空格\n', result['text'])
        new_card = next((self.root/'wiki/cards').glob(self.doc_id+'-*'))
        self.assertIn('- **source**: '+index['source'], new_card.read_text())
        self.assertIn(new_card.name, topic.read_text())
        self.assertIn(index['source']+'#段落', topic.read_text())
        self.assertEqual((self.root/'wiki/maintenance.json').read_bytes(), baseline)
        self.assertIn(self.doc_id, annotation.read_text())
        self.assertEqual(check(self.root)['pending'][0]['status'], 'changed')

    def test_rename_rolls_back_on_write_failure(self):
        before = {p: p.read_bytes() for p in self.root.rglob('*') if p.is_file()}
        source = edit_source(self.root, self.doc_id)
        replace = Path.replace
        def fail(path, target):
            if target.name == 'index.json':
                raise OSError('disk full')
            return replace(path, target)
        with patch.object(Path, 'replace', fail), self.assertRaises(OSError):
            edit_source(self.root, self.doc_id, {**source, 'title': '新标题'})
        self.assertEqual({p: p.read_bytes() for p in self.root.rglob('*') if p.is_file()}, before)

    def test_duplicate_pasted_title_is_removed_when_editing(self):
        original = self.path.read_text()
        self.path.write_text(original.replace('原来的正文\n', '原来的正文\n\n# 原来的正文\n\n内容', 1))
        source = edit_source(self.root, self.doc_id)
        self.assertEqual(source['body'], '内容\n原来的正文\n')
        result = edit_source(self.root, self.doc_id, {**source, 'title': '改名'})
        self.assertEqual(result['text'].count('# '), 1)

    def test_title_collision_does_not_modify_files(self):
        source = edit_source(self.root, self.doc_id)
        target = self.path.with_name('冲突-'+self.doc_id+'.md')
        target.write_text('不能覆盖')
        with self.assertRaises(AgentError) as caught:
            edit_source(self.root, self.doc_id, {**source, 'title': '冲突'})
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(self.path.read_text(), source['text'])
        self.assertEqual(target.read_text(), '不能覆盖')

    def test_rename_note_and_references_with_spaces(self):
        index_path = self.root/'wiki/index.json'
        index = json.loads(index_path.read_text())
        doc = index['documents'][0]
        folder = self.root/'source/notes/sub'
        folder.mkdir(parents=True)
        note = folder/'旧.md'
        note.write_text('# 旧\n\n正文\n')
        doc.update(doc_type='user_note', title='旧', source=note.relative_to(self.root).as_posix())
        index_path.write_text(json.dumps(index))
        other = folder/'引用.md'
        other.write_text('[正文](旧.md#section)\n\n[ref]: 旧.md "参考"\n')
        source = edit_source(self.root, self.doc_id)
        result = edit_source(self.root, self.doc_id, {**source, 'title': '新的 名称'})
        self.assertEqual(result['source'], 'source/notes/sub/新的 名称.md')
        self.assertIn('%E6%96%B0%E7%9A%84%20%E5%90%8D%E7%A7%B0.md#section', other.read_text())
        self.assertIn('[ref]: %E6%96%B0%E7%9A%84%20%E5%90%8D%E7%A7%B0.md', other.read_text())
        self.assertFalse(note.exists())

    def test_rename_with_collections_updates_own_card_without_touching_referring_card(self):
        source = edit_source(self.root, self.doc_id)
        old_card = next((self.root / 'wiki/cards').glob(self.doc_id + '-*'))
        other_card = self.root / 'wiki/cards/zzzz99-other.md'
        other_card.write_text(f'# 其他文档\n\n- **type**: user_note\n- **source**: source/notes/other.md\n\n[参考](<{old_card.name}>)\n')
        result = edit_source(self.root, self.doc_id, {**source, 'title': '改名且加资料集', 'collections': ['测试集']})
        self.assertEqual(result['collections'], ['测试集'])
        new_card = next((self.root / 'wiki/cards').glob(self.doc_id + '-*'))
        self.assertIn('- **collections**: [测试集]', new_card.read_text())
        self.assertNotIn('collections', other_card.read_text())
        self.assertIn(new_card.name, other_card.read_text())
