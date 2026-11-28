import { describe, expect, it, vi } from 'vitest';
import { selectMonthlyClaims } from '../../src/domain/claims';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';
import type { ParseResult } from '../../src/domain/engineContracts';
import type { VisitController, VisitControllerDependencies } from '../../src/features/visit-workflow/contracts';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import { createLocalVisitRepository, STORAGE_KEY } from '../../src/services/persistence/localRepository';
import { fixedClock } from '../../src/fixtures/clock';
import { PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';

const ACKNOWLEDGEMENT = { identity: true, record: true, optional: true, notes: true };
const SPEECH_AVAILABLE: SpeechCapabilities = {
  recognition: 'standard', recognitionSupported: true, synthesisSupported: true, hindiVoiceAvailable: true,
};

function createStorage() {
  const values = new Map<string, string>();
  const storage = {
    fail: false,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => {
      if (storage.fail) throw new DOMException('Disk full', 'QuotaExceededError');
      values.set(key, value);
    }),
  };
  return storage;
}

function boot(storage: ReturnType<typeof createStorage>, dependencies: VisitControllerDependencies = {}) {
  const repository = createLocalVisitRepository({ storage, clock: fixedClock });
  const controller = createVisitController({ ...dependencies, clock: fixedClock, persistence: repository });
  const patient = (id: string) => repository.getSnapshot()!.beneficiaries.find((item) => item.id === id)!;
  return { repository, controller, patient };
}

function context(controller: VisitController) {
  return controller.getSnapshot().context!;
}

function engine(controller: VisitController) {
  return controller.getSnapshot().engine!;
}

function confirm(controller: VisitController, response = 'हाँ') {
  expect(controller.confirm({ ...engine(controller).activePrompt!, response })).toBe(true);
}

async function reachReview(harness: ReturnType<typeof boot>) {
  const { controller } = harness;
  expect(controller.start(harness.patient('P01'))).toBe(true);
  expect(controller.consent('declined', context(controller))).toBe(true);
  await controller.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', context(controller));
  expect(controller.continue(context(controller))).toBe(true);
  for (let index = 0; index < 3; index += 1) confirm(controller);
  expect(controller.continue(context(controller))).toBe(true);
  expect(controller.acknowledge(ACKNOWLEDGEMENT, context(controller))).toBe(true);
}

