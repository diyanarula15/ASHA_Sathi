import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../src/app/App';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';
import { fixedClock } from '../../src/fixtures/clock';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type { TemporaryVisitRepository, VisitController } from '../../src/features/visit-workflow/contracts';
import { createInMemoryVisitRepository } from '../../src/services/persistence/sessionRepository';
import type { SpeechSynthesisProvider } from '../../src/services/speech/contracts';
import { captureCopy } from '../../src/i18n/capture';

const silentSynthesis: SpeechSynthesisProvider = {
  getVoices: () => [],
  speak: () => Promise.resolve(),
  cancel: () => undefined,
};

/** Repository wrapper that records every accept call so duplicate finalization is observable. */
function observableRepository(shouldFail?: () => boolean) {
  const inner = createInMemoryVisitRepository({ clock: fixedClock, shouldFail });
  const accepted: string[] = [];
  const repository: TemporaryVisitRepository = {
    accept: async (candidate) => {
      accepted.push(candidate.visit.id);
      return inner.accept(candidate);
    },
    get: (id) => inner.get(id),
    count: () => inner.count(),
    clear: () => inner.clear(),
    discard: (id) => inner.discard(id),
  };
  return { repository, accepted, inner };
}

function makeController(repository: TemporaryVisitRepository): VisitController {
  return createVisitController({ clock: fixedClock, repository, cancelSpeech: () => silentSynthesis.cancel() });
}

function patient(id: string): HTMLButtonElement {
  const element = document.querySelector<HTMLButtonElement>(`button[data-beneficiary-id="${id}"]`);
  if (!element) throw new Error(`Missing patient ${id}`);
  return element;
}

async function answerConfirmation(user: ReturnType<typeof userEvent.setup>) {
  const yes = await screen.findByRole('button', { name: 'हाँ, सही है' });
  await waitFor(() => expect(yes).toBeEnabled());
  await user.click(yes);
}

/** Sample path to the optional review screen (three read-back confirmations). */
async function reachOptionalReview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(patient('P01'));
  await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
  await user.click(screen.getByRole('button', { name: 'नमूना चलाएँ' }));
  await user.click(await screen.findByRole('button', { name: 'जानकारी की पुष्टि करें' }));
  for (let index = 0; index < 3; index += 1) await answerConfirmation(user);
  expect(await screen.findByRole('heading', { level: 1, name: 'लक्षण और दवा की जाँच' })).toBeVisible();
}

async function reachFinalReview(user: ReturnType<typeof userEvent.setup>) {
  await reachOptionalReview(user);
  await user.click(screen.getByRole('button', { name: 'आगे बढ़ें — अंतिम जाँच' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'अंतिम जाँच' })).toBeVisible();
}

async function tickAllAcknowledgements(user: ReturnType<typeof userEvent.setup>) {
  for (const name of ['पहचान सही है', 'रिकॉर्ड सही है', 'लक्षण/दवा जाँच ली', 'अतिरिक्त जानकारी जाँच ली']) {
    await user.click(screen.getByRole('checkbox', { name }));
  }
}

