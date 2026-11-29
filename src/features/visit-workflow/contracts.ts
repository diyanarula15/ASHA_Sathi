import type { Clock } from '../../domain/clock';
import type {
  ConfirmationEvent, EngineState, FinalizationCandidate, FinalReviewInput,
  OptionalFindingResolutionRequest, RecordStatusSummary, SaveEligibility,
} from '../../domain/confirmation';
import type {
  ClinicalField, ClinicalValues, ParseContext, ParseResult, RequiredField,
  TargetedParseOrigin, TargetedParseResult,
} from '../../domain/engineContracts';
import type {
  Beneficiary, CorrectionField, CorrectionRequest, Field, FieldResolution,
  FollowUpDraftLink, Source, Visit, VocabularySnapshot,
} from '../../domain/types';
import type { ReviewEvaluation } from '../../domain/rules';
import type { LocalVisitRepository } from '../../services/persistence/contracts';

export type VisitWorkflowPhase =
  | 'idle' | 'consent_required' | 'ready' | 'processing' | 'extracted'
  | 'confirming' | 'correcting' | 'asking_missing' | 'manual_field_entry'
  | 'reviewing_optional' | 'review' | 'finalizing' | 'finalized' | 'error';

export type VoiceConsent = 'unknown' | 'granted' | 'declined';

/** Capture this from the rendered snapshot; never bind an old callback to the latest patient. */
export type VisitSessionContext = Readonly<{
  draftId: string;
  beneficiaryId: string;
  sessionId: string;
}>;

export type SessionReceipt = Readonly<{
  visit: Visit;
  sessionId: string;
  finalizedAt: string;
  storage: 'memory' | 'localStorage';
}>;

export type RepositoryResult =
  | { ok: true; receipt: SessionReceipt; duplicate: boolean }
  | { ok: false; code: string };

/** The memory adapter retains its session-only behavior for isolated workflow tests. */
export interface TemporaryVisitRepository {
  accept(candidate: FinalizationCandidate): Promise<RepositoryResult>;
  get(id: string): SessionReceipt | null;
  count(): number;
  clear(): void;
  /** The memory adapter removes its temporary record. The durable adapter discards only an unfinished draft. */
  discard(draftId: string): void;
}

export interface VisitParserPort {
  full(text: string, context: ParseContext): ParseResult | Promise<ParseResult>;
  targeted<K extends ClinicalField>(
    field: K, text: string, context: ParseContext,
  ): TargetedParseResult<K> | Promise<TargetedParseResult<K>>;
}

export type WorkflowErrorCode =
  | 'EMPTY_INPUT' | 'NO_INFORMATION' | 'PARSE_FAILED' | 'INVALID_CORRECTION'
  | 'OPTIONAL_UNRESOLVED' | 'FINALIZATION_BLOCKED' | 'REPOSITORY_FAILED';

export type WorkflowPersistenceError =
  | 'DRAFT_WRITE_FAILED' | 'CONSENT_WRITE_FAILED' | 'DISCARD_FAILED' | 'RESET_FAILED';

export type VisitWorkflowSnapshot = Readonly<{
  phase: VisitWorkflowPhase;
  beneficiary: Beneficiary | null;
  engine: EngineState | null;
  context: VisitSessionContext | null;
  consent: VoiceConsent;
  transcriptInput: string;
  submittedTranscript: string;
  appendTranscript?: boolean;
  inputMode: Source;
  editingField: ClinicalField | null;
  correctionAttempts: Readonly<Record<RequiredField, number>>;
  rejectedConfirmation: boolean;
  error: WorkflowErrorCode | null;
  persistenceError: WorkflowPersistenceError | null;
  review: ReviewEvaluation | null;
  summary: RecordStatusSummary | null;
  eligibility: SaveEligibility;
  receipt: SessionReceipt | null;
  correctionMeta: {
    request: CorrectionRequest;
    sourceVisit: Visit;
    resolutions: Partial<Record<CorrectionField, FieldResolution>>;
  } | null;
  followUpTask: FollowUpDraftLink | null;
  staleFollowUpRecovery: boolean;
}>;

export type VisitControllerDependencies = {
  clock?: Clock;
  createId?: () => string;
  parser?: VisitParserPort;
  repository?: TemporaryVisitRepository;
  /** The authoritative local repository, including its recovered draft and consent. */
  persistence?: LocalVisitRepository;
  /** Invoked on navigation, revoke, reset and discard; Phase 4 also stops capture here. */
  cancelSpeech?: () => void;
  /** Supplies the active user-approved vocabulary snapshot for clinical parsing. */
  getVocabulary?: () => VocabularySnapshot;
};

export interface VisitController {
  getSnapshot(): VisitWorkflowSnapshot;
  subscribe(listener: () => void): () => void;
  start(beneficiary: Beneficiary, consent?: VoiceConsent): boolean;
  startCorrection(visit: Visit, request: CorrectionRequest, consent?: VoiceConsent): boolean;
  startFollowUp(beneficiary: Beneficiary, task: FollowUpDraftLink, consent?: VoiceConsent): boolean;
  consent(decision: 'granted' | 'declined', context: VisitSessionContext): boolean;
  grantConsent?(): boolean;
  revokeConsent(): boolean;
  retryPersistence(): boolean;
  setTranscriptInput(text: string, context: VisitSessionContext): boolean;
  setAppendTranscript?(append: boolean, context: VisitSessionContext): boolean;
  submitTranscript(
    text: string,
    source: 'typed' | 'sample' | 'browser',
    context: VisitSessionContext,
    vocabulary?: VocabularySnapshot,
  ): Promise<void>;
  continue(context: VisitSessionContext): boolean;
  confirm(event: ConfirmationEvent): boolean;
  editField(field: ClinicalField, context: VisitSessionContext): boolean;
  useManualControl(context: VisitSessionContext): boolean;
  /** Counts one unsuccessful logical recording for the active targeted correction. */
  failVoiceCorrection(origin: TargetedParseOrigin): boolean;
  /** 'browser' (a finalized spoken answer) requires granted recording consent, like submitTranscript. */
  submitCorrection(
    text: string,
    source: 'typed' | 'keypad' | 'browser',
    origin: TargetedParseOrigin,
    vocabulary?: VocabularySnapshot,
  ): Promise<void>;
  /** Direct future-form boundary, still validated/versioned by the authoritative domain. */
  editCandidate<K extends ClinicalField>(field: K, candidate: Field<ClinicalValues[K]>, context: VisitSessionContext): boolean;
  /** Leaves an optional-field correction without changing its value, findings or version. */
  cancelEdit(context: VisitSessionContext): boolean;
  resolveFinding(request: OptionalFindingResolutionRequest): boolean;
  editNotes(notes: string, context: VisitSessionContext): boolean;
  confirmCorrectionUnchanged(field: CorrectionField, explanation: string, context: VisitSessionContext): boolean;
  clearFollowUpLink(context: VisitSessionContext): boolean;
  acknowledge(input: FinalReviewInput, context: VisitSessionContext): boolean;
  finalize(context: VisitSessionContext): Promise<void>;
  returnToCapture(context: VisitSessionContext): boolean;
  suspend(): void;
  discard(): boolean;
  reset(): boolean;
  closeReceipt(): boolean;
}
