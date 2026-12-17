import { useLang, useText } from '../i18n';
import { commonText } from '../i18n/common';

// Switches the staff screens between English and French. Its label is in the other language, for whoever needs it.
export const LanguageSwitch = () => {
  const { lang, setLang } = useLang();
  const t = useText(commonText);
  return (
    <button type="button" lang={lang === 'fr' ? 'en' : 'fr'} title={t.switchToLabel} onClick={() => setLang(lang === 'fr' ? 'en' : 'fr')}
      className="rounded-md px-2 py-1.5 text-sm font-medium text-teal-800 hover:bg-slate-100 hover:underline">
      {t.switchTo}
    </button>
  );
};
