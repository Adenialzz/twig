"""将知乎正文 HTML 或raw_html 格式的 JSON 转为 Markdown；不访问网络。"""
import argparse
import json
import re
from pathlib import Path
from urllib.parse import parse_qs, urljoin, urlsplit

from bs4 import BeautifulSoup
from markdownify import markdownify


def convert_html(html: str, title: str = '', source: str = 'https://www.zhihu.com/') -> tuple[str, dict]:
    soup = BeautifulSoup(html, 'html.parser')
    for node in soup.select('script,style,nav'):
        node.decompose()
    report = {'formulas': 0, 'block_formulas': 0, 'images': 0,
              'code_blocks': 0, 'tables': len(soup.select('table')),
              'unwrapped_links': 0, 'warnings': []}
    preserved = {}

    def keep(node, text):
        key = f'ZHIHUPRESERVED{len(preserved)}TOKEN'
        if key in html:
            raise ValueError('原文与转换占位符冲突')
        preserved[key] = text
        node.replace_with(key)

    for pre in soup.select('pre'):
        for br in pre.select('br'):
            br.replace_with('\n')
        code = pre.get_text()
        code_node = pre.select_one('code')
        language = next((c.removeprefix('language-') for c in code_node.get('class', [])
                         if re.fullmatch(r'language-[\w+-]+', c)), '') if code_node else ''
        fence = '`' * max(3, max((len(m[0]) + 1 for m in re.finditer(r'`+', code)), default=3))
        keep(pre, f'\n\n{fence}{language}\n{code.rstrip(chr(10))}\n{fence}\n\n')
        report['code_blocks'] += 1
    for img in soup.select('img'):
        src = img.get('data-original') or img.get('data-actualsrc') or img.get('src', '')
        parsed = urlsplit(urljoin(source, src))
        if parsed.path == '/equation' or img.has_attr('eeimg'):
            tex = parse_qs(parsed.query).get('tex', [''])[0].strip()
            if not tex:
                raise ValueError('公式图片缺少非空 tex 参数，拒绝丢失公式的转换')
            mode = img.get('eeimg')
            if mode not in ('1', '2'):
                report['warnings'].append('公式缺少明确 eeimg=1/2 标记，结合内容与段落判断布局，请核对')
            paragraph = img.find_parent('p')
            standalone = (paragraph is not None and not paragraph.get_text(strip=True)
                          and paragraph.select('img') == [img]
                          and not paragraph.select('iframe,video,audio,object,svg,math,hr'))
            block = (mode == '2' or bool(re.search(r'(?<!\\)\\tag\b|\\\\', tex))
                     or standalone)
            if block and mode == '1':
                report['warnings'].append('eeimg=1 的公式因含 \\tag、LaTeX 换行或独占段落改为独立公式，请核对')
            if img.find_parent('table') is not None:
                report['warnings'].append('含公式的表格需核对 Markdown 分隔符与公式版式')
            keep(img, '\n\n$$\n' + tex + '\n$$\n\n' if block else '$' + tex + '$')
            report['formulas'] += 1
            report['block_formulas'] += int(block)
        else:
            if not src or parsed.scheme not in ('http', 'https'):
                raise ValueError('普通图片缺少可保存的 HTTP URL')
            img['src'] = urljoin(source, src)
            report['images'] += 1
    for a in soup.select('a[href]'):
        href = urljoin(source, a['href'])
        parsed = urlsplit(href)
        if parsed.hostname == 'link.zhihu.com':
            target = parse_qs(parsed.query).get('target', [''])[0]
            if not target:
                raise ValueError('知乎跳转链接缺少 target')
            href = target
            report['unwrapped_links'] += 1
        if urlsplit(href).scheme not in ('http', 'https', 'mailto'):
            raise ValueError(f'不支持的链接协议：{urlsplit(href).scheme}')
        a['href'] = href
    if soup.select('iframe,video,audio,object,svg,math'):
        raise ValueError('存在未支持的嵌入内容，需人工处理后再转换')
    if soup.select('td[colspan],td[rowspan],th[colspan],th[rowspan]'):
        report['warnings'].append('表格含合并单元格，Markdown 布局需人工核对')
    if report['images']:
        report['warnings'].append('图片仅保留链接，未下载或视觉核验')
    md = markdownify(str(soup), heading_style='ATX', escape_underscores=False, escape_asterisks=False)
    md = re.sub(r'\n{3,}', '\n\n', md).strip()
    for key, text in preserved.items():
        if md.count(key) != 1:
            raise ValueError('转换过程中丢失或重复了公式/代码占位符')
        md = md.replace(key, text)
    if not md.strip():
        raise ValueError('正文为空，拒绝生成只有标题的 Markdown')
    if title:
        heading = soup.select_one('h1')
        if heading is None or heading.get_text(' ', strip=True) != title.strip():
            md = '# ' + title.strip() + '\n\n' + md
    report['warnings'] = list(dict.fromkeys(report['warnings']))
    return md.strip() + '\n', report


def convert_file(input_path: Path, output_path: Path) -> dict:
    if input_path.resolve() == output_path.resolve():
        raise ValueError('输入和输出不能是同一文件')
    raw = input_path.read_text(encoding='utf-8')
    title, source = '', 'https://www.zhihu.com/'
    if raw.lstrip().startswith('{'):
        payload = json.loads(raw)
        if payload['return_format'] != 'raw_html':
            raise ValueError('需要 return_format 为 raw_html 的 JSON，clean_text 已丢失公式等结构')
        raw, title, source = payload['content'], payload.get('title', ''), payload['url']
    md, report = convert_html(raw, title, source)
    # 完成转换后才写入，解析或转换失败保留已有输出。
    output_path.write_text(md, encoding='utf-8')
    return {'output': str(output_path), **report}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path, help='UTF-8 正文 HTML 或 raw_html 格式的 JSON 文件')
    parser.add_argument('--output', required=True, type=Path, help='输出 Markdown 文件')
    args = parser.parse_args()
    print(json.dumps(convert_file(args.input, args.output), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
