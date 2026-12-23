import { $, L, button, h, icon } from './util';

export function toast(text: string, kind: 'info' | 'error' | 'ok' = 'info', ms = kind === 'error' ? 9000 : 3500) {
  const node = h('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status' },
    icon(kind === 'error' ? 'error' : kind === 'ok' ? 'check' : 'info'), h('span', {}, text),
    button('close', L('Schließen', 'Close'), () => node.remove()));
  $('toasts').append(node);
  if (ms) setTimeout(() => node.remove(), ms);
  return node;
}
export const fail = (error: unknown) => {
  console.error(error);
  toast(error instanceof Error ? error.message : String(error), 'error');
};

export interface Choice { label: string; value: string; style?: 'primary' | 'danger' }
/** Modal question. Resolves to the chosen value, or null when dismissed. */
export function ask(title: string, text: string, choices: Choice[]): Promise<string | null> {
  return new Promise((resolve) => {
    let answer: string | null = null;
    const pick = (value: string | null) => { answer = value; dialog.close(); };
    const dialog = h('dialog', { class: 'ask' },
      h('h2', {}, title), h('p', {}, text),
      h('div', { class: 'row' },
        h('button', { onclick: () => pick(null) }, L('Abbrechen', 'Cancel')),
        ...choices.map((c) => h('button', { class: c.style ?? '', onclick: () => pick(c.value) }, c.label))));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
    document.body.append(dialog);
    dialog.showModal();
    // Destructive questions start on "Cancel" so that Enter is harmless.
    (dialog.querySelector<HTMLElement>('.primary') ?? dialog.querySelector('button'))!.focus();
  });
}

export interface MenuItem { label: string; icon?: string; run: () => void; key?: string; danger?: boolean }
export function menu(x: number, y: number, items: (MenuItem | null)[]) {
  document.querySelector('.menu')?.remove();
  const node = h('div', { class: 'menu', role: 'menu', tabIndex: -1 }, ...items.map((item) => item
    ? h('button', { role: 'menuitem', class: item.danger ? 'danger' : '', onclick: () => { close(); item.run(); } },
      icon(item.icon ?? 'blank'), h('span', {}, item.label), h('kbd', {}, item.key ?? ''))
    : h('hr')));
  const close = () => {
    node.remove();
    removeEventListener('pointerdown', outside, true);
    removeEventListener('blur', close);
  };
  const outside = (e: Event) => { if (!node.contains(e.target as Node)) close(); };
  node.addEventListener('keydown', (e) => {
    const all = [...node.querySelectorAll('button')];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') all[(at + 1) % all.length].focus();
    else if (e.key === 'ArrowUp') all[(at - 1 + all.length) % all.length].focus();
    else if (e.key === 'Escape') close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  document.body.append(node);
  const box = node.getBoundingClientRect();
  node.style.left = Math.max(4, Math.min(x, innerWidth - box.width - 4)) + 'px';
  node.style.top = Math.max(4, Math.min(y, innerHeight - box.height - 4)) + 'px';
  addEventListener('pointerdown', outside, true);
  addEventListener('blur', close);
  node.focus();
}

export interface Pick { label: string; detail?: string; key?: string; icon?: HTMLElement; run: () => void }
/** Subsequence match; higher is better, -1 is no match. */
export function fuzzy(needle: string, text: string): number {
  const hay = text.toLowerCase();
  const direct = hay.lastIndexOf(needle);
  if (direct >= 0) return 1000 + (direct > hay.lastIndexOf('/') ? 500 : 0) - hay.length;
  let at = -1, score = 500 - hay.length;
  for (const c of needle) {
    const next = hay.indexOf(c, at + 1);
    if (next < 0) return -1;
    score -= next - at - 1;
    at = next;
  }
  return Math.max(0, score);
}
/** Command palette. `source` gets the raw input and returns candidates plus the text to match. */
export function palette(start: string, placeholder: string, source: (input: string) => { items: Pick[]; match: string }) {
  document.querySelector<HTMLDialogElement>('dialog.palette')?.close();
  let shown: Pick[] = [], at = 0;
  const input = h('input', { value: start, placeholder, 'aria-label': placeholder, spellcheck: false, autocomplete: 'off' });
  const list = h('div', { class: 'list', role: 'listbox' });
  const dialog = h('dialog', { class: 'palette' }, input, list);
  const mark = () => [...list.children].forEach((row, i) => {
    row.classList.toggle('on', i === at);
    if (i === at) row.scrollIntoView({ block: 'nearest' });
  });
  const run = (i: number) => { const item = shown[i]; if (item) { dialog.close(); item.run(); } };
  const update = () => {
    const { items, match } = source(input.value);
    const needle = match.trim().toLowerCase().replace(/\s+/g, '');
    shown = (needle
      ? items.map((item) => ({ item, score: fuzzy(needle, ((item.detail ? item.detail + '/' : '') + item.label).replace(/\s+/g, '')) }))
        .filter((x) => x.score >= 0).sort((a, b) => b.score - a.score).map((x) => x.item)
      : items).slice(0, 80);
    at = 0;
    list.replaceChildren(...shown.map((item, i) => h('div', { class: 'item', role: 'option', onclick: () => run(i) },
      item.icon, h('span', {}, item.label), h('small', {}, item.detail ?? ''), h('kbd', {}, item.key ?? ''))));
    if (!shown.length) list.append(h('div', { class: 'none' }, L('Keine Treffer', 'No matches')));
    mark();
  };
  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') at = Math.min(at + 1, shown.length - 1);
    else if (e.key === 'ArrowUp') at = Math.max(at - 1, 0);
    else if (e.key === 'Enter') { e.preventDefault(); return run(at); }
    else return;
    e.preventDefault();
    mark();
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  update();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  return { update };
}
