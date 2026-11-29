import { useSyncExternalStore } from 'react';
import type { Beneficiary, VocabularySnapshot } from '../domain/types';
import { selectActiveVocabulary, vocabularyScopeFor } from '../domain/vocabulary';
import type { LocalVisitRepository } from '../services/persistence/contracts';
import type { SpeechCapabilities } from '../services/speech/capabilities';
import { playEarcon, setSoundCuesEnabled, useSoundCues } from '../services/speech/earcons';
import { setHandsFreeVoiceEnabled, useHandsFreeVoice } from '../services/speech/handsFree';
import { getLocalSpeechStatus, localCaptureSupported, refreshLocalSpeech, subscribeLocalSpeech } from '../services/speech/localStatus';
import { EmptyState } from '../components/EmptyState';
import { Loader } from '../components/Loader';
import { PrefToggles } from '../components/PrefToggles';
import { PrimaryButton } from '../components/PrimaryButton';
import { StatusLabel } from '../components/StatusLabel';
import { VocabularyManager } from '../features/vocabulary/VocabularyManager';
import type { VoiceCapture } from '../features/voice/contracts';
import { en, hi } from '../i18n';
import { useLang } from '../i18n/locale';
import { p0Copy } from '../i18n/p0';
import { persistenceCopy } from '../i18n/persistence';
import { useProfile } from './profile';

export type ConsentStatus = 'unknown' | 'granted' | 'declined';

const subscribeNoop = () => () => {};
const noSnapshot = () => null;

type SettingsProps = {
  simulatedOffline: boolean;
  pendingSync?: number;
  settingsWriteFailed?: boolean;
  onToggleOffline: () => void;
  capabilities: SpeechCapabilities;
  consent: ConsentStatus;
  onRevoke: () => void;
  onAnm: () => void;
  onReset: () => void;
  vocabulary?: VocabularySnapshot;
  beneficiaries?: readonly Beneficiary[];
  repository?: LocalVisitRepository;
  voice?: VoiceCapture;
  onGrantConsent?: () => void;
};

