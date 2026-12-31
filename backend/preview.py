"""从 Markdown 提取列表预览，保留可读文字，不渲染 HTML。"""
import re
from collections.abc import Iterator

from markdown_it import MarkdownIt

_markdown = MarkdownIt("default", {"html": True})


def markdown_lines(text: str) -> Iterator[str]:
    # 先解析块结构再合并行，避免把小标题、表格分隔线或代码围栏拼进摘要。
    for block in _markdown.parse(text):
        if block.type != "inline":
            continue
        parts = []
        for token in block.children:
            if token.type == "text":
                # 与阅读器一致，支持中文标点后紧接正文的加粗标签。
                parts.append(re.sub(r"\*\*([^*\n]+[：，。；！？、）》」』】”’])\*\*(?=\w)", r"\1", token.content))
            elif token.type == "code_inline":
                parts.append(token.content)
            elif token.type in ("softbreak", "hardbreak") or token.tag == "br":
                parts.append("\n")
        for line in "".join(parts).splitlines():
            line = re.sub(r"^\[(?:[ xX]|!\w+)\][+-]?(?:\s+|$)", "", line.strip())
            if line:
                yield " ".join(line.split())
