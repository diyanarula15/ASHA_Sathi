import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { prepareRecordFinalization } from '../../src/domain/process';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { VisitHistory } from '../../src/features/visit-review/VisitHistory';
import { PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import { fixedClock } from '../../src/fixtures/clock';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import { createSimulatedRemoteAdapter, createSyncRunner } from '../../src/services/sync';
import type { PersistedSnapshot } from '../../src/services/persistence/contracts';
import { getVerificationFingerprint } from '../../src/services/persistence/schema';

function setup() {
  const memory = new Map<string, string>();
  const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: vi.fn((key: string, value: string) => memory.set(key, value)) };
  const repository = createLocalVisitRepository({ storage, clock: fixedClock });
  const controller = createVisitController({ persistence: repository, clock: fixedClock });
  return { repository, controller };
}

async function saveOne(repository: ReturnType<typeof setup>['repository'], controller: ReturnType<typeof setup>['controller']) {
  const beneficiary = repository.getSnapshot()!.beneficiaries.find(({ id }) => id === 'P01')!;
  controller.start(beneficiary);
  if (controller.getSnapshot().phase === 'consent_required') controller.consent('declined', controller.getSnapshot().context!);
  const context = controller.getSnapshot().context!;
  await controller.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', context);
  controller.continue(controller.getSnapshot().context!);
  for (let i = 0; i < 3; i += 1) controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
  controller.continue(controller.getSnapshot().context!);
  controller.acknowledge({ identity: true, optional: true, notes: true, record: true }, controller.getSnapshot().context!);
  const prepared = prepareRecordFinalization(controller.getSnapshot().engine!);
  if (!prepared.ok) throw new Error('Could not prepare fixture visit');
  const result = await repository.accept(prepared.candidate);
  if (!result.ok) throw new Error('Could not save fixture visit');
}

const noop = vi.fn();
function renderHistory(snapshot: PersistedSnapshot, detailId: string | null = null, sync = { running: false, error: null as null | 'REMOTE_FAILURE' }) {
  return render(<VisitHistory repositorySnapshot={snapshot} detailId={detailId} onSelect={noop} sync={sync} canSync onRetry={noop} />);
}

describe('Phase 6 visit history', () => {
  it('filters an authoritative saved visit by its visit month and status without writing to the repository', async () => {
    const { repository, controller } = setup();
    await saveOne(repository, controller);
    const before = repository.getSnapshot();
    const writeCount = repository.getSnapshot();
    renderHistory(before!);
    expect(screen.getByRole('combobox', { name: 'मुलाक़ात की स्थिति' })).toHaveValue('all');
    expect(screen.getByLabelText('मुलाक़ात का महीना')).toHaveValue('');
    expect(screen.getByText('सुनीता देवी')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'मुलाक़ात की स्थिति' }), { target: { value: 'verified' } });
    expect(screen.getByText('इस छँटाई में कोई मुलाक़ात नहीं मिली')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'मुलाक़ात की स्थिति' }), { target: { value: 'pendingsync' } });
    expect(screen.getByText('सुनीता देवी')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('मुलाक़ात का महीना'), { target: { value: '2026-12' } });
    expect(screen.getByText('इस छँटाई में कोई मुलाक़ात नहीं मिली')).toBeInTheDocument();
    expect(repository.getSnapshot()).toEqual(before);
    expect(repository.getSnapshot()).toBe(writeCount);
  });

  it('shows queued status accurately despite a global sync error', async () => {
    const { repository, controller } = setup();
    await saveOne(repository, controller);
    const visit = repository.getSnapshot()!.savedVisits[0]!;
    const queued = { ...visit, syncStatus: 'queued' as const };
    renderHistory({ ...repository.getSnapshot()!, savedVisits: [queued] }, null, { running: false, error: 'REMOTE_FAILURE' });
    expect(screen.getByText('डेमो सिंक बाकी है')).toBeInTheDocument();
    expect(document.querySelector('.visit-statuses')?.textContent).not.toContain('सिंक विफल');
  });

  it('shows the current repository record when details are opened and falls back when the selected id is stale', async () => {
    const { repository, controller } = setup();
    await saveOne(repository, controller);
    const first = repository.getSnapshot()!.savedVisits[0]!;
    await createSyncRunner({ repository, remote: createSimulatedRemoteAdapter(repository), clock: fixedClock }).run();
    const latest = repository.getSnapshot()!.savedVisits[0]!;
    const result = repository.verifyVisit({ visitId: latest.id, revision: latest.revision, expectedGeneration: repository.getGeneration(), expectedFingerprint: getVerificationFingerprint(latest) });
    expect(result.ok).toBe(true);
    const verifiedSnapshot = repository.getSnapshot()!;
    const detail = renderHistory(verifiedSnapshot, first.id);
    expect(screen.getByText(/सत्यापन का समय:/)).toBeInTheDocument();
    detail.rerender(<VisitHistory repositorySnapshot={{ ...repository.getSnapshot()!, savedVisits: [] }} detailId={first.id} onSelect={noop} sync={{ running: false, error: null }} canSync onRetry={noop} />);
    expect(screen.getByText('अभी कोई सेव की गई मुलाक़ात नहीं है')).toBeInTheDocument();
    expect(screen.queryByText('2026-11-27T05:00:00.000Z')).not.toBeInTheDocument();
  });
});
