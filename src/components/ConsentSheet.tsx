import { en, hi } from '../i18n';
import { captureCopy } from '../i18n/capture';
import { Icon } from './Icon';
import { PrimaryButton } from './PrimaryButton';
import { WireframeAccent } from './WireframeAccent';

export function ConsentSheet({
  onAllow,
  onDecline,
  liveSpeechAvailable = true,
}: {
  onAllow: () => void;
  onDecline: () => void;
  liveSpeechAvailable?: boolean;
}) {
  return (
    <section className="consent-sheet">
      <div className="consent-mark">
        <WireframeAccent variant="care-medallion" />
        <div className="feature-icon"><Icon name="mic" size={30} /></div>
      </div>
      <h1 tabIndex={-1}>{hi.consentTitle}</h1>
      <p className="english" lang="en">{en.consent}</p>
      <div className="disclosure">
        {hi.consentDisclosure.map((line) => <p key={line}>{line}</p>)}
      </div>
      <p className="muted">{hi.consentHelp}</p>
      {!liveSpeechAvailable && <p className="foundation-note">{captureCopy.consentAvailableInputs}</p>}
      <div className="button-stack">
        <PrimaryButton onClick={onAllow}>{hi.allow}</PrimaryButton>
        <PrimaryButton variant="secondary" onClick={onDecline}>{hi.typeInstead}</PrimaryButton>
      </div>
    </section>
  );
}
