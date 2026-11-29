// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { useSyncExternalStore } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Capture } from '../../src/features/capture/Capture';
import { CorrectionScreen } from '../../src/features/confirmation/CorrectionScreen';
import { MicControl } from '../../src/features/voice/MicControl';
import type { ListeningContext, VoiceCapture, VoiceCaptureState } from '../../src/features/voice/contracts';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type { VisitController } from '../../src/features/visit-workflow/contracts';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { createWorkingDraft } from '../../src/domain/draft';
import { parseVisit } from '../../src/domain/parser/parseVisit';
import { captureCopy } from '../../src/i18n/capture';
import { confirmationHi } from '../../src/i18n/confirmation';
import { setLang } from '../../src/i18n/locale';
import { voiceCopy } from '../../src/i18n/voice';
import type { RecordingSnapshot } from '../../src/services/speech/contracts';
import { checkLocalSpeech } from '../../src/services/speech/localStatus';

function makeController(consent: 'granted' | 'declined' = 'granted'): VisitController {
  const controller = createVisitController({ clock: fixedClock });
  controller.start(createBeneficiaries(fixedClock)[0]!, consent);
  return controller;
}

function LiveCapture({ controller, voice }: { controller: VisitController; voice?: VoiceCapture }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return <Capture snapshot={snapshot} controller={controller} voice={voice} />;
}

function LiveCorrection({ controller, voice }: { controller: VisitController; voice?: VoiceCapture }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return <CorrectionScreen snapshot={snapshot} controller={controller} voice={voice} />;
}

function fakeVoice(initial: Partial<VoiceCaptureState> = {}): VoiceCapture & { set: (patch: Partial<VoiceCaptureState>) => void } {
  let state: VoiceCaptureState = {
    availability: 'available',
    recording: null,
    listening: null,
    visit: null,
    failures: 0,
    recoveredText: null,
    recoveredContext: null,
    ...initial,
  };
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: vi.fn(() => true),
    stop: vi.fn(),
    cancel: vi.fn(),
    speak: vi.fn(async () => undefined),
    clearRecovered: vi.fn(),
    set(patch) {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener());
    },
  };
}

function recording(patch: Partial<RecordingSnapshot> = {}): RecordingSnapshot {
  return {
    recordingId: 'rec-1',
    status: 'completed',
    finalText: '',
    interimText: '',
    soundDetected: null,
    elapsedMs: 1200,
    runCount: 1,
    endReason: 'stopped',
    error: null,
    ...patch,
  };
}

