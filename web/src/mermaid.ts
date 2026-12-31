import mermaid from 'mermaid';

let nextId=0;
let activeTheme='';

function currentTheme(){
  const explicit=document.documentElement.dataset.theme;
  if(explicit==='dark')return 'dark';
  if(explicit==='light')return 'default';
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches?'dark':'default';
}

export async function renderDiagram(source: string) {
  const theme=currentTheme();
  if(theme!==activeTheme){
    mermaid.initialize({startOnLoad:false,securityLevel:'strict',suppressErrorRendering:true,theme});
    activeTheme=theme;
  }
  const container=document.createElement('div');
  container.style.cssText='position:absolute;left:-100000px;top:0;visibility:hidden';
  document.body.append(container);
  try {
    const {svg}=await mermaid.render(`wiki-mermaid-${++nextId}`,source,container);
    return svg;
  } finally {
    container.remove();
  }
}
