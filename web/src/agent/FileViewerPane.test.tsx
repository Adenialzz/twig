import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {FileViewerPane} from './FileViewerPane';
import {Messages} from './Messages';
import {library} from '../testFixtures';
import type {FileOpenTarget,Turn} from '../types';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {status, headers: {'Content-Type': 'application/json'}});
}

it('rewrites local workspace images and intercepts file links in chat messages', async () => {
  const onOpenFile = vi.fn();
  const turns: Turn[] = [{
    id: 'turn-1',
    status: 'completed',
    items: [
      {
        id: 'msg-1',
        type: 'agentMessage',
        text: '查看 [app.py](file:///repo/src/app.py#L2-L3) 与图示：\n\n![结果图](output/chart.png)\n\n![绝对图](file:///repo/output/abs.png)',
      },
      {
        id: 'fc-1',
        type: 'fileChange',
        status: 'completed',
        changes: [{path: 'src/app.py', diff: '@@ -1 +1 @@\n-old\n+new'}],
      },
    ],
  }];
  const view = render(<Messages turns={turns} library={library} workspace="Demo" onOpenFile={onOpenFile}/>);

  const imgs = [...view.container.querySelectorAll('img')] as HTMLImageElement[];
  expect(imgs).toHaveLength(2);
  expect(imgs[0].getAttribute('src')).toBe('/api/agent/raw?workspace=Demo&path=output%2Fchart.png');
  expect(imgs[1].getAttribute('src')).toBe('/api/agent/raw?workspace=Demo&path=%2Frepo%2Foutput%2Fabs.png');
  await userEvent.click(imgs[0]);
  expect(onOpenFile).toHaveBeenCalledWith({path: 'output/chart.png'});

  const link = screen.getByRole('link', {name: 'app.py'});
  await userEvent.click(link);
  expect(onOpenFile).toHaveBeenCalledWith({path: '/repo/src/app.py', line: 2, endLine: 3});

  await userEvent.click(screen.getByText('文件修改'));
  await userEvent.click(screen.getByRole('button', {name: /src\/app\.py/}));
  expect(onOpenFile).toHaveBeenLastCalledWith({
    path: 'src/app.py',
    diff: '@@ -1 +1 @@\n-old\n+new',
    preferDiff: true, round:1,
  });
});