describe('Phase 3 QA: finalization integrity', () => {
  it('rapid double tap on the final CTA produces exactly one accepted record and one receipt', async () => {
    const user = userEvent.setup();
    const { repository, accepted, inner } = observableRepository();
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={silentSynthesis} />);
    await reachFinalReview(user);
    await tickAllAcknowledgements(user);

    const finalize = screen.getByRole('button', { name: 'पुष्टि करके तैयार करें' });
    fireEvent.click(finalize);
    fireEvent.click(finalize);

    expect(await screen.findByRole('heading', { level: 1, name: 'मुलाक़ात की जानकारी तैयार है।' })).toBeVisible();
    expect(accepted).toHaveLength(1);
    expect(inner.count()).toBe(1);
    expect(controller.getSnapshot().phase).toBe('finalized');
  });

  it('repository failure shows a Hindi retry message, no receipt and no stored record', async () => {
    const user = userEvent.setup();
    const { repository, inner } = observableRepository(() => true);
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={silentSynthesis} />);
    await reachFinalReview(user);
    await tickAllAcknowledgements(user);
    await user.click(screen.getByRole('button', { name: 'पुष्टि करके तैयार करें' }));

    const alert = await screen.findByText('जानकारी तैयार नहीं हो सकी। फिर कोशिश करें।');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(screen.queryByRole('heading', { level: 1, name: 'मुलाक़ात की जानकारी तैयार है।' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'अंतिम जाँच' })).toBeVisible();
    expect(inner.count()).toBe(0);
    expect(controller.getSnapshot().receipt).toBeNull();
  });

  it('mixed optional finding then notes edit clears the final acknowledgement and blocks finalization again', async () => {
    const user = userEvent.setup();
    const { repository, inner } = observableRepository();
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={silentSynthesis} />);
    await reachFinalReview(user);
    await tickAllAcknowledgements(user);

    // Symptoms edit is the only route back to the optional screen from final review.
    await user.click(screen.getByRole('button', { name: 'लक्षण बदलें' }));
    await user.type(screen.getByLabelText('सही जानकारी लिखें'), 'बुखार है');
    await user.click(screen.getByRole('button', { name: 'जानकारी जाँचें' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'लक्षण और दवा की जाँच' })).toBeVisible();
    await user.type(screen.getByLabelText('अतिरिक्त जानकारी'), ' अतिरिक्त बात');
    await user.click(screen.getByRole('button', { name: 'अतिरिक्त जानकारी अपडेट करें' }));
    await user.click(screen.getByRole('button', { name: 'आगे बढ़ें — अंतिम जाँच' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'अंतिम जाँच' })).toBeVisible();

    expect(controller.getSnapshot().engine?.acknowledgement).toBeNull();
    for (const name of ['पहचान सही है', 'रिकॉर्ड सही है', 'लक्षण/दवा जाँच ली', 'अतिरिक्त जानकारी जाँच ली']) {
      expect(screen.getByRole('checkbox', { name })).not.toBeChecked();
    }
    await user.click(screen.getByRole('button', { name: 'पुष्टि करके तैयार करें' }));
    expect(screen.getByRole('button', { name: 'पुष्टि करके तैयार करें' })).toBeDisabled();
    expect(screen.getByText('अतिरिक्त जानकारी जाँच लेने की पुष्टि बाकी है।')).toBeVisible();
    expect(screen.queryByRole('heading', { level: 1, name: 'मुलाक़ात की जानकारी तैयार है।' })).not.toBeInTheDocument();
    expect(inner.count()).toBe(0);
  });
});

