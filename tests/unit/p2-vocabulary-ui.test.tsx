import { useSyncExternalStore } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Settings } from '../../src/app/Settings';
import { signIn, signOut } from '../../src/app/profile';
import {
  acknowledgeFinalReview, beginConfirmation, initializeEngine, respondToConfirmation,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { prepareRecordFinalization, processTranscript } from '../../src/domain/process';
import {
  compileClinicalAliases, selectActiveVocabulary, vocabularyScopeFor,
} from '../../src/domain/vocabulary';
import { VocabularyManager } from '../../src/features/vocabulary/VocabularyManager';
import type { AssistantCaptureOptions, VoiceCapture, VoiceCaptureState } from '../../src/features/voice/contracts';
import { fixedClock } from '../../src/fixtures/clock';
import { PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import { setLang } from '../../src/i18n/locale';
import { p2Copy } from '../../src/i18n/p2';
import type { LocalVisitRepository, PersistedWorkingDraft } from '../../src/services/persistence/contracts';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import type { RecordingSnapshot } from '../../src/services/speech/contracts';
import { checkLocalSpeech } from '../../src/services/speech/localStatus';

function storageHarness() {
  const records = new Map<string, string>();
  let failWrite = false;
  const storage = {
    getItem: vi.fn((key: string) => records.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      if (failWrite) throw new DOMException('Quota reached', 'QuotaExceededError');
      records.set(key, value);
    }),
  };
  const open = (clock = () => new Date('2026-11-27T04:31:00.000Z')) =>
    createLocalVisitRepository({ storage, clock });
  return {
    records,
    storage,
    open,
    setFailWrite: (value: boolean) => { failWrite = value; },
  };
}

function fakeVoice(initial: Partial<VoiceCaptureState> = {}): VoiceCapture & {
  set: (patch: Partial<VoiceCaptureState>) => void;
  emitAssistantUpdate: (snapshot: RecordingSnapshot) => void;
  emitAssistantFinal: (text: string) => void;
  lastAssistantOptions: () => AssistantCaptureOptions | null;
} {
  let state: VoiceCaptureState = {
    availability: 'available',
    recording: null,
    listening: null,
    visit: null,
    failures: 0,
    recoveredText: null,
    ...initial,
  };
  const listeners = new Set<() => void>();
  let activeAssistant: AssistantCaptureOptions | null = null;
  const voice: VoiceCapture & {
    set: (patch: Partial<VoiceCaptureState>) => void;
    emitAssistantUpdate: (snapshot: RecordingSnapshot) => void;
    emitAssistantFinal: (text: string) => void;
    lastAssistantOptions: () => AssistantCaptureOptions | null;
  } = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: vi.fn(() => true),
    stop: vi.fn(),
    cancel: vi.fn(),
    startAssistant: vi.fn((options: AssistantCaptureOptions) => {
      if (!options.consentGranted || (state.availability !== 'available' && state.availability !== 'no-consent')) {
        return false;
      }
      activeAssistant = options;
      return true;
    }),
    stopAssistant: vi.fn(),
    cancelAssistant: vi.fn(() => { activeAssistant = null; }),
    speak: vi.fn(async () => undefined),
    clearRecovered: vi.fn(),
    set(patch) {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener());
    },
    emitAssistantUpdate(snapshot) {
      activeAssistant?.onUpdate?.(snapshot);
    },
    emitAssistantFinal(text) {
      const cb = activeAssistant?.onFinal;
      activeAssistant = null;
      cb?.(text);
    },
    lastAssistantOptions: () => activeAssistant,
  };
  return voice;
}

const supportedCapabilities: SpeechCapabilities = {
  recognition: 'local',
  recognitionSupported: true,
  synthesisSupported: false,
  hindiVoiceAvailable: false,
};

const unsupportedCapabilities: SpeechCapabilities = {
  recognition: 'unsupported',
  recognitionSupported: false,
  synthesisSupported: false,
  hindiVoiceAvailable: false,
};

