import base64
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from cli import fetch_arxiv as tool


URL = 'https://arxiv.org/html/2609.20807v1'


def page(body, version='2609.20807v1'):
    return (f'<html><link rel="canonical" href="https://arxiv.org/html/{version}">'
            f'<nav>导航</nav><article class="ltx_document"><h1>Paper: title</h1>{body}'
            '</article></html>').encode()


class FetchArxivTests(unittest.TestCase):
    def test_inputs_and_version(self):
        for value in ['2609.20807v1', URL, 'https://arxiv.org/abs/2609.20807v1']:
            self.assertEqual(tool.paper_id(value), '2609.20807v1')
        self.assertEqual(tool.paper_id('https://arxiv.org/abs/hep-th/9901001v2'), 'hep-th/9901001v2')
        for value in ['https://example.com/abs/2609.20807', '../bad']:
            with self.assertRaises(ValueError):
                tool.paper_id(value)
        title, version, _, _ = tool.convert_html(page('<p>引用 arXiv:2501.12948v1</p>'), '2609.20807', 'https://arxiv.org/html/2609.20807')
        self.assertEqual(version, '2609.20807v1')
        with self.assertRaisesRegex(ValueError, '版本'):
            tool.convert_html(page('', '2609.20807v2'), '2609.20807v1', URL)
        with self.assertRaisesRegex(ValueError, '版本'):
            tool.convert_html(page('', '2609.20807'), '2609.20807', 'https://arxiv.org/html/2609.20807')

    def test_math_code_images_and_tables(self):
        code = 'def f():\n    return "x_*"\n'
        encoded = base64.b64encode(code.encode()).decode()
        body = r'<p>Inline <math alttext="x_i * y"></math></p>'
        body += '<table class="ltx_eqn_table"><tr><td><math alttext="a=b"></math></td></tr><tr><td><math alttext="=c"></math></td></tr></table>'
        body += f'<div class="ltx_listing"><div><a download href="data:text/plain;base64,{encoded}">下载</a></div><p>损坏的显示代码</p></div>'
        body += '<object type="image/svg+xml" data="2609.20807v1/plot.svg"></object><img src="/image.png">'
        body += '<table><tr><th>列</th></tr><tr><td>值</td></tr></table><h2>Appendix</h2>'
        _, _, md, report = tool.convert_html(page(body), '2609.20807v1', URL)
        self.assertIn('$x_i * y$', md)
        self.assertIn('\\begin{gathered}\na=b \\\\\n=c', md)
        self.assertIn(code.rstrip(), md)
        self.assertNotIn('损坏', md)
        self.assertNotIn('导航', md)
        self.assertIn('https://arxiv.org/html/2609.20807v1/plot.svg', md)
        self.assertIn('https://arxiv.org/image.png', md)
        self.assertIn('| 值 |', md)
        self.assertEqual((report['formulas'], report['images'], report['code_blocks'], report['tables']), (3, 2, 1, 1))
        self.assertIn('Appendix', report['headings'])

    def test_reject_incomplete_content(self):
        for body in ['<math>x</math>', '<svg/>', '<div class="ltx_listing">bad code</div>']:
            with self.subTest(body=body), self.assertRaises(ValueError):
                tool.convert_html(page(body), '2609.20807v1', URL)
        with self.assertRaises(ValueError):
            tool.convert_html(b'<h1>Access denied</h1>', '2609.20807v1', URL)

    def test_figure_panels_keep_their_row_and_shared_caption(self):
        from markdown_it import MarkdownIt
        body = '<figure><div class="ltx_flex_figure">'
        for label in ['left', 'middle', 'right']:
            body += f'<div class="ltx_flex_cell"><object type="image/svg+xml" data="{label}.svg" id="{label}"></object></div>'
        body += '</div><figcaption>Figure 2: Shared caption.</figcaption></figure><p><img src="separate.svg"></p>'
        _, _, md, report = tool.convert_html(page(body), '2609.20807v1', URL)
        paragraphs = [token for token in MarkdownIt().parse(md) if token.type == 'inline']
        groups = [[child.content for child in token.children if child.type == 'image'] for token in paragraphs]
        self.assertIn(['left', 'middle', 'right'], groups)
        self.assertEqual(report['images'], 4)
        self.assertEqual(md.count('Figure 2: Shared caption.'), 1)
        self.assertIn('https://arxiv.org/html/left.svg', md)

    def test_math_macros_and_unparsed_layout_are_reported(self):
        body = r'<p><math id="inline" alttext="\text{\lstinline{invoke}}"></math></p>'
        body += r'<table class="ltx_equation"><tr><td><math id="rules" class="ltx_math_unparsed" alttext="e\to v"></math></td></tr></table>'
        _, _, md, report = tool.convert_html(page(body), '2609.20807v1', URL)
        self.assertIn(r'$\text{\lstinline{invoke}}$', md)
        self.assertIn('$$\ne\\to v\n$$', md)
        self.assertTrue(any('inline' in w and 'KaTeX 不支持' in w for w in report['warnings']))
        self.assertTrue(any('rules' in w and '布局' in w for w in report['warnings']))

    def test_svg_text_box_preserves_formula_and_reports_layout_loss(self):
        body = '<svg id="notation"><foreignObject><p>Notation <math alttext="s_v"></math></p></foreignObject></svg>'
        _, _, md, report = tool.convert_html(page(body), '2609.20807v1', URL)
        self.assertIn('Notation $s_v$', md)
        self.assertIn(URL + '#notation', md)
        self.assertTrue(any('绘图布局' in warning for warning in report['warnings']))

    def test_fetch_identity_and_failed_refresh_preserves_bytes(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(tool, 'ROOT', Path(tmp)), patch.object(tool, 'load_index', return_value={'documents': []}), patch.object(tool.urllib.request, 'urlopen') as open_url:
            response = open_url.return_value.__enter__.return_value
            response.url = URL
            response.status = 200
            response.read.return_value = page('<p>正文</p>')
            report = tool.fetch(URL, 'abc123')
            folder = Path(report['path'])
            self.assertEqual(folder.name, 'Paper- title')
            before = {p.name: p.read_bytes() for p in folder.iterdir()}
            meta = json.loads(before['snapshot.json'])
            self.assertFalse(meta['card_reviewed'])
            self.assertEqual(meta['files']['source.md']['sha256'], hashlib.sha256(before['source.md']).hexdigest())
            response.read.return_value = page('<math>missing tex</math>')
            with self.assertRaises(ValueError):
                tool.fetch(URL, 'abc123')
            self.assertEqual(before, {p.name: p.read_bytes() for p in folder.iterdir()})
            open_url.side_effect = TimeoutError('network')
            with self.assertRaises(TimeoutError):
                tool.fetch(URL, 'abc123')
            self.assertEqual(before, {p.name: p.read_bytes() for p in folder.iterdir()})
            self.assertEqual(tool.snapshot_folder(folder.parent, 'abc123', 'renamed'), folder)
            with self.assertRaisesRegex(ValueError, '同名'):
                tool.snapshot_folder(folder.parent, 'def456', 'Paper: title')

    def test_existing_paper_requires_original_id(self):
        doc = {'doc_id': 'abc123', 'doc_type': 'external_resource', 'source': URL}
        with patch.object(tool, 'load_index', return_value={'documents': [doc]}), patch.object(tool.urllib.request, 'urlopen') as request:
            with self.assertRaisesRegex(ValueError, '沿用原 ID'):
                tool.fetch('2609.20807', 'def456')
            request.assert_not_called()


if __name__ == '__main__':
    unittest.main()
