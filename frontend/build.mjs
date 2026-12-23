import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const out = '../config_studio/app/www';
const config = await readFile('../config_studio/config.yaml', 'utf8');
const version = /^version: "?([^"\n]+)/m.exec(config)[1];
await rm(out, { recursive: true, force: true });
await mkdir(`${out}/static`, { recursive: true });
const common = { bundle: true, minify: true, target: 'es2022', loader: { '.ttf': 'file' }, assetNames: '[name]-[hash]', legalComments: 'none', logLevel: 'warning' };
await Promise.all([
  build({ ...common, entryPoints: { main: 'src/entry.ts' }, format: 'esm', outdir: `${out}/static` }),
  build({
    ...common, format: 'iife', outdir: `${out}/static`, entryPoints: {
      'editor.worker': 'node_modules/monaco-editor/esm/vs/editor/editor.worker.js',
      'json.worker': 'node_modules/monaco-editor/esm/vs/language/json/json.worker.js',
    },
  }),
]);
await writeFile(`${out}/index.html`, (await readFile('src/index.html', 'utf8')).replaceAll('__VERSION__', version));
await cp('node_modules/monaco-editor/LICENSE', `${out}/static/LICENSE-monaco-editor.txt`);
await cp('node_modules/monaco-editor/ThirdPartyNotices.txt', `${out}/static/NOTICES-monaco-editor.txt`);
