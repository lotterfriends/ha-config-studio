import { monaco } from './monaco';
import { ApiError, api, type FileData } from './api';
import { $, L, base, button, bytes, dir, fileIcon, h, icon, within } from './util';
import { ask, fail, menu } from './ui';
import { isDark, recall, settings, store } from './settings';
import { watch } from './yaml';

export interface Tab {
  path: string; data: FileData; etag: string | null;
  model: monaco.editor.ITextModel | null; saved: number;
  view: monaco.editor.ICodeEditorViewState | null; stale: boolean; saving: Promise<boolean> | null;
}
export const tabs: Tab[] = [];
export let active: Tab | null = null;
let changed = () => {};
let selected: (path: string) => void = () => {};
export const onTabs = (update: () => void, select: (path: string) => void) => { changed = update; selected = select; };

function defineThemes() {
  monaco.editor.defineTheme('studio-dark', {
    base: 'vs-dark', inherit: true, rules: [
      { token: 'type.yaml', foreground: '9CDCFE' }, { token: 'string.yaml', foreground: 'CE9178' },
      { token: 'tag.yaml', foreground: 'C586C0' },
    ],
    colors: {
      'editor.background': '#1f1f1f', 'editor.foreground': '#cccccc', 'editorLineNumber.foreground': '#6e7681',
      'editorLineNumber.activeForeground': '#cccccc', 'editorGutter.background': '#1f1f1f',
      'editorWidget.background': '#202020', 'focusBorder': '#0078d4', 'input.background': '#313131',
      'editorIndentGuide.background1': '#333333', 'minimap.background': '#1f1f1f',
    },
  });
  monaco.editor.defineTheme('studio-light', {
    base: 'vs', inherit: true, rules: [
      { token: 'type.yaml', foreground: '0451A5' }, { token: 'string.yaml', foreground: 'A31515' },
      { token: 'tag.yaml', foreground: 'AF00DB' },
    ],
    colors: { 'editor.background': '#ffffff', 'editor.foreground': '#3b3b3b', 'focusBorder': '#005fb8' },
  });
}
defineThemes();

const options = (): monaco.editor.IEditorOptions => ({
  fontSize: settings.fontSize, wordWrap: settings.wrap ? 'on' : 'off',
  minimap: { enabled: settings.minimap && innerWidth > 900 },
  renderWhitespace: settings.whitespace ? 'all' : 'selection',
});
export const editor = monaco.editor.create($('editor'), {
  ...options(), model: null, automaticLayout: true, theme: isDark() ? 'studio-dark' : 'studio-light',
  fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, Menlo, 'DejaVu Sans Mono', monospace",
  scrollBeyondLastLine: true, smoothScrolling: true, stickyScroll: { enabled: true },
  bracketPairColorization: { enabled: true }, guides: { indentation: true, bracketPairs: 'active' },
  dropIntoEditor: { enabled: false }, fixedOverflowWidgets: true, padding: { top: 6 }, tabSize: 2,
  quickSuggestions: { other: true, comments: false, strings: true }, ariaLabel: 'Editor',
});
export function applySettings() {
  const dark = isDark();
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  monaco.editor.setTheme(dark ? 'studio-dark' : 'studio-light');
  editor.updateOptions(options());
  diff?.updateOptions({ fontSize: settings.fontSize });
}

export const dirty = (tab: Tab) => !!tab.model && tab.model.getAlternativeVersionId() !== tab.saved;
export const dirtyTabs = () => tabs.filter(dirty);

function language(path: string, content: string): string {
  const name = base(path).toLowerCase();
  const ext = name.slice(name.lastIndexOf('.') + 1);
  const map: Record<string, string> = {
    yaml: 'yaml', yml: 'yaml', json: 'json', py: 'python', js: 'javascript', mjs: 'javascript', ts: 'typescript',
    css: 'css', scss: 'scss', html: 'html', htm: 'html', md: 'markdown', sh: 'shell', bash: 'shell', ini: 'ini',
    conf: 'ini', cfg: 'ini', toml: 'ini', xml: 'xml', svg: 'xml', jinja: 'twig', jinja2: 'twig', j2: 'twig',
    sql: 'sql', h: 'cpp', cpp: 'cpp', c: 'cpp',
  };
  if (name === 'dockerfile') return 'dockerfile';
  if (map[ext]) return map[ext];
  // .storage files are JSON without an extension
  return /^\s*[{[]/.test(content) && /[}\]]\s*$/.test(content.slice(-50)) ? 'json' : 'plaintext';
}
const uri = (path: string) => monaco.Uri.file('/' + path);
function makeModel(path: string, content: string) {
  monaco.editor.getModel(uri(path))?.dispose();
  const model = monaco.editor.createModel(content, language(path, content), uri(path));
  model.onDidChangeContent(() => changed());
  watch(model);
  return model;
}

