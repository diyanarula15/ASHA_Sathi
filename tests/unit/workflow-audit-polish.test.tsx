import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/app/App';
import { BeneficiaryCard } from '../../src/components/BeneficiaryCard';
import {
  acknowledgeFinalReview,
  beginConfirmation,
  initializeEngine,
  respondToConfirmation,
  validateForFinalization,
} from '../../src/domain/confirmation';
import { addCalendarDays } from '../../src/domain/date';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';
import type { Field, Visit } from '../../src/domain/types';
import { AnmDashboard } from '../../src/features/anm/AnmDashboard';
import { Capture } from '../../src/features/capture/Capture';
import { MonthlyClaims } from '../../src/features/claims/MonthlyClaims';
import { DueList } from '../../src/features/due-list/DueList';
import { OptionalReview } from '../../src/features/visit-review/OptionalReview';
import { VisitHistory } from '../../src/features/visit-review/VisitHistory';
import type { VisitWorkflowSnapshot } from '../../src/features/visit-workflow/contracts';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { NORMAL_TRANSCRIPT, PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import { claimsText } from '../../src/i18n/claims';
import { historyCopy } from '../../src/i18n/history';
import { setLang } from '../../src/i18n/locale';
import { persistenceCopy } from '../../src/i18n/persistence';
import { reviewCopy } from '../../src/i18n/review';
import type { PersistedSnapshot } from '../../src/services/persistence/contracts';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import { getVerificationFingerprint } from '../../src/services/persistence/schema';
import { createSyncRunner } from '../../src/services/sync';

afterEach(() => {
  setLang('hi');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function confirmedField<T>(value: T, evidence: string): Field<T> {
  const confirmedAt = fixedClock().toISOString();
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

function makeSavedVisit(options: {
  id: string;
  beneficiaryId?: string;
  visitDate?: string;
  savedAt?: string;
  verifiedAt?: string | null;
  syncStatus?: Visit['syncStatus'];
  verificationStatus?: Visit['verificationStatus'];
  flags?: Visit['flags'];
  symptoms?: Field<string[]>;
  medicinesGiven?: Field<string[]>;
}): Visit {
  const beneficiary = createBeneficiaries(fixedClock).find((item) => item.id === (options.beneficiaryId ?? 'P01'))!;
  const visitDate = options.visitDate ?? '2026-11-27';
  const draft = {
    ...createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => options.id }),
    visitDate,
  };
  let engine = initializeEngine({
    ...draft,
    bp: confirmedField({ systolic: 120, diastolic: 80 }, 'BP 120/80'),
    monthsPregnant: confirmedField(7, 'सात महीने'),
    followUpDate: confirmedField(addCalendarDays(visitDate, 7)!, 'एक हफ्ते बाद'),
    ...(options.symptoms ? { symptoms: options.symptoms } : {}),
    ...(options.medicinesGiven ? { medicinesGiven: options.medicinesGiven } : {}),
  }, `sess-${options.id}`);
  for (const field of REQUIRED_FIELD_ORDER) {
    engine = beginConfirmation(engine, field);
    engine = respondToConfirmation(engine, { ...engine.activePrompt!, response: 'हाँ' }, fixedClock).state;
  }
  engine = acknowledgeFinalReview(engine, { identity: true, record: true, optional: true, notes: true }, fixedClock);
  const finalization = validateForFinalization(engine);
  if (!finalization.ok) throw new Error('Invalid fixture visit');
  const syncStatus = options.syncStatus ?? 'queued';
  const verificationStatus = options.verificationStatus ?? (syncStatus === 'synced' ? 'pending' : 'not_submitted');
  return {
    ...finalization.candidate.visit,
    status: 'saved',
    savedAt: options.savedAt ?? '2026-11-27T04:31:00.000Z',
    syncStatus,
    syncedAt: syncStatus === 'synced' ? (options.savedAt ?? '2026-11-27T04:32:00.000Z') : null,
    verificationStatus,
    verifiedAt: options.verifiedAt ?? (verificationStatus === 'verified' ? '2026-11-27T04:33:00.000Z' : null),
    verifiedRevision: verificationStatus === 'verified' ? 1 : null,
    flags: options.flags ?? [],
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

async function reachOptionalReviewController(beneficiaryIndex = 0) {
  const controller = createVisitController({ clock: fixedClock });
  const beneficiary = createBeneficiaries(fixedClock)[beneficiaryIndex]!;
  controller.start(beneficiary, 'declined');
  const ctx = controller.getSnapshot().context!;
  await controller.submitTranscript('BP 120 by 80, saat mahine, ek hafte baad', 'typed', ctx);
  controller.continue(ctx);
  for (let i = 0; i < 3; i += 1) {
    controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
  }
  expect(controller.getSnapshot().phase).toBe('reviewing_optional');
  return { controller, ctx };
}

describe('1. Capture IST clock fallback', () => {
  it('derives preview visitDate from systemClock in IST when visit is not yet present', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T19:00:00.000Z')); // 2026-11-29 in IST (+05:30)
    const beneficiary = createBeneficiaries(fixedClock)[0]!;
    const controller = createVisitController({ clock: fixedClock });
    const snapshot: VisitWorkflowSnapshot = {
      ...controller.getSnapshot(),
      phase: 'ready',
      beneficiary,
      context: { draftId: 'd-preview', beneficiaryId: beneficiary.id, sessionId: 's-preview' },
      transcriptInput: 'एक हफ्ते बाद अगली जाँच',
    };
    render(<Capture snapshot={snapshot} controller={controller} />);
    const followUpPill = document.querySelector('button[data-field="followUpDate"]')!;
    // 2026-11-29 IST + 7 days = 2026-12-06 (not 2026-01-08 from hardcoded 2026-01-01)
    expect(followUpPill).toHaveAttribute('data-state', 'ready');
    expect(followUpPill.textContent).toContain('6 दिस');
  });
});

describe('2. Safe vaccine-qualified TT ASR phonetic aliases', () => {
  const draft = createWorkingDraft(createBeneficiaries(fixedClock)[0]!, { clock: fixedClock, createId: () => 'tt-draft' });

  it.each([
    'तिथि का टीका लगा दिया',
    'तिथि का पहला टीका दिया',
    'तिथि का दूसरा टीका लगा',
    'टिट का टीका दिया',
    'तित का टीका लगवाया',
    'तित का दूसरा टीका दिया गया',
  ])('recognizes "%s" as TT administration', (phrase) => {
    const parsed = parseVisit(phrase, { draft, source: 'typed' });
    expect(parsed.fields.medicinesGiven.value).toEqual(['TT']);
    expect(parsed.fields.medicinesGiven.findings?.[0]?.status).toBe('present');
  });

  it.each([
    'आज की तिथि क्या है',
    'तिथि बताओ',
    'टिट लगा',
    'तित दिया',
  ])('never matches bare "%s" without टीका qualification', (phrase) => {
    const parsed = parseVisit(phrase, { draft, source: 'typed' });
    expect(parsed.fields.medicinesGiven.state).toBe('missing');
    expect(parsed.fields.medicinesGiven.value).toBeNull();
  });
});

describe('3. OptionalReview auto-flush notes & 1-tap quick-select pills', () => {
  it('auto-flushes unsaved notes on Continue even without blur', async () => {
    const { controller } = await reachOptionalReviewController();
    const editSpy = vi.spyOn(controller, 'editNotes');
    const view = render(<OptionalReview snapshot={controller.getSnapshot()} controller={controller} />);

    const textarea = screen.getByLabelText(reviewCopy.notesLabel);
    fireEvent.change(textarea, { target: { value: 'बिना ब्लर के लिखा नोट' } });
    fireEvent.click(screen.getByRole('button', { name: reviewCopy.continue }));

    expect(editSpy).toHaveBeenCalledWith('बिना ब्लर के लिखा नोट', expect.objectContaining({ beneficiaryId: 'P01' }));
    expect(controller.getSnapshot().engine?.visit.notes).toBe('बिना ब्लर के लिखा नोट');
    expect(controller.getSnapshot().phase).toBe('review');
    view.unmount();
  });

  it('populates correction input from 1-tap quick-select pills for symptoms and medicines without premature submit', async () => {
    const { controller, ctx } = await reachOptionalReviewController();
    const submitSpy = vi.spyOn(controller, 'submitCorrection');
    controller.editField('symptoms', ctx);
    const view = render(<OptionalReview snapshot={controller.getSnapshot()} controller={controller} />);

    const group = screen.getByRole('group', { name: reviewCopy.quickOptionsLabel });
    const symptomChips = within(group).getAllByRole('button');
    expect(symptomChips).toHaveLength(6);
    expect(symptomChips[0]).toHaveClass('capture-chip');

    fireEvent.click(within(group).getByRole('button', { name: 'बुखार' }));
    expect(screen.getByLabelText('सही जानकारी लिखें')).toHaveValue('बुखार है');
    expect(submitSpy).not.toHaveBeenCalled();

    fireEvent.click(within(group).getByRole('button', { name: 'सिर दर्द' }));
    expect(screen.getByLabelText('सही जानकारी लिखें')).toHaveValue('बुखार है। सिर दर्द है');

    fireEvent.click(within(group).getByRole('button', { name: 'कोई लक्षण नहीं' }));
    expect(screen.getByLabelText('सही जानकारी लिखें')).toHaveValue('कोई लक्षण नहीं');

    fireEvent.click(screen.getByRole('button', { name: 'जानकारी जाँचें' }));
    await waitFor(() => expect(controller.getSnapshot().editingField).toBeNull());
    expect(controller.getSnapshot().engine?.visit.symptoms.value).toEqual([]);

    controller.editField('medicinesGiven', ctx);
    view.rerender(<OptionalReview snapshot={controller.getSnapshot()} controller={controller} />);
    const medGroup = screen.getByRole('group', { name: reviewCopy.quickOptionsLabel });
    expect(within(medGroup).getAllByRole('button')).toHaveLength(3);

    fireEvent.click(within(medGroup).getByRole('button', { name: 'IFA दे दिया' }));
    fireEvent.click(within(medGroup).getByRole('button', { name: 'TT लगा दिया' }));
    expect(screen.getByLabelText('सही जानकारी लिखें')).toHaveValue('IFA दे दिया है। TT लगा दिया है');

    fireEvent.click(screen.getByRole('button', { name: 'जानकारी जाँचें' }));
    await waitFor(() => expect(controller.getSnapshot().editingField).toBeNull());
    expect(controller.getSnapshot().engine?.visit.medicinesGiven.value).toEqual(['IFA', 'TT']);
  });

  it('localizes quick-select pills cleanly in English and parses every option', () => {
    setLang('en');
    const draft = createWorkingDraft(createBeneficiaries(fixedClock)[0]!, { clock: fixedClock, createId: () => 'opt-en' });
    for (const option of reviewCopy.quickOptions.symptoms) {
      const result = parseTargetedField('symptoms', option.phrase, { draft, source: 'typed' });
      expect(result.candidate.state).toBe('needs_confirmation');
    }
    for (const option of reviewCopy.quickOptions.medicinesGiven) {
      const result = parseTargetedField('medicinesGiven', option.phrase, { draft, source: 'typed' });
      expect(result.candidate.state).toBe('needs_confirmation');
    }
  });
});

describe('4. DueList dueDate sort and BeneficiaryCard sync badge', () => {
  it('chooses the earliest incomplete beneficiary by dueDate and preserves order on ties', () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const { rerender } = render(<DueList beneficiaries={beneficiaries} savedVisits={[]} onSelect={vi.fn()} />);
    // P04 has dueInDays: -1 (earliest overdue)
    expect(document.querySelector('.today-next')).toHaveTextContent('मीना देवी');

    // Once P04 is completed, P01 and P05 tie on dueInDays: 0 so original order picks P01 (house 12)
    const p04Done = makeSavedVisit({ id: 'v-p04', beneficiaryId: 'P04', syncStatus: 'queued' });
    rerender(<DueList beneficiaries={beneficiaries} savedVisits={[p04Done]} onSelect={vi.fn()} />);
    expect(document.querySelector('.today-next')).toHaveTextContent('सुनीता देवी');
    expect(document.querySelector('.today-next')).toHaveTextContent('12');
  });

  it('shows latest sync status badge on completed unverified cards and omits it once verified', () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const visits = [
      makeSavedVisit({ id: 'v-p01-old', beneficiaryId: 'P01', syncStatus: 'failed' }),
      makeSavedVisit({ id: 'v-p01-latest', beneficiaryId: 'P01', syncStatus: 'synced' }),
      makeSavedVisit({ id: 'v-p02-failed', beneficiaryId: 'P02', syncStatus: 'failed' }),
      makeSavedVisit({ id: 'v-p03-queued', beneficiaryId: 'P03', syncStatus: 'queued' }),
      makeSavedVisit({ id: 'v-p04-verified', beneficiaryId: 'P04', syncStatus: 'synced', verificationStatus: 'verified' }),
    ];
    render(<DueList beneficiaries={beneficiaries} savedVisits={visits} onSelect={vi.fn()} />);

    const p01 = document.querySelector('[data-beneficiary-id="P01"]')!;
    expect(p01).toHaveTextContent(persistenceCopy.dueComplete);
    expect(p01).toHaveTextContent(persistenceCopy.synced);
    expect(p01).not.toHaveTextContent(persistenceCopy.syncFailed);

    const p02 = document.querySelector('[data-beneficiary-id="P02"]')!;
    expect(p02).toHaveTextContent(persistenceCopy.syncFailed);

    const p03 = document.querySelector('[data-beneficiary-id="P03"]')!;
    expect(p03).toHaveTextContent(persistenceCopy.queued);

    const p04 = document.querySelector('[data-beneficiary-id="P04"]')!;
    expect(p04).toHaveTextContent(persistenceCopy.dueComplete);
    expect(p04).toHaveTextContent('दर्ज जानकारी सत्यापित');
    expect(p04).not.toHaveTextContent(persistenceCopy.synced);

    render(<BeneficiaryCard beneficiary={beneficiaries[4]!} completed syncStatus="failed" onSelect={vi.fn()} />);
    expect(document.querySelector('.status-label--coral')).toHaveTextContent(persistenceCopy.syncFailed);
  });
});

describe('5. VisitHistory initialMonth/newest-first/flagged & MonthlyClaims -> Visits navigation', () => {
  it('sorts newest-first, filters by flagged status, and syncs initialMonth updates', () => {
    const vOld = makeSavedVisit({
      id: 'v-old',
      beneficiaryId: 'P01',
      visitDate: '2026-10-15',
      savedAt: '2026-10-15T10:00:00.000Z',
    });
    const vMidFlagged = makeSavedVisit({
      id: 'v-mid',
      beneficiaryId: 'P02',
      visitDate: '2026-11-10',
      savedAt: '2026-11-10T10:00:00.000Z',
      flags: [{ code: 'BP_REVIEW', reason: 'BP सीमा तक पहुँचा', evidence: ['130/90'] }],
    });
    const vNew = makeSavedVisit({
      id: 'v-new',
      beneficiaryId: 'P03',
      visitDate: '2026-11-25',
      savedAt: '2026-11-25T10:00:00.000Z',
    });

    const view = render(
      <VisitHistory
        repositorySnapshot={makeSnapshot([vOld, vMidFlagged, vNew])}
        detailId={null}
        onSelect={vi.fn()}
        sync={{ running: false, error: null }}
        canSync
        onRetry={vi.fn()}
      />,
    );

    const titles = () => Array.from(document.querySelectorAll('.visit-history-card h2')).map((h) => h.textContent);
    expect(titles()).toEqual(['रेखा देवी', 'कमला देवी', 'सुनीता देवी']);

    fireEvent.click(screen.getByText(/छँटाई:/));
    fireEvent.change(screen.getByRole('combobox', { name: historyCopy.statusLabel }), { target: { value: 'flagged' } });
    expect(screen.getByText(/छँटाई:/)).toHaveTextContent('चिह्नित');
    expect(titles()).toEqual(['कमला देवी']);

    fireEvent.change(screen.getByRole('combobox', { name: historyCopy.statusLabel }), { target: { value: 'all' } });
    view.rerender(
      <VisitHistory
        repositorySnapshot={makeSnapshot([vOld, vMidFlagged, vNew])}
        detailId={null}
        onSelect={vi.fn()}
        initialMonth="2026-10"
        sync={{ running: false, error: null }}
        canSync
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByLabelText(historyCopy.monthLabel)).toHaveValue('2026-10');
    expect(titles()).toEqual(['सुनीता देवी']);
  });

  it('MonthlyClaims renders month visits button only when onOpenVisits is provided and App clears filter via BottomNav', () => {
    const snap = makeSnapshot([makeSavedVisit({ id: 'v-1', visitDate: '2026-11-20' })]);
    const onOpenVisits = vi.fn();
    const view = render(<MonthlyClaims snapshot={snap} clock={fixedClock} />);
    expect(screen.queryByRole('button', { name: claimsText.viewMonthVisits })).not.toBeInTheDocument();

    view.rerender(<MonthlyClaims snapshot={snap} clock={fixedClock} onOpenVisits={onOpenVisits} />);
    fireEvent.click(screen.getByRole('button', { name: claimsText.viewMonthVisits }));
    expect(onOpenVisits).toHaveBeenCalledWith('2026-11');
    view.unmount();

    const memory = new Map<string, string>();
    const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); } };
    const repository = createLocalVisitRepository({ storage, clock: fixedClock });
    const controller = createVisitController({ persistence: repository, clock: fixedClock });
    render(<App repository={repository} controller={controller} clock={fixedClock} />);

    fireEvent.click(screen.getByRole('button', { name: /दावा/ }));
    fireEvent.change(screen.getByLabelText(claimsText.month), { target: { value: '2026-10' } });
    fireEvent.click(screen.getByRole('button', { name: claimsText.viewMonthVisits }));
    expect(screen.getByLabelText(historyCopy.monthLabel)).toHaveValue('2026-10');

    const nav = screen.getByRole('navigation');
    fireEvent.click(within(nav).getByRole('button', { name: /मुलाक़ातें/ }));
    expect(screen.getByLabelText(historyCopy.monthLabel)).toHaveValue('');
  });
});

