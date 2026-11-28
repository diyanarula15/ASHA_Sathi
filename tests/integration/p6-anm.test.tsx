import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  acknowledgeFinalReview, beginConfirmation, initializeEngine, respondToConfirmation, validateForFinalization,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { processTranscript } from '../../src/domain/process';
import type { Visit } from '../../src/domain/types';
import { fixedClock } from '../../src/fixtures/clock';
import { NORMAL_TRANSCRIPT, PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import { AnmDashboard } from '../../src/features/anm/AnmDashboard';
import type { LocalVisitRepository, PersistedSnapshot } from '../../src/services/persistence/contracts';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import { getVerificationFingerprint } from '../../src/services/persistence/schema';
import { createSyncRunner } from '../../src/services/sync';

function boot() {
  const data = new Map<string, string>();
  let failWrites = false;
  let now = new Date('2026-11-27T04:30:00.000Z');
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (failWrites) throw new Error('Synthetic quota failure');
      data.set(key, value);
    },
  };
  const repository = createLocalVisitRepository({ storage, clock: () => new Date(now) });
  return {
    repository,
    failWrites: (value: boolean) => { failWrites = value; },
    setNow: (value: string) => { now = new Date(value); },
  };
}

async function save(repository: LocalVisitRepository, id: string, patientId: string, transcript: string): Promise<Visit> {
  const beneficiary = repository.getSnapshot()!.beneficiaries.find((patient) => patient.id === patientId)!;
  const draft = createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => id });
  let state = processTranscript(initializeEngine(draft, `session-${id}`), transcript, 'sample').state;
  for (const field of REQUIRED_FIELD_ORDER) {
    state = beginConfirmation(state, field);
    state = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, fixedClock).state;
  }
  state = acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, fixedClock);
  const finalization = validateForFinalization(state);
  if (!finalization.ok) throw new Error(`Fixture candidate invalid: ${finalization.reasons.map(({ code }) => code).join(', ')}`);
  const workingVisit: Visit = {
    ...finalization.candidate.visit, status: 'working', savedAt: null, ruleVersion: '', flags: [],
    syncStatus: 'not_queued', verificationStatus: 'not_submitted', syncedAt: null, verifiedAt: null, verifiedRevision: null,
  };
  const draftResult = repository.saveDraft({
    visit: workingVisit, transcriptInput: transcript, submittedTranscript: transcript, inputMode: 'sample', step: 'review',
    updatedAt: fixedClock().toISOString(),
  });
  if (!draftResult.ok) throw new Error(`Fixture draft failed: ${draftResult.code}`);
  const result = await repository.accept(finalization.candidate);
  if (!result.ok) throw new Error(`Fixture save failed: ${result.code}`);
  return result.receipt.visit;
}

async function synchronize(repository: LocalVisitRepository) {
  repository.updatePreferences({ simulatedOffline: false });
  const runner = createSyncRunner({ repository, clock: () => new Date('2026-11-27T04:35:00.000Z'), isOnline: () => true });
  await runner.run();
}

function dashboard(repository: LocalVisitRepository, snapshot: PersistedSnapshot, onReturn = vi.fn()) {
  const view = render(<AnmDashboard repository={repository} snapshot={snapshot} onReturn={onReturn} />);
  return { ...view, onReturn };
}

