import {readingRoute} from '../library';
import './openui.css';
import { createContext, useContext, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import {
  Renderer,
  createLibrary,
  defineComponent,
  useIsStreaming,
  useTriggerAction,
  type OpenUIError,
  type ParseResult,
} from '@openuidev/react-lang';
import { z } from 'zod/v4';
import { href } from '../route';
import type { Library as WikiLibrary } from '../types';

const OpenUIHostContext = createContext<WikiLibrary | null>(null);

const docTypeLabels: Record<string, string> = {
  user_note: '笔记',
  article: '专题文章',
  external_resource: '外部资料',
};

const TextComp = defineComponent({
  name: 'Text',
  description: 'Display a heading, paragraph, or muted note',
  props: z.object({
    content: z.string().describe('Text content to display'),
    variant: z.enum(['title', 'subtitle', 'body', 'muted']).optional().describe('Visual style'),
  }),
  component: ({ props }) => {
    const variant = props.variant ?? 'body';
    return <p className="openui-text" data-variant={variant}>{props.content}</p>;
  },
});

const BadgeComp = defineComponent({
  name: 'Badge',
  description: 'Display a compact status or category pill',
  props: z.object({
    label: z.string().describe('Short label text'),
    tone: z.enum(['neutral', 'accent', 'warn', 'danger']).optional().describe('Color tone'),
  }),
  component: ({ props }) => (
    <span className="openui-badge" data-tone={props.tone ?? 'neutral'}>{props.label}</span>
  ),
});

const MetricComp = defineComponent({
  name: 'Metric',
  description: 'Display a key KPI value with optional delta note',
  props: z.object({
    label: z.string().describe('Metric title'),
    value: z.string().describe('Formatted metric value'),
    delta: z.string().optional().describe('Optional change or comparison note'),
    tone: z.enum(['neutral', 'accent', 'warn', 'danger']).optional().describe('Delta tone'),
  }),
  component: ({ props }) => (
    <div className="openui-metric" data-tone={props.tone ?? 'neutral'}>
      <div className="openui-metric-label">{props.label}</div>
      <div className="openui-metric-value">{props.value}</div>
      {props.delta && <div className="openui-metric-delta">{props.delta}</div>}
    </div>
  ),
});

const DocLinkComp = defineComponent({
  name: 'DocLink',
  description: 'Clickable card linking to an existing document in this Wiki by doc_id',
  props: z.object({
    docId: z.string().describe('Exact doc_id from wiki/index.json'),
    note: z.string().optional().describe('Short explanation of why this document is relevant'),
  }),
  component: ({ props }) => {
    const wiki = useContext(OpenUIHostContext);
    const doc = wiki?.documents.find(item => item.doc_id === props.docId);
    const title = doc?.title ?? props.docId;
    const typeLabel = doc ? (docTypeLabels[doc.doc_type] ?? doc.doc_type) : '未知 ID';
    return (
      <a className="openui-doc" href={href(wiki&&doc?readingRoute(wiki,doc):{doc:props.docId})}>
        <div className="openui-doc-head">
          <span className="openui-doc-title">{title} ↗</span>
          <span className="openui-doc-meta">{typeLabel} · {props.docId}</span>
        </div>
        {props.note && <div className="openui-doc-note">{props.note}</div>}
      </a>
    );
  },
});

const ActionButtonComp = defineComponent({
  name: 'ActionButton',
  description: 'Button that fills a follow-up prompt into the workbench composer for user confirmation',
  props: z.object({
    label: z.string().describe('Button label'),
    prompt: z.string().describe('Follow-up prompt text to fill into the composer'),
    variant: z.enum(['primary', 'secondary']).optional().describe('Button visual emphasis'),
  }),
  component: ({ props }) => {
    const triggerAction = useTriggerAction();
    const isStreaming = useIsStreaming();
    return (
      <button
        type="button"
        className="openui-btn"
        data-variant={props.variant ?? 'secondary'}
        disabled={isStreaming}
        onClick={() => triggerAction(props.label, undefined, { type: 'fill_prompt', params: { prompt: props.prompt } })}
      >
        {props.label}
      </button>
    );
  },
});

const TableComp = defineComponent({
  name: 'Table',
  description: 'Structured comparison or data table',
  props: z.object({
    columns: z.array(z.string()).describe('Column header labels'),
    rows: z.array(z.array(z.string())).describe('Table body rows matching columns order'),
    caption: z.string().optional().describe('Optional table caption'),
  }),
  component: ({ props }) => {
    const captionId = useId();
    const columns = Array.isArray(props.columns) ? props.columns : [];
    const rows = Array.isArray(props.rows) ? props.rows : [];
    return (
      <div
        className="openui-table-wrap"
        tabIndex={0}
        role="region"
        aria-labelledby={props.caption ? captionId : undefined}
        aria-label={props.caption ? undefined : '数据表格'}
      >
        <table className="openui-table">
          {props.caption && <caption id={captionId}>{props.caption}</caption>}
          <thead>
            <tr>
              {columns.map((col, idx) => <th key={idx} scope="col">{col}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rIdx) => {
              const cells = Array.isArray(row) ? row : [];
              return (
                <tr key={rIdx}>
                  {columns.map((col, cIdx) => {
                    const value = cells[cIdx] ?? '';
                    return cIdx === 0
                      ? <th key={cIdx} scope="row">{value}</th>
                      : <td key={cIdx} data-label={col}>{value}</td>;
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  },
});

const BarChartComp = defineComponent({
  name: 'BarChart',
  description: 'Horizontal bar chart comparing numeric values',
  props: z.object({
    labels: z.array(z.string()).describe('Item labels'),
    values: z.array(z.number()).describe('Numeric values matching labels order'),
    unit: z.string().optional().describe('Optional unit suffix like tokens, %, ms'),
    title: z.string().optional().describe('Optional chart title'),
  }),
  component: ({ props }) => {
    const labels = Array.isArray(props.labels) ? props.labels : [];
    const values = Array.isArray(props.values) ? props.values : [];
    const count = Math.min(labels.length, values.length);
    const max = Math.max(...values.slice(0, count).map(v => Math.abs(Number(v) || 0)), 1);
    const unit = props.unit ? ' ' + props.unit : '';
    return (
      <div className="openui-chart" role="figure" aria-label={props.title ?? '柱状图'}>
        {props.title && <h4 className="openui-chart-title">{props.title}</h4>}
        <div className="openui-chart-rows">
          {Array.from({ length: count }, (_, idx) => {
            const raw = Number(values[idx]) || 0;
            const pct = Math.max(0, Math.min(100, (Math.abs(raw) / max) * 100));
            return (
              <div className="openui-chart-row" key={idx}>
                <span className="openui-chart-label">{labels[idx]}</span>
                <div className="openui-chart-track" aria-hidden="true">
                  <span className="openui-chart-fill" style={{ width: `${pct}%` } as CSSProperties} />
                </div>
                <span className="openui-chart-value">{raw.toLocaleString()}{unit}</span>
              </div>
            );
          })}
        </div>
      </div>
    );
  },
});

const leafRefs = [
  TextComp.ref,
  BadgeComp.ref,
  MetricComp.ref,
  DocLinkComp.ref,
  ActionButtonComp.ref,
  TableComp.ref,
  BarChartComp.ref,
] as const;

const RowComp = defineComponent({
  name: 'Row',
  description: 'Horizontal wrapping row for badges, metrics, doc links, or action buttons',
  props: z.object({
    children: z.array(z.union([...leafRefs])).describe('Child components arranged horizontally'),
    gap: z.enum(['s', 'm', 'l']).optional().describe('Gap size'),
  }),
  component: ({ props, renderNode }) => (
    <div className="openui-row" data-gap={props.gap ?? 'm'}>
      {renderNode(props.children)}
    </div>
  ),
});

const CardComp = defineComponent({
  name: 'Card',
  description: 'Bordered card container with optional title and subtitle',
  props: z.object({
    children: z.array(z.union([...leafRefs, RowComp.ref])).describe('Card body components'),
    title: z.string().optional().describe('Optional card title'),
    subtitle: z.string().optional().describe('Optional card subtitle'),
  }),
  component: ({ props, renderNode }) => (
    <section className="openui-card">
      {(props.title || props.subtitle) && (
        <header className="openui-card-head">
          {props.title && <h3 className="openui-card-title">{props.title}</h3>}
          {props.subtitle && <p className="openui-card-sub">{props.subtitle}</p>}
        </header>
      )}
      <div className="openui-card-body">{renderNode(props.children)}</div>
    </section>
  ),
});

const TabItemComp = defineComponent({
  name: 'TabItem',
  description: 'Single tab entry inside Tabs',
  props: z.object({
    label: z.string().describe('Tab button label'),
    children: z.array(z.union([...leafRefs, RowComp.ref, CardComp.ref])).describe('Tab panel content'),
  }),
  component: ({ props, renderNode }) => <>{renderNode(props.children)}</>,
});

interface ParsedTabItem {
  props?: {
    label?: string;
    children?: unknown;
  };
}

const TabsComp = defineComponent({
  name: 'Tabs',
  description: 'Tabbed panels for switching between views or perspectives',
  props: z.object({
    items: z.array(TabItemComp.ref).describe('List of TabItem elements'),
    label: z.string().optional().describe('Accessible label for the tablist'),
  }),
  component: ({ props, renderNode }) => {
    const baseId = useId();
    const items = (Array.isArray(props.items) ? props.items : []) as ParsedTabItem[];
    const [active, setActive] = useState(0);
    const safeActive = items.length ? Math.min(active, items.length - 1) : 0;
    const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
    const panelRefs = useRef<(HTMLDivElement | null)[]>([]);

    // Keep browser find-in-page synchronized with hidden="until-found" panels.
    useEffect(() => {
      const cleanups: (() => void)[] = [];
      panelRefs.current.forEach((panel, idx) => {
        if (!panel) return;
        const onBeforeMatch = () => setActive(idx);
        panel.addEventListener('beforematch', onBeforeMatch);
        cleanups.push(() => panel.removeEventListener('beforematch', onBeforeMatch));
      });
      return () => cleanups.forEach(fn => fn());
    }, [items.length]);

    function selectTab(next: number, focus = false) {
      setActive(next);
      const btn = tabRefs.current[next];
      if (!btn) return;
      if (focus) btn.focus();
      btn.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }

    function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, idx: number) {
      if (!items.length) return;
      let next: number | null = null;
      if (event.key === 'ArrowRight') next = (idx + 1) % items.length;
      else if (event.key === 'ArrowLeft') next = (idx - 1 + items.length) % items.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = items.length - 1;
      if (next !== null) {
        event.preventDefault();
        selectTab(next, true);
      }
    }

    return (
      <div className="openui-tabs">
        <div className="openui-tablist" role="tablist" aria-label={props.label ?? '切换视图'}>
          {items.map((item, idx) => {
            const selected = idx === safeActive;
            const tabId = `${baseId}-tab-${idx}`;
            return (
              <button
                key={idx}
                ref={el => { tabRefs.current[idx] = el; }}
                id={tabId}
                type="button"
                role="tab"
                className="openui-tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => selectTab(idx)}
                onKeyDown={event => onKeyDown(event, idx)}
              >
                {item?.props?.label ?? `标签 ${idx + 1}`}
              </button>
            );
          })}
        </div>
        <div className="openui-panels">
          {items.map((item, idx) => {
            const selected = idx === safeActive;
            const tabId = `${baseId}-tab-${idx}`;
            return (
              <div
                key={idx}
                ref={el => { panelRefs.current[idx] = el; }}
                role="tabpanel"
                aria-labelledby={tabId}
                className="openui-panel"
                tabIndex={selected ? 0 : undefined}
                hidden={selected ? undefined : ('until-found' as unknown as boolean)}
              >
                <div className="openui-panel-inner">{renderNode(item?.props?.children)}</div>
              </div>
            );
          })}
        </div>
      </div>
    );
  },
});

const StackComp = defineComponent({
  name: 'Stack',
  description: 'Root layout container stacking cards, tabs, rows, and leaf blocks',
  props: z.object({
    children: z.array(z.union([CardComp.ref, TabsComp.ref, RowComp.ref, ...leafRefs])).describe('Child elements'),
    direction: z.enum(['column', 'row']).optional().describe('Layout direction (default: column)'),
    gap: z.enum(['s', 'm', 'l']).optional().describe('Spacing between children'),
  }),
  component: ({ props, renderNode }) => (
    <div className="openui-stack" data-direction={props.direction ?? 'column'} data-gap={props.gap ?? 'm'}>
      {renderNode(props.children)}
    </div>
  ),
});

export const workbenchOpenUILibrary = createLibrary({
  components: [
    StackComp,
    CardComp,
    RowComp,
    TabsComp,
    TabItemComp,
    TextComp,
    BadgeComp,
    MetricComp,
    DocLinkComp,
    ActionButtonComp,
    TableComp,
    BarChartComp,
  ],
  root: 'Stack',
  id: 'agent-wiki-workbench-lite',
});

export function OpenUIRenderer({
  code,
  isStreaming,
  wiki,
  onFillPrompt,
}: {
  code: string;
  isStreaming: boolean;
  wiki: WikiLibrary;
  onFillPrompt?: (text: string) => void;
}) {
  const [errors, setErrors] = useState<OpenUIError[]>([]);
  const [hasRoot, setHasRoot] = useState(true);

  function handleParseResult(result: ParseResult | null) {
    setHasRoot(!!result?.root);
  }

  const fatal = !isStreaming && (errors.some(e => e.severity !== 'warning') || !hasRoot);
  const errorText = errors.map(e => e.message).filter(Boolean).join('；');

  return (
    <OpenUIHostContext.Provider value={wiki}>
      <div className="openui-block" data-streaming={isStreaming ? 'true' : undefined}>
        <div className="openui-surface">
          <Renderer
            response={code}
            library={workbenchOpenUILibrary}
            isStreaming={isStreaming}
            onError={setErrors}
            onParseResult={handleParseResult}
            onAction={event => {
              if (event.type === 'fill_prompt' && typeof event.params?.prompt === 'string') {
                onFillPrompt?.(event.params.prompt);
              }
            }}
          />
        </div>
        {fatal && (
          <div className="openui-error" role="alert">
            OpenUI 块解析未通过{errorText ? `：${errorText}` : '（未找到有效的 root = Stack(...) 语句）'}
          </div>
        )}
        <details className="openui-source" open={fatal}>
          <summary>{isStreaming ? 'OpenUI 渲染中…（查看源码）' : '查看 OpenUI 源码'}</summary>
          <pre><code>{code}</code></pre>
        </details>
      </div>
    </OpenUIHostContext.Provider>
  );
}