describe('Phase 3 QA: extraction facts', () => {
  it('bleeding stated as a future conditional is never shown as a present symptom or flagged', async () => {
    const user = userEvent.setup();
    const { repository } = observableRepository();
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={silentSynthesis} />);
    await user.click(patient('P01'));
    await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    await user.click(screen.getByRole('button', { name: 'लिखकर भरें' }));
    await user.type(screen.getByLabelText('मुलाक़ात का विवरण लिखें'), 'Bleeding hone par ANM ko batana hai');
    await user.click(screen.getByRole('button', { name: 'जानकारी तैयार करें' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'निकाली गई जानकारी' })).toBeVisible();

    const bleeding = document.querySelector('[data-finding-concept="bleeding"]');
    expect(bleeding?.getAttribute('data-finding-status') ?? 'absent-or-missing').not.toBe('present');
    const snapshot = controller.getSnapshot();
    expect(snapshot.engine?.visit.symptoms.findings?.find(({ concept }) => concept === 'bleeding')?.status).not.toBe('present');
    expect(snapshot.review?.flags.map(({ code }) => code)).not.toContain('BLEEDING_REVIEW');
  });

  it('"IFA nahi diya, TT diya" records IFA as not administered and TT as administered', async () => {
    const user = userEvent.setup();
    const { repository } = observableRepository();
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={silentSynthesis} />);
    await user.click(patient('P01'));
    await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    await user.click(screen.getByRole('button', { name: 'लिखकर भरें' }));
    await user.type(screen.getByLabelText('मुलाक़ात का विवरण लिखें'), 'IFA nahi diya, TT diya');
    await user.click(screen.getByRole('button', { name: 'जानकारी तैयार करें' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'निकाली गई जानकारी' })).toBeVisible();

    const findings = controller.getSnapshot().engine?.visit.medicinesGiven.findings ?? [];
    expect(findings.find(({ concept }) => concept === 'IFA')?.status).not.toBe('present');
    expect(findings.find(({ concept }) => concept === 'TT')?.status).toBe('present');
    expect(document.querySelector('[data-finding-concept="IFA"][data-finding-status="present"]')).toBeNull();
    expect(document.querySelector('[data-finding-concept="TT"][data-finding-status="present"]')).not.toBeNull();
  });

  it('empty typed transcript shows a Hindi error, keeps the text and never reaches a receipt', async () => {
    const user = userEvent.setup();
    const { repository, inner } = observableRepository();
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={silentSynthesis} />);
    await user.click(patient('P01'));
    await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    await user.click(screen.getByRole('button', { name: 'लिखकर भरें' }));
    await user.type(screen.getByLabelText('मुलाक़ात का विवरण लिखें'), '   ');
    await user.click(screen.getByRole('button', { name: 'जानकारी तैयार करें' }));

    expect(await screen.findByText(captureCopy.errors.EMPTY_INPUT)).toHaveAttribute('role', 'alert');
    expect(screen.getByLabelText('मुलाक़ात का विवरण लिखें')).toHaveValue('   ');
    expect(screen.queryByRole('button', { name: 'जानकारी की पुष्टि करें' })).not.toBeInTheDocument();
    expect(controller.getSnapshot().phase).toBe('error');
    expect(inner.count()).toBe(0);
  });

  it('non-clinical text shows the not-understood Hindi message and is not treated as extracted', async () => {
    const user = userEvent.setup();
    const { repository } = observableRepository();
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={silentSynthesis} />);
    await user.click(patient('P01'));
    await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    await user.click(screen.getByRole('button', { name: 'लिखकर भरें' }));
    await user.type(screen.getByLabelText('मुलाक़ात का विवरण लिखें'), 'namaste dost');
    await user.click(screen.getByRole('button', { name: 'जानकारी तैयार करें' }));

    expect(await screen.findByText('जानकारी समझ नहीं आई। फिर कोशिश करें।')).toHaveAttribute('role', 'alert');
    expect(controller.getSnapshot().phase).toBe('error');
    expect(controller.getSnapshot().receipt).toBeNull();
  });
});

