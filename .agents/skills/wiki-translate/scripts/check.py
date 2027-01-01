"""对照外部快照原文与中文译文的结构，报告缺失、过期和疑似漏翻。

用法：
  uv run python .agents/skills/wiki-translate/scripts/check.py <快照目录>...   # 检查指定译文
  uv run python .agents/skills/wiki-translate/scripts/check.py --all          # 检查全部已有译文
  uv run python .agents/skills/wiki-translate/scripts/check.py --pending      # 列出待翻译或已过期的英文快照
  uv run python .agents/skills/wiki-translate/scripts/check.py --register <快照目录>...  # 检查通过后登记到 snapshot.json
"""
import argparse
import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path

from backend.storage import library_root

ROOT = library_root()
EXTERNAL = ROOT / "source/external"
TRANSLATION = "translation.zh.md"

FENCE = re.compile(r"^(`{3,}|~{3,})")
MATH = re.compile(r"\$\$.+?\$\$|\\\[.+?\\\]|\\\(.+?\\\)|(?<!\\)\$(?![\s$])[^$\n]+?(?<!\s)\$", re.S)
# 金额后接自然语言或另一个金额时，美元符号不是公式起点。
CURRENCY = re.compile(
    r"(?<![\\$])\$\d[\d,]*(?:\.\d+)?"
    r"(?:[BMK]\b(?!\$)|(?=[,;:]? +[A-Za-z]{2,} +[A-Za-z]{2,} +[A-Za-z]{2,}\b"
    r"| +per +[A-Za-z]+\b(?!\$)| +(?:and|or|to) +~?\$\d|,[A-Za-z]{4,}))"
)
MATH_OR_CURRENCY = re.compile(f"(?P<currency>{CURRENCY.pattern})|(?P<math>{MATH.pattern})", re.S)
LINK = re.compile(r"\]\((<[^>]+>|[^)\s]+)")
LINK_ITEM = r"\[[^\[\]\n]+\]\((?:<[^>\n]+>|[^)\s\n]+)\)"
NESTED_CIT = re.compile(rf"\[{LINK_ITEM}(?:[\s,;，；]*{LINK_ITEM})*\]")
NESTED_CIT_OPEN = re.compile(r"\[\[[^\]\n]+\]\(")
NESTED_CIT_CLOSE = re.compile(rf"(?<!\[){LINK_ITEM}\]")
# 命中 glossary.md 明确禁用的译法与典型无上下文机翻词，避开“存在策略”“在策略更新时”等正常中文介词结构。
BANNED_TERMS = re.compile(
    r"离策略|(?:(?<=[（(])|(?<!存))在策略(?:蒸馏|强化学习|RL|学习|采样|数据|轨迹|分布|微调|方法|算法|模型|学生|教师|设置|设定|运行)"
    r"|(?<=[（(])在策略(?=[）)])|非政策|演员熵"
)
CJK_END_ASCII_DOT = re.compile(r"[\u4e00-\u9fff]\.$")
REF_HEADING = re.compile(r"^#{1,6} .*(?:References|Bibliography|参考文献)", re.M | re.I)
CJK = re.compile(r"[一-鿿]")
LATIN = re.compile(r"[A-Za-z]")


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def parse(text):
    """拆出代码块、公式、链接等需原样保留的元素，以及剩余的正文段落。"""
    code, prose_lines, headings, tables = [], [], [], 0
    block, fence = None, None
    for line in text.splitlines():
        if block is not None:
            # 闭合围栏与起始围栏同字符且不短于它，四个反引号内的三个反引号属于代码内容。
            if re.fullmatch(f"{fence[0]}{{{len(fence)},}}", line.strip()):
                code.append("\n".join(block))
                block = None
            else:
                block.append(line)
            continue
        m = FENCE.match(line.strip())
        if m:
            block, fence = [], m.group(1)
            continue
        if re.match(r"#{1,6} ", line):
            headings.append(len(line.split(" ", 1)[0]))
        if line.lstrip().startswith("|"):
            tables += 1
        prose_lines.append(line)
    prose = "\n".join(prose_lines)
    math = [m.group("math") for m in MATH_OR_CURRENCY.finditer(prose) if m.group("math")]
    links = LINK.findall(prose)
    clean_prose = MATH_OR_CURRENCY.sub(lambda m: m.group("currency") or " ", re.sub(r"`[^`\n]+`", " ", prose))
    plain = LINK.sub("](", clean_prose)
    body_clean = REF_HEADING.split(clean_prose)[0]
    nested_citations = len(NESTED_CIT.findall(body_clean))
    stripped_cits = NESTED_CIT.sub(" ", body_clean)
    dangling_cit_open = NESTED_CIT_OPEN.findall(stripped_cits)
    dangling_cit_close = NESTED_CIT_CLOSE.findall(stripped_cits)
    banned_terms = dict(Counter(BANNED_TERMS.findall(body_clean)))
    cjk_ascii_dot = [
        line.strip()[-40:]
        for line in body_clean.splitlines()
        if line.strip() and not line.lstrip().startswith(("|", ">", "#")) and CJK_END_ASCII_DOT.search(line.strip())
    ]
    return {
        "headings": headings, "code": code, "math": math, "links": links,
        "images": prose.count("!["), "table_rows": tables,
        "plain": plain, "inline_code": re.findall(r"`[^`\n]+`", prose),
        "nested_citations": nested_citations,
        "dangling_cit_open": dangling_cit_open,
        "dangling_cit_close": dangling_cit_close,
        "banned_terms": banned_terms,
        "cjk_ascii_dot": cjk_ascii_dot,
    }


def diff(a, b):
    ca, cb = Counter(a), Counter(b)
    return {"missing": sum((ca - cb).values()), "extra": sum((cb - ca).values())}


