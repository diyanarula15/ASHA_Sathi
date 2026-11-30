// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/app/App';
import { resolveDirectBeneficiaryUtterance } from '../../src/domain/assistantCore';
import { interpretConfirmationResponse } from '../../src/domain/confirmation';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { hi } from '../../src/i18n';
import { captureCopy } from '../../src/i18n/capture';
import { confirmationHi } from '../../src/i18n/confirmation';
import { setLang } from '../../src/i18n/locale';
import { p0Copy } from '../../src/i18n/p0';
import { persistenceCopy } from '../../src/i18n/persistence';
import { reviewCopy } from '../../src/i18n/review';
import { formatVisitHandoffSummary } from '../../src/features/visit-review/visitSummaryShare';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import type { LiveRecognizer, RecordingSnapshot, SpeechSynthesisProvider } from '../../src/services/speech/contracts';
import {
  ASSISTANT_AUTO_LISTEN_MS,
  ASSISTANT_CLARIFICATION_RELISTEN_MS,
  ASSISTANT_HANDOFF_MS,
  ASSISTANT_HANDOFF_TTS_MAX_MS,
  CAPTURE_AUTO_ARM_MS,
  CONFIRMATION_AUTO_ARM_MS,
  CONFIRMATION_TTS_MAX_WAIT_MS,
  EXTRACTED_HANDOFF_MS,
  OPTIONAL_HANDOFF_MS,
  isHandsFreeVoiceEnabled,
  setHandsFreeVoiceEnabled,
} from '../../src/services/speech/handsFree';
import { SpeechSynthesisFailure } from '../../src/services/speech/synthesis';

