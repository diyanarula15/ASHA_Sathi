import { useRef } from 'react';
import { Icon } from '../../components/Icon';
import { Loader } from '../../components/Loader';
import { PrimaryButton } from '../../components/PrimaryButton';
import { StatusLabel } from '../../components/StatusLabel';
import { PRIMARY_TRANSCRIPT } from '../../fixtures/transcripts';
import { hi } from '../../i18n';
import { captureCopy, inputModeLabels } from '../../i18n/capture';
import { voiceCopy } from '../../i18n/voice';
import { MicControl } from '../voice/MicControl';
import type { VoiceCapture } from '../voice/contracts';
import type { VisitController, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import '../../styles/capture.css';

type CaptureProps = { snapshot: VisitWorkflowSnapshot; controller: VisitController; voice?: VoiceCapture };

export function Capture({ snapshot, controller, voice }: CaptureProps) {
  const transcriptRef = useRef<HTMLTextAreaElement>(null);
  const context = snapshot.context;
  if (!context) return null;
  const processing = snapshot.phase === 'processing';
  const error = snapshot.error ? captureCopy.errors[snapshot.error] : null;
  return (
    <section className="capture-workflow" aria-busy={processing}>
      <p className="eyebrow">{captureCopy.captureStep}</p>
      <h1 tabIndex={-1}>{captureCopy.captureHeading}</h1>
      <p className="capture-prompt">{captureCopy.capturePrompt}</p>

      {voice ? (
        <MicControl
          voice={voice}
          context={{ kind: 'visit_summary' }}
          label={voiceCopy.labels.start}
          disabled={processing}
          onRecovered={(text) => { controller.setTranscriptInput(text, context); }}
        />
      ) : (
        <div className="microphone-foundation">
          <button
            type="button"
            className="mic-button"
            disabled
            aria-label={captureCopy.microphone}
            aria-describedby="capture-mic-unavailable"
          >
            <Icon name="mic" size={40} />
          </button>
          <p id="capture-mic-unavailable">{captureCopy.liveUnavailable}</p>
          <p className="small muted">{captureCopy.availableInputs}</p>
        </div>
      )}

      <p className="capture-input-mode" role="status">
        <span>{captureCopy.inputMode}: </span>
        <StatusLabel tone={snapshot.inputMode === 'sample' ? 'amber' : 'neutral'}>
          {inputModeLabels[snapshot.inputMode]}
        </StatusLabel>
      </p>

      <form
        className="capture-transcript-form"
        onSubmit={(event) => {
          event.preventDefault();
          void controller.submitTranscript(snapshot.transcriptInput, 'typed', context);
        }}
      >
        <label htmlFor="visit-transcript">{captureCopy.transcriptLabel}</label>
        <p id="visit-transcript-help" className="small muted">{captureCopy.inputHelp}</p>
        <textarea
          ref={transcriptRef}
          id="visit-transcript"
          rows={6}
          value={snapshot.transcriptInput}
          placeholder={captureCopy.transcriptPlaceholder}
          aria-describedby="visit-transcript-help capture-submit-help"
          onChange={(event) => controller.setTranscriptInput(event.target.value, context)}
        />
        <p id="capture-submit-help" className="small muted">{captureCopy.submitHelp}</p>
        {error && <p className="capture-error" role="alert">{error}</p>}
        {processing && <p className="capture-processing" role="status"><Loader label={captureCopy.processing} /></p>}
        <PrimaryButton type="submit" disabled={processing}>{captureCopy.submit}</PrimaryButton>
      </form>

      <div className="capture-secondary-actions">
        <PrimaryButton
          variant="secondary"
          disabled={processing}
          onClick={() => { void controller.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', context); }}
        >
          {captureCopy.sample}
        </PrimaryButton>
        <PrimaryButton
          variant="secondary"
          onClick={() => {
            controller.setTranscriptInput(snapshot.transcriptInput, context);
            transcriptRef.current?.focus();
          }}
        >
          {captureCopy.typed}
        </PrimaryButton>
        <PrimaryButton variant="secondary" onClick={() => controller.editField('bp', context)}>
          {captureCopy.oneByOne}
        </PrimaryButton>
      </div>
      <p className="draft-notice">{hi.draftNotice}</p>
    </section>
  );
}
