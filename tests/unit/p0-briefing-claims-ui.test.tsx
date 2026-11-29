import { useSyncExternalStore } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acknowledgeFinalReview,
  beginConfirmation,
  initializeEngine,
  respondToConfirmation,
  validateForFinalization,
} from '../../src/domain/confirmation';
import { formatDailyBriefing, selectDailyBriefing } from '../../src/domain/dailyBriefing';
import { addCalendarDays } from '../../src/domain/date';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { prepareRecordFinalization } from '../../src/domain/process';
import type { AncStage, Field, Visit } from '../../src/domain/types';
import { MonthlyClaims } from '../../src/features/claims/MonthlyClaims';
import { DueList } from '../../src/features/due-list/DueList';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { NORMAL_TRANSCRIPT } from '../../src/fixtures/transcripts';
import { claimsText } from '../../src/i18n/claims';
import { setLang } from '../../src/i18n/locale';
import { p0Copy } from '../../src/i18n/p0';
import type { LocalVisitRepository, PersistedSnapshot } from '../../src/services/persistence/contracts';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import { getVerificationFingerprint } from '../../src/services/persistence/schema';
import { createSimulatedRemoteAdapter, createSyncRunner } from '../../src/services/sync';

afterEach(() => {
  setLang('hi');
  vi.restoreAllMocks();
});

function confirmedField<T>(value: T, evidence: string): Field<T> {
  return {
    value,
    state: 'confirmed',
    source: 'typed',
    evidence: [evidence],
    version: 1,
    confirmedVersion: 1,
    confirmedAt: fixedClock().toISOString(),
  };
}

function makeSavedVisit({
  id,
  beneficiaryId = 'P01',
  stage,
  instant,
  visitDate,
  syncStatus = 'queued',
  verified = false,
}: {
  id: string;
  beneficiaryId?: string;
  stage?: AncStage;
  instant?: string;
  visitDate?: string;
  syncStatus?: Visit['syncStatus'];
  verified?: boolean;
}): Visit {
  const beneficiary = createBeneficiaries(fixedClock).find((item) => item.id === beneficiaryId)!;
  const targetClock = () => new Date(instant ?? `${visitDate ?? '2026-11-27'}T04:30:00.000Z`);
  const draft = {
    ...createWorkingDraft(beneficiary, { clock: targetClock, createId: () => id }),
    ...(stage !== undefined ? { ancStage: stage } : {}),
    ...(visitDate !== undefined ? { visitDate } : {}),
  };
  let state = initializeEngine(
    {
      ...draft,
      bp: confirmedField({ systolic: 120, diastolic: 80 }, 'BP 120 by 80'),
      monthsPregnant: confirmedField(7, 'Saat mahine'),
      followUpDate: confirmedField(addCalendarDays(draft.visitDate, 7)!, 'Ek hafte baad'),
    },
    `ui-sess-${id}`,
  );
  for (const name of REQUIRED_FIELD_ORDER) {
    state = beginConfirmation(state, name);
    state = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, targetClock).state;
  }
  state = acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, targetClock);
  const result = validateForFinalization(state);
  if (!result.ok) throw new Error(`Invalid UI fixture visit ${id}`);

  const baseMs = targetClock().getTime();
  return {
    ...result.candidate.visit,
    status: 'saved',
    savedAt: new Date(baseMs + 60_000).toISOString(),
    syncStatus,
    syncedAt: syncStatus === 'synced' ? new Date(baseMs + 120_000).toISOString() : null,
    verificationStatus: verified ? 'verified' : syncStatus === 'synced' ? 'pending' : 'not_submitted',
    verifiedAt: verified ? new Date(baseMs + 180_000).toISOString() : null,
    verifiedRevision: verified ? 1 : null,
  };
}

function makeSnapshot(savedVisits: Visit[]): PersistedSnapshot {
  return {
    schemaVersion: 1,
    beneficiaries: createBeneficiaries(fixedClock),
    workingDraft: null,
    savedVisits,
    outbox: [],
    remoteVisits: savedVisits.filter((visit) => visit.syncStatus === 'synced'),
    consent: 'unknown',
    settings: { simulatedOffline: false },
  };
}

