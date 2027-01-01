import {build} from 'vite';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = resolve(process.argv[2]);
await build({
  root, configFile: false, publicDir: false,
  define: {'process.env.NODE_ENV': '"production"'},
  build: {
    target: 'safari17', outDir, emptyOutDir: false,
    lib: {entry: resolve(root, 'ios-editor/mobile.js'), formats: ['iife'], name: 'TwigEditor', fileName: () => 'Editor.js', cssFileName: 'Editor'},
  },
});
