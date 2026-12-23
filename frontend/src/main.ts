import { monaco } from './monaco';
import { api } from './api';
import { $, L, base, button, debounce, dir, fileIcon, h, icon, mod } from './util';
import { ask, fail, menu, palette, toast, type Pick } from './ui';
import { isDark, onSystemTheme, recall, settings, store } from './settings';
import * as ed from './editor';
import * as explorer from './explorer';
import { setupDrop, chooseFiles } from './upload';
import { allFiles, includeLinks, lint, loadCatalog } from './yaml';

let hasHa = false;
let version = '';
const saveSettings = () => { store('settings', settings); ed.applySettings(); render(); };

// -- search view ----------------------------------------------------------------
const query = h('input', { type: 'search', placeholder: L('Suchen', 'Search'), 'aria-label': L('Suchen', 'Search'), spellcheck: false });
const include = h('input', { placeholder: L('Dateien, z. B. *.yaml, *.py', 'Files, e.g. *.yaml, *.py'), 'aria-label': L('Dateien eingrenzen', 'Files to include'), spellcheck: false });
const where = h('select', { 'aria-label': L('Suchen in', 'Search in') });
const hits = h('div', { class: 'hits' });
let sensitive = false;
const caseButton = button('case-sensitive', L('Groß- und Kleinschreibung beachten', 'Match case'), () => {
  sensitive = !sensitive;
  caseButton.classList.toggle('active', sensitive);
  caseButton.setAttribute('aria-pressed', String(sensitive));
  void search();
});
let searchId = 0;
async function search() {
  const text = query.value;
  const id = ++searchId;
  if (text.trim().length < 2) return hits.replaceChildren();
  hits.replaceChildren(h('p', { class: 'dim' }, L('Suche läuft …', 'Searching …')));
  try {
    const found = await api.search(text, where.value, sensitive, include.value);
    if (id !== searchId) return;
    const count = found.limited
      ? L(`Die ersten ${found.hits} Treffer. Suche genauer, um alle zu sehen.`, `First ${found.hits} matches. Narrow the search to see all.`)
      : L(`${found.hits} Treffer in ${found.results.length} ${found.results.length === 1 ? 'Datei' : 'Dateien'}`, `${found.hits} matches in ${found.results.length} files`);
    hits.replaceChildren(h('p', { class: 'dim' }, found.hits ? count : L('Keine Treffer', 'No matches')),
      ...found.results.map((file) => h('details', { open: found.results.length <= 60 },
        h('summary', { title: '/' + file.path }, icon('chevron-right', 'twist'), fileIcon(base(file.path)), h('span', { class: 'name' }, base(file.path)),
          h('small', {}, dir(file.path)), h('b', {}, String(file.matches.length))),
        ...file.matches.map((m) => {
          const cut = m.text.slice(0, m.offset).trimStart();
          return h('button', {
            class: 'hit', title: L(`Zeile ${m.line}`, `Line ${m.line}`),
            onclick: () => { hideSideOnPhone(); void ed.open(file.path, { line: m.line, column: m.column, length: text.length }); },
          }, cut, h('mark', {}, m.text.slice(m.offset, m.offset + text.length)), m.text.slice(m.offset + text.length));
        }))));
  } catch (e) { hits.replaceChildren(); fail(e); }
}
const searchLater = debounce(() => void search(), 350);
query.addEventListener('input', searchLater);
include.addEventListener('input', searchLater);
where.addEventListener('change', () => void search());
const searchView = h('section', { class: 'view search' }, h('header', {}, h('span', {}, L('Suchen', 'Search'))),
  h('div', { class: 'form' }, h('div', { class: 'field' }, query, caseButton), include, where), hits);

