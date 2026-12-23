export const german = (navigator.language || 'de').toLowerCase().startsWith('de');
/** Pick the text for the browser's language. */
export const L = (de: string, en: string) => (german ? de : en);

type Child = Node | string | null | undefined | false;
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Record<string, any> = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else if (key === 'style') node.style.cssText = value;
    else if (key in node && key !== 'role') (node as any)[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children) if (child) node.append(child);
  return node;
}
export const $ = (id: string) => document.getElementById(id)!;
export const icon = (name: string, extra = '') => h('i', { class: `codicon codicon-${name} ${extra}`, 'aria-hidden': 'true' });
export const button = (name: string, label: string, onclick: (e: MouseEvent) => void) =>
  h('button', { class: 'tool', title: label, 'aria-label': label, onclick }, icon(name));

export const base = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const dir = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const within = (path: string, folder: string) => path === folder || path.startsWith(folder + '/');
export const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : german ? 'Strg+' : 'Ctrl+';
export function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < 3);
  return `${n.toLocaleString(german ? 'de' : 'en', { maximumFractionDigits: 1 })} ${units[i]}`;
}
export function debounce<A extends any[]>(fn: (...args: A) => void, ms: number) {
  let timer = 0;
  return (...args: A) => { clearTimeout(timer); timer = window.setTimeout(() => fn(...args), ms); };
}

export function fileIcon(name: string): HTMLElement {
  const lower = name.toLowerCase();
  const ext = lower.slice(lower.lastIndexOf('.') + 1);
  if (lower.startsWith('secrets.')) return icon('key', 'fi-yellow');
  const known: Record<string, [string, string]> = {
    yaml: ['symbol-misc', 'purple'], yml: ['symbol-misc', 'purple'], json: ['json', 'yellow'],
    py: ['symbol-method', 'blue'], js: ['symbol-event', 'yellow'], ts: ['symbol-event', 'blue'],
    css: ['symbol-color', 'blue'], html: ['code', 'orange'], md: ['markdown', 'blue'],
    jinja: ['symbol-namespace', 'red'], j2: ['symbol-namespace', 'red'], sh: ['terminal', 'green'],
    db: ['database', 'grey'], log: ['output', 'grey'], tar: ['archive', 'grey'], zip: ['archive', 'grey'],
    gz: ['archive', 'grey'], crt: ['lock', 'green'], pem: ['lock', 'green'], key: ['lock', 'green'],
    conf: ['gear', 'grey'], ini: ['gear', 'grey'], cfg: ['gear', 'grey'],
  };
  if (/^(png|jpe?g|gif|svg|webp|ico|bmp|avif)$/.test(ext)) return icon('file-media', 'fi-green');
  if (/^(mp3|wav|ogg|flac|m4a|mp4|mkv|webm)$/.test(ext)) return icon('play-circle', 'fi-orange');
  const [name_, color] = known[ext] ?? ['file', 'grey'];
  return icon(name_, 'fi-' + color);
}
