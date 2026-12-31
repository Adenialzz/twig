const paths = {
  archive: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  refresh: 'M20 11a8 8 0 0 0-14-4L3 10m0-6v6h6m-5 3a8 8 0 0 0 14 4l3-3m0 6v-6h-6',
  note: 'M12 4H4v16h15v-8M10 15l1-4 8-8 3 3-8 8z',
  journal: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  home: 'M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1z',
  library: 'M5 4h4v16H5zM10 4h4v16h-4zM15.5 4.8l3.6-.9 3.4 15.6-3.6.8z',
  underline: 'M7 4v7a5 5 0 0 0 10 0V4M5 21h14',
  comment: 'M4 5h16v10H9l-5 4zM8 9h8M8 12h5',
  graph: 'M6 7a2 2 0 1 0 0-.01M18 6a2 2 0 1 0 0-.01M12 18a2 2 0 1 0 0-.01M7.6 8.2l3.2 7.8M16.6 7.6l-3.4 8.6M8 6.4h8',
  agent: 'M12 3v3M12 18v3M3 12h3M18 12h3M6.3 6.3l2.1 2.1M15.6 15.6l2.1 2.1M6.3 17.7l2.1-2.1M15.6 8.4l2.1-2.1',
  collection: 'M4 7h16v12H4zM7 4h10M9 11h6',
  project: 'M3 7h7l2 2h9v10H3z',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M15.5 15.5 21 21',
  chevron: 'm9 6 6 6-6 6',
  up: 'm6 15 6-6 6 6',
  down: 'm6 9 6 6 6-6',
  sidebar: 'M4 5h16v14H4zM9 5v14',
  dock: 'M4 5h16v14H4zM14 5v14',
  menu: 'M4 7h16M4 12h16M4 17h16',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5H5V6h5',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  back: 'M19 12H5M11 6l-6 6 6 6',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5',
  system: 'M4 5h16v11H4zM9 20h6M12 16v4',
  close: 'M6 6l12 12M18 6 6 18',
  bolt: 'M14 2 4 14h7l-1 8 10-12h-7z',
  send: 'M12 20V4m-7 7 7-7 7 7',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  shrink: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  history: 'M4 12a8 8 0 1 0 2.4-5.7L4 8.5M4 4v4.5h4.5M12 8v4l3 2',
  card: 'M3 5h18v14H3zM3 9h18M7 13h7M7 16h4',
  translation: 'M3 6h12M9 3v3M12 6c-1 5-4 9-9 11M6 9c1 3 3 5 6 7M12 21l5-12 5 12M14 17h6',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  bold: 'M7 4h6a4 4 0 0 1 0 8H7zM7 12h7a4 4 0 0 1 0 8H7z',
  italic: 'M10 4h9M5 20h9M15 4 9 20',
  strike: 'M17 5c-1-1-2.5-2-5-2-3 0-5 1.8-5 4 0 2.5 2.5 3.4 5 4M7 18c1 1.8 3 3 5.5 3 3 0 5-1.6 5-4 0-1.2-.6-2.2-1.6-3M3 12h18',
  code: 'm8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16',
  bullet: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  ordered: 'M10 6h10M10 12h10M10 18h10M4 3h1v6M3 9h4M3 14a2 2 0 0 1 4 0c0 1-4 4-4 5h4',
  task: 'M9 6h11M9 12h11M9 18h11m-17-7 2 2 3-4M3 5h3M3 18h3',
  quote: 'M4 7h6v6H5c0 3 1 4 3 5M14 7h6v6h-5c0 3 1 4 3 5',
  table: 'M3 4h18v16H3zM3 9h18M3 14h18M9 4v16M15 4v16',
  link: 'M10 13a5 5 0 0 0 7 .2l3-3a4.5 4.5 0 0 0-6.4-6.4l-2 2M14 11a5 5 0 0 0-7-.2l-3 3a4.5 4.5 0 0 0 6.4 6.4l2-2',
  image: 'M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 6M15 8h.01',
  formula: 'M19 4H6l7 8-7 8h13M19 4v3M19 20v-3',
  undo: 'M9 5 4 10l5 5M4 10h10a6 6 0 0 1 0 12',
  redo: 'm15 5 5 5-5 5M20 10H10a6 6 0 0 0 0 12',
  more: 'M5 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2M19 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2',
  edit: 'm4 16-1 5 5-1L20 8l-4-4zM13 7l4 4',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12M15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0',
  help: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M9.5 8a2.5 2.5 0 1 1 3.8 2.1c-1.3.8-1.3 1.2-1.3 2.9M12 17h.01',
  check: 'm5 12 4 4L19 6',
  copy: 'M9 9h10v10H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  arrowDown: 'M12 4v16m-7-7 7 7 7-7',
  terminal: 'm5 7 5 5-5 5M12 17h7',
  alert: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 8v5M12 16h.01',
};
export type IconName = keyof typeof paths;
export function Icon({name, size = 16}: {name: IconName; size?: number}) {
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}
export function BrandMark() {
  return <svg className="brand-mark-svg" viewBox="0 0 64 64" width="32" height="32" aria-hidden="true">
    <path className="brand-spark" d="M32 9.5 L33.6 13.4 L37.5 15 L33.6 16.6 L32 20.5 L30.4 16.6 L26.5 15 L30.4 13.4 Z"/>
    <path d="M16 24 Q24 22 32 27 Q40 22 48 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" opacity="0.45"/>
    <path d="M16 24 L22.5 47 L32 34 L41.5 47 L48 24" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="M32 27 L32 34" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" opacity="0.55"/>
    <circle cx="16" cy="24" r="3.6" fill="currentColor"/>
    <circle cx="32" cy="34" r="3.8" fill="currentColor"/>
    <circle cx="48" cy="24" r="3.6" fill="currentColor"/>
    <circle cx="22.5" cy="47" r="2.6" fill="currentColor"/>
    <circle cx="41.5" cy="47" r="2.6" fill="currentColor"/>
  </svg>;
}