function ReactiveVocabHost({
  repository,
  scopeId = 'local-demo',
  voice,
  voiceConsent = 'granted',
  capabilities = supportedCapabilities,
  onGrantConsent,
}: {
  repository: LocalVisitRepository;
  scopeId?: string;
  voice?: VoiceCapture;
  voiceConsent?: 'unknown' | 'granted' | 'declined';
  capabilities?: SpeechCapabilities;
  onGrantConsent?: () => void;
}) {
  const snapshot = useSyncExternalStore(repository.subscribe, repository.getSnapshot, repository.getSnapshot);
  const vocabulary = selectActiveVocabulary(snapshot, scopeId);
  const beneficiaries = snapshot?.beneficiaries ?? [];
  return (
    <VocabularyManager
      beneficiaries={beneficiaries}
      vocabulary={vocabulary}
      repository={repository}
      voice={voice}
      voiceConsent={voiceConsent}
      capabilities={capabilities}
      onGrantConsent={onGrantConsent}
    />
  );
}

async function commitSampleVisit(repository: LocalVisitRepository) {
  const snapshot = repository.getSnapshot()!;
  const patient = snapshot.beneficiaries[0]!;
  const draft = createWorkingDraft(patient, { clock: fixedClock, createId: () => 'visit-committed-1' });
  const parsed = processTranscript(initializeEngine(draft, 'sess-1'), PRIMARY_TRANSCRIPT, 'sample');
  let state = parsed.state;
  for (const field of REQUIRED_FIELD_ORDER) {
    const prompting = beginConfirmation(state, field);
    state = respondToConfirmation(prompting, { ...prompting.activePrompt!, response: 'हाँ' }, fixedClock).state;
  }
  state = acknowledgeFinalReview(state, { identity: true, optional: true, record: true, notes: true }, fixedClock);
  const prep = prepareRecordFinalization(state);
  if (!prep.ok) throw new Error('Expected valid fixture');
  const working: PersistedWorkingDraft = {
    visit: state.visit,
    transcriptInput: PRIMARY_TRANSCRIPT,
    submittedTranscript: PRIMARY_TRANSCRIPT,
    inputMode: 'sample',
    step: 'review',
    updatedAt: fixedClock().toISOString(),
  };
  expect(repository.saveDraft(working).ok).toBe(true);
  const accepted = await repository.accept(prep.candidate);
  expect(accepted.ok).toBe(true);
  return repository.get('visit-committed-1')!.visit;
}