function createControlledVoice(options?: {
  initialConsentGranted?: boolean;
  speakMode?: 'instant' | 'manual' | 'hang' | 'fail';
}) {
  const repository = createLocalVisitRepository({ clock: fixedClock });
  const controller = createVisitController({ clock: fixedClock, persistence: repository });
  if (options?.initialConsentGranted !== false) {
    controller.grantConsent?.();
  }

  let active = false;
  let onUpdate: ((snap: RecordingSnapshot) => void) | null = null;
  let activeContext: string | undefined;
  const startedContexts: Array<string | undefined> = [];

  const recognizer: LiveRecognizer = {
    start: vi.fn((opts, update) => {
      active = true;
      onUpdate = update;
      activeContext = opts.context;
      startedContexts.push(opts.context);
      update({
        recordingId: opts.recordingId,
        status: 'listening',
        finalText: '',
        interimText: '',
        soundDetected: null,
        audioLevel: 0.25,
        elapsedMs: 10,
        runCount: 1,
        endReason: null,
        error: null,
      });
      return true;
    }),
    stop: vi.fn(() => {
      active = false;
    }),
    cancel: vi.fn(() => {
      active = false;
      onUpdate = null;
    }),
    isActive: () => active,
  };

  let pendingSpeakResolve: (() => void) | null = null;
  const synthesis: SpeechSynthesisProvider = {
    getVoices: () => [{ id: 'hi', language: 'hi-IN', name: 'Hindi' }],
    speak: vi.fn(() => {
      if (options?.speakMode === 'hang') return new Promise<void>(() => {});
      if (options?.speakMode === 'fail') return Promise.reject(new SpeechSynthesisFailure('HINDI_VOICE_UNAVAILABLE'));
      if (options?.speakMode === 'manual') {
        return new Promise<void>((resolve) => { pendingSpeakResolve = resolve; });
      }
      return Promise.resolve();
    }),
    cancel: vi.fn(() => {
      pendingSpeakResolve?.();
      pendingSpeakResolve = null;
    }),
  };

  const voice = createVoiceCapture({
    recognizer,
    synthesis,
    controller,
    isOnline: () => true,
    capabilities: () => ({
      recognition: 'standard',
      recognitionSupported: true,
      synthesisSupported: true,
      hindiVoiceAvailable: true,
    }),
    createId: () => `rec-${startedContexts.length + 1}`,
  });

  const emitFinal = (text: string) => {
    if (!onUpdate) throw new Error('No active recognizer session');
    const cb = onUpdate;
    active = false;
    onUpdate = null;
    cb({
      recordingId: `rec-${startedContexts.length}`,
      status: 'completed',
      finalText: text,
      interimText: '',
      soundDetected: true,
      audioLevel: 0,
      elapsedMs: 400,
      runCount: 1,
      endReason: 'silence',
      error: null,
    });
  };

  const resolveSpeak = () => {
    const fn = pendingSpeakResolve;
    pendingSpeakResolve = null;
    fn?.();
  };

  return {
    repository,
    controller,
    voice,
    synthesis,
    recognizer,
    startedContexts,
    getActiveContext: () => activeContext,
    emitFinal,
    resolveSpeak,
  };
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  setLang('hi');
  setHandsFreeVoiceEnabled(true);
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('Hands-Free Voice-to-Visit Automation', () => {
  it('resolves bare spoken beneficiary names safely without hijacking unrelated sentences', () => {
    const beneficiaries = createBeneficiaries(fixedClock);

    expect(resolveDirectBeneficiaryUtterance('मीना देवी', beneficiaries)).toMatchObject({
      status: 'unique',
      beneficiary: { id: 'P04' },
    });
    expect(resolveDirectBeneficiaryUtterance('Meena', beneficiaries)).toMatchObject({
      status: 'unique',
      beneficiary: { id: 'P04' },
    });
    expect(resolveDirectBeneficiaryUtterance('कमला जी', beneficiaries)).toMatchObject({
      status: 'unique',
      beneficiary: { id: 'P02' },
    });
    expect(resolveDirectBeneficiaryUtterance('रमेश वाली सुनीता', beneficiaries)).toMatchObject({
      status: 'unique',
      beneficiary: { id: 'P01' },
    });
    expect(resolveDirectBeneficiaryUtterance('सुनीता देवी', beneficiaries)).toMatchObject({
      status: 'ambiguous',
      matches: expect.arrayContaining([
        expect.objectContaining({ id: 'P01' }),
        expect.objectContaining({ id: 'P05' }),
      ]),
    });

    // Sentences containing unrelated tokens (even with "आशा") must never falsely open a beneficiary.
    expect(resolveDirectBeneficiaryUtterance('आशा कार्यकर्ता', beneficiaries)).toEqual({ status: 'none' });
    expect(resolveDirectBeneficiaryUtterance('आशा से बात करो', beneficiaries)).toEqual({ status: 'none' });
    expect(resolveDirectBeneficiaryUtterance('मौसम कैसा है', beneficiaries)).toEqual({ status: 'none' });
    expect(resolveDirectBeneficiaryUtterance('अज्ञात वाक्य', beneficiaries)).toEqual({ status: 'none' });
  });

  it('runs complete 1-tap hands-free voice-to-visit: open assistant -> auto-listen -> bare name -> verified handoff -> Capture -> auto-arm clinical mic -> extract', async () => {
    vi.useFakeTimers();
    const h = createControlledVoice();
    render(<App clock={fixedClock} repository={h.repository} controller={h.controller} voice={h.voice} synthesis={h.synthesis} />);

    // Single tap on the Assistant trigger button.
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(h.startedContexts).toHaveLength(0);

    // After sheet glide buffer, Assistant mic starts listening automatically.
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_AUTO_LISTEN_MS + 20); });
    expect(h.startedContexts).toEqual(['assistant']);
    expect(screen.getByRole('button', { name: p0Copy.assistant.stopMic })).toBeVisible();

    // Speak bare patient name "मीना देवी" — enters verified handoff countdown without immediate teleport.
    await act(async () => { h.emitFinal('मीना देवी'); });
    expect(screen.getByTestId('assistant-handoff-progress')).toBeVisible();
    expect(screen.queryByTestId('working-draft')).not.toBeInTheDocument();

    // After verified handoff delay, Assistant closes and Capture opens for P04 with auto-arming banner.
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_HANDOFF_MS + 50); });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P04');
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-phase', 'ready');
    expect(screen.getByTestId('hands-free-arming')).toBeVisible();

    // After echo-tail silence buffer, Capture auto-arms the clinical visit_summary microphone automatically!
    await act(async () => { await vi.advanceTimersByTimeAsync(CAPTURE_AUTO_ARM_MS + 50); });
    expect(h.startedContexts).toEqual(['assistant', 'visit_summary']);
    expect(screen.queryByTestId('hands-free-arming')).not.toBeInTheDocument();

    // Speak the full clinical note hands-free -> transitions directly to ExtractedReview.
    await act(async () => {
      h.emitFinal('सात महीने, BP 122 by 80, IFA दिया, एक हफ्ते बाद फॉलो अप');
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: 'निकाली गई जानकारी' })).toBeVisible();
  });

  it('never auto-picks duplicate Sunita Devi, auto-re-listens once for spoken clarification, then hands off to Capture + mic', async () => {
    vi.useFakeTimers();
    const h = createControlledVoice();
    render(<App clock={fixedClock} repository={h.repository} controller={h.controller} voice={h.voice} synthesis={h.synthesis} />);

    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_AUTO_LISTEN_MS + 20); });
    expect(h.startedContexts).toEqual(['assistant']);

    // Speaking "सुनीता देवी" must show mandatory clarification, never auto-open either Sunita.
    await act(async () => { h.emitFinal('सुनीता देवी'); });
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(p0Copy.assistant.clarificationPrompt)).toBeVisible();
    expect(screen.queryByTestId('working-draft')).not.toBeInTheDocument();

    // After clarification TTS + echo-tail pause, Assistant auto-re-listens once.
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_CLARIFICATION_RELISTEN_MS + 50); });
    expect(h.startedContexts).toEqual(['assistant', 'assistant']);

    // Speak "रमेश वाली" -> resolves uniquely to P01 -> verified handoff -> Capture -> clinical mic auto-arms.
    await act(async () => { h.emitFinal('रमेश वाली'); });
    expect(screen.getByTestId('assistant-handoff-progress')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_HANDOFF_MS + 50); });
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P01');

    await act(async () => { await vi.advanceTimersByTimeAsync(CAPTURE_AUTO_ARM_MS + 50); });
    expect(h.startedContexts).toEqual(['assistant', 'assistant', 'visit_summary']);
  });

  it('lets the ASHA cancel auto-handoff with Stay, cancel Capture auto-arming with Stop, and toggle Hands-Free off in Settings', async () => {
    vi.useFakeTimers();
    const h = createControlledVoice();
    render(<App clock={fixedClock} repository={h.repository} controller={h.controller} voice={h.voice} synthesis={h.synthesis} />);

    // 1. Cancel auto-handoff via Stay button
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_AUTO_LISTEN_MS + 20); });
    await act(async () => { h.emitFinal('मीना देवी'); });
    expect(screen.getByTestId('assistant-handoff-progress')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.stayHere }));
    expect(screen.queryByTestId('assistant-handoff-progress')).not.toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_HANDOFF_MS + 500); });
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(screen.queryByTestId('working-draft')).not.toBeInTheDocument();

    // 2. Now open via a fresh command and cancel Capture's 650ms pre-roll banner
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.startMic }));
    });
    await act(async () => { h.emitFinal('कविता नहीं मीना देवी'); });
    // Negated phrase rejected safely; speak clean name
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.startMic }));
    });
    await act(async () => { h.emitFinal('मीना देवी'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_HANDOFF_MS + 50); });
    const banner = screen.getByTestId('hands-free-arming');
    fireEvent.click(within(banner).getByRole('button', { name: p0Copy.assistant.captureCancelArm }));
    expect(screen.queryByTestId('hands-free-arming')).not.toBeInTheDocument();

    const countBeforeWait = h.startedContexts.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(CAPTURE_AUTO_ARM_MS + 500); });
    expect(h.startedContexts).toHaveLength(countBeforeWait);

    // 3. Disable Hands-free in Settings -> opening Assistant does not auto-listen
    fireEvent.click(screen.getByRole('button', { name: new RegExp(hi.back) }));
    fireEvent.click(screen.getByRole('button', { name: hi.settings }));
    const hfSwitch = screen.getByRole('switch', { name: p0Copy.assistant.handsFreeLabel });
    expect(hfSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(hfSwitch);
    expect(hfSwitch).toHaveAttribute('aria-checked', 'false');
    expect(isHandsFreeVoiceEnabled()).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_AUTO_LISTEN_MS + 500); });
    expect(h.startedContexts).toHaveLength(countBeforeWait);
  });

  it('preserves DraftSwitchDialog guard when switching patients hands-free and only arms mic after explicit discard', async () => {
    vi.useFakeTimers();
    const h = createControlledVoice();
    render(<App clock={fixedClock} repository={h.repository} controller={h.controller} voice={h.voice} synthesis={h.synthesis} />);

    // Start draft for P01 first, then return to Today
    fireEvent.click(document.querySelector('button[data-beneficiary-id="P01"]')!);
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P01');
    fireEvent.click(screen.getByRole('button', { name: new RegExp(hi.back) }));

    // Use hands-free voice to open P04 -> must show DraftSwitchDialog, never silently discard P01
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_AUTO_LISTEN_MS + 20); });
    await act(async () => { h.emitFinal('मीना देवी'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_HANDOFF_MS + 50); });

    const switchDialog = screen.getByRole('dialog');
    expect(within(switchDialog).getByRole('button', { name: 'पुराना ड्राफ्ट जारी रखें' })).toBeVisible();
    // Wait past auto-arm timeout while dialog is open -> mic must NOT start!
    await act(async () => { await vi.advanceTimersByTimeAsync(CAPTURE_AUTO_ARM_MS + 500); });
    expect(h.startedContexts).toEqual(['assistant']);

    // Explicitly discard old draft and start P04 -> now P04 opens and auto-arms Capture mic!
    fireEvent.click(within(switchDialog).getByRole('button', { name: 'ड्राफ्ट हटाकर बदलें' }));
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P04');
    expect(screen.getByTestId('hands-free-arming')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(CAPTURE_AUTO_ARM_MS + 50); });
    expect(h.startedContexts).toEqual(['assistant', 'visit_summary']);
  });

  it('tapping a verified clarification candidate flows directly into Capture and auto-arms the clinical mic', async () => {
    vi.useFakeTimers();
    const h = createControlledVoice();
    render(<App clock={fixedClock} repository={h.repository} controller={h.controller} voice={h.voice} synthesis={h.synthesis} />);

    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_AUTO_LISTEN_MS + 20); });
    await act(async () => { h.emitFinal('सुनीता देवी'); });

    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /रमेश · घर 12/ }));
    expect(screen.getByTestId('assistant-handoff-progress')).toBeVisible();

    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_HANDOFF_MS + 50); });
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P01');
    expect(screen.getByTestId('hands-free-arming')).toBeVisible();

    await act(async () => { await vi.advanceTimersByTimeAsync(CAPTURE_AUTO_ARM_MS + 50); });
    expect(h.startedContexts).toEqual(['assistant', 'visit_summary']);
  });

  it('waits for Assistant TTS before handoff (zero speaker feedback) and never deadlocks if TTS hangs', async () => {
    vi.useFakeTimers();
    const h = createControlledVoice({ speakMode: 'hang' });
    render(<App clock={fixedClock} repository={h.repository} controller={h.controller} voice={h.voice} synthesis={h.synthesis} />);

    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_AUTO_LISTEN_MS + 20); });
    await act(async () => { h.emitFinal('मीना देवी'); });

    // At 1.4s while TTS is still pending, stays on handoff card so speaker audio doesn't bleed into Capture mic.
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_HANDOFF_MS + 100); });
    expect(screen.getByTestId('assistant-handoff-progress')).toBeVisible();
    expect(screen.queryByTestId('working-draft')).not.toBeInTheDocument();

    // At max TTS ceiling (3.2s), proceeds cleanly without deadlocking!
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_HANDOFF_TTS_MAX_MS); });
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P04');
  });

  it('completes the hands-free confirmation loop across all 3 required fields without speaker-to-mic feedback', async () => {
    vi.useFakeTimers();
    const h = createControlledVoice({ speakMode: 'manual' });
    render(<App clock={fixedClock} repository={h.repository} controller={h.controller} voice={h.voice} synthesis={h.synthesis} />);

    // Open Meena Devi (P04) and enter a full clinical note with elevated BP + headache + IFA + follow-up.
    fireEvent.click(document.querySelector('button[data-beneficiary-id="P04"]')!);
    fireEvent.click(screen.getByText(captureCopy.manualSectionTitle));
    fireEvent.change(screen.getByLabelText(captureCopy.transcriptLabel), {
      target: { value: 'सात महीने, BP 148 by 96, सिर दर्द है, IFA दे दिया, एक हफ्ते बाद अगली जाँच' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: captureCopy.submit }));
      await Promise.resolve();
    });

    // Proceed from ExtractedReview into ConfirmationScreen (BP prompt).
    fireEvent.click(screen.getByRole('button', { name: captureCopy.continue }));
    expect(screen.getByRole('heading', { name: confirmationHi.fieldLabels.bp })).toBeVisible();

    // While TTS is still speaking, mic MUST NOT auto-arm and banner MUST NOT appear (zero speaker-to-mic feedback).
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 400); });
    expect(h.startedContexts).toEqual([]);
    expect(screen.queryByTestId('confirmation-autoarm')).not.toBeInTheDocument();

    // Once TTS finishes cleanly, echo-tail banner appears and mic auto-arms after CONFIRMATION_AUTO_ARM_MS.
    await act(async () => {
      h.resolveSpeak();
      await Promise.resolve();
    });
    expect(screen.getByTestId('confirmation-autoarm')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 20); });
    expect(h.startedContexts).toEqual(['confirmation']);
    expect(screen.queryByTestId('confirmation-autoarm')).not.toBeInTheDocument();

    // Speak "हाँ" -> confirms BP and advances to Pregnancy duration (monthsPregnant).
    await act(async () => {
      h.emitFinal('हाँ');
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: confirmationHi.fieldLabels.monthsPregnant })).toBeVisible();

    // Resolve TTS -> wait echo-tail -> auto-arm -> speak "हाँ" -> advances to Follow-up date.
    await act(async () => {
      h.resolveSpeak();
      await Promise.resolve();
    });
    expect(screen.getByTestId('confirmation-autoarm')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 20); });
    expect(h.startedContexts).toEqual(['confirmation', 'confirmation']);
    await act(async () => {
      h.emitFinal('हाँ');
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: confirmationHi.fieldLabels.followUpDate })).toBeVisible();

    // Resolve TTS -> wait echo-tail -> auto-arm -> speak "हाँ" -> advances to Optional Review.
    await act(async () => {
      h.resolveSpeak();
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 20); });
    expect(h.startedContexts).toEqual(['confirmation', 'confirmation', 'confirmation']);
    await act(async () => {
      h.emitFinal('हाँ');
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: reviewCopy.optionalHeading })).toBeVisible();
  });

  it('guards confirmation auto-arm against ambiguous speech loops, manual stop, and disabled Hands-Free', async () => {
    vi.useFakeTimers();
    const h = createControlledVoice({ speakMode: 'manual' });
    render(<App clock={fixedClock} repository={h.repository} controller={h.controller} voice={h.voice} synthesis={h.synthesis} />);

    fireEvent.click(document.querySelector('button[data-beneficiary-id="P04"]')!);
    fireEvent.click(screen.getByText(captureCopy.manualSectionTitle));
    fireEvent.change(screen.getByLabelText(captureCopy.transcriptLabel), {
      target: { value: 'सात महीने, BP 120 by 80, IFA दिया, एक हफ्ते बाद अगली जाँच' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: captureCopy.submit }));
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: captureCopy.continue }));

    // 1. Ambiguous spoken answer on BP must NOT auto-confirm and must NOT re-arm infinitely.
    await act(async () => {
      h.resolveSpeak();
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 20); });
    expect(h.startedContexts).toEqual(['confirmation']);
    await act(async () => {
      h.emitFinal('शायद पता नहीं');
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: confirmationHi.fieldLabels.bp })).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 1000); });
    expect(h.startedContexts).toEqual(['confirmation']);

    // 2. Confirm BP manually -> advance to monthsPregnant -> cancel auto-arm via Stop button.
    fireEvent.click(screen.getByRole('button', { name: confirmationHi.correct }));
    expect(screen.getByRole('heading', { name: confirmationHi.fieldLabels.monthsPregnant })).toBeVisible();
    await act(async () => {
      h.resolveSpeak();
      await Promise.resolve();
    });
    const banner = screen.getByTestId('confirmation-autoarm');
    fireEvent.click(within(banner).getByRole('button', { name: confirmationHi.handsFreeStop }));
    expect(screen.queryByTestId('confirmation-autoarm')).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 600); });
    expect(h.startedContexts).toEqual(['confirmation']);

    // 3. Disable Hands-Free -> confirm monthsPregnant -> followUpDate must NOT auto-arm after TTS finishes.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
      setHandsFreeVoiceEnabled(false);
    });
    fireEvent.click(screen.getByRole('button', { name: confirmationHi.correct }));
    expect(screen.getByRole('heading', { name: confirmationHi.fieldLabels.followUpDate })).toBeVisible();
    await act(async () => {
      h.resolveSpeak();
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 600); });
    expect(h.startedContexts).toEqual(['confirmation']);
    expect(screen.queryByTestId('confirmation-autoarm')).not.toBeInTheDocument();
  });

  it('keeps the entire 1-tap visit hands-free from Assistant through ExtractedReview, Confirmation, Correction, and OptionalReview to FinalReview', async () => {
    vi.useFakeTimers();
    const h = createControlledVoice();
    render(<App clock={fixedClock} repository={h.repository} controller={h.controller} voice={h.voice} synthesis={h.synthesis} />);

    // 1 tap: open Assistant -> auto-listen -> speak patient name -> auto-open Capture -> auto-arm mic
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_AUTO_LISTEN_MS + 20); });
    await act(async () => { h.emitFinal('मीना देवी'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_HANDOFF_MS + 50); });
    await act(async () => { await vi.advanceTimersByTimeAsync(CAPTURE_AUTO_ARM_MS + 50); });
    expect(h.startedContexts).toEqual(['assistant', 'visit_summary']);

    // Speak clinical summary -> lands on ExtractedReview with cancellable hands-free handoff
    await act(async () => {
      h.emitFinal('सात महीने, BP 148 by 96, सिर दर्द है, IFA दे दिया, एक हफ्ते बाद अगली जाँच');
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: 'निकाली गई जानकारी' })).toBeVisible();
    expect(screen.getByTestId('extracted-handoff')).toBeVisible();

    // Auto-advances into Confirmation (BP) with visible hands-free toggle ON
    await act(async () => { await vi.advanceTimersByTimeAsync(EXTRACTED_HANDOFF_MS + 50); });
    expect(screen.getByRole('heading', { name: confirmationHi.fieldLabels.bp })).toBeVisible();
    expect(screen.getByTestId('confirmation-handsfree-toggle')).toHaveAttribute('aria-checked', 'true');

    // Auto-arms BP confirmation -> say "नहीं" -> CorrectionScreen auto-arms hands-free mic!
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 40); });
    expect(h.startedContexts).toEqual(['assistant', 'visit_summary', 'confirmation']);
    await act(async () => {
      h.emitFinal('नहीं');
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: confirmationHi.invalidBP })).toBeVisible();
    expect(screen.getByTestId('correction-handsfree-toggle')).toHaveAttribute('aria-checked', 'true');
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 40); });
    expect(h.startedContexts).toEqual(['assistant', 'visit_summary', 'confirmation', 'bp']);

    // Speak corrected BP hands-free -> returns to Confirmation for BP -> auto-arms -> confirm all 3 fields
    await act(async () => {
      h.emitFinal('BP 140 by 92');
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: confirmationHi.fieldLabels.bp })).toBeVisible();

    for (const expectedHeading of [
      confirmationHi.fieldLabels.bp,
      confirmationHi.fieldLabels.monthsPregnant,
      confirmationHi.fieldLabels.followUpDate,
    ]) {
      expect(screen.getByRole('heading', { name: expectedHeading })).toBeVisible();
      await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 40); });
      await act(async () => {
        h.emitFinal('हा');
        await Promise.resolve();
      });
    }

    // Lands on OptionalReview with cancellable hands-free handoff -> glides to FinalReview (never auto-saves!)
    expect(screen.getByRole('heading', { name: reviewCopy.optionalHeading })).toBeVisible();
    expect(screen.getByTestId('optional-handoff')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(OPTIONAL_HANDOFF_MS + 50); });
    expect(screen.getByRole('heading', { name: reviewCopy.finalHeading })).toBeVisible();
    // Safety invariant: all 4 mandatory checkboxes remain unchecked and visit is NOT auto-saved.
    for (const checkbox of screen.getAllByRole('checkbox')) {
      expect(checkbox).not.toBeChecked();
    }
    expect(h.repository.getSnapshot()?.savedVisits).toHaveLength(0);
  });

  it('keeps ConfirmationScreen hands-free even when browser Hindi TTS is unavailable or hangs silently', async () => {
    vi.useFakeTimers();

    // Case A: TTS fails immediately with HINDI_VOICE_UNAVAILABLE -> still auto-arms confirmation mic!
    const failing = createControlledVoice({ speakMode: 'fail' });
    const ui = render(
      <App clock={fixedClock} repository={failing.repository} controller={failing.controller} voice={failing.voice} synthesis={failing.synthesis} />,
    );
    fireEvent.click(document.querySelector('button[data-beneficiary-id="P04"]')!);
    fireEvent.click(screen.getByText(captureCopy.manualSectionTitle));
    fireEvent.change(screen.getByLabelText(captureCopy.transcriptLabel), {
      target: { value: 'सात महीने, BP 120 by 80, एक हफ्ते बाद अगली जाँच' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: captureCopy.submit }));
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: captureCopy.continue }));
    expect(screen.getByRole('heading', { name: confirmationHi.fieldLabels.bp })).toBeVisible();

    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText(confirmationHi.writtenFallback)).toBeVisible();
    expect(screen.getByTestId('confirmation-autoarm')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 30); });
    expect(failing.startedContexts).toEqual(['confirmation']);
    ui.unmount();
    window.localStorage.clear();

    // Case B: TTS hangs silently (Chrome onend bug) -> recovers at CONFIRMATION_TTS_MAX_WAIT_MS and auto-arms!
    const hanging = createControlledVoice({ speakMode: 'hang' });
    render(
      <App clock={fixedClock} repository={hanging.repository} controller={hanging.controller} voice={hanging.voice} synthesis={hanging.synthesis} />,
    );
    fireEvent.click(document.querySelector('button[data-beneficiary-id="P04"]')!);
    fireEvent.click(screen.getByText(captureCopy.manualSectionTitle));
    fireEvent.change(screen.getByLabelText(captureCopy.transcriptLabel), {
      target: { value: 'सात महीने, BP 120 by 80, एक हफ्ते बाद अगली जाँच' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: captureCopy.submit }));
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: captureCopy.continue }));
    expect(screen.getByTestId('confirmation-speaking')).toBeVisible();
    expect(hanging.startedContexts).toEqual([]);

    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_TTS_MAX_WAIT_MS + 20); });
    expect(screen.getByTestId('confirmation-autoarm')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 30); });
    expect(hanging.startedContexts).toEqual(['confirmation']);

    // Inline toggle on ConfirmationScreen turns Hands-Free OFF and back ON cleanly (re-arming the current prompt).
    const inlineToggle = screen.getByTestId('confirmation-handsfree-toggle');
    expect(inlineToggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(inlineToggle);
    expect(inlineToggle).toHaveAttribute('aria-checked', 'false');
    expect(isHandsFreeVoiceEnabled()).toBe(false);
    await act(async () => { hanging.emitFinal('शायद'); await Promise.resolve(); });
    fireEvent.click(inlineToggle);
    expect(inlineToggle).toHaveAttribute('aria-checked', 'true');
    expect(isHandsFreeVoiceEnabled()).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(CONFIRMATION_AUTO_ARM_MS + 30); });
    expect(hanging.startedContexts).toEqual(['confirmation', 'confirmation']);

    // Verify Whisper Devanagari confirmation variants & conflict guard.
    expect(interpretConfirmationResponse('हा')).toBe('yes');
    expect(interpretConfirmationResponse('हाँ जी सही है')).toBe('yes');
    expect(interpretConfirmationResponse('बिल्कुल सही है')).toBe('yes');
    expect(interpretConfirmationResponse('नही है')).toBe('no');
    expect(interpretConfirmationResponse('हा नहीं')).toBe('ambiguous');
  });

  it('formats and shares/copies structured visit handoff summary on SessionReceipt and VisitHistory (flagged + fallback + EN)', async () => {
    vi.useFakeTimers();
    const h = createControlledVoice();
    render(<App clock={fixedClock} repository={h.repository} controller={h.controller} voice={h.voice} synthesis={h.synthesis} />);

    // Complete a flagged high-BP visit for Meena Devi (P04) to reach SessionReceipt.
    fireEvent.click(document.querySelector('button[data-beneficiary-id="P04"]')!);
    fireEvent.click(screen.getByText(captureCopy.manualSectionTitle));
    fireEvent.change(screen.getByLabelText(captureCopy.transcriptLabel), {
      target: { value: 'सात महीने, BP 148 by 96, सिर दर्द है, IFA दे दिया, एक हफ्ते बाद अगली जाँच' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: captureCopy.submit }));
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: captureCopy.continue }));
    fireEvent.click(screen.getByRole('button', { name: confirmationHi.correct }));
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    fireEvent.click(screen.getByRole('button', { name: confirmationHi.correct }));
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    fireEvent.click(screen.getByRole('button', { name: confirmationHi.correct }));
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    fireEvent.click(screen.getByRole('button', { name: reviewCopy.continue }));

    // Acknowledge all 4 FinalReview checkboxes and save.
    for (const checkbox of screen.getAllByRole('checkbox')) {
      fireEvent.click(checkbox);
    }
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: persistenceCopy.save }));
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: persistenceCopy.saved })).toBeVisible();

    // Flagged visit uses elevated ANM share label.
    const shareButton = screen.getByRole('button', { name: reviewCopy.shareFlaggedSummary });
    expect(shareButton).toBeVisible();

    const originalShare = Object.getOwnPropertyDescriptor(navigator, 'share');
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const originalExecCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');
    try {
      // Case A: Clipboard copy when navigator.share is unavailable.
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

      await act(async () => {
        fireEvent.click(shareButton);
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      const copiedText = String(writeText.mock.calls[0]?.[0] ?? '');
      expect(copiedText).toContain(reviewCopy.summaryTitle);
      expect(copiedText).toContain('⚠️');
      expect(copiedText).toContain('148/96 mmHg');
      expect(copiedText).toContain('मीना देवी');
      expect(copiedText).toContain('P04');
      expect(copiedText).toContain('सिर दर्द');
      expect(copiedText).toContain('IFA');
      expect(copiedText).toContain(reviewCopy.summaryDisclaimer);
      expect(screen.getByTestId('share-summary-feedback')).toHaveTextContent(reviewCopy.summaryCopied);

      // Case B: Web Share API succeeds.
      const shareMock = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'share', { value: shareMock, configurable: true });
      await act(async () => {
        fireEvent.click(shareButton);
        await Promise.resolve();
      });
      expect(shareMock).toHaveBeenCalledWith({ title: reviewCopy.summaryTitle, text: copiedText });
      expect(screen.getByTestId('share-summary-feedback')).toHaveTextContent(reviewCopy.summaryShared);

      // Case C: Web Share API cancelled by user (AbortError) -> clears banner silently, no error fallback.
      const abortErr = new Error('User cancelled');
      abortErr.name = 'AbortError';
      shareMock.mockRejectedValueOnce(abortErr);
      await act(async () => {
        fireEvent.click(shareButton);
        await Promise.resolve();
      });
      expect(screen.queryByTestId('share-summary-feedback')).not.toBeInTheDocument();
      expect(screen.queryByTestId('share-summary-fallback')).not.toBeInTheDocument();

      // Case D: Both Web Share and clipboard fail -> shows selectable <pre> fallback box.
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
        configurable: true,
      });
      Object.defineProperty(document, 'execCommand', { value: vi.fn().mockReturnValue(false), configurable: true });
      await act(async () => {
        fireEvent.click(shareButton);
        await Promise.resolve();
      });
      const fallback = screen.getByTestId('share-summary-fallback');
      expect(fallback).toBeVisible();
      expect(fallback).toHaveTextContent('148/96 mmHg');

      // Case E: Also available inside VisitDetail (opened from SessionReceipt -> openDetails).
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      fireEvent.click(screen.getByRole('button', { name: persistenceCopy.openDetails }));
      expect(screen.getByRole('heading', { name: persistenceCopy.details })).toBeVisible();
      const detailShareBtn = screen.getByRole('button', { name: reviewCopy.shareFlaggedSummary });
      await act(async () => {
        fireEvent.click(detailShareBtn);
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('share-summary-feedback')).toHaveTextContent(reviewCopy.summaryCopied);

      // Case F: English formatting works cleanly when language is switched to 'en'.
      const savedVisit = h.repository.getSnapshot()?.savedVisits[0];
      expect(savedVisit).toBeDefined();
      const beneficiary = createBeneficiaries(fixedClock).find((b) => b.id === 'P04');
      setLang('en');
      const enSummary = formatVisitHandoffSummary(savedVisit!, beneficiary, 'en');
      expect(enSummary).toContain(reviewCopy.summaryTitle);
      expect(enSummary).toContain(`⚠️ ${reviewCopy.summaryFlagHeader}:`);
      expect(enSummary).toContain('Meena Devi');
      expect(enSummary).toContain('148/96 mmHg');
      expect(enSummary).toContain('Status:');
      expect(enSummary).toContain(reviewCopy.summaryDisclaimer);
    } finally {
      if (originalShare) Object.defineProperty(navigator, 'share', originalShare);
      else Reflect.deleteProperty(navigator, 'share');
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
      if (originalExecCommand) Object.defineProperty(document, 'execCommand', originalExecCommand);
      else Reflect.deleteProperty(document, 'execCommand');
    }
  });
});
