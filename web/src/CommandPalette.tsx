import {useEffect, useMemo, useRef, useState} from 'react';
import {Icon, type IconName} from './Icon';
import {label,readingRoute} from './library';
import {href, navigate} from './route';
import {useSearch} from './useSearch';
import {Highlight} from './Search';
import {recentReads, viewNames} from './reader/recentReads';
import type {Library, Route} from './types';

interface Entry {
  key: string; title: string; detail?: string; snippet?: string; highlights?: [number, number][];
  route: Route; icon?: IconName;
}

// 全局跳转：空查询列出入口与主题，输入后复用服务端 BM25 搜索。
export function CommandPalette({library, onClose,onSelect=navigate}: {library: Library;onSelect?:(route:Route)=>void; onClose: () => void}) {
  const [text, setText] = useState(''), [query, setQuery] = useState(''), [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open && typeof el.showModal === 'function') {
      try { el.showModal(); } catch { /* jsdom fallback */ }
    }
    input.current?.focus();
    return () => { if (el?.open) el.close(); };
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 150);
    return () => clearTimeout(timer);
  }, [text]);
  const search = useSearch(library, {q: query});
  const documents = useMemo(() => new Map(library.documents.map(doc => [doc.doc_id, doc])), [library.documents]);
  const entries: Entry[] = useMemo(() => {
    if (!query) {
      return recentReads().flatMap(read => {
        const doc = documents.get(read.doc_id);
        if(!doc)return [];
        const route=readingRoute(library,doc);
        return [{key: doc.doc_id, title: doc.title, detail: viewNames[route.view], route, icon: 'history' as const}];
      }).slice(0, 8);
    }
    const items: Entry[] = search.hits.slice(0, 12).flatMap(hit => {
      const doc = documents.get(hit.doc_id);
      return doc ? [{key: doc.doc_id, title: doc.title, detail: label(doc), snippet: hit.snippet, highlights: hit.highlights, route: readingRoute(library,doc), icon: 'file' as const}] : [];
    });
    if (search.hits.length > 12) {
      items.push({key: 'view-all', title: `查看全部 ${search.hits.length} 条匹配结果`, route: {page: 'library', q: query}, icon: 'search'});
    }
    return items;
  }, [query, search.hits, documents, library]);
  const current = Math.min(index, Math.max(0, entries.length - 1));
  useEffect(() => {setIndex(0);}, [query]);
  useEffect(() => {document.getElementById('palette-option-' + current)?.scrollIntoView({block: 'nearest'});}, [current]);
  function open(entry?: Entry) {
    if (!entry) return;
    onClose();
    onSelect(entry.route);
  }
  return <dialog ref={dialog} className="palette-dialog" aria-label="快速跳转"
    onCancel={event => {event.preventDefault(); onClose();}}
    onClick={event => {if (event.target === event.currentTarget) onClose();}}>
    <div className="palette">
      <div className="palette-input"><Icon name="search" size={18}/>
        <input ref={input} type="text" aria-label="快速跳转" placeholder="搜索全库资料…" value={text} autoComplete="off"
          aria-controls="palette-options" aria-activedescendant={entries.length ? 'palette-option-' + current : undefined}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') {event.preventDefault(); onClose();}
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (entries.length) setIndex((current + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length);
            }
            if (event.key === 'Enter') {event.preventDefault(); open(entries[current]);}
          }}/>
        <kbd>Esc</kbd>
      </div>
      {(query || entries.length > 0) && <div className="palette-label">{query ? search.loading ? '正在搜索…' : `匹配资料 · ${search.hits.length}` : '最近阅读'}</div>}
      <div id="palette-options" className="palette-options" role="listbox" aria-label="跳转选项">
        {entries.map((entry, i) => <a key={entry.key} id={'palette-option-' + i} role="option" aria-selected={i === current}
          className={'palette-option' + (i === current ? ' selected' : '')} href={href(entry.route)}
          onMouseMove={() => setIndex(i)} onClick={event => {event.preventDefault(); open(entry);}}>
          {entry.icon && <Icon name={entry.icon}/>}
          <span className="palette-main">
            <span className="palette-title">{entry.title}</span>
            {entry.snippet && <span className="palette-snippet"><Highlight text={entry.snippet} ranges={entry.highlights}/></span>}
          </span>
          {entry.detail && <small>{entry.detail}</small>}
        </a>)}
        {search.error && <p className="palette-empty" role="alert">搜索失败：{search.error}</p>}
        {!query && !entries.length && <p className="palette-empty">输入关键词搜索全库资料</p>}
        {query && !search.loading && !search.error && !entries.length && <p className="palette-empty">没有匹配的资料</p>}
      </div>
      <div className="palette-footer"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 打开</span></div>
    </div>
  </dialog>;
}
