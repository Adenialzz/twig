export type BilingualMode = 'zh' | 'interleaved' | 'side';

const HEADING_RE = /^H[1-6]$/;
const MODE_STORAGE_KEY = 'wiki.bilingualMode';

export function loadBilingualMode(): BilingualMode {
  const saved = localStorage.getItem(MODE_STORAGE_KEY);
  return saved === 'interleaved' || saved === 'side' ? saved : 'zh';
}

export function saveBilingualMode(mode: BilingualMode) {
  localStorage.setItem(MODE_STORAGE_KEY, mode);
}

function normalizeText(el: Element): string {
  return (el.textContent || '').replace(/\s+/g, ' ').trim();
}

function blockKind(el: Element): string {
  const tag = el.tagName;
  if (tag === 'HR') return 'hr';
  if (tag === 'PRE') return 'code';
  if (tag === 'TABLE' || (tag === 'DIV' && el.classList.contains('table-scroll'))) return 'table';
  if (tag === 'UL' || tag === 'OL') return 'list';
  if (tag === 'BLOCKQUOTE' || (tag === 'DETAILS' && el.classList.contains('callout'))) return 'quote';
  if (tag === 'SECTION' && (el.classList.contains('eqno') || !!el.querySelector('.katex-display, eqn'))) return 'equation';
  if (tag === 'P') {
    const hasImg = !!el.querySelector('img');
    const hasDisplayMath = !!el.querySelector('.katex-display');
    if (hasImg || hasDisplayMath) {
      const clone = el.cloneNode(true) as Element;
      clone.querySelectorAll('img, .katex, .katex-display, br').forEach(node => node.remove());
      if (!(clone.textContent || '').trim()) return hasImg ? 'image' : 'equation';
    }
  }
  return tag;
}

function isMediaOrFormulaOnly(el: Element): boolean {
  const kind = blockKind(el);
  return kind === 'hr' || kind === 'code' || kind === 'image' || kind === 'equation';
}

function canAlignBlocks(zhBlocks: Element[], enBlocks: Element[]): boolean {
  return zhBlocks.length === enBlocks.length && zhBlocks.every((el, i) => blockKind(el) === blockKind(enBlocks[i]));
}

function isSharedBlock(zhEl: Element, enEl: Element): boolean {
  if (isMediaOrFormulaOnly(zhEl) || isMediaOrFormulaOnly(enEl)) return true;
  const zhText = normalizeText(zhEl);
  const enText = normalizeText(enEl);
  return !zhText || !enText || zhText === enText;
}

type Section = { heading?: Element; blocks: Element[] };

function splitSections(body: HTMLElement): Section[] {
  const sections: Section[] = [];
  let current: Section = { blocks: [] };
  for (const child of [...body.children]) {
    if (HEADING_RE.test(child.tagName)) {
      if (current.heading || current.blocks.length) sections.push(current);
      current = { heading: child, blocks: [] };
    } else {
      current.blocks.push(child);
    }
  }
  if (current.heading || current.blocks.length) sections.push(current);
  return sections;
}

function sanitizeSourceClone(doc: Document, enEl: Element, zhIds: Set<string>): HTMLElement {
  const wrap = doc.createElement('div');
  wrap.className = 'bilingual-source';
  wrap.setAttribute('lang', 'en');
  if (HEADING_RE.test(enEl.tagName)) {
    const heading = doc.createElement('div');
    heading.className = `bilingual-source-heading level-${enEl.tagName.slice(1)}`;
    heading.innerHTML = enEl.innerHTML;
    heading.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
    wrap.append(heading);
  } else {
    const clone = enEl.cloneNode(true) as Element;
    clone.removeAttribute('id');
    clone.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
    wrap.append(clone);
  }
  wrap.querySelectorAll<HTMLAnchorElement>('a[data-scroll]').forEach(link => {
    if (!zhIds.has(link.dataset.scroll || '')) link.removeAttribute('data-scroll');
  });
  return wrap;
}

function createPair(doc: Document, zhEl: Element, enEl: Element, zhIds: Set<string>): HTMLElement {
  const pair = doc.createElement('div');
  pair.className = HEADING_RE.test(zhEl.tagName) ? 'bilingual-pair bilingual-heading' : 'bilingual-pair';
  const zhWrap = doc.createElement('div');
  zhWrap.className = 'bilingual-target';
  zhWrap.append(zhEl.cloneNode(true));
  const peek = doc.createElement('button');
  peek.type = 'button';
  peek.className = 'bilingual-peek';
  peek.setAttribute('aria-expanded', 'false');
  peek.setAttribute('aria-label', '查看或收起对应英文原文');
  peek.textContent = '原文';
  pair.append(zhWrap, peek, sanitizeSourceClone(doc, enEl, zhIds));
  return pair;
}

export function mergeBilingualHtml(zhHtml: string, enHtml: string): string {
  const parser = new DOMParser();
  const zhDoc = parser.parseFromString(zhHtml, 'text/html');
  const enDoc = parser.parseFromString(enHtml, 'text/html');
  const zhIds = new Set([...zhDoc.body.querySelectorAll('[id]')].map(el => el.id));
  const zhSections = splitSections(zhDoc.body);
  const enSections = splitSections(enDoc.body);
  const out = zhDoc.createElement('div');

  const appendBlock = (node: Node) => {
    if (out.childNodes.length) out.append('\n');
    out.append(node);
  };

  const sectionsAligned =
    zhSections.length === enSections.length &&
    zhSections.every((sec, idx) => sec.heading?.tagName === enSections[idx].heading?.tagName);

  for (let s = 0; s < zhSections.length; s++) {
    const zhSec = zhSections[s];
    const enSec = sectionsAligned ? enSections[s] : undefined;
    if (zhSec.heading) {
      if (enSec?.heading && !isSharedBlock(zhSec.heading, enSec.heading)) {
        appendBlock(createPair(zhDoc, zhSec.heading, enSec.heading, zhIds));
      } else {
        appendBlock(zhSec.heading.cloneNode(true));
      }
    }
    const enBlocks = enSec && canAlignBlocks(zhSec.blocks, enSec.blocks) ? enSec.blocks : undefined;
    for (let i = 0; i < zhSec.blocks.length; i++) {
      const zhEl = zhSec.blocks[i];
      const enEl = enBlocks?.[i];
      if (enEl && !isSharedBlock(zhEl, enEl)) {
        appendBlock(createPair(zhDoc, zhEl, enEl, zhIds));
      } else {
        appendBlock(zhEl.cloneNode(true));
      }
    }
  }
  return out.innerHTML;
}
