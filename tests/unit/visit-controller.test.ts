import { describe, expect, it, vi } from 'vitest';
import { createInMemoryVisitRepository } from '../../src/services/persistence/sessionRepository';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type {
  TemporaryVisitRepository, VisitController, VisitControllerDependencies, VisitParserPort,
  VisitSessionContext,
} from '../../src/features/visit-workflow/contracts';
import type { ConfirmationEvent, OptionalFindingResolutionRequest } from '../../src/domain/confirmation';
import type { TargetedParseOrigin } from '../../src/domain/engineContracts';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';
import type { Beneficiary, Field } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { INVALID_TRANSCRIPT, PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';

const beneficiaries = createBeneficiaries(fixedClock);
const ben = (id: string): Beneficiary => beneficiaries.find((b) => b.id === id)!;

function counterIds() {
  let n = 0;
  return () => `id-${++n}`;
}

/**
 * Parser port over the real parser. While `hold` is true each result is queued instead of
 * resolved; `release()` delivers the oldest queued result (FIFO).
 */
function gatedParser() {
  const queue: Array<() => void> = [];
  const gate = { hold: false, release: () => queue.shift()!(), held: () => queue.length };
  const deliver = <T>(result: T): Promise<T> => {
    if (!gate.hold) return Promise.resolve(result);
    return new Promise<T>((resolve) => { queue.push(() => resolve(result)); });
  };
  const port: VisitParserPort = {
    full(text, context) { return deliver(parseVisit(text, context)); },
    targeted(field, text, context) { return deliver(parseTargetedField(field, text, context)); },
  };
  return { port, gate };
}

function makeController(overrides: Partial<VisitControllerDependencies> = {}) {
  const repository: TemporaryVisitRepository = overrides.repository ?? createInMemoryVisitRepository({ clock: fixedClock });
  const cancelSpeech = vi.fn();
  const controller: VisitController = createVisitController({
    clock: fixedClock, createId: counterIds(), cancelSpeech, ...overrides, repository,
  });
  return { c: controller, repository, cancelSpeech };
}

type Harness = ReturnType<typeof makeController>;

const ctxOf = (c: VisitController): VisitSessionContext => c.getSnapshot().context!;
const engineOf = (c: VisitController) => c.getSnapshot().engine!;
const originOf = (c: VisitController) => engineOf(c).activeParseRequest!.origin as TargetedParseOrigin;

function answer(c: VisitController, response: 'haan' | 'nahin') {
  const prompt = engineOf(c).activePrompt!;
  const event: ConfirmationEvent = { ...prompt, response };
  return c.confirm(event);
}

const ACK = { identity: true, record: true, optional: true, notes: true };

/** Starts a granted visit for P01 and runs the sample transcript to the extracted phase. */
async function extractedSample(h: Harness, id = 'P01') {
  h.c.start(ben(id), 'granted');
  await h.c.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', ctxOf(h.c));
  return h.c;
}

/** Confirms bp, months and follow-up from the extracted sample, then continues to final review. */
async function completeToReview(h: Harness) {
  await extractedSample(h);
  h.c.continue(ctxOf(h.c));
  answer(h.c, 'haan');
  answer(h.c, 'haan');
  answer(h.c, 'haan');
  h.c.continue(ctxOf(h.c));
  return h.c;
}

/** Full happy path: sample through finalization. */
async function finalizedSample(h: Harness) {
  await completeToReview(h);
  h.c.acknowledge(ACK, ctxOf(h.c));
  await h.c.finalize(ctxOf(h.c));
  return h.c;
}

function otherFields(c: VisitController) {
  const s = c.getSnapshot();
  const v = s.engine!.visit;
  return {
    monthsPregnant: v.monthsPregnant,
    followUpDate: v.followUpDate,
    symptoms: v.symptoms,
    medicinesGiven: v.medicinesGiven,
    receipts: s.engine!.confirmationReceipts,
  };
}

describe('visit controller: stale parse results are never applied', () => {
  it('1. a full parse pending while BP was edited cannot overwrite BP or any other field', async () => {
    const { port, gate } = gatedParser();
    const h = makeController({ parser: port });
    await extractedSample(h);
    h.c.continue(ctxOf(h.c));
    answer(h.c, 'haan'); // bp confirmed
    answer(h.c, 'haan'); // months confirmed
    h.c.returnToCapture(ctxOf(h.c));

    gate.hold = true;
    const pending = h.c.submitTranscript('BP 130/90, saat mahine', 'typed', ctxOf(h.c));
    expect(gate.held()).toBe(1);

    const edited: Field<{ systolic: number; diastolic: number }> = {
      value: { systolic: 120, diastolic: 80 }, state: 'needs_confirmation', source: 'typed',
      evidence: ['BP 120 by 80'], version: 0, confirmedVersion: null, confirmedAt: null,
    };
    expect(h.c.editCandidate('bp', edited, ctxOf(h.c))).toBe(true);
    expect(engineOf(h.c).visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });

    const beforeOthers = otherFields(h.c);
    const beforeBp = engineOf(h.c).visit.bp;
    gate.release();
    await pending;

    expect(engineOf(h.c).visit.bp).toEqual(beforeBp);
    expect(engineOf(h.c).visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });
    expect(otherFields(h.c)).toEqual(beforeOthers);
    expect(h.c.getSnapshot().phase).toBe('confirming');
    expect(engineOf(h.c).visit.transcript).not.toContain('BP 130/90');
  });

  it('2a. a result pending across discard and a new P05 start is dropped; P05 stays empty', async () => {
    const { port, gate } = gatedParser();
    const h = makeController({ parser: port });
    h.c.start(ben('P01'), 'granted');
    gate.hold = true;
    const pending = h.c.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', ctxOf(h.c));
    h.c.discard();
    h.c.start(ben('P05'), 'granted');
    const p05 = h.c.getSnapshot();

    gate.release();
    await pending;

    expect(h.c.getSnapshot()).toBe(p05);
    expect(p05.beneficiary?.id).toBe('P05');
    expect(engineOf(h.c).visit.beneficiaryId).toBe('P05');
    expect(engineOf(h.c).visit.bp.value).toBeNull();
    expect(engineOf(h.c).visit.monthsPregnant.value).toBeNull();
    expect(p05.transcriptInput).toBe('');
    expect(p05.submittedTranscript).toBe('');
  });

  it('2b. a result pending across returnToCapture is dropped', async () => {
    const { port, gate } = gatedParser();
    const h = makeController({ parser: port });
    h.c.start(ben('P01'), 'granted');
    gate.hold = true;
    const pending = h.c.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', ctxOf(h.c));
    expect(h.c.returnToCapture(ctxOf(h.c))).toBe(true);
    const before = h.c.getSnapshot();

    gate.release();
    await pending;

    expect(h.c.getSnapshot()).toBe(before);
    expect(h.c.getSnapshot().phase).toBe('ready');
    expect(engineOf(h.c).visit.bp.value).toBeNull();
  });

  it('2c. a result pending across suspend is dropped', async () => {
    const { port, gate } = gatedParser();
    const h = makeController({ parser: port });
    h.c.start(ben('P01'), 'granted');
    gate.hold = true;
    const pending = h.c.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', ctxOf(h.c));
    h.c.suspend();
    const before = h.c.getSnapshot();
    expect(before.phase).toBe('ready');

    gate.release();
    await pending;

    expect(h.c.getSnapshot()).toBe(before);
    expect(engineOf(h.c).visit.bp.value).toBeNull();
  });

  it('2d. a result pending across reset is dropped and the repository stays empty', async () => {
    const { port, gate } = gatedParser();
    const h = makeController({ parser: port });
    h.c.start(ben('P01'), 'granted');
    gate.hold = true;
    const pending = h.c.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', ctxOf(h.c));
    h.c.reset();
    const before = h.c.getSnapshot();
    expect(before.phase).toBe('idle');

    gate.release();
    await pending;

    expect(h.c.getSnapshot()).toBe(before);
    expect(h.repository.count()).toBe(0);
  });

  it('2e. a superseded earlier submit is dropped; only the newest submit applies', async () => {
    const { port, gate } = gatedParser();
    const h = makeController({ parser: port });
    h.c.start(ben('P01'), 'granted');
    gate.hold = true;
    const first = h.c.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', ctxOf(h.c));
    const second = h.c.submitTranscript('BP 120 by 80, saat mahine', 'typed', ctxOf(h.c));
    expect(gate.held()).toBe(2);

    gate.release(); // first, superseded
    await first;
    expect(h.c.getSnapshot().phase).toBe('processing');
    expect(engineOf(h.c).visit.bp.value).toBeNull();

    gate.release(); // second, current
    await second;
    expect(h.c.getSnapshot().phase).toBe('extracted');
    expect(engineOf(h.c).visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });
    expect(engineOf(h.c).visit.transcript).toBe('BP 120 by 80, saat mahine');
  });

  it('2f. a targeted correction pending after its field was edited is dropped', async () => {
    const { port, gate } = gatedParser();
    const h = makeController({ parser: port });
    await extractedSample(h);
    h.c.continue(ctxOf(h.c));
    expect(answer(h.c, 'nahin')).toBe(true); // rejected -> correcting
    expect(h.c.getSnapshot().phase).toBe('correcting');

    gate.hold = true;
    const pending = h.c.submitCorrection('130/90', 'keypad', originOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('processing');
    expect(h.c.editField('bp', ctxOf(h.c))).toBe(true);
    const before = h.c.getSnapshot();

    gate.release();
    await pending;

    expect(h.c.getSnapshot()).toBe(before);
    expect(h.c.getSnapshot().phase).toBe('correcting');
    expect(engineOf(h.c).visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
  });
});

