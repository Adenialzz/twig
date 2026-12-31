export interface MessageSegment {
  kind: 'markdown' | 'openui';
  content: string;
  closed: boolean;
}

const OPENUI_LANGS = new Set(['openui', 'openui-lang']);

export function hasOpenUIBlock(text: string): boolean {
  return /^[ \t]{0,3}`{3,}[ \t]*openui(?:-lang)?[ \t]*$/im.test(text);
}

/**
 * Splits assistant Markdown into plain Markdown segments and fenced ```openui / ```openui-lang blocks.
 * Respects outer non-openui fences (so ```markdown examples stay untouched) and streams unclosed openui fences.
 */
export function splitOpenUIBlocks(text: string): MessageSegment[] {
  const lines = text.split(/\r?\n/);
  const segments: MessageSegment[] = [];
  let mdLines: string[] = [];
  let uiLines: string[] = [];
  let fenceLen = 0;
  let fenceChar = '';
  let inOpenUI = false;

  const flushMarkdown = () => {
    const content = mdLines.join('\n');
    if (content.trim()) segments.push({ kind: 'markdown', content, closed: true });
    mdLines = [];
  };

  for (const line of lines) {
    if (!fenceLen) {
      const open = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([^\s`~]*)/.exec(line);
      if (open) {
        const lang = open[2].toLowerCase();
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        if (fenceChar === '`' && OPENUI_LANGS.has(lang)) {
          flushMarkdown();
          inOpenUI = true;
          uiLines = [];
          continue;
        }
      }
      mdLines.push(line);
      continue;
    }

    const close = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`).test(line);
    if (close) {
      if (inOpenUI) {
        segments.push({ kind: 'openui', content: uiLines.join('\n'), closed: true });
        uiLines = [];
        inOpenUI = false;
      } else {
        mdLines.push(line);
      }
      fenceLen = 0;
      fenceChar = '';
      continue;
    }

    if (inOpenUI) uiLines.push(line);
    else mdLines.push(line);
  }

  if (inOpenUI) {
    segments.push({ kind: 'openui', content: uiLines.join('\n'), closed: false });
  } else {
    flushMarkdown();
  }
  return segments;
}
