import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Capture } from '../../src/features/capture/Capture';
import { ConfirmationScreen } from '../../src/features/confirmation/ConfirmationScreen';
import { CorrectionScreen } from '../../src/features/confirmation/CorrectionScreen';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import type { RecordingSnapshot } from '../../src/services/speech/contracts';
import { voiceCopy } from '../../src/i18n/voice';

function harness() {
  let update: ((snapshot: RecordingSnapshot) => void) | undefined;
  let active = false;
  const synthesis = { speak: vi.fn(async () => undefined), cancel: vi.fn(), getVoices: () => [] };
  const emit = (patch: Partial<RecordingSnapshot>) => update?.({
    status: 'connecting', recordingId: 'test', elapsedMs: 0, runCount: 1, soundDetected: null,
    finalText: '', interimText: '', endReason: null, error: null, ...patch,
  });
  const recognizer = {
    start: vi.fn((_: unknown, onUpdate: typeof update) => {
      update = onUpdate;
      active = true;
      emit({});
      return true;
    }),
    stop: vi.fn(),
    cancel: vi.fn(() => { active = false; }),
    isActive: () => active,
  };
  const controller = createVisitController({ clock: fixedClock, cancelSpeech: () => {
    synthesis.cancel();
    voice.cancel();
  } });
  const voice = createVoiceCapture({ recognizer, controller, synthesis, isOnline: () => true,
    capabilities: () => ({
      recognition: 'standard', recognitionSupported: true, synthesisSupported: true, hindiVoiceAvailable: true,
    }),
  });
  const beneficiaries = createBeneficiaries(fixedClock);
  controller.start(beneficiaries[0]!, 'granted');
  const context = () => controller.getSnapshot().context!;
  const targeted = () => {
    const active = controller.getSnapshot().engine?.activeParseRequest;
    if (active?.kind !== 'targeted') throw new Error('Expected a targeted request');
    return active.origin;
  };
  const finish = (patch: Partial<RecordingSnapshot>) => {
    active = false;
    emit(patch);
  };
  const askMissingBP = async () => {
    await controller.submitTranscript('सूजन है', 'typed', context());
    controller.continue(context());
  };
  return { synthesis, recognizer, controller, voice, emit, finish, targeted, context, askMissingBP, beneficiaries };
}

