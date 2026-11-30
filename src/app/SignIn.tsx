import { useEffect, useId, useState } from 'react';
import { PrefToggles } from '../components/PrefToggles';
import { WireLaunchSplash } from '../components/WireLaunchSplash';
import { canPlayWireSplash } from '../components/wireSplashSupport';
import { WireLogo } from '../components/WireLogo';
import { hi } from '../i18n';
import { useLang } from '../i18n/locale';
import { isValidAshaId, signIn, type AshaProfile } from './profile';

type SignInProps = {
  onSignedIn?: (profile: AshaProfile) => void;
};

/** First screen: the ASHA gives her name and ASHA ID once; the app then greets her by name. */
export function SignIn({ onSignedIn }: SignInProps = {}) {
  const lang = useLang(); // re-render in the new language
  const [revealed, setRevealed] = useState<boolean>(() => !canPlayWireSplash());
  const [name, setName] = useState('');
  const [ashaId, setAshaId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  useEffect(() => {
    document.title = `${hi.brandHindi} · ${hi.signInTitle}`;
  }, [lang]);
  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return setError(hi.nameMissing);
    if (!isValidAshaId(ashaId)) return setError(hi.idInvalid);
    const nextProfile: AshaProfile = { name: trimmed, ashaId };
    if (!signIn(nextProfile)) return setError(hi.profileSaveFailed);
    onSignedIn?.(nextProfile);
  };
  return <>
    <WireLaunchSplash mode="launch" onReveal={() => setRevealed(true)} />
    <main className={`signin wire-reveal-target${revealed ? ' is-revealed' : ''}`}>
    <div className="signin-top"><PrefToggles /></div>
    <div className="signin-hero">
      <WireLogo size={208} />
      <h1 className="signin-wordmark notranslate" translate="no">{hi.brandHindi}</h1>
      <p className="signin-tagline">{hi.tagline}</p>
    </div>
    <form className="signin-form" noValidate onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <label className="field">
        <span className="field-label">{hi.yourName}</span>
        <input value={name} placeholder={hi.namePlaceholder} autoComplete="name" enterKeyHint="next" aria-invalid={error === hi.nameMissing}
          aria-describedby={error ? errorId : undefined} onChange={(event) => { setName(event.target.value); setError(null); }} />
      </label>
      <label className="field">
        <span className="field-label">{hi.ashaId} <span className="field-hint">· {hi.ashaIdHelp}</span></span>
        <input className="field-digits" value={ashaId} placeholder={hi.ashaIdPlaceholder} inputMode="numeric" autoComplete="off" enterKeyHint="go" maxLength={10}
          aria-invalid={error === hi.idInvalid} aria-describedby={error ? errorId : undefined}
          onChange={(event) => { setAshaId(event.target.value.replace(/\D/g, '')); setError(null); }} />
      </label>
      {error && <p id={errorId} className="signin-error" role="alert">{error}</p>}
      <button type="submit" className="button button--primary">{hi.continue}
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
      </button>
      <p className="signin-fine">{hi.demoOnly}</p>
    </form>
  </main></>;
}