describe('Phase 3 QA: correction and confirmation integrity', () => {
  it('two failed BP corrections reach manual entry and survive leaving and resuming the visit', async () => {
    const user = userEvent.setup();
    const { repository } = observableRepository();
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={silentSynthesis} />);
    await user.click(patient('P01'));
    await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    await user.click(screen.getByRole('button', { name: 'लिखकर भरें' }));
    await user.type(screen.getByLabelText('मुलाक़ात का विवरण लिखें'), 'BP 13 by 90, saat mahine, ek hafte baad.');
    await user.click(screen.getByRole('button', { name: 'जानकारी तैयार करें' }));
    await user.click(await screen.findByRole('button', { name: 'जानकारी की पुष्टि करें' }));
    await answerConfirmation(user);
    await answerConfirmation(user);

    await user.type(screen.getByLabelText('सही जानकारी लिखें'), '13 by 90');
    await user.click(screen.getByRole('button', { name: 'जानकारी जाँचें' }));
    await user.type(screen.getByLabelText('सही जानकारी लिखें'), '14 by 90');
    await user.click(screen.getByRole('button', { name: 'जानकारी जाँचें' }));
    expect(await screen.findByRole('group', { name: 'बड़े अंकों का कीपैड' })).toBeVisible();
    expect(controller.getSnapshot().correctionAttempts.bp).toBe(2);

    await user.click(screen.getByRole('button', { name: /वापस/ }));
    await user.click(patient('P01'));
    expect(await screen.findByRole('group', { name: 'बड़े अंकों का कीपैड' })).toBeVisible();
    expect(controller.getSnapshot().phase).toBe('manual_field_entry');
  });

  it('keypad entry is not counted until the read-back is confirmed', async () => {
    const user = userEvent.setup();
    const { repository } = observableRepository();
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={silentSynthesis} />);
    await user.click(patient('P01'));
    await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    await user.click(screen.getByRole('button', { name: 'एक-एक जानकारी भरें' }));
    await user.click(screen.getByRole('button', { name: 'अंकों से भरें' }));
    const keypad = screen.getByRole('group', { name: 'बड़े अंकों का कीपैड' });
    for (const digit of ['1', '3', '0']) await user.click(within(keypad).getByRole('button', { name: digit }));
    await user.click(screen.getByRole('button', { name: 'अगला' }));
    for (const digit of ['9', '0']) await user.click(within(keypad).getByRole('button', { name: digit }));
    await user.click(screen.getByRole('button', { name: 'अंकों की जाँच करें' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'ब्लड प्रेशर' })).toBeVisible();
    expect(screen.getByTestId('confirmation-readback')).toHaveTextContent('एक सौ तीस बाय नब्बे');
    expect(controller.getSnapshot().engine?.visit.bp.state).toBe('needs_confirmation');
    expect(controller.getSnapshot().engine?.visit.bp.confirmedAt ?? null).toBeNull();
  });

  it('TTS completion alone never confirms a value or advances the workflow', async () => {
    const user = userEvent.setup();
    const endsImmediately: SpeechSynthesisProvider = {
      getVoices: () => [],
      speak: () => Promise.resolve(),
      cancel: () => undefined,
    };
    const { repository } = observableRepository();
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={endsImmediately} />);
    await user.click(patient('P01'));
    await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    await user.click(screen.getByRole('button', { name: 'नमूना चलाएँ' }));
    await user.click(await screen.findByRole('button', { name: 'जानकारी की पुष्टि करें' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'ब्लड प्रेशर' })).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole('heading', { level: 1, name: 'ब्लड प्रेशर' })).toBeVisible();
    expect(controller.getSnapshot().engine?.visit.bp.confirmedAt ?? null).toBeNull();
    expect(controller.getSnapshot().engine?.activePrompt?.field).toBe('bp');
  });

  it('a live microphone is presented as unavailable, not as a working control', async () => {
    const user = userEvent.setup();
    const { repository } = observableRepository();
    render(<App clock={fixedClock} controller={makeController(repository)} synthesis={silentSynthesis} />);
    await user.click(patient('P01'));
    await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    expect(screen.getByRole('button', { name: 'बोलना शुरू करें' })).toBeDisabled();
    // Phase 4 copy: jsdom has no SpeechRecognition, so the mic is truthfully unsupported.
    expect(screen.getByText('इस फ़ोन पर आवाज़ पहचान उपलब्ध नहीं है। लिखकर भरें या नमूना चलाएँ।')).toBeVisible();
  });
});