const opening = new Map<string, Promise<Tab | null>>();
async function load(path: string): Promise<Tab | null> {
  const data = await api.read(path);
  const model = data.kind === 'text' ? makeModel(path, data.content!) : null;
  delete data.content;
  const tab: Tab = { path, data, etag: data.etag, model, saved: model?.getAlternativeVersionId() ?? 0, view: null, stale: false, saving: null };
  tabs.splice(active ? tabs.indexOf(active) + 1 : tabs.length, 0, tab);
  return tab;
}
export async function open(path: string, at?: { line: number; column?: number; length?: number }, focus = true): Promise<boolean> {
  let tab = tabs.find((t) => t.path === path) ?? null;
  if (!tab) {
    if (!opening.has(path)) opening.set(path, load(path).finally(() => opening.delete(path)));
    try { tab = await opening.get(path)!; } catch (e) { fail(e); return false; }
  }
  if (!tab) return false;
  activate(tab);
  if (at && tab.model) {
    const column = at.column ?? 1;
    editor.setSelection(new monaco.Range(at.line, column, at.line, column + (at.length ?? 0)));
    editor.revealLineInCenter(at.line);
  }
  if (focus && tab.model) editor.focus();
  return true;
}
export function activate(tab: Tab | null) {
  closeDiff();
  if (active?.model && active !== tab) active.view = editor.saveViewState();
  const same = active === tab && editor.getModel() === (tab?.model ?? null);
  active = tab;
  if (!same) {
    editor.setModel(tab?.model ?? null);
    if (tab?.view) editor.restoreViewState(tab.view);
  }
  $('editor').hidden = !tab?.model;
  $('welcome').hidden = !!tab;
  $('preview').hidden = !tab || !!tab.model;
  if (tab && !tab.model) preview(tab);
  if (tab) selected(tab.path);
  changed();
}
function preview(tab: Tab) {
  const image = tab.data.mime.startsWith('image/');
  const note = tab.data.kind === 'large'
    ? L('Diese Datei ist zu groß zum Bearbeiten.', 'This file is too large to edit.')
    : L('Diese Datei enthält keinen Text und kann nicht bearbeitet werden.', 'This file is not text and cannot be edited.');
  $('preview').replaceChildren(
    image ? h('img', { src: api.downloadUrl(tab.path, true) + '&v=' + tab.etag, alt: base(tab.path) }) : icon('file-binary', 'big'),
    h('p', {}, image ? `${base(tab.path)} · ${bytes(tab.data.size)}` : `${note} (${bytes(tab.data.size)})`),
    h('a', { class: 'button', href: api.downloadUrl(tab.path), download: base(tab.path) }, L('Herunterladen', 'Download')));
}

function drop(tab: Tab) {
  const at = tabs.indexOf(tab);
  if (at < 0) return;
  tabs.splice(at, 1);
  if (active === tab) { active = null; activate(tabs[Math.min(at, tabs.length - 1)] ?? null); }
  tab.model?.dispose();
  changed();
}
export async function close(tab: Tab): Promise<boolean> {
  if (dirty(tab)) {
    const answer = await ask(L(`Änderungen in „${base(tab.path)}“ speichern?`, `Save changes to "${base(tab.path)}"?`),
      L('Ohne Speichern gehen sie verloren.', 'They are lost if you do not save.'), [
        { label: L('Nicht speichern', "Don't save"), value: 'drop', style: 'danger' },
        { label: L('Speichern', 'Save'), value: 'save', style: 'primary' }]);
    if (!answer) return false;
    if (answer === 'save' && !(await save(tab))) return false;
  }
  drop(tab);
  return true;
}
async function closeMany(list: Tab[]) { for (const tab of list) if (!(await close(tab))) return; }

