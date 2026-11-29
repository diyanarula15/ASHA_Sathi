// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PatientMemoryCard } from '../../src/components/PatientMemoryCard';
import { parseAssistantCommand } from '../../src/domain/assistant';
import {
  formatClaimBlockers,
  selectClaimReadiness,
  selectMonthlyClaims,
} from '../../src/domain/claims';
import {
  acknowledgeFinalReview,
  beginConfirmation,
  createCorrectionWorkingVisit,
  initializeEngine,
  respondToConfirmation,
  validateForFinalization,
} from '../../src/domain/confirmation';
import { formatDailyBriefing, selectDailyBriefing } from '../../src/domain/dailyBriefing';
import { addCalendarDays } from '../../src/domain/date';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { followUpTaskId, formatFollowUpBriefing } from '../../src/domain/followUpPlanner';
import { numberToHindiWords } from '../../src/domain/language/numberToWords';
import { compareConfirmedVisits, selectPatientMemory } from '../../src/domain/patientMemory';
import type { AncStage, CorrectionRequest, Field, FollowUpCompletion, Visit } from '../../src/domain/types';
import { VoiceAssistant } from '../../src/features/assistant/VoiceAssistant';
import { MonthlyClaims } from '../../src/features/claims/MonthlyClaims';
import { DueList } from '../../src/features/due-list/DueList';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { setLang } from '../../src/i18n/locale';
import { p0Copy } from '../../src/i18n/p0';
import type { PersistedSnapshot } from '../../src/services/persistence/contracts';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import type { SpeechSynthesisProvider } from '../../src/services/speech/contracts';

type AssistantProps = Parameters<typeof VoiceAssistant>[0];

const SUPPORTED: SpeechCapabilities = {
  recognition: 'standard',
  recognitionSupported: true,
  synthesisSupported: true,
  hindiVoiceAvailable: true,
};

function makeConfirmedField<T>(value: T, evidence: string, confirmedAt: string): Field<T> {
  return {
    value,
    state: 'confirmed',
    source: 'typed',
    evidence: [evidence],
    version: 1,
    confirmedVersion: 1,
    confirmedAt,
  };
}

function makeSavedVisit({
  id,
  beneficiaryId = 'P01',
  stage,
  visitDate = '2026-11-27',
  followUpDate,
  bp = { systolic: 120, diastolic: 80 },
  revision = 1,
  syncStatus = 'queued',
  verified = false,
  savedAt,
  createdAt,
}: {
  id: string;
  beneficiaryId?: string;
  stage?: AncStage;
  visitDate?: string;
  followUpDate?: string;
  bp?: { systolic: number; diastolic: number };
  revision?: number;
  syncStatus?: Visit['syncStatus'];
  verified?: boolean;
  savedAt?: string;
  createdAt?: string;
}): Visit {
  const baseMs = Date.parse(`${visitDate}T04:30:00.000Z`);
  const clock = () => new Date(createdAt ?? baseMs);
  const baseBeneficiary = createBeneficiaries(fixedClock).find((b) => b.id === beneficiaryId)!;
  const beneficiary = stage ? { ...baseBeneficiary, ancStage: stage } : baseBeneficiary;
  const draft = {
    ...createWorkingDraft(beneficiary, { clock, createId: () => id }),
    visitDate,
  };
  const confirmedAt = new Date(Date.parse(draft.createdAt) + 10_000).toISOString();
  const nextDate = followUpDate ?? addCalendarDays(visitDate, 7)!;
  let engine = initializeEngine(
    {
      ...draft,
      bp: makeConfirmedField(bp, `BP ${bp.systolic}/${bp.diastolic}`, confirmedAt),
      monthsPregnant: makeConfirmedField(7, 'Saat mahine', confirmedAt),
      followUpDate: makeConfirmedField(nextDate, `Follow-up ${nextDate}`, confirmedAt),
      symptoms: makeConfirmedField(['swelling'], 'Pairon mein soojan', confirmedAt),
      medicinesGiven: makeConfirmedField(['IFA'], 'IFA de diya', confirmedAt),
    },
    `sess-${id}-r${revision}`,
  );
  for (const field of REQUIRED_FIELD_ORDER) {
    engine = beginConfirmation(engine, field);
    engine = respondToConfirmation(
      engine,
      { ...engine.activePrompt!, response: 'हाँ' },
      () => new Date(Date.parse(draft.createdAt) + 20_000),
    ).state;
  }
  engine = acknowledgeFinalReview(
    engine,
    { identity: true, record: true, optional: true, notes: true },
    () => new Date(Date.parse(draft.createdAt) + 30_000),
  );
  const res = validateForFinalization(engine);
  if (!res.ok) throw new Error(`Invalid fixture ${id}`);
  const resolvedSavedAt = savedAt ?? new Date(Date.parse(draft.createdAt) + 60_000).toISOString();
  const savedMs = Date.parse(resolvedSavedAt);
  return {
    ...res.candidate.visit,
    revision,
    status: 'saved',
    savedAt: resolvedSavedAt,
    syncStatus,
    syncedAt: syncStatus === 'synced' ? new Date(savedMs + 60_000).toISOString() : null,
    verificationStatus: verified ? 'verified' : syncStatus === 'synced' ? 'pending' : 'not_submitted',
    verifiedAt: verified ? new Date(savedMs + 120_000).toISOString() : null,
    verifiedRevision: verified ? revision : null,
  };
}