describe('Phase 5 voice workflow regressions', () => {
  it('speaks a missing question once, allows replay, speaks a correction and cancels on exit', async () => {
    const h = harness();
    await h.askMissingBP();
    const view = () => <CorrectionScreen snapshot={h.controller.getSnapshot()} controller={h.controller} voice={h.voice} />;
    const ui = render(view(), { reactStrictMode: true });
    await waitFor(() => expect(h.synthesis.speak).toHaveBeenCalledExactlyOnceWith({
      sessionId: h.context().sessionId, language: 'hi-IN', text: 'BP कितना था?',
    }));
    ui.rerender(view());
    expect(h.synthesis.speak).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'फिर सुनें' }));
    expect(h.synthesis.speak).toHaveBeenCalledTimes(2);

    await h.controller.submitCorrection('130/90', 'typed', h.targeted());
    const prompt = h.controller.getSnapshot().engine!.activePrompt!;
    h.controller.confirm({ ...prompt, response: 'नहीं' });
    ui.rerender(view());
    await waitFor(() => expect(h.synthesis.speak).toHaveBeenLastCalledWith({
      sessionId: h.context().sessionId, language: 'hi-IN', text: 'BP दोबारा बोलिए।',
    }));
    h.synthesis.cancel.mockClear();
    ui.unmount();
    expect(h.synthesis.cancel).toHaveBeenCalled();
  });

  it('offers the finalized and interim text together as editable recovery without parsing the interim', async () => {
    const h = harness();
    const view = () => <Capture snapshot={h.controller.getSnapshot()} controller={h.controller} voice={h.voice} />;
    const ui = render(view());
    fireEvent.click(screen.getByRole('button', { name: voiceCopy.labels.start }));
    await act(async () => h.finish({ status: 'completed', finalText: 'सात महीने', interimText: 'BP 130/90' }));
    expect(h.controller.getSnapshot().engine?.visit.bp.value).toBeNull();
    expect(h.voice.getState().recoveredText).toBe('सात महीने BP 130/90');
    fireEvent.click(screen.getByRole('button', { name: voiceCopy.recoveredUse }));
    ui.rerender(view());
    expect(screen.getByRole('textbox')).toHaveValue('सात महीने BP 130/90');
    expect(h.controller.getSnapshot().engine?.visit.bp.value).toBeNull();
    await act(async () => fireEvent.submit(screen.getByRole('textbox').closest('form')!));
    expect(h.controller.getSnapshot().engine?.visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    h.controller.discard();
    h.controller.start(h.beneficiaries[4]!, 'granted');
    expect(h.voice.getState().recoveredText).toBeNull();
    expect(h.controller.getSnapshot().transcriptInput).toBe('');
  });

  it('counts silence and an invalid field parse against the same two-attempt limit', async () => {
    const h = harness();
    await h.askMissingBP();
    expect(h.voice.start({ kind: 'field_answer', origin: h.targeted() })).toBe(true);
    h.finish({ status: 'error', error: { code: 'no-speech', recoverable: true } });
    const afterSilence = h.controller.getSnapshot();
    expect(h.voice.start({ kind: 'field_answer', origin: h.targeted() })).toBe(true);
    h.finish({ status: 'completed', finalText: '13 by 90' });
    await Promise.resolve();
    expect(h.controller.getSnapshot()).toMatchObject({ phase: 'manual_field_entry', correctionAttempts: { bp: 2 } });
    expect(afterSilence).toMatchObject({ phase: 'asking_missing', correctionAttempts: { bp: 1 } });
  });

  it('moves to keypad after one unsuccessful voice correction following a rejected read-back', async () => {
    const h = harness();
    await h.controller.submitTranscript('BP 130/90', 'typed', h.context());
    h.controller.continue(h.context());
    const prompt = h.controller.getSnapshot().engine!.activePrompt!;
    h.controller.confirm({ ...prompt, response: 'नहीं' });
    expect(h.voice.start({ kind: 'field_answer', origin: h.targeted() })).toBe(true);
    h.emit({ status: 'listening', runCount: 3 });
    expect(h.controller.getSnapshot().phase).toBe('correcting');
    h.finish({ status: 'error', error: { code: 'no-speech', recoverable: true } });
    expect(h.controller.getSnapshot().phase).toBe('manual_field_entry');
    expect(h.voice.start({ kind: 'field_answer', origin: h.targeted() })).toBe(false);
  });

  it('retains editable voice recovery when a failed correction switches to the keypad', async () => {
    const h = harness();
    await h.controller.submitTranscript('BP 130/90', 'typed', h.context());
    h.controller.continue(h.context());
    const prompt = h.controller.getSnapshot().engine!.activePrompt!;
    h.controller.confirm({ ...prompt, response: 'नहीं' });
    const view = () => <CorrectionScreen snapshot={h.controller.getSnapshot()} controller={h.controller} voice={h.voice} />;
    const ui = render(view());
    await waitFor(() => expect(h.synthesis.speak).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: voiceCopy.labels.correction }));
    await act(async () => h.finish({
      status: 'error', finalText: 'BP 120', interimText: 'by 80', error: { code: 'network', recoverable: true },
    }));
    ui.rerender(view());
    expect(h.controller.getSnapshot().phase).toBe('manual_field_entry');
    expect(screen.queryByRole('button', { name: voiceCopy.labels.correction })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: voiceCopy.recoveredUse }));
    const answer = screen.getByRole('textbox', { name: 'सही जानकारी लिखें' });
    expect(answer).toHaveValue('BP 120 by 80');
    expect(h.controller.getSnapshot().engine?.visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    await act(async () => fireEvent.submit(answer.closest('form')!));
    expect(h.controller.getSnapshot().engine?.visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });
    expect(h.controller.getSnapshot().engine?.visit.bp.state).toBe('needs_confirmation');
  });

  it('lets the user edit and submit a recovered read-back response before confirming', async () => {
    const h = harness();
    await h.controller.submitTranscript('BP 130/90', 'typed', h.context());
    h.controller.continue(h.context());
    render(<ConfirmationScreen snapshot={h.controller.getSnapshot()} controller={h.controller}
      synthesis={h.synthesis} voice={h.voice} />);
    fireEvent.click(screen.getByRole('button', { name: voiceCopy.labels.confirmation }));
    await act(async () => h.finish({ status: 'completed', finalText: 'हाँ', interimText: 'नहीं' }));
    expect(h.controller.getSnapshot().engine?.visit.bp.state).toBe('needs_confirmation');
    fireEvent.click(screen.getByRole('button', { name: voiceCopy.recoveredUse }));
    const answer = screen.getByRole('textbox', { name: 'अपना जवाब लिखें' });
    expect(answer).toHaveValue('हाँ नहीं');
    fireEvent.click(screen.getByRole('button', { name: 'जवाब दें' }));
    expect(h.controller.getSnapshot().engine?.visit.bp.state).toBe('needs_confirmation');
    fireEvent.change(answer, { target: { value: 'हाँ' } });
    fireEvent.click(screen.getByRole('button', { name: 'जवाब दें' }));
    expect(h.controller.getSnapshot().engine?.visit.bp.state).toBe('confirmed');
  });

  it('can cancel on the first connecting screen and ignores delayed browser callbacks', async () => {
    const h = harness();
    render(<Capture snapshot={h.controller.getSnapshot()} controller={h.controller} voice={h.voice} />);
    fireEvent.click(screen.getByRole('button', { name: voiceCopy.labels.start }));
    fireEvent.click(screen.getByRole('button', { name: 'रद्द करें' }));
    expect(h.recognizer.isActive()).toBe(false);
    await act(async () => h.finish({ status: 'completed', finalText: 'BP 130/90' }));
    expect(h.controller.getSnapshot().phase).toBe('ready');
    expect(screen.getByRole('button', { name: voiceCopy.labels.start })).toBeEnabled();
  });
});