describe('6. AnmDashboard verified sort and localized evidence findings', () => {
  it('keeps pending queues oldest-first while sorting verified visits newest-verified-first and localizing findings', async () => {
    let now = Date.parse('2026-11-27T04:00:00.000Z');
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
    const clock = () => new Date(now);
    const repository = createLocalVisitRepository({ storage, clock });
    const controller = createVisitController({ persistence: repository, clock });

    const saveVisit = async (patientId: string, text: string) => {
      const beneficiary = repository.getSnapshot()!.beneficiaries.find((b) => b.id === patientId)!;
      expect(controller.start(beneficiary, 'declined')).toBe(true);
      if (controller.getSnapshot().phase === 'consent_required') {
        expect(controller.consent('declined', controller.getSnapshot().context!)).toBe(true);
      }
      const ctx = controller.getSnapshot().context!;
      await controller.submitTranscript(text, 'sample', ctx);
      expect(controller.continue(ctx)).toBe(true);
      for (let i = 0; i < 3; i += 1) {
        expect(controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
      }
      expect(controller.continue(ctx)).toBe(true);
      expect(controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx)).toBe(true);
      await controller.finalize(ctx);
      expect(controller.getSnapshot().phase).toBe('finalized');
      controller.closeReceipt();
      now += 60_000;
      return repository.getSnapshot()!.savedVisits.at(-1)!;
    };

    const first = await saveVisit('P01', PRIMARY_TRANSCRIPT);
    const second = await saveVisit('P02', `${NORMAL_TRANSCRIPT}। bleeding hone par batana`);
    const thirdPendingNormal = await saveVisit('P03', NORMAL_TRANSCRIPT);
    const fourthPendingFlagged = await saveVisit('P05', PRIMARY_TRANSCRIPT);
    await createSyncRunner({ repository, clock, isOnline: () => true }).run();

    // Verify first earlier, then second later (leaving thirdPendingNormal & fourthPendingFlagged in pending queues)
    now += 60_000;
    expect(repository.verifyVisit({
      visitId: first.id,
      revision: first.revision,
      expectedGeneration: repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(repository.getSnapshot()!.savedVisits.find((v) => v.id === first.id)!),
    }).ok).toBe(true);

    now += 120_000;
    expect(repository.verifyVisit({
      visitId: second.id,
      revision: second.revision,
      expectedGeneration: repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(repository.getSnapshot()!.savedVisits.find((v) => v.id === second.id)!),
    }).ok).toBe(true);

    const view = render(<AnmDashboard repository={repository} snapshot={repository.getSnapshot()!} onReturn={vi.fn()} />);
    const flaggedSection = screen.getByRole('region', { name: /चिह्नित समीक्षा बाकी/ });
    const otherSection = screen.getByRole('region', { name: /अन्य समीक्षा बाकी/ });
    expect(flaggedSection).toHaveTextContent(fourthPendingFlagged.beneficiaryId);
    expect(otherSection).toHaveTextContent(thirdPendingNormal.beneficiaryId);

    const verifiedSection = screen.getByRole('region', { name: /सत्यापित मुलाक़ातें/ });
    const verifiedIds = Array.from(verifiedSection.querySelectorAll('.anm-id')).map((el) => el.textContent);
    // Newest verified (P02) appears before older verified (P01)
    expect(verifiedIds).toEqual(['P02', 'P01']);

    // Open P02 detail to inspect localized evidence findings (conditional bleeding)
    fireEvent.click(within(verifiedSection).getAllByRole('button', { name: 'समीक्षा खोलें' })[0]!);
    fireEvent.click(screen.getByText('दर्ज जानकारी और स्रोत'));
    const evidence = document.querySelector('.anm-evidence')!;
    expect(evidence).toHaveTextContent('खून आना: वर्तमान जानकारी नहीं बताई गई · शर्त के साथ कही गई बात');
    expect(evidence.textContent).not.toContain('not_reported');

    setLang('en');
    view.rerender(<AnmDashboard repository={repository} snapshot={repository.getSnapshot()!} onReturn={vi.fn()} />);
    expect(evidence).toHaveTextContent('Bleeding: Not reported now · Said with a condition');
  });
});
