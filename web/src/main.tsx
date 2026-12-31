import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {App} from './App';
import {applyStoredTheme} from './theme';
import 'katex/dist/katex.min.css';
import 'markdown-it-texmath/css/texmath.css';
import './app.css';
import './reader/reader.css';
import './graph/graph.css';
import './agent/agent.css';

import {migrateLegacyLink} from './route';
import {restoreDesktop} from './desktop';

import {api,errorMessage} from './api';
import {bindLibrary} from './libraryScope';
import type {LibraryData} from './types';

applyStoredTheme();
const root=createRoot(document.getElementById('root')!);
async function start(){
  root.render(<div className="loading">正在打开你的知识书房…</div>);
  try{
    const initial=await api<LibraryData>('/api/library');
    bindLibrary(initial);
    migrateLegacyLink();
    restoreDesktop();
    root.render(<StrictMode><App initial={initial}/></StrictMode>);
  }catch(error){
    root.render(<div className="empty error"><h2>知识库加载失败</h2><p>{errorMessage(error)}</p>
      <button onClick={()=>void start()}>重试</button></div>);
  }
}
void start();
