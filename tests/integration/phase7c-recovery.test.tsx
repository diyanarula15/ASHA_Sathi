import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import App from '../../src/app/App';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type { VisitController } from '../../src/features/visit-workflow/contracts';
import { OptionalReview } from '../../src/features/visit-review/OptionalReview';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { captureCopy } from '../../src/i18n/capture';
import { confirmationHi } from '../../src/i18n/confirmation';
import type { SpeechSynthesisProvider } from '../../src/services/speech/contracts';

const reportedText = 'सात महीने की गर्भवती है पे एक 130 बनाए पाओं में हल्की सूजन है दे दिया है एक हफ़्ते बाद अप करना है.';
const quietSynthesis: SpeechSynthesisProvider = {
  speak: vi.fn(async () => undefined), cancel: vi.fn(), getVoices: () => [],
};

function startedController(): VisitController {
  const controller = createVisitController({ clock: fixedClock });
  controller.start(createBeneficiaries(fixedClock)[0]!, 'granted');
  return controller;
}

function activeTarget(controller: VisitController) {
  const request = controller.getSnapshot().engine?.activeParseRequest;
  if (request?.kind !== 'targeted') throw new Error('Expected a targeted correction request');
  return request.origin;
}

function confirmActive(controller: VisitController) {
  const prompt = controller.getSnapshot().engine?.activePrompt;
  if (!prompt) throw new Error('Expected an active confirmation prompt');
  return controller.confirm({ ...prompt, response: 'हाँ' });
}

async function advanceRequiredToOptional(controller: VisitController) {
  const context = controller.getSnapshot().context!;
  await controller.submitTranscript(reportedText, 'typed', context);
  expect(controller.continue(context)).toBe(true);
  expect(controller.getSnapshot().engine?.activePrompt?.field).toBe('monthsPregnant');
  expect(confirmActive(controller)).toBe(true);

  expect(controller.getSnapshot()).toMatchObject({ phase: 'asking_missing', editingField: 'bp' });
  await controller.submitCorrection('130/90', 'typed', activeTarget(controller));
  expect(controller.getSnapshot().engine?.activePrompt?.field).toBe('bp');
  expect(confirmActive(controller)).toBe(true);

  expect(controller.getSnapshot()).toMatchObject({ phase: 'asking_missing', editingField: 'followUpDate' });
  await controller.submitCorrection('ek hafte baad', 'typed', activeTarget(controller));
  expect(controller.getSnapshot().engine?.activePrompt?.field).toBe('followUpDate');
  expect(confirmActive(controller)).toBe(true);
  expect(controller.getSnapshot().phase).toBe('reviewing_optional');
}

describe('Phase 7C transcript recovery and review', () => {
  it('keeps the reported transcript in App, confirms only 7 months, then asks for BP and follow-up', async () => {
    const controller = startedController();
    render(<App controller={controller} synthesis={quietSynthesis} />);
    fireEvent.click(screen.getByRole('button', { name: /अधूरी मुलाक़ात जारी रखें/ }));

    const transcript = screen.getByLabelText(captureCopy.transcriptLabel);
    fireEvent.change(transcript, { target: { value: reportedText } });
    await act(async () => fireEvent.submit(transcript.closest('form')!));
    await waitFor(() => expect(controller.getSnapshot().phase).toBe('extracted'));

    const extracted = controller.getSnapshot().engine!.visit;
    expect(extracted.transcript).toBe(reportedText);
    expect(extracted.monthsPregnant.value).toBe(7);
    expect(extracted.symptoms.value).toEqual(['swelling']);
    expect(extracted.bp.value).toBeNull();
    expect(extracted.medicinesGiven.value).toBeNull();

    fireEvent.click(screen.getByText(captureCopy.transcriptSource));
    expect(screen.getAllByText(reportedText).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: captureCopy.continue }));
    expect(controller.getSnapshot().engine?.activePrompt?.field).toBe('monthsPregnant');
    fireEvent.click(screen.getByRole('button', { name: confirmationHi.correct }));
    expect(controller.getSnapshot()).toMatchObject({ phase: 'asking_missing', editingField: 'bp' });
    expect(screen.getByRole('heading', { name: confirmationHi.missingBP })).toBeVisible();

    fireEvent.change(screen.getByRole('textbox', { name: confirmationHi.correctionText }), { target: { value: '130/90' } });
    fireEvent.click(screen.getByRole('button', { name: confirmationHi.submitCorrection }));
    await waitFor(() => expect(controller.getSnapshot().phase).toBe('confirming'));
    const corrected = controller.getSnapshot().engine!.visit;
    expect(corrected.monthsPregnant.value).toBe(7);
    expect(corrected.monthsPregnant.state).toBe('confirmed');
    expect(corrected.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(corrected.bp.confirmedVersion).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: confirmationHi.correct }));
    expect(controller.getSnapshot()).toMatchObject({ phase: 'asking_missing', editingField: 'followUpDate' });
    expect(screen.getByRole('heading', { name: confirmationHi.missingDate })).toBeVisible();
  });

  it('requires a fresh confirmation after editing an already confirmed month value', async () => {
    const controller = startedController();
    await advanceRequiredToOptional(controller);
    const context = controller.getSnapshot().context!;
    expect(controller.continue(context)).toBe(true);
    expect(controller.getSnapshot().phase).toBe('review');

    expect(controller.editField('monthsPregnant', context)).toBe(true);
    await controller.submitCorrection('8 mahine', 'typed', activeTarget(controller));
    const visit = controller.getSnapshot().engine!.visit;
    expect(controller.getSnapshot().engine?.activePrompt?.field).toBe('monthsPregnant');
    expect(visit.monthsPregnant.value).toBe(8);
    expect(visit.monthsPregnant.state).toBe('needs_confirmation');
    expect(visit.monthsPregnant.confirmedVersion).toBeNull();
  });

  it('leaves unreported medicine unknown and permits optional review to continue', async () => {
    const controller = startedController();
    await advanceRequiredToOptional(controller);
    const snapshot = controller.getSnapshot();
    expect(snapshot.engine!.visit.medicinesGiven).toMatchObject({ value: null, state: 'missing' });
    const ui = render(<OptionalReview snapshot={snapshot} controller={controller} />);
    expect(screen.getByText(/क्या कोई दवाई दी गई/)).toBeVisible();
    expect(screen.queryByText(/IFA/)).not.toBeInTheDocument();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'आगे बढ़ें — अंतिम जाँच' })));
    expect(controller.getSnapshot().phase).toBe('review');
    expect(controller.getSnapshot().engine!.visit.medicinesGiven).toMatchObject({ value: null, state: 'missing' });
    ui.unmount();
  });
});