export function Settings({
  simulatedOffline, pendingSync, settingsWriteFailed, onToggleOffline, capabilities, consent, onRevoke, onAnm, onReset,
  vocabulary, beneficiaries, repository, voice, onGrantConsent,
}: SettingsProps) {
  const lang = useLang();
  const soundCues = useSoundCues();
  const handsFree = useHandsFreeVoice();
  const profile = useProfile();
  const localSpeech = useSyncExternalStore(subscribeLocalSpeech, getLocalSpeechStatus, getLocalSpeechStatus);
  const persisted = useSyncExternalStore(
    repository?.subscribe ?? subscribeNoop,
    repository?.getSnapshot ?? noSnapshot,
    repository?.getSnapshot ?? noSnapshot,
  );
  const scopeId = vocabulary?.scopeId ?? vocabularyScopeFor(profile);
  const activeVocabulary = vocabulary ?? (repository
    ? selectActiveVocabulary(persisted, scopeId)
    : { version: 0, scopeId, entries: [] });
  const activeBeneficiaries = beneficiaries ?? persisted?.beneficiaries ?? [];

  return (
    <>
      <h1 tabIndex={-1}>{hi.settings}</h1>
      <p className="english" lang="en">{en.settings}</p>

      <section className="settings-section">
        <div className="settings-pref-row">
          <div>
            <h2>{hi.appearanceHeading}</h2>
            <p className="small muted">{hi.appearanceHelp}</p>
          </div>
          <PrefToggles showLanguage={false} />
        </div>
      </section>

      <section className="settings-section">
        <h2>{hi.simulation}</h2>
        <button
          type="button"
          className="offline-toggle"
          role="switch"
          aria-checked={simulatedOffline}
          aria-label={hi.simulation}
          onClick={onToggleOffline}
        >
          <span>{hi.simulation}</span>
          <span
            className={simulatedOffline ? 'switch-track is-on' : 'switch-track'}
            aria-hidden="true"
          >
            <span />
          </span>
          <strong>{simulatedOffline ? hi.on : hi.off}</strong>
        </button>
        <p className="muted">{pendingSync === undefined ? hi.simulationMemoryHelp : hi.simulationHelp}</p>
        {pendingSync !== undefined && <p role="status">{persistenceCopy.pendingSyncCount} <strong>{pendingSync}</strong></p>}
        {settingsWriteFailed && <p className="capture-error" role="alert">{persistenceCopy.offlineWriteFailed}</p>}
      </section>

      <section className="settings-section">
        <h2>{hi.speechHeading}</h2>
        <p data-testid="speech-capability">
          {capabilities.recognition === 'local'
            ? hi.speechLocalSupported
            : capabilities.recognitionSupported ? hi.speechSupported : hi.speechUnsupported}
        </p>
        {localSpeech.state === 'loading' && (
          <p className="small muted"><Loader label={hi.speechLoading} variant="wireframe" /></p>
        )}
        <p className="small">
          {capabilities.hindiVoiceAvailable ? hi.hindiVoiceAvailable : hi.hindiVoiceUnavailable}
        </p>
        <StatusLabel>{capabilities.recognitionSupported ? hi.activeInputWithVoice : hi.activeInput}</StatusLabel>
        <button
          type="button"
          className="offline-toggle"
          role="switch"
          aria-checked={soundCues}
          aria-label={hi.soundCuesLabel}
          onClick={() => {
            const next = !soundCues;
            setSoundCuesEnabled(next);
            if (next) playEarcon('complete');
          }}
        >
          <span>{hi.soundCuesLabel}</span>
          <span className={soundCues ? 'switch-track is-on' : 'switch-track'} aria-hidden="true">
            <span />
          </span>
          <strong>{soundCues ? hi.on : hi.off}</strong>
        </button>
        <p className="small muted">{hi.soundCuesHelp}</p>
        <button
          type="button"
          className="offline-toggle"
          role="switch"
          aria-checked={handsFree}
          aria-label={p0Copy.assistant.handsFreeLabel}
          onClick={() => setHandsFreeVoiceEnabled(!handsFree)}
        >
          <span>{p0Copy.assistant.handsFreeLabel}</span>
          <span className={handsFree ? 'switch-track is-on' : 'switch-track'} aria-hidden="true">
            <span />
          </span>
          <strong>{handsFree ? hi.on : hi.off}</strong>
        </button>
        <p className="small muted">{p0Copy.assistant.handsFreeHelp}</p>
        {localCaptureSupported() && (
          <PrimaryButton variant="secondary" onClick={() => refreshLocalSpeech()}>
            {hi.speechRecheck}
          </PrimaryButton>
        )}
        <details className="information-disclosure">
          <summary>{lang === 'hi' ? 'आवाज़ की जानकारी' : 'About voice'}</summary>
          <p className="small muted">{capabilities.recognition === 'local' ? hi.speechLocalHelp : hi.speechHelp}</p>
          {localSpeech.state === 'ready' && localSpeech.model && (
            <p className="small muted" data-testid="speech-local-model">{hi.speechActiveModel(localSpeech.model)}</p>
          )}
        </details>
      </section>

      <section className="settings-section">
        <VocabularyManager
          beneficiaries={activeBeneficiaries}
          vocabulary={activeVocabulary}
          repository={repository}
          voice={voice}
          voiceConsent={consent}
          capabilities={capabilities}
          onGrantConsent={onGrantConsent}
        />
      </section>

      <section className="settings-section">
        <h2>{hi.consentTitle}</h2>
        <p role="status">
          {consent === 'granted'
            ? hi.consentAllowed
            : consent === 'declined' ? hi.consentDeclined : hi.consentUnknown}
        </p>
        <div className="button-stack">
          {consent !== 'granted' && onGrantConsent && (
            <PrimaryButton onClick={onGrantConsent}>{hi.allow}</PrimaryButton>
          )}
          <PrimaryButton variant="secondary" disabled={consent !== 'granted'} onClick={onRevoke}>
            {hi.revoke}
          </PrimaryButton>
        </div>
      </section>

      <section className="settings-section">
        <h2>{hi.anmHeading}</h2>
        <p className="muted">{hi.anmRoleHelp}</p>
        <PrimaryButton variant="secondary" onClick={onAnm}>{hi.anmSwitch}</PrimaryButton>
      </section>

      <EmptyState title={hi.limitations} description={pendingSync === undefined ? hi.limitationsMemoryHelp : hi.limitationsHelp} />
      <PrimaryButton variant="danger" onClick={onReset}>{hi.reset}</PrimaryButton>
    </>
  );
}