describe('Phase 3 QA: stale events at controller boundary', () => {
  const [p01, , , , p05] = [0, 1, 2, 3, 4].map((index) => createBeneficiaries(fixedClock)[index]!);

  function start(controller: VisitController, beneficiary = p01!) {
    expect(controller.start(beneficiary, 'granted')).toBe(true);
    return controller.getSnapshot().context!;
  }

  it('a parse result that resolves after discard and patient switch cannot mutate the new patient', async () => {
    let release!: () => void;
    const parser = {
      full: (text: string, context: Parameters<typeof parseVisit>[1]) => new Promise<ReturnType<typeof parseVisit>>((resolve) => {
        release = () => resolve(parseVisit(text, context));
      }),
      targeted: parseTargetedField,
    };
    const controller = createVisitController({ clock: fixedClock, parser, cancelSpeech: () => undefined });
    const oldContext = start(controller, p01!);
    controller.setTranscriptInput('BP 130 by 90, saat mahine', oldContext);
    const pending = controller.submitTranscript('BP 130 by 90, saat mahine', 'typed', oldContext);
    controller.discard();
    start(controller, p05!);
    release();
    await pending;
    const snapshot = controller.getSnapshot();
    expect(snapshot.beneficiary?.id).toBe('P05');
    expect(snapshot.engine?.visit.bp.value).toBeNull();
    expect(snapshot.engine?.visit.beneficiaryId).toBe('P05');
    expect(snapshot.phase).toBe('ready');
  });

  it('a confirmation captured in a discarded P01 session is ignored in a new P05 session', async () => {
    const controller = createVisitController({ clock: fixedClock, cancelSpeech: () => undefined });
    const ctx = start(controller, p01!);
    controller.setTranscriptInput('BP 130 by 90, saat mahine, ek hafte baad.', ctx);
    await controller.submitTranscript('BP 130 by 90, saat mahine, ek hafte baad.', 'typed', ctx);
    await controller.continue(ctx);
    const staleEvent = controller.getSnapshot().engine!.activePrompt!;
    controller.discard();
    start(controller, p05!);
    expect(controller.confirm({ ...staleEvent, response: 'हाँ' })).toBe(false);
    expect(controller.getSnapshot().engine?.visit.bp.state).not.toBe('confirmed');
    expect(controller.getSnapshot().engine?.visit.bp.value).toBeNull();
  });

  it('a targeted correction origin from P01 cannot write into P05 after a switch', async () => {
    const controller = createVisitController({ clock: fixedClock, cancelSpeech: () => undefined });
    const ctx = start(controller, p01!);
    controller.editField('bp', ctx);
    const origin = controller.getSnapshot().engine!.activeParseRequest!.origin;
    controller.discard();
    const ctx5 = start(controller, p05!);
    await controller.submitCorrection('130 by 90', 'typed', origin as Parameters<VisitController['submitCorrection']>[2]);
    expect(controller.getSnapshot().engine?.visit.bp.value).toBeNull();
    expect(controller.getSnapshot().context?.beneficiaryId).toBe(ctx5.beneficiaryId);
    expect(controller.getSnapshot().engine?.visit.beneficiaryId).toBe('P05');
  });

  it('old-context notes, finding and acknowledgement calls are rejected after reset', () => {
    const controller = createVisitController({ clock: fixedClock, cancelSpeech: () => undefined });
    const ctx = start(controller, p01!);
    controller.reset();
    expect(controller.editNotes('stale note', ctx)).toBe(false);
    expect(controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx)).toBe(false);
    expect(controller.getSnapshot().phase).toBe('idle');
    expect(controller.getSnapshot().engine).toBeNull();
  });

  it('reset while a parse is in flight leaves the workflow idle and the late result unapplied', async () => {
    let release!: () => void;
    const parser = {
      full: (text: string, context: Parameters<typeof parseVisit>[1]) => new Promise<ReturnType<typeof parseVisit>>((resolve) => {
        release = () => resolve(parseVisit(text, context));
      }),
      targeted: parseTargetedField,
    };
    const controller = createVisitController({ clock: fixedClock, parser, cancelSpeech: () => undefined });
    const ctx = start(controller, p01!);
    const pending = controller.submitTranscript('BP 130 by 90', 'typed', ctx);
    controller.reset();
    release();
    await pending;
    expect(controller.getSnapshot().phase).toBe('idle');
    expect(controller.getSnapshot().engine).toBeNull();
  });
});

describe('Phase 3 QA: optional-field correction', () => {
  async function toOptionalReview(controller: VisitController) {
    const beneficiary = createBeneficiaries(fixedClock)[0]!;
    expect(controller.start(beneficiary, 'granted')).toBe(true);
    const ctx = controller.getSnapshot().context!;
    controller.setTranscriptInput('Saat mahine, BP 120 by 80, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.', ctx);
    await controller.submitTranscript('Saat mahine, BP 120 by 80, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.', 'sample', ctx);
    controller.continue(ctx);
    for (let index = 0; index < 3; index += 1) {
      const prompt = controller.getSnapshot().engine!.activePrompt!;
      expect(controller.confirm({ ...prompt, response: 'हाँ' })).toBe(true);
    }
    expect(controller.getSnapshot().phase).toBe('reviewing_optional');
    return ctx;
  }

  it('FIXED (1): [S1] unrelated optional symptom answer does not erase the already extracted swelling finding', async () => {
    const controller = createVisitController({ clock: fixedClock, cancelSpeech: () => undefined });
    const ctx = await toOptionalReview(controller);
    expect(controller.getSnapshot().engine!.visit.symptoms.findings?.find(({ concept }) => concept === 'swelling')?.status).toBe('present');
    controller.editField('symptoms', ctx);
    const origin = controller.getSnapshot().engine!.activeParseRequest!.origin;
    await controller.submitCorrection('आज मौसम अच्छा है', 'typed', origin as Parameters<VisitController['submitCorrection']>[2]);
        expect(controller.getSnapshot().engine!.visit.symptoms.findings?.find(({ concept }) => concept === 'swelling')?.status).toBe('present');
  });

  it('FIXED (2): [S1] empty optional symptom answer does not erase the already extracted swelling finding', async () => {
    const controller = createVisitController({ clock: fixedClock, cancelSpeech: () => undefined });
    const ctx = await toOptionalReview(controller);
    controller.editField('symptoms', ctx);
    const origin = controller.getSnapshot().engine!.activeParseRequest!.origin;
    await controller.submitCorrection('', 'typed', origin as Parameters<VisitController['submitCorrection']>[2]);
        expect(controller.getSnapshot().engine!.visit.symptoms.findings?.find(({ concept }) => concept === 'swelling')?.status).toBe('present');
  });
});