// -- Home Assistant view ----------------------------------------------------------
const result = h('div', { class: 'result' });
let busy = false;
async function haTask(label: string, run: () => Promise<void>) {
  if (busy) return;
  busy = true;
  result.className = 'result';
  result.replaceChildren(icon('loading', 'codicon-modifier-spin'), h('span', {}, label));
  render();
  try { await run(); } catch (e) { result.replaceChildren(); fail(e); }
  busy = false;
  render();
}
/** Turn "/config/x.yaml, line 3" in Core's messages into links. */
function linkify(text: string): (string | HTMLElement)[] {
  const out: (string | HTMLElement)[] = [];
  let at = 0;
  for (const m of text.matchAll(/\/config\/([^\s",:]+)"?, line (\d+)/g)) {
    out.push(text.slice(at, m.index), h('a', {
      href: '#', onclick: (e: Event) => { e.preventDefault(); hideSideOnPhone(); void ed.open('config/' + m[1], { line: +m[2] }); },
    }, m[0]));
    at = m.index + m[0].length;
  }
  return [...out, text.slice(at)];
}
async function check(): Promise<boolean> {
  const open = ed.dirtyTabs().length;
  if (open) toast(L(`${open} ungespeicherte Datei(en) werden nicht mitgeprüft.`, `${open} unsaved file(s) are not part of the check.`));
  let good = false;
  showView('ha');
  await haTask(L('Konfiguration wird geprüft …', 'Checking configuration …'), async () => {
    const r = await api.check();
    good = r.result === 'valid';
    const detail = [r.errors, r.warnings].filter(Boolean).join('\n\n');
    result.className = 'result ' + (good ? (detail ? 'warn' : 'ok') : 'bad');
    result.replaceChildren(icon(good ? 'pass' : 'error'),
      h('span', {}, good ? L('Die Konfiguration ist gültig.', 'The configuration is valid.') : L('Die Konfiguration ist fehlerhaft.', 'The configuration is invalid.')));
    if (detail) result.append(h('pre', {}, ...linkify(detail)));
  });
  return good;
}
async function reloadYaml() {
  showView('ha');
  await haTask(L('YAML wird neu geladen …', 'Reloading YAML …'), async () => {
    await api.reload();
    result.className = 'result ok';
    result.replaceChildren(icon('pass'), h('span', {}, L('YAML neu geladen.', 'YAML reloaded.')));
  });
}
async function restart() {
  const answer = await ask(L('Home Assistant neu starten?', 'Restart Home Assistant?'),
    L('Automationen laufen erst nach dem Neustart weiter.', 'Automations pause until it is back.'),
    [{ label: L('Neu starten', 'Restart'), value: 'yes', style: 'danger' }]);
  if (!answer || !(await check())) return;
  await haTask(L('Neustart wird ausgelöst …', 'Requesting restart …'), async () => {
    await api.restart();
    result.className = 'result ok';
    result.replaceChildren(icon('pass'), h('span', {}, L('Home Assistant startet neu.', 'Home Assistant is restarting.')));
  });
}
const entityFilter = h('input', { type: 'search', placeholder: L('Entitäten filtern', 'Filter entities'), 'aria-label': L('Entitäten filtern', 'Filter entities'), spellcheck: false });
const entityList = h('div', { class: 'entities' });
async function entities(force = false) {
  const { entities: all } = await loadCatalog(force);
  const words = entityFilter.value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = all.filter((e) => words.every((w) => (e.id + ' ' + e.name).toLowerCase().includes(w)));
  entityList.replaceChildren(...shown.slice(0, 200).map((e) => h('button', {
    title: L('In die Datei einfügen', 'Insert into file'),
    onclick: () => {
      if (!ed.active?.model) return toast(L('Öffne zuerst eine Datei.', 'Open a file first.'));
      ed.editor.executeEdits('entities', [{ range: ed.editor.getSelection()!, text: e.id, forceMoveMarkers: true }]);
      hideSideOnPhone();
      ed.editor.focus();
    },
  }, h('span', {}, e.id), h('small', {}, `${e.name} · ${e.state}${e.unit ? ' ' + e.unit : ''}`))));
  if (shown.length > 200) entityList.append(h('p', { class: 'dim' }, L(`${shown.length - 200} weitere`, `${shown.length - 200} more`)));
}
entityFilter.addEventListener('input', () => void entities());
const haView = h('section', { class: 'view ha' }, h('header', {}, h('span', {}, 'Home Assistant')),
  h('div', { class: 'form' },
    h('button', { class: 'wide primary', onclick: () => void check() }, icon('checklist'), L('Konfiguration prüfen', 'Check configuration')),
    h('button', { class: 'wide', onclick: () => void reloadYaml() }, icon('refresh'), L('YAML neu laden', 'Reload YAML')),
    h('button', { class: 'wide', onclick: () => void restart() }, icon('debug-restart'), L('Neu starten', 'Restart')), result),
  h('header', {}, h('span', {}, L('Entitäten', 'Entities')), button('refresh', L('Aktualisieren', 'Refresh'), () => void entities(true))),
  h('div', { class: 'form' }, entityFilter), entityList);

// -- layout -----------------------------------------------------------------------
const views = { files: explorer.view, search: searchView, ha: haView };
type View = keyof typeof views;
let view: View = 'files';
const phone = matchMedia('(max-width: 700px)');
let sideOpen = !phone.matches && recall('side', true);
function showView(name: View, toggle = false) {
  if (toggle && sideOpen && view === name) sideOpen = false;
  else { view = name; sideOpen = true; }
  if (!phone.matches) store('side', sideOpen);
  $('side').replaceChildren(views[view]);
  if (sideOpen && view === 'search') query.select();
  if (sideOpen && view === 'ha') void entities();
  render();
}
function hideSideOnPhone() { if (phone.matches && sideOpen) { sideOpen = false; render(); } }
phone.addEventListener('change', () => { sideOpen = !phone.matches; render(); });

function sash() {
  const set = (px: number) => document.documentElement.style.setProperty('--side', `${Math.max(180, Math.min(px, innerWidth * 0.6))}px`);
  set(recall('width', 280));
  $('sash').addEventListener('pointerdown', (e) => {
    $('sash').setPointerCapture(e.pointerId);
    const left = $('side').getBoundingClientRect().left;
    const drag = (m: PointerEvent) => set(m.clientX - left);
    $('sash').addEventListener('pointermove', drag);
    $('sash').addEventListener('lostpointercapture', () => {
      $('sash').removeEventListener('pointermove', drag);
      store('width', $('side').offsetWidth);
    }, { once: true });
  });
}
function settingsMenu(e: MouseEvent) {
  const tick = (on: boolean) => (on ? 'check' : 'blank');
  const theme = (value: typeof settings.theme, label: string) =>
    ({ label, icon: tick(settings.theme === value), run: () => { settings.theme = value; saveSettings(); } });
  const flag = (key: 'wrap' | 'minimap' | 'whitespace', label: string) =>
    ({ label, icon: tick(settings[key]), run: () => { settings[key] = !settings[key]; saveSettings(); } });
  const size = (by: number) => { settings.fontSize = Math.max(9, Math.min(28, settings.fontSize + by)); saveSettings(); };
  menu(e.clientX, e.clientY, [
    { label: L('Befehle …', 'Commands …'), icon: 'terminal', key: 'F1', run: () => commands() }, null,
    theme('auto', L('Design wie Home Assistant', 'Follow Home Assistant theme')), theme('dark', L('Dunkel', 'Dark')), theme('light', L('Hell', 'Light')), null,
    flag('wrap', L('Zeilen umbrechen', 'Word wrap')), flag('minimap', 'Minimap'), flag('whitespace', L('Leerzeichen anzeigen', 'Show whitespace')), null,
    { label: L('Schrift größer', 'Larger text'), icon: 'zoom-in', run: () => size(1) },
    { label: L('Schrift kleiner', 'Smaller text'), icon: 'zoom-out', run: () => size(-1) },
  ]);
}

// -- palette ------------------------------------------------------------------------
let names: string[] = [];
function goToFile(start = '') {
  const handle = palette(start, L('Datei suchen. „>“ für Befehle, „:“ für Zeile', 'Find a file. ">" for commands, ":" for a line'), (input) => {
    if (input.startsWith('>')) return { items: commandList(), match: input.slice(1) };
    if (input.startsWith(':')) {
      const line = parseInt(input.slice(1), 10);
      return {
        match: '', items: ed.active?.model && line > 0
          ? [{ label: L(`Zu Zeile ${line}`, `Go to line ${line}`), run: () => void ed.open(ed.active!.path, { line: Math.min(line, ed.active!.model!.getLineCount()) }) }] : [],
      };
    }
    const open = ed.tabs.map((t) => t.path);
    return {
      match: input, items: [...open, ...names.filter((n) => !open.includes(n))].map((path): Pick =>
        ({ label: base(path), detail: dir(path), icon: fileIcon(base(path)), run: () => { hideSideOnPhone(); void ed.open(path); } })),
    };
  });
  void allFiles().then((list) => { names = list; handle.update(); });
}
const commands = () => goToFile('>');
function commandList(): Pick[] {
  const own: Pick[] = [
    { label: L('Speichern', 'Save'), key: mod + 'S', run: () => void saveActive() },
    { label: L('Alles speichern', 'Save all'), run: () => void ed.saveAll() },
    { label: L('Neue Datei', 'New file'), run: () => { showView('files'); explorer.create('file'); } },
    { label: L('Neuer Ordner', 'New folder'), run: () => { showView('files'); explorer.create('dir'); } },
    { label: L('Dateien hochladen', 'Upload files'), run: () => chooseFiles(explorer.folder()) },
    { label: L('Mit gespeicherter Version vergleichen', 'Compare with saved'), run: () => void ed.compare() },
    { label: L('In Dateien suchen', 'Search in files'), key: mod + '⇧F', run: () => showView('search') },
    { label: L('Seitenleiste ein- oder ausblenden', 'Toggle side bar'), key: mod + 'B', run: () => showView(view, true) },
    ...(hasHa ? [
      { label: L('Home Assistant: Konfiguration prüfen', 'Home Assistant: Check configuration'), run: () => void check() },
      { label: L('Home Assistant: YAML neu laden', 'Home Assistant: Reload YAML'), run: () => void reloadYaml() },
      { label: L('Home Assistant: Neu starten', 'Home Assistant: Restart'), run: () => void restart() },
    ] : []),
  ];
  const seen = new Set(own.map((c) => c.label));
  const inner = ed.active?.model ? ed.editor.getSupportedActions().filter((a) => a.label && !seen.has(a.label) && a.id !== 'editor.action.quickCommand')
    .map((a): Pick => ({ label: a.label, run: () => { ed.editor.focus(); void a.run(); } })) : [];
  return [...own, ...inner];
}
async function saveActive() {
  const tab = ed.active;
  if (!tab?.model || !(await ed.save(tab)) || tab.model.isDisposed()) return;
  lint(tab.model);
  const errors = monaco.editor.getModelMarkers({ resource: tab.model.uri }).filter((m) => m.severity === monaco.MarkerSeverity.Error).length;
  if (errors) toast(L(`Gespeichert, aber die Datei enthält ${errors} Fehler.`, `Saved, but the file has ${errors} error(s).`), 'error', 5000);
}

// -- rendering ------------------------------------------------------------------------
function render() {
  const app = $('app');
  app.classList.toggle('side', sideOpen);
  const item = (name: View, glyph: string, label: string) => {
    const b = button(glyph, label, () => showView(name, true));
    b.classList.toggle('on', sideOpen && view === name);
    return b;
  };
  $('activity').replaceChildren(item('files', 'files', 'Explorer'), item('search', 'search', `${L('Suchen', 'Search')} (${mod}⇧F)`),
    ...(hasHa ? [item('ha', 'home', 'Home Assistant')] : []), h('span', { class: 'gap' }),
    button('settings-gear', L('Einstellungen', 'Settings'), settingsMenu));
  ed.renderTabs((path) => void explorer.copyPath(path));
  const tab = ed.active;
  $('crumbs').hidden = !tab;
  if (tab) {
    const parts = explorer.label(tab.path).split('/');
    $('crumbs').replaceChildren(...[h('div', { class: 'path' }, ...parts.flatMap((p, i) => [i > 0 && icon('chevron-right'), h('span', {}, p)])),
      tab.stale && h('button', { class: 'warn', onclick: () => void ed.compare(tab) }, icon('warning'), L('Auf dem Server geändert', 'Changed on server')),
      tab.model && h('button', { class: 'save', disabled: !ed.dirty(tab), title: `${L('Speichern', 'Save')} (${mod}S)`, onclick: () => void saveActive() }, icon('save'), L('Speichern', 'Save'))].filter((x): x is HTMLButtonElement => !!x));
  }
  document.title = (tab ? (ed.dirty(tab) ? '● ' : '') + base(tab.path) + ' – ' : '') + 'Config Studio';
  renderStatus();
}
const renderSoon = (() => { let queued = false; return () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; render(); explorer.markDirty(); }); } }; })();

