import './file-viewer.css';
import {memo,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {api,errorMessage} from '../api';
import {copyToClipboard} from '../clipboard';
import {Icon} from '../Icon';
import {Markdown,highlightCodeLines,workspaceRawUrl} from '../Markdown';
import {href} from '../route';
import type {ReviewNote,FileOpenTarget,Library,WorkspaceDirEntry,WorkspaceFileData} from '../types';

export interface ChangedFileItem {
  round?:number;
  path: string;
  diff?: string;
}

interface OpenFileTab {
  round?:number;
  key: string;
  requestPath: string;
  line?: number;
  endLine?: number;
  diff?: string;
  viewMode: 'preview'|'source'|'diff';
  loading: boolean;
  error?: string;
  data?: WorkspaceFileData;
  reloadSeq: number;
}

function formatBytes(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function fileIcon(media?: string, name?: string) {
  if (media === 'image' || /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(name || '')) return 'image' as const;
  if (media === 'markdown' || /\.(md|markdown)$/i.test(name || '')) return 'file' as const;
  return 'code' as const;
}

function baseName(path: string) {
  const clean = path.replace(/\/+$/, '');
  return clean.split('/').pop() || clean;
}

function DiffView({diff,onComment}: {diff: string;onComment:(anchor:string)=>void}) {
  let before=0,after=0;
  const lines = diff.replace(/\r\n/g, '\n').split('\n');
  return <div className="file-diff" role="region" aria-label="文件改动差异">
    {lines.map((line, index) => {
      const inHunk = before > 0 || after > 0;
      const isHeader = line.startsWith('diff ') || line.startsWith('index ')
        || (!inHunk && (line.startsWith('+++') || line.startsWith('---')))
        || line.startsWith('+++ ') || line.startsWith('--- ');
      const kind = isHeader
        ? 'meta'
        : line.startsWith('@@')
          ? 'hunk'
          : line.startsWith('+')
            ? 'add'
            : line.startsWith('-')
              ? 'del'
              : 'ctx';
      const hunk=line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
      if(hunk){before=Number(hunk[1]);after=Number(hunk[2]);}
      const source=kind==='del';
      const no=source?before:after;
      const content=(before||after)&&['add','del','ctx'].includes(kind)&&line.length>0&&!line.startsWith('\\');
      if(content){if(kind!=='add')before++;if(!source)after++;}
      const label=content?(source?'旧':'新')+' L'+no:'差异行 '+(index+1);
      return <div key={index} className={'file-diff-line ' + kind}>
        <button type="button" className="file-diff-no" title="添加审阅意见" aria-label={'评论 '+label}
          onClick={()=>onComment(label+' '+line)}>{content?no:'+'}</button>
        <code>{line || ' '}</code>
      </div>;
    })}
  </div>;
}

function CodeView({content,language,line,endLine}: {content: string; language?: string; line?: number; endLine?: number}) {
  const container = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => highlightCodeLines(content.replace(/\r\n/g, '\n'), language), [content, language]);
  const start = line || 0;
  const end = endLine && endLine >= start ? endLine : start;

  useEffect(() => {
    if (!start) return;
    const row = container.current?.querySelector<HTMLElement>(`[data-line="${start}"]`);
    row?.scrollIntoView?.({block: 'center'});
  }, [start, end, content]);

  return <div ref={container} className="file-code-wrap">
    <table className="file-code-table">
      <tbody>
        {lines.map((html, idx) => {
          const no = idx + 1;
          const active = start > 0 && no >= start && no <= end;
          return <tr key={no} data-line={no} data-highlighted={active ? '' : undefined}>
            <td className="file-line-no">{no}</td>
            <td className="file-line-code"><code dangerouslySetInnerHTML={{__html: html || ' '}}/></td>
          </tr>;
        })}
      </tbody>
    </table>
  </div>;
}

function ImageView({workspace,file,reloadSeq,zoom,onZoom}: {
  workspace: string; file: WorkspaceFileData; reloadSeq: number; zoom: 'fit'|'actual'; onZoom: (next: 'fit'|'actual') => void;
}) {
  const [dims, setDims] = useState<{w: number; h: number}>();
  const [failed, setFailed] = useState(false);
  const src = workspaceRawUrl(workspace, file.path, (file.mtime || 0) + reloadSeq);

  useEffect(() => { setDims(undefined); setFailed(false); }, [src]);

  if (failed) {
    return <div className="file-empty-state">
      <Icon name="alert" size={24}/>
      <p>图片加载失败</p>
      <small>{file.path}</small>
    </div>;
  }

  return <div className="file-image-viewer">
    <div className={'file-image-stage ' + zoom} onClick={() => onZoom(zoom === 'fit' ? 'actual' : 'fit')}>
      <img src={src} alt={file.name} onLoad={event => {
        const img = event.currentTarget;
        if (img.naturalWidth) setDims({w: img.naturalWidth, h: img.naturalHeight});
      }} onError={() => setFailed(true)}/>
    </div>
    <div className="file-image-meta">
      <span>{dims ? `${dims.w} × ${dims.h}` : '读取尺寸中…'}</span>
      {file.mime && <span>{file.mime}</span>}
      <span>{formatBytes(file.size)}</span>
    </div>
  </div>;
}

type TreeNode = {entries: WorkspaceDirEntry[]; truncated?: boolean; loading?: boolean; error?: string};

const ReviewNotes = memo(function ReviewNotes({notes,setNotes,onAppend}: {
  notes: ReviewNote[]; setNotes?: (items: ReviewNote[]) => void; onAppend?: (text: string) => void;
}) {
  if (!notes.length) return null;
  return <section className="review-notes" aria-label="审阅意见">
    {notes.map((note,i)=><div key={i}>
      <label>{note.anchor}<textarea aria-label={'意见 '+(i+1)} value={note.text} autoFocus
        onChange={e=>setNotes?.(notes.map((n,j)=>i===j?{...n,text:e.target.value}:n))}/></label>
      <button onClick={()=>setNotes?.(notes.filter((_,j)=>i!==j))}>移除</button>
    </div>)}
    <button disabled={notes.some(n=>!n.text.trim())} onClick={()=>{
      onAppend?.('请逐项处理以下审阅意见：\n'+notes.map((n,i)=>(i+1)+'. '+n.anchor+'\n   '+n.text).join('\n'));
      setNotes?.([]);
    }}>将 {notes.length} 条意见加入输入框</button>
  </section>;
});

const FileTree = memo(function FileTree({
  workspace,changedFiles,changedMap,treeMap,expandedDirs,activePath,activeKey,onToggleDir,onRefresh,onOpenTreeFile,
}: {
  workspace: string;
  changedFiles: ChangedFileItem[];
  changedMap: Map<string, string>;
  treeMap: Record<string, TreeNode>;
  expandedDirs: Record<string, boolean>;
  activePath?: string;
  activeKey: string;
  onToggleDir: (dirPath: string) => void;
  onRefresh: () => void;
  onOpenTreeFile: (path: string, diff?: string, preferDiff?: boolean, round?: number) => void;
}) {
  const [round,setRound]=useState('');
  const rounds=[...new Set(changedFiles.map(f=>f.round).filter(Boolean))].reverse();
  const visible=round?changedFiles.filter(f=>String(f.round)===round):changedFiles;

  function renderEntries(dirPath: string, depth: number) {
    const node = treeMap[dirPath];
    if (!node || node.loading) return <p className="file-tree-status" style={{paddingLeft: 12 + depth * 14}}>正在读取…</p>;
    if (node.error) return <p className="file-tree-status error" style={{paddingLeft: 12 + depth * 14}}>{node.error}</p>;
    if (!node.entries.length) return <p className="file-tree-status" style={{paddingLeft: 12 + depth * 14}}>空目录</p>;
    return <>
      {node.entries.map(entry => {
        if (entry.kind === 'dir') {
          const isOpen = !!expandedDirs[entry.path];
          return <div key={entry.path} className="file-tree-dir">
            <button type="button" className={'file-tree-row' + (isOpen ? ' expanded' : '')}
              style={{paddingLeft: 10 + depth * 14}}
              aria-expanded={isOpen}
              onClick={() => onToggleDir(entry.path)}>
              <Icon name="chevron" size={12}/>
              <Icon name="project" size={14}/>
              <span>{entry.name}</span>
            </button>
            {isOpen && renderEntries(entry.path, depth + 1)}
          </div>;
        }
        const selected = activePath === entry.path || activeKey === entry.path;
        const modified = changedMap.has(entry.path);
        return <button key={entry.path} type="button" draggable
          onDragStart={e=>e.dataTransfer.setData('application/x-wiki-path',entry.path)}
          className={'file-tree-row file' + (selected ? ' active' : '')}
          style={{paddingLeft: 26 + depth * 14}}
          title={entry.path}
          onClick={() => onOpenTreeFile(entry.path, changedMap.get(entry.path))}>
          <Icon name={fileIcon(entry.media, entry.name)} size={14}/>
          <span>{entry.name}</span>
          {modified && <i className="file-modified-dot" title="本轮有改动"/>}
        </button>;
      })}
      {node.truncated && <p className="file-tree-status" style={{paddingLeft: 12 + depth * 14}}>仅显示前 500 项</p>}
    </>;
  }

  return <nav className="file-tree-panel" aria-label="项目文件目录">
    {changedFiles.length > 0 && <div className="file-tree-section">
      <div className="file-tree-heading">
        {rounds.length?<select aria-label="改动轮次" value={round} onChange={e=>setRound(e.target.value)}>
          <option value="">全部轮次</option>{rounds.map(r=><option key={r} value={r}>第 {r} 轮</option>)}
        </select>:<span>对话改动</span>}
        <small>{visible.length}</small>
      </div>
      {visible.map((item,i) => <button key={i} type="button"
        className={'file-tree-row file' + (activePath === item.path || activeKey === item.path ? ' active' : '')}
        title={item.path}
        onClick={() => onOpenTreeFile(item.path, item.diff, !!item.diff, item.round)}>
        <Icon name="edit" size={13}/>
        <span>{baseName(item.path)}</span>
        <small className="file-tree-sub">{item.round?'第 '+item.round+' 轮 · ':''}{item.path}</small>
      </button>)}
    </div>}
    <div className="file-tree-section">
      <div className="file-tree-heading">
        <span>{workspace}</span>
        <button type="button" className="file-tree-refresh" aria-label="刷新目录" title="刷新目录" onClick={onRefresh}>
          <Icon name="refresh" size={12}/>
        </button>
      </div>
      {renderEntries('', 0)}
    </div>
  </nav>;
});

export function FileViewerPane({
  open,workspace,library,changedFiles,onAppend,notes=[],setNotes,openRequest,width,onWidthChange,onClose,onOpenFile,
}: {
  open: boolean;
  workspace: string;
  library: Library;
  changedFiles: ChangedFileItem[];
  notes?:ReviewNote[];
  setNotes?:(items:ReviewNote[])=>void;
  onAppend?:(text:string)=>void;
  openRequest: {target: FileOpenTarget; seq: number} | null;
  width: number;
  onWidthChange: (next: number) => void;
  onClose: () => void;
  onOpenFile: (target: FileOpenTarget) => void;
}) {
  const [quote,setQuote]=useState('');
  const contentRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!open)return;
    const select=()=>{
      const sel=window.getSelection(),node=contentRef.current;
      if(sel&&node?.contains(sel.anchorNode)&&node.contains(sel.focusNode))setQuote(sel.toString().trim());
      else setQuote('');
    };
    document.addEventListener('selectionchange',select);
    return ()=>document.removeEventListener('selectionchange',select);
  },[open]);
  const [tabs, setTabs] = useState<OpenFileTab[]>([]);
  const [activeKey, setActiveKey] = useState<string>('');
  const [showTree, setShowTree] = useState(true);
  const [treeMap, setTreeMap] = useState<Record<string, TreeNode>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [zoom, setZoom] = useState<'fit'|'actual'>('fit');
  const [copied, setCopied] = useState<'path'|'content'|''>('');
  const [dragging, setDragging] = useState(false);

  const tablistRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLElement>(null);
  const handledSeq = useRef(0);
  const dirEpochRef = useRef(0);
  const copyTimer = useRef(0);
  const dragStart = useRef<{x: number; w: number} | null>(null);
  const widthRef = useRef(width);
  widthRef.current = width;

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const changedMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of changedFiles) {
      if (item.diff) map.set(item.path, item.diff);
    }
    return map;
  }, [changedFiles]);

  const loadDir = useCallback(async (dirPath: string, force = false) => {
    const epoch = dirEpochRef.current;
    setTreeMap(prev => {
      if (!force && prev[dirPath] && !prev[dirPath].error) return prev;
      return {...prev, [dirPath]: {entries: prev[dirPath]?.entries || [], loading: true}};
    });
    try {
      const params = new URLSearchParams({workspace});
      if (dirPath) params.set('path', dirPath);
      const res = await api<{path: string; entries: WorkspaceDirEntry[]; truncated: boolean}>('/api/agent/files?' + params.toString());
      if (dirEpochRef.current !== epoch) return;
      setTreeMap(prev => ({...prev, [dirPath]: {entries: res.entries, truncated: res.truncated, loading: false}}));
    } catch (error) {
      if (dirEpochRef.current !== epoch) return;
      setTreeMap(prev => ({...prev, [dirPath]: {entries: [], loading: false, error: errorMessage(error)}}));
    }
  }, [workspace]);

  const fetchTabFile = useCallback(async (tabKey: string, requestPath: string, reloadSeq: number) => {
    try {
      const params = new URLSearchParams({workspace, path: requestPath});
      const data = await api<WorkspaceFileData>('/api/agent/file?' + params.toString());
      const canonical = data.path;
      setTabs(prev => {
        const current = prev.find(item => item.key === tabKey);
        if (!current || current.reloadSeq !== reloadSeq) return prev;
        const existingOther = prev.find(item => item.key === canonical && item.key !== tabKey);
        if (existingOther) {
          return prev
            .filter(item => item.key !== tabKey)
            .map(item => item.key === canonical ? {
              ...item,
              requestPath: canonical,
              data,
              loading: false,
              error: undefined,
              line: current.line ?? item.line,
              endLine: current.endLine ?? item.endLine,
              round: current.round,
              diff: current.diff ?? item.diff,
              viewMode: current.viewMode ?? item.viewMode,
              reloadSeq,
            } : item);
        }
        return prev.map(item => item.key === tabKey ? {
          ...item,
          key: canonical,
          requestPath: canonical,
          data,
          loading: false,
          error: undefined,
          viewMode: item.viewMode === 'diff' && (item.diff || changedMap.has(canonical))
            ? 'diff'
            : data.kind === 'markdown'
              ? (item.viewMode === 'source' ? 'source' : 'preview')
              : 'source',
          reloadSeq,
        } : item);
      });
      setActiveKey(current => current === tabKey ? canonical : current);
    } catch (error) {
      setTabs(prev => prev.map(item => item.key === tabKey && item.reloadSeq === reloadSeq
        ? {...item, loading: false, error: errorMessage(error)} : item));
    }
  }, [workspace, changedMap]);

  // Reset state when switching project workspaces.
  useEffect(() => {
    dirEpochRef.current += 1;
    setTabs([]);
    setActiveKey('');
    setTreeMap({});
    setExpandedDirs({});
    setShowTree(true);
  }, [workspace]);

  // Load workspace root tree when pane opens.
  useEffect(() => {
    if (!open) return;
    if (!treeMap['']) void loadDir('');
  }, [open, workspace, treeMap, loadDir]);

  // Handle incoming open requests from chat links, images, or fileChange tools.
  useEffect(() => {
    if (!openRequest || openRequest.seq === handledSeq.current) return;
    handledSeq.current = openRequest.seq;
    const {target} = openRequest;
    const rawPath = target.path.trim();
    if (!rawPath) return;

    const existing = tabs.find(t => t.key === rawPath || t.requestPath === rawPath || t.data?.path === rawPath);
    const matchedDiff = target.diff || (existing?.data?.path ? changedMap.get(existing.data.path) : undefined) || changedMap.get(rawPath);
    const nextMode: OpenFileTab['viewMode'] = target.preferDiff && matchedDiff ? 'diff' : 'preview';

    if (existing) {
      const nextSeq = existing.reloadSeq + 1;
      setTabs(prev => prev.map(item => item.key === existing.key ? {
        ...item,
        round: target.round,
        line: target.line,
        endLine: target.endLine,
        diff: matchedDiff ?? item.diff,
        viewMode: target.preferDiff && matchedDiff ? 'diff' : (item.data?.kind === 'markdown' ? 'preview' : 'source'),
        loading: true,
        error: undefined,
        reloadSeq: nextSeq,
      } : item));
      setActiveKey(existing.key);
      void fetchTabFile(existing.key, existing.requestPath, nextSeq);
    } else {
      const nextTab: OpenFileTab = {
        key: rawPath,
        requestPath: rawPath,
        round: target.round,
        line: target.line,
        endLine: target.endLine,
        diff: matchedDiff,
        viewMode: nextMode,
        loading: true,
        reloadSeq: 1,
      };
      setTabs(prev => [...prev, nextTab]);
      setActiveKey(rawPath);
      void fetchTabFile(rawPath, rawPath, 1);
    }
    if (width < 560) setShowTree(false);
  }, [openRequest, tabs, changedMap, fetchTabFile, width]);

  // Scroll the selected tab into view inside the horizontal tablist.
  useEffect(() => {
    if (!open || !activeKey) return;
    const el = tablistRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    el?.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
  }, [open, activeKey, tabs.length]);

  const activeTab = tabs.find(t => t.key === activeKey);
  useEffect(()=>setQuote(''),[activeKey,activeTab?.viewMode]);
  const activeDiff = activeTab ? (activeTab.diff || (activeTab.data?.path ? changedMap.get(activeTab.data.path) : undefined) || changedMap.get(activeTab.requestPath)) : undefined;

  useEffect(() => { setZoom('fit'); }, [activeKey]);

  function closeTab(key: string) {
    setTabs(prev => {
      const idx = prev.findIndex(t => t.key === key);
      if (idx < 0) return prev;
      const next = prev.filter(t => t.key !== key);
      if (activeKey === key) {
        const neighbor = next[Math.min(idx, next.length - 1)];
        setActiveKey(neighbor?.key || '');
        if (!next.length) setShowTree(true);
      }
      return next;
    });
  }

  function reloadActive() {
    if (!activeTab) return;
    const nextSeq = activeTab.reloadSeq + 1;
    setTabs(prev => prev.map(item => item.key === activeTab.key ? {...item, loading: true, error: undefined, reloadSeq: nextSeq} : item));
    void fetchTabFile(activeTab.key, activeTab.requestPath, nextSeq);
  }

  function setViewMode(mode: OpenFileTab['viewMode']) {
    if (!activeTab) return;
    setTabs(prev => prev.map(item => item.key === activeTab.key ? {...item, viewMode: mode} : item));
  }

  async function copyText(kind: 'path'|'content', text: string) {
    if (!text) return;
    window.clearTimeout(copyTimer.current);
    const ok = await copyToClipboard(text);
    setCopied(ok ? kind : '');
    if (ok) copyTimer.current = window.setTimeout(() => setCopied(''), 1600);
  }

  const toggleDir = useCallback((dirPath: string) => {
    setExpandedDirs(prev => {
      const nextOpen = !prev[dirPath];
      if (nextOpen && !treeMap[dirPath]) void loadDir(dirPath);
      return {...prev, [dirPath]: nextOpen};
    });
  }, [treeMap, loadDir]);

  const refreshTree = useCallback(() => {
    dirEpochRef.current += 1;
    setTreeMap({});
    setExpandedDirs({});
    void loadDir('', true);
  }, [loadDir]);

  const openTreeFile = useCallback((path: string, diff?: string, preferDiff = false, round?:number) => {
    onOpenFile({path, diff, preferDiff, round});
    if (widthRef.current < 560) setShowTree(false);
  }, [onOpenFile]);

  function clampWidth(next: number) {
    const maxW = Math.max(360, Math.min(960, Math.floor((window.innerWidth || 1280) * 0.65)));
    return Math.max(320, Math.min(next, maxW));
  }

  if (!open) return null;

  const wikiRoute = workspace === 'Wiki' && activeTab?.data?.path ? library.pathRoutes.get(activeTab.data.path) : undefined;
  const maxWidth = typeof window !== 'undefined' ? Math.max(360, Math.min(960, Math.floor(window.innerWidth * 0.65))) : 760;

  return <>
    <button type="button" className="agent-files-backdrop" aria-label="关闭文件预览栏" onClick={onClose}/>
    <aside ref={paneRef} id="agent-files-pane" className="agent-files-pane" aria-label="项目文件与预览" style={{width: `${width}px`}}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整文件预览栏宽度，可使用左右方向键"
        aria-valuemin={320}
        aria-valuemax={maxWidth}
        aria-valuenow={width}
        tabIndex={0}
        className={'file-resize-handle' + (dragging ? ' dragging' : '')}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.preventDefault();
          dragStart.current = {x: event.clientX, w: widthRef.current};
          setDragging(true);
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }}
        onPointerMove={event => {
          if (!dragStart.current) return;
          const delta = dragStart.current.x - event.clientX;
          onWidthChange(clampWidth(dragStart.current.w + delta));
        }}
        onLostPointerCapture={() => {
          dragStart.current = null;
          setDragging(false);
          localStorage.setItem('wiki.agentFilesWidth', String(widthRef.current));
        }}
        onPointerUp={() => {
          if (!dragStart.current) return;
          dragStart.current = null;
          setDragging(false);
          localStorage.setItem('wiki.agentFilesWidth', String(widthRef.current));
        }}
        onKeyDown={event => {
          if (event.key === 'ArrowLeft') {
            event.preventDefault();
            const next = clampWidth(widthRef.current + 24);
            onWidthChange(next);
            localStorage.setItem('wiki.agentFilesWidth', String(next));
          } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            const next = clampWidth(widthRef.current - 24);
            onWidthChange(next);
            localStorage.setItem('wiki.agentFilesWidth', String(next));
          } else if (event.key === 'Home') {
            event.preventDefault();
            const next = clampWidth(320);
            onWidthChange(next);
            localStorage.setItem('wiki.agentFilesWidth', String(next));
          } else if (event.key === 'End') {
            event.preventDefault();
            const next = clampWidth(maxWidth);
            onWidthChange(next);
            localStorage.setItem('wiki.agentFilesWidth', String(next));
          }
        }}
      />

      <header className="file-pane-header">
        <button type="button" className={'file-pane-icon' + (showTree ? ' active' : '')}
          aria-label={showTree ? '收起目录树' : '展开目录树'}
          aria-pressed={showTree}
          title={showTree ? '收起目录树' : '展开目录树'}
          onClick={() => setShowTree(v => !v)}>
          <Icon name="sidebar" size={15}/>
        </button>

        {tabs.length > 0 ? <div ref={tablistRef} className="file-tablist" role="tablist" aria-label="已打开的文件"
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            const idx = tabs.findIndex(t => t.key === activeKey);
            if (idx < 0) return;
            event.preventDefault();
            const nextIdx = event.key === 'Home' ? 0
              : event.key === 'End' ? tabs.length - 1
                : (idx + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
            const nextKey = tabs[nextIdx].key;
            setActiveKey(nextKey);
            requestAnimationFrame(() => {
              tablistRef.current?.querySelector<HTMLButtonElement>(`[data-tab-key="${CSS.escape(nextKey)}"]`)?.focus();
            });
          }}>
          {tabs.map(tab => {
            const active = tab.key === activeKey;
            const title = tab.data?.name || baseName(tab.requestPath);
            const pathHint = tab.data?.path || tab.requestPath;
            return <div key={tab.key} className={'file-tab-wrap' + (active ? ' active' : '')}>
              <button type="button" role="tab" data-tab-key={tab.key}
                className="file-tab" aria-selected={active} tabIndex={active ? 0 : -1}
                title={pathHint}
                onClick={() => setActiveKey(tab.key)}>
                <Icon name={fileIcon(tab.data?.kind, title)} size={13}/>
                <span className="file-tab-label">{title}</span>
              </button>
              <button type="button" className="file-tab-close" aria-label={'关闭 ' + title}
                onClick={event => { event.stopPropagation(); closeTab(tab.key); }}>
                <Icon name="close" size={11}/>
              </button>
            </div>;
          })}
        </div> : <div className="file-pane-title">
          <Icon name="project" size={15}/>
          <span>{workspace}</span>
        </div>}

        <button type="button" className="file-pane-icon" aria-label="关闭文件栏" title="关闭文件栏 (])" onClick={onClose}>
          <Icon name="close" size={15}/>
        </button>
      </header>

      <ReviewNotes notes={notes} setNotes={setNotes} onAppend={onAppend}/>
      <div className={'file-pane-body' + (showTree ? ' with-tree' : '') + (!activeTab ? ' tree-only' : '')}>
        {(showTree || !activeTab) && <FileTree
          workspace={workspace}
          changedFiles={changedFiles}
          changedMap={changedMap}
          treeMap={treeMap}
          expandedDirs={expandedDirs}
          activePath={activeTab?.data?.path}
          activeKey={activeKey}
          onToggleDir={toggleDir}
          onRefresh={refreshTree}
          onOpenTreeFile={openTreeFile}
        />}

        {activeTab && <div className="file-viewer-main" role="tabpanel" aria-label={activeTab.data?.name || baseName(activeTab.requestPath)}>
          <div className="file-viewer-bar">
            <span className="file-breadcrumb" title={activeTab.data?.path || activeTab.requestPath}>
              {activeTab.data?.path || activeTab.requestPath}
              {activeTab.line ? `:${activeTab.line}${activeTab.endLine && activeTab.endLine !== activeTab.line ? '-' + activeTab.endLine : ''}` : ''}
            </span>
            <div className="file-viewer-actions">
              {(activeTab.data?.kind === 'markdown' || activeDiff) && <div className="file-segmented" role="group" aria-label="视图切换">
                {activeTab.data?.kind === 'markdown' && <>
                  <button type="button" aria-pressed={activeTab.viewMode === 'preview'} onClick={() => setViewMode('preview')}>预览</button>
                  <button type="button" aria-pressed={activeTab.viewMode === 'source'} onClick={() => setViewMode('source')}>源码</button>
                </>}
                {activeTab.data?.kind !== 'markdown' && activeDiff && <button type="button" aria-pressed={activeTab.viewMode !== 'diff'} onClick={() => setViewMode('source')}>文件</button>}
                {activeDiff && <button type="button" aria-pressed={activeTab.viewMode === 'diff'} onClick={() => setViewMode('diff')}>改动</button>}
              </div>}
              {activeTab.data?.kind === 'image' && activeTab.viewMode !== 'diff' && <div className="file-segmented" role="group" aria-label="图片缩放">
                <button type="button" aria-pressed={zoom === 'fit'} onClick={() => setZoom('fit')}>适应</button>
                <button type="button" aria-pressed={zoom === 'actual'} onClick={() => setZoom('actual')}>100%</button>
              </div>}
              <button type="button" className="file-bar-btn" title="重新加载文件" aria-label="重新加载文件" onClick={reloadActive}>
                <Icon name="refresh" size={13}/>
              </button>
              <button type="button" className="file-bar-btn" title="复制路径" aria-label="复制路径"
                onClick={() => void copyText('path', activeTab.data?.path || activeTab.requestPath)}>
                <Icon name={copied === 'path' ? 'check' : 'link'} size={13}/>
              </button>
              {activeTab.data?.content !== undefined && <button type="button" className="file-bar-btn" title="复制文件内容" aria-label="复制文件内容"
                onClick={() => void copyText('content', activeTab.data?.content || '')}>
                <Icon name={copied === 'content' ? 'check' : 'copy'} size={13}/>
              </button>}
              {wikiRoute && <a className="file-wiki-link" href={href(wikiRoute)} title="在 Wiki 阅读器中打开">
                Wiki<Icon name="external" size={11}/>
              </a>}
            </div>
          </div>

          {quote&&<button onMouseDown={e=>e.preventDefault()} onClick={()=>{
            onAppend?.('来自 '+activeTab.requestPath+'\n> '+quote.replaceAll('\n','\n> '));
            setQuote('');
          }}>引用选区到对话</button>}
          <div className="file-viewer-content" ref={contentRef}>
            {activeTab.viewMode === 'diff' && activeDiff ? <DiffView diff={activeDiff} onComment={line=>{
              const changeRound=activeTab.round??[...changedFiles].reverse().find(f=>f.diff===activeDiff&&f.path===activeTab.requestPath)?.round;
              const anchor=(changeRound?'第 '+changeRound+' 轮 · ':'')+activeTab.requestPath+' · '+line;
              setNotes?.([...notes,{anchor,text:''}]);
            }}/> : activeTab.loading ? <div className="file-empty-state">
              <span className="thinking-dots" aria-hidden="true"><i/><i/><i/></span>
              <p>正在读取文件…</p>
            </div> : activeTab.error ? <div className="file-error-box">
              <div className="agent-error" role="alert">{activeTab.error}</div>
              <button type="button" onClick={reloadActive}>重试</button>
            </div>
              : activeTab.data?.kind === 'image' ? <ImageView workspace={workspace} file={activeTab.data} reloadSeq={activeTab.reloadSeq} zoom={zoom} onZoom={setZoom}/>
              : activeTab.data?.kind === 'markdown' && activeTab.viewMode !== 'source' ? <div className="file-markdown-wrap">
                <Markdown text={activeTab.data.content || ''} path={activeTab.data.path} library={library} agentWorkspace={workspace} onOpenFile={onOpenFile}/>
              </div>
              : activeTab.data?.kind === 'code' || (activeTab.data?.kind === 'markdown' && activeTab.viewMode === 'source') ? <CodeView
                content={activeTab.data.content || ''} language={activeTab.data.language} line={activeTab.line} endLine={activeTab.endLine}/>
              : activeTab.data?.kind === 'too_large' ? <div className="file-empty-state">
                <Icon name="file" size={24}/>
                <p>文件较大（{formatBytes(activeTab.data.size)}），暂不直接预览</p>
                <small>文本预览上限为 {formatBytes(activeTab.data.limit || 1_000_000)}</small>
              </div>
              : activeTab.data?.kind === 'binary' ? <div className="file-empty-state">
                <Icon name="file" size={24}/>
                <p>二进制文件，暂不支持文本预览</p>
                <small>{activeTab.data.name} · {formatBytes(activeTab.data.size)}</small>
              </div> : null}
          </div>
        </div>}
      </div>
    </aside>
  </>;
}