describe('Phase 3 QA: optional review UI', () => {
  it('FIXED (3): [S2] an optional symptom correction offers an explicit cancel that keeps existing findings', async () => {
    const user = userEvent.setup();
    const { repository } = observableRepository();
    render(<App clock={fixedClock} controller={makeController(repository)} synthesis={silentSynthesis} />);
    await reachOptionalReview(user);
    await user.click(screen.getByRole('button', { name: 'लक्षण बदलें' }));
    expect(screen.getByRole('button', { name: 'आगे बढ़ें — अंतिम जाँच' })).toBeDisabled();
    const optional = within(document.querySelector<HTMLElement>('.optional-review')!);
    const cancel = optional.queryByRole('button', { name: /रद्द|छोड़|बदलाव/ });
    expect(cancel).toBeInTheDocument();
    if (cancel) await user.click(cancel);
    expect(await screen.findByRole('heading', { level: 1, name: 'लक्षण और दवा की जाँच' })).toBeVisible();
    expect(document.querySelector('[data-finding-concept="swelling"][data-finding-status="present"]')).not.toBeNull();
  });

  it('an ambiguous optional fact is surfaced for clarification and blocks continuing', async () => {
    const user = userEvent.setup();
    const { repository } = observableRepository();
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={silentSynthesis} />);
    await user.click(patient('P01'));
    await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    await user.click(screen.getByRole('button', { name: 'लिखकर भरें' }));
    await user.type(screen.getByLabelText('मुलाक़ात का विवरण लिखें'), 'BP 120 by 80, saat mahine, ek hafte baad, bleeding shayad hai');
    await user.click(screen.getByRole('button', { name: 'जानकारी तैयार करें' }));
    await user.click(await screen.findByRole('button', { name: 'जानकारी की पुष्टि करें' }));
    for (let index = 0; index < 3; index += 1) await answerConfirmation(user);
    expect(await screen.findByRole('heading', { level: 2, name: 'अस्पष्ट बातें' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'आगे बढ़ें — अंतिम जाँच' }));
    expect(await screen.findByText('अस्पष्ट जानकारी साफ़ करें या ‘पता नहीं’ चुनें।')).toHaveAttribute('role', 'alert');
    expect(screen.queryByRole('heading', { level: 1, name: 'अंतिम जाँच' })).not.toBeInTheDocument();
  });
});

describe('Phase 3 QA: final review gating', () => {
  it('FIXED (4): [S2] the final save CTA is disabled while acknowledgements are missing (spec D07)', async () => {
    const user = userEvent.setup();
    const { repository } = observableRepository();
    render(<App clock={fixedClock} controller={makeController(repository)} synthesis={silentSynthesis} />);
    await reachFinalReview(user);
    expect(screen.getByRole('button', { name: 'पुष्टि करके तैयार करें' })).toBeDisabled();
  });
});

