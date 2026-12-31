declare module 'markdown-it-texmath' {
  import type {PluginWithOptions} from 'markdown-it';
  import type katex from 'katex';
  const plugin: PluginWithOptions<{
    engine: typeof katex;
    delimiters: string[];
    katexOptions: {throwOnError: boolean; trust: boolean; strict: string};
  }>;
  export default plugin;
}
