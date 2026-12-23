import { LineCounter, parseAllDocuments, type CollectionTag, type ScalarTag } from 'yaml';
import { monaco } from './monaco';
import { api, type Catalog } from './api';
import { L, debounce, dir } from './util';

// Tags of Home Assistant and ESPHome. They only need to be accepted, not evaluated.
const names = ['secret', 'env_var', 'include', 'include_dir_list', 'include_dir_named', 'include_dir_merge_list',
  'include_dir_merge_named', 'input', 'lambda', 'extend', 'remove', 'force', 'literal'];
const customTags = names.flatMap((name) => [
  { tag: '!' + name, resolve: (s: string) => s } as ScalarTag,
  { tag: '!' + name, collection: 'map' } as CollectionTag,
  { tag: '!' + name, collection: 'seq' } as CollectionTag,
]);

const MAX_LINT = 1_000_000;
export function lint(model: monaco.editor.ITextModel) {
  if (model.isDisposed()) return;
  if (model.getLanguageId() !== 'yaml' || model.getValueLength() > MAX_LINT) {
    monaco.editor.setModelMarkers(model, 'yaml', []);
    return;
  }
  const lines = new LineCounter();
  const docs = parseAllDocuments(model.getValue(monaco.editor.EndOfLinePreference.LF), {
    customTags, lineCounter: lines, prettyErrors: false, logLevel: 'silent',
  });
  const markers: monaco.editor.IMarkerData[] = [];
  for (const doc of Array.isArray(docs) ? docs : []) {
    for (const problem of [...doc.errors, ...doc.warnings]) {
      if (problem.code === 'TAG_RESOLVE_FAILED') continue;
      const from = lines.linePos(problem.pos[0]);
      const to = lines.linePos(Math.max(problem.pos[1], problem.pos[0] + 1));
      const soft = problem.code === 'DUPLICATE_KEY' || problem.name === 'YAMLWarning';
      markers.push({
        severity: soft ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Error,
        message: problem.code === 'DUPLICATE_KEY'
          ? L('Schlüssel kommt doppelt vor, nur der letzte zählt.', 'Duplicate key, only the last one counts.')
          : problem.message,
        source: 'YAML',
        startLineNumber: from.line, startColumn: from.col, endLineNumber: to.line, endColumn: to.col,
      });
    }
  }
  monaco.editor.setModelMarkers(model, 'yaml', markers);
}
export function watch(model: monaco.editor.ITextModel) {
  const later = debounce(() => lint(model), 350);
  model.onDidChangeContent(later);
  model.onDidChangeLanguage(() => lint(model));
  lint(model);
}

// -- Home Assistant completion ------------------------------------------------
let catalog: Catalog = { entities: [], actions: [] };
let loadedAt = 0;
export async function loadCatalog(force = false): Promise<Catalog> {
  if (force || Date.now() - loadedAt > 60_000) {
    loadedAt = Date.now();
    catalog = await api.catalog().catch(() => catalog);
  }
  return catalog;
}
let files: string[] = [];
let filesAt = 0;
export async function allFiles(): Promise<string[]> {
  if (Date.now() - filesAt > 15_000) {
    filesAt = Date.now();
    files = await api.files().catch(() => files);
  }
  return files;
}
export const forgetFiles = () => { filesAt = 0; };

const virtual = (model: monaco.editor.ITextModel) => model.uri.path.slice(1);
/** Path of `to` as seen from folder `from`. */
function relative(from: string, to: string) {
  const a = from.split('/'), b = to.split('/');
  while (a.length && b.length && a[0] === b[0]) { a.shift(); b.shift(); }
  return [...a.map(() => '..'), ...b].join('/');
}

