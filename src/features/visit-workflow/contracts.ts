import type { Clock } from '../../domain/clock';
import type {
  ConfirmationEvent, EngineState, FinalizationCandidate, FinalReviewInput,
  OptionalFindingResolutionRequest, RecordStatusSummary, SaveEligibility,
} from '../../domain/confirmation';
import type {
  ClinicalField, ClinicalValues, ParseContext, ParseResult, RequiredField,
  TargetedParseOrigin, TargetedParseResult,
} from '../../domain/engineContracts';
import type { Beneficiary, Field, Source, Visit } from '../../domain/types';
import type { ReviewEvaluation } from '../../domain/rules';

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
  storage: 'memory';
}>;

export type RepositoryResult =
  | { ok: true; receipt: SessionReceipt; duplicate: boolean }
  | { ok: false; code: string };

/** Phase 5 replaces this boundary; Phase 3 changes no saved/sync/verification status. */
export interface TemporaryVisitRepository {
  accept(candidate: FinalizationCandidate): Promise<RepositoryResult>;
  get(id: string): SessionReceipt | null;
  count(): number;
  clear(): void;
  /** Removes one draft's record; used when a finalization is superseded while in flight. */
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

export type VisitWorkflowSnapshot = Readonly<{
  phase: VisitWorkflowPhase;
  beneficiary: Beneficiary | null;
  engine: EngineState | null;
  context: VisitSessionContext | null;
  consent: VoiceConsent;
  transcriptInput: string;
  submittedTranscript: string;
  inputMode: Source;
  editingField: ClinicalField | null;
  correctionAttempts: Readonly<Record<RequiredField, number>>;
  rejectedConfirmation: boolean;
  error: WorkflowErrorCode | null;
  review: ReviewEvaluation | null;
  summary: RecordStatusSummary | null;
  eligibility: SaveEligibility;
  receipt: SessionReceipt | null;
}>;

export type VisitControllerDependencies = {
  clock?: Clock;
  createId?: () => string;
  parser?: VisitParserPort;
  repository?: TemporaryVisitRepository;
  /** Invoked on navigation, revoke, reset and discard; Phase 4 also stops capture here. */
  cancelSpeech?: () => void;
};

export interface VisitController {
  getSnapshot(): VisitWorkflowSnapshot;
  subscribe(listener: () => void): () => void;
  start(beneficiary: Beneficiary, consent?: VoiceConsent): boolean;
  consent(decision: 'granted' | 'declined', context: VisitSessionContext): boolean;
  revokeConsent(): void;
  setTranscriptInput(text: string, context: VisitSessionContext): boolean;
  submitTranscript(text: string, source: 'typed' | 'sample' | 'browser', context: VisitSessionContext): Promise<void>;
  continue(context: VisitSessionContext): boolean;
  confirm(event: ConfirmationEvent): boolean;
  editField(field: ClinicalField, context: VisitSessionContext): boolean;
  useManualControl(context: VisitSessionContext): boolean;
  /** 'browser' (a finalized spoken answer) requires granted recording consent, like submitTranscript. */
  submitCorrection(text: string, source: 'typed' | 'keypad' | 'browser', origin: TargetedParseOrigin): Promise<void>;
  /** Direct future-form boundary, still validated/versioned by the authoritative domain. */
  editCandidate<K extends ClinicalField>(field: K, candidate: Field<ClinicalValues[K]>, context: VisitSessionContext): boolean;
  /** Leaves an optional-field correction without changing its value, findings or version. */
  cancelEdit(context: VisitSessionContext): boolean;
  resolveFinding(request: OptionalFindingResolutionRequest): boolean;
  editNotes(notes: string, context: VisitSessionContext): boolean;
  acknowledge(input: FinalReviewInput, context: VisitSessionContext): boolean;
  finalize(context: VisitSessionContext): Promise<void>;
  returnToCapture(context: VisitSessionContext): boolean;
  suspend(): void;
  discard(): void;
  reset(): void;
  closeReceipt(): boolean;
}