describe('visit controller: transition table (docs/02_APP_FLOW.md section 3)', () => {
  it('start without a consent decision goes to consent_required; granted or declined goes to ready', () => {
    const unknown = makeController();
    expect(unknown.c.start(ben('P01'))).toBe(true);
    expect(unknown.c.getSnapshot().phase).toBe('consent_required');
    expect(unknown.c.consent('granted', ctxOf(unknown.c))).toBe(true);
    expect(unknown.c.getSnapshot().phase).toBe('ready');

    const declined = makeController();
    declined.c.start(ben('P01'));
    expect(declined.c.consent('declined', ctxOf(declined.c))).toBe(true);
    expect(declined.c.getSnapshot().phase).toBe('ready');
    expect(declined.c.getSnapshot().consent).toBe('declined');
  });

  it('sample transcript extracts all four candidates, none confirmed', async () => {
    const h = makeController();
    await extractedSample(h);
    const s = h.c.getSnapshot();
    const v = engineOf(h.c).visit;
    expect(s.phase).toBe('extracted');
    expect(v.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(v.monthsPregnant.value).toBe(7);
    expect(v.followUpDate.value).toBe('2026-12-04');
    expect(v.symptoms.value).toContain('swelling');
    expect(v.medicinesGiven.value).toContain('IFA');
    for (const field of ['bp', 'monthsPregnant', 'followUpDate'] as const) {
      expect(v[field].state).toBe('needs_confirmation');
      expect(v[field].confirmedVersion).toBeNull();
    }
    expect(engineOf(h.c).confirmationReceipts).toEqual({});
  });

  it('continue then confirm walks bp -> monthsPregnant -> followUpDate in order', async () => {
    const h = makeController();
    await extractedSample(h);
    expect(h.c.continue(ctxOf(h.c))).toBe(true);
    expect(h.c.getSnapshot().phase).toBe('confirming');
    expect(engineOf(h.c).activePrompt!.field).toBe('bp');
    answer(h.c, 'haan');
    expect(h.c.getSnapshot().phase).toBe('confirming');
    expect(engineOf(h.c).activePrompt!.field).toBe('monthsPregnant');
    answer(h.c, 'haan');
    expect(engineOf(h.c).activePrompt!.field).toBe('followUpDate');
    expect(engineOf(h.c).activePrompt!.version).toBe(engineOf(h.c).visit.followUpDate.version);
    answer(h.c, 'haan');
    expect(h.c.getSnapshot().phase).toBe('reviewing_optional');
  });

  it('empty input is an EMPTY_INPUT error and keeps the typed input', async () => {
    const h = makeController();
    h.c.start(ben('P01'), 'granted');
    expect(h.c.setTranscriptInput('   ', ctxOf(h.c))).toBe(true);
    await h.c.submitTranscript('   ', 'typed', ctxOf(h.c));
    const s = h.c.getSnapshot();
    expect(s.phase).toBe('error');
    expect(s.error).toBe('EMPTY_INPUT');
    expect(s.transcriptInput).toBe('   ');
  });

  it('unrecognised text is NO_INFORMATION', async () => {
    const h = makeController();
    h.c.start(ben('P01'), 'granted');
    await h.c.submitTranscript('aaj mausam achha hai', 'typed', ctxOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('error');
    expect(h.c.getSnapshot().error).toBe('NO_INFORMATION');
  });

  it('invalid actions in the wrong phase return false and leave the snapshot untouched', () => {
    const h = makeController();
    const idle = h.c.getSnapshot();
    expect(h.c.setTranscriptInput('x', { draftId: 'a', beneficiaryId: 'b', sessionId: 'c' })).toBe(false);
    expect(h.c.continue({ draftId: 'a', beneficiaryId: 'b', sessionId: 'c' })).toBe(false);
    expect(h.c.getSnapshot()).toBe(idle);

    h.c.start(ben('P01'), 'granted');
    const ready = h.c.getSnapshot();
    const fake: ConfirmationEvent = {
      draftId: 'x', beneficiaryId: 'x', sessionId: 'x', promptId: 'x', field: 'bp', version: 1, valueKey: 'x', response: 'haan',
    };
    const finding: OptionalFindingResolutionRequest = {
      draftId: 'x', beneficiaryId: 'x', sessionId: 'x', field: 'symptoms', fieldVersion: 1,
      concept: 'swelling', resolution: 'present', source: 'typed', evidence: 'x',
    };
    expect(h.c.confirm(fake)).toBe(false);
    expect(h.c.continue(ctxOf(h.c))).toBe(false);
    expect(h.c.acknowledge(ACK, ctxOf(h.c))).toBe(false);
    expect(h.c.useManualControl(ctxOf(h.c))).toBe(false);
    expect(h.c.editNotes('n', ctxOf(h.c))).toBe(false);
    expect(h.c.resolveFinding(finding)).toBe(false);
    expect(h.c.consent('granted', ctxOf(h.c))).toBe(false);
    expect(h.c.closeReceipt()).toBe(false);
    expect(h.c.getSnapshot()).toBe(ready);
  });
});

describe('visit controller: missing and ambiguous fields', () => {
  it('missing months and follow-up are asked one at a time, each answer goes to confirming', async () => {
    const h = makeController();
    h.c.start(ben('P01'), 'granted');
    await h.c.submitTranscript('BP 150 by 100, sir dard.', 'typed', ctxOf(h.c));
    h.c.continue(ctxOf(h.c));
    expect(engineOf(h.c).activePrompt!.field).toBe('bp');
    answer(h.c, 'haan');

    expect(h.c.getSnapshot().phase).toBe('asking_missing');
    expect(h.c.getSnapshot().editingField).toBe('monthsPregnant');
    await h.c.submitCorrection('saat mahine', 'typed', originOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('confirming');
    expect(h.c.getSnapshot().editingField).toBeNull();
    expect(engineOf(h.c).activePrompt!.field).toBe('monthsPregnant');
    answer(h.c, 'haan');

    expect(h.c.getSnapshot().phase).toBe('asking_missing');
    expect(h.c.getSnapshot().editingField).toBe('followUpDate');
    await h.c.submitCorrection('ek hafte baad', 'typed', originOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('confirming');
    expect(engineOf(h.c).activePrompt!.field).toBe('followUpDate');
    answer(h.c, 'haan');
    expect(h.c.getSnapshot().phase).toBe('reviewing_optional');
  });

  it('ambiguous BP is asked, never auto-chosen', async () => {
    const h = makeController();
    h.c.start(ben('P01'), 'granted');
    await h.c.submitTranscript('BP 130/90 aur BP 150/100', 'typed', ctxOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('extracted');
    h.c.continue(ctxOf(h.c));
    const s = h.c.getSnapshot();
    expect(s.phase).toBe('asking_missing');
    expect(s.editingField).toBe('bp');
    expect(engineOf(h.c).visit.bp.state).toBe('ambiguous');
    expect(engineOf(h.c).activePrompt).toBeNull();
    expect(engineOf(h.c).confirmationReceipts.bp).toBeUndefined();
  });

  it('invalid BP needs correction; two failed corrections reach manual entry; keypad returns to confirming unconfirmed', async () => {
    const h = makeController();
    h.c.start(ben('P01'), 'granted');
    await h.c.submitTranscript('BP 13 by 90, saat mahine, ek hafte baad', 'typed', ctxOf(h.c));
    h.c.continue(ctxOf(h.c));
    answer(h.c, 'haan'); // months
    answer(h.c, 'haan'); // follow-up
    expect(h.c.getSnapshot().editingField).toBe('bp');
    expect(h.c.getSnapshot().phase).toBe('asking_missing');

    await h.c.submitCorrection(INVALID_TRANSCRIPT, 'typed', originOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('correcting');
    expect(h.c.getSnapshot().error).toBe('INVALID_CORRECTION');
    expect(h.c.getSnapshot().correctionAttempts.bp).toBe(1);

    await h.c.finalize(ctxOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('correcting');
    expect(h.c.getSnapshot().error).toBe('FINALIZATION_BLOCKED');
    expect(h.repository.count()).toBe(0);

    await h.c.submitCorrection('BP 13 by 90', 'typed', originOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('manual_field_entry');
    expect(h.c.getSnapshot().correctionAttempts.bp).toBe(2);

    await h.c.submitCorrection('130/90', 'keypad', originOf(h.c));
    const s = h.c.getSnapshot();
    expect(s.phase).toBe('confirming');
    expect(s.error).toBeNull();
    expect(engineOf(h.c).activePrompt!.field).toBe('bp');
    expect(engineOf(h.c).visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(engineOf(h.c).visit.bp.confirmedVersion).toBeNull();
    expect(engineOf(h.c).confirmationReceipts.bp).toBeUndefined();
  });
});

describe('visit controller: FR-09 read-back retry policy', () => {
  it('a rejected read-back opens correction; a second rejection of the same field goes to manual entry', async () => {
    const h = makeController();
    await extractedSample(h);
    h.c.continue(ctxOf(h.c));
    expect(engineOf(h.c).activePrompt!.field).toBe('bp');

    answer(h.c, 'nahin');
    expect(h.c.getSnapshot().phase).toBe('correcting');
    expect(h.c.getSnapshot().rejectedConfirmation).toBe(true);

    await h.c.submitCorrection('120 by 80', 'keypad', originOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('confirming');
    expect(engineOf(h.c).activePrompt!.field).toBe('bp');

    answer(h.c, 'nahin');
    expect(h.c.getSnapshot().phase).not.toBe('correcting');
    expect(h.c.getSnapshot().phase).toBe('manual_field_entry');
    expect(h.c.getSnapshot().correctionAttempts.bp).toBe(2);
  });
});

describe('visit controller: journey D, edit after review', () => {
  it('editing BP in review clears the acknowledgement and BP review flag returns after reconfirmation', async () => {
    const h = makeController();
    await completeToReview(h);
    expect(h.c.getSnapshot().phase).toBe('review');
    expect(h.c.acknowledge(ACK, ctxOf(h.c))).toBe(true);
    expect(h.c.getSnapshot().eligibility.eligible).toBe(true);
    expect(h.c.getSnapshot().review!.flags.map((f) => f.code)).toContain('BP_REVIEW');

    expect(h.c.editField('bp', ctxOf(h.c))).toBe(true);
    expect(h.c.getSnapshot().phase).toBe('correcting');
    await h.c.submitCorrection('120/80', 'keypad', originOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('confirming');
    expect(engineOf(h.c).acknowledgement).toBeNull();
    expect(h.c.getSnapshot().eligibility.eligible).toBe(false);

    answer(h.c, 'haan');
    expect(h.c.getSnapshot().phase).toBe('reviewing_optional');
    h.c.continue(ctxOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('review');
    expect(h.c.getSnapshot().eligibility.eligible).toBe(false);
    expect(h.c.getSnapshot().review!.flags.map((f) => f.code)).not.toContain('BP_REVIEW');
    expect(h.c.acknowledge(ACK, ctxOf(h.c))).toBe(true);
    expect(h.c.getSnapshot().eligibility.eligible).toBe(true);
  });
});

describe('visit controller: finalization', () => {
  it('direct finalize before confirmations keeps the phase, reports FINALIZATION_BLOCKED and saves nothing', async () => {
    const h = makeController();
    await extractedSample(h);
    await h.c.finalize(ctxOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('extracted');
    expect(h.c.getSnapshot().error).toBe('FINALIZATION_BLOCKED');
    expect(h.repository.count()).toBe(0);
  });

  it('happy path stores a working in-memory receipt with BP review flag', async () => {
    const h = makeController();
    await finalizedSample(h);
    const s = h.c.getSnapshot();
    expect(s.phase).toBe('finalized');
    expect(s.error).toBeNull();
    expect(s.receipt).not.toBeNull();
    expect(s.receipt!.storage).toBe('memory');
    expect(s.receipt!.visit.status).toBe('working');
    expect(s.receipt!.visit.savedAt).toBeNull();
    expect(s.receipt!.visit.syncStatus).toBe('not_queued');
    expect(s.receipt!.visit.verificationStatus).toBe('not_submitted');
    expect(s.receipt!.visit.flags.map((f) => f.code)).toContain('BP_REVIEW');
    expect(h.repository.count()).toBe(1);
  });

  it('two finalize calls without awaiting store exactly one record', async () => {
    const h = makeController();
    await completeToReview(h);
    h.c.acknowledge(ACK, ctxOf(h.c));
    const first = h.c.finalize(ctxOf(h.c));
    const second = h.c.finalize(ctxOf(h.c));
    await Promise.all([first, second]);
    expect(h.repository.count()).toBe(1);
    expect(h.c.getSnapshot().phase).toBe('finalized');
  });

  it('a repository that returns ok:false stays on review with REPOSITORY_FAILED and no receipt', async () => {
    const repository: TemporaryVisitRepository = {
      accept: async () => ({ ok: false, code: 'STORAGE_DOWN' }),
      get: () => null, count: () => 0, clear: () => {}, discard: () => {},
    };
    const h = makeController({ repository });
    await completeToReview(h);
    h.c.acknowledge(ACK, ctxOf(h.c));
    await h.c.finalize(ctxOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('review');
    expect(h.c.getSnapshot().error).toBe('REPOSITORY_FAILED');
    expect(h.c.getSnapshot().receipt).toBeNull();
  });

  it('a repository that rejects stays on review with REPOSITORY_FAILED and no receipt', async () => {
    const repository: TemporaryVisitRepository = {
      accept: async () => { throw new Error('disk full'); },
      get: () => null, count: () => 0, clear: () => {}, discard: () => {},
    };
    const h = makeController({ repository });
    await completeToReview(h);
    h.c.acknowledge(ACK, ctxOf(h.c));
    await h.c.finalize(ctxOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('review');
    expect(h.c.getSnapshot().error).toBe('REPOSITORY_FAILED');
    expect(h.c.getSnapshot().receipt).toBeNull();
  });

  it('closeReceipt returns to idle and the next start creates a new draft id', async () => {
    const h = makeController();
    await finalizedSample(h);
    const firstDraftId = ctxOf(h.c).draftId;
    expect(h.c.closeReceipt()).toBe(true);
    expect(h.c.getSnapshot().phase).toBe('idle');
    expect(h.c.getSnapshot().receipt).toBeNull();
    expect(h.c.start(ben('P01'), 'granted')).toBe(true);
    expect(ctxOf(h.c).draftId).not.toBe(firstDraftId);
  });
});

describe('visit controller: patient isolation and consent', () => {
  it('a patient name in the transcript does not change the selected beneficiary', async () => {
    const h = makeController();
    h.c.start(ben('P01'), 'granted');
    await h.c.submitTranscript('Sunita Mahesh, BP 130/90, saat mahine', 'typed', ctxOf(h.c));
    expect(h.c.getSnapshot().beneficiary!.id).toBe('P01');
    expect(engineOf(h.c).visit.beneficiaryId).toBe('P01');
    expect(ctxOf(h.c).beneficiaryId).toBe('P01');
  });

  it('a declined consent still completes the sample flow to finalized', async () => {
    const h = makeController();
    h.c.start(ben('P01'));
    h.c.consent('declined', ctxOf(h.c));
    await h.c.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', ctxOf(h.c));
    h.c.continue(ctxOf(h.c));
    answer(h.c, 'haan');
    answer(h.c, 'haan');
    answer(h.c, 'haan');
    h.c.continue(ctxOf(h.c));
    h.c.acknowledge(ACK, ctxOf(h.c));
    await h.c.finalize(ctxOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('finalized');
  });

  it('revokeConsent mid-visit stops speech, returns to consent_required and keeps confirmed values', async () => {
    const h = makeController();
    await extractedSample(h);
    h.c.continue(ctxOf(h.c));
    answer(h.c, 'haan');
    h.cancelSpeech.mockClear();

    h.c.revokeConsent();
    expect(h.cancelSpeech).toHaveBeenCalled();
    expect(h.c.getSnapshot().phase).toBe('consent_required');
    expect(h.c.getSnapshot().consent).toBe('unknown');
    expect(engineOf(h.c).visit.bp.state).toBe('confirmed');
    expect(engineOf(h.c).confirmationReceipts.bp).toBeDefined();

    expect(h.c.consent('granted', ctxOf(h.c))).toBe(true);
    expect(h.c.getSnapshot().phase).toBe('ready');
  });
});

describe('visit controller: speech cancellation', () => {
  it('cancelSpeech runs on submit, confirm, discard and reset', async () => {
    const h = makeController();
    h.c.start(ben('P01'), 'granted');
    h.cancelSpeech.mockClear();

    const submitting = h.c.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', ctxOf(h.c));
    expect(h.cancelSpeech).toHaveBeenCalledTimes(1);
    await submitting;

    h.c.continue(ctxOf(h.c));
    h.cancelSpeech.mockClear();
    answer(h.c, 'haan');
    expect(h.cancelSpeech).toHaveBeenCalledTimes(1);

    h.cancelSpeech.mockClear();
    h.c.discard();
    expect(h.cancelSpeech).toHaveBeenCalledTimes(1);

    h.cancelSpeech.mockClear();
    h.c.reset();
    expect(h.cancelSpeech).toHaveBeenCalledTimes(1);
  });
});

/** Reaches reviewing_optional from the sample, leaving the optional facts unacknowledged. */
async function reachOptionalReview(h: Harness) {
  await extractedSample(h);
  h.c.continue(ctxOf(h.c));
  answer(h.c, 'haan');
  answer(h.c, 'haan');
  answer(h.c, 'haan');
  expect(h.c.getSnapshot().phase).toBe('reviewing_optional');
  return h.c;
}

describe('visit controller: cancelEdit for optional corrections', () => {
  it('cancelEdit returns to reviewing_optional and keeps the optional value, findings and version', async () => {
    const h = makeController();
    await reachOptionalReview(h);
    expect(h.c.editField('symptoms', ctxOf(h.c))).toBe(true);
    expect(h.c.getSnapshot().editingField).toBe('symptoms');
    const beforeField = engineOf(h.c).visit.symptoms;
    const beforeMedicines = engineOf(h.c).visit.medicinesGiven;

    expect(h.c.cancelEdit(ctxOf(h.c))).toBe(true);
    const s = h.c.getSnapshot();
    expect(s.phase).toBe('reviewing_optional');
    expect(s.editingField).toBeNull();
    expect(s.error).toBeNull();
    expect(engineOf(h.c).activeParseRequest).toBeNull();
    expect(engineOf(h.c).visit.symptoms).toEqual(beforeField);
    expect(engineOf(h.c).visit.medicinesGiven).toEqual(beforeMedicines);
  });

  it('cancelEdit during an in-flight optional correction drops the late result', async () => {
    const { port, gate } = gatedParser();
    const h = makeController({ parser: port });
    await reachOptionalReview(h);
    h.c.editField('symptoms', ctxOf(h.c));
    gate.hold = true;
    const pending = h.c.submitCorrection('bukhar nahin', 'typed', originOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('processing');
    const beforeField = engineOf(h.c).visit.symptoms;

    expect(h.c.cancelEdit(ctxOf(h.c))).toBe(true);
    const before = h.c.getSnapshot();
    expect(before.phase).toBe('reviewing_optional');

    gate.release();
    await pending;
    expect(h.c.getSnapshot()).toBe(before);
    expect(engineOf(h.c).visit.symptoms).toEqual(beforeField);
  });

  it('cancelEdit returns false and leaves the snapshot identical outside an optional correction', async () => {
    const h = makeController();
    await extractedSample(h);
    const extracted = h.c.getSnapshot();
    expect(h.c.cancelEdit(ctxOf(h.c))).toBe(false);
    expect(h.c.getSnapshot()).toBe(extracted);

    h.c.continue(ctxOf(h.c));
    expect(h.c.editField('bp', ctxOf(h.c))).toBe(true);
    const correcting = h.c.getSnapshot();
    expect(h.c.cancelEdit(ctxOf(h.c))).toBe(false);
    expect(h.c.getSnapshot()).toBe(correcting);

    const other = makeController();
    other.c.start(ben('P01'), 'granted');
    const ready = other.c.getSnapshot();
    expect(other.c.cancelEdit({ draftId: 'x', beneficiaryId: 'x', sessionId: 'x' })).toBe(false);
    expect(other.c.getSnapshot()).toBe(ready);
  });
});

/** Repository whose accept waits until the test releases it; the write happens at release, as in a slow store. */
function deferredRepository() {
  let release!: () => void;
  const inner = createInMemoryVisitRepository({ clock: fixedClock });
  const repository: TemporaryVisitRepository = {
    accept: (candidate) => new Promise((resolve) => { release = () => resolve(inner.accept(candidate)); }),
    get: (id) => inner.get(id),
    count: () => inner.count(),
    clear: () => inner.clear(),
    discard: (id) => inner.discard(id),
  };
  return { repository, inner, release: () => release() };
}

describe('visit controller: discard or reset while finalization is in flight', () => {
  it('discard during a deferred accept leaves no record and no receipt', async () => {
    const deferred = deferredRepository();
    const h = makeController({ repository: deferred.repository });
    await completeToReview(h);
    h.c.acknowledge(ACK, ctxOf(h.c));
    const pending = h.c.finalize(ctxOf(h.c));
    expect(h.c.getSnapshot().phase).toBe('finalizing');

    h.c.discard();
    deferred.release();
    await pending;

    expect(deferred.inner.count()).toBe(0);
    expect(h.c.getSnapshot().receipt).toBeNull();
    expect(h.c.getSnapshot().phase).toBe('idle');
  });

  it('reset during a deferred accept leaves no record', async () => {
    const deferred = deferredRepository();
    const h = makeController({ repository: deferred.repository });
    await completeToReview(h);
    h.c.acknowledge(ACK, ctxOf(h.c));
    const pending = h.c.finalize(ctxOf(h.c));

    h.c.reset();
    deferred.release();
    await pending;

    expect(deferred.inner.count()).toBe(0);
    expect(h.c.getSnapshot().phase).toBe('idle');
  });

  it('closeReceipt after a completed finalization keeps the saved record', async () => {
    const h = makeController();
    await finalizedSample(h);
    expect(h.c.closeReceipt()).toBe(true);
    expect(h.repository.count()).toBe(1);
  });
});

describe('visit controller: browser input needs recording consent', () => {
  it.each(['unknown', 'declined'] as const)('consent %s: browser transcript is ignored, typed still works', async (consent) => {
    const h = makeController();
    h.c.start(ben('P01'), consent === 'unknown' ? 'unknown' : 'declined');
    if (consent === 'unknown') {
      // An unknown consent screen still has an engine; browser input must not bypass it.
      const before = h.c.getSnapshot();
      await h.c.submitTranscript('BP 130 by 90', 'browser', ctxOf(h.c));
      expect(h.c.getSnapshot()).toBe(before);
      return;
    }
    const before = h.c.getSnapshot();
    await h.c.submitTranscript('BP 130 by 90', 'browser', ctxOf(h.c));
    expect(h.c.getSnapshot()).toBe(before);
    await h.c.submitTranscript('BP 130 by 90', 'typed', ctxOf(h.c));
    expect(engineOf(h.c).visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
  });

  it('consent granted: browser transcript is parsed', async () => {
    const h = makeController();
    h.c.start(ben('P01'), 'granted');
    await h.c.submitTranscript('BP 130 by 90', 'browser', ctxOf(h.c));
    expect(h.c.getSnapshot().inputMode).toBe('browser');
    expect(engineOf(h.c).visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
  });
});
