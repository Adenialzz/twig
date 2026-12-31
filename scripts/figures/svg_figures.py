"""SVG 正文配图的公共排版工具：KaTeX 字体子集嵌入、行内公式排版与基础图元。

各篇的 scripts/<doc_id>_figures.py 导入本模块，调用 svg(path, ...) 写出图片。
"""
import base64
import io
import logging
import math
import re
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

from backend.storage import PROJECT, library_root

ROOT = library_root()
KATEX = PROJECT / "web/node_modules/katex/dist/fonts"
INK, INK2, MUTED, GRID, SURF = '#1f2328', '#57606a', '#8b949e', '#e6e8eb', '#ffffff'
FONT = '-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Noto Sans CJK SC","Microsoft YaHei","WenQuanYi Micro Hei","WenQuanYi Zen Hei",sans-serif'
MONO = 'ui-monospace,Menlo,Consolas,monospace'
MATH_FONTS = {'mi': 'KaTeX_Math-Italic', 'mn': 'KaTeX_Main-Regular', 'mc': 'KaTeX_Caligraphic-Regular',
              'mb': 'KaTeX_Math-BoldItalic'}
USED = {c: set() for c in MATH_FONTS}  # 当前这张图用到的公式字形
logging.getLogger('fontTools').setLevel(logging.ERROR)  # KaTeX 字体的时间戳字段会触发无害警告


def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def font_face(cls):
    font = TTFont(KATEX / f'{MATH_FONTS[cls]}.ttf', recalcTimestamp=False)
    missing = USED[cls] - set(chr(c) for c in font.getBestCmap())
    assert not missing, f'{MATH_FONTS[cls]} 缺少字形：{missing}'
    sub = subset.Subsetter(subset.Options(flavor='woff2'))
    sub.populate(text=''.join(sorted(USED[cls])))
    sub.subset(font)
    font.flavor = 'woff2'
    buf = io.BytesIO()
    font.save(buf)
    data = base64.b64encode(buf.getvalue()).decode()
    return f'@font-face{{font-family:{MATH_FONTS[cls]};src:url(data:font/woff2;base64,{data}) format("woff2")}}'


def svg(path, w, h, title, desc, body):
    style = (f'text{{font-family:{FONT};fill:{INK};font-size:12px}}'
             f'.h{{font-size:15px;font-weight:600}}.s{{fill:{INK2}}}.m{{fill:{MUTED};font-size:11px}}'
             f'.id{{fill:{MUTED};font-size:10.5px;font-family:{MONO}}}.b{{font-weight:600}}.sm{{font-size:11px}}'
             + ''.join(f'.{c}{{font-family:{f};font-style:normal;font-weight:normal}}' for c, f in MATH_FONTS.items())
             + ''.join(font_face(c) for c in MATH_FONTS if USED[c]))
    out = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" role="img" aria-labelledby="title desc">\n'
           f'<title id="title">{esc(title)}</title>\n<desc id="desc">{esc(desc)}</desc>\n<style>{style}</style>\n'
           f'<rect width="{w}" height="{h}" rx="8" fill="{SURF}"/>\n' + '\n'.join(body) + '\n</svg>\n')
    Path(path).write_text(out, encoding="utf-8")
    for c in USED:
        USED[c].clear()


# ---------- 公式排版：覆盖本脚本用到的 TeX 子集 ----------
GREEK = {'rho': 'ρ', 'pi': 'π', 'theta': 'θ', 'epsilon': 'ϵ', 'mu': 'μ', 'sigma': 'σ', 'beta': 'β', 'lambda': 'λ', 'alpha': 'α',
         'gamma': 'γ', 'omega': 'ω', 'tau': 'τ', 'Delta': 'Δ'}
SYMS = {'nabla': ('ord', '∇'), 'cdot': ('bin', '⋅'), 'pm': ('bin', '±'), '|': ('ord', '∥'), 'ge': ('rel', '≥'),
        'le': ('rel', '≤'), 'times': ('bin', '×'), 'sim': ('rel', '∼'), 'approx': ('rel', '≈'),
        'leftarrow': ('rel', '←'), 'rightarrow': ('rel', '→'), 'mid': ('rel', '∣'), 'in': ('rel', '∈'),
        'varnothing': ('ord', '∅'), 'cdots': ('ord', '⋯'), 'top': ('ord', '⊤'), '{': ('open', '{'), '}': ('close', '}')}
