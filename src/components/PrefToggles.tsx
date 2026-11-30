import { useRef } from 'react';
import { spillFrom } from '../app/wave';
import { setTheme, useTheme } from '../app/theme';
import { hi } from '../i18n';
import { setLang, useLang } from '../i18n/locale';

/** Language and theme switches; each change spills out of the button that was pressed. */
export function LanguageToggle() {
  const lang = useLang();
  const langRef = useRef<HTMLButtonElement>(null);
  return <button ref={langRef} type="button" className="pref-toggle language-toggle" aria-label={hi.switchLanguage}
    title={hi.switchLanguage}
    onClick={() => spillFrom(langRef.current, () => setLang(lang === 'hi' ? 'en' : 'hi'))}>
    <span className="pref-toggle-glyph" lang={lang === 'hi' ? 'en' : 'hi'} aria-hidden="true">{hi.languageGlyph}</span>
  </button>;
}

export function PrefToggles({ showLanguage = true }: { showLanguage?: boolean }) {
  const theme = useTheme();
  const themeRef = useRef<HTMLButtonElement>(null);
  return <div className="pref-toggles">
    {showLanguage && <LanguageToggle />}
    <button ref={themeRef} type="button" className="pref-toggle" aria-label={theme === 'dark' ? hi.lightMode : hi.darkMode}
      title={theme === 'dark' ? hi.lightMode : hi.darkMode}
      onClick={() => spillFrom(themeRef.current, () => setTheme(theme === 'dark' ? 'light' : 'dark'))}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" focusable="false">
        {theme === 'dark'
          ? <><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></>
          : <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>}
      </svg>
    </button>
  </div>;
}
