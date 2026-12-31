export type CitationItem = {
  num: string;
  label: string;
  href: string;
  entry?: string;
};

const BIB_HASH_RE = /^#bib[a-z]*\.bib[a-z]*\[?(\d+)\]?$/i;
const REF_HEADING_RE = /^(?:references|参考文献|bibliography)$/i;
const INLINE_SEP_RE = /^[\s,;；，、\-\u2013\u2014]+$/;
const PAREN_PAIRS: ReadonlyArray<[string, string]> = [
  ['(', ')'],
  ['（', '）'],
  ['[', ']'],
];

export function parseBibNumber(href: string): string | null {
  const hashIndex = href.indexOf('#');
  if (hashIndex < 0) return null;
  const match = BIB_HASH_RE.exec(href.slice(hashIndex));
  return match ? match[1] : null;
}

function normalizeCitationKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function cleanReferenceText(raw: string): string {
  return raw
    .replace(/\bCited by:[\s\S]*$/i, '')
    .replace(/\bExternal Links:[\s\S]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

type RefIndex = {
  byNumber: Map<string, string>;
  byKey: Map<string, string>;
};

function collectReferenceEntries(body: HTMLElement): { index: RefIndex; refNodes: Set<Node> } {
  const byNumber = new Map<string, string>();
  const byKey = new Map<string, string>();
  const refNodes = new Set<Node>();

  const children = [...body.children];
  let inRefs = false;
  let refLevel = 0;

  for (const el of children) {
    const headingMatch = /^H([1-6])$/.exec(el.tagName);
    if (headingMatch) {
      const level = Number(headingMatch[1]);
      if (REF_HEADING_RE.test((el.textContent || '').trim())) {
        inRefs = true;
        refLevel = level;
        refNodes.add(el);
        continue;
      }
      if (inRefs && level <= refLevel) {
        inRefs = false;
      }
    }
    if (!inRefs) continue;
    refNodes.add(el);

    if (el.tagName !== 'UL' && el.tagName !== 'OL') continue;
    const isOrdered = el.tagName === 'OL';
    let orderIdx = Number(el.getAttribute('start') || '1');

    for (const li of el.querySelectorAll(':scope > li')) {
      const rawText = (li.textContent || '').trim();
      if (!rawText) {
        orderIdx++;
        continue;
      }
      const lines = rawText.split('\n').map(l => l.trim()).filter(Boolean);
      const firstLine = lines[0] || '';
      const cleaned = cleanReferenceText(rawText);

      // 数字编号型：如 "[1] OpenAI..." 或 "<ol>" 列表
      const numMatch = /^\[(\d+)\]\s*(.*)$/.exec(firstLine);
      if (numMatch) {
        const entry = cleanReferenceText(rawText.replace(/^\[\d+\]\s*/, ''));
        if (entry) byNumber.set(numMatch[1], entry);
      } else if (isOrdered) {
        if (cleaned) byNumber.set(String(orderIdx), cleaned);
      }

      // 作者年份型：第一行通常为 "Chen et al. (2025)"
      if (firstLine && /\b(?:19|20)\d{2}[a-z]?\b/i.test(firstLine)) {
        const key = normalizeCitationKey(firstLine);
        const bodyText = lines.length > 1 ? cleanReferenceText(lines.slice(1).join(' ')) : cleaned;
        if (key && bodyText && !byKey.has(key)) {
          byKey.set(key, bodyText);
        }
      }
      orderIdx++;
    }
  }

  return { index: { byNumber, byKey }, refNodes };
}

function lookupReference(index: RefIndex, num: string, label: string): string | undefined {
  const key = normalizeCitationKey(label);
  if (key && index.byKey.has(key)) return index.byKey.get(key);
  return index.byNumber.get(num);
}

export function formatBadgeLabel(nums: string[]): string {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const n of nums) {
    if (!seen.has(n)) {
      seen.add(n);
      unique.push(n);
    }
  }
  const parts: string[] = [];
  let i = 0;
  while (i < unique.length) {
    const start = Number(unique[i]);
    let end = i;
    while (
      end + 1 < unique.length &&
      Number.isInteger(start) &&
      Number(unique[end + 1]) === Number(unique[end]) + 1
    ) {
      end++;
    }
    if (end - i >= 2) {
      parts.push(`${unique[i]}\u2013${unique[end]}`);
    } else {
      for (let k = i; k <= end; k++) parts.push(unique[k]);
    }
    i = end + 1;
  }
  return `[${parts.join(', ')}]`;
}

function isBibLink(node: Node): node is HTMLAnchorElement {
  return (
    node.nodeType === Node.ELEMENT_NODE &&
    (node as Element).tagName === 'A' &&
    !!parseBibNumber((node as HTMLAnchorElement).getAttribute('href') || '')
  );
}

function isSeparatorNode(node: Node): boolean {
  return node.nodeType === Node.TEXT_NODE && INLINE_SEP_RE.test(node.textContent || '');
}

function createBadgeElement(doc: Document, items: CitationItem[]): HTMLElement {
  const wrap = doc.createElement('span');
  wrap.className = 'citation-ref';
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'citation-badge';
  const badgeText = formatBadgeLabel(items.map(item => item.num));
  btn.textContent = badgeText;
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-label', `查看参考文献 ${badgeText}`);
  btn.title = items.map(item => item.label).join('; ');
  btn.dataset.citations = JSON.stringify(items);
  wrap.append(btn);
  return wrap;
}

function stripLeadingParen(node: Node | null, openChar: string): boolean {
  if (!node || node.nodeType !== Node.TEXT_NODE) return false;
  const text = node.textContent || '';
  const trimmedEnd = text.replace(/[ \t\u00a0]+$/, '');
  if (!trimmedEnd.endsWith(openChar)) return false;
  // 去掉开括号及紧邻其前的单个英文空格（保留中文前文不变）
  let next = trimmedEnd.slice(0, -openChar.length);
  if (openChar === '(' && next.endsWith(' ') && !next.endsWith('  ')) {
    next = next.slice(0, -1);
  }
  node.textContent = next;
  return true;
}

function stripTrailingParen(node: Node | null, closeChar: string): boolean {
  if (!node || node.nodeType !== Node.TEXT_NODE) return false;
  const text = node.textContent || '';
  const trimmedStart = text.replace(/^[ \t\u00a0]+/, '');
  if (!trimmedStart.startsWith(closeChar)) return false;
  node.textContent = trimmedStart.slice(closeChar.length);
  return true;
}

function hasMatchingParens(before: Node | null, after: Node | null): [string, string] | null {
  if (!before || !after || before.nodeType !== Node.TEXT_NODE || after.nodeType !== Node.TEXT_NODE) {
    return null;
  }
  const beforeTrimmed = (before.textContent || '').replace(/[ \t\u00a0]+$/, '');
  const afterTrimmed = (after.textContent || '').replace(/^[ \t\u00a0]+/, '');
  for (const [openChar, closeChar] of PAREN_PAIRS) {
    if (beforeTrimmed.endsWith(openChar) && afterTrimmed.startsWith(closeChar)) {
      return [openChar, closeChar];
    }
  }
  return null;
}

function foldContainer(doc: Document, container: Element, index: RefIndex) {
  let node: Node | null = container.firstChild;
  while (node) {
    if (!isBibLink(node)) {
      node = node.nextSibling;
      continue;
    }

    // 收集由纯分隔符连接的相邻参考文献链接
    const groupLinks: HTMLAnchorElement[] = [node];
    const groupNodes: Node[] = [node];
    let cursor: Node | null = node.nextSibling;

    while (cursor) {
      if (isBibLink(cursor)) {
        groupLinks.push(cursor);
        groupNodes.push(cursor);
        cursor = cursor.nextSibling;
      } else if (isSeparatorNode(cursor) && cursor.nextSibling && isBibLink(cursor.nextSibling)) {
        groupNodes.push(cursor);
        cursor = cursor.nextSibling;
      } else {
        break;
      }
    }

    const before = groupNodes[0].previousSibling;
    const after = groupNodes[groupNodes.length - 1].nextSibling;
    const parens = hasMatchingParens(before, after);
    if (parens) {
      stripLeadingParen(before, parens[0]);
      stripTrailingParen(after, parens[1]);
    }

    const items: CitationItem[] = groupLinks.map(link => {
      const href = link.getAttribute('href') || '';
      const num = parseBibNumber(href) || '?';
      const label = (link.textContent || '').trim().replace(/^[\[(]+|[\])]+$/g, '') || `[${num}]`;
      const entry = lookupReference(index, num, label);
      return entry ? { num, label, href, entry } : { num, label, href };
    });

    const badge = createBadgeElement(doc, items);
    groupNodes[0].parentNode!.insertBefore(badge, groupNodes[0]);
    for (const oldNode of groupNodes) {
      oldNode.parentNode?.removeChild(oldNode);
    }

    node = badge.nextSibling;
  }
}

export function foldCitations(body: HTMLElement): void {
  const { index, refNodes } = collectReferenceEntries(body);
  const containers = new Set<Element>();
  for (const link of body.querySelectorAll('a[href]')) {
    if (!parseBibNumber(link.getAttribute('href') || '')) continue;
    let inRefSection = false;
    for (let cur: Node | null = link; cur && cur !== body; cur = cur.parentNode) {
      if (refNodes.has(cur)) {
        inRefSection = true;
        break;
      }
    }
    if (inRefSection) continue;
    if (link.parentElement) containers.add(link.parentElement);
  }
  const doc = body.ownerDocument;
  for (const container of containers) {
    foldContainer(doc, container, index);
  }
}
