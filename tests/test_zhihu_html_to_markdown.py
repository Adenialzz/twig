import json
import tempfile
import unittest
from pathlib import Path
from urllib.parse import quote

from cli.zhihu_html_to_markdown import convert_html, convert_file


class ZhihuMarkdownTests(unittest.TestCase):
    def test_equations_preserve_tex_and_display_mode(self):
        tex = r'\begin{aligned}x_i&=a+b\\y&=c\end{aligned}'
        html = f'<p>inline <img eeimg="1" src="/equation?tex=x%2By" alt="wrong"></p><p><img eeimg="2" src="/equation?tex={quote(tex)}"></p>'
        md, report = convert_html(html)
        self.assertIn('$x+y$', md)
        self.assertIn('$$\n' + tex + '\n$$', md)
        self.assertNotIn('wrong', md)
        self.assertEqual((report['formulas'], report['block_formulas'], report['images']), (2, 1, 0))

    def test_structure_images_and_redirect(self):
        html = '<h2>段落</h2><ul><li>第一项</li></ul><table><tr><th>列</th></tr><tr><td>值</td></tr></table>'
        html += '<img src="data:placeholder" data-original="//pic1.zhimg.com/a.png" alt="图">'
        html += '<a href="https://link.zhihu.com/?target=https%3A%2F%2Fexample.com%2Fp%3Fx%3D1%26y%3D2">链接</a><script>bad()</script>'
        md, report = convert_html(html)
        self.assertIn('## 段落', md)
        self.assertIn('* 第一项', md)
        self.assertIn('| 值 |', md)
        self.assertIn('![图](https://pic1.zhimg.com/a.png)', md)
        self.assertIn('(https://example.com/p?x=1&y=2)', md)
        self.assertNotIn('bad()', md)
        self.assertEqual((report['images'], report['tables'], report['unwrapped_links']), (1, 1, 1))

    def test_code_keeps_indentation_blank_lines_and_fences(self):
        code = 'def f():\n    x = "```"\n\n\n    return x &amp; 1\n'
        md, report = convert_html('<pre><code>' + code + '</code></pre><p><code>x_i</code></p>')
        self.assertIn('````\ndef f():\n    x = "```"\n\n\n    return x & 1\n````', md)
        self.assertIn('`x_i`', md)
        self.assertEqual(report['code_blocks'], 1)

    def test_json_and_raw_html(self):
        with tempfile.TemporaryDirectory() as tmp:
            src, out = Path(tmp)/'input.json', Path(tmp)/'out.md'
            src.write_text(json.dumps({'return_format':'raw_html', 'url':'https://zhuanlan.zhihu.com/p/123', 'title':'标题', 'content':'<p>正文</p>'}))
            convert_file(src, out)
            self.assertEqual(out.read_text(), '# 标题\n\n正文\n')
            src.write_text('<h1>标题</h1><p>正文</p>')
            convert_file(src, out)
            self.assertEqual(out.read_text(), '# 标题\n\n正文\n')
            md, _ = convert_html('<h1>标题</h1><p>正文</p>', title='标题')
            self.assertEqual(md.count('# 标题'), 1)

    def test_failure_preserves_existing_output_and_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            src, out = Path(tmp)/'in', Path(tmp)/'out.md'
            out.write_text('existing')
            for raw in ['<img eeimg="2" src="/equation">', '<script>bad()</script>', '<iframe src="https://example.com"></iframe>', json.dumps({'return_format':'clean_text','content':'text'})]:
                src.write_text(raw)
                with self.subTest(raw=raw), self.assertRaises(ValueError):
                    convert_file(src, out)
                self.assertEqual(out.read_text(), 'existing')
            src.write_text('<p>source</p>')
            with self.assertRaises(ValueError):
                convert_file(src, src)
            self.assertEqual(src.read_text(), '<p>source</p>')

    def test_reports_uncertain_formula_layout(self):
        _, report = convert_html('<img src="/equation?tex=x">')
        self.assertTrue(any('eeimg' in w for w in report['warnings']))

    def test_inline_padding_and_standalone_formula(self):
        img = '<img eeimg="1" src="/equation?tex=%20x_i%20">'
        md, report = convert_html(f'<p>变量 {img} 仍在句中</p><p><span>{img}</span></p>')
        self.assertIn('变量 $x_i$ 仍在句中', md)
        self.assertIn('$$\nx_i\n$$', md)
        self.assertEqual(report['block_formulas'], 1)
        self.assertTrue(any('eeimg=1' in w for w in report['warnings']))
        md, report = convert_html(f'<p>{img}<img src="https://example.com/a.png"></p>')
        self.assertEqual(report['block_formulas'], 0)

    def test_tag_requires_display_even_in_text_paragraph(self):
        tex = r'x = y \tag{1}'
        md, report = convert_html(f'<p>公式：<img eeimg="1" src="/equation?tex={quote(tex)}">解释</p>')
        self.assertIn('$$\n' + tex + '\n$$', md)
        self.assertEqual(report['block_formulas'], 1)
        self.assertIn('解释', md)

    def test_code_language_preserved(self):
        md, _ = convert_html('<pre><code class="highlight language-python"><span>def f():</span>\n    return 1</code></pre>')
        self.assertIn('```python\ndef f():\n    return 1\n```', md)

    def test_latex_line_break_does_not_escape_closing_inline_delimiter(self):
        tex = 'x=y ' + '\\\\'
        md, report = convert_html(f'<p>公式<img eeimg="1" src="/equation?tex={quote(tex)}">其中<img eeimg="1" src="/equation?tex=x">是变量</p>')
        self.assertIn('$$\n' + tex + '\n$$', md)
        self.assertIn('其中$x$是变量', md)
        self.assertEqual(report['block_formulas'], 1)

    def test_table_formula_warning_is_local(self):
        img = '<img eeimg="1" src="/equation?tex=x">'
        table = '<table><tr><th>列</th></tr><tr><td>值</td></tr></table>'
        _, report = convert_html('<p>变量'+img+'</p>'+table)
        self.assertFalse(any('含公式的表格' in w for w in report['warnings']))
        _, report = convert_html(table.replace('值',img))
        self.assertTrue(any('含公式的表格' in w for w in report['warnings']))


if __name__ == '__main__':
    unittest.main()
