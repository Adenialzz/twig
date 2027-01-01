// Runs in WKContentWorld.defaultClient, only for an article's main frame.
(() => {
  const send = data => window.webkit.messageHandlers.reading.postMessage(data);
  const pane = () => document.getElementById('reader');
  const versions = () => [...document.querySelectorAll('#reader .view-tabs a')].filter(a => !a.pathname.endsWith('/note'));
  const overlay = () => !!document.querySelector('dialog[open], #reader .annotations-panel, #reader .annotation-toolbar');
  let lastState, pending, hidden = false, previous = 0, selectedText = '';
  document.addEventListener('selectionchange', () => {
    const selection = getSelection();
    if (selection?.isCollapsed || !selection?.anchorNode?.parentElement?.closest('#reader .prose')) return;
    selectedText = selection.toString();
    // iOS updates the selected range after touchend when moving a selection handle.
    selection.anchorNode.parentElement.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
  });
  function sync() {
    pending = false;
    const reader = pane();
    if (!reader) return;
    const links = versions();
    const selected = links.find(a => a.classList.contains('active'));
    const state = {
      version: selected?.textContent || '', versions: links.map(a => a.textContent),
      toc: !!reader.closest('.reader-shell')?.querySelector('.toc-open'),
      annotations: !!reader.querySelector('.reader-annotations button'),
      related: !!reader.querySelector('.related'), overlay: overlay(),
      hidden, percent: Math.max(0, Math.min(100, Math.round(reader.scrollTop * 100 / Math.max(1,reader.scrollHeight-reader.clientHeight))))
    };
    const key = JSON.stringify(state);
    if (key !== lastState) { send(state); lastState = key; }
  }
  function schedule() {
    if (!pending) { pending = true; requestAnimationFrame(sync); }
  }
  new MutationObserver(schedule).observe(document, {childList:true, subtree:true, attributes:true, attributeFilter:['open','aria-current']});
  document.addEventListener('scroll', event => {
    if (event.target !== pane()) return;
    const y = Math.max(0, event.target.scrollTop);
    if (y < 20 || y < previous - 10) hidden = false;
    else if (y > previous + 16) hidden = true;
    if (Math.abs(y - previous) > 16 || y < 20) previous = y;
    schedule();
  }, true);
  document.addEventListener('click', event => {
    const target = event.target;
    if (target.closest('.annotation-locate')) {
      setTimeout(() => pane()?.querySelector('.annotation-heading button')?.click(), 0);
      return;
    }
    if (target.closest('.annotation-toolbar button')?.textContent.includes('提问')) {
      event.preventDefault(); event.stopImmediatePropagation();
      send({quote: getSelection()?.toString() || selectedText});
      return;
    }
    const link = target.closest('a[href]');
    if (link && !link.closest('.view-tabs,.toc-links') && !link.hasAttribute('data-scroll') && !link.getAttribute('href').startsWith('#')) {
      const url = new URL(link.href);
      if (url.origin === location.origin && /^\/(doc|topic|library)\//.test(url.pathname + '/')) {
        event.preventDefault(); event.stopImmediatePropagation();
        send({route: url.pathname + url.search});
      }
      return;
    }
    if (target.matches('.prose img') && !link) {
      const dialog = document.createElement('dialog');
      dialog.className = 'picture';
      const close = document.createElement('button');
      close.textContent = '×'; close.ariaLabel = '关闭图片';
      dialog.append(target.cloneNode(), close);
      dialog.addEventListener('click', () => dialog.close());
      dialog.addEventListener('close', () => dialog.remove());
      document.body.append(dialog); dialog.showModal();
      return;
    }
    if (target.closest('.reader-inner') && !target.closest('a,button,mark,summary,input,textarea,pre,code,[contenteditable],.annotations-panel,.annotation-toolbar') && getSelection()?.isCollapsed && !overlay()) {
      hidden = !hidden; schedule();
    }
  }, true);
  window.twigReader = (action, value) => {
    const reader = pane();
    if (action === 'style') {
      const root = document.documentElement;
      root.dataset.theme = value.dark ? 'dark' : 'light';
      root.style.setProperty('--paper',value.paper);
      root.style.setProperty('--face',value.serif ? 'var(--font-serif)' : 'var(--font-sans)');
      root.style.setProperty('--size',value.size+'px');
      root.style.setProperty('--leading',value.leading);
    } else if (action === 'version') {
      hidden = false; previous = 0;
      versions().find(a => a.textContent === value)?.click();
    } else if (action === 'toc') {
      reader?.closest('.reader-shell')?.querySelector('.toc-open')?.click();
    } else if (action === 'annotations') {
      reader?.querySelector('.reader-annotations button')?.click();
    } else if (action === 'related') {
      reader?.querySelector('.related')?.scrollIntoView({behavior:'smooth'});
    }
    schedule();
  };
  window.twigReader('style', initialStyle);
})();
