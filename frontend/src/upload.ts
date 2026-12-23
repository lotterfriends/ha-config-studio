import { ApiError, api } from './api';
import { $, L, base, bytes, h, icon } from './util';
import { ask, fail, toast } from './ui';
import * as ed from './editor';
import * as explorer from './explorer';

export const MOVE_TYPE = 'application/x-studio-path';
interface Item { file: File; path: string }

export function chooseFiles(target: string) {
  const input = h('input', { type: 'file', multiple: true });
  input.addEventListener('change', () => void upload([...input.files!].map((file) => ({ file, path: file.name })), target));
  input.click();
}

async function walk(entry: FileSystemEntry, prefix: string, out: Item[]): Promise<void> {
  const path = prefix + entry.name;
  if (entry.isFile) {
    out.push({ path, file: await new Promise<File>((ok, no) => (entry as FileSystemFileEntry).file(ok, no)) });
    return;
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  for (;;) { // Chrome returns at most 100 entries per call
    const part = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
    if (!part.length) return;
    for (const child of part) await walk(child, path + '/', out);
  }
}

export async function upload(items: Item[], target: string) {
  if (!items.length) return;
  const total = items.reduce((sum, i) => sum + i.file.size, 0);
  const abort = new AbortController();
  const bar = h('progress', { max: Math.max(total, 1), value: 0 });
  const text = h('span', {});
  const node = h('div', { class: 'toast info upload', role: 'status' }, icon('cloud-upload'),
    h('div', {}, text, bar), h('button', { onclick: () => abort.abort() }, L('Abbrechen', 'Cancel')));
  $('toasts').append(node);
  let sent = 0, done = 0, failed = false;
  let policy: 'ask' | 'all' | 'none' = 'ask';
  const names: string[] = [];
  try {
    for (const [i, item] of items.entries()) {
      const path = `${target}/${item.path}`;
      const progress = (n: number) => { bar.value = sent + Math.min(n, item.file.size); };
      text.textContent = `${base(item.path)} (${i + 1}/${items.length}, ${bytes(total)})`;
      try {
        await api.upload(path, item.file, policy === 'all', progress, abort.signal);
        names.push(path);
        done++;
      } catch (e) {
        if (!(e instanceof ApiError) || e.code !== 'exists') throw e;
        let answer: string | null = policy === 'none' ? 'skip' : null;
        if (!answer) {
          const more = items.length - i > 1;
          answer = await ask(L(`„${item.path}“ ist schon vorhanden`, `"${item.path}" already exists`),
            L(`Zielordner: ${explorer.label(target)}`, `Folder: ${explorer.label(target)}`), [
              ...(more ? [{ label: L('Alle überspringen', 'Skip all'), value: 'none' }] : []),
              { label: L('Überspringen', 'Skip'), value: 'skip' },
              ...(more ? [{ label: L('Alle ersetzen', 'Replace all'), value: 'all', style: 'danger' as const }] : []),
              { label: L('Ersetzen', 'Replace'), value: 'one', style: 'danger' }]);
          if (!answer) break;
          if (answer === 'all' || answer === 'none') policy = answer;
        }
        if (answer === 'all' || answer === 'one') {
          await api.upload(path, item.file, true, progress, abort.signal);
          names.push(path);
          done++;
        }
      }
      sent += item.file.size;
    }
  } catch (e) {
    failed = true;
    if (!(e instanceof DOMException)) fail(e);
  }
  node.remove();
  if (done) {
    toast(done === 1 ? L(`„${base(names[0])}“ hochgeladen.`, `Uploaded "${base(names[0])}".`) : L(`${done} Dateien hochgeladen.`, `Uploaded ${done} files.`), 'ok');
  } else if (failed && abort.signal.aborted) toast(L('Hochladen abgebrochen.', 'Upload cancelled.'));
  await explorer.refresh();
  await ed.checkDisk();
  if (done) {
    await explorer.reveal(names[0]);
    if (names.length === 1 && !/\.(zip|tar|gz|mp[34]|db)$/i.test(names[0])) void ed.open(names[0]);
  }
}

/** Listens on the whole window, before Monaco, so files can be dropped anywhere. */
export function setupDrop() {
  const veil = $('drop');
  let marked: Element | null = null;
  let springFor = '', spring = 0;
  const kind = (e: DragEvent) => {
    const types = e.dataTransfer?.types ?? [];
    return types.includes('Files') ? 'files' : types.includes(MOVE_TYPE) ? 'move' : null;
  };
  const rowOf = (e: DragEvent) => (e.target as Element).closest?.('.tree .row[data-path]') as HTMLElement | null;
  const targetOf = (e: DragEvent) => explorer.folder(rowOf(e)?.dataset.path);
  const clear = () => {
    veil.hidden = true;
    marked?.classList.remove('drop');
    marked = null;
    clearTimeout(spring);
    springFor = '';
  };
  const over = (e: DragEvent) => {
    const what = kind(e);
    if (!what) return;
    if (what === 'move' && !(e.target as Element).closest?.('.tree')) return clear();
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer!.dropEffect = what === 'files' ? 'copy' : 'move';
    if (document.querySelector('dialog[open]')) { e.dataTransfer!.dropEffect = 'none'; return; }
    const target = targetOf(e);
    const row = document.querySelector(`.tree .row[data-path="${CSS.escape(target)}"]`);
    if (row !== marked) { marked?.classList.remove('drop'); row?.classList.add('drop'); marked = row; }
    if (what === 'files') {
      veil.hidden = false;
      veil.replaceChildren(icon('cloud-upload'), h('span', {}, L('Hochladen nach ', 'Upload to '), h('b', {}, explorer.label(target))));
    }
    // Hovering a closed folder opens it
    const hovered = rowOf(e);
    if (hovered?.getAttribute('aria-expanded') === 'false') {
      if (springFor !== hovered.dataset.path) {
        clearTimeout(spring);
        springFor = hovered.dataset.path!;
        const path = springFor;
        spring = window.setTimeout(() => { if (springFor === path) document.querySelector<HTMLElement>(`.tree .row[data-path="${CSS.escape(path)}"][aria-expanded="false"]`)?.click(); }, 700);
      }
    } else { clearTimeout(spring); springFor = ''; }
  };
  addEventListener('dragenter', over, true);
  addEventListener('dragover', over, true);
  addEventListener('dragleave', (e) => { if (!e.relatedTarget) clear(); }, true);
  addEventListener('dragend', clear, true);
  addEventListener('drop', (e) => {
    const what = kind(e);
    if (!what) return;
    const inTree = (e.target as Element).closest?.('.tree');
    const target = targetOf(e);
    clear();
    if (what === 'move' && !inTree) return;
    e.preventDefault();
    e.stopPropagation();
    if (document.querySelector('dialog[open]')) return;
    if (what === 'move') return void explorer.askMove(e.dataTransfer!.getData(MOVE_TYPE), target);
    // Entries must be read before the event ends
    const entries = [...e.dataTransfer!.items].map((i) => i.webkitGetAsEntry?.()).filter((x) => !!x) as FileSystemEntry[];
    const plain = [...e.dataTransfer!.files].map((file) => ({ file, path: file.name }));
    void (async () => {
      const items: Item[] = [];
      try { for (const entry of entries) await walk(entry, '', items); } catch (err) { return fail(err); }
      await upload(entries.length ? items : plain, target);
      if (entries.length && !items.length) toast(L('Der Ordner enthält keine Dateien.', 'The folder has no files.'));
    })();
  }, true);
}