function makeRevisedVisit(
  r1: Visit,
  {
    bp = { systolic: 132, diastolic: 86 },
    followUpDate,
    savedAt,
    syncStatus = 'queued',
    verified = false,
  }: {
    bp?: { systolic: number; diastolic: number };
    followUpDate?: string;
    savedAt?: string;
    syncStatus?: Visit['syncStatus'];
    verified?: boolean;
  } = {},
): Visit {
  const revTime = savedAt ?? new Date(Date.parse(r1.savedAt!) + 3_600_000).toISOString();
  const revMs = Date.parse(revTime);
  const baseWorking = createCorrectionWorkingVisit(r1, ['bp', ...(followUpDate ? (['followUpDate'] as const) : [])]);
  let engine = initializeEngine(
    {
      ...baseWorking,
      bp: {
        ...baseWorking.bp,
        value: bp,
        state: 'needs_confirmation',
        version: baseWorking.bp.version + 1,
        confirmedVersion: null,
        confirmedAt: null,
        evidence: [`BP ${bp.systolic}/${bp.diastolic}`],
      },
      ...(followUpDate
        ? {
            followUpDate: {
              ...baseWorking.followUpDate,
              value: followUpDate,
              state: 'needs_confirmation' as const,
              version: baseWorking.followUpDate.version + 1,
              confirmedVersion: null,
              confirmedAt: null,
              evidence: [`Follow-up ${followUpDate}`],
            },
          }
        : {}),
    },
    `sess-rev-${r1.id}`,
  );
  engine = beginConfirmation(engine, 'bp');
  engine = respondToConfirmation(engine, { ...engine.activePrompt!, response: 'हाँ' }, () => new Date(revMs - 10_000)).state;
  if (followUpDate) {
    engine = beginConfirmation(engine, 'followUpDate');
    engine = respondToConfirmation(engine, { ...engine.activePrompt!, response: 'हाँ' }, () => new Date(revMs - 5_000)).state;
  }
  engine = acknowledgeFinalReview(engine, { identity: true, record: true, optional: true, notes: true }, () => new Date(revMs - 1_000));
  const final = validateForFinalization(engine);
  if (!final.ok) throw new Error('Invalid revised fixture');
  return {
    ...final.candidate.visit,
    status: 'saved',
    savedAt: revTime,
    syncStatus,
    syncedAt: syncStatus === 'synced' ? new Date(revMs + 60_000).toISOString() : null,
    verificationStatus: verified ? 'verified' : syncStatus === 'synced' ? 'pending' : 'not_submitted',
    verifiedAt: verified ? new Date(revMs + 120_000).toISOString() : null,
    verifiedRevision: verified ? final.candidate.visit.revision : null,
  };
}

function makeCorrectionRequest(
  visit: Visit,
  {
    id = `corr-${visit.id}`,
    fields = ['bp'],
    reason = 'Check systolic reading',
    deliveredToLocal = true,
    status = 'requested',
    replacementRevision = null,
  }: {
    id?: string;
    fields?: CorrectionRequest['fields'];
    reason?: string;
    deliveredToLocal?: boolean;
    status?: CorrectionRequest['status'];
    replacementRevision?: number | null;
  } = {},
): CorrectionRequest {
  const createdAt = visit.syncedAt ?? visit.savedAt!;
  return {
    id,
    visitId: visit.id,
    targetRevision: 1,
    targetFingerprint: 'fp-1',
    fields,
    reason,
    createdAt,
    deliveredToLocal,
    deliveredAt: deliveredToLocal ? createdAt : null,
    status,
    replacementRevision,
  };
}