FONT_CMDS = {'\\mathcal': 'mc', '\\bm': 'mb'}  # 字体命令的参数逐字母排版
OPS = {'log', 'min', 'max', 'exp', 'tanh'}
KIND = {'=': 'rel', '<': 'rel', '>': 'rel', '+': 'bin', '-': 'bin', '(': 'open', '[': 'open', ')': 'close', ']': 'close', ',': 'punct'}
# KaTeX 行内公式的原子间距，单位 mu（1/18 em）
SPACE = {('ord', 'op'): 3, ('ord', 'bin'): 4, ('ord', 'rel'): 5, ('op', 'ord'): 3, ('op', 'op'): 3, ('op', 'rel'): 5,
         ('bin', 'ord'): 4, ('bin', 'op'): 4, ('bin', 'open'): 4, ('rel', 'ord'): 5, ('rel', 'op'): 5, ('rel', 'open'): 5,
         ('close', 'op'): 3, ('close', 'bin'): 4, ('close', 'rel'): 5, ('punct', 'ord'): 3, ('punct', 'op'): 3,
         ('punct', 'open'): 3, ('punct', 'rel'): 3}


def parse(tex):
    toks = re.findall(r'\\[A-Za-z]+|\\[|{}]|[0-9.]+|\S', tex)
    pos = 0

    def group():
        nonlocal pos
        if toks[pos] != '{':
            pos += 1
            return [atom(toks[pos - 1])]
        pos += 1
        out = []
        while toks[pos] != '}':
            out += seq_one()
        pos += 1
        return out

    def raw_group():
        nonlocal pos
        assert toks[pos] == '{'
        end = toks.index('}', pos)
        text = ''.join(toks[pos + 1:end])
        pos = end + 1
        return text

    def atom(t):
        if t.startswith('\\'):
            name = t[1:]
            if name in GREEK:
                return {'k': 'ord', 't': GREEK[name], 'c': 'mi'}
            if name in OPS:
                return {'k': 'op', 't': name, 'c': 'mn'}
            k, ch = SYMS[name]
            return {'k': k, 't': ch, 'c': 'mn'}
        if t[0].isalpha():
            return {'k': 'ord', 't': t, 'c': 'mi'}
        return {'k': KIND.get(t, 'ord'), 't': '−' if t == '-' else t, 'c': 'mn'}

    def seq_one():
        nonlocal pos
        t = toks[pos]
        if t in ('\\text', '\\mathrm'):
            pos += 1
            return [{'k': 'ord', 't': raw_group(), 'c': 'mn'}]
        if t in FONT_CMDS:
            pos += 1
            return [{'k': 'ord', 't': raw_group(), 'c': FONT_CMDS[t]}]
        pos += 1
        return [atom(t)]

    atoms = []
    while pos < len(toks):
        t = toks[pos]
        if t in '_^':
            pos += 1
            if toks[pos] in ('\\text', '\\mathrm'):
                pos += 1
                script = [{'k': 'ord', 't': raw_group(), 'c': 'mn'}]
            else:
                script = group()
            atoms[-1]['sub' if t == '_' else 'sup'] = script
        else:
            atoms += seq_one()
    # 一元运算符按 ord 处理
    prev = None
    for a in atoms:
        if a['k'] == 'bin' and (prev is None or prev in ('bin', 'rel', 'open', 'punct')):
            a['k'] = 'ord'
        prev = a['k']
    return atoms


def math_tspans(tex, fs):
    ms = fs * 1.21  # 与 KaTeX 的 .katex{font-size:1.21em} 一致
    out, prev, dy = [], None, 0.0

    def span(cls, text, size, dx=0.0, shift=0.0):
        nonlocal dy
        USED[cls].update(text)
        attrs = f' dx="{dx:.2f}"' if dx else ''
        if shift != dy:
            attrs += f' dy="{shift - dy:.2f}"'
            dy = shift
        return f'<tspan class="{cls}" font-size="{size:.2f}"{attrs}>{esc(text)}</tspan>'

    for a in parse(tex):
        gap = SPACE.get((prev, a['k']), 0) * ms / 18 if prev else 0
        out.append(span(a['c'], a['t'], ms, gap))
        for key, shift in (('sub', 0.25), ('sup', -0.4)):
            for b in a.get(key, []):
                out.append(span(b['c'], b['t'], ms * 0.7, 0, shift * ms))
        prev = a['k']
    return ''.join(out), dy


