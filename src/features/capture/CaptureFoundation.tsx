import type { Visit } from '../../domain/types';
import { Icon } from '../../components/Icon';
import { StatusLabel } from '../../components/StatusLabel';
import { en, hi } from '../../i18n';

type CaptureFoundationProps = {
  draft: Visit;
  onTranscriptChange: (text: string) => void;
};

export function CaptureFoundation({ draft, onTranscriptChange }: CaptureFoundationProps) {
  return (
    <section className="capture-foundation">
      <p className="eyebrow">{hi.step}</p>
      <h1 tabIndex={-1}>{hi.captureHeading}</h1>
      <p className="english" lang="en">{en.capture}</p>
      <p className="capture-prompt">{hi.capturePrompt}</p>

      <div className="microphone-foundation">
        <button
          type="button"
          className="mic-button"
          disabled
          aria-label={hi.microphone}
          aria-describedby="mic-unavailable"
        >
          <Icon name="mic" size={40} />
        </button>
        <p id="mic-unavailable">{hi.microphoneUnavailable}</p>
        <p className="small muted">{hi.captureFoundation}</p>
      </div>

      <div className="draft-input">
        <StatusLabel tone="neutral">{hi.typedMode}</StatusLabel>
        <label htmlFor="draft-transcript">{hi.transcript}</label>
        <textarea
          id="draft-transcript"
          rows={6}
          placeholder={hi.transcriptPlaceholder}
          value={draft.transcript}
          onChange={(event) => onTranscriptChange(event.target.value)}
        />
        <p className="draft-notice">{hi.draftNotice}</p>
      </div>

      <div className="sample-foundation">
        <button
          type="button"
          className="button button--secondary"
          disabled
          aria-describedby="sample-unavailable"
        >
          {hi.sample}
        </button>
        <p id="sample-unavailable" className="small muted">{hi.sampleUnavailable}</p>
      </div>
    </section>
  );
}
