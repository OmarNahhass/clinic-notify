import { createContext, Fragment, ReactNode, useCallback, useContext, useState } from 'react';

// ============================================
// LANGUAGE OF THE STAFF SCREENS (English or French)
// ============================================
// Each part of the app keeps its words in a dictionary { en, fr } next to the others in this folder. The French
// half is typed as the English one, so a missing or misspelled French string fails the build.
//
// Which language: the one the person picked (remembered in this browser), else the browser's own. The patient's
// status page has its own choice, from the patient's language, and doesn't use this.

export type Lang = 'en' | 'fr';
export type Dictionary<T> = { en: T; fr: T };

const STORAGE_KEY = 'clinic-notify.lang';

const initialLang = (): Lang => {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'fr') return saved;
  } catch {
    // storage blocked (private mode): fall back to the browser's language
  }
  return navigator.language?.toLowerCase().startsWith('fr') ? 'fr' : 'en';
};

// Plain functions (date formats, estimate wording) read this, so they don't each need the language passed in.
// Changing the language re-renders the whole tree (see LanguageProvider), so nothing shows a stale language.
let current: Lang = 'en';
export const currentLang = () => current;
// English keeps the US formats the screens always used ("2:30 PM"); French uses Quebec's ("14 h 30")
export const locale = (lang: Lang = current) => (lang === 'fr' ? 'fr-CA' : 'en-US');
export const pick = <T,>(dictionary: Dictionary<T>): T => dictionary[current];

const setDocumentLang = (lang: Lang) => {
  current = lang;
  document.documentElement.lang = lang;
};

const LanguageContext = createContext<{ lang: Lang; setLang: (lang: Lang) => void }>({ lang: 'en', setLang: () => {} });

export const LanguageProvider = ({ children }: { children: ReactNode }) => {
  const [lang, setLangState] = useState<Lang>(() => {
    const first = initialLang();
    setDocumentLang(first);
    return first;
  });
  const setLang = useCallback((next: Lang) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // not remembered, but still switched for this visit
    }
    setDocumentLang(next);
    setLangState(next);
  }, []);
  return (
    <LanguageContext.Provider value={{ lang, setLang }}>
      {/* Keyed on the language: switching rebuilds every screen in the new language (cached data is kept) */}
      <Fragment key={lang}>{children}</Fragment>
    </LanguageContext.Provider>
  );
};

export const useLang = () => useContext(LanguageContext);

// The words for this screen, in the current language
export const useText = <T,>(dictionary: Dictionary<T>): T => dictionary[useLang().lang];

// "1 week", "3 weeks". French uses the singular for 0 and 1 ("0 semaine").
export const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString(locale())} ${n === 1 || (current === 'fr' && n === 0) ? one : many}`;
