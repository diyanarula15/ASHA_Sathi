import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { PrimaryButton } from '../../components/PrimaryButton';
import { StatusLabel } from '../../components/StatusLabel';
import { MEDICINE_CODES, SYMPTOMS, type MedicineCode, type SymptomCode } from '../../domain/engineContracts';
import type { Beneficiary, VocabularyEntry, VocabularySnapshot, VocabularyTarget } from '../../domain/types';
import {
  APPROVED_MEDICAL_HINT_TERMS, MAX_VOCABULARY_ENTRIES_PER_SCOPE, validateVocabularyEntry,
} from '../../domain/vocabulary';
import { useLang } from '../../i18n/locale';
import {
  formatBeneficiaryOptionLabel, formatVocabularyTargetLabel, p2Copy, type VocabularyCategory,
  vocabularyStorageErrorMessage, vocabularyValidationMessage,
} from '../../i18n/p2';
import { failureMessage } from '../../i18n/voice';
import type { LocalVisitRepository, PersistenceResult } from '../../services/persistence/contracts';
import type { SpeechCapabilities } from '../../services/speech/capabilities';
import type { VoiceConsent } from '../visit-workflow/contracts';
import type { VoiceCapture, VoiceCaptureState } from '../voice/contracts';
import '../../styles/workflow.css';

export type VocabularyManagerProps = {
  beneficiaries: readonly Beneficiary[];
  vocabulary: VocabularySnapshot;
  repository?: LocalVisitRepository;
  voice?: VoiceCapture;
  voiceConsent?: VoiceConsent;
  capabilities?: SpeechCapabilities;
  onGrantConsent?: () => void;
  onSaveEntries?: (entries: readonly VocabularyEntry[], expectedVersion: number) => PersistenceResult;
};

type FormMode = 'closed' | 'add' | 'edit';

const subscribeNoop = () => () => {};
const DEFAULT_VOICE_STATE: VoiceCaptureState = {
  availability: 'unsupported',
  recording: null,
  listening: null,
  visit: null,
  failures: 0,
  recoveredText: null,
};
const getNoVoiceState = () => DEFAULT_VOICE_STATE;
const CATEGORIES: readonly VocabularyCategory[] = ['symptom', 'medicine', 'beneficiary', 'hint'];