// -- saving -------------------------------------------------------------------
const warned = new Set<string>();
export function save(tab: Tab | null = active, force = false): Promise<boolean> {
  if (!tab?.model) return Promise.resolve(false);
  // Queue behind a running save so that its etag is known.
  const run = (tab.saving ?? Promise.resolve(true)).then(() => write(tab, force));
  tab.saving = run;
  run.finally(() => { if (tab.saving === run) tab.saving = null; });
  return run;
}
async function write(tab: Tab, force: boolean): Promise<boolean> {
  const model = tab.model!;
  if (model.isDisposed()) return false;
  if (tab.path.includes('/.storage/') && !warned.has(tab.path)) {
    const answer = await ask(L('Interne Datei von Home Assistant', 'Internal Home Assistant file'),
      L('Home Assistant hält .storage-Dateien im Speicher und kann deine Änderung überschreiben. Ein Fehler darin kann Geräte oder Dashboards verschwinden lassen. Lege vorher ein Backup an.',
        'Home Assistant keeps .storage files in memory and may overwrite your change. A mistake can make devices or dashboards disappear. Make a backup first.'),
      [{ label: L('Trotzdem speichern', 'Save anyway'), value: 'yes', style: 'danger' }]);
    if (!answer) return false;
    warned.add(tab.path);
  }
  const version = model.getAlternativeVersionId();
  const path = tab.path;
  try {
    const result = await api.write(path, model.getValue(undefined, true), tab.etag, force);
    tab.etag = result.etag;
    tab.saved = version;
    tab.stale = false;
    changed();
    return true;
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 409) { fail(e); return false; }
    tab.stale = true;
    changed();
    const answer = await ask(L('Die Datei wurde inzwischen geändert', 'The file was changed elsewhere'),
      L(`„${base(path)}“ hat auf dem Server einen anderen Stand als beim Öffnen.`, `"${base(path)}" on the server differs from what you opened.`), [
        { label: L('Überschreiben', 'Overwrite'), value: 'force', style: 'danger' },
        { label: L('Vergleichen', 'Compare'), value: 'diff', style: 'primary' }]);
    if (answer === 'force') return write(tab, true);
    if (answer === 'diff') { activate(tab); void compare(tab); }
    return false;
  }
}
export async function saveAll() { for (const tab of dirtyTabs()) if (!(await save(tab))) return false; return true; }

/** Load the server version into the tab. Can be undone with Ctrl+Z. */
export async function reload(tab: Tab) {
  try {
    const data = await api.read(tab.path);
    if (data.kind !== 'text' || !tab.model) {
      const was = active === tab;
      drop(tab);
      if (was) await open(tab.path);
      return;
    }
    const content = data.content!.replace(/^\ufeff/, '');
    if (tab.model.getValue() !== content) {
      tab.model.pushStackElement();
      tab.model.pushEditOperations([], [{ range: tab.model.getFullModelRange(), text: content }], () => null);
      tab.model.pushStackElement();
    }
    tab.etag = data.etag;
    tab.saved = tab.model.getAlternativeVersionId();
    tab.stale = false;
    changed();
  } catch (e) { fail(e); }
}
/** Pick up changes made outside of the editor. */
export async function checkDisk() {
  if (!tabs.length) return;
  const known = new Map(tabs.map((t) => [t, t.etag]));
  let disk: Record<string, string | null>;
  try { disk = await api.stat(tabs.map((t) => t.path)); } catch { return; }
  for (const tab of [...tabs]) {
    const now = disk[tab.path];
    if (now === undefined || tab.saving || known.get(tab) !== tab.etag || now === tab.etag) continue;
    if (now === null || dirty(tab)) tab.stale = true;
    else await reload(tab);
  }
  changed();
}

// -- compare ------------------------------------------------------------------
let diff: monaco.editor.IStandaloneDiffEditor | null = null;
let original: monaco.editor.ITextModel | null = null;
export async function compare(tab: Tab | null = active) {
  if (!tab?.model) return;
  let disk: FileData;
  try { disk = await api.read(tab.path); } catch (e) { return fail(e); }
  if (disk.kind !== 'text' || active !== tab) return;
  closeDiff();
  const host = h('div', { class: 'diffhost' });
  $('diff').replaceChildren(h('div', { class: 'diffbar' },
    h('span', {}, L('Links: gespeichert. Rechts: dein Stand.', 'Left: saved. Right: yours.')),
    h('button', { onclick: () => { closeDiff(); void reload(tab); } }, L('Gespeicherten Stand laden', 'Load saved version')),
    h('button', { class: 'primary', onclick: () => { closeDiff(); void save(tab, true); } }, L('Meinen Stand speichern', 'Save mine')),
    button('close', L('Vergleich schließen', 'Close comparison'), closeDiff)), host);
  $('diff').hidden = false;
  $('editor').hidden = true;
  original = monaco.editor.createModel(disk.content!, tab.model.getLanguageId());
  diff = monaco.editor.createDiffEditor(host, {
    automaticLayout: true, originalEditable: false, fontSize: settings.fontSize, dropIntoEditor: { enabled: false },
    renderSideBySide: innerWidth > 800,
  });
  diff.setModel({ original, modified: tab.model });
}
export function closeDiff() {
  if (!diff) return;
  diff.setModel(null);
  diff.dispose();
  original?.dispose();
  diff = original = null;
  $('diff').hidden = true;
  $('editor').hidden = !active?.model;
}

