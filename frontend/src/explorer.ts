import { api, type Entry } from './api';
import { L, base, button, dir, fileIcon, h, icon, within } from './util';
import { ask, fail, menu, toast } from './ui';
import * as ed from './editor';
import { forgetFiles } from './yaml';
import { recall, store } from './settings';
import { MOVE_TYPE, chooseFiles } from './upload';

interface Row { path: string; name: string; dir: boolean; depth: number; link: boolean; root: boolean }
let roots: { id: string; label: string }[] = [];
const children = new Map<string, Entry[]>();
const expanded = new Set<string>(recall<string[]>('expanded', ['config']));
let rows: Row[] = [];
export let selected = 'config';
let edit: { parent: string; kind: 'file' | 'dir' | 'rename'; path?: string; input?: HTMLInputElement } | null = null;

const list = h('div', { class: 'tree', role: 'tree', tabIndex: 0, 'aria-label': 'Explorer' });
export const view = h('section', { class: 'view' },
  h('header', {}, h('span', {}, 'Explorer'),
    button('new-file', L('Neue Datei', 'New file'), () => create('file')),
    button('new-folder', L('Neuer Ordner', 'New folder'), () => create('dir')),
    button('cloud-upload', L('Dateien hochladen', 'Upload files'), () => chooseFiles(folder())),
    button('refresh', L('Aktualisieren', 'Refresh'), () => void refresh()),
    button('collapse-all', L('Alle Ordner zuklappen', 'Collapse all'), () => { expanded.clear(); render(); })),
  list);

const isDir = (path: string) => rows.find((r) => r.path === path)?.dir ?? !path.includes('/');
/** Folder that new and uploaded files go to. */
export const folder = (path = selected) => (isDir(path) ? path : dir(path));
export const label = (path: string) => {
  const [root, ...rest] = path.split('/');
  return [roots.find((r) => r.id === root)?.label ?? root, ...rest].join('/');
};

async function fetchDir(path: string) {
  try { children.set(path, await api.tree(path)); }
  catch (e) { children.delete(path); expanded.delete(path); if ((e as any).status !== 404) fail(e); }
}
export async function start(list_: typeof roots) {
  roots = list_;
  await refresh();
}
export async function refresh() {
  forgetFiles();
  await Promise.all([...expanded].map(fetchDir));
  render();
}
/** Refresh without disturbing a rename that is being typed. */
export async function refreshQuiet() { if (!edit) await refresh(); }
export function markDirty() {
  const dirty = new Set(ed.dirtyTabs().map((t) => t.path));
  for (const row of list.querySelectorAll<HTMLElement>('.row[data-path]')) row.classList.toggle('dirty', dirty.has(row.dataset.path!));
}
async function toggle(path: string, on = !expanded.has(path)) {
  if (on) { expanded.add(path); if (!children.has(path)) await fetchDir(path); else void fetchDir(path).then(render); }
  else expanded.delete(path);
  render();
}
/** Show a file in the tree, opening its folders. */
export async function reveal(path: string) {
  selected = path;
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('/');
    if (!expanded.has(parent) || !children.has(parent)) { expanded.add(parent); await fetchDir(parent); }
  }
  render();
  list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
}