function generateEntryId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `vocab-${crypto.randomUUID()}`;
  }
  return `vocab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function safeUpdatedAt(createdAt: string): string {
  const now = new Date();
  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(now.getTime()) || (Number.isFinite(createdMs) && now.getTime() < createdMs)) {
    return createdAt;
  }
  return now.toISOString();
}

function defaultTargetValue(category: VocabularyCategory, beneficiaries: readonly Beneficiary[]): string {
  switch (category) {
    case 'symptom': return SYMPTOMS[0];
    case 'medicine': return MEDICINE_CODES[0];
    case 'beneficiary': return beneficiaries[0]?.id ?? '';
    case 'hint': return APPROVED_MEDICAL_HINT_TERMS[0] ?? '';
  }
}

function targetFromSelection(category: VocabularyCategory, value: string): VocabularyTarget {
  switch (category) {
    case 'symptom': return { kind: 'symptom', code: value as SymptomCode };
    case 'medicine': return { kind: 'medicine', code: value as MedicineCode };
    case 'beneficiary': return { kind: 'beneficiary', beneficiaryId: value };
    case 'hint': return { kind: 'hint', term: value };
  }
}

function selectionFromTarget(target: VocabularyTarget): { category: VocabularyCategory; value: string } {
  switch (target.kind) {
    case 'symptom': return { category: 'symptom', value: target.code };
    case 'medicine': return { category: 'medicine', value: target.code };
    case 'beneficiary': return { category: 'beneficiary', value: target.beneficiaryId };
    case 'hint': return { category: 'hint', value: target.term };
  }
}

export function VocabularyManager({
  beneficiaries,
  vocabulary,
  repository,
  voice,
  voiceConsent,
  capabilities,
  onGrantConsent,
  onSaveEntries,
}: VocabularyManagerProps) {
  useLang();
  const copy = p2Copy.vocabulary;
  const headingId = useId();
  const aliasInputId = useId();
  const categorySelectId = useId();
  const targetSelectId = useId();
  const aliasInputRef = useRef<HTMLInputElement>(null);
  const mutatingRef = useRef(false);
  const lastMutatedVersionRef = useRef<number | null>(null);
  useEffect(() => {
    lastMutatedVersionRef.current = null;
  }, [vocabulary.version]);

  const voiceState = useSyncExternalStore(
    voice?.subscribe ?? subscribeNoop,
    voice?.getState ?? getNoVoiceState,
    voice?.getState ?? getNoVoiceState,
  );

  const [formMode, setFormMode] = useState<FormMode>('closed');
  const [editingEntryId, setEditingEntryId] = useState<string | undefined>(undefined);
  const [alias, setAlias] = useState('');
  const [category, setCategory] = useState<VocabularyCategory>('symptom');
  const [targetValue, setTargetValue] = useState<string>(() => defaultTargetValue('symptom', beneficiaries));
  const [touched, setTouched] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [listening, setListening] = useState(false);
  const [heardText, setHeardText] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voicePopulated, setVoicePopulated] = useState(false);
  const dictationReqRef = useRef(0);
  const isListeningRef = useRef(false);

  const cancelDictation = useCallback(() => {
    dictationReqRef.current += 1;
    if (isListeningRef.current) {
      isListeningRef.current = false;
      voice?.cancelAssistant?.();
    }
    setListening(false);
    setHeardText('');
  }, [voice]);

  const closeForm = useCallback(() => {
    cancelDictation();
    setFormMode('closed');
    setEditingEntryId(undefined);
    setAlias('');
    setCategory('symptom');
    setTargetValue(defaultTargetValue('symptom', beneficiaries));
    setTouched(false);
    setReviewing(false);
    setVoiceError(null);
    setVoicePopulated(false);
  }, [beneficiaries, cancelDictation]);

  useEffect(() => () => {
    if (isListeningRef.current) {
      dictationReqRef.current += 1;
      isListeningRef.current = false;
      voice?.cancelAssistant?.();
    }
  }, [voice]);

  const prevScopeRef = useRef(vocabulary.scopeId);
  useEffect(() => {
    if (prevScopeRef.current !== vocabulary.scopeId) {
      prevScopeRef.current = vocabulary.scopeId;
      closeForm();
      setStorageError(null);
      setStatusMessage(null);
    }
  }, [closeForm, vocabulary.scopeId]);

  const saveEntries = useCallback(
    (nextEntries: readonly VocabularyEntry[], expectedVersion: number): PersistenceResult => {
      const result = onSaveEntries
        ? onSaveEntries(nextEntries, expectedVersion)
        : repository
          ? repository.updateVocabulary(vocabulary.scopeId, nextEntries, expectedVersion)
          : ({ ok: false, code: 'STORAGE_UNAVAILABLE' } as const);
      if (result.ok) lastMutatedVersionRef.current = expectedVersion;
      return result;
    },
    [onSaveEntries, repository, vocabulary.scopeId],
  );

  const selectedTarget = useMemo(
    () => targetFromSelection(category, targetValue),
    [category, targetValue],
  );

  const validation = useMemo(
    () => validateVocabularyEntry(
      { alias, target: selectedTarget, editingEntryId },
      vocabulary.entries,
      beneficiaries,
    ),
    [alias, beneficiaries, editingEntryId, selectedTarget, vocabulary.entries],
  );

  const hasRecognitionApi = Boolean(voice?.startAssistant)
    && (capabilities ? capabilities.recognitionSupported : voiceState.availability !== 'unsupported');
  const effectiveConsent = voiceConsent ?? (voiceState.availability === 'no-consent' ? 'unknown' : 'granted');
  const consentMissing = effectiveConsent !== 'granted';
  const voiceBlockedReason = useMemo(() => {
    if (!hasRecognitionApi) return null;
    if (voiceState.availability === 'offline') return copy.voiceOffline;
    if (voiceState.availability === 'permission-denied') return copy.voiceDenied;
    if (voiceState.availability === 'microphone-unavailable' || voiceState.availability === 'unsupported') {
      return copy.voiceUnavailable;
    }
    return null;
  }, [copy.voiceDenied, copy.voiceOffline, copy.voiceUnavailable, hasRecognitionApi, voiceState.availability]);

  const startAdd = () => {
    cancelDictation();
    setFormMode('add');
    setEditingEntryId(undefined);
    setAlias('');
    setCategory('symptom');
    setTargetValue(defaultTargetValue('symptom', beneficiaries));
    setTouched(false);
    setReviewing(false);
    setStorageError(null);
    setStatusMessage(null);
    setVoiceError(null);
    setVoicePopulated(false);
  };

  const startEdit = (entry: VocabularyEntry) => {
    cancelDictation();
    const sel = selectionFromTarget(entry.target);
    setFormMode('edit');
    setEditingEntryId(entry.id);
    setAlias(entry.alias);
    setCategory(sel.category);
    setTargetValue(sel.value);
    setTouched(false);
    setReviewing(false);
    setStorageError(null);
    setStatusMessage(null);
    setVoiceError(null);
    setVoicePopulated(false);
  };

  const handleStartDictation = () => {
    if (!hasRecognitionApi || consentMissing || voiceBlockedReason !== null || !voice?.startAssistant) return;
    const reqId = ++dictationReqRef.current;
    isListeningRef.current = true;
    setListening(true);
    setHeardText('');
    setVoiceError(null);
    setVoicePopulated(false);

    const started = voice.startAssistant({
      consentGranted: true,
      onUpdate: (snap) => {
        if (dictationReqRef.current !== reqId) return;
        setHeardText([snap.finalText, snap.interimText].filter(Boolean).join(' '));
        if (snap.status === 'error') {
          isListeningRef.current = false;
          setListening(false);
          if (snap.error?.code === 'not-allowed') setVoiceError(copy.voiceDenied);
          else if (snap.error?.code === 'audio-capture') setVoiceError(copy.voiceUnavailable);
          else setVoiceError(failureMessage(snap.error?.code));
        } else if (snap.status === 'completed' && !snap.finalText.trim()) {
          isListeningRef.current = false;
          setListening(false);
          setVoiceError(copy.voiceNoSpeech);
        } else if (snap.status === 'cancelled') {
          isListeningRef.current = false;
          setListening(false);
        }
      },
      onFinal: (text) => {
        if (dictationReqRef.current !== reqId) return;
        isListeningRef.current = false;
        setListening(false);
        const cleaned = text.trim();
        if (!cleaned) {
          setVoiceError(copy.voiceNoSpeech);
          return;
        }
        // Populate editable input only — never auto-save.
        setAlias(cleaned);
        setTouched(true);
        setReviewing(false);
        setStorageError(null);
        setVoiceError(null);
        setVoicePopulated(true);
      },
    });

    if (!started) {
      isListeningRef.current = false;
      setListening(false);
      setVoiceError(copy.voiceUnavailable);
    }
  };

  const handleReview = () => {
    setTouched(true);
    setStorageError(null);
    if (!validation.ok) {
      setReviewing(false);
      return;
    }
    setReviewing(true);
  };

  const handleSave = () => {
    if (mutatingRef.current || (!onSaveEntries && lastMutatedVersionRef.current === vocabulary.version)) return;
    mutatingRef.current = true;
    try {
      setTouched(true);
      if (!validation.ok) {
        setReviewing(false);
        return;
      }

      const trimmedAlias = alias.trim();
      const now = new Date().toISOString();

      if (formMode === 'add' && validation.duplicate && validation.existingEntry) {
        const existing = validation.existingEntry;
        if (existing.enabled && existing.alias === trimmedAlias) {
          closeForm();
          setStorageError(null);
          setStatusMessage(copy.alreadySavedNotice);
          return;
        }
        const nextEntries = vocabulary.entries.map((item) => (
          item.id === existing.id
            ? {
              ...item,
              alias: trimmedAlias,
              normalizedAlias: validation.normalizedAlias,
              enabled: true,
              updatedAt: safeUpdatedAt(item.createdAt),
            }
            : item
        ));
        const result = saveEntries(nextEntries, vocabulary.version);
        if (!result.ok) {
          setStorageError(vocabularyStorageErrorMessage(result.code));
          return;
        }
        closeForm();
        setStorageError(null);
        setStatusMessage(copy.savedNotice);
        return;
      }

      let nextEntries: readonly VocabularyEntry[];
      if (formMode === 'edit' && editingEntryId) {
        if (validation.duplicate && validation.existingEntry && validation.existingEntry.id !== editingEntryId) {
          const targetId = validation.existingEntry.id;
          nextEntries = vocabulary.entries
            .filter((item) => item.id !== editingEntryId)
            .map((item) => (
              item.id === targetId
                ? {
                  ...item,
                  alias: trimmedAlias,
                  normalizedAlias: validation.normalizedAlias,
                  enabled: true,
                  updatedAt: safeUpdatedAt(item.createdAt),
                }
                : item
            ));
        } else {
          nextEntries = vocabulary.entries.map((item) => (
            item.id === editingEntryId
              ? {
                ...item,
                alias: trimmedAlias,
                normalizedAlias: validation.normalizedAlias,
                target: selectedTarget,
                updatedAt: safeUpdatedAt(item.createdAt),
              }
              : item
          ));
        }
      } else {
        const created: VocabularyEntry = {
          id: generateEntryId(),
          alias: trimmedAlias,
          normalizedAlias: validation.normalizedAlias,
          target: selectedTarget,
          enabled: true,
          createdAt: now,
          updatedAt: now,
        };
        nextEntries = [...vocabulary.entries, created];
      }

      const result = saveEntries(nextEntries, vocabulary.version);
      if (!result.ok) {
        setStorageError(vocabularyStorageErrorMessage(result.code));
        return;
      }
      const wasEdit = formMode === 'edit';
      closeForm();
      setStorageError(null);
      setStatusMessage(wasEdit ? copy.updatedNotice : copy.savedNotice);
    } finally {
      mutatingRef.current = false;
    }
  };

  const handleToggle = (entry: VocabularyEntry) => {
    if (mutatingRef.current || (!onSaveEntries && lastMutatedVersionRef.current === vocabulary.version)) return;
    mutatingRef.current = true;
    try {
      setStorageError(null);
      setStatusMessage(null);
      const nextEntries = vocabulary.entries.map((item) => (
        item.id === entry.id
          ? { ...item, enabled: !item.enabled, updatedAt: safeUpdatedAt(item.createdAt) }
          : item
      ));
      const result = saveEntries(nextEntries, vocabulary.version);
      if (!result.ok) {
        setStorageError(vocabularyStorageErrorMessage(result.code));
        return;
      }
      setStatusMessage(entry.enabled ? copy.toggledOffNotice : copy.toggledOnNotice);
    } finally {
      mutatingRef.current = false;
    }
  };

  const handleDelete = (entry: VocabularyEntry) => {
    if (mutatingRef.current || (!onSaveEntries && lastMutatedVersionRef.current === vocabulary.version)) return;
    mutatingRef.current = true;
    try {
      setStorageError(null);
      setStatusMessage(null);
      const nextEntries = vocabulary.entries.filter((item) => item.id !== entry.id);
      const result = saveEntries(nextEntries, vocabulary.version);
      if (!result.ok) {
        setStorageError(vocabularyStorageErrorMessage(result.code));
        return;
      }
      if (editingEntryId === entry.id) closeForm();
      setStatusMessage(copy.deletedNotice);
    } finally {
      mutatingRef.current = false;
    }
  };

  const showValidationError = !validation.ok && (alias.trim().length > 0 || touched);
  const targetLabel = formatVocabularyTargetLabel(selectedTarget, beneficiaries);
  const atLimit = vocabulary.entries.length >= MAX_VOCABULARY_ENTRIES_PER_SCOPE;

  return (
    <div className="vocab-manager" aria-labelledby={headingId} data-testid="vocabulary-manager">
      <div className="vocab-header">
        <h2 id={headingId}>{copy.heading}</h2>
        <StatusLabel>{copy.entryCount(vocabulary.entries.length, MAX_VOCABULARY_ENTRIES_PER_SCOPE)}</StatusLabel>
      </div>
      <p className="muted">{copy.subtitle}</p>

      <div className="vocab-disclosure" data-testid="vocabulary-scope">
        <p className="small">
          <strong>{copy.scopeLabel}:</strong> <code>{copy.scopeValue(vocabulary.scopeId)}</code>
        </p>
        <p className="small muted">{copy.scopeNote(vocabulary.scopeId)}</p>
      </div>

      <div className="vocab-disclosure" data-testid="vocabulary-speech-disclosure">
        <p className="small"><strong>{copy.honestSpeechTitle}</strong></p>
        <p className="small muted">{copy.honestSpeechNote}</p>
      </div>

      {atLimit && (
        <p className="vocab-warning" role="status">{copy.limitBanner}</p>
      )}

      {storageError && (
        <p className="capture-error" role="alert" data-testid="vocabulary-storage-error">{storageError}</p>
      )}

      {statusMessage && !storageError && (
        <p className="vocab-status" role="status">{statusMessage}</p>
      )}

      {formMode === 'closed' ? (
        <PrimaryButton variant="secondary" onClick={startAdd}>
          {copy.teachButton}
        </PrimaryButton>
      ) : (
        <div className="vocab-form" role="region" aria-label={formMode === 'edit' ? copy.editFormTitle : copy.addFormTitle}>
          <h3>{formMode === 'edit' ? copy.editFormTitle : copy.addFormTitle}</h3>

          <div className="vocab-field">
            <label htmlFor={aliasInputId}>{copy.aliasLabel}</label>
            <input
              id={aliasInputId}
              ref={aliasInputRef}
              type="text"
              value={alias}
              placeholder={copy.aliasPlaceholder}
              onChange={(event) => {
                setAlias(event.target.value);
                setTouched(true);
                setReviewing(false);
                setStorageError(null);
                setVoicePopulated(false);
              }}
            />
            {validation.ok && (
              <p className="small muted" data-testid="vocabulary-normalized-preview">
                {copy.normalizedPreview(validation.normalizedAlias)}
              </p>
            )}
          </div>

          {hasRecognitionApi && (
            <div className="vocab-voice-box">
              {voiceBlockedReason ? (
                <p className="vocab-warning" role="status">{voiceBlockedReason}</p>
              ) : consentMissing ? (
                <div className="vocab-warning" role="status">
                  <p>{copy.voiceConsentNeeded}</p>
                  {onGrantConsent && (
                    <PrimaryButton variant="secondary" onClick={onGrantConsent}>
                      {copy.allowConsent}
                    </PrimaryButton>
                  )}
                </div>
              ) : null}

              {listening ? (
                <div className="vocab-voice-actions">
                  <PrimaryButton variant="secondary" onClick={() => voice?.stopAssistant?.()}>
                    {copy.stopListening}
                  </PrimaryButton>
                  <p className="vocab-listening" role="status">{heardText || copy.listening}</p>
                </div>
              ) : (
                <PrimaryButton
                  variant="secondary"
                  disabled={consentMissing || voiceBlockedReason !== null}
                  onClick={handleStartDictation}
                >
                  {copy.speakWord}
                </PrimaryButton>
              )}

              {voiceError && <p className="capture-error" role="alert">{voiceError}</p>}
              {voicePopulated && !voiceError && (
                <p className="small muted" role="status">{copy.voicePopulatedHint}</p>
              )}
            </div>
          )}

          <div className="vocab-field">
            <label htmlFor={categorySelectId}>{copy.categoryLabel}</label>
            <select
              id={categorySelectId}
              value={category}
              onChange={(event) => {
                const nextCat = event.target.value as VocabularyCategory;
                setCategory(nextCat);
                setTargetValue(defaultTargetValue(nextCat, beneficiaries));
                setReviewing(false);
                setStorageError(null);
              }}
            >
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>{copy.categories[cat]}</option>
              ))}
            </select>
          </div>

          <div className="vocab-field">
            <label htmlFor={targetSelectId}>{copy.targetLabel}</label>
            <select
              id={targetSelectId}
              value={targetValue}
              onChange={(event) => {
                setTargetValue(event.target.value);
                setReviewing(false);
                setStorageError(null);
              }}
            >
              {category === 'symptom' && SYMPTOMS.map((code) => (
                <option key={code} value={code}>
                  {formatVocabularyTargetLabel({ kind: 'symptom', code }, beneficiaries)}
                </option>
              ))}
              {category === 'medicine' && MEDICINE_CODES.map((code) => (
                <option key={code} value={code}>
                  {formatVocabularyTargetLabel({ kind: 'medicine', code }, beneficiaries)}
                </option>
              ))}
              {category === 'beneficiary' && (
                beneficiaries.length > 0
                  ? beneficiaries.map((b) => (
                    <option key={b.id} value={b.id}>{formatBeneficiaryOptionLabel(b)}</option>
                  ))
                  : <option value="">{copy.noBeneficiariesOption}</option>
              )}
              {category === 'hint' && APPROVED_MEDICAL_HINT_TERMS.map((term) => (
                <option key={term} value={term}>{term}</option>
              ))}
            </select>
          </div>

          {showValidationError && (
            <div className="capture-error" role="alert" data-testid="vocabulary-validation-error">
              <p>{vocabularyValidationMessage(validation.code)}</p>
              {validation.existingEntry && (
                <p className="small">
                  {copy.conflictExistingPrefix}{' '}
                  <strong>{validation.existingEntry.alias}</strong> →{' '}
                  {formatVocabularyTargetLabel(validation.existingEntry.target, beneficiaries)}
                </p>
              )}
            </div>
          )}

          {validation.ok && validation.duplicate && (
            <p className="vocab-info" role="status" data-testid="vocabulary-duplicate-notice">
              {copy.duplicateInfo}
            </p>
          )}

          {validation.ok && validation.sharedBeneficiaryCollision && (
            <p className="vocab-warning" role="status" data-testid="vocabulary-shared-collision-warning">
              {copy.sharedBeneficiaryWarning}
            </p>
          )}

          {reviewing && validation.ok ? (
            <div className="vocab-review" role="region" aria-label={copy.reviewHeading(alias.trim(), targetLabel)} data-testid="vocabulary-review-step">
              <p className="vocab-review-title">
                <strong>{copy.reviewHeading(alias.trim(), targetLabel)}</strong>
              </p>
              <div className="vocab-badges">
                <StatusLabel>{copy.categories[category]}</StatusLabel>
                <StatusLabel tone="teal">{targetLabel}</StatusLabel>
              </div>
              <p className="small muted">{copy.reviewFutureNote}</p>
              <div className="vocab-form-actions">
                <PrimaryButton onClick={handleSave}>{copy.saveButton}</PrimaryButton>
                <PrimaryButton variant="secondary" onClick={() => setReviewing(false)}>
                  {copy.backToEditButton}
                </PrimaryButton>
                <PrimaryButton variant="secondary" onClick={closeForm}>
                  {copy.cancelButton}
                </PrimaryButton>
              </div>
            </div>
          ) : (
            <div className="vocab-form-actions">
              <PrimaryButton
                disabled={alias.trim().length > 0 && !validation.ok}
                onClick={handleReview}
              >
                {copy.reviewStepButton}
              </PrimaryButton>
              <PrimaryButton variant="secondary" onClick={closeForm}>
                {copy.cancelButton}
              </PrimaryButton>
            </div>
          )}
        </div>
      )}

      {vocabulary.entries.length === 0 ? (
        <div className="vocab-empty" data-testid="vocabulary-empty">
          <p><strong>{copy.emptyTitle}</strong></p>
          <p className="small muted">{copy.emptyHelp}</p>
        </div>
      ) : (
        <ul className="vocab-list" data-testid="vocabulary-list">
          {vocabulary.entries.map((entry) => {
            const entryTargetLabel = formatVocabularyTargetLabel(entry.target, beneficiaries);
            const categoryLabel = copy.categories[entry.target.kind];
            return (
              <li
                key={entry.id}
                className={`vocab-item${entry.enabled ? '' : ' is-disabled'}`}
                data-vocabulary-id={entry.id}
              >
                <div className="vocab-item-head">
                  <div className="vocab-item-title">
                    <strong>{entry.alias}</strong>
                    <span className="small muted">
                      {copy.normalizedLabel}: <code>{entry.normalizedAlias}</code>
                    </span>
                  </div>
                  <StatusLabel tone={entry.enabled ? 'teal' : 'neutral'}>
                    {entry.enabled ? copy.activeBadge : copy.disabledBadge}
                  </StatusLabel>
                </div>

                <div className="vocab-badges">
                  <StatusLabel>{categoryLabel}</StatusLabel>
                  <span className="vocab-target-text">{entryTargetLabel}</span>
                </div>

                <div className="vocab-item-actions">
                  <PrimaryButton
                    variant="secondary"
                    aria-label={`${copy.editAction} — ${entry.alias}`}
                    onClick={() => startEdit(entry)}
                  >
                    {copy.editAction}
                  </PrimaryButton>
                  <PrimaryButton
                    variant="secondary"
                    aria-label={`${entry.enabled ? copy.disableAction : copy.enableAction} — ${entry.alias}`}
                    onClick={() => handleToggle(entry)}
                  >
                    {entry.enabled ? copy.disableAction : copy.enableAction}
                  </PrimaryButton>
                  <PrimaryButton
                    variant="danger"
                    aria-label={`${copy.deleteAction} — ${entry.alias}`}
                    onClick={() => handleDelete(entry)}
                  >
                    {copy.deleteAction}
                  </PrimaryButton>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