function makeSnapshot(
  savedVisits: Visit[],
  {
    correctionRequests = [],
    followUpCompletions = [],
    remoteVisits,
  }: {
    correctionRequests?: CorrectionRequest[];
    followUpCompletions?: FollowUpCompletion[];
    remoteVisits?: Visit[];
  } = {},
): PersistedSnapshot {
  return {
    schemaVersion: 1,
    beneficiaries: createBeneficiaries(fixedClock),
    workingDraft: null,
    savedVisits,
    outbox: savedVisits
      .filter((v) => v.syncStatus !== 'synced')
      .map((v) => ({ visitId: v.id, revision: v.revision, attempts: 0, lastError: null })),
    remoteVisits: remoteVisits ?? savedVisits.filter((v) => v.syncStatus === 'synced'),
    consent: 'granted',
    settings: { simulatedOffline: false },
    revisionHistory: [],
    revisionLinks: [],
    correctionRequests,
    followUpCompletions,
  };
}

function makeVoiceHarness() {
  const recognizer = {
    start: vi.fn(() => true),
    stop: vi.fn(),
    cancel: vi.fn(),
    isActive: () => false,
  };
  const synthesis: SpeechSynthesisProvider = {
    getVoices: () => [],
    speak: vi.fn(async () => undefined),
    cancel: vi.fn(),
  };
  const controller = createVisitController({
    clock: fixedClock,
    cancelSpeech: () => synthesis.cancel(),
  });
  const voice = createVoiceCapture({
    recognizer,
    synthesis,
    controller,
    isOnline: () => true,
    capabilities: () => SUPPORTED,
    createId: () => 'rec-p1',
  });
  return { voice, synthesis, controller };
}

function renderAssistant(snapshot: PersistedSnapshot | null, overrides: Partial<AssistantProps> = {}) {
  const beneficiaries = snapshot?.beneficiaries ?? createBeneficiaries(fixedClock);
  const savedVisits = snapshot?.savedVisits ?? [];
  const h = makeVoiceHarness();
  const callbacks = {
    onOpen: vi.fn(),
    onClose: vi.fn(),
    onGrantConsent: vi.fn(),
    onNavigate: vi.fn(),
    onSelectPatient: vi.fn(),
    onOpenVisitDetail: vi.fn(),
    onOpenReview: vi.fn(),
    onStartCorrection: vi.fn(),
    onStartFollowUp: vi.fn(),
  };
  const props: AssistantProps = {
    open: true,
    voice: h.voice,
    voiceConsent: 'granted',
    beneficiaries,
    savedVisits,
    snapshot,
    today: '2026-11-27',
    activeClaimMonth: '2026-11',
    inVisit: false,
    canRequestReview: false,
    sessionGeneration: 0,
    currentRoute: 'today',
    ...callbacks,
    ...overrides,
  };
  const view = render(createElement(VoiceAssistant, props));
  return { ...view, ...h, ...callbacks };
}

