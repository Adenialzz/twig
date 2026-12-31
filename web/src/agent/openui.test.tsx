import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createParser } from '@openuidev/react-lang';
import { Messages } from './Messages';
import { hasOpenUIBlock, splitOpenUIBlocks } from './openuiBlocks';
import { workbenchOpenUILibrary } from './openui';
import { library } from '../testFixtures';
import type { Turn } from '../types';

afterEach(() => {
  cleanup();
});

it('splits mixed markdown and openui blocks while ignoring nested fences and supporting streaming', () => {
  const sample = [
    '前置说明',
    '```openui',
    'root = Stack([t])',
    't = Text("A")',
    '```',
    '````markdown',
    '```openui',
    'root = Stack([])',
    '```',
    '````',
    '```openui-lang',
    'root = Stack([u])',
  ].join('\n');

  expect(hasOpenUIBlock(sample)).toBe(true);
  const segments = splitOpenUIBlocks(sample);
  expect(segments).toHaveLength(4);
  expect(segments[0]).toEqual({ kind: 'markdown', content: '前置说明', closed: true });
  expect(segments[1]).toEqual({ kind: 'openui', content: 'root = Stack([t])\nt = Text("A")', closed: true });
  expect(segments[2].kind).toBe('markdown');
  expect(segments[2].content).toContain('````markdown');
  expect(segments[3]).toEqual({ kind: 'openui', content: 'root = Stack([u])', closed: false });
});

it('renders openui components, links wiki docs, switches tabs, and fills prompt on button click', async () => {
  const onFillPrompt = vi.fn();
  const docId = library.documents[0].doc_id;
  const text = [
    '下面是对比结论：',
    '',
    '```openui',
    'root = Stack([card, tabs, actions], "column", "m")',
    'card = Card([m1, link], "总览", "来自本地知识库")',
    'm1 = Metric("Token 节省", "52.8%", "7 场景汇总", "accent")',
    `link = DocLink("${docId}", "核心参考")`,
    'tabs = Tabs([tab1, tab2], "详情视角")',
    'tab1 = TabItem("对比表", [tbl])',
    'tab2 = TabItem("柱状图", [chart])',
    'tbl = Table(["方案", "Token"], [["OpenUI", "4800"], ["JSON", "10180"]], "格式对比")',
    'chart = BarChart(["OpenUI", "JSON"], [4800, 10180], "tokens", "消耗")',
    'actions = Row([btn], "s")',
    'btn = ActionButton("继续追问", "请继续对比 A2UI 的交互协议", "primary")',
    '```',
  ].join('\n');

  const turns: Turn[] = [{ id: 't1', status: 'completed', items: [{ id: 'm1', type: 'agentMessage', text }] }];
  render(<Messages turns={turns} library={library} onFillPrompt={onFillPrompt} />);

  await waitFor(() => expect(screen.getByText('总览')).toBeTruthy());
  expect(screen.getByText('下面是对比结论：')).toBeTruthy();
  expect(screen.getByText('52.8%')).toBeTruthy();

  const docAnchor = screen.getByRole('link', { name: new RegExp(library.documents[0].title) });
  expect(docAnchor.getAttribute('href')).toContain(`/doc/${encodeURIComponent(docId)}`);

  const tab1 = screen.getByRole('tab', { name: '对比表' });
  const tab2 = screen.getByRole('tab', { name: '柱状图' });
  expect(tab1.getAttribute('aria-selected')).toBe('true');
  expect(tab1.hasAttribute('aria-controls')).toBe(false);
  expect(screen.getByRole('region', { name: '格式对比' })).toBeTruthy();

  await userEvent.click(tab2);
  expect(tab2.getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('figure', { name: '消耗' })).toBeTruthy();

  tab2.focus();
  await userEvent.keyboard('{ArrowLeft}');
  expect(tab1.getAttribute('aria-selected')).toBe('true');

  await userEvent.click(screen.getByRole('button', { name: '继续追问' }));
  expect(onFillPrompt).toHaveBeenCalledWith('请继续对比 A2UI 的交互协议');
});

it('disables action buttons while an unclosed openui block is streaming and shows diagnostics on invalid input', async () => {
  const onFillPrompt = vi.fn();
  const streamingTurns: Turn[] = [{
    id: 't-stream',
    status: 'inProgress',
    items: [{
      id: 'm-stream',
      type: 'agentMessage',
      text: '```openui\nroot = Stack([btn])\nbtn = ActionButton("稍等", "追问")',
    }],
  }];

  const view = render(<Messages turns={streamingTurns} library={library} onFillPrompt={onFillPrompt} />);
  await waitFor(() => expect(screen.getByRole('button', { name: '稍等' })).toBeTruthy());
  expect((screen.getByRole('button', { name: '稍等' }) as HTMLButtonElement).disabled).toBe(true);

  const invalidTurns: Turn[] = [{
    id: 't-bad',
    status: 'completed',
    items: [{
      id: 'm-bad',
      type: 'agentMessage',
      text: '```openui\nroot = UnknownWidget("oops")\n```',
    }],
  }];
  view.rerender(<Messages turns={invalidTurns} library={library} onFillPrompt={onFillPrompt} />);
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  expect(screen.getByRole('alert').textContent).toContain('OpenUI 块解析未通过');
});

it('keeps all openui examples in .agents/skills/openui/SKILL.md valid against workbenchOpenUILibrary', () => {
  const skillPath = resolve(__dirname, '../../../.agents/skills/openui/SKILL.md');
  const content = readFileSync(skillPath, 'utf-8');
  const blocks = splitOpenUIBlocks(content).filter(seg => seg.kind === 'openui');
  expect(blocks.length).toBeGreaterThanOrEqual(2);

  const parser = createParser(workbenchOpenUILibrary.toJSONSchema(), 'Stack');
  for (const block of blocks) {
    const result = parser.parse(block.content);
    expect(result.root).toBeTruthy();
    expect(result.meta.errors).toEqual([]);
  }
});