// -- explorer changed something -----------------------------------------------
export function moved(from: string, to: string) {
  for (const tab of tabs) {
    if (!within(tab.path, from)) continue;
    const wasDirty = dirty(tab), old = tab.model, current = tab === active;
    if (current && old) tab.view = editor.saveViewState();
    tab.path = to + tab.path.slice(from.length);
    if (old) {
      tab.model = makeModel(tab.path, old.getValue(undefined, true));
      tab.saved = wasDirty ? -1 : tab.model.getAlternativeVersionId();
      if (current) { editor.setModel(tab.model); if (tab.view) editor.restoreViewState(tab.view); }
      old.dispose();
    }
  }
  if (active) activate(active);
  changed();
}
export function removed(path: string) { for (const tab of [...tabs]) if (within(tab.path, path)) drop(tab); }

// -- tab bar --------------------------------------------------------------------
let dragged: Tab | null = null;
export function renderTabs(copyPath: (path: string) => void) {
  const names = tabs.map((t) => base(t.path));
  $('tabs').replaceChildren(...tabs.map((tab, i) => {
    const twin = names.filter((n) => n === names[i]).length > 1;
    const node = h('div', {
      class: `tab ${tab === active ? 'on' : ''} ${dirty(tab) ? 'dirty' : ''} ${tab.stale ? 'stale' : ''}`,
      role: 'tab', 'aria-selected': String(tab === active), tabIndex: tab === active ? 0 : -1, title: '/' + tab.path, draggable: true,
      onclick: () => activate(tab),
      onkeydown: (e: KeyboardEvent) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (step) { activate(tabs[(i + step + tabs.length) % tabs.length]); $('tabs').querySelector<HTMLElement>('.on')?.focus(); }
        else if (e.key === 'Enter') editor.focus();
        else if (e.key === 'Delete') void close(tab);
      },
      onauxclick: (e: MouseEvent) => { if (e.button === 1) { e.preventDefault(); void close(tab); } },
      onmousedown: (e: MouseEvent) => { if (e.button === 1) e.preventDefault(); },
      ondragstart: (e: DragEvent) => { dragged = tab; e.dataTransfer!.setData('application/x-studio-tab', ''); },
      ondragend: () => { dragged = null; },
      ondragover: (e: DragEvent) => { if (dragged) e.preventDefault(); },
      ondrop: (e: DragEvent) => {
        if (!dragged || dragged === tab) return;
        e.preventDefault();
        tabs.splice(tabs.indexOf(dragged), 1);
        tabs.splice(i, 0, dragged);
        changed();
      },
      oncontextmenu: (e: MouseEvent) => {
        e.preventDefault();
        menu(e.clientX, e.clientY, [
          { label: L('Schließen', 'Close'), icon: 'close', run: () => void close(tab) },
          { label: L('Andere schließen', 'Close others'), run: () => void closeMany(tabs.filter((t) => t !== tab)) },
          { label: L('Alle schließen', 'Close all'), run: () => void closeMany([...tabs]) }, null,
          { label: L('Pfad kopieren', 'Copy path'), icon: 'copy', run: () => copyPath(tab.path) },
          ...(tab.model ? [{ label: L('Mit gespeicherter Version vergleichen', 'Compare with saved'), icon: 'diff', run: () => { activate(tab); void compare(tab); } }] : []),
        ]);
      },
    }, fileIcon(names[i]), h('span', { class: 'name' }, names[i]), twin && h('small', {}, base(dir(tab.path))),
      button('close', L('Schließen', 'Close'), (e) => { e.stopPropagation(); void close(tab); }));
    return node;
  }));
  $('tabs').querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (restored) store('tabs', { open: tabs.map((t) => t.path), active: active?.path ?? null });
}
let restored = false; // do not overwrite the stored list before it was read
export async function restore() {
  const last = recall<{ open: string[]; active: string | null }>('tabs', { open: [], active: null });
  const found = await Promise.all(last.open.slice(0, 20).map((path) => api.read(path).then((data) => ({ path, data }), () => null)));
  for (const item of found) {
    if (!item || tabs.some((t) => t.path === item.path)) continue;
    const { path, data } = item;
    const model = data.kind === 'text' ? makeModel(path, data.content!) : null;
    delete data.content;
    tabs.push({ path, data, etag: data.etag, model, saved: model?.getAlternativeVersionId() ?? 0, view: null, stale: false, saving: null });
  }
  restored = true;
  activate(tabs.find((t) => t.path === last.active) ?? tabs[0] ?? null);
}