describe('Phase 3 QA: manual entry and finalization races', () => {
  it('manual date entry for the follow-up still needs a read-back confirmation', async () => {
    const user = userEvent.setup();
    const { repository } = observableRepository();
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={silentSynthesis} />);
    await user.click(patient('P01'));
    await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    await user.click(screen.getByRole('button', { name: 'लिखकर भरें' }));
    await user.type(screen.getByLabelText('मुलाक़ात का विवरण लिखें'), 'BP 120 by 80, saat mahine');
    await user.click(screen.getByRole('button', { name: 'जानकारी तैयार करें' }));
    await user.click(await screen.findByRole('button', { name: 'जानकारी की पुष्टि करें' }));
    await answerConfirmation(user);
    await answerConfirmation(user);

    expect(await screen.findByRole('heading', { level: 1, name: 'अगली मुलाक़ात कब है?' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'तारीख़ चुनें' }));
    fireEvent.change(document.querySelector<HTMLInputElement>('#follow-up-date')!, { target: { value: '2026-12-04' } });
    await user.click(screen.getByRole('button', { name: 'तारीख़ की जाँच करें' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'अगली मुलाक़ात' })).toBeVisible();
    expect(controller.getSnapshot().engine?.visit.followUpDate.state).toBe('needs_confirmation');
    expect(controller.getSnapshot().engine?.visit.followUpDate.confirmedAt ?? null).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: 'लक्षण और दवा की जाँच' })).not.toBeInTheDocument();
  });

  it('FIXED (5): [S2] discarding a visit while its finalization is in flight does not leave an accepted record behind', async () => {
    let release!: () => void;
    const inner = createInMemoryVisitRepository({ clock: fixedClock });
    const slow: TemporaryVisitRepository = {
      accept: (candidate) => new Promise((resolve) => {
        release = () => resolve(inner.accept(candidate));
      }),
      get: (id) => inner.get(id),
      count: () => inner.count(),
      clear: () => inner.clear(),
      discard: (id) => inner.discard(id),
    };
    const controller = createVisitController({ clock: fixedClock, repository: slow, cancelSpeech: () => undefined });
    const beneficiary = createBeneficiaries(fixedClock)[0]!;
    expect(controller.start(beneficiary, 'granted')).toBe(true);
    const ctx = controller.getSnapshot().context!;
    const text = 'Saat mahine, BP 120 by 80, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.';
    controller.setTranscriptInput(text, ctx);
    await controller.submitTranscript(text, 'sample', ctx);
    controller.continue(ctx);
    for (let index = 0; index < 3; index += 1) {
      expect(controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
    }
    expect(controller.continue(ctx)).toBe(true);
    controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx);
    const pending = controller.finalize(ctx);
    controller.discard();
    release();
    await pending;
    expect(inner.count()).toBe(0);
    expect(controller.getSnapshot().receipt).toBeNull();
  });
});