describe('working draft recovery with the production local repository', () => {
  it('restores the same draft ID, versioned corrections, findings and notes and requires reconfirmation', async () => {
    const storage = createStorage();
    const first = boot(storage);
    const { controller } = first;
    expect(controller.start(first.patient('P01'))).toBe(true);
    controller.consent('declined', context(controller));
    const summary = 'BP 130/90, saat mahine, agla checkup ek hafte baad, bleeding hai kya?';
    await controller.submitTranscript(summary, 'typed', context(controller));
    controller.continue(context(controller));
    const oldPrompt = engine(controller).activePrompt!;
    confirm(controller, 'नहीं');
    const correction = engine(controller).activeParseRequest!;
    if (correction.kind !== 'targeted') throw new Error('Expected BP correction request');
    await controller.submitCorrection('120/80', 'keypad', correction.origin);
    for (let index = 0; index < 3; index += 1) confirm(controller);

    const optional = engine(controller).visit.symptoms;
    expect(controller.resolveFinding({
      ...context(controller), field: 'symptoms', fieldVersion: optional.version,
      concept: 'bleeding', resolution: 'absent', source: 'typed', evidence: 'bleeding nahi hai',
    })).toBe(true);
    expect(controller.editNotes('काल्पनिक घर की जानकारी', context(controller))).toBe(true);
    controller.suspend();
    expect(first.repository.getSnapshot()?.workingDraft?.visit.bp.state).toBe('confirmed');
    const cutoff = context(controller);
    const previousVisit = engine(controller).visit;

    const cancelSpeech = vi.fn();
    const reload = boot(storage, { cancelSpeech });
    const resumed = reload.controller;
    expect(resumed.getSnapshot()).toMatchObject({ phase: 'extracted', beneficiary: { id: 'P01' },
      transcriptInput: summary, submittedTranscript: summary, inputMode: 'typed', consent: 'declined' });
    expect(context(resumed).draftId).toBe(cutoff.draftId);
    expect(context(resumed).sessionId).not.toBe(cutoff.sessionId);
    expect(engine(resumed).visit).toMatchObject({
      bp: { ...previousVisit.bp, state: 'needs_confirmation', confirmedAt: null, confirmedVersion: null },
      notes: previousVisit.notes, symptoms: previousVisit.symptoms,
    });
    expect(engine(resumed)).toMatchObject({ confirmationReceipts: {}, acknowledgement: null, activePrompt: null, activeParseRequest: null });
    expect(cancelSpeech).not.toHaveBeenCalled();
    expect(resumed.start(reload.patient('P05'))).toBe(false);
    await resumed.finalize(context(resumed));
    expect(reload.repository.getSnapshot()).toMatchObject({ savedVisits: [], outbox: [], remoteVisits: [] });
    expect(selectMonthlyClaims([engine(resumed).visit], previousVisit.visitDate.slice(0, 7)).totals.recorded).toBe(0);

    resumed.continue(context(resumed));
    expect(resumed.confirm({ ...oldPrompt, response: 'हाँ' })).toBe(false);
    for (let index = 0; index < 3; index += 1) confirm(resumed);
    expect(resumed.continue(context(resumed))).toBe(true);
    expect(resumed.acknowledge(ACKNOWLEDGEMENT, context(resumed))).toBe(true);
    await resumed.finalize(context(resumed));
    expect(resumed.getSnapshot().receipt).toMatchObject({ storage: 'localStorage', visit: { id: cutoff.draftId, status: 'saved' } });
    expect(reload.repository.getSnapshot()?.workingDraft).toBeNull();
  });

  it('preserves recent entry on reload during parsing and ignores a callback after reset', async () => {
    const storage = createStorage();
    let finish!: () => void;
    const parser = {
      full: (...[text, input]: Parameters<typeof parseVisit>) => new Promise<ParseResult>((resolve) => {
        finish = () => resolve(parseVisit(text, input));
      }),
      targeted: parseTargetedField,
    };
    const { controller, patient, repository } = boot(storage, { parser });
    controller.start(patient('P01'));
    controller.consent('declined', context(controller));
    controller.setTranscriptInput(PRIMARY_TRANSCRIPT, context(controller));
    const pending = controller.submitTranscript(PRIMARY_TRANSCRIPT, 'typed', context(controller));
    const reopened = boot(storage).controller;
    expect(reopened.getSnapshot()).toMatchObject({ phase: 'ready', transcriptInput: PRIMARY_TRANSCRIPT });
    expect(engine(reopened).visit.bp.value).toBeNull();
    expect(engine(reopened).activeParseRequest).toBeNull();
    expect(controller.reset()).toBe(true);
    finish();
    await pending;
    expect(controller.getSnapshot().phase).toBe('idle');
    expect(repository.getSnapshot()).toMatchObject({ workingDraft: null, consent: 'unknown', savedVisits: [], outbox: [] });
  });

  it('discards only the unfinished patient and retains a visit committed before its receipt resolves', async () => {
    const storage = createStorage();
    const harness = boot(storage);
    await reachReview(harness);
    const { controller, repository } = harness;
    const id = context(controller).draftId;
    const pending = controller.finalize(context(controller));
    expect(repository.getSnapshot()?.savedVisits.map((visit) => visit.id)).toEqual([id]);
    expect(controller.getSnapshot().phase).toBe('finalizing');
    expect(controller.discard()).toBe(true);
    await pending;
    expect(controller.getSnapshot().receipt).toBeNull();
    expect(boot(storage).repository.getSnapshot()?.savedVisits.map((visit) => visit.id)).toEqual([id]);

    controller.start(harness.patient('P01'));
    expect(context(controller).draftId).not.toBe(id);
    controller.setTranscriptInput('पहली सुनीता का नमूना', context(controller));
    expect(controller.start(harness.patient('P05'))).toBe(false);
    expect(controller.discard()).toBe(true);
    expect(controller.start(harness.patient('P05'))).toBe(true);
    expect(controller.getSnapshot().transcriptInput).toBe('');
    expect(engine(controller).visit.bp.value).toBeNull();
    expect(repository.getSnapshot()).toMatchObject({
      workingDraft: { visit: { beneficiaryId: 'P05' } }, savedVisits: [{ id }], outbox: [{ visitId: id }],
    });
  });

  it('surfaces draft, discard and reset write failures while keeping recoverable state', () => {
    const storage = createStorage();
    const { controller, patient, repository } = boot(storage);
    controller.start(patient('P01'));
    controller.consent('declined', context(controller));
    const id = context(controller).draftId;
    storage.fail = true;
    controller.setTranscriptInput('लिखा हुआ विवरण', context(controller));
    expect(controller.getSnapshot()).toMatchObject({ persistenceError: 'DRAFT_WRITE_FAILED', transcriptInput: 'लिखा हुआ विवरण' });
    expect(repository.getSnapshot()?.workingDraft?.transcriptInput).toBe('');
    expect(controller.discard()).toBe(false);
    expect(controller.getSnapshot()).toMatchObject({ persistenceError: 'DISCARD_FAILED', context: { draftId: id } });
    expect(controller.reset()).toBe(false);
    expect(controller.getSnapshot()).toMatchObject({ persistenceError: 'RESET_FAILED', context: { draftId: id }, transcriptInput: 'लिखा हुआ विवरण' });

    storage.fail = false;
    expect(controller.reset()).toBe(true);
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', persistenceError: null, context: null });
    expect(repository.getSnapshot()?.workingDraft).toBeNull();

    controller.start(patient('P01'));
    controller.consent('declined', context(controller));
    storage.fail = true;
    controller.setTranscriptInput('फिर कोशिश', context(controller));
    storage.fail = false;
    expect(controller.retryPersistence()).toBe(true);
    expect(boot(storage).controller.getSnapshot()).toMatchObject({ transcriptInput: 'फिर कोशिश', persistenceError: null });
  });

  it('keeps the working draft atomic on final write failure and accepts a retry', async () => {
    const storage = createStorage();
    const harness = boot(storage);
    await reachReview(harness);
    const { controller, repository } = harness;
    const before = storage.getItem(STORAGE_KEY);
    storage.fail = true;
    await controller.finalize(context(controller));
    expect(controller.getSnapshot()).toMatchObject({ phase: 'review', error: 'REPOSITORY_FAILED', receipt: null });
    expect(storage.getItem(STORAGE_KEY)).toBe(before);
    expect(repository.getSnapshot()).toMatchObject({ savedVisits: [], outbox: [], remoteVisits: [] });
    expect(boot(storage).controller.getSnapshot().context?.draftId).toBe(context(controller).draftId);

    storage.fail = false;
    await controller.finalize(context(controller));
    expect(controller.getSnapshot().receipt).toMatchObject({ storage: 'localStorage', visit: { status: 'saved', syncStatus: 'queued' } });
    expect(repository.getSnapshot()).toMatchObject({ workingDraft: null, savedVisits: [expect.any(Object)], outbox: [expect.any(Object)] });
  });

  it.each(['before commit', 'before receipt'] as const)('reset %s leaves seed state and suppresses late success', async (timing) => {
    const storage = createStorage();
    const harness = boot(storage);
    await reachReview(harness);
    const { controller, repository } = harness;
    const unsubscribe = timing === 'before commit' ? controller.subscribe(() => {
      if (controller.getSnapshot().phase === 'finalizing') expect(controller.reset()).toBe(true);
    }) : null;
    const pending = controller.finalize(context(controller));
    if (timing === 'before receipt') {
      expect(repository.getSnapshot()?.savedVisits).toHaveLength(1);
      expect(controller.reset()).toBe(true);
    }
    await pending;
    unsubscribe?.();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', receipt: null, context: null });
    const reopened = boot(storage).repository.getSnapshot()!;
    expect(reopened).toMatchObject({ workingDraft: null, consent: 'unknown', savedVisits: [], outbox: [], remoteVisits: [] });
    expect(reopened.beneficiaries).toHaveLength(8);
  });

  it('reloads a recording draft with no speech and persists revocation while keeping manual capture', () => {
    const storage = createStorage();
    const recognizer = { start: vi.fn(() => true), stop: vi.fn(), cancel: vi.fn(), isActive: () => false };
    const synthesis = { speak: vi.fn(async () => undefined), cancel: vi.fn(), getVoices: () => [] };
    const attachVoice = (controller: VisitController) => createVoiceCapture({
      controller, recognizer, synthesis, capabilities: () => SPEECH_AVAILABLE, isOnline: () => true,
    });
    const { controller, patient } = boot(storage);
    const activeVoice = attachVoice(controller);
    controller.start(patient('P01'));
    expect(controller.consent('granted', context(controller))).toBe(true);
    expect(activeVoice.start({ kind: 'visit_summary' })).toBe(true);
    expect(recognizer.start).toHaveBeenCalledTimes(1);

    const reopened = boot(storage, { cancelSpeech: recognizer.cancel });
    const resumed = reopened.controller;
    const voice = attachVoice(resumed);
    expect(resumed.getSnapshot()).toMatchObject({ phase: 'consent_required', consent: 'unknown' });
    expect(voice.getState()).toMatchObject({ recording: null, listening: null, recoveredText: null });
    expect(recognizer.start).toHaveBeenCalledTimes(1);
    expect(synthesis.speak).not.toHaveBeenCalled();

    storage.fail = true;
    expect(resumed.revokeConsent()).toBe(false);
    expect(recognizer.cancel).toHaveBeenCalled();
    expect(voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(resumed.getSnapshot()).toMatchObject({ consent: 'unknown', persistenceError: 'CONSENT_WRITE_FAILED' });
    storage.fail = false;
    expect(resumed.retryPersistence()).toBe(true);
    const reloadedAfterRevocation = boot(storage).controller;
    expect(reloadedAfterRevocation.getSnapshot().consent).toBe('unknown');
    expect(attachVoice(reloadedAfterRevocation).start({ kind: 'visit_summary' })).toBe(false);
    expect(reloadedAfterRevocation.consent('declined', context(reloadedAfterRevocation))).toBe(true);
    expect(reloadedAfterRevocation.setTranscriptInput('मैनुअल विवरण', context(reloadedAfterRevocation))).toBe(true);
  });
});
