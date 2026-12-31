"""专题文章的元信息、索引一致性与递归维护生命周期。"""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import yaml

from scripts import lint, check_maintenance, eval_query


class ArticleTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for folder in ('source/articles/agent', 'wiki/cards', 'wiki/topics'):
            (self.root / folder).mkdir(parents=True)
        self.source = 'source/articles/agent/文章.md'
        self.doc = dict(doc_id='dddddd', doc_type='article', title='文章',
                        topics=['agent'], source=self.source, ingested_at='2026-10-08')
        self.meta = dict(title='文章', topics=['agent'], abstract='工具编排文章',
                         create_time='2026-10-08T10:00:00Z', update_time='2026-10-08T11:00:00Z',
                         contributors=['user', 'codex'], status='draft')
        (self.root / 'wiki/index.json').write_text(json.dumps(
            dict(documents=[self.doc], topics=[dict(slug='agent')]), ensure_ascii=False))
        (self.root / 'wiki/cards/dddddd-文章.md').write_text(
            '# 文章\n' + '\n'.join(lint.USER_SECTIONS))
        (self.root / 'wiki/topics/agent.md').write_text('# Agent')
        for name, value in dict(REPO=self.root, INDEX=self.root / 'wiki/index.json',
                                CARDS_DIR=self.root / 'wiki/cards', TOPICS_DIR=self.root / 'wiki/topics',
                                USER_NOTES_DIR=self.root / 'source/notes').items():
            self.enterContext(patch.object(lint, name, value))
        self.enterContext(patch.object(eval_query, 'REPO', self.root))
        self.write_source()

    def write_source(self):
        (self.root / self.source).write_text('---\n' + yaml.safe_dump(self.meta, allow_unicode=True)
                                             + '---\n\n# 文章\n正文')

    def run_lint(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            result = lint.main()
        return result, output.getvalue()

    def test_metadata_and_index_consistency(self):
        self.assertEqual(self.run_lint()[0], 0)
        for field, value, error in [('topics', ['other'], 'article-index-mismatch'),
                                    ('title', '其他', 'article-index-mismatch'),
                                    ('abstract', '', 'article-field'),
                                    ('contributors', [], 'article-field'),
                                    ('status', 'published', 'article-status'),
                                    ('update_time', '2026-10-07T00:00:00Z', 'article-time'),
                                    ('create_time', '2026-10-08', 'article-time')]:
            with self.subTest(field=field):
                original = self.meta[field]
                self.meta[field] = value
                self.write_source()
                self.assertIn(error, self.run_lint()[1])
                self.meta[field] = original
        self.write_source()
        (self.root / self.source).write_text('---\ntitle: [broken\n---\n')
        self.assertIn('article-frontmatter', self.run_lint()[1])

    def test_final_draft_and_legacy_metadata(self):
        self.meta['status'] = 'final'
        self.write_source()
        self.assertEqual(self.run_lint()[0], 0)
        self.meta['status'] = 'agreed'
        self.write_source()
        self.assertIn('article-status', self.run_lint()[1])
        self.meta['status'] = 'draft'
        self.meta['participants'] = self.meta.pop('contributors')
        self.write_source()
        self.assertIn('article-field', self.run_lint()[1])

    def test_maintenance_lifecycle_and_nested_discovery(self):
        self.assertEqual(check_maintenance.check(self.root)['pending'][0]['status'], 'no_baseline')
        state = dict(version=1, documents={'dddddd': dict(
            source_sha256=check_maintenance.source_hash(self.root / self.source), maintained_at='now')},
                     external_resources={})
        (self.root / 'wiki/maintenance.json').write_text(json.dumps(state))
        self.assertEqual(check_maintenance.check(self.root)['pending'], [])
        self.meta['update_time'] = '2026-10-09T00:00:00Z'
        self.write_source()
        self.assertEqual(check_maintenance.check(self.root)['pending'][0]['status'], 'changed')
        extra = self.root / 'source/articles/agent/新文章.md'
        extra.write_text('新文章')
        self.assertIn('article-unregistered', self.run_lint()[1])
        self.assertIn('new', [x['status'] for x in check_maintenance.check(self.root)['pending']])
        (self.root / self.source).unlink()
        self.assertIn('source-missing', self.run_lint()[1])
        self.assertEqual(check_maintenance.check(self.root)['pending'][0]['status'], 'missing')

    def test_regression_requires_article_original(self):
        suite = self.root / 'suite.json'
        suite.write_text(json.dumps(dict(protocol=dict(instruction='query'), cases=[dict(
            id='Q01', category='文章', question='文章是什么', must_include=['边界'], must_not=['已上线'],
            required_source_groups=[['dddddd']], optional_sources=[])])))
        self.assertEqual(len(eval_query.load_suite(suite)['cases']), 1)
        (self.root / self.source).unlink()
        with self.assertRaisesRegex(ValueError, '原文缺失'):
            eval_query.load_suite(suite)