function LiveDueList({ repository, onSpeakBriefing }: { repository: LocalVisitRepository; onSpeakBriefing?: (text: string) => void }) {
  const snapshot = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
  const briefing = selectDailyBriefing(snapshot, '2026-11-27');
  return (
    <DueList
      beneficiaries={snapshot?.beneficiaries ?? []}
      savedVisits={snapshot?.savedVisits ?? []}
      onSelect={vi.fn()}
      briefing={briefing}
      onSpeakBriefing={onSpeakBriefing}
    />
  );
}

describe('P0-03 Daily Briefing UI (DB-T01 through DB-T07)', () => {
  it('DB-T01/T02/T03: renders zero/updated/IST-rollover counts matching selectDueListSummary', () => {
    const emptySnapshot = makeSnapshot([]);
    const { rerender } = render(
      <DueList
        beneficiaries={emptySnapshot.beneficiaries}
        savedVisits={emptySnapshot.savedVisits}
        onSelect={vi.fn()}
        briefing={selectDailyBriefing(emptySnapshot, '2026-11-27')}
      />,
    );

    const card = screen.getByRole('region', { name: p0Copy.briefing.heading });
    expect(within(card).getByText(p0Copy.briefing.demoListNote)).toBeVisible();
    expect(screen.getByTestId('briefing-saved-today')).toHaveTextContent('0');
    expect(screen.getByTestId('briefing-list-remaining')).toHaveTextContent('8');
    expect(screen.getByTestId('briefing-today-queued')).toHaveTextContent('0');
    expect(screen.getByTestId('briefing-today-pending-anm')).toHaveTextContent('0');
    expect(screen.getByTestId('briefing-monthly-ready')).toHaveTextContent('0');
    expect(document.querySelector('.today-count')).toHaveTextContent('0 / 8');

    // DB-T02 + DB-T03: 2 visits saved today + 1 IST yesterday rollover visit
    const updated = makeSnapshot([
      makeSavedVisit({ id: 'u-prev', beneficiaryId: 'P04', instant: '2026-11-26T18:29:00.000Z', syncStatus: 'synced', verified: true }),
      makeSavedVisit({ id: 'u-1', beneficiaryId: 'P01', syncStatus: 'queued' }),
      makeSavedVisit({ id: 'u-2', beneficiaryId: 'P02', syncStatus: 'synced' }),
    ]);
    rerender(
      <DueList
        beneficiaries={updated.beneficiaries}
        savedVisits={updated.savedVisits}
        onSelect={vi.fn()}
        briefing={selectDailyBriefing(updated, '2026-11-27')}
      />,
    );

    expect(document.querySelector('.today-count')).toHaveTextContent('3 / 8');
    expect(screen.getByTestId('briefing-saved-today')).toHaveTextContent('2');
    expect(screen.getByTestId('briefing-list-remaining')).toHaveTextContent('5');
    expect(screen.getByTestId('briefing-today-queued')).toHaveTextContent('1');
    expect(screen.getByTestId('briefing-today-pending-anm')).toHaveTextContent('1');
    expect(screen.getByTestId('briefing-monthly-ready')).toHaveTextContent('1');
  });

  it('DB-T04/T07: updates live from queue -> sync -> verify and clears cleanly on reset', async () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    const repository = createLocalVisitRepository({ storage, clock: fixedClock });
    const controller = createVisitController({ persistence: repository, clock: fixedClock });

    const beneficiary = repository.getSnapshot()!.beneficiaries.find((b) => b.id === 'P01')!;
    controller.start(beneficiary, 'declined');
    if (controller.getSnapshot().phase === 'consent_required') {
      controller.consent('declined', controller.getSnapshot().context!);
    }
    const ctx = controller.getSnapshot().context!;
    await controller.submitTranscript(NORMAL_TRANSCRIPT, 'sample', ctx);
    controller.continue(ctx);
    for (let i = 0; i < REQUIRED_FIELD_ORDER.length; i += 1) {
      controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    controller.continue(ctx);
    controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx);
    const prepared = prepareRecordFinalization(controller.getSnapshot().engine!);
    if (!prepared.ok) throw new Error('Could not prepare visit');
    await repository.accept(prepared.candidate);
    controller.closeReceipt();

    render(<LiveDueList repository={repository} />);
    expect(screen.getByTestId('briefing-saved-today')).toHaveTextContent('1');
    expect(screen.getByTestId('briefing-today-queued')).toHaveTextContent('1');

    await act(async () => {
      await createSyncRunner({
        repository,
        remote: createSimulatedRemoteAdapter(repository),
        clock: fixedClock,
        isOnline: () => true,
      }).run();
    });
    expect(screen.getByTestId('briefing-today-queued')).toHaveTextContent('0');
    expect(screen.getByTestId('briefing-today-pending-anm')).toHaveTextContent('1');

    const latest = repository.getSnapshot()!.savedVisits[0]!;
    act(() => {
      repository.verifyVisit({
        visitId: latest.id,
        revision: latest.revision,
        expectedGeneration: repository.getGeneration(),
        expectedFingerprint: getVerificationFingerprint(latest),
      });
    });
    expect(screen.getByTestId('briefing-today-pending-anm')).toHaveTextContent('0');
    expect(screen.getByTestId('briefing-monthly-ready')).toHaveTextContent('1');

    act(() => {
      repository.reset();
    });
    expect(document.querySelector('.today-count')).toHaveTextContent('0 / 8');
    expect(screen.getByTestId('briefing-saved-today')).toHaveTextContent('0');
    expect(screen.getByTestId('briefing-list-remaining')).toHaveTextContent('8');
    expect(screen.getByTestId('briefing-monthly-ready')).toHaveTextContent('0');
  });

  it('DB-T05: triggers spokenHindi playback, supports stop toggle, switches locale, and avoids BottomNav label collisions', () => {
    const snap = makeSnapshot([makeSavedVisit({ id: 's-1', beneficiaryId: 'P01', syncStatus: 'queued' })]);
    const briefing = selectDailyBriefing(snap, '2026-11-27');
    const onSpeak = vi.fn();
    const onStop = vi.fn();

    const { rerender } = render(
      <DueList
        beneficiaries={snap.beneficiaries}
        savedVisits={snap.savedVisits}
        onSelect={vi.fn()}
        briefing={briefing}
        speakingBriefing={false}
        onSpeakBriefing={onSpeak}
        onStopBriefing={onStop}
      />,
    );

    const listenBtn = screen.getByRole('button', { name: p0Copy.briefing.listen });
    expect(listenBtn.textContent).not.toMatch(/आज|मुलाक़ातें|दावा|सेटिंग्स/);
    fireEvent.click(listenBtn);
    expect(onSpeak).toHaveBeenCalledWith(formatDailyBriefing(briefing, 'hi').spokenHindi);

    rerender(
      <DueList
        beneficiaries={snap.beneficiaries}
        savedVisits={snap.savedVisits}
        onSelect={vi.fn()}
        briefing={briefing}
        speakingBriefing
        onSpeakBriefing={onSpeak}
        onStopBriefing={onStop}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: p0Copy.briefing.stopListening }));
    expect(onStop).toHaveBeenCalledTimes(1);

    act(() => {
      setLang('en');
    });
    rerender(
      <DueList
        beneficiaries={snap.beneficiaries}
        savedVisits={snap.savedVisits}
        onSelect={vi.fn()}
        briefing={briefing}
        speakingBriefing={false}
        onSpeakBriefing={onSpeak}
        onStopBriefing={onStop}
      />,
    );
    expect(screen.getByRole('region', { name: 'Today’s briefing' })).toHaveTextContent(
      formatDailyBriefing(briefing, 'en').text,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hear briefing' }));
    expect(onSpeak).toHaveBeenLastCalledWith(formatDailyBriefing(briefing, 'en').spokenHindi);
  });

  it('DB-T06: shows unavailable status without rendering zero metrics when snapshot is null', () => {
    render(
      <DueList
        beneficiaries={[]}
        savedVisits={[]}
        onSelect={vi.fn()}
        briefing={selectDailyBriefing(null, '2026-11-27')}
      />,
    );
    const card = screen.getByRole('region', { name: p0Copy.briefing.heading });
    expect(within(card).getByRole('status')).toHaveTextContent(p0Copy.briefing.unavailable);
    expect(card.textContent).not.toContain('0');
  });
});

