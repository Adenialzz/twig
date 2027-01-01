import {createEditor} from '../src/reader/editorRuntime';
import 'katex/dist/katex.min.css';
import '../src/reader/editor.css';
import './mobile.css';

const send = message => window.webkit.messageHandlers.editor.postMessage(message);
let editor;
export async function open(value) {
  editor = await createEditor(document.querySelector('main'), {
    value, path: 'note.md', label: '正文', placeholder: '开始写作…', disabled: false,
    onChange: text => send({text}),
    onNotice: notice => send({notice}),
    onPendingChange: pending => send({pending}),
  });
  if (editor.reason) return editor.reason;
  document.addEventListener('click', event => {
    if (event.target.closest('a')) event.preventDefault();
  }, true);
  return '';
}
export function command(action) {
  if (action === 'focus') editor.focusStart();
  else if (action === 'link' || action === 'math') editor.insertInPlace(action);
  else editor.run(action);
}
export function commit() {
  if (!editor.commit()) return false;
  return editor.read();
}

document.addEventListener('focusin', () => send({focused: true}));
document.addEventListener('focusout', () => requestAnimationFrame(() => {
  if (document.activeElement === document.body) send({focused: false});
}));
