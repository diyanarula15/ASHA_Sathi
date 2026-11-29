import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Icon } from '../../components/Icon';
import { Loader } from '../../components/Loader';
import { PatientMemoryCard } from '../../components/PatientMemoryCard';
import { PrimaryButton } from '../../components/PrimaryButton';
import { StatusLabel } from '../../components/StatusLabel';
import { dateInTimeZone, systemClock } from '../../domain/clock';
import { isISODate } from '../../domain/date';
import type { ClinicalField, ClinicalValues, DraftIdentity, ParseResult } from '../../domain/engineContracts';
import { MAX_PARSER_TRANSCRIPT_CHARS, parseVisit } from '../../domain/parser/parseVisit';
import { selectPatientMemory } from '../../domain/patientMemory';
import type { Field, Visit, VocabularySnapshot } from '../../domain/types';
import { PRIMARY_TRANSCRIPT } from '../../fixtures/transcripts';
import { formatDate, hi } from '../../i18n';
import { captureCopy, findingLabel, inputModeLabels } from '../../i18n/capture';
import { useLang } from '../../i18n/locale';
import { p0Copy } from '../../i18n/p0';
import { voiceCopy } from '../../i18n/voice';
import { CAPTURE_AUTO_ARM_MS } from '../../services/speech/handsFree';
import { MicControl } from '../voice/MicControl';
import type { VoiceCapture, VoiceCaptureState } from '../voice/contracts';
import type { VisitController, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import '../../styles/capture.css';

type CaptureProps = {
  snapshot: VisitWorkflowSnapshot;
  controller: VisitController;
  voice?: VoiceCapture;
  savedVisits?: readonly Visit[];
  vocabulary?: VocabularySnapshot;
  /** One-shot hands-free handoff token from VoiceAssistant; auto-arms the clinical mic once after a short silence buffer. */
  autoArmToken?: number | null;
  onConsumeAutoArm?: (token: number) => void;
};

const subscribeNoop = () => () => {};
const noVoiceState = (): VoiceCaptureState | null => null;

const CHECKLIST_FIELDS: readonly ClinicalField[] = [
  'monthsPregnant', 'bp', 'followUpDate', 'symptoms', 'medicinesGiven',
];
const QUICK_GROUPS = ['symptoms', 'medicines', 'followUp'] as const;

function isRequiredField(field: ClinicalField): field is 'monthsPregnant' | 'bp' | 'followUpDate' {
  return field === 'monthsPregnant' || field === 'bp' || field === 'followUpDate';
}

function effectiveField<K extends ClinicalField>(
  field: K,
  preview: ParseResult | null,
  visit: Visit | undefined,
): Field<ClinicalValues[K]> | null {
  const candidate = preview?.fields[field] ?? null;
  const existing = (visit?.[field] ?? null) as Field<ClinicalValues[K]> | null;
  if (candidate && candidate.state !== 'missing') {
    if (existing?.state === 'confirmed' && candidate.state === 'needs_confirmation'
      && JSON.stringify(existing.value) === JSON.stringify(candidate.value)) {
      return existing;
    }
    return candidate;
  }
  if (existing && existing.state !== 'missing') return existing;
  return candidate ?? existing;
}

function checklistEntry(
  field: ClinicalField,
  preview: ParseResult | null,
  visit: Visit | undefined,
): { status: 'ready' | 'attention' | 'pending'; symbol: string; detail: string } {
  const current = effectiveField(field, preview, visit);
  const state = current?.state ?? 'missing';
  if (state === 'invalid' || state === 'ambiguous') {
    return { status: 'attention', symbol: '!', detail: captureCopy.fieldNeedsCheck };
  }
  if (state === 'needs_confirmation' || state === 'confirmed') {
    let detail = '';
    if (field === 'bp') {
      const bp = (current as Field<{ systolic: number; diastolic: number }>).value;
      if (bp) detail = `${bp.systolic}/${bp.diastolic}`;
    } else if (field === 'monthsPregnant') {
      const months = (current as Field<number>).value;
      if (months !== null) detail = `${months} ${captureCopy.months}`;
    } else if (field === 'followUpDate') {
      const date = (current as Field<string>).value;
      if (date !== null) detail = isISODate(date) ? formatDate(date) : date;
    } else if (field === 'symptoms') {
      const items = (current as Field<string[]>).value;
      if (items) {
        detail = items.length === 0
          ? captureCopy.checklistNone
          : items.length === 1 ? findingLabel(items[0]!) : `${findingLabel(items[0]!)} +${items.length - 1}`;
      }
    } else {
      const items = (current as Field<string[]>).value;
      if (items) {
        detail = items.length === 0 ? captureCopy.checklistNone : items.map(findingLabel).join(', ');
      }
    }
    return { status: 'ready', symbol: '✓', detail };
  }
  return {
    status: 'pending',
    symbol: '○',
    detail: isRequiredField(field) ? captureCopy.fieldPending : captureCopy.fieldOptional,
  };
}

function togglePhrase(current: string, phrase: string): string {
  const index = current.indexOf(phrase);
  if (index >= 0) {
    const before = current.slice(0, index).trimEnd();
    const after = current.slice(index + phrase.length).trimStart();
    return [before, after].filter(Boolean).join(' ');
  }
  const trimmed = current.trimEnd();
  if (!trimmed) return phrase;
  return /[.।,?!;\n]$/u.test(trimmed) ? `${trimmed} ${phrase}` : `${trimmed}। ${phrase}`;
}

export function Capture({
  snapshot, controller, voice, savedVisits, vocabulary, autoArmToken = null, onConsumeAutoArm,
}: CaptureProps) {
  const lang = useLang();
  const transcriptRef = useRef<HTMLTextAreaElement>(null);
  const quickAssistRef = useRef<HTMLDetailsElement>(null);
  const speakSeqRef = useRef(0);
  const speakingRef = useRef(false);
  const voiceState = useSyncExternalStore(
    voice?.subscribe ?? subscribeNoop,
    voice?.getState ?? noVoiceState,
    voice?.getState ?? noVoiceState,
  );
  const context = snapshot.context;
  const sessionId = context?.sessionId ?? '';
  const [speakingState, setSpeakingState] = useState<{ sessionId: string; active: boolean }>({
    sessionId,
    active: false,
  });
  const speakingMemory = speakingState.sessionId === sessionId && speakingState.active;
  const visit = snapshot.engine?.visit;
  const beneficiary = snapshot.beneficiary;
  const transcriptInput = snapshot.transcriptInput;
  const beneficiaryId = visit?.beneficiaryId ?? beneficiary?.id ?? context?.beneficiaryId ?? '';
  const referenceDate = visit?.visitDate ?? dateInTimeZone(systemClock());
  const voiceAvailable = voiceState?.availability === 'available';
  const voiceActive = Boolean(
    voiceState?.recording && ['connecting', 'listening', 'stopping'].includes(voiceState.recording.status),
  );
  const canAutoArm = Boolean(
    autoArmToken !== null
    && voice
    && context
    && snapshot.phase === 'ready'
    && transcriptInput.trim().length === 0
    && snapshot.submittedTranscript.trim().length === 0
    && voiceAvailable
    && !voiceActive,
  );

  // One-shot hands-free mic auto-arming after an echo-tail silence buffer. StrictMode-safe (cleanup only cancels timer).
  useEffect(() => {
    if (autoArmToken === null || !voice) return;
    if (voiceActive || voice.isBusy?.() || transcriptInput.trim().length > 0 || snapshot.submittedTranscript.trim().length > 0) {
      onConsumeAutoArm?.(autoArmToken);
      return;
    }
    if (!canAutoArm) return;
    const timer = setTimeout(() => {
      onConsumeAutoArm?.(autoArmToken);
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (voice.isBusy?.()) return;
      voice.start({ kind: 'visit_summary' });
    }, CAPTURE_AUTO_ARM_MS);
    return () => { clearTimeout(timer); };
  }, [
    autoArmToken, canAutoArm, onConsumeAutoArm, snapshot.submittedTranscript,
    transcriptInput, voice, voiceActive,
  ]);

  const memory = useMemo(() => {
    if (!savedVisits || !beneficiaryId) return null;
    return selectPatientMemory(beneficiaryId, savedVisits, referenceDate, { excludeVisitId: visit?.id });
  }, [beneficiaryId, referenceDate, savedVisits, visit?.id]);

  useEffect(() => {
    if (!voice) return;
    const unsubscribe = voice.subscribe(() => {
      const status = voice.getState().recording?.status;
      if (status === 'connecting' || status === 'listening' || status === 'stopping') {
        speakSeqRef.current += 1;
        speakingRef.current = false;
        setSpeakingState((cur) => (cur.sessionId === sessionId && cur.active ? { sessionId, active: false } : cur));
      }
    });
    return () => {
      unsubscribe();
      speakSeqRef.current += 1;
      if (speakingRef.current) {
        speakingRef.current = false;
        voice.cancel();
      }
    };
  }, [voice, sessionId]);

  const preview = useMemo(() => {
    if (!context || transcriptInput.trim().length === 0) return null;
    const draft: DraftIdentity = {
      id: visit?.id ?? context.draftId,
      beneficiaryId: visit?.beneficiaryId ?? context.beneficiaryId,
      visitType: visit?.visitType ?? beneficiary?.visitType ?? 'ANC',
      ancStage: visit?.ancStage ?? beneficiary?.ancStage ?? 1,
      revision: visit?.revision ?? 1,
      visitDate: visit?.visitDate ?? dateInTimeZone(systemClock()),
    };
    try {
      return parseVisit(transcriptInput, { draft, source: 'typed', ...(vocabulary ? { vocabulary } : {}) });
    } catch {
      return null;
    }
  }, [beneficiary?.ancStage, beneficiary?.visitType, context, transcriptInput, visit, vocabulary]);

  if (!context) return null;
  const handleSpeakMemory = (text: string) => {
    if (!voice) return;
    const seq = ++speakSeqRef.current;
    speakingRef.current = true;
    setSpeakingState({ sessionId, active: true });
    try {
      Promise.resolve(voice.speak({ sessionId, language: 'hi-IN', text }))
        .catch(() => undefined)
        .finally(() => {
          if (speakSeqRef.current === seq) {
            speakingRef.current = false;
            setSpeakingState((cur) => (cur.sessionId === sessionId && cur.active ? { sessionId, active: false } : cur));
          }
        });
    } catch {
      if (speakSeqRef.current === seq) {
        speakingRef.current = false;
        setSpeakingState({ sessionId, active: false });
      }
    }
  };
  const handleStopSpeakMemory = () => {
    speakSeqRef.current += 1;
    speakingRef.current = false;
    voice?.cancel();
    setSpeakingState({ sessionId, active: false });
  };
  const processing = snapshot.phase === 'processing';
  const error = snapshot.error ? captureCopy.errors[snapshot.error] : null;
  const canAppend = snapshot.phase === 'ready'
    && snapshot.submittedTranscript.trim().length > 0
    && snapshot.transcriptInput.trim().length > 0;
  const appendMode = snapshot.appendTranscript ?? true;
  const checklistEntries = CHECKLIST_FIELDS.map((field) => ({
    field,
    entry: checklistEntry(field, preview, visit),
  }));
  const requiredReadyCount = checklistEntries.filter(
    ({ field, entry }) => isRequiredField(field) && entry.status === 'ready',
  ).length;
  return (
    <section className="capture-workflow" aria-busy={processing}>
      <div className="capture-voice-hero">
        <p className="eyebrow">{captureCopy.captureStep}</p>
        <h1 tabIndex={-1}>{captureCopy.captureHeading}</h1>
        <p className="capture-prompt">{captureCopy.capturePrompt}</p>

        {canAppend && (
          <label className="capture-append-toggle">
            <input
              type="checkbox"
              checked={appendMode}
              disabled={processing}
              onChange={(event) => controller.setAppendTranscript?.(event.target.checked, context)}
            />
            <span>{hi.appendVoice}</span>
          </label>
        )}

        {canAutoArm && autoArmToken !== null && (
          <div className="capture-autoarm-banner" data-testid="hands-free-arming" aria-live="polite">
            <span className="capture-autoarm-dot" aria-hidden="true" />
            <span className="capture-autoarm-text">{p0Copy.assistant.captureAutoArming}</span>
            <button
              type="button"
              className="capture-autoarm-cancel"
              onClick={() => onConsumeAutoArm?.(autoArmToken)}
            >
              {p0Copy.assistant.captureCancelArm}
            </button>
          </div>
        )}

        {voice ? (
          <MicControl
            voice={voice}
            context={{ kind: 'visit_summary' }}
            label={voiceCopy.labels.start}
            disabled={processing}
            processing={processing}
            onRecovered={(text) => {
              const existing = snapshot.transcriptInput.trim();
              const next = canAppend && appendMode && existing && !text.includes(existing) ? `${existing} ${text}` : text;
              controller.setTranscriptInput(next, context);
            }}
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
      </div>

      <div className="capture-disclosure-stack">
        <div className="capture-checklist-section">
          <div className="capture-checklist-head">
            <p className="capture-checklist-heading">{captureCopy.checklistHeading}</p>
            <p className="capture-checklist-progress" data-complete={requiredReadyCount === 3 || undefined}>
              {captureCopy.requiredProgress(requiredReadyCount, 3)}
            </p>
          </div>
          <ul className="capture-checklist" aria-label={captureCopy.checklistTitle}>
            {checklistEntries.map(({ field, entry }) => (
              <li key={field}>
                <button
                  type="button"
                  className="capture-pill"
                  data-field={field}
                  data-state={entry.status}
                  disabled={processing}
                  onClick={() => {
                    if (processing) return;
                    if (autoArmToken !== null) onConsumeAutoArm?.(autoArmToken);
                    if (isRequiredField(field)) {
                      controller.editField(field, context);
                    } else {
                      if (quickAssistRef.current) quickAssistRef.current.open = true;
                      quickAssistRef.current?.scrollIntoView?.({ block: 'nearest' });
                      transcriptRef.current?.focus();
                    }
                  }}
                >
                  <span className="capture-pill-icon" aria-hidden="true">{entry.symbol}</span>
                  <span className="capture-pill-label">{captureCopy.labels[field]}</span>
                  <span className="capture-pill-value">{entry.detail}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>

        {memory && (
          <details className="capture-memory-row information-disclosure">
            <summary>{lang === 'hi' ? 'पिछली मुलाक़ातें देखें' : 'View previous visits'}</summary>
            <PatientMemoryCard
              memory={memory}
              compact
              speaking={speakingMemory}
              onSpeak={voice ? handleSpeakMemory : undefined}
              onStopSpeak={voice ? handleStopSpeakMemory : undefined}
            />
          </details>
        )}

        <details ref={quickAssistRef} className="capture-quick-assist">
          <summary>{captureCopy.quickAddTitle}</summary>
          <div className="capture-quick-groups">
            {QUICK_GROUPS.map((group) => {
              const chips = captureCopy.quickAddChips.filter((chip) => chip.group === group);
              return (
                <div key={group} className="capture-quick-group">
                  <p className="capture-quick-group-label">{captureCopy.quickAddGroups[group]}</p>
                  <div className="capture-quick-chips">
                    {chips.map((chip) => {
                      const active = transcriptInput.includes(chip.phrase);
                      return (
                        <button
                          key={chip.id}
                          type="button"
                          className="capture-chip"
                          aria-pressed={active}
                          disabled={processing}
                          onClick={() => {
                            if (processing) return;
                            if (autoArmToken !== null) onConsumeAutoArm?.(autoArmToken);
                            controller.setTranscriptInput(togglePhrase(transcriptInput, chip.phrase), context);
                          }}
                        >
                          {chip.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </details>

        <div className="capture-manual-section">
          <div className="capture-manual-head">
            <p className="capture-checklist-title">{captureCopy.manualSectionTitle}</p>
            <p className="capture-input-mode" role="status">
              <span className="sr-only">{captureCopy.inputMode}: </span>
              <StatusLabel tone={snapshot.inputMode === 'sample' ? 'amber' : 'neutral'}>
                {inputModeLabels[snapshot.inputMode]}
              </StatusLabel>
            </p>
          </div>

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
              rows={3}
              maxLength={MAX_PARSER_TRANSCRIPT_CHARS}
              value={snapshot.transcriptInput}
              placeholder={captureCopy.transcriptPlaceholder}
              aria-describedby="visit-transcript-help capture-submit-help"
              onChange={(event) => {
                if (autoArmToken !== null) onConsumeAutoArm?.(autoArmToken);
                controller.setTranscriptInput(event.target.value, context);
              }}
            />
            <p id="capture-submit-help" className="small muted">{captureCopy.submitHelp}</p>
            {error && <p className="capture-error" role="alert">{error}</p>}
            {processing && <p className="capture-processing" role="status"><Loader label={captureCopy.processing} variant="wireframe" /></p>}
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
        </div>
      </div>
    </section>
  );
}
