"""检索规则、排名和索引更新的回归测试。"""

import copy
import http.client
import json
import threading
import unittest
from unittest.mock import patch

from backend import server

from backend.search import SearchIndex, excerpt


def document(doc_id, title, body, **metadata):
    return ({'doc_id': doc_id, 'title': title, 'topics': [], 'doc_type': 'user_note', **metadata},
            '# ' + title + '\n\n## TL;DR\n' + body)


class SearchTests(unittest.TestCase):
    def setUp(self):
        entries = [
            document('title', 'RL 方法', '强化学习和上下文管理。'),
            document('body', '训练方法', 'GRPO 去 critic，使用 RL。', topics=['training']),
            document('noise', '无关资料', 'URL overlay varlen Carlo RLHF PowerLM overlong'),
            document('related', '其他方法', '普通正文。<https://example.com/hiddenaddress>。\n\n## 与其他 doc 的关系\n[RL 方法](https://example.com/secretaddress)'),
            document('maintenance', '维护记录', '正常正文。\n\n## 未涉及 / 何时需回抓\nRL URL maintenanceword'),
        ]
        self.data = {'documents': [d for d, _ in entries],
                     'card_texts': {d['doc_id']: text for d, text in entries},
                     'topics': [{'slug': 'training', 'description': '训练技术：描述'}]}
        self.index = SearchIndex()
        self.addCleanup(lambda: self.index.connection and self.index.connection.close())

    def hits(self, query, **filters):
        return self.index.search(self.data, query, **filters)['results']

    def test_short_english_terms_and_field_weights(self):
        hits = self.hits('rL')
        self.assertEqual([h['doc_id'] for h in hits], ['title', 'body'])
        self.assertEqual(hits[1]['snippet'], 'GRPO 去 critic，使用 RL。')
        a, b = hits[1]['highlights'][0]
        self.assertEqual(hits[1]['snippet'][a:b], 'RL')
        self.assertEqual([h['doc_id'] for h in self.hits('RLHF')], ['noise'])

    def test_chinese_names_filters_and_multiterm_ranking(self):
        self.assertEqual(self.hits('上下文管理')[0]['doc_id'], 'title')
        self.assertEqual(self.hits('训练技术')[0]['doc_id'], 'body')
        self.assertEqual(self.hits('GRPO critic')[0]['doc_id'], 'body')
        self.assertEqual([h['doc_id'] for h in self.hits('RL', topic='training', kind='user_note')], ['body'])
        self.assertEqual(self.hits('RL', kind='resource:paper'), [])

    def test_local_articles_and_external_articles_have_distinct_filters(self):
        self.data['documents'][0]['doc_type'] = 'article'
        self.data['documents'][1].update(doc_type='external_resource', resource_type='article')
        self.assertEqual([h['doc_id'] for h in self.hits('RL', kind='article')], ['title'])
        self.assertEqual([h['doc_id'] for h in self.hits('RL', kind='resource:article')], ['body'])
        self.assertEqual([h['doc_id'] for h in self.hits('RL', kind='external_resource')], ['body'])
        self.data['documents'][1]['resource_type'] = 'paper'
        self.assertEqual(self.hits('RL', kind='resource:article'), [])
        self.assertEqual([h['doc_id'] for h in self.hits('RL', kind='resource:paper')], ['body'])

    def test_markdown_addresses_and_maintenance_are_not_indexed(self):
        self.assertEqual(self.hits('secretaddress'), [])
        self.assertEqual(self.hits('maintenanceword'), [])
        self.assertEqual(self.hits('hiddenaddress'), [])
        self.assertEqual(self.hits('" OR * ()'), [])
        self.assertEqual(self.hits('  '), [])

    def test_rebuild_after_edit_delete_and_metadata_change(self):
        self.hits('RL')
        before = self.index.connection
        self.hits('RL')
        self.assertIs(self.index.connection, before)
        self.data = copy.deepcopy(self.data)
        self.data['card_texts']['noise'] = '## TL;DR\n新增 uniqueword'
        self.assertEqual(self.hits('uniqueword')[0]['doc_id'], 'noise')
        self.data = copy.deepcopy(self.data)
        self.data['documents'] = [d for d in self.data['documents'] if d['doc_id'] != 'noise']
        self.assertEqual(self.hits('uniqueword'), [])
        self.data = copy.deepcopy(self.data)
        self.data['documents'][0]['title'] = 'renamedword'
        self.assertEqual(self.hits('renamedword')[0]['doc_id'], 'title')

    def test_model_version_tokens_are_preserved(self):
        self.data['documents'][0]['title'] = 'Kimi K2.5'
        self.assertEqual([h['doc_id'] for h in self.hits('K2.5')], ['title'])
        self.assertEqual(self.hits('K2'), [])

    def test_collection_search_filter_and_metadata_updates(self):
        self.data['documents'][1]['collections'] = ['Codex', '看山 Agent']
        self.assertEqual([h['doc_id'] for h in self.hits('Codex')], ['body'])
        self.assertEqual([h['doc_id'] for h in self.hits('RL', collection='Codex', topic='training', kind='user_note')], ['body'])
        self.assertEqual([h['doc_id'] for h in self.hits('RL', collection='看山 Agent', topic='training', kind='user_note')], ['body'])
        self.assertEqual(self.hits('RL', collection='dots'), [])
        self.data = copy.deepcopy(self.data)
        self.data['documents'][1]['collections'] = ['dots']
        self.assertEqual(self.hits('Codex'), [])
        self.assertEqual([h['doc_id'] for h in self.hits('dots')], ['body'])

    def test_highlight_offsets_use_utf16_and_merge_chinese_terms(self):
        hit = excerpt(['😀 RL 强化学习'], {'rl', '强化', '学习', '强化学习'})
        self.assertEqual(hit['highlights'], [[3, 5], [6, 10]])

    def test_http_search_endpoint_uses_query_and_filters(self):
        self.data['documents'][0]['collections'] = ['Codex']
        self.data['documents'][1]['collections'] = ['dots', '看山 Agent']
        http_server = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        thread = threading.Thread(target=http_server.serve_forever, daemon=True)
        with patch.object(server, 'search_data', return_value=self.data), patch.object(server, 'SEARCH', self.index):
            thread.start()
            try:
                connection = http.client.HTTPConnection('127.0.0.1', http_server.server_port)
                connection.request('GET', '/api/search?q=RL&topic=training&type=user_note&collection=Codex')
                response = connection.getresponse()
                self.assertEqual(response.status, 200)
                self.assertEqual(json.loads(response.read())['results'], [])
                connection.request('GET', '/api/search?q=RL&topic=training&type=user_note&collection=dots')
                response = connection.getresponse()
                self.assertEqual(response.status, 200)
                payload = json.loads(response.read())
                self.assertEqual([h['doc_id'] for h in payload['results']], ['body'])
                connection.close()
            finally:
                http_server.shutdown()
                http_server.server_close()
                thread.join()

    def test_multiterm_fallback_to_or_after_filters(self):
        self.data = copy.deepcopy(self.data)
        d1, t1 = document('in_topic', '主题内', '仅包含 alpha', topics=['training'])
        d2, t2 = document('out_topic', '主题外', '同时包含 alpha beta', topics=[])
        self.data['documents'].extend([d1, d2])
        self.data['card_texts']['in_topic'] = t1
        self.data['card_texts']['out_topic'] = t2
        self.assertEqual([h['doc_id'] for h in self.hits('alpha beta', topic='training')], ['in_topic'])

    def test_arxiv_source_id_is_indexed_without_url_noise(self):
        self.data = copy.deepcopy(self.data)
        self.data['documents'][0].update(
            doc_type='external_resource',
            resource_type='paper',
            source='https://arxiv.org/html/2611.04916v1',
        )
        self.assertEqual([h['doc_id'] for h in self.hits('2611.04916')], ['title'])
        self.assertEqual([h['doc_id'] for h in self.hits('2611.04916v1')], ['title'])
        self.assertEqual(self.hits('arxiv'), [])
        self.assertEqual(self.hits('https'), [])

    def test_user_content_ranks_above_card_body_and_strips_frontmatter(self):
        self.data = copy.deepcopy(self.data)
        self.data['user_texts'] = {
            'noise': '---\ncreate_time: 2026-12-14T00:00:00+08:00\nfrontmatteronly: yes\n---\n自己写的 RL 思考。',
        }
        hits = self.hits('RL')
        self.assertEqual([h['doc_id'] for h in hits], ['title', 'noise', 'body'])
        self.assertEqual(hits[1]['snippet'], '自己写的 RL 思考。')
        self.assertEqual(self.hits('frontmatteronly'), [])
