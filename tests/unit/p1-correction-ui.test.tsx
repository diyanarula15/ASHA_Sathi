import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSyncExternalStore } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { AnmDashboard } from '../../src/features/anm/AnmDashboard';
import { FinalReview } from '../../src/features/visit-review/FinalReview';
import { VisitHistory } from '../../src/features/visit-review/VisitHistory';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type { VisitController } from '../../src/features/visit-workflow/contracts';
import type { FollowUpDraftLink } from '../../src/domain/types';
import { fixedClock } from '../../src/fixtures/clock';
import { NORMAL_TRANSCRIPT, PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import { setLang } from '../../src/i18n/locale';
import { p1Copy } from '../../src/i18n/p1';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import { getVerificationFingerprint } from '../../src/services/persistence/schema';
import { createSimulatedRemoteAdapter, createSyncRunner } from '../../src/services/sync';

afterEach(() => {
  setLang('hi');
  vi.restoreAllMocks();
});

function createHarness(startMs = fixedClock().getTime()) {
  let nowMs = startMs;
  const records = new Map<string, string>();
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => { records.set(key, value); },
  };
  const clock = () => new Date(nowMs);
  const advance = (ms = 10_000) => { nowMs += ms; };
  const repository = createLocalVisitRepository({ storage, clock });
  const controller = createVisitController({ persistence: repository, clock });
  const syncRunner = createSyncRunner({
    repository,
    remote: createSimulatedRemoteAdapter(repository),
    clock,
    isOnline: () => true,
  });
  return { repository, controller, syncRunner, advance, clock };
}

async function saveVisit(
  h: ReturnType<typeof createHarness>,
  beneficiaryId = 'P01',
  transcript = PRIMARY_TRANSCRIPT,
  sync = true,
) {
  const { repository, controller, syncRunner, advance } = h;
  const ben = repository.getSnapshot()!.beneficiaries.find((b) => b.id === beneficiaryId)!;
  controller.start(ben);
  const ctx = () => controller.getSnapshot().context!;
  if (controller.getSnapshot().phase === 'consent_required') {
    controller.consent('declined', ctx());
  }
  await controller.submitTranscript(transcript, 'sample', ctx());
  controller.continue(ctx());
  for (let i = 0; i < 3; i += 1) {
    controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
  }
  controller.continue(ctx());
  advance(5_000);
  controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx());
  advance(5_000);
  await controller.finalize(ctx());
  controller.closeReceipt();
  if (sync) {
    advance(10_000);
    await syncRunner.run();
  }
}

function FinalReviewShell({ controller }: { controller: VisitController }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return <FinalReview snapshot={snapshot} controller={controller} durable />;
}

