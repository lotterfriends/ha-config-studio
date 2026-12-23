import { L } from './util';

export interface Entry { name: string; dir: boolean; size: number; mtime: number; link: boolean }
export interface FileData { etag: string; size: number; mime: string; kind: 'text' | 'binary' | 'large'; content?: string }
export interface Catalog { entities: { id: string; name: string; state: string; unit: string }[]; actions: string[] }
export interface SearchResult { limited: boolean; hits: number; results: { path: string; matches: { line: number; column: number; text: string; offset: number }[] }[] }

export class ApiError extends Error {
  constructor(public status: number, public code: string, detail = '') {
    const texts: Record<string, string> = {
      not_found: L('Datei oder Ordner nicht gefunden.', 'File or folder not found.'),
      exists: L('Dieser Name ist schon vergeben.', 'That name is already taken.'),
      outside: L('Der Pfad führt aus den freigegebenen Ordnern heraus.', 'The path leaves the shared folders.'),
      into_itself: L('Ein Ordner kann nicht in sich selbst liegen.', 'A folder cannot be moved into itself.'),
      read_only: L('Keine Schreibrechte.', 'No write permission.'),
      disk_full: L('Der Speicher ist voll.', 'The disk is full.'),
      no_ha: L('Keine Verbindung zu Home Assistant.', 'Not connected to Home Assistant.'),
      ha_error: L('Home Assistant meldet einen Fehler.', 'Home Assistant reported an error.'),
      offline: L('Der Editor ist gerade nicht erreichbar.', 'The editor cannot be reached.'),
    };
    super((texts[code] ?? L('Das hat nicht geklappt.', 'That did not work.')) + (detail ? ` (${detail})` : ''));
  }
}

const url = (path: string, query: Record<string, string> = {}) => {
  const q = new URLSearchParams(query).toString();
  return `api/${path}${q ? '?' + q : ''}`;
};
async function request<T>(path: string, query?: Record<string, string>, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url(path, query), body === undefined ? {} : {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Config-Studio': '1' },
    });
  } catch { throw new ApiError(0, 'offline'); }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, data?.error ?? 'offline', data?.message);
  return data as T;
}

export const api = {
  info: () => request<{ version: string; ha: boolean; roots: { id: string; label: string }[] }>('info'),
  tree: (path: string) => request<Entry[]>('tree', { path }),
  files: () => request<string[]>('files'),
  read: (path: string) => request<FileData>('file', { path }),
  write: (path: string, content: string, etag: string | null, force = false) =>
    request<{ etag: string }>('file', {}, { path, content, etag, force }),
  stat: (paths: string[]) => request<Record<string, string | null>>('stat', {}, { paths }),
  mkdir: (path: string) => request('mkdir', {}, { path }),
  move: (source: string, target: string) => request('move', {}, { source, target }),
  copy: (source: string, target: string) => request('copy', {}, { source, target }),
  remove: (path: string) => request('delete', {}, { path }),
  search: (q: string, root: string, sensitive: boolean, include: string) =>
    request<SearchResult>('search', { q, root, case: sensitive ? '1' : '0', include }),
  catalog: () => request<Catalog>('ha/catalog'),
  check: () => request<{ result: string; errors: string | null; warnings?: string | null }>('ha/check', {}, {}),
  reload: () => request('ha/reload', {}, {}),
  restart: () => request('ha/restart', {}, {}),
  downloadUrl: (path: string, inline = false) => url('download', inline ? { path, inline: '1' } : { path }),
  upload(path: string, file: File, overwrite: boolean, progress: (sent: number) => void, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url('upload', { path, overwrite: overwrite ? '1' : '0' }));
      xhr.setRequestHeader('X-Config-Studio', '1');
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (e) => progress(e.loaded);
      xhr.onerror = () => reject(new ApiError(0, 'offline'));
      xhr.onabort = () => reject(new DOMException('', 'AbortError'));
      xhr.onload = () => {
        if (xhr.status === 200) return resolve();
        let data: any = null;
        try { data = JSON.parse(xhr.responseText); } catch { /* proxy error page */ }
        reject(new ApiError(xhr.status, data?.error ?? 'offline', data?.message));
      };
      signal.addEventListener('abort', () => xhr.abort());
      xhr.send(file);
    });
  },
};