def rich(s, fs):
    parts = s.split('$')
    assert len(parts) % 2 == 1, f'公式定界符不成对：{s}'
    out, dy = [], 0.0
    for i, part in enumerate(parts):
        if i % 2:
            tsp, dy = math_tspans(part, fs)
            out.append(tsp)
        elif part:
            out.append(text_tspans(part, fs, -dy))
            dy = 0.0
    return ''.join(out)


def text_tspans(s, fs, dy=0.0):
    """公式之外的文字：**粗体**，`等宽`，`#rrggbb:带颜色的等宽`。"""
    out = []
    for k, seg in enumerate(re.split(r'(\*\*.+?\*\*|`[^`]+`)', s)):
        if not seg:
            continue
        attrs = f' dy="{dy:.2f}"' if dy else ''
        dy = 0.0
        if seg.startswith('**'):
            seg, attrs = seg[2:-2], attrs + ' font-weight="700"'
        elif seg.startswith('`'):
            seg = seg[1:-1]
            m = re.match(r'(#[0-9a-f]{6}):', seg)
            if m:
                seg, attrs = seg[m.end():], attrs + f' style="fill:{m[1]}"'
            attrs += f' font-family="{esc(MONO)}" font-size="{fs * 0.88:.1f}"'
        out.append(f'<tspan{attrs}>{esc(seg)}</tspan>' if attrs else esc(seg))
    return ''.join(out)


def T(x, y, s, cls='', anchor='start', fill=None, extra=''):
    c = f' class="{cls}"' if cls else ''
    a = f' text-anchor="{anchor}"' if anchor != 'start' else ''
    f = f' style="fill:{fill}"' if fill else ''
    m = re.search(r'font-size="([\d.]+)"', extra)
    fs = float(m.group(1)) if m else 15 if 'h' in cls.split() else 11 if {'m', 'sm'} & set(cls.split()) else 12
    return f'<text x="{x:.1f}" y="{y:.1f}"{c}{a}{f}{extra}>{rich(s, fs)}</text>'


def L(x1, y1, x2, y2, color=GRID, wdt=1, dash=None):
    d = f' stroke-dasharray="{dash}"' if dash else ''
    return f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" stroke="{color}" stroke-width="{wdt}"{d}/>'


def P(pts, color, wdt=2, dash=None, fill='none'):
    d = 'M' + ' L'.join(f'{x:.1f} {y:.1f}' for x, y in pts)
    ds = f' stroke-dasharray="{dash}"' if dash else ''
    return f'<path d="{d}" fill="{fill}" stroke="{color}" stroke-width="{wdt}" stroke-linejoin="round" stroke-linecap="round"{ds}/>'

def npdf(x, m, s):
    return math.exp(-0.5 * ((x - m) / s) ** 2) / (s * math.sqrt(2 * math.pi))


def algorithm(path, title, desc, label, rows, w=780, fs=14, row=26, step=22, pad=12):
    """把 LaTeX 伪代码框逐行重排成一栏 SVG。

    rows 为 (行号, 缩进层级, 文字, 行尾注释)：文字按 rich 排版，以 // 开头的整行按注释显示；
    行尾注释右对齐，可为 None。
    """
    h = 46 + row * len(rows) + 18
    x0, x1, tx = 16, w - 16, 16 + pad + 28
    body = [L(x0, 12, x1, 12, INK2, 1.5), L(x0, 40, x1, 40, INK2, 0.8), L(x0, h - 12, x1, h - 12, INK2, 1.5),
            f'<text x="{x0 + pad}" y="32" font-size="{fs + 1}" font-weight="700">{esc(label)}</text>']
    for k, (num, depth, text, note) in enumerate(rows):
        y = 46 + row * k
        for d in range(depth):  # 缩进竖线，标出 for / while / if 的作用范围
            body.append(L(tx + step * d + 5, y, tx + step * d + 5, y + row, '#c9ced6'))
        if num:
            body.append(f'<text x="{tx - 10}" y="{y + 18}" text-anchor="end" font-size="{fs - 2}" style="fill:{MUTED}">{esc(num)}</text>')
        fill = f' style="fill:{MUTED}"' if text.startswith('//') else ''
        body.append(f'<text x="{tx + step * depth}" y="{y + 18}" font-size="{fs}"{fill} xml:space="preserve">{rich(text, fs)}</text>')
        if note:
            body.append(f'<text x="{x1 - pad}" y="{y + 18}" text-anchor="end" font-size="{fs - 1}" style="fill:{MUTED}">{esc(note)}</text>')
    svg(path, w, h, title, desc, body)