afterEach(async () => {
  cleanup();
  setLang('hi');
  signOut();
  if (typeof MediaRecorder === 'function') {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
    await checkLocalSpeech();
  }
  if ('mediaDevices' in navigator) {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: undefined,
    });
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('P2-B Personalized Vocabulary UI', () => {
  it('PV-T01: teaches a symptom alias through mandatory review, persists it, and survives repository reload', async () => {
    const user = userEvent.setup();
    const harness = storageHarness();
    const repo = harness.open();

    render(<ReactiveVocabHost repository={repo} />);

    expect(screen.getByTestId('vocabulary-empty')).toBeVisible();
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));

    const aliasInput = screen.getByLabelText(p2Copy.vocabulary.aliasLabel);
    await user.type(aliasInput, 'चक्कर आना');
    await user.selectOptions(screen.getByLabelText(p2Copy.vocabulary.categoryLabel), 'symptom');
    await user.selectOptions(screen.getByLabelText(p2Copy.vocabulary.targetLabel), 'blurred_vision');

    // Mandatory review step must appear before Save.
    expect(screen.queryByRole('button', { name: p2Copy.vocabulary.saveButton })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));

    const review = screen.getByTestId('vocabulary-review-step');
    expect(review).toHaveTextContent('मानचित्रण जाँचें: चक्कर आना → धुंधला दिखना');

    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));

    const list = screen.getByTestId('vocabulary-list');
    expect(list).toHaveTextContent('चक्कर आना');
    expect(list).toHaveTextContent('धुंधला दिखना');
    expect(list).toHaveTextContent('सक्रिय');

    // Survives repository reload.
    const reloaded = harness.open();
    const reloadedVocab = selectActiveVocabulary(reloaded.getSnapshot(), 'local-demo');
    expect(reloadedVocab.entries).toHaveLength(1);
    expect(reloadedVocab.entries[0]).toMatchObject({
      alias: 'चक्कर आना',
      normalizedAlias: 'चक्कर आना',
      target: { kind: 'symptom', code: 'blurred_vision' },
      enabled: true,
    });
    expect(compileClinicalAliases(reloadedVocab).symptoms.blurred_vision).toContain('चक्कर आना');
  });

  it('PV-T02: cancel before save (during form or review) writes zero entries and clears draft inputs', async () => {
    const user = userEvent.setup();
    const harness = storageHarness();
    const repo = harness.open();

    render(<ReactiveVocabHost repository={repo} />);

    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    await user.type(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), 'थकान');
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    expect(screen.getByTestId('vocabulary-review-step')).toBeVisible();

    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.cancelButton }));

    expect(screen.queryByTestId('vocabulary-review-step')).not.toBeInTheDocument();
    expect(screen.getByTestId('vocabulary-empty')).toBeVisible();
    expect(selectActiveVocabulary(repo.getSnapshot(), 'local-demo').entries).toHaveLength(0);

    // Re-opening starts with a clean empty draft.
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    expect(screen.getByLabelText(p2Copy.vocabulary.aliasLabel)).toHaveValue('');
  });

  it('PV-T06: blocks numeric, reserved, malformed, and built-in collision aliases with localized errors', async () => {
    const user = userEvent.setup();
    const harness = storageHarness();
    const repo = harness.open();

    render(<ReactiveVocabHost repository={repo} />);
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));

    const input = screen.getByLabelText(p2Copy.vocabulary.aliasLabel);

    for (const [badInput, expectedCode] of [
      ['120', 'MALFORMED_ALIAS'],
      ['टेस्ट 120', 'RESERVED_OR_NUMERIC'],
      ['हाँ', 'RESERVED_OR_NUMERIC'],
      ['---', 'MALFORMED_ALIAS'],
      ['बुखार', 'BUILTIN_COLLISION'],
    ] as const) {
      await user.clear(input);
      await user.type(input, badInput);
      const errorBox = screen.getByTestId('vocabulary-validation-error');
      expect(errorBox).toHaveTextContent(p2Copy.vocabulary.validationErrors[expectedCode]);
      expect(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton })).toBeDisabled();
    }

    expect(selectActiveVocabulary(repo.getSnapshot(), 'local-demo').entries).toHaveLength(0);
  });

  it('PV-T07 & PV-T08: blocks conflicting/overlapping mappings and keeps duplicate mappings idempotent', async () => {
    const user = userEvent.setup();
    const harness = storageHarness();
    const repo = harness.open();

    render(<ReactiveVocabHost repository={repo} />);

    // 1. Teach 'चक्कर' -> blurred_vision
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    await user.type(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), 'चक्कर');
    await user.selectOptions(screen.getByLabelText(p2Copy.vocabulary.targetLabel), 'blurred_vision');
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));
    expect(selectActiveVocabulary(repo.getSnapshot(), 'local-demo').entries).toHaveLength(1);

    // 2. Conflicting mapping: 'चक्कर' -> headache blocked
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    await user.type(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), 'चक्कर');
    await user.selectOptions(screen.getByLabelText(p2Copy.vocabulary.targetLabel), 'headache');
    expect(screen.getByTestId('vocabulary-validation-error')).toHaveTextContent(
      p2Copy.vocabulary.validationErrors.CONFLICTING_MAPPING,
    );
    expect(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton })).toBeDisabled();

    // 3. Overlapping clinical phrase: 'तेज चक्कर' -> headache blocked
    await user.clear(screen.getByLabelText(p2Copy.vocabulary.aliasLabel));
    await user.type(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), 'तेज चक्कर');
    expect(screen.getByTestId('vocabulary-validation-error')).toHaveTextContent(
      p2Copy.vocabulary.validationErrors.OVERLAPPING_PHRASE,
    );

    // 4. Duplicate mapping: 'चक्कर' -> blurred_vision is idempotent (only 1 entry)
    await user.clear(screen.getByLabelText(p2Copy.vocabulary.aliasLabel));
    await user.type(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), 'चक्कर');
    await user.selectOptions(screen.getByLabelText(p2Copy.vocabulary.targetLabel), 'blurred_vision');
    expect(screen.getByTestId('vocabulary-duplicate-notice')).toBeVisible();
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));

    expect(selectActiveVocabulary(repo.getSnapshot(), 'local-demo').entries).toHaveLength(1);
  });

  it('PV-T09: edit, disable, enable, and delete update future entries while committed visit stays unchanged', async () => {
    const user = userEvent.setup();
    const harness = storageHarness();
    const repo = harness.open();
    const committedBefore = await commitSampleVisit(repo);

    render(<ReactiveVocabHost repository={repo} />);

    // Add entry
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    await user.type(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), 'ताकत पुड़िया');
    await user.selectOptions(screen.getByLabelText(p2Copy.vocabulary.categoryLabel), 'medicine');
    await user.selectOptions(screen.getByLabelText(p2Copy.vocabulary.targetLabel), 'IFA');
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));

    // Edit entry with mandatory review step
    await user.click(screen.getByRole('button', { name: /संपादित करें/ }));
    const input = screen.getByLabelText(p2Copy.vocabulary.aliasLabel);
    await user.clear(input);
    await user.type(input, 'लाल पुड़िया');
    expect(screen.queryByRole('button', { name: p2Copy.vocabulary.saveButton })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));

    expect(screen.getByTestId('vocabulary-list')).toHaveTextContent('लाल पुड़िया');
    expect(compileClinicalAliases(selectActiveVocabulary(repo.getSnapshot(), 'local-demo')).medicines.IFA)
      .toEqual(['लाल पुड़िया']);

    // Disable entry -> excluded from future compiled aliases
    await user.click(screen.getByRole('button', { name: /बंद करें/ }));
    expect(screen.getByTestId('vocabulary-list')).toHaveTextContent('बंद');
    expect(compileClinicalAliases(selectActiveVocabulary(repo.getSnapshot(), 'local-demo')).medicines.IFA)
      .toBeUndefined();

    // Enable entry -> restored for future compiled aliases
    await user.click(screen.getByRole('button', { name: /चालू करें/ }));
    expect(screen.getByTestId('vocabulary-list')).toHaveTextContent('सक्रिय');
    expect(compileClinicalAliases(selectActiveVocabulary(repo.getSnapshot(), 'local-demo')).medicines.IFA)
      .toEqual(['लाल पुड़िया']);

    // Delete entry -> removed
    await user.click(screen.getByRole('button', { name: /हटाएँ/ }));
    expect(screen.getByTestId('vocabulary-empty')).toBeVisible();
    expect(selectActiveVocabulary(repo.getSnapshot(), 'local-demo').entries).toHaveLength(0);

    // Committed visit remains untouched.
    const committedAfter = repo.get('visit-committed-1')!.visit;
    expect(committedAfter).toEqual(committedBefore);
  });

  it('PV-T10: shared beneficiary nickname distinguishes P01 and P05 and warns without blocking', async () => {
    const user = userEvent.setup();
    const harness = storageHarness();
    const repo = harness.open();

    render(<ReactiveVocabHost repository={repo} />);

    // Teach 'मासी' -> P01 (सुनीता देवी · रमेश · घर 12)
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    await user.type(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), 'मासी');
    await user.selectOptions(screen.getByLabelText(p2Copy.vocabulary.categoryLabel), 'beneficiary');
    const targetSelect = screen.getByLabelText(p2Copy.vocabulary.targetLabel);
    const p01Option = within(targetSelect).getByRole('option', { name: /रमेश.*घर 12/ });
    const p05Option = within(targetSelect).getByRole('option', { name: /महेश.*घर 27/ });
    expect(p01Option).toBeInTheDocument();
    expect(p05Option).toBeInTheDocument();

    await user.selectOptions(targetSelect, 'P01');
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));

    // Teach 'मासी' -> P05 (सुनीता देवी · महेश · घर 27): shows non-blocking warning
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    await user.type(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), 'मासी');
    await user.selectOptions(screen.getByLabelText(p2Copy.vocabulary.categoryLabel), 'beneficiary');
    await user.selectOptions(screen.getByLabelText(p2Copy.vocabulary.targetLabel), 'P05');

    expect(screen.getByTestId('vocabulary-shared-collision-warning')).toBeVisible();
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    expect(screen.getByTestId('vocabulary-review-step')).toHaveTextContent('महेश');
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));

    const entries = selectActiveVocabulary(repo.getSnapshot(), 'local-demo').entries;
    expect(entries).toHaveLength(2);
    expect(entries.map((e) => e.target)).toEqual([
      { kind: 'beneficiary', beneficiaryId: 'P01' },
      { kind: 'beneficiary', beneficiaryId: 'P05' },
    ]);
  });

  it('PV-T14: renders honest speech disclosure and switches cleanly between Hindi and English', async () => {
    const user = userEvent.setup();
    const harness = storageHarness();
    const repo = harness.open();

    render(<ReactiveVocabHost repository={repo} />);

    const disclosureHi = screen.getByTestId('vocabulary-speech-disclosure');
    expect(disclosureHi).toHaveTextContent('पक्का शब्द और पहचान मिलान');
    expect(disclosureHi).toHaveTextContent('मॉडल की ट्रेनिंग');

    act(() => {
      setLang('en');
    });

    const disclosureEn = screen.getByTestId('vocabulary-speech-disclosure');
    expect(disclosureEn).toHaveTextContent('deterministic local alias and identity matching');
    expect(disclosureEn).toHaveTextContent('not model training or acoustic adaptation');
    expect(screen.getByRole('button', { name: 'Teach word' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Teach word' }));
    expect(screen.getByLabelText('Select category')).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Select category'), 'hint');
    expect(screen.getByRole('option', { name: 'blood pressure' })).toBeInTheDocument();
  });

  it('PV-T15: gates voice dictation behind consent, handles offline/denied fallback, and never auto-saves transcript', async () => {
    const user = userEvent.setup();
    const harness = storageHarness();
    const repo = harness.open();
    const voice = fakeVoice({ availability: 'no-consent' });
    const onGrantConsent = vi.fn(() => {
      voice.set({ availability: 'available' });
    });

    const { rerender } = render(
      <ReactiveVocabHost
        repository={repo}
        voice={voice}
        voiceConsent="unknown"
        capabilities={supportedCapabilities}
        onGrantConsent={onGrantConsent}
      />,
    );

    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    const speakBtn = screen.getByRole('button', { name: p2Copy.vocabulary.speakWord });
    expect(speakBtn).toBeDisabled();
    expect(screen.getByText(p2Copy.vocabulary.voiceConsentNeeded)).toBeVisible();

    // Grant consent -> voice button becomes enabled
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.allowConsent }));
    expect(onGrantConsent).toHaveBeenCalledTimes(1);

    rerender(
      <ReactiveVocabHost
        repository={repo}
        voice={voice}
        voiceConsent="granted"
        capabilities={supportedCapabilities}
        onGrantConsent={onGrantConsent}
      />,
    );

    const enabledSpeakBtn = screen.getByRole('button', { name: p2Copy.vocabulary.speakWord });
    expect(enabledSpeakBtn).toBeEnabled();

    await user.click(enabledSpeakBtn);
    expect(voice.startAssistant).toHaveBeenCalledTimes(1);

    // Recognized transcript goes directly into editable box without auto-saving.
    act(() => {
      voice.emitAssistantFinal('आँख लाल होना');
    });

    const input = screen.getByLabelText(p2Copy.vocabulary.aliasLabel);
    expect(input).toHaveValue('आँख लाल होना');
    expect(selectActiveVocabulary(repo.getSnapshot(), 'local-demo').entries).toHaveLength(0);

    // Offline / denied voice still allows typed teaching cleanly.
    act(() => {
      voice.set({ availability: 'offline' });
    });
    expect(screen.getByRole('button', { name: p2Copy.vocabulary.speakWord })).toBeDisabled();
    expect(screen.getByText(p2Copy.vocabulary.voiceOffline)).toBeVisible();

    await user.clear(input);
    await user.type(input, 'कमजोरी');
    await user.selectOptions(screen.getByLabelText(p2Copy.vocabulary.targetLabel), 'headache');
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));

    expect(selectActiveVocabulary(repo.getSnapshot(), 'local-demo').entries).toHaveLength(1);

    // Unsupported capability hides voice button and typed teaching still works.
    rerender(
      <ReactiveVocabHost
        repository={repo}
        voice={voice}
        voiceConsent="granted"
        capabilities={unsupportedCapabilities}
      />,
    );
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    expect(screen.queryByRole('button', { name: p2Copy.vocabulary.speakWord })).not.toBeInTheDocument();
  });

  it('PV-T16: isolates entries by ASHA profile scope and clears all vocabulary on repository.reset()', async () => {
    const user = userEvent.setup();
    const harness = storageHarness();
    const repo = harness.open();

    const scopeA = vocabularyScopeFor({ ashaId: '1001' });
    const scopeB = vocabularyScopeFor({ ashaId: '2002' });

    const { rerender } = render(<ReactiveVocabHost repository={repo} scopeId={scopeA} />);
    expect(screen.getByTestId('vocabulary-scope')).toHaveTextContent('1001');

    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    await user.type(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), 'मतली आना');
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));

    expect(selectActiveVocabulary(repo.getSnapshot(), scopeA).entries).toHaveLength(1);
    expect(selectActiveVocabulary(repo.getSnapshot(), scopeB).entries).toHaveLength(0);

    // Switching to profile B shows empty list and does not expose scope A entries.
    rerender(<ReactiveVocabHost repository={repo} scopeId={scopeB} />);
    expect(screen.getByTestId('vocabulary-scope')).toHaveTextContent('2002');
    expect(screen.getByTestId('vocabulary-empty')).toBeVisible();
    expect(screen.queryByText('मतली आना')).not.toBeInTheDocument();

    // repository.reset() clears vocabulary.
    act(() => {
      expect(repo.reset().ok).toBe(true);
    });
    expect(selectActiveVocabulary(repo.getSnapshot(), scopeA).entries).toHaveLength(0);
    expect(selectActiveVocabulary(repo.getSnapshot(), scopeB).entries).toHaveLength(0);
  });

  it('PV-T17: displays storage error on write failure during save or delete without mutating committed entries', async () => {
    const user = userEvent.setup();
    const harness = storageHarness();
    const repo = harness.open();

    render(<ReactiveVocabHost repository={repo} />);

    // Save one valid entry first.
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    await user.type(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), 'थरथराहट');
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));
    expect(selectActiveVocabulary(repo.getSnapshot(), 'local-demo').entries).toHaveLength(1);

    // Fail storage write on delete -> error shown, committed entry remains.
    harness.setFailWrite(true);
    await user.click(screen.getByRole('button', { name: /हटाएँ/ }));
    expect(screen.getByTestId('vocabulary-storage-error')).toHaveTextContent(
      p2Copy.vocabulary.storageErrors.STORAGE_WRITE_FAILED!,
    );
    expect(screen.getByTestId('vocabulary-list')).toHaveTextContent('थरथराहट');
    expect(selectActiveVocabulary(repo.getSnapshot(), 'local-demo').entries).toHaveLength(1);

    // Fail storage write on add save -> error shown, committed dictionary stays at 1 entry.
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    await user.type(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), 'आलस्य');
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));
    expect(screen.getByTestId('vocabulary-storage-error')).toHaveTextContent(
      p2Copy.vocabulary.storageErrors.STORAGE_WRITE_FAILED!,
    );
    expect(selectActiveVocabulary(repo.getSnapshot(), 'local-demo').entries).toHaveLength(1);
    expect(screen.getByTestId('vocabulary-review-step')).toBeVisible();
  });

  it('integrates VocabularyManager and wireframe Loader cleanly inside Settings', async () => {
    const user = userEvent.setup();
    signIn({ name: 'मीरा देवी', ashaId: '4321' });
    const harness = storageHarness();
    const repo = harness.open();
    vi.stubGlobal('MediaRecorder', function MockRecorder() { /* supported */ });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn() },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      available: false,
      state: 'loading',
      model: '',
    }), { status: 200 })));

    render(
      <Settings
        simulatedOffline={false}
        onToggleOffline={vi.fn()}
        capabilities={supportedCapabilities}
        consent="granted"
        onRevoke={vi.fn()}
        onAnm={vi.fn()}
        onReset={vi.fn()}
        repository={repo}
      />,
    );

    // Loader wireframe renders during loading state.
    const loadingText = await screen.findByText('स्थानीय मॉडल लोड हो रहा है…');
    expect(loadingText.closest('.loader--wireframe')).toBeInTheDocument();

    // Scope uses signed-in ASHA ID and saves through Settings repository wiring.
    expect(screen.getByTestId('vocabulary-scope')).toHaveTextContent('4321');
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    await user.type(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), 'घबराहट');
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    await user.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));

    expect(selectActiveVocabulary(repo.getSnapshot(), '4321').entries).toHaveLength(1);
    expect(screen.getByTestId('vocabulary-list')).toHaveTextContent('घबराहट');
  });
});