describe('P1-01 Correction UI: AnmDashboard, FinalReview, VisitHistory', () => {
  it('CR-T01/02/03/15 UI: ANM submits correction request with allowlisted fields, blocks verify while open, and locks verified visits', async () => {
    const h = createHarness();
    await saveVisit(h, 'P01', PRIMARY_TRANSCRIPT, true);
    h.advance(10_000);

    const ui = render(
      <AnmDashboard repository={h.repository} snapshot={h.repository.getSnapshot()!} onReturn={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'समीक्षा खोलें' }));
    fireEvent.click(screen.getByRole('button', { name: p1Copy.anm.requestCorrectionToggle }));

    // Only allowlisted clinical fields & notes are offered (no date, stage, or identity)
    expect(screen.getByRole('checkbox', { name: 'ब्लड प्रेशर' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'अतिरिक्त जानकारी' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /मुलाक़ात की तारीख/ })).not.toBeInTheDocument();

    // Validation requires at least one field and a reason
    fireEvent.click(screen.getByRole('button', { name: p1Copy.anm.submitRequest }));
    expect(screen.getByRole('alert')).toHaveTextContent(p1Copy.anm.validationFieldsRequired);

    fireEvent.click(screen.getByRole('checkbox', { name: 'ब्लड प्रेशर' }));
    fireEvent.click(screen.getByRole('button', { name: p1Copy.anm.submitRequest }));
    expect(screen.getByRole('alert')).toHaveTextContent(p1Copy.anm.validationReasonRequired);

    // Cancel clears form without changing visit state
    fireEvent.click(screen.getByRole('button', { name: p1Copy.anm.cancelRequest }));
    expect(h.repository.getSnapshot()!.correctionRequests).toHaveLength(0);

    // Open again and submit valid request
    fireEvent.click(screen.getByRole('button', { name: p1Copy.anm.requestCorrectionToggle }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'ब्लड प्रेशर' }));
    fireEvent.change(screen.getByLabelText(p1Copy.anm.reasonLabel), {
      target: { value: 'कृपया BP दोबारा जाँचें' },
    });
    fireEvent.click(screen.getByRole('button', { name: p1Copy.anm.submitRequest }));

    expect(screen.getByRole('status')).toHaveTextContent(p1Copy.anm.requestSuccess);

    // Rerender with updated snapshot: Verify is blocked, active correction status shown, badge shown on list card
    ui.rerender(
      <AnmDashboard repository={h.repository} snapshot={h.repository.getSnapshot()!} onReturn={vi.fn()} />,
    );
    expect(screen.getByText(p1Copy.anm.activeCorrectionTitle)).toBeInTheDocument();
    expect(screen.getByText(p1Copy.anm.verifyBlockedByCorrection)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'सत्यापित करें' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: p1Copy.anm.requestCorrectionToggle })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'ANM सूची पर जाएँ' }));
    expect(screen.getByText(p1Copy.anm.correctionPendingBadge)).toBeInTheDocument();

    // Verified visit (P02) displays immutable notice and no correction controls
    h.advance(10_000);
    await saveVisit(h, 'P02', NORMAL_TRANSCRIPT, true);
    const p02 = h.repository.getSnapshot()!.remoteVisits.find((v) => v.beneficiaryId === 'P02')!;
    h.advance(5_000);
    h.repository.verifyVisit({
      visitId: p02.id, revision: p02.revision, expectedGeneration: h.repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(p02),
    });
    ui.rerender(
      <AnmDashboard repository={h.repository} snapshot={h.repository.getSnapshot()!} onReturn={vi.fn()} />,
    );
    const openButtons = screen.getAllByRole('button', { name: 'समीक्षा खोलें' });
    fireEvent.click(openButtons[openButtons.length - 1]!);
    expect(screen.getByText(p1Copy.anm.verifiedImmutableNotice)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: p1Copy.anm.requestCorrectionToggle })).not.toBeInTheDocument();
  });

  it('CR-T06/07/09/14/17/18 UI: FinalReview correction checklist, VisitHistory delivery privacy & revision history, and ANM provenance', async () => {
    const h = createHarness();
    await saveVisit(h, 'P01', PRIMARY_TRANSCRIPT, true);
    const r1 = h.repository.getSnapshot()!.remoteVisits[0]!;
    h.advance(10_000);

    // Offline correction request stays hidden in VisitHistory (CR-T17)
    h.repository.updatePreferences({ simulatedOffline: true });
    const reqRes = h.repository.requestCorrection({
      visitId: r1.id, expectedRevision: 1, expectedFingerprint: getVerificationFingerprint(r1),
      expectedGeneration: h.repository.getGeneration(), requestId: 'req-ui-1', fields: ['bp', 'notes'],
      reason: 'Verify 130/90 BP and notes',
    });
    if (!reqRes.ok) throw new Error('Request failed');

    const historyView = render(
      <VisitHistory
        repositorySnapshot={h.repository.getSnapshot()!}
        detailId={null}
        onSelect={vi.fn()}
        sync={{ running: false, error: null }}
        canSync={false}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.queryByText(p1Copy.history.correctionDelivered)).not.toBeInTheDocument();
    expect(screen.getByText(/r1/)).toBeInTheDocument();

    // Deliver request via online sync
    h.repository.updatePreferences({ simulatedOffline: false });
    h.advance(10_000);
    await h.syncRunner.run();

    historyView.rerender(
      <VisitHistory
        repositorySnapshot={h.repository.getSnapshot()!}
        detailId={r1.id}
        onSelect={vi.fn()}
        sync={{ running: false, error: null }}
        canSync
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByText(p1Copy.history.correctionDelivered)).toBeInTheDocument();

    // Start correction in controller, edit BP, leave notes unchanged to test FinalReview unchanged flow
    const deliveredReq = h.repository.getSnapshot()!.correctionRequests![0]!;
    expect(h.controller.startCorrection(r1, deliveredReq, 'declined')).toBe(true);
    const ctx = () => h.controller.getSnapshot().context!;
    h.controller.editField('bp', ctx());
    const bpOrigin = h.controller.getSnapshot().engine!.activeParseRequest!.origin as Parameters<typeof h.controller.submitCorrection>[2];
    await h.controller.submitCorrection('120/80', 'keypad', bpOrigin);
    h.controller.confirm({ ...h.controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    h.controller.continue(ctx());

    const reviewUi = render(<FinalReviewShell controller={h.controller} />);
    const card = screen.getByRole('region', { name: p1Copy.correctionReview.heading });
    expect(within(card).getByText('Verify 130/90 BP and notes')).toBeInTheDocument();
    expect(within(card).getByText(/130 \/ 90/)).toBeInTheDocument();
    expect(within(card).getByText(/120 \/ 80/)).toBeInTheDocument();

    // Tick all 4 final checkboxes -> Save stays disabled while notes is unresolved
    for (const label of ['पहचान सही है', 'रिकॉर्ड सही है', 'लक्षण/दवा जाँच ली', 'अतिरिक्त जानकारी जाँच ली']) {
      fireEvent.click(screen.getByRole('checkbox', { name: label }));
    }
    expect(screen.getByRole('button', { name: 'पुष्टि करके सेव करें' })).toBeDisabled();

    // Empty explanation shows validation error
    fireEvent.click(within(card).getByRole('button', { name: p1Copy.correctionReview.confirmUnchangedBtn }));
    expect(within(card).getByRole('alert')).toHaveTextContent(p1Copy.correctionReview.explanationRequired);

    // Enter explanation and confirm unchanged -> Save becomes enabled and commits r2 offline
    fireEvent.change(within(card).getByLabelText(p1Copy.correctionReview.unchangedExplanationLabel), {
      target: { value: 'Original note matches home card' },
    });
    fireEvent.click(within(card).getByRole('button', { name: p1Copy.correctionReview.confirmUnchangedBtn }));

    const saveBtn = screen.getByRole('button', { name: 'पुष्टि करके सेव करें' });
    expect(saveBtn).toBeEnabled();
    h.repository.updatePreferences({ simulatedOffline: true });
    h.advance(5_000);
    fireEvent.click(saveBtn);
    await vi.waitFor(() => expect(h.controller.getSnapshot().phase).toBe('finalized'));
    h.controller.closeReceipt();

    // While offline: VisitHistory sees r2 + resubmitted badge + expandable r1 history; ANM still sees r1 ONLY
    historyView.rerender(
      <VisitHistory
        repositorySnapshot={h.repository.getSnapshot()!}
        detailId={r1.id}
        onSelect={vi.fn()}
        sync={{ running: false, error: null }}
        canSync={false}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByText(p1Copy.history.correctionResubmitted)).toBeInTheDocument();
    expect(screen.getByText(p1Copy.history.priorRevisionsSummary(1))).toBeInTheDocument();
    fireEvent.click(screen.getByText(p1Copy.history.priorRevisionsSummary(1)));
    expect(screen.getByText(/Original note matches home card/)).toBeInTheDocument();

    const anmOffline = render(
      <AnmDashboard repository={h.repository} snapshot={h.repository.getSnapshot()!} onReturn={vi.fn()} />,
    );
    fireEvent.click(within(anmOffline.container).getByRole('button', { name: 'समीक्षा खोलें' }));
    expect(within(anmOffline.container).getByText('130 / 90')).toBeInTheDocument();
    expect(within(anmOffline.container).queryByText('120 / 80')).not.toBeInTheDocument();
    expect(within(anmOffline.container).getByText(p1Copy.anm.statusResubmitted)).toBeInTheDocument();
    reviewUi.unmount();

    // Sync r2 -> ANM sees r2 and Revision History & Correction Provenance
    h.repository.updatePreferences({ simulatedOffline: false });
    h.advance(10_000);
    await h.syncRunner.run();

    anmOffline.rerender(
      <AnmDashboard repository={h.repository} snapshot={h.repository.getSnapshot()!} onReturn={vi.fn()} />,
    );
    // Selection on stale r1 cleared cleanly -> reopen r2
    fireEvent.click(within(anmOffline.container).getByRole('button', { name: 'समीक्षा खोलें' }));
    expect(within(anmOffline.container).getByText('120 / 80')).toBeInTheDocument();
    expect(within(anmOffline.container).getByText(p1Copy.anm.revisionHistoryTitle)).toBeInTheDocument();
    expect(within(anmOffline.container).getByText(/Original note matches home card/)).toBeInTheDocument();

    // Language toggle renders English labels cleanly
    setLang('en');
    anmOffline.rerender(
      <AnmDashboard repository={h.repository} snapshot={h.repository.getSnapshot()!} onReturn={vi.fn()} />,
    );
    expect(within(anmOffline.container).getByText(p1Copy.anm.revisionHistoryTitle)).toBeInTheDocument();
    expect(p1Copy.anm.revisionHistoryTitle).toBe('Revision history and correction provenance');
  });

  it('CR-T19 UI: FinalReview displays stale follow-up recovery CTA and saves as regular visit on clear', async () => {
    const h = createHarness();
    await saveVisit(h, 'P01', PRIMARY_TRANSCRIPT, true);
    const source = h.repository.getSnapshot()!.savedVisits[0]!;
    const p01 = h.repository.getSnapshot()!.beneficiaries.find((b) => b.id === 'P01')!;

    const staleTask: FollowUpDraftLink = {
      taskId: `followup:${source.id}`,
      sourceVisitId: source.id,
      sourceRevision: 99,
      dueDate: source.followUpDate.value!,
    };
    expect(h.controller.startFollowUp(p01, staleTask, 'declined')).toBe(true);
    const ctx = () => h.controller.getSnapshot().context!;
    await h.controller.submitTranscript(NORMAL_TRANSCRIPT, 'sample', ctx());
    h.controller.continue(ctx());
    for (let i = 0; i < 3; i += 1) {
      h.controller.confirm({ ...h.controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    h.controller.continue(ctx());

    render(<FinalReviewShell controller={h.controller} />);
    for (const label of ['पहचान सही है', 'रिकॉर्ड सही है', 'लक्षण/दवा जाँच ली', 'अतिरिक्त जानकारी जाँच ली']) {
      fireEvent.click(screen.getByRole('checkbox', { name: label }));
    }
    h.advance(5_000);
    fireEvent.click(screen.getByRole('button', { name: 'पुष्टि करके सेव करें' }));

    expect(await screen.findByText(p1Copy.followUpRecovery.heading)).toBeInTheDocument();
    const clearBtn = screen.getByRole('button', { name: p1Copy.followUpRecovery.clearCta });
    fireEvent.click(clearBtn);
    expect(h.controller.getSnapshot().followUpTask).toBeNull();

    h.advance(5_000);
    fireEvent.click(screen.getByRole('button', { name: 'पुष्टि करके सेव करें' }));
    await vi.waitFor(() => expect(h.controller.getSnapshot().phase).toBe('finalized'));
    expect(h.repository.getSnapshot()!.savedVisits).toHaveLength(2);
  });
});
