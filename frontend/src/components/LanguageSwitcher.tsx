import { LANGS, setLang, useLang, t } from '../i18n';

/**
 * UX_REPORT #1 — one language at a time, and the user picks which.
 * A tiny segmented control; keyboard-reachable and labelled for screen readers.
 */
export default function LanguageSwitcher({ variant = 'dark' }: { variant?: 'dark' | 'light' }) {
  const lang = useLang();
  return (
    <div className={`lang-switcher lang-switcher-${variant}`} role="group" aria-label={t('header.language')}>
      {LANGS.map(l => (
        <button
          key={l.code}
          type="button"
          className={`lang-option ${l.code === lang ? 'active' : ''}`}
          onClick={() => setLang(l.code)}
          aria-pressed={l.code === lang}
          title={l.label}
        >
          {l.flag}
        </button>
      ))}
    </div>
  );
}
