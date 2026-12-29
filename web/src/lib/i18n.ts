import { SW } from './sw';

/** English is written in the screens themselves. The build wraps every visible text in t(), and t() looks it up here when Swahili is chosen. */
const pick = () => {
  try {
    return localStorage.getItem('language') === 'sw' ? 'sw' : 'en';
  } catch {
    return 'en';
  }
};
export const language: 'en' | 'sw' = pick();
if (typeof document !== 'undefined') document.documentElement.lang = language;
/** Changing the language opens the page again, so nothing on it stays in the old one. */
export function setLanguage(l: 'en' | 'sw') {
  try {
    localStorage.setItem('language', l);
  } catch {
    /* private mode */
  }
  window.location.reload();
}
/** Anything without a translation stays in English, so a new screen never shows a blank. */
export function t(text: string): string {
  if (language === 'en') return text;
  const hit = SW[text];
  if (hit) return hit;
  // "Name:" and "Name." use the entry for "Name".
  const m = /^(.*?)([.:…]+)$/.exec(text);
  return m && SW[m[1]] ? SW[m[1]] + m[2] : text;
}
