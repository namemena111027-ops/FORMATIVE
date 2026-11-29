import { useStore } from './store';
import type { EditorEngine } from './engine';
import { zhTW } from './locales/zh-TW';
import { en } from './locales/en';

export type Lang = 'zh-TW' | 'en';
export const LOCALES: Record<Lang, Record<string, string>> = { 'zh-TW': zhTW, en };

/**
 * Translate a key. Messages may carry a payload after ':' (e.g.
 * "error.glyphsMissing:中文") — the key part is translated and the payload
 * appended. Unknown keys fall back to English, then to the raw key.
 */
export function tr(lang: Lang, key: string, ...args: Array<string | number>): string {
  if (!key) return '';
  let payload = '';
  let k = key;
  const m = /^([a-z][\w.]*[\w]):(.+)$/s.exec(key);
  if (m && (LOCALES[lang][m[1]] || LOCALES.en[m[1]])) {
    k = m[1];
    payload = m[2];
  }
  let s = LOCALES[lang][k] ?? LOCALES.en[k];
  if (s === undefined) return key;
  args.forEach((a, i) => (s = s!.replace(new RegExp(`\\{${i}\\}`, 'g'), String(a))));
  return payload ? `${s}: ${payload}` : s;
}

export function useT(engine: EditorEngine): (key: string, ...args: Array<string | number>) => string {
  const lang = useStore(engine.store, (s) => s.lang);
  return (key, ...args) => tr(lang, key, ...args);
}