afterEach(async () => {
  cleanup();
  setLang('hi');
  if (typeof MediaRecorder === 'function') {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
    await checkLocalSpeech();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Capture guided UX (checklist, speaking example, quick-assist chips)', () => {
  it('updates the live 5-field checklist dynamically as transcriptInput changes and keeps one textbox', async () => {
    const user = userEvent.setup();
    const controller = makeController();
    render(<LiveCapture controller={controller} />);

    const checklist = screen.getByRole('list', { name: captureCopy.checklistTitle });
    const pills = within(checklist).getAllByRole('button');
    expect(pills).toHaveLength(5);

    expect(pills[0]).toHaveAttribute('data-field', 'monthsPregnant');
    expect(pills[0]).toHaveTextContent('○');
    expect(pills[0]).toHaveTextContent('बाकी');
    expect(pills[1]).toHaveAttribute('data-field', 'bp');
    expect(pills[1]).toHaveTextContent('बाकी');
    expect(pills[2]).toHaveAttribute('data-field', 'followUpDate');
    expect(pills[2]).toHaveTextContent('बाकी');
    expect(pills[3]).toHaveAttribute('data-field', 'symptoms');
    expect(pills[3]).toHaveTextContent('वैकल्पिक');
    expect(pills[4]).toHaveAttribute('data-field', 'medicinesGiven');
    expect(pills[4]).toHaveTextContent('वैकल्पिक');

    const textbox = screen.getByRole('textbox');
    await user.type(textbox, '7 महीने, BP 130/90, पैरों में सूजन है, IFA दे दिया, एक हफ्ते बाद अगली जाँच है');

    expect(pills[0]).toHaveAttribute('data-state', 'ready');
    expect(pills[0]).toHaveTextContent('✓');
    expect(pills[0]).toHaveTextContent('7 महीने');
    expect(pills[1]).toHaveAttribute('data-state', 'ready');
    expect(pills[1]).toHaveTextContent('130/90');
    expect(pills[2]).toHaveAttribute('data-state', 'ready');
    expect(pills[2]).toHaveTextContent('✓');
    expect(pills[3]).toHaveAttribute('data-state', 'ready');
    expect(pills[3]).toHaveTextContent('सूजन');
    expect(pills[4]).toHaveAttribute('data-state', 'ready');
    expect(pills[4]).toHaveTextContent('IFA');

    // Invalid BP shows attention state (!).
    await user.clear(textbox);
    await user.type(textbox, 'BP 13/90');
    expect(pills[1]).toHaveAttribute('data-state', 'attention');
    expect(pills[1]).toHaveTextContent('!');
    expect(pills[1]).toHaveTextContent(captureCopy.fieldNeedsCheck);
  });

  it('retains previously confirmed or extracted fields when returning to Capture', async () => {
    const controller = makeController();
    const ctx = controller.getSnapshot().context!;
    await controller.submitTranscript('BP 130 by 90, 7 mahine', 'typed', ctx);
    controller.continue(ctx);
    const prompt = controller.getSnapshot().engine!.activePrompt!;
    expect(prompt.field).toBe('bp');
    controller.confirm({ ...prompt, response: 'हाँ' });
    controller.returnToCapture(ctx);
    controller.setTranscriptInput('', ctx);

    render(<LiveCapture controller={controller} />);
    const checklist = screen.getByRole('list', { name: captureCopy.checklistTitle });
    const bpPill = within(checklist).getByRole('button', { name: /ब्लड प्रेशर/ });
    const monthsPill = within(checklist).getByRole('button', { name: /गर्भावस्था/ });
    expect(bpPill).toHaveAttribute('data-state', 'ready');
    expect(bpPill).toHaveTextContent('130/90');
    expect(monthsPill).toHaveAttribute('data-state', 'ready');
    expect(monthsPill).toHaveTextContent('7 महीने');
  });

  it('calls editField when clicking a required pill and focuses transcript when clicking an optional pill', async () => {
    const user = userEvent.setup();
    const controller = makeController();
    const editSpy = vi.spyOn(controller, 'editField');
    render(<LiveCapture controller={controller} />);

    const checklist = screen.getByRole('list', { name: captureCopy.checklistTitle });
    await user.click(within(checklist).getByRole('button', { name: /लक्षण/ }));
    expect(editSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveFocus();

    await user.click(within(checklist).getByRole('button', { name: /अगली मुलाक़ात/ }));
    expect(editSpy).toHaveBeenCalledWith('followUpDate', expect.objectContaining({ beneficiaryId: 'P01' }));
    expect(controller.getSnapshot().editingField).toBe('followUpDate');
  });

  it('toggles quick-assist chip phrases via setTranscriptInput with aria-pressed and never calls submitTranscript', async () => {
    const user = userEvent.setup();
    const controller = makeController();
    const setSpy = vi.spyOn(controller, 'setTranscriptInput');
    const submitSpy = vi.spyOn(controller, 'submitTranscript');
    render(<LiveCapture controller={controller} />);

    const summary = screen.getByText(captureCopy.quickAddTitle);
    const details = summary.closest('details')!;
    expect(details).not.toHaveAttribute('open');
    await user.click(summary);
    expect(details).toHaveAttribute('open');

    const feverChip = screen.getByRole('button', { name: 'बुखार' });
    const ifaChip = screen.getByRole('button', { name: 'IFA दी' });
    expect(feverChip).toHaveAttribute('aria-pressed', 'false');

    await user.click(feverChip);
    expect(setSpy).toHaveBeenCalledWith('बुखार है।', expect.objectContaining({ beneficiaryId: 'P01' }));
    expect(feverChip).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox')).toHaveValue('बुखार है।');

    await user.click(ifaChip);
    expect(ifaChip).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox')).toHaveValue('बुखार है। IFA दे दिया है।');

    // Toggle fever back off cleanly.
    await user.click(feverChip);
    expect(feverChip).toHaveAttribute('aria-pressed', 'false');
    expect(ifaChip).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox')).toHaveValue('IFA दे दिया है।');
    expect(submitSpy).not.toHaveBeenCalled();
  });

  it('parses every quick-assist phrase cleanly with parseVisit', () => {
    const draft = createWorkingDraft(createBeneficiaries(fixedClock)[0]!, { clock: fixedClock, createId: () => 'd1' });

    for (const lang of ['hi', 'en'] as const) {
      setLang(lang);
      for (const chip of captureCopy.quickAddChips) {
        const result = parseVisit(chip.phrase, { draft, source: 'typed' });
        if (chip.group === 'symptoms') expect(result.fields.symptoms.state, chip.phrase).toBe('needs_confirmation');
        if (chip.group === 'medicines') expect(result.fields.medicinesGiven.state, chip.phrase).toBe('needs_confirmation');
        if (chip.group === 'followUp') expect(result.fields.followUpDate.state, chip.phrase).toBe('needs_confirmation');
      }
    }
  });
});

describe('CorrectionScreen quick follow-up chips', () => {
  it('shows 3 quick follow-up buttons only for followUpDate, disables while busy, and routes to Confirmation read-back', async () => {
    const user = userEvent.setup();
    let resolveTargeted!: (value: ReturnType<typeof parseVisit>['fields']['followUpDate'] extends never ? never : never) => void;
    const baseController = createVisitController({ clock: fixedClock });
    const spySubmit = vi.spyOn(baseController, 'submitCorrection');
    baseController.start(createBeneficiaries(fixedClock)[0]!, 'granted');
    const ctx = baseController.getSnapshot().context!;
    baseController.editField('bp', ctx);

    const { rerender } = render(<LiveCorrection controller={baseController} />);
    expect(screen.queryByRole('group', { name: confirmationHi.quickDatesLabel })).not.toBeInTheDocument();

    baseController.editField('followUpDate', ctx);
    rerender(<LiveCorrection controller={baseController} />);
    const group = screen.getByRole('group', { name: confirmationHi.quickDatesLabel });
    const buttons = within(group).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['1 हफ़्ते बाद', '2 हफ़्ते बाद', '1 महीने बाद']);

    await user.click(screen.getByRole('button', { name: '1 हफ़्ते बाद' }));
    expect(spySubmit).toHaveBeenCalledWith(
      'एक हफ्ते बाद',
      'typed',
      expect.objectContaining({ field: 'followUpDate' }),
    );
    await waitFor(() => expect(baseController.getSnapshot().phase).toBe('confirming'));
    expect(baseController.getSnapshot().engine?.visit.followUpDate.value).toBe('2026-12-04');
    expect(baseController.getSnapshot().engine?.visit.followUpDate.state).toBe('needs_confirmation');

    // Verify busy disables the quick-date buttons while an async targeted parse is in flight.
    const slowController = createVisitController({
      clock: fixedClock,
      parser: {
        full: parseVisit,
        targeted: () => new Promise((resolve) => { resolveTargeted = resolve as never; }),
      },
    });
    slowController.start(createBeneficiaries(fixedClock)[0]!, 'granted');
    const slowCtx = slowController.getSnapshot().context!;
    slowController.editField('followUpDate', slowCtx);
    rerender(<LiveCorrection controller={slowController} />);

    await user.click(screen.getByRole('button', { name: '2 हफ़्ते बाद' }));
    expect(slowController.getSnapshot().phase).toBe('processing');
    expect(screen.getByRole('button', { name: '1 हफ़्ते बाद' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '2 हफ़्ते बाद' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '1 महीने बाद' })).toBeDisabled();
    void resolveTargeted;
  });
});

describe('MicControl model label, browser fallback tip, and alternatives', () => {
  const visitContext: ListeningContext = { kind: 'visit_summary' };

  it('shows calm local-voice status without exposing raw model IDs on Capture and hides fallback tip', async () => {
    vi.stubGlobal('MediaRecorder', function MockRecorder() { /* supported */ });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn() },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      available: true, state: 'ready', model: 'hindi-small-ct2',
    }), { status: 200 })));

    await act(async () => { await checkLocalSpeech(); });
    const voice = fakeVoice({
      listening: visitContext,
      recording: recording({ status: 'idle', provider: 'local' }),
    });
    render(<MicControl voice={voice} context={visitContext} label={voiceCopy.labels.start} />);

    expect(screen.getByTestId('speech-engine')).toHaveTextContent(voiceCopy.localEngine);
    expect(screen.getByTestId('speech-engine')).not.toHaveTextContent('hindi-small-ct2');
    expect(screen.queryByText(voiceCopy.browserFallbackTip)).not.toBeInTheDocument();
  });

  it('shows browser fallback tip when local speech is unavailable and voice is available', () => {
    const voice = fakeVoice();
    render(<MicControl voice={voice} context={visitContext} label={voiceCopy.labels.start} />);
    expect(screen.getByTestId('speech-engine')).toHaveTextContent(voiceCopy.browserEngine);
    expect(screen.getByText(voiceCopy.browserFallbackTip)).toBeVisible();
  });

  it('renders deduplicated browser alternatives and invokes onRecovered only when clicked', async () => {
    const user = userEvent.setup();
    const onRecovered = vi.fn();
    const voice = fakeVoice({
      listening: visitContext,
      recording: recording({
        status: 'completed',
        provider: 'browser',
        finalText: 'सात महीने बीपी 13/90',
        alternatives: [
          { run: 1, resultIndex: 0, texts: ['सात महीने'] },
          { run: 1, resultIndex: 1, texts: ['बीपी 13/90', 'बीपी 130/90', 'बीपी 120/80'] },
        ],
      }),
    });
    render(<MicControl voice={voice} context={visitContext} label={voiceCopy.labels.start} onRecovered={onRecovered} />);

    const summary = screen.getByText(voiceCopy.alternativesTitle);
    await user.click(summary);
    const alt1 = screen.getByRole('button', { name: 'सात महीने बीपी 130/90' });
    const alt2 = screen.getByRole('button', { name: 'सात महीने बीपी 120/80' });
    expect(alt1).toBeVisible();
    expect(alt2).toBeVisible();
    expect(onRecovered).not.toHaveBeenCalled();

    await user.click(alt1);
    expect(onRecovered).toHaveBeenCalledExactlyOnceWith('सात महीने बीपी 130/90');
  });

  it('does not render alternatives when recording is active or has no distinct alternatives', () => {
    const onRecovered = vi.fn();
    const activeVoice = fakeVoice({
      listening: visitContext,
      recording: recording({
        status: 'listening',
        provider: 'browser',
        finalText: 'बीपी 13/90',
        alternatives: [{ run: 1, resultIndex: 0, texts: ['बीपी 13/90', 'बीपी 130/90'] }],
      }),
    });
    const { rerender } = render(
      <MicControl voice={activeVoice} context={visitContext} label={voiceCopy.labels.start} onRecovered={onRecovered} />,
    );
    expect(screen.queryByText(voiceCopy.alternativesTitle)).not.toBeInTheDocument();

    const duplicateVoice = fakeVoice({
      listening: visitContext,
      recording: recording({
        status: 'completed',
        provider: 'browser',
        finalText: 'बीपी 130/90',
        alternatives: [{ run: 1, resultIndex: 0, texts: ['बीपी 130/90', 'बीपी 130/90'] }],
      }),
    });
    rerender(
      <MicControl voice={duplicateVoice} context={visitContext} label={voiceCopy.labels.start} onRecovered={onRecovered} />,
    );
    expect(screen.queryByText(voiceCopy.alternativesTitle)).not.toBeInTheDocument();
  });

  it('switches new Capture, MicControl, and CorrectionScreen labels cleanly when language changes to English', async () => {
    const user = userEvent.setup();
    setLang('en');
    const controller = makeController();
    const ctx = controller.getSnapshot().context!;
    const { rerender } = render(<LiveCapture controller={controller} voice={fakeVoice()} />);
    expect(screen.getByRole('list', { name: '5 visit details checklist' })).toBeVisible();
    await user.click(screen.getByText('Quick add (1 tap)'));
    expect(screen.getByRole('button', { name: 'Fever' })).toBeVisible();
    expect(screen.getByText(voiceCopy.browserFallbackTip)).toBeVisible();

    controller.editField('followUpDate', ctx);
    rerender(<LiveCorrection controller={controller} />);
    expect(screen.getByRole('button', { name: 'In 1 week' })).toBeVisible();
  });
});
