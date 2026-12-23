export interface Settings { theme: 'auto' | 'dark' | 'light'; fontSize: number; wrap: boolean; minimap: boolean; whitespace: boolean }
const KEY = 'config-studio';
const load = (key: string) => { try { return JSON.parse(localStorage.getItem(`${KEY}.${key}`) ?? 'null'); } catch { return null; } };
export const store = (key: string, value: unknown) => { try { localStorage.setItem(`${KEY}.${key}`, JSON.stringify(value)); } catch { /* private mode */ } };
export const recall = <T>(key: string, fallback: T): T => load(key) ?? fallback;

export const settings: Settings = {
  theme: 'auto', fontSize: 14, wrap: false, minimap: true, whitespace: false, ...load('settings'),
};
const system = matchMedia('(prefers-color-scheme: dark)');
/** "auto" follows the Home Assistant theme when the page runs inside it. */
export function isDark(): boolean {
  if (settings.theme !== 'auto') return settings.theme === 'dark';
  try {
    const dark = (parent.document.querySelector('home-assistant') as any)?.hass?.themes?.darkMode;
    if (typeof dark === 'boolean') return dark;
  } catch { /* other origin */ }
  return system.matches;
}
export const onSystemTheme = (fn: () => void) => system.addEventListener('change', fn);
