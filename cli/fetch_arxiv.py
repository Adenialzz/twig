"""获取 arXiv HTML 并保存可供人工核验的 Markdown 快照。"""
import argparse
import base64
import hashlib
import json
import re
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin, urlsplit

from bs4 import BeautifulSoup
from markdownify import markdownify

from cli.index import ROOT, iter_snapshots, load_index, slugify


PAPER_ID = r'(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?/\d{7})(?:v\d+)?'


def paper_id(value: str) -> str:
    if value.startswith(('http://', 'https://')):
        url = urlsplit(value)
        if url.hostname not in ('arxiv.org', 'www.arxiv.org'):
            raise ValueError('只接受 arxiv.org 的 abs/html URL 或论文编号')
        value = re.sub(r'^/(?:abs|html)/', '', url.path)
    if not re.fullmatch(PAPER_ID, value):
        raise ValueError(f'无效 arXiv 编号：{value}')
    return value


def resolve_version(soup, requested: str, resolved_url: str) -> str:
    candidates = [paper_id(resolved_url)]
    for tag in soup.select('link[rel="canonical"], meta[name="citation_pdf_url"], meta[name="citation_arxiv_id"]'):
        value = tag.get('href') or tag.get('content', '')
        match = re.search(PAPER_ID + r'(?=$|[?#])', value)
        if match:
            candidates.append(match[0])
    base = re.sub(r'v\d+$', '', requested)
    # 正文参考文献也包含 arXiv 编号；只读取文章之外的页面版本标识。
    page_header = ' '.join(str(t) for t in soup.find_all(string=True)
                           if t.find_parent('article') is None)
    candidates += re.findall(r'arXiv:\s*(' + re.escape(base) + r'v\d+)\b', page_header)
    versions = {c for c in candidates if re.search(r'v\d+$', c)}
    if any(re.sub(r'v\d+$', '', c) != base for c in candidates):
        raise ValueError('页面论文编号与请求不一致')
    if len(versions) != 1:
        raise ValueError('无法唯一确认 HTML 的论文版本')
    version = versions.pop()
    if re.search(r'v\d+$', requested) and requested != version:
        raise ValueError('返回的论文版本与请求不一致')
    return version


def convert_html(html: bytes, requested: str, resolved_url: str) -> tuple[str, str, str, dict]:
    soup = BeautifulSoup(html, 'html.parser')
    version = resolve_version(soup, requested, resolved_url)
    article = soup.select_one('article.ltx_document, article')
    if article is None or article.select_one('h1') is None:
        raise ValueError('未找到 arXiv 文章正文与标题，拒绝保存')
    title = article.select_one('h1').get_text(' ', strip=True)
    report = {'headings': [h.get_text(' ', strip=True) for h in article.select('h1,h2,h3,h4,h5,h6')],
              'formulas': len(article.select('math')), 'code_blocks': 0,
              'tables': sum(bool(t.get_text(strip=True) or t.select('img,math,object'))
                            for t in article.select('table:not(.ltx_equation):not(.ltx_eqn_table)')),
              'images': 0, 'warnings': []}
    # 占位符防止 Markdown 转换器改写 LaTeX 和代码内容。
    preserved = {}

    def keep(node, text):
        key = f'ARXIVPRESERVED{len(preserved)}TOKEN'
        preserved[key] = text
        node.replace_with(key)

    for node in article.select('script,style,nav'):
        node.decompose()
    # arXiv 也用内嵌 SVG 绘制包含 HTML 正文的说明框。
    for svg in article.select('svg'):
        content = svg.select('foreignObject')
        if content:
            box = soup.new_tag('div')
            for part in content:
                box.append(part.extract())
            link = soup.new_tag('a', href=resolved_url + '#' + svg.get('id', ''))
            link.string = '原文 SVG 说明框'
            box.append(link)
            svg.replace_with(box)
            report['warnings'].append('内嵌 SVG 说明框提取了 HTML 文字，绘图布局未保留；见原文链接')
    for listing in article.select('.ltx_listing'):
        download = listing.select_one('a[download][href^="data:text/plain;base64,"]')
        if download:
            code = base64.b64decode(download['href'].split(',', 1)[1], validate=True).decode('utf-8')
        elif listing.select_one('pre'):
            code = listing.select_one('pre').get_text()
        else:
            raise ValueError('代码块缺少可保留缩进的源码')
        fence = '`' * max(3, max((len(m[0]) + 1 for m in re.finditer(r'`+', code)), default=3))
        keep(listing, f'\n\n{fence}\n{code.rstrip()}\n{fence}\n\n')
        report['code_blocks'] += 1
    for pre in article.select('pre'):
        code = pre.get_text()
        fence = '`' * max(3, max((len(m[0]) + 1 for m in re.finditer(r'`+', code)), default=3))
        keep(pre, f'\n\n{fence}\n{code.rstrip()}\n{fence}\n\n')
        report['code_blocks'] += 1
    for math in article.select('math'):
        if not math.get('alttext'):
            raise ValueError('公式缺少 LaTeX alttext，拒绝保存不完整快照')
        label = math.get('id', '未标记公式')
        if '\\lstinline' in math['alttext']:
            report['warnings'].append(f'{label}：公式含 listings 排版宏，KaTeX 不支持，需人工转换')
        if 'ltx_math_unparsed' in math.get('class', []):
            report['warnings'].append(f'{label}：arXiv 标记公式未解析，LaTeX alttext 可能丢失推导规则等布局，需对照 MathML 复核')
    for table in article.select('table.ltx_equation, table.ltx_eqn_table'):
        rows = [' '.join(m['alttext'] for m in row.select('math')) for row in table.select('tr')]
        rows = [row for row in rows if row]
        if not rows:
            raise ValueError('公式表格缺少可转换的公式')
        tex = rows[0] if len(rows) == 1 else '\\begin{gathered}\n' + ' \\\\\n'.join(rows) + '\n\\end{gathered}'
        keep(table, '\n\n$$\n' + tex + '\n$$\n\n')
    for math in article.select('math'):
        tex = math['alttext']
        keep(math, '\n\n$$\n' + tex + '\n$$\n\n' if math.get('display') == 'block' else '$' + tex + '$')
    for obj in article.select('object[data]'):
        if obj.get('type', '').startswith('image/'):
            img = soup.new_tag('img', src=obj['data'], alt=obj.get('id', 'figure'))
            obj.replace_with(img)
    if article.select('object,svg,iframe'):
        raise ValueError('存在未支持的嵌入元素（object/svg/iframe），需人工处理')
    for img in article.select('img'):
        src = urljoin(resolved_url, img.get('src', ''))
        if not img.get('src') or urlsplit(src).scheme not in ('http', 'https'):
            raise ValueError('图片缺少可保存的原始 HTTP URL')
        img['src'] = src
        report['images'] += 1
    for a in article.select('a[href]'):
        a['href'] = urljoin(resolved_url, a['href'])
        a.attrs.pop('title', None)
    # 同一横排容器内的纯图片保存在一个 Markdown 段落，供阅读器按组排列。
    for group in article.select('figure .ltx_flex_figure'):
        images = group.select('img')
        if len(images) > 1 and not group.get_text(strip=True):
            row = ' '.join(markdownify(str(img), escape_underscores=False, escape_asterisks=False).strip()
                           for img in images)
            keep(group, '\n\n' + row + '\n\n')
    if report['images']:
        report['warnings'].append('图片仅保留原始 URL，未下载或视觉核验')
    if article.select('td[colspan],td[rowspan],th[colspan],th[rowspan]'):
        report['warnings'].append('表格含合并单元格，Markdown 布局需人工核对')
    report['warnings'].append('转换检查不等于内容核验；公式版式、脚注和表格需人工复核')
    md = markdownify(str(article), heading_style='ATX', escape_underscores=False, escape_asterisks=False)
    for key, text in preserved.items():
        if md.count(key) != 1:
            raise ValueError('转换过程中丢失或重复了公式/代码占位符')
        md = md.replace(key, text)
    return title, version, md.strip() + '\n', report


