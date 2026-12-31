import {useCallback,useEffect,useRef,useState,type MouseEvent,type RefObject} from 'react';

const INTERACTIVE = 'a,button,input,textarea,select,label,summary,mark,pre,code,.reader-bar,.citation-popover,.immersive-exit,[contenteditable]';

function supportsNativeScrollProgress(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('animation-timeline', 'scroll()');
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

export function useReadingChrome(
  pane: RefObject<HTMLElement | null>,
  progress: RefObject<HTMLElement | null>,
  options: {
    enabled: boolean;
    immersive: boolean;
    resetKey?: string;
    onChromeHiddenChange?: (hidden: boolean) => void;
  },
) {
  const {enabled, immersive, resetKey, onChromeHiddenChange} = options;
  const [scrollHidden, setScrollHidden] = useState(false);
  const [hoverReveal, setHoverReveal] = useState(false);
  const [tapReveal, setTapReveal] = useState(false);
  const lastY = useRef(0);
  const anchorY = useRef(0);

  useEffect(() => {
    setScrollHidden(false);
    setHoverReveal(false);
    setTapReveal(false);
    lastY.current = 0;
    anchorY.current = 0;
    if (progress.current && !supportsNativeScrollProgress()) {
      progress.current.style.transform = 'scaleX(0)';
    }
  }, [enabled, resetKey, progress]);

  useEffect(() => {
    setHoverReveal(false);
    setTapReveal(false);
  }, [immersive]);

  useEffect(() => {
    const el = pane.current;
    if (!enabled || !el) return;
    const nativeProgress = supportsNativeScrollProgress();
    const reduced = prefersReducedMotion();
    const updateProgress = (y: number, maxScroll: number) => {
      if (nativeProgress || reduced || !progress.current) return;
      const ratio = maxScroll > 0 ? y / maxScroll : 0;
      progress.current.style.transform = `scaleX(${ratio})`;
    };
    const initMax = Math.max(0, el.scrollHeight - el.clientHeight);
    const initY = Math.max(0, Math.min(el.scrollTop, initMax));
    lastY.current = initY;
    anchorY.current = initY;
    updateProgress(initY, initMax);

    const onScroll = () => {
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      const y = Math.max(0, Math.min(el.scrollTop, maxScroll));
      updateProgress(y, maxScroll);
      const prev = lastY.current;
      if (y === prev) return;
      if ((y > prev && prev < anchorY.current) || (y < prev && prev > anchorY.current)) {
        anchorY.current = prev;
      }
      lastY.current = y;
      const barHeight = parseFloat(el.style.getPropertyValue('--reader-bar-height')) || 52;
      const threshold = Math.max(barHeight, 56);
      if (y <= threshold) {
        anchorY.current = y;
        setScrollHidden(false);
        return;
      }
      if (y - anchorY.current >= 14) {
        anchorY.current = y;
        setScrollHidden(true);
        setTapReveal(false);
      } else if (anchorY.current - y >= 10) {
        anchorY.current = y;
        setScrollHidden(false);
      }
    };
    el.addEventListener('scroll', onScroll, {passive: true});
    return () => el.removeEventListener('scroll', onScroll);
  }, [pane, progress, enabled, resetKey]);

  useEffect(() => {
    if (!enabled) return;
    if (!immersive && !scrollHidden) return;
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      const top = immersive ? 0 : (pane.current?.getBoundingClientRect().top ?? 0);
      const relY = event.clientY - top;
      if (relY >= 0 && relY <= 52) setHoverReveal(true);
      else if (relY > 110 || relY < -10) setHoverReveal(false);
    };
    window.addEventListener('pointermove', onPointerMove, {passive: true});
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, [enabled, immersive, scrollHidden, pane]);

  const onReaderClick = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!immersive || !enabled) return;
    if (window.getSelection()?.toString()) return;
    if ((event.target as Element | null)?.closest(INTERACTIVE)) return;
    setTapReveal(open => !open);
  }, [immersive, enabled]);

  const chromeHidden = enabled && (immersive ? !(hoverReveal || tapReveal) : scrollHidden && !hoverReveal);

  useEffect(() => {
    onChromeHiddenChange?.(chromeHidden);
    return () => onChromeHiddenChange?.(false);
  }, [chromeHidden, onChromeHiddenChange]);

  return {chromeHidden, onReaderClick};
}
