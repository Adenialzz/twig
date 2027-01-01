"""验证译文检查中的公式边界、嵌套引文括号、禁用术语与句末标点规则。"""
import json
import runpy
import tempfile
import unittest
from pathlib import Path

CHECK = runpy.run_path(str(Path(__file__).resolve().parents[1] /
                         '.agents/skills/wiki-translate/scripts/check.py'))
parse = CHECK['parse']
check = CHECK['check']


class TranslationMathTests(unittest.TestCase):
    def test_currency_before_formula(self):
        source = 'Costs $2, independent of the context window up to 1$M$ tokens.'
        translation = '费用为 2 美元，上下文窗口不超过 1 $M$ token。'
        self.assertEqual(parse(source)['math'], ['$M$'])
        self.assertEqual(parse(source)['math'], parse(translation)['math'])
        self.assertIn('independent of the context', parse(source)['plain'])

    def test_two_prices_are_not_math(self):
        self.assertEqual(parse('~$0.003 and ~$0.60 per request.')['math'], [])

    def test_currency_in_extracted_table_text(self):
        source = '$15,000 per year for Cashier to $179,900 per year for Manager.'
        self.assertEqual(parse(source)['math'], [])
        self.assertEqual(parse('$10.36,andtheaverageyearlytake-homeis$21,550.')['math'], [])
        self.assertEqual(parse(r'$1, x, y$ and $1,\alpha$')['math'],
                         [r'$1, x, y$', r'$1,\alpha$'])

    def test_price_per_task_before_formula(self):
        source = r'Costs $2.03 per task — half the cost, and 2.6$\times$ cheaper.'
        self.assertEqual(parse(source)['math'], [r'$\times$'])

    def test_currency_with_magnitude_suffix(self):
        source = 'Warner Bros: -$3.1B (also negative) Now compare: Netflix ($5.4B).'
        self.assertEqual(parse(source)['math'], [])
        self.assertEqual(parse('$3B$ and $2M$')['math'], ['$3B$', '$2M$'])

    def test_math_closing_dollar_before_number_is_preserved(self):
        source = r'Improved $\times$2 over the base model; $\geq$10 of the tasks passed.'
        self.assertEqual(parse(source)['math'], [r'$\times$', r'$\geq$'])

    def test_numeric_math_and_other_delimiters(self):
        formulas = [r'$2$', r'$2 x + y$', r'$2\text{ dollars}$',
                    r'$$2 x$$', r'\(2x\)', r'\[2x\]']
        self.assertEqual(parse(' '.join(formulas))['math'], formulas)
        self.assertNotEqual(parse('$2x$')['math'], parse('$3x$')['math'])

    def test_code_and_escaped_currency(self):
        text = '```\n$x$ costs $2\n```\n' + r'Costs \$2; equation $x$.'
        self.assertEqual(parse(text)['math'], ['$x$'])
        self.assertEqual(parse(text)['code'], ['$x$ costs $2'])

    def test_nested_fence_stays_in_outer_block(self):
        text = '````\nprompt\n```repl\nx = 1\n```\nmore\n````\nprose\n```\ny\n```'
        self.assertEqual(parse(text)['code'], ['prompt\n```repl\nx = 1\n```\nmore', 'y'])
        self.assertEqual(parse(text)['plain'], 'prose')


class TranslationQualityRulesTests(unittest.TestCase):
    def _run_check(self, source: str, translation: str):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / 'source.md').write_text(source, encoding='utf-8')
            (folder / 'translation.zh.md').write_text(translation, encoding='utf-8')
            (folder / 'snapshot.json').write_text(
                json.dumps({'doc_id': 'tst001', 'files': {}}),
                encoding='utf-8',
            )
            return check(folder, registering=True)

    def test_nested_citation_brackets_mismatch_is_error(self):
        src = (
            '# Title\n\n'
            'Methods [[Wang et al., 2023](https://a), [Xu et al., 2024](https://b)] '
            'and [[He et al., 2026](https://c)] work well.\n'
        )
        ok_zh = (
            '# 标题\n\n'
            '相关方法 [[Wang et al., 2023](https://a), [Xu et al., 2024](https://b)] '
            '与 [[He et al., 2026](https://c)] 均表现良好。\n'
        )
        bad_zh = (
            '# 标题\n\n'
            '相关方法 [Wang et al., 2023](https://a), [Xu et al., 2024](https://b)] '
            '与 [[He et al., 2026](https://c) 均表现良好。\n'
        )
        self.assertEqual(self._run_check(src, ok_zh)['errors'], [])
        report = self._run_check(src, bad_zh)
        self.assertTrue(any('嵌套引文' in err for err in report['errors']))

    def test_banned_terms_detected_without_false_positives(self):
        src = '# Title\n\nOn-policy and off-policy RL with actor entropy.\n'
        good_zh = (
            '# 标题\n\n'
            '在策略更新时计算梯度，在策略梯度计算中存在策略提升，使用 on-policy（同策略）与 off-policy（异策略）。\n'
        )
        bad_zh = (
            '# 标题\n\n'
            '在策略蒸馏与离策略训练会影响演员熵，而非政策方法表现较差。\n'
        )
        self.assertEqual(self._run_check(src, good_zh)['warnings'], [])
        warnings = self._run_check(src, bad_zh)['warnings']
        self.assertTrue(any('在策略蒸馏' in w and '离策略' in w and '演员熵' in w and '非政策' in w for w in warnings))

    def test_cjk_trailing_ascii_period_is_warning(self):
        src = '# Title\n\nThis model is publicly available.\n'
        good_zh = '# 标题\n\n该模型已公开发布。\n'
        bad_zh = '# 标题\n\n该模型已公开发布.\n'
        self.assertEqual(self._run_check(src, good_zh)['warnings'], [])
        warnings = self._run_check(src, bad_zh)['warnings']
        self.assertTrue(any('中文句末残留英文句号' in w for w in warnings))