describe('Phase 3 QA: acknowledgement isolation', () => {
  it('a notes edit alone, after final acknowledgement, clears the acknowledgement and blocks finalization', async () => {
    const controller = createVisitController({ clock: fixedClock, cancelSpeech: () => undefined });
    const { repository, inner } = observableRepository();
    const guarded = createVisitController({ clock: fixedClock, repository, cancelSpeech: () => undefined });
    for (const target of [controller, guarded]) {
      const beneficiary = createBeneficiaries(fixedClock)[0]!;
      expect(target.start(beneficiary, 'granted')).toBe(true);
      const ctx = target.getSnapshot().context!;
      const text = 'Saat mahine, BP 120 by 80, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.';
      target.setTranscriptInput(text, ctx);
      await target.submitTranscript(text, 'sample', ctx);
      target.continue(ctx);
      for (let index = 0; index < 3; index += 1) {
        expect(target.confirm({ ...target.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
      }
      expect(target.continue(ctx)).toBe(true);
      expect(target.getSnapshot().phase).toBe('review');
      expect(target.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx)).toBe(true);
      expect(target.getSnapshot().eligibility.eligible).toBe(true);

      expect(target.editNotes('अतिरिक्त: दवा की जाँच बाकी', ctx)).toBe(true);
      expect(target.getSnapshot().engine?.acknowledgement).toBeNull();
      expect(target.getSnapshot().eligibility.eligible).toBe(false);
      await target.finalize(ctx);
      expect(target.getSnapshot().error).toBe('FINALIZATION_BLOCKED');
      expect(target.getSnapshot().receipt).toBeNull();
    }
    expect(inner.count()).toBe(0);
  });
});

describe('Phase 3 QA: round 2 adversarial checks', () => {
  const sampleText = 'Saat mahine, BP 120 by 80, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.';
  async function optionalReviewController(parser?: Parameters<typeof createVisitController>[0] extends infer O ? O extends { parser?: infer P } ? P : never : never) {
    const controller = createVisitController({ clock: fixedClock, cancelSpeech: () => undefined, ...(parser ? { parser } : {}) });
    expect(controller.start(createBeneficiaries(fixedClock)[0]!, 'granted')).toBe(true);
    const ctx = controller.getSnapshot().context!;
    controller.setTranscriptInput(sampleText, ctx);
    await controller.submitTranscript(sampleText, 'sample', ctx);
    controller.continue(ctx);
    for (let index = 0; index < 3; index += 1) {
      expect(controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
    }
    expect(controller.getSnapshot().phase).toBe('reviewing_optional');
    return { controller, ctx };
  }

  it('cancelEdit cannot skip a required correction', () => {
    const controller = createVisitController({ clock: fixedClock, cancelSpeech: () => undefined });
    const ctx = (() => {
      expect(controller.start(createBeneficiaries(fixedClock)[0]!, 'granted')).toBe(true);
      return controller.getSnapshot().context!;
    })();
    controller.editField('bp', ctx);
    expect(controller.getSnapshot().phase).toBe('correcting');
    expect(controller.cancelEdit(ctx)).toBe(false);
    expect(controller.getSnapshot().phase).toBe('correcting');
    expect(controller.getSnapshot().editingField).toBe('bp');
  });

  it('a cancelled optional edit leaves its origin dead: a late answer cannot apply', async () => {
    const { controller, ctx } = await optionalReviewController();
    const before = controller.getSnapshot().engine!.visit.symptoms;
    controller.editField('symptoms', ctx);
    const origin = controller.getSnapshot().engine!.activeParseRequest!.origin;
    expect(controller.cancelEdit(ctx)).toBe(true);
    await controller.submitCorrection('बुखार है', 'typed', origin as Parameters<VisitController['submitCorrection']>[2]);
    expect(controller.getSnapshot().phase).toBe('reviewing_optional');
    expect(controller.getSnapshot().engine!.visit.symptoms.findings).toEqual(before.findings);
    expect(controller.getSnapshot().engine!.activeParseRequest).toBeNull();
  });

  it('a slow answer that lands after cancelEdit during processing is ignored', async () => {
    let release!: () => void;
    const parser = {
      full: parseVisit,
      targeted: (field: Parameters<typeof parseTargetedField>[0], text: string, context: Parameters<typeof parseTargetedField>[2]) =>
        new Promise<ReturnType<typeof parseTargetedField>>((resolve) => {
          release = () => resolve(parseTargetedField(field, text, context) as ReturnType<typeof parseTargetedField>);
        }),
    } as unknown as Parameters<typeof createVisitController>[0] extends infer O ? O extends { parser?: infer P } ? P : never : never;
    const { controller, ctx } = await optionalReviewController(parser);
    const before = controller.getSnapshot().engine!.visit.symptoms;
    controller.editField('symptoms', ctx);
    const origin = controller.getSnapshot().engine!.activeParseRequest!.origin;
    const pending = controller.submitCorrection('बुखार है', 'typed', origin as Parameters<VisitController['submitCorrection']>[2]);
    expect(controller.cancelEdit(ctx)).toBe(true);
    release();
    await pending;
    expect(controller.getSnapshot().engine!.visit.symptoms.findings).toEqual(before.findings);
    expect(controller.getSnapshot().phase).toBe('reviewing_optional');
  });

  it('an unrelated optional answer keeps its text in notes rather than dropping it', async () => {
    const { controller, ctx } = await optionalReviewController();
    controller.editField('symptoms', ctx);
    const origin = controller.getSnapshot().engine!.activeParseRequest!.origin;
    await controller.submitCorrection('आज मौसम अच्छा है', 'typed', origin as Parameters<VisitController['submitCorrection']>[2]);
    expect(controller.getSnapshot().engine!.visit.notes).toContain('मौसम');
  });

  it('FIXED (N1): [S2] final review does not enable save or hide the reason when the domain acknowledgement was cleared underneath it', async () => {
    const user = userEvent.setup();
    const { repository } = observableRepository();
    const controller = makeController(repository);
    render(<App clock={fixedClock} controller={controller} synthesis={silentSynthesis} />);
    await reachFinalReview(user);
    await tickAllAcknowledgements(user);
    expect(controller.editNotes('नया अतिरिक्त नोट', controller.getSnapshot().context!)).toBe(true);
    expect(controller.getSnapshot().eligibility.eligible).toBe(false);
    // The domain change is synchronous; React commits the re-render a microtask later.
    const save = screen.getByRole('button', { name: 'पुष्टि करके तैयार करें' });
    await waitFor(() => expect(save).toBeDisabled());
    expect(await screen.findByText('अतिरिक्त जानकारी जाँच लेने की पुष्टि बाकी है।')).toBeVisible();
  });
});