describe('Phase 6 ANM review dashboard', () => {
  it('keeps offline saved visits out of the queue and shows synced remote records with flagged-first grouping', async () => {
    const { repository } = boot();
    await save(repository, 'z-flagged', 'P01', PRIMARY_TRANSCRIPT);
    await save(repository, 'a-normal', 'P02', NORMAL_TRANSCRIPT);

    const ui = dashboard(repository, repository.getSnapshot()!);
    expect(screen.getByText('अभी समीक्षा के लिए कोई मुलाक़ात नहीं है।')).toBeInTheDocument();
    expect(screen.queryByText('सुनीता देवी')).not.toBeInTheDocument();

    await synchronize(repository);
    ui.rerender(<AnmDashboard repository={repository} snapshot={repository.getSnapshot()!} onReturn={ui.onReturn} />);
    const flaggedSection = screen.getByRole('region', { name: /चिह्नित समीक्षा बाकी/ });
    const otherSection = screen.getByRole('region', { name: /अन्य समीक्षा बाकी/ });
    expect(within(flaggedSection).getByText('P01')).toBeInTheDocument();
    expect(within(otherSection).getByText('P02')).toBeInTheDocument();
    expect(screen.getAllByText(/समीक्षा खोलें/)).toHaveLength(2);
    expect(repository.getSnapshot()?.remoteVisits).toHaveLength(2);
  });

  it('opens the exact remote detail, confirms identity/evidence, then verifies through the repository once', async () => {
    const { repository, setNow } = boot();
    const original = await save(repository, 'detail-visit', 'P01', PRIMARY_TRANSCRIPT);
    await synchronize(repository);
    setNow('2026-11-27T04:40:00.000Z');
    const pendingSnapshot = repository.getSnapshot()!;
    const ui = dashboard(repository, pendingSnapshot);

    fireEvent.click(screen.getByRole('button', { name: 'समीक्षा खोलें' }));
    expect(screen.getByRole('heading', { name: 'मुलाक़ात की समीक्षा' })).toBeInTheDocument();
    expect(screen.getByText(/पति: रमेश/)).toBeInTheDocument();
    expect(screen.getByText(/घर संख्या: 12/)).toBeInTheDocument();
    expect(screen.getByText('130 / 90')).toBeInTheDocument();
    expect(screen.getByText('ANM की समीक्षा के लिए चिह्नित')).toBeInTheDocument();
    expect(screen.getByText('यह दर्ज जानकारी की समीक्षा है, चिकित्सकीय निदान नहीं।')).toBeInTheDocument();
    fireEvent.click(screen.getByText('दर्ज जानकारी और स्रोत'));
    expect(screen.getByText('BP_REVIEW')).toBeInTheDocument();
    expect(screen.getAllByText(PRIMARY_TRANSCRIPT)).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'सत्यापित करें' }));
    expect(screen.getByRole('status')).toHaveTextContent('दर्ज जानकारी सत्यापित हो गई।');
    const verified = repository.getSnapshot()!;
    expect(verified.savedVisits[0]).toMatchObject({ verificationStatus: 'verified', verifiedRevision: 1 });
    expect(verified.remoteVisits[0]).toMatchObject({ verificationStatus: 'verified', verifiedRevision: 1 });
    expect(verified.savedVisits[0]?.flags).toEqual(original.flags);
    expect(verified.remoteVisits[0]?.bp).toEqual(original.bp);
    expect(getVerificationFingerprint(verified.remoteVisits[0]!)).toBe(getVerificationFingerprint(pendingSnapshot.remoteVisits[0]!));

    ui.rerender(<AnmDashboard repository={repository} snapshot={verified} onReturn={ui.onReturn} />);
    expect(screen.getByText(/सत्यापित ·/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'सत्यापित करें' })).not.toBeInTheDocument();
  });

  it('uses captured detail context and reports retry after an atomic verification storage failure', async () => {
    const { repository, failWrites, setNow } = boot();
    await save(repository, 'retry-visit', 'P01', PRIMARY_TRANSCRIPT);
    await synchronize(repository);
    setNow('2026-11-27T04:40:00.000Z');
    const pending = repository.getSnapshot()!;
    dashboard(repository, pending);
    fireEvent.click(screen.getByRole('button', { name: 'समीक्षा खोलें' }));

    failWrites(true);
    fireEvent.click(screen.getByRole('button', { name: 'सत्यापित करें' }));
    expect(screen.getByRole('status')).toHaveTextContent('सत्यापन सेव नहीं हो पाया। फिर कोशिश करें।');
    expect(repository.getSnapshot()?.savedVisits[0]?.verificationStatus).toBe('pending');
    expect(repository.getSnapshot()?.remoteVisits[0]?.verificationStatus).toBe('pending');

    failWrites(false);
    fireEvent.click(screen.getByRole('button', { name: 'फिर सत्यापित करें' }));
    expect(repository.getSnapshot()?.savedVisits[0]?.verificationStatus).toBe('verified');
    expect(repository.getSnapshot()?.remoteVisits[0]?.verificationStatus).toBe('verified');
  });

  it('invalidates an open detail when repository generation changes', async () => {
    const { repository } = boot();
    await save(repository, 'stale-visit', 'P01', PRIMARY_TRANSCRIPT);
    await synchronize(repository);
    const ui = dashboard(repository, repository.getSnapshot()!);
    fireEvent.click(screen.getByRole('button', { name: 'समीक्षा खोलें' }));
    expect(screen.getByRole('heading', { name: 'मुलाक़ात की समीक्षा' })).toBeInTheDocument();
    repository.reset();
    ui.rerender(<AnmDashboard repository={repository} snapshot={repository.getSnapshot()!} onReturn={ui.onReturn} />);
    expect(screen.queryByRole('heading', { name: 'मुलाक़ात की समीक्षा' })).not.toBeInTheDocument();
    expect(screen.getByText('अभी समीक्षा के लिए कोई मुलाक़ात नहीं है।')).toBeInTheDocument();
  });
});