describe('P0-04 Claim Intelligence UI (CI-T01 through CI-T07)', () => {
  it('CI-T01/T02: renders per-record readiness cards, localized reasons, and filters by stage and status', () => {
    const visits = [
      makeSavedVisit({ id: 'v-queued', beneficiaryId: 'P02', stage: 1, syncStatus: 'queued' }),
      makeSavedVisit({ id: 'v-syncing', beneficiaryId: 'P03', stage: 2, syncStatus: 'syncing' }),
      makeSavedVisit({ id: 'v-failed', beneficiaryId: 'P01', stage: 3, syncStatus: 'failed' }),
      makeSavedVisit({ id: 'v-anm', beneficiaryId: 'P04', stage: 4, syncStatus: 'synced' }),
      makeSavedVisit({ id: 'v-ready', beneficiaryId: 'P05', stage: 2, syncStatus: 'synced', verified: true }),
    ];
    const snap = makeSnapshot(visits);
    const onOpenDetail = vi.fn();

    render(<MonthlyClaims snapshot={snap} clock={fixedClock} onOpenDetail={onOpenDetail} />);

    const recordsSection = screen.getByRole('region', { name: p0Copy.claims.recordsHeading });
    expect(recordsSection.querySelectorAll('.claims-record-card')).toHaveLength(5);

    expect(recordsSection.querySelector('[data-visit-id="v-queued"]')).toHaveTextContent(p0Copy.claims.reasons.queued);
    expect(recordsSection.querySelector('[data-visit-id="v-syncing"]')).toHaveTextContent(p0Copy.claims.reasons.syncing);
    expect(recordsSection.querySelector('[data-visit-id="v-failed"]')).toHaveTextContent(p0Copy.claims.reasons.sync_failed);
    expect(recordsSection.querySelector('[data-visit-id="v-anm"]')).toHaveTextContent(p0Copy.claims.reasons.awaiting_anm);
    expect(recordsSection.querySelector('[data-visit-id="v-ready"]')).toHaveTextContent(
      p0Copy.claims.reasons.documentation_ready,
    );

    fireEvent.click(within(recordsSection).getByText(/छँटाई:/));
    const stageGroup = within(recordsSection).getByRole('group', { name: p0Copy.claims.filterStage });
    fireEvent.click(within(stageGroup).getByRole('button', { name: 'ANC-2' }));
    expect(recordsSection.querySelectorAll('.claims-record-card')).toHaveLength(2);

    const statusGroup = within(recordsSection).getByRole('group', { name: p0Copy.claims.filterStatus });
    fireEvent.click(within(statusGroup).getByRole('button', { name: claimsText.verified }));
    expect(recordsSection.querySelectorAll('.claims-record-card')).toHaveLength(1);
    expect(recordsSection.querySelector('[data-visit-id="v-ready"]')).toHaveTextContent('सुनीता देवी');
    expect(recordsSection.querySelector('[data-visit-id="v-ready"]')).toHaveTextContent('महेश');
    expect(within(recordsSection).getByText(/छँटाई:/)).toHaveTextContent('ANC-2');
    expect(within(recordsSection).getByText(/छँटाई:/)).toHaveTextContent(claimsText.verified);

    fireEvent.click(within(recordsSection).getByRole('button', { name: p0Copy.claims.openRecord }));
    expect(onOpenDetail).toHaveBeenCalledWith('v-ready');

    // Empty filter intersection
    fireEvent.click(within(stageGroup).getByRole('button', { name: 'ANC-4' }));
    expect(within(recordsSection).getByText(p0Copy.claims.emptyRecords)).toBeVisible();

    // Reset filters and verify English localization
    fireEvent.click(within(stageGroup).getByRole('button', { name: p0Copy.claims.allStages }));
    fireEvent.click(within(statusGroup).getByRole('button', { name: p0Copy.claims.allStatuses }));
    act(() => {
      setLang('en');
    });
    const enSection = screen.getByRole('region', { name: 'Per-record readiness' });
    expect(enSection.querySelector('[data-visit-id="v-ready"]')).toHaveTextContent('Sunita Devi');
    expect(enSection.querySelector('[data-visit-id="v-ready"]')).toHaveTextContent('Verified · documentation-ready');
  });

  it('CI-T03/T04/T06: excludes conflicting/invalid/draft visits and keeps stale verification pending ANM', () => {
    const baseVerified = makeSavedVisit({ id: 'stale-ui', beneficiaryId: 'P01', syncStatus: 'synced', verified: true });
    const staleVisit = { ...baseVerified, verifiedRevision: 2 };
    const conflictA = makeSavedVisit({ id: 'dup-conflict', beneficiaryId: 'P02', syncStatus: 'queued' });
    const conflictB = { ...conflictA, ancStage: 4 as const };
    const workingDraft = createWorkingDraft(createBeneficiaries(fixedClock)[2]!, {
      clock: fixedClock,
      createId: () => 'draft-ui',
    });

    render(<MonthlyClaims snapshot={makeSnapshot([staleVisit, conflictA, conflictB, workingDraft])} clock={fixedClock} />);

    expect(screen.getByTestId('claim-total-recorded')).toHaveTextContent('1');
    expect(screen.getByTestId('claim-total-syncedPending')).toHaveTextContent('1');
    expect(screen.getByTestId('claim-total-claimReady')).toHaveTextContent('0');
    expect(screen.getByRole('status')).toHaveTextContent('dup-conflict');

    const records = screen.getByRole('region', { name: p0Copy.claims.recordsHeading });
    expect(records.querySelectorAll('.claims-record-card')).toHaveLength(1);
    expect(records.querySelector('[data-visit-id="stale-ui"]')).toHaveTextContent(p0Copy.claims.reasons.awaiting_anm);
    expect(records.querySelector('[data-visit-id="dup-conflict"]')).toBeNull();
    expect(records.querySelector('[data-visit-id="draft-ui"]')).toBeNull();
  });

  it('CI-T05: supports controlled month prop + onMonthChange and separates IST month boundaries', () => {
    const visits = [
      makeSavedVisit({ id: 'm-nov', beneficiaryId: 'P01', instant: '2026-11-30T18:29:59.000Z', syncStatus: 'synced', verified: true }),
      makeSavedVisit({ id: 'm-dec', beneficiaryId: 'P02', instant: '2026-11-30T18:30:00.000Z', syncStatus: 'queued' }),
    ];
    const onMonthChange = vi.fn();
    const { rerender } = render(
      <MonthlyClaims snapshot={makeSnapshot(visits)} month="2026-12" onMonthChange={onMonthChange} />,
    );

    expect(screen.getByTestId('claim-total-recorded')).toHaveTextContent('1');
    expect(screen.getByRole('region', { name: p0Copy.claims.recordsHeading }).querySelector('[data-visit-id="m-dec"]')).toBeVisible();

    fireEvent.change(screen.getByLabelText(claimsText.month), { target: { value: '2026-11' } });
    expect(onMonthChange).toHaveBeenCalledWith('2026-11');

    rerender(<MonthlyClaims snapshot={makeSnapshot(visits)} month="2026-11" onMonthChange={onMonthChange} />);
    expect(screen.getByTestId('claim-total-claimReady')).toHaveTextContent('1');
    expect(screen.getByRole('region', { name: p0Copy.claims.recordsHeading }).querySelector('[data-visit-id="m-nov"]')).toBeVisible();
  });

  it('CI-T07: gates retrySync on failed items using canSync & sync.running and never displays monetary amounts', () => {
    const visits = [
      makeSavedVisit({ id: 'f-1', beneficiaryId: 'P01', syncStatus: 'failed' }),
      makeSavedVisit({ id: 'q-1', beneficiaryId: 'P02', syncStatus: 'queued' }),
    ];
    const onRetry = vi.fn();
    const { rerender } = render(
      <MonthlyClaims
        snapshot={makeSnapshot(visits)}
        clock={fixedClock}
        canSync={false}
        sync={{ running: false, error: null }}
        onRetry={onRetry}
      />,
    );

    const retryButtons = screen.getAllByRole('button', { name: p0Copy.claims.retrySync });
    expect(retryButtons).toHaveLength(1);
    expect(retryButtons[0]).toBeDisabled();

    rerender(
      <MonthlyClaims
        snapshot={makeSnapshot(visits)}
        clock={fixedClock}
        canSync
        sync={{ running: true, error: null }}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole('button', { name: p0Copy.claims.retrySync })).toBeDisabled();

    rerender(
      <MonthlyClaims
        snapshot={makeSnapshot(visits)}
        clock={fixedClock}
        canSync
        sync={{ running: false, error: null }}
        onRetry={onRetry}
      />,
    );
    const enabledRetry = screen.getByRole('button', { name: p0Copy.claims.retrySync });
    expect(enabledRetry).toBeEnabled();
    fireEvent.click(enabledRetry);
    expect(onRetry).toHaveBeenCalledTimes(1);

    expect(screen.getByTestId('claim-total-amount')).toHaveTextContent('—');
    expect(document.body.textContent).not.toMatch(/₹|INR|Rs\./);
  });
});