afterEach(() => {
  cleanup();
  setLang('hi');
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('P1 + P0 Cross-Feature Integration (FP-T16, FP-T17, FP-T18, CR-T16, CR-T17)', () => {
  it('FP-T16: parses and handles follow_up_summary, correction_tasks, and open_correction with Sunita disambiguation, offline isolation, and safety guards', () => {
    expect(parseAssistantCommand('कौन से रिकॉर्ड ठीक करने हैं?')).toEqual({
      kind: 'intent',
      intent: { kind: 'correction_tasks' },
    });
    expect(parseAssistantCommand('सुधार के काम दिखाओ')).toEqual({
      kind: 'intent',
      intent: { kind: 'correction_tasks' },
    });
    expect(parseAssistantCommand('which records need correcting?')).toEqual({
      kind: 'intent',
      intent: { kind: 'correction_tasks' },
    });
    expect(parseAssistantCommand('correction tasks')).toEqual({
      kind: 'intent',
      intent: { kind: 'correction_tasks' },
    });

    expect(parseAssistantCommand('सुनीता की सुधार वाली जानकारी बताओ')).toEqual({
      kind: 'intent',
      intent: { kind: 'open_correction', beneficiaryQuery: 'सुनीता' },
    });
    expect(parseAssistantCommand('सुधार वाला रिकॉर्ड खोलो')).toEqual({
      kind: 'intent',
      intent: { kind: 'open_correction', beneficiaryQuery: '' },
    });
    expect(parseAssistantCommand('open correction for sunita')).toEqual({
      kind: 'intent',
      intent: { kind: 'open_correction', beneficiaryQuery: 'sunita' },
    });

    expect(parseAssistantCommand('आज किसका फॉलो-अप है?')).toEqual({
      kind: 'intent',
      intent: { kind: 'follow_up_summary', filter: 'today' },
    });
    expect(parseAssistantCommand('कितने फॉलो-अप बाकी हैं?')).toEqual({
      kind: 'intent',
      intent: { kind: 'follow_up_summary', filter: 'all' },
    });
    expect(parseAssistantCommand('अगली मुलाकात कब है?')).toEqual({
      kind: 'intent',
      intent: { kind: 'follow_up_summary', filter: 'all' },
    });
    expect(parseAssistantCommand('देर हो गई वाली मुलाकातें दिखाओ')).toEqual({
      kind: 'intent',
      intent: { kind: 'follow_up_summary', filter: 'overdue' },
    });
    expect(parseAssistantCommand('overdue follow-ups')).toEqual({
      kind: 'intent',
      intent: { kind: 'follow_up_summary', filter: 'overdue' },
    });
    expect(parseAssistantCommand('follow up schedule')).toEqual({
      kind: 'intent',
      intent: { kind: 'follow_up_summary', filter: 'all' },
    });
    expect(parseAssistantCommand('next follow-up')).toEqual({
      kind: 'intent',
      intent: { kind: 'follow_up_summary', filter: 'all' },
    });

    // Existing P0 safety guards still block negated, unsafe, and conflicting commands
    expect(parseAssistantCommand('फॉलो-अप मत दिखाओ')).toEqual({ kind: 'unknown', reason: 'negated' });
    expect(parseAssistantCommand('verify correction now')).toEqual({ kind: 'unknown', reason: 'unsafe' });
    expect(parseAssistantCommand('आज का सारांश और फॉलो-अप दिखाओ')).toEqual({ kind: 'unknown', reason: 'conflicting' });

    // Offline isolation: undelivered correction request MUST NOT leak in correction_tasks or open_correction
    const vP01 = makeSavedVisit({
      id: 'v-p01',
      beneficiaryId: 'P01',
      visitDate: '2026-11-15',
      followUpDate: '2026-11-24',
      syncStatus: 'synced',
    });
    const vP05 = makeSavedVisit({
      id: 'v-p05',
      beneficiaryId: 'P05',
      visitDate: '2026-11-20',
      followUpDate: '2026-11-27',
      syncStatus: 'synced',
    });
    const offlineOnlySnapshot = makeSnapshot([vP01, vP05], {
      correctionRequests: [makeCorrectionRequest(vP05, { deliveredToLocal: false, reason: 'Secret offline reason' })],
    });
    const offlineView = renderAssistant(offlineOnlySnapshot);
    const offlineInput = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(offlineInput, { target: { value: 'सुधार के काम दिखाओ' } });
    fireEvent.submit(offlineInput.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent(p0Copy.assistant.noCorrectionTasks);
    expect(screen.getByRole('status')).not.toHaveTextContent('Secret offline reason');

    fireEvent.change(offlineInput, { target: { value: 'घर 27 वाली सुनीता की सुधार वाली जानकारी बताओ' } });
    fireEvent.submit(offlineInput.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent(p0Copy.assistant.noCorrectionForPatient);
    expect(offlineView.onStartCorrection).not.toHaveBeenCalled();
    cleanup();

    // Delivered corrections for BOTH P01 and P05 -> Sunita disambiguation + unqualified clarification + explicit button tap
    const reqP01 = makeCorrectionRequest(vP01, { id: 'c-p01', fields: ['bp'], reason: 'Verify P01 BP' });
    const reqP05 = makeCorrectionRequest(vP05, { id: 'c-p05', fields: ['followUpDate'], reason: 'Confirm P05 date' });
    const bothSnap = makeSnapshot([vP01, vP05], { correctionRequests: [reqP01, reqP05] });
    const bothView = renderAssistant(bothSnap, { inVisit: true });
    const input = screen.getByLabelText(p0Copy.assistant.typedLabel);

    fireEvent.change(input, { target: { value: 'सुधार के काम दिखाओ' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent('2 रिकॉर्ड में सुधार बाकी');

    // Unqualified "सुधार वाला रिकॉर्ड खोलो" when 2 delivered requests exist -> disambiguation
    fireEvent.change(input, { target: { value: 'सुधार वाला रिकॉर्ड खोलो' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByText(p0Copy.assistant.clarificationPrompt)).toBeVisible();

    // Ambiguous Sunita correction query -> clarification buttons -> follow-up "घर 27" resolves cleanly to P05
    fireEvent.change(input, { target: { value: 'सुनीता की सुधार वाली जानकारी बताओ' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByText(p0Copy.assistant.clarificationPrompt)).toBeVisible();
    expect(screen.getByRole('button', { name: /सुनीता देवी · रमेश · घर 12/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /सुनीता देवी · महेश · घर 27/ })).toBeVisible();

    fireEvent.change(input, { target: { value: 'घर 27' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent('Confirm P05 date');
    expect(bothView.onStartCorrection).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.startCorrection }));
    expect(bothView.onStartCorrection).toHaveBeenCalledWith(vP05, reqP05);
    expect(bothView.onClose).toHaveBeenCalled();
    cleanup();

    // Unqualified "सुधार वाला रिकॉर्ड खोलो" when exactly 1 delivered request exists resolves directly
    const singleSnap = makeSnapshot([vP01, vP05], { correctionRequests: [reqP01] });
    const singleView = renderAssistant(singleSnap);
    const singleInput = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(singleInput, { target: { value: 'सुधार वाला रिकॉर्ड खोलो' } });
    fireEvent.submit(singleInput.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent('Verify P01 BP');

    // Today follow-up query ("आज किसका फॉलो-अप है?") targets P05 due today
    fireEvent.change(singleInput, { target: { value: 'आज किसका फॉलो-अप है?' } });
    fireEvent.submit(singleInput.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent('घर 27');

    // Follow-up summary queries (overdue vs all) + explicit tap-to-start button
    fireEvent.change(singleInput, { target: { value: 'देर हो गई वाली मुलाकातें दिखाओ' } });
    fireEvent.submit(singleInput.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent('देर से 1 फॉलो-अप');
    expect(screen.getByRole('status')).toHaveTextContent('सुनीता देवी');
    expect(singleView.onStartFollowUp).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.startFollowUp }));
    expect(singleView.onStartFollowUp).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'P01' }),
      {
        taskId: followUpTaskId('v-p01'),
        sourceVisitId: 'v-p01',
        sourceRevision: 1,
        dueDate: '2026-11-24',
      },
    );
  });

  it('FP-T17, CR-T16, CR-T17: canonicalizes revision chains across claims, MonthlyClaims, PatientMemory, and PatientMemoryCard', () => {
    // Encounter in Nov (visitDate 2026-11-28) revised in Dec (savedAt 2026-12-02) stays in 2026-11 (CR-T16)
    const novR1 = makeSavedVisit({
      id: 'v-nov-rev',
      beneficiaryId: 'P01',
      stage: 3,
      visitDate: '2026-11-28',
      bp: { systolic: 120, diastolic: 80 },
      syncStatus: 'synced',
    });
    const novR2 = makeRevisedVisit(novR1, {
      bp: { systolic: 134, diastolic: 88 },
      savedAt: '2026-12-02T05:00:00.000Z',
      syncStatus: 'queued',
    });
    // True conflicting same-revision payload must still be excluded
    const conflictA = makeSavedVisit({ id: 'v-conflict', beneficiaryId: 'P02', stage: 1, visitDate: '2026-11-27' });
    const conflictB = { ...conflictA, bp: { ...conflictA.bp, value: { systolic: 140, diastolic: 90 } } };

    // Deduplicate [r1, r2] in either order without double-counting or false conflict exclusion
    const reqPendingSync = makeCorrectionRequest(novR1, {
      status: 'resubmitted_locally',
      replacementRevision: 2,
    });
    const readiness = selectClaimReadiness([novR1, novR2, conflictA, conflictB], '2026-11', [reqPendingSync]);
    expect(readiness.totals).toEqual({
      recorded: 1,
      localQueued: 1,
      syncedPending: 0,
      verified: 0,
      claimReady: 0,
      amount: null,
    });
    expect(readiness.excludedVisitIds).toEqual(['v-conflict']);
    expect(readiness.items[0]).toMatchObject({
      visitId: 'v-nov-rev',
      category: 'localQueued',
      reason: 'correction_resubmission_pending_sync',
    });
    expect(selectMonthlyClaims([novR2, novR1], '2026-11').totals.recorded).toBe(1);
    expect(selectMonthlyClaims([novR1, novR2], '2026-12').totals.recorded).toBe(0);

    // Offline correction_requested (deliveredToLocal: false) MUST NOT leak on claims until delivered
    const undeliveredReq = makeCorrectionRequest(novR1, { deliveredToLocal: false, status: 'requested' });
    expect(selectClaimReadiness([novR1], '2026-11', [undeliveredReq]).items[0]?.reason).toBe('awaiting_anm');

    const deliveredReq = makeCorrectionRequest(novR1, { deliveredToLocal: true, status: 'requested' });
    const requestedReadiness = selectClaimReadiness([novR1], '2026-11', [deliveredReq]);
    expect(requestedReadiness.items[0]).toMatchObject({
      category: 'syncedPending',
      reason: 'correction_requested',
    });
    const blockersHi = formatClaimBlockers(requestedReadiness, 'hi');
    const blockersEn = formatClaimBlockers(requestedReadiness, 'en');
    expect(blockersHi.text).toContain('सुधार माँगा गया');
    expect(blockersEn.text).toContain('correction requested');
    expect(blockersHi.text).not.toMatch(/₹|rupee/i);

    // MonthlyClaims UI shows localized correction_requested and correction_resubmission_pending_sync + retry on failed r2
    const failedR2 = { ...novR2, syncStatus: 'failed' as const };
    const onRetry = vi.fn();
    const { rerender } = render(
      <MonthlyClaims
        snapshot={makeSnapshot([failedR2], { correctionRequests: [reqPendingSync] })}
        month="2026-11"
        canSync
        onRetry={onRetry}
      />,
    );
    expect(screen.getByText(p0Copy.claims.reasons.correction_resubmission_pending_sync)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: p0Copy.claims.retrySync }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <MonthlyClaims
        snapshot={makeSnapshot([novR1], { correctionRequests: [deliveredReq] })}
        month="2026-11"
      />,
    );
    expect(screen.getByText(p0Copy.claims.reasons.correction_requested)).toBeVisible();
    act(() => {
      setLang('en');
    });
    rerender(
      <MonthlyClaims
        snapshot={makeSnapshot([novR1], { correctionRequests: [deliveredReq] })}
        month="2026-11"
      />,
    );
    expect(screen.getByText('Correction requested by ANM · edit needed')).toBeVisible();
    act(() => {
      setLang('hi');
    });

    // Patient memory & PatientMemoryCard: distinct encounters compared chronologically; r1+r2 canonicalized to r2 with subtle r2 label
    const earlierVisit = makeSavedVisit({
      id: 'v-earlier',
      beneficiaryId: 'P01',
      stage: 2,
      visitDate: '2026-10-20',
      bp: { systolic: 118, diastolic: 78 },
      syncStatus: 'synced',
      verified: true,
    });
    const currentWorking = createWorkingDraft(createBeneficiaries(fixedClock)[0]!, {
      clock: () => new Date('2026-12-05T04:30:00.000Z'),
      createId: () => 'v-curr-anc4',
    });
    const confirmedCurr: Visit = {
      ...currentWorking,
      bp: makeConfirmedField({ systolic: 144, diastolic: 92 }, 'BP 144/92', currentWorking.createdAt),
    };

    const memory = selectPatientMemory('P01', [earlierVisit, novR1, novR2], '2026-12-05');
    expect(memory.visitCount).toBe(2);
    expect(memory.visits.map((v) => `${v.visitId}:r${v.revision}`)).toEqual(['v-earlier:r1', 'v-nov-rev:r2']);
    expect(memory.latest?.bp).toEqual({ systolic: 134, diastolic: 88 });

    // ANM remoteVisits sees only synced r1 while r2 is local-only
    const anmMemory = selectPatientMemory('P01', [earlierVisit, novR1], '2026-12-05');
    expect(anmMemory.latest?.bp).toEqual({ systolic: 120, diastolic: 80 });
    expect(anmMemory.latest?.revision).toBe(1);

    const comparison = compareConfirmedVisits(novR2, confirmedCurr);
    expect(comparison.bpDelta).toMatchObject({ systolicDelta: 10, diastolicDelta: 4 });
    render(<PatientMemoryCard memory={memory} comparison={comparison} />);
    const card = screen.getByTestId('patient-memory');
    expect(card).toHaveTextContent('r2');
    expect(card).toHaveTextContent('134 / 88');
    expect(card).toHaveTextContent('+10 / +4');
  });

  it('FP-T18: separates follow-up/correction operational counts in DailyBriefing and renders DueList banner, corrections, planner filters, and recovery cleanly', () => {
    const overdueVisit = makeSavedVisit({
      id: 'v-over',
      beneficiaryId: 'P01',
      stage: 3,
      visitDate: '2026-11-15',
      followUpDate: '2026-11-24',
      syncStatus: 'synced',
    });
    const todayVisit = makeSavedVisit({
      id: 'v-today',
      beneficiaryId: 'P05',
      stage: 2,
      visitDate: '2026-11-20',
      followUpDate: '2026-11-27',
      syncStatus: 'queued',
    });
    const completedSrc = makeSavedVisit({
      id: 'v-comp-src',
      beneficiaryId: 'P02',
      stage: 1,
      visitDate: '2026-11-10',
      followUpDate: '2026-11-25',
      syncStatus: 'synced',
      verified: true,
    });
    const completedBy = makeSavedVisit({
      id: 'v-comp-by',
      beneficiaryId: 'P02',
      stage: 1,
      visitDate: '2026-11-27',
      followUpDate: '2026-12-04',
      syncStatus: 'queued',
    });
    const completion: FollowUpCompletion = {
      taskId: followUpTaskId('v-comp-src'),
      sourceVisitId: 'v-comp-src',
      sourceRevisionAtCompletion: 1,
      dueDateAtCompletion: '2026-11-25',
      completedByVisitId: 'v-comp-by',
      completedAt: '2026-11-27T05:00:00.000Z',
    };
    const deliveredCorr = makeCorrectionRequest(overdueVisit, {
      id: 'corr-deliv',
      fields: ['followUpDate', 'bp'],
      reason: 'Verify BP and follow-up date',
      deliveredToLocal: true,
    });
    const undeliveredCorr = makeCorrectionRequest(completedSrc, {
      id: 'corr-hidden',
      fields: ['notes'],
      reason: 'Hidden offline request',
      deliveredToLocal: false,
    });

    const snap = makeSnapshot([overdueVisit, todayVisit, completedSrc, completedBy], {
      correctionRequests: [deliveredCorr, undeliveredCorr],
      followUpCompletions: [completion],
    });
    const briefing = selectDailyBriefing(snap, '2026-11-27');
    expect(briefing.available).toBe(true);
    if (!briefing.available) return;

    expect(briefing.savedTodayCount).toBe(1);
    expect(briefing.listCompletedCount).toBe(3);
    expect(briefing.listRemainingCount).toBe(5);
    expect(briefing.monthlyClaimReadyCount).toBe(1);
    expect(briefing.deliveredCorrectionCount).toBe(1);
    expect(briefing.followUpSummary).toMatchObject({
      overdueCount: 1,
      todayCount: 1,
      upcomingCount: 1,
      completedTodayCount: 1,
      totalOpen: 3,
    });

    const hiBrief = formatDailyBriefing(briefing, 'hi');
    const enBrief = formatDailyBriefing(briefing, 'en');
    expect(hiBrief.text).toContain('ANM से 1 सुधार अनुरोध बाकी हैं');
    expect(hiBrief.text).toContain(formatFollowUpBriefing(briefing.followUpSummary, 'hi'));
    expect(enBrief.text).toContain('1 correction request pending from ANM.');
    expect(enBrief.text).toContain(formatFollowUpBriefing(briefing.followUpSummary, 'en'));
    expect(hiBrief.spokenHindi).toBe(enBrief.spokenHindi);
    expect(hiBrief.spokenHindi).toContain(numberToHindiWords(1));

    const onSelect = vi.fn();
    const onSpeakBriefing = vi.fn();
    const onStopBriefing = vi.fn();
    const onStartCorrection = vi.fn();
    const onStartFollowUp = vi.fn();
    const onViewVisit = vi.fn();

    const { rerender } = render(
      <DueList
        beneficiaries={snap.beneficiaries}
        savedVisits={snap.savedVisits}
        snapshot={snap}
        today="2026-11-27"
        briefing={briefing}
        onSelect={onSelect}
        onSpeakBriefing={onSpeakBriefing}
        onStopBriefing={onStopBriefing}
        onStartCorrection={onStartCorrection}
        onStartFollowUp={onStartFollowUp}
        onViewVisit={onViewVisit}
        inProgressDraftId="v-over"
        inProgressFollowUpTaskId={followUpTaskId('v-today')}
      />,
    );

    // Base 8 ANC due list remains completely intact
    expect(document.querySelectorAll('button[data-beneficiary-id]')).toHaveLength(8);

    // Reminder banner present
    const reminder = screen.getByTestId('follow-up-reminder');
    expect(reminder).toHaveTextContent('1 देर से फॉलो-अप');
    expect(reminder).toHaveTextContent('1 आज देय फॉलो-अप');
    expect(reminder).toHaveTextContent('1 ANM सुधार अनुरोध');

    // Delivered correction section shows deliveredCorr ONLY, never undeliveredCorr
    const corrSection = screen.getByRole('region', { name: p0Copy.correction.sectionHeading });
    expect(corrSection).toHaveTextContent('Verify BP and follow-up date');
    expect(corrSection).not.toHaveTextContent('Hidden offline request');
    fireEvent.click(within(corrSection).getByRole('button', { name: p0Copy.correction.resumeCorrection }));
    expect(onStartCorrection).toHaveBeenCalledWith(overdueVisit, deliveredCorr);

    // Smart follow-up planner filters avoid BottomNav /^आज/ collisions & differentiate both Sunitas
    const planner = screen.getByRole('region', { name: p0Copy.followUp.heading });
    const filterGroup = within(planner).getByRole('group', { name: p0Copy.followUp.filterLabel });
    for (const btn of within(filterGroup).getAllByRole('button')) {
      expect(btn.textContent).not.toMatch(/^आज/);
      expect(btn.textContent).not.toMatch(/मुलाक़ातें|दावा|सेटिंग्स/);
    }

    // Overdue task card (P01 Ramesh house 12) shows awaitingDateCorrection + source sync + start follow-up
    const p01Card = planner.querySelector(`[data-follow-up-task-id="${followUpTaskId('v-over')}"]`) as HTMLElement;
    expect(p01Card).toHaveTextContent('रमेश');
    expect(p01Card).toHaveTextContent('घर 12');
    expect(p01Card).toHaveTextContent(p0Copy.followUp.awaitingDateCorrection);
    expect(p01Card).toHaveTextContent('3 दिन देर');

    // Today task card (P05 Mahesh house 27) shows resume draft when inProgressFollowUpTaskId matches
    const p05Card = planner.querySelector(`[data-follow-up-task-id="${followUpTaskId('v-today')}"]`) as HTMLElement;
    expect(p05Card).toHaveTextContent('महेश');
    expect(p05Card).toHaveTextContent('घर 27');
    fireEvent.click(within(p05Card).getByRole('button', { name: p0Copy.followUp.resumeDraft }));
    expect(onStartFollowUp).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'P05' }),
      {
        taskId: followUpTaskId('v-today'),
        sourceVisitId: 'v-today',
        sourceRevision: 1,
        dueDate: '2026-11-27',
      },
    );

    // Completed filter reveals completed task and "View completed visit" action
    fireEvent.click(within(filterGroup).getByRole('button', { name: p0Copy.followUp.filters.completed }));
    expect(planner.querySelectorAll('.due-task-card')).toHaveLength(1);
    fireEvent.click(within(planner).getByRole('button', { name: p0Copy.followUp.viewCompleted }));
    expect(onViewVisit).toHaveBeenCalledWith('v-comp-by');

    // Schedule read-aloud uses onSpeakBriefing with Hindi words
    fireEvent.click(within(planner).getByRole('button', { name: p0Copy.followUp.listen }));
    expect(onSpeakBriefing).toHaveBeenCalledWith(expect.stringContaining('फॉलो-अप सूची में'));

    // Banner disappears when all urgent tasks/corrections are cleared (reset or completed)
    const clearedSnap = makeSnapshot([]);
    rerender(
      <DueList
        beneficiaries={clearedSnap.beneficiaries}
        savedVisits={[]}
        snapshot={clearedSnap}
        today="2026-11-27"
        briefing={selectDailyBriefing(clearedSnap, '2026-11-27')}
        onSelect={onSelect}
      />,
    );
    expect(screen.queryByTestId('follow-up-reminder')).toBeNull();
    expect(screen.queryByRole('region', { name: p0Copy.correction.sectionHeading })).toBeNull();

    // Unavailable snapshot recovery shows honest unavailable message with zero '0' digits
    rerender(
      <DueList
        beneficiaries={[]}
        savedVisits={[]}
        snapshot={null}
        today="2026-11-27"
        briefing={selectDailyBriefing(null, '2026-11-27')}
        onSelect={onSelect}
      />,
    );
    const unavailablePlanner = screen.getByRole('region', { name: p0Copy.followUp.heading });
    expect(within(unavailablePlanner).getByRole('status')).toHaveTextContent(p0Copy.followUp.unavailable);
    expect(unavailablePlanner.textContent).not.toContain('0');
  });
});