/** Is the list item at `line` below an entity key such as `entity_id:`? */
function underEntityKey(model: monaco.editor.ITextModel, line: number): boolean {
  const indent = model.getLineContent(line).search(/\S/);
  for (let n = line - 1; n > 0 && n > line - 60; n--) {
    const text = model.getLineContent(n);
    const at = text.search(/\S/);
    if (at < 0 || /^\s*(#|- )/.test(text) && at >= indent) continue;
    if (at <= indent) return /^\s*(- )?(entity_id|entity|entities|include_entities|exclude_entities):\s*$/.test(text);
  }
  return false;
}

monaco.languages.registerCompletionItemProvider('yaml', {
  triggerCharacters: [' ', '.', "'", '"', '/'],
  async provideCompletionItems(model, position) {
    const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
    const make = (token: string, items: { label: string; detail?: string; kind: monaco.languages.CompletionItemKind }[]) => ({
      suggestions: items.map((item) => ({
        ...item, insertText: item.label,
        range: new monaco.Range(position.lineNumber, position.column - token.length, position.lineNumber, position.column),
      })),
    });
    const Kind = monaco.languages.CompletionItemKind;
    if (/^\s*#/.test(line)) return { suggestions: [] };

    let match = /!secret\s+(\S*)$/.exec(line);
    if (match) {
      const root = virtual(model).split('/')[0];
      const open = monaco.editor.getModel(monaco.Uri.file(`/${root}/secrets.yaml`));
      const text = open?.getValue() ?? (await api.read(`${root}/secrets.yaml`).catch(() => null))?.content ?? '';
      return make(match[1], [...text.matchAll(/^([\w-]+)\s*:/gm)].map((m) => ({ label: m[1], kind: Kind.Constant })));
    }
    match = /!include\w*\s+(\S*)$/.exec(line);
    if (match) {
      const here = dir(virtual(model)), root = here.split('/')[0];
      const all = (await allFiles()).filter((f) => f.startsWith(root + '/') && /\.ya?ml$/.test(f));
      const folders = line.includes('!include_dir') ? [...new Set(all.map(dir))].filter((d) => d !== here) : all;
      return make(match[1], folders.map((f) => ({ label: relative(here, f), kind: Kind.File })));
    }
    const token = /[a-z0-9_.]*$/i.exec(line)![0];
    const before = line.slice(0, line.length - token.length);
    if (/(^|\s)(action|service):\s*["']?$/.test(before)) {
      return make(token, (await loadCatalog()).actions.map((label) => ({ label, kind: Kind.Method })));
    }
    const entityPlace = /(^|\s)(entity_id|entity|entities):\s*(["']|\[.*)?$/.test(before)
      || /^\s*-\s+["']?$/.test(before) && underEntityKey(model, position.lineNumber)
      || /(states|state_attr|is_state|is_state_attr|has_value|expand|state_translated)\(\s*["']$/.test(before);
    if (entityPlace || token.includes('.')) {
      return make(token, (await loadCatalog()).entities.map((e) => ({ label: e.id, detail: e.name, kind: Kind.Value })));
    }
    return { suggestions: [] };
  },
});

monaco.languages.registerHoverProvider('yaml', {
  async provideHover(model, position) {
    for (const m of model.getLineContent(position.lineNumber).matchAll(/\b[a-z_]+\.[a-z0-9_]+\b/g)) {
      if (position.column < m.index + 1 || position.column > m.index + 1 + m[0].length) continue;
      const entity = (await loadCatalog()).entities.find((e) => e.id === m[0]);
      if (!entity) return null;
      // Names and states come from devices, so keep them out of the Markdown syntax.
      const plain = (s: string) => s.replace(/[\\`*_{}[\]()#+\-.!|<>&]/g, '\\$&');
      return {
        range: new monaco.Range(position.lineNumber, m.index + 1, position.lineNumber, m.index + 1 + m[0].length),
        contents: [{ value: `**${plain(entity.name || entity.id)}**` },
          { value: `${L('Zustand', 'State')}: ${plain(entity.state)} ${plain(entity.unit)}` }],
      };
    }
    return null;
  },
});

// Ctrl+click on "!include file.yaml" opens the file.
export function includeLinks(open: (path: string) => void) {
  monaco.languages.registerLinkProvider('yaml', {
    provideLinks(model) {
      const links: monaco.languages.ILink[] = [];
      const here = dir(virtual(model));
      for (let n = 1; n <= Math.min(model.getLineCount(), 20000); n++) {
        const text = model.getLineContent(n);
        const m = /!include\s+(["']?)([^\s"'#]+)\1/.exec(text);
        if (!m || /^\s*#/.test(text)) continue;
        const start = m.index + m[0].lastIndexOf(m[2]) + 1;
        const target = m[2].startsWith('/config/') ? m[2].slice(1) : `${here}/${m[2]}`;
        const parts: string[] = [];
        for (const part of target.split('/')) {
          if (part === '..') parts.pop(); else if (part && part !== '.') parts.push(part);
        }
        links.push({ range: new monaco.Range(n, start, n, start + m[2].length), url: monaco.Uri.from({ scheme: 'studio', path: '/' + parts.join('/') }) });
      }
      return { links };
    },
  });
  monaco.editor.registerLinkOpener({
    open(uri) {
      if (uri.scheme !== 'studio') return false;
      open(uri.path.slice(1));
      return true;
    },
  });
}