function renderStatus() {
  const model = ed.active?.model;
  const left: (HTMLElement | false)[] = [], right: (HTMLElement | false)[] = [];
  const cell = (label: string, title: string, run: () => void, glyph?: string) =>
    h('button', { title, onclick: run }, glyph && icon(glyph, glyph === 'loading' ? 'codicon-modifier-spin' : ''), label);
  if (hasHa) left.push(cell(L('Prüfen', 'Check'), L('Konfiguration prüfen', 'Check configuration'), () => void check(), busy ? 'loading' : 'checklist'));
  if (model && !model.isDisposed()) {
    const markers = monaco.editor.getModelMarkers({ resource: model.uri });
    const errors = markers.filter((m) => m.severity === monaco.MarkerSeverity.Error).length;
    const warnings = markers.filter((m) => m.severity === monaco.MarkerSeverity.Warning).length;
    left.push(h('button', { title: L('Zum nächsten Problem', 'Go to next problem'), class: errors ? 'bad' : '', onclick: () => { ed.editor.focus(); ed.editor.trigger('status', 'editor.action.marker.next', {}); } },
      icon('error'), String(errors), icon('warning'), String(warnings)));
    const pos = ed.editor.getPosition();
    if (pos) right.push(cell(L(`Z. ${pos.lineNumber}, Sp. ${pos.column}`, `Ln ${pos.lineNumber}, Col ${pos.column}`), L('Zu Zeile springen', 'Go to line'), () => goToFile(':')));
    const { insertSpaces, tabSize } = model.getOptions();
    right.push(cell(insertSpaces ? L(`Leerzeichen: ${tabSize}`, `Spaces: ${tabSize}`) : L(`Tabs: ${tabSize}`, `Tabs: ${tabSize}`),
      L('Tabs in Leerzeichen umwandeln', 'Convert tabs to spaces'), () => { ed.editor.focus(); ed.editor.trigger('status', 'editor.action.indentationToSpaces', {}); }));
    right.push(cell(model.getEOL() === '\n' ? 'LF' : 'CRLF', L('Zeilenenden wechseln', 'Change line endings'), () => {
      model.pushEOL(model.getEOL() === '\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
      render();
    }));
    right.push(cell(monaco.languages.getLanguages().find((l) => l.id === model.getLanguageId())?.aliases?.[0] ?? 'Text', L('Sprache wählen', 'Choose language'), (() => {
      palette('', L('Sprache wählen', 'Choose language'), (match) => ({
        match, items: monaco.languages.getLanguages().map((l) => ({ label: l.aliases?.[0] ?? l.id, run: () => { monaco.editor.setModelLanguage(model, l.id); render(); } })),
      }));
    })));
  }
  $('status').replaceChildren(...[...left, h('span', { class: 'gap' }), ...right].filter((x): x is HTMLElement => !!x));
}

function welcome() {
  const line = (label: string, key: string, run: () => void) => h('button', { onclick: run }, h('span', {}, label), h('kbd', {}, key));
  $('welcome').replaceChildren(icon('home', 'big'), h('h1', {}, 'Config Studio'),
    h('div', {}, line(L('configuration.yaml öffnen', 'Open configuration.yaml'), '', () => { hideSideOnPhone(); void ed.open('config/configuration.yaml'); }),
      line(L('Datei suchen', 'Find a file'), mod + 'P', () => goToFile()),
      line(L('In Dateien suchen', 'Search in files'), mod + '⇧F', () => showView('search')),
      line(L('Alle Befehle', 'All commands'), 'F1', commands)),
    h('p', { class: 'dim' }, L('Dateien zum Hochladen einfach hierher ziehen.', 'Drag files here to upload them.')), h('small', { class: 'dim' }, version));
}

// -- keys ---------------------------------------------------------------------------------
addEventListener('keydown', (e) => {
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (document.querySelector('dialog.ask[open]')) return;
  const hit = (run: () => void) => { e.preventDefault(); e.stopPropagation(); run(); };
  if (ctrl && !e.altKey && key === 's') hit(() => void saveActive());
  else if (ctrl && e.shiftKey && key === 'p' || key === 'f1') hit(commands);
  else if (ctrl && !e.altKey && key === 'p') hit(() => goToFile());
  else if (ctrl && e.shiftKey && key === 'f') hit(() => {
    const picked = ed.editor.getModel() && ed.editor.hasTextFocus() ? ed.editor.getModel()!.getValueInRange(ed.editor.getSelection()!) : '';
    if (picked && !picked.includes('\n')) query.value = picked;
    showView('search');
    if (picked) void search();
  });
  else if (ctrl && !e.shiftKey && !e.altKey && key === 'b') hit(() => showView(view, true));
  else if (e.altKey && !ctrl && key === 'w' && ed.active) hit(() => void ed.close(ed.active!));
}, true);
addEventListener('beforeunload', (e) => { if (ed.dirtyTabs().length) e.preventDefault(); });
addEventListener('focus', () => { void ed.checkDisk(); void explorer.refreshQuiet(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) void ed.checkDisk(); });

// -- start ----------------------------------------------------------------------------------
async function start() {
  document.documentElement.dataset.theme = isDark() ? 'dark' : 'light';
  document.documentElement.lang = L('de', 'en');
  sash();
  setupDrop();
  includeLinks((path) => void ed.open(path));
  ed.onTabs(renderSoon, (path) => { hideSideOnPhone(); if (explorer.selected !== path) void explorer.reveal(path); });
  ed.editor.onDidChangeCursorPosition(renderStatus);
  monaco.editor.onDidChangeMarkers(renderSoon);
  onSystemTheme(ed.applySettings);
  ed.applySettings();
  $('side').replaceChildren(views.files);
  welcome();
  ed.activate(null);
  try {
    const info = await api.info();
    hasHa = info.ha;
    version = info.version;
    where.replaceChildren(...info.roots.map((r) => h('option', { value: r.id }, r.label)));
    welcome();
    await explorer.start(info.roots);
    await ed.restore();
    if (phone.matches && !ed.active) sideOpen = true;
    render();
    if (hasHa) void loadCatalog();
  } catch (e) { fail(e); }
}
void start();
