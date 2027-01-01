// Runs in WKContentWorld.defaultClient, only for an article's main frame.
(() => {
  const send = data => window.webkit.messageHandlers.reading.postMessage(data);
  const pane = () => document.getElementById('reader');
  const versions = () => [...document.querySelectorAll('#reader .view-tabs a')].filter(a => !a.pathname.endsWith('/note'));
  const overlay = () => !!document.querySelector('dialog[open], #reader .annotations-panel, #reader .annotation-toolbar');
  let lastState, pending, hidden = false, revealY = 0, selectedText = '';
  function sizeImage(img) {
    if (!img.matches('#reader .prose img[loading="lazy"]:not(.inline-icon,[width],[height],[data-sized])')) return;
    const reader = pane();
    const block = img.closest('p') || img;
    const before = block.getBoundingClientRect().bottom;
    img.dataset.sized = '';
    // 图片在阅读位置上方时，以其下方的正文为锚点，扣除 WebKit 已补偿的位移。
    if (reader.scrollTop > 0 && before <= reader.getBoundingClientRect().top + reader.clientHeight * 0.65) {
      const delta = block.getBoundingClientRect().bottom - before;
      if (delta) {
        const y = reader.scrollTop;
        reader.scrollTo({top: y + delta, behavior: 'instant'});
        revealY += reader.scrollTop - y;
      }
    }
    schedule();
  }
  for (const event of ['load', 'error']) {
    document.addEventListener(event, e => {
      if (e.target instanceof HTMLImageElement) sizeImage(e.target);
    }, true);
  }
  document.querySelectorAll('#reader .prose img[src]').forEach(img => {
    if (img.complete) sizeImage(img);
  });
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
    const reader = event.target;
    const y = Math.max(0, Math.min(reader.scrollTop, reader.scrollHeight - reader.clientHeight));
    if (y <= 1) {
      hidden = false;
      revealY = 0;
    } else if (!hidden) {
      revealY = Math.min(revealY, y);
      if (y - revealY >= 48) hidden = true;
    }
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
    if (target.closest('.reader-inner') && !target.closest('a,button,mark,summary,input,textarea,pre,code,table,.table-scroll,.katex-display,.mermaid-diagram,[contenteditable],.annotations-panel,.annotation-toolbar') && getSelection()?.isCollapsed && !overlay()) {
      hidden = !hidden;
      revealY = pane().scrollTop;
      schedule();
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
      hidden = false; revealY = 0;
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
