import contextlib
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from cli import index
from cli.get_doc import build_parser, cmd_get_doc


class GetDocTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.enterContext(patch.object(index, 'ROOT', self.root))
        self.enterContext(patch.object(index, 'INDEX_PATH', self.root / 'index.json'))
        self.enterContext(patch.object(index, 'CARDS_DIR', self.root / 'cards'))
        (self.root / 'cards').mkdir()
        self.doc = {'doc_id': 'abc123', 'doc_type': 'user_note', 'source': 'note.md'}
        self.save_doc()
        (self.root / 'cards/abc123-note.md').write_text('# 卡片\n', encoding='utf-8')
        (self.root / 'note.md').write_text('# 标题\n```\n# 伪标题\n```\n二级\n---\n公式 $x_i$\n关键词\n结尾\n', encoding='utf-8')

    def save_doc(self):
        (self.root / 'index.json').write_text(json.dumps({'documents': [self.doc]}), encoding='utf-8')

    def run_cli(self, *args):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            cmd_get_doc(build_parser().parse_args(['abc123', *args]))
        return output.getvalue()

    def test_existing_card_mode(self):
        output = self.run_cli('--card')
        self.assertIn('# 卡片', output)
        self.assertNotIn('原文：', output)

    def test_outline_ignores_fences_and_supports_setext(self):
        output = self.run_cli('--outline')
        self.assertIn('1: # 标题', output)
        self.assertIn('5: ## 二级', output)
        self.assertNotIn('3: # 伪标题', output)

    def test_ranges_and_search_keep_line_numbers(self):
        output = self.run_cli('--lines', '7:9', '--limit', '2')
        self.assertIn('7: 公式 $x_i$', output)
        self.assertIn('续读 --source --lines 9:9', output)
        output = self.run_cli('--find', '关键词', '--context', '1')
        self.assertIn('7: 公式 $x_i$', output)
        self.assertIn('9: 结尾', output)
        self.assertNotIn('1: # 标题', output)
        output = self.run_cli('--find', '关键词', '--context', '1', '--limit', '2')
        self.assertIn('续读 --source --lines 9:9', output)
        self.assertIn('9: 结尾', self.run_cli('--source', '--lines', '9:9'))

    def test_long_line_is_not_modified(self):
        value = '$' + 'x' * 12000 + '$'
        (self.root / 'note.md').write_text(value, encoding='utf-8')
        self.assertIn(value, self.run_cli('--source'))

    def test_external_identity_hash_and_duplicate(self):
        self.doc.update(doc_type='external_resource', source='https://example.org/paper')
        self.save_doc()
        folder = self.root / 'source/external/renamed-title'
        folder.mkdir(parents=True)
        raw = b'# Source\n'
        (folder / 'source.md').write_bytes(raw)
        snapshot = {'doc_id': 'abc123', 'status': 'success', 'version': 'v2',
                    'files': {'source.md': {'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw)}}}
        (folder / 'snapshot.json').write_text(json.dumps(snapshot))
        self.assertIn('v2', self.run_cli('--source'))
        (folder / 'source.md').write_bytes(b'changed')
        with self.assertRaisesRegex(SystemExit, '哈希或字节数'):
            self.run_cli('--source')
        other = folder.parent / 'duplicate'
        other.mkdir()
        (other / 'snapshot.json').write_text(json.dumps(snapshot))
        with self.assertRaisesRegex(SystemExit, '快照数量为 2'):
            self.run_cli('--source')


if __name__ == '__main__':
    unittest.main()