def snapshot_folder(root: Path, doc_id: str, title: str) -> Path:
    matches = [p.parent for p, meta in iter_snapshots(root) if meta['doc_id'] == doc_id]
    if len(matches) > 1:
        raise ValueError(f'{doc_id} 对应多个快照目录')
    if matches:
        return matches[0]
    slug = slugify(title).strip('.')
    if not slug:
        raise ValueError('论文标题不能生成有效目录名')
    folder = root / slug
    if folder.exists():
        raise ValueError(f'同名目录已存在：{folder}；请人工核对身份')
    return folder


def fetch(source: str, doc_id: str) -> dict:
    requested = paper_id(source)
    index = load_index()
    document = next((d for d in index['documents'] if d['doc_id'] == doc_id), None)
    for d in index['documents']:
        if d['doc_type'] == 'external_resource' and urlsplit(d['source']).hostname in ('arxiv.org', 'www.arxiv.org'):
            if re.sub(r'v\d+$', '', paper_id(d['source'])) == re.sub(r'v\d+$', '', requested) and d['doc_id'] != doc_id:
                raise ValueError(f'该论文已收录为 {d["doc_id"]}，请沿用原 ID')
    if document and (document['doc_type'] != 'external_resource' or
                     re.sub(r'v\d+$', '', paper_id(document['source'])) != re.sub(r'v\d+$', '', requested)):
        raise ValueError('doc_id 已属于其他资料')
    url = 'https://arxiv.org/html/' + requested
    with urllib.request.urlopen(url, timeout=30) as response:
        resolved_url = response.url
        http_status = response.status
        html = response.read()
    title, version, markdown, report = convert_html(html, requested, resolved_url)
    folder = snapshot_folder(ROOT / 'source/external', doc_id, document['title'] if document else title)
    meta_path = folder / 'snapshot.json'
    if meta_path.exists():
        previous = json.loads(meta_path.read_text(encoding='utf-8'))
        if re.sub(r'v\d+$', '', paper_id(previous['source'])) != re.sub(r'v\d+$', '', requested):
            raise ValueError('已有快照属于其他论文')
    raw = markdown.encode('utf-8')
    snapshot = dict(doc_id=doc_id, source=source if source.startswith('http') else url,
                    resolved_url=resolved_url, fetched_at=datetime.now(timezone.utc).isoformat(),
                    status='success', http_status=http_status, version=version,
                    method='arxiv HTML + BeautifulSoup + markdownify', card_reviewed=False,
                    note='；'.join(report['warnings']), conversion_report=report,
                    files={'source.md': {'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw)}})
    # 网络和转换全部成功后才写入；不修改索引、卡片或维护核验基线。
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'source.md').write_bytes(raw)
    meta_path.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return {'path': str(folder), 'title': title, 'version': version, **report}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', help='arXiv abs/html URL 或论文编号')
    parser.add_argument('--doc-id', required=True, help='已分配的 6 位文档 ID；已有论文沿用原 ID')
    args = parser.parse_args()
    if not re.fullmatch(r'[a-z0-9]{6}', args.doc_id):
        parser.error('doc-id 必须为 6 位小写字母或数字')
    print(json.dumps(fetch(args.source, args.doc_id), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
