import type { SpeechCapabilities } from '../services/speech/capabilities';
import { EmptyState } from '../components/EmptyState';
import { PrimaryButton } from '../components/PrimaryButton';
import { StatusLabel } from '../components/StatusLabel';
import { en, hi } from '../i18n';
import { persistenceCopy } from '../i18n/persistence';

export type ConsentStatus = 'unknown' | 'granted' | 'declined';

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
};

export function Settings({
  simulatedOffline, pendingSync, settingsWriteFailed, onToggleOffline, capabilities, consent, onRevoke, onAnm, onReset,
}: SettingsProps) {
  return (
    <>
      <h1 tabIndex={-1}>{hi.settings}</h1>
      <p className="english" lang="en">{en.settings}</p>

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
          {capabilities.recognitionSupported ? hi.speechSupported : hi.speechUnsupported}
        </p>
        <p className="small muted">{hi.speechHelp}</p>
        <p className="small">
          {capabilities.hindiVoiceAvailable ? hi.hindiVoiceAvailable : hi.hindiVoiceUnavailable}
        </p>
        <StatusLabel>{hi.activeInput}</StatusLabel>
      </section>

      <section className="settings-section">
        <h2>{hi.consentTitle}</h2>
        <p role="status">
          {consent === 'granted'
            ? hi.consentAllowed
            : consent === 'declined' ? hi.consentDeclined : hi.consentUnknown}
        </p>
        <PrimaryButton variant="secondary" disabled={consent !== 'granted'} onClick={onRevoke}>
          {hi.revoke}
        </PrimaryButton>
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