def check(folder, registering=False):
    src, dst = folder / "source.md", folder / TRANSLATION
    snapshot = json.loads((folder / "snapshot.json").read_text())
    errors, warnings = [], []
    if not dst.exists():
        return {"dir": folder.name, "doc_id": snapshot["doc_id"], "errors": ["译文不存在"], "warnings": []}
    s, t = parse(src.read_text()), parse(dst.read_text())

    if s["headings"] != t["headings"]:
        errors.append(f"标题层级序列不一致：原文 {len(s['headings'])} 个，译文 {len(t['headings'])} 个")
    for key, label in (("code", "代码块"), ("math", "公式"), ("links", "链接 URL"), ("inline_code", "行内代码")):
        d = diff(s[key], t[key])
        if d["missing"] or d["extra"]:
            target = errors if key != "inline_code" else warnings
            target.append(f"{label}与原文不一致：缺 {d['missing']}，多 {d['extra']}")
    for key, label in (("images", "图片"), ("table_rows", "表格行")):
        if s[key] != t[key]:
            errors.append(f"{label}数不一致：原文 {s[key]}，译文 {t[key]}")
    if (
        s["nested_citations"] != t["nested_citations"]
        or (t["dangling_cit_open"] and not s["dangling_cit_open"])
        or (t["dangling_cit_close"] and not s["dangling_cit_close"])
    ):
        errors.append(
            f"嵌套引文 [[...]] 括号配对异常：原文完整 {s['nested_citations']} 处，"
            f"译文完整 {t['nested_citations']} 处"
            f"（未闭合开括号 {len(t['dangling_cit_open'])}，孤立闭括号 {len(t['dangling_cit_close'])}）"
        )

    ratio = len(t["plain"].strip()) / max(len(s["plain"].strip()), 1)
    if ratio < 0.25:
        errors.append(f"译文正文长度仅为原文的 {ratio:.2f}，疑似漏翻或摘要")
    body = REF_HEADING.split(t["plain"])[0]
    untranslated = [p for p in re.split(r"\n\s*\n", body)
                    if len(LATIN.findall(p)) > 200 and not CJK.search(p) and not p.lstrip().startswith(("|", ">"))]
    share = sum(len(p) for p in untranslated) / max(len(body), 1)
    if share > 0.2:
        errors.append(f"参考文献之前的正文中 {share:.0%} 为未翻译英文段落")
    warnings += [f"疑似未翻译段落：{p.strip()[:80]!r}" for p in untranslated]
    if t["banned_terms"]:
        summary = "、".join(f"{term}×{count}" for term, count in sorted(t["banned_terms"].items()))
        warnings.append(f"疑似禁用术语或无上下文机翻词：{summary}")
    if t["cjk_ascii_dot"]:
        warnings.append(f"中文句末残留英文句号（{len(t['cjk_ascii_dot'])} 处）：{t['cjk_ascii_dot'][0]!r}")

    entry = snapshot.get("files", {}).get(TRANSLATION)
    if registering:
        pass
    elif entry is None:
        warnings.append("译文未登记到 snapshot.json")
    else:
        if entry.get("translated_from") != sha256(src):
            errors.append("译文已过期：source.md 在翻译后发生变化")
        if entry.get("sha256") != sha256(dst):
            warnings.append("译文登记后被修改，需重新登记")
    return {"dir": folder.name, "doc_id": snapshot["doc_id"], "length_ratio": round(ratio, 2),
            "errors": errors, "warnings": warnings}


def register(folder):
    path = folder / "snapshot.json"
    snapshot = json.loads(path.read_text())
    dst = folder / TRANSLATION
    snapshot["files"][TRANSLATION] = {
        "sha256": sha256(dst), "bytes": dst.stat().st_size,
        "translated_from": sha256(folder / "source.md"),
    }
    path.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n")


def pending():
    kinds = {d["doc_id"]: d.get("resource_type")
             for d in json.loads((ROOT / "wiki/index.json").read_text())["documents"]}
    rows = []
    for path in sorted(EXTERNAL.glob("*/snapshot.json")):
        snapshot = json.loads(path.read_text())
        src = path.with_name("source.md")
        if snapshot.get("status") != "success" or not src.exists() or kinds.get(snapshot["doc_id"]) in ("git_repo", "docs"):
            continue
        text = src.read_text()
        if len(CJK.findall(text)) >= len(LATIN.findall(text)) * 0.05:
            continue
        entry = snapshot["files"].get(TRANSLATION)
        if entry is None:
            state = "missing"
        elif entry.get("translated_from") != sha256(src):
            state = "stale"
        else:
            continue
        rows.append({"dir": path.parent.name, "doc_id": snapshot["doc_id"], "state": state, "bytes": src.stat().st_size})
    return rows


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dirs", nargs="*", type=Path)
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--pending", action="store_true")
    parser.add_argument("--register", action="store_true")
    args = parser.parse_args()

    if args.pending:
        rows = pending()
        print(json.dumps(rows, ensure_ascii=False, indent=2))
        print(f"待翻译 {len(rows)} 篇，共 {sum(r['bytes'] for r in rows) / 1e6:.2f} MB", file=sys.stderr)
        return

    folders = sorted(p.parent for p in EXTERNAL.glob(f"*/{TRANSLATION}")) if args.all else [d.resolve() for d in args.dirs]
    reports = [check(f, args.register) for f in folders]
    failed = False
    for folder, report in zip(folders, reports):
        if report["errors"]:
            failed = True
        elif args.register:
            register(folder)
            report["registered"] = True
    print(json.dumps(reports, ensure_ascii=False, indent=2))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
