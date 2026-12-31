import argparse
import hashlib
import json

from markdown_it import MarkdownIt

from cli.index import find_card_path, find_document, find_source


def line_range(value: str) -> tuple[int, int]:
    try:
        start, end = map(int, value.split(':'))
    except ValueError:
        raise argparse.ArgumentTypeError('行段格式为 START:END（含两端）') from None
    if not 1 <= start <= end:
        raise argparse.ArgumentTypeError('行段须满足 1 <= START <= END')
    return start, end


def print_source(document: dict, args: argparse.Namespace) -> None:
    path, snapshot = find_source(document)
    raw = path.read_bytes()
    content = raw.decode('utf-8')
    lines = content.splitlines()
    digest = hashlib.sha256(raw).hexdigest()
    print(f'\n原文：{path}\nSHA256：{digest}\n总行数：{len(lines)}')
    if snapshot:
        keys = ['resolved_url', 'version', 'fetched_at']
        if args.outline or (args.lines is None and args.find is None):
            keys.append('note')
        print(json.dumps({k: snapshot.get(k) for k in keys},
                         ensure_ascii=False, indent=2))
        recorded = snapshot.get('files', {}).get('source.md', {})
        if recorded.get('sha256') != digest or recorded.get('bytes') != len(raw):
            raise SystemExit('快照哈希或字节数与记录不符；停止读取，需核对来源。')
    if args.outline:
        tokens = MarkdownIt().parse(content)
        print('目录（原文行号；不含代码块内伪标题）：')
        for i, token in enumerate(tokens):
            if token.type == 'heading_open':
                print(f'{token.map[0] + 1}: {"#" * int(token.tag[1:])} {tokens[i + 1].content}')
        return
    start, end = args.lines or (1, len(lines))
    end = min(end, len(lines))
    selected = set(range(start, end + 1))
    if args.find is not None:
        hits = [n for n in range(start, end + 1) if args.find.casefold() in lines[n - 1].casefold()]
        selected = {n for hit in hits for n in range(max(start, hit - args.context), min(end, hit + args.context) + 1)}
        print(f'关键词匹配 {len(hits)} 行（仅定位，不代表已核验）')
    ordered = sorted(selected)
    shown = ordered[:args.limit]
    print(f'本次显示 {len(shown)}/{len(ordered)} 个选中行；保留完整行，不删改公式。')
    previous = None
    for n in shown:
        if previous is not None and n != previous + 1:
            print('…（非连续行段）')
        print(f'{n}: {lines[n - 1]}')
        previous = n
    if len(ordered) > len(shown):
        print(f'尚有 {len(ordered) - len(shown)} 个选中行未显示；续读 --source --lines {ordered[len(shown)]}:{end}（连续原文，不附加 --find，以免漏掉跨页上下文）。')
    else:
        print('本次选中行已显示完毕；不表示全文已读或核验完成。')


def cmd_get_doc(args: argparse.Namespace) -> int:
    document = find_document(args.doc_id)
    if document is None:
        raise SystemExit(f"未找到 doc_id={args.doc_id} 的 document")

    reading = args.source or args.outline or args.lines or args.find is not None
    metadata = {k: document[k] for k in ('doc_id', 'title', 'source') if k in document} if reading and not args.card else document
    print(json.dumps(metadata, ensure_ascii=False, indent=2))
    if args.card:
        card_path = find_card_path(args.doc_id)
        print()
        print(card_path.read_text(encoding="utf-8"))
    if reading:
        print_source(document, args)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="get-doc",
        description="根据 doc_id 读取 document",
    )
    parser.add_argument("doc_id", help="Document 的 doc_id")
    parser.add_argument(
        "--card",
        action="store_true",
        help="额外输出对应的 card 内容",
    )
    parser.add_argument('--source', action='store_true', help='原文及来源版本；默认最多显示 80 行')
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument('--outline', action='store_true', help='原文标题目录及行号')
    selection.add_argument('--lines', type=line_range, help='原文行段 START:END（含两端）')
    parser.add_argument('--find', help='原文关键词（字面匹配，忽略大小写）；可用 --lines 限定范围')
    parser.add_argument('--context', type=int, choices=range(0, 101), default=3, metavar='N', help='关键词前后上下文行数，0–100，默认 3')
    parser.add_argument('--limit', type=int, choices=range(1, 1001), default=80, metavar='N', help='最多显示行数，1–1000，默认 80；长行不截断')
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return cmd_get_doc(args)