function flatten() {
  rows = [];
  const add = (path: string, depth: number) => {
    for (const e of children.get(path) ?? []) {
      const full = `${path}/${e.name}`;
      rows.push({ path: full, name: e.name, dir: e.dir, depth, link: e.link, root: false });
      if (e.dir && expanded.has(full)) add(full, depth + 1);
    }
  };
  for (const root of roots) {
    rows.push({ path: root.id, name: root.label, dir: true, depth: 0, link: false, root: true });
    if (expanded.has(root.id)) add(root.id, 1);
  }
}
function inputRow(depth: number, value: string, node: HTMLElement) {
  const input = h('input', { value, spellcheck: false, autocapitalize: 'off', 'aria-label': 'Name' });
  const task = edit!;
  task.input = input;
  let done = false;
  const finish = (ok: boolean) => {
    if (done) return;
    done = true;
    if (edit === task) edit = null;
    const name = input.value.trim();
    if (ok && name && name !== value) void commit(task, name); else render();
    if (!ok) list.focus();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  queueMicrotask(() => { // right after render() has inserted it
    input.focus();
    const dot = value.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : value.length);
  });
  return h('div', { class: 'row', style: `--d:${depth}` }, icon('blank'), node, input);
}
async function commit(task: NonNullable<typeof edit>, name: string) {
  try {
    if (name.split('/').some((p) => p === '..' || p === '.')) throw new Error(L('Ungültiger Name.', 'Invalid name.'));
    if (task.kind === 'rename') {
      if (name.includes('/')) throw new Error(L('Der Name darf kein / enthalten.', 'The name must not contain /.'));
      return await move(task.path!, `${task.parent}/${name}`);
    }
    // "a/b/c.yaml" creates the folders on the way, like VS Code
    const parts = name.split('/').filter(Boolean);
    if (!parts.length) return render();
    let at = task.parent;
    const folders = task.kind === 'dir' ? parts : parts.slice(0, -1);
    for (const [i, part] of folders.entries()) {
      at += '/' + part;
      const last = task.kind === 'dir' && i === folders.length - 1;
      await api.mkdir(at).catch((e) => { if (last || e.code !== 'exists') throw e; });
    }
    const path = `${task.parent}/${parts.join('/')}`;
    if (task.kind === 'file') await api.write(path, '', null);
    await fetchDir(task.parent);
    await reveal(path);
    forgetFiles();
    if (task.kind === 'file') await ed.open(path);
  } catch (e) { fail(e); render(); }
}
export function create(kind: 'file' | 'dir') {
  const parent = folder();
  void toggle(parent, true).then(() => { edit = { parent, kind }; render(); });
}
function rename(path: string) {
  if (!path.includes('/')) return;
  edit = { parent: dir(path), kind: 'rename', path };
  render();
}
export async function move(from: string, to: string) {
  if (from === to) return;
  try {
    await api.move(from, to);
    ed.moved(from, to);
    for (const p of [...expanded]) if (within(p, from)) { expanded.delete(p); expanded.add(to + p.slice(from.length)); }
    for (const p of [...children.keys()]) if (within(p, from)) children.delete(p);
    selected = to;
    await refresh();
  } catch (e) { fail(e); render(); }
}
export async function askMove(from: string, target: string) {
  const to = `${target}/${base(from)}`;
  if (to === from || within(target, from)) return;
  const answer = await ask(L(`„${base(from)}“ verschieben?`, `Move "${base(from)}"?`),
    L(`Neuer Ort: ${label(target)}`, `New place: ${label(target)}`), [{ label: L('Verschieben', 'Move'), value: 'yes', style: 'primary' }]);
  if (answer) await move(from, to);
}
async function duplicate(path: string) {
  const name = base(path), folder_ = dir(path);
  const dot = isDir(path) ? -1 : name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  const word = L('Kopie', 'copy');
  try {
    for (let i = 1; ; i++) {
      const target = `${folder_}/${stem} ${word}${i > 1 ? ' ' + i : ''}${ext}`;
      try { await api.copy(path, target); } catch (e: any) { if (e.code === 'exists' && i < 50) continue; throw e; }
      await fetchDir(folder_);
      selected = target;
      return rename(target);
    }
  } catch (e) { fail(e); }
}
async function remove(path: string) {
  if (!path.includes('/')) return;
  const isFolder = isDir(path);
  const answer = await ask(L(`„${base(path)}“ endgültig löschen?`, `Permanently delete "${base(path)}"?`),
    isFolder ? L('Der Ordner wird mit seinem ganzen Inhalt gelöscht. Es gibt keinen Papierkorb.', 'The folder and everything in it is deleted. There is no trash.')
      : L('Es gibt keinen Papierkorb.', 'There is no trash.'), [{ label: L('Löschen', 'Delete'), value: 'yes', style: 'danger' }]);
  if (!answer) return;
  try {
    await api.remove(path);
    ed.removed(path);
    for (const p of [...expanded]) if (within(p, path)) expanded.delete(p);
    selected = dir(path);
    await refresh();
  } catch (e) { fail(e); }
}
export function download(path: string) {
  const a = h('a', { href: api.downloadUrl(path), download: '' });
  document.body.append(a);
  a.click();
  a.remove();
}
/** Path as Home Assistant itself writes it. */
export const realPath = (path: string) => '/' + path;
export async function copyPath(path: string) {
  try { await navigator.clipboard.writeText(realPath(path)); }
  catch { // plain http has no clipboard API
    const area = h('textarea', { value: realPath(path), style: 'position:fixed;opacity:0' });
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  toast(L('Pfad kopiert.', 'Path copied.'), 'ok');
}
function context(x: number, y: number, row: Row) {
  selected = row.path;
  render();
  menu(x, y, [
    { label: L('Neue Datei', 'New file'), icon: 'new-file', run: () => create('file') },
    { label: L('Neuer Ordner', 'New folder'), icon: 'new-folder', run: () => create('dir') },
    { label: L('Hierher hochladen …', 'Upload here …'), icon: 'cloud-upload', run: () => chooseFiles(folder(row.path)) },
    null,
    { label: row.dir ? L('Als ZIP herunterladen', 'Download as ZIP') : L('Herunterladen', 'Download'), icon: 'cloud-download', run: () => download(row.path) },
    { label: L('Pfad kopieren', 'Copy path'), icon: 'copy', run: () => void copyPath(row.path) },
    ...(row.root ? [] : [
      null,
      { label: L('Umbenennen', 'Rename'), icon: 'edit', key: 'F2', run: () => rename(row.path) },
      { label: L('Duplizieren', 'Duplicate'), icon: 'files', run: () => void duplicate(row.path) },
      { label: L('Löschen', 'Delete'), icon: 'trash', key: L('Entf', 'Del'), danger: true, run: () => void remove(row.path) },
    ]),
  ]);
}

export function render() {
  // A background refresh must not replace the name that is being typed.
  if (edit?.input?.isConnected) return;
  store('expanded', [...expanded]);
  flatten();
  const dirtyPaths = new Set(ed.dirtyTabs().map((t) => t.path));
  const nodes: HTMLElement[] = [];
  for (const row of rows) {
    if (edit?.kind === 'rename' && edit.path === row.path) {
      nodes.push(inputRow(row.depth, row.name, row.dir ? icon('folder', 'fi-folder') : fileIcon(row.name)));
      continue;
    }
    const open = row.dir && expanded.has(row.path);
    const more = button('ellipsis', L('Aktionen', 'Actions'), (e) => { e.stopPropagation(); context(e.clientX, e.clientY, row); });
    more.tabIndex = -1;
    nodes.push(h('div', {
      class: `row ${row.path === selected ? 'on' : ''} ${row.root ? 'root' : ''} ${dirtyPaths.has(row.path) ? 'dirty' : ''}`,
      style: `--d:${row.depth}`, role: 'treeitem', 'aria-expanded': row.dir ? String(open) : null,
      'aria-selected': String(row.path === selected), 'data-path': row.path, title: realPath(row.path), draggable: !row.root,
      onclick: () => {
        selected = row.path;
        if (row.dir) void toggle(row.path);
        else { render(); void ed.open(row.path); }
      },
      oncontextmenu: (e: MouseEvent) => { e.preventDefault(); context(e.clientX, e.clientY, row); },
      ondragstart: (e: DragEvent) => {
        e.dataTransfer!.setData(MOVE_TYPE, row.path);
        e.dataTransfer!.effectAllowed = 'move';
      },
    }, icon(row.dir ? (open ? 'chevron-down' : 'chevron-right') : 'blank', 'twist'),
      !row.root && (row.dir ? icon(open ? 'folder-opened' : 'folder', 'fi-folder') : fileIcon(row.name)),
      h('span', { class: 'name' }, row.name), row.link && icon('link', 'dim'), more));
    if (edit && edit.kind !== 'rename' && edit.parent === row.path) {
      nodes.push(inputRow(row.depth + 1, '', icon(edit.kind === 'dir' ? 'folder' : 'file', edit.kind === 'dir' ? 'fi-folder' : 'fi-grey')));
    }
  }
  const top = list.scrollTop;
  list.replaceChildren(...nodes);
  list.scrollTop = top;
}
list.addEventListener('keydown', (e) => {
  const at = rows.findIndex((r) => r.path === selected);
  const row = rows[at];
  const go = (i: number) => {
    if (rows[i]) { selected = rows[i].path; render(); list.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }
  };
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  switch (e.key) {
    case 'ArrowDown': go(at + 1); break;
    case 'ArrowUp': go(at - 1); break;
    case 'Home': go(0); break;
    case 'End': go(rows.length - 1); break;
    case 'ArrowRight': if (row?.dir) expanded.has(row.path) ? go(at + 1) : void toggle(row.path, true); break;
    case 'ArrowLeft':
      if (row?.dir && expanded.has(row.path)) void toggle(row.path, false);
      else if (row && !row.root) go(rows.findIndex((r) => r.path === dir(row.path)));
      break;
    case 'Enter': case ' ': if (row) row.dir ? void toggle(row.path) : void ed.open(row.path); break;
    case 'F2': if (row) rename(row.path); break;
    case 'Delete': if (row) void remove(row.path); break;
    default: return;
  }
  e.preventDefault();
});