it('opens code with highlighted lines, switches diff/markdown modes, and previews images in tabs', async () => {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/agent/files?')) {
      return Promise.resolve(json({
        path: '',
        truncated: false,
        entries: [
          {name: 'src', path: 'src', kind: 'dir'},
          {name: 'README.md', path: 'README.md', kind: 'file', size: 20, media: 'markdown'},
          {name: 'chart.png', path: 'chart.png', kind: 'file', size: 2048, media: 'image'},
        ],
      }));
    }
    if (url.includes('path=src%2Fapp.py') || url.includes('path=%2Frepo%2Fsrc%2Fapp.py')) {
      return Promise.resolve(json({
        path: 'src/app.py',
        name: 'app.py',
        kind: 'code',
        language: 'python',
        size: 32,
        mtime: 1,
        content: "x = 1\ny = 2\nprint(x + y)\n",
      }));
    }
    if (url.includes('path=README.md')) {
      return Promise.resolve(json({
        path: 'README.md',
        name: 'README.md',
        kind: 'markdown',
        language: 'markdown',
        size: 16,
        mtime: 2,
        content: '# 文档标题\n\n正文内容',
      }));
    }
    if (url.includes('path=chart.png')) {
      return Promise.resolve(json({
        path: 'chart.png',
        name: 'chart.png',
        kind: 'image',
        mime: 'image/png',
        size: 2048,
        mtime: 3,
      }));
    }
    return Promise.resolve(json({error: 'not found'}, 404));
  });
  vi.stubGlobal('fetch', fetchMock);

  const onWidthChange = vi.fn();
  const onClose = vi.fn();
  let seq = 1;
  const openTarget = (target: FileOpenTarget) => ({target, seq: ++seq});

  const view = render(
    <FileViewerPane
      open={true}
      workspace="Demo"
      library={library}
      changedFiles={[{path: 'src/app.py', diff: '@@ -1 +1 @@\n-old\n+new'}]}
      openRequest={{target: {path: '/repo/src/app.py', line: 2, endLine: 3}, seq: 1}}
      width={600}
      onWidthChange={onWidthChange}
      onClose={onClose}
      onOpenFile={target => {
        view.rerender(
          <FileViewerPane
            open={true}
            workspace="Demo"
            library={library}
            changedFiles={[{path: 'src/app.py', diff: '@@ -1 +1 @@\n-old\n+new'}]}
            openRequest={openTarget(target)}
            width={600}
            onWidthChange={onWidthChange}
            onClose={onClose}
            onOpenFile={() => {}}
          />
        );
      }}
    />
  );

  // Code opens with highlighted lines 2-3
  await waitFor(() => expect(view.container.querySelector('tr[data-line="2"][data-highlighted]')).toBeTruthy());
  expect(view.container.querySelector('tr[data-line="3"][data-highlighted]')).toBeTruthy();
  expect(view.container.querySelector('tr[data-line="1"][data-highlighted]')).toBeNull();

  // Switch to Diff mode
  await userEvent.click(screen.getByRole('button', {name: '改动'}));
  expect(view.container.querySelector('.file-diff-line.add')?.textContent).toContain('+new');
  expect(view.container.querySelector('.file-diff-line.del')?.textContent).toContain('-old');

  // Open Markdown from file tree
  await userEvent.click(screen.getByRole('button', {name: 'README.md'}));
  await waitFor(() => expect(screen.getByRole('heading', {name: '文档标题'})).toBeTruthy());
  await userEvent.click(screen.getByRole('button', {name: '源码'}));
  expect(view.container.querySelector('.file-code-table')?.textContent).toContain('# 文档标题');

  // Open Image tab
  view.rerender(
    <FileViewerPane
      open={true}
      workspace="Demo"
      library={library}
      changedFiles={[]}
      openRequest={openTarget({path: 'chart.png'})}
      width={600}
      onWidthChange={onWidthChange}
      onClose={onClose}
      onOpenFile={() => {}}
    />
  );
  await waitFor(() => expect(view.container.querySelector('.file-image-stage img')).toBeTruthy());
  expect(view.container.querySelector('.file-image-stage')?.classList.contains('fit')).toBe(true);
  await userEvent.click(screen.getByRole('button', {name: '100%'}));
  expect(view.container.querySelector('.file-image-stage')?.classList.contains('actual')).toBe(true);

  // Close image tab returns to previous tab
  await userEvent.click(screen.getByRole('button', {name: '关闭 chart.png'}));
  expect(screen.queryByRole('tab', {name: /chart\.png/})).toBeNull();
  expect(screen.getByRole('tab', {name: /README\.md/}).getAttribute('aria-selected')).toBe('true');
});

it('keeps accurate line numbers in DiffView when deleting --- or adding ++x', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/api/agent/files')) return {ok: true, json: async () => ({path: '', entries: [], truncated: false})};
    return {ok: true, json: async () => ({path: 'doc.md', name: 'doc.md', kind: 'markdown', content: 'body', size: 4})};
  }));
  const diff = [
    '--- a/doc.md',
    '+++ b/doc.md',
    '@@ -1,3 +1,3 @@',
    '----',
    '+++i;',
    ' keep',
  ].join('\n');
  const view = render(
    <FileViewerPane
      open={true}
      workspace="Demo"
      library={library}
      changedFiles={[{path: 'doc.md', diff}]}
      openRequest={{target: {path: 'doc.md', diff, preferDiff: true}, seq: 1}}
      width={600}
      onWidthChange={() => {}}
      onClose={() => {}}
      onOpenFile={() => {}}
    />
  );
  await waitFor(() => expect(view.container.querySelector('.file-diff')).toBeTruthy());
  expect(view.container.querySelector('.file-diff-line.del')?.textContent).toContain('----');
  expect(view.container.querySelector('.file-diff-line.add')?.textContent).toContain('+++i;');
  expect(screen.getByRole('button', {name: '评论 旧 L1'})).toBeTruthy();
  expect(screen.getByRole('button', {name: '评论 新 L1'})).toBeTruthy();
  expect(screen.getByRole('button', {name: '评论 新 L2'})).toBeTruthy();
});
