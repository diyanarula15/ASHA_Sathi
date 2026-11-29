import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/app/App';
import { signIn, signOut } from '../../src/app/profile';
import { selectFollowUpSummary, selectFollowUpTasks } from '../../src/domain/followUpPlanner';
import { normalizeText } from '../../src/domain/language/normalize';
import type { VocabularyEntry, VocabularySnapshot } from '../../src/domain/types';
import { selectActiveVocabulary } from '../../src/domain/vocabulary';
import { VoiceAssistant } from '../../src/features/assistant/VoiceAssistant';
import { FinalReview } from '../../src/features/visit-review/FinalReview';
import { VocabularyManager } from '../../src/features/vocabulary/VocabularyManager';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { fixedClock } from '../../src/fixtures/clock';
import { setLang } from '../../src/i18n/locale';
import { p0Copy } from '../../src/i18n/p0';
import { p1Copy } from '../../src/i18n/p1';
import { p2Copy } from '../../src/i18n/p2';
import { persistenceCopy } from '../../src/i18n/persistence';
import { voiceCopy } from '../../src/i18n/voice';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import { getVerificationFingerprint } from '../../src/services/persistence/schema';
import { selectDeliveredOpenCorrections } from '../../src/services/persistence/selectors';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import type { LiveRecognizer, RecordingSnapshot, SpeechSynthesisProvider } from '../../src/services/speech/contracts';
import type {
  BrowserRecognitionErrorEventLike,
  BrowserRecognitionEventLike,
  BrowserRecognitionLike,
} from '../../src/services/speech/recognition';
import { useSyncExternalStore } from 'react';

class MockBrowserRecognition implements BrowserRecognitionLike {
  static instances: MockBrowserRecognition[] = [];
  lang = '';
  interimResults = false;
  continuous = true;
  maxAlternatives = 0;
  phrases: unknown[] = [];
  onstart: (() => void) | null = null;
  onaudiostart: (() => void) | null = null;
  onsoundstart: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  onspeechend: (() => void) | null = null;
  onsoundend: (() => void) | null = null;
  onaudioend: (() => void) | null = null;
  onnomatch: (() => void) | null = null;
  onresult: ((event: BrowserRecognitionEventLike) => void) | null = null;
  onerror: ((event: BrowserRecognitionErrorEventLike) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() {
    MockBrowserRecognition.instances.push(this);
  }
  start(): void {
    this.onstart?.();
    this.onaudiostart?.();
  }
  stop(): void {
    this.onend?.();
  }
  abort(): void {
    // Aborted by teardown/cancel
  }
  emitResult(transcript: string): void {
    this.onspeechstart?.();
    this.onresult?.({
      resultIndex: 0,
      results: [Object.assign([{ transcript }], { isFinal: true })],
    });
    this.onspeechend?.();
  }
}

function createMemoryStorageHarness() {
  const records = new Map<string, string>();
  let failWrite = false;
  const storage = {
    getItem: vi.fn((key: string) => records.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      if (failWrite) throw new DOMException('Quota exceeded', 'QuotaExceededError');
      records.set(key, value);
    }),
  };
  return {
    records,
    storage,
    setFailWrite: (next: boolean) => { failWrite = next; },
  };
}

function createSynthesisMock(): SpeechSynthesisProvider {
  return {
    getVoices: () => [{ id: 'hi:hi-IN', name: 'Hindi', language: 'hi-IN' }],
    speak: vi.fn(async () => undefined),
    cancel: vi.fn(),
  };
}

function installBrowserSpeechMock() {
  MockBrowserRecognition.instances = [];
  vi.stubGlobal('SpeechRecognition', MockBrowserRecognition);
  vi.stubGlobal('SpeechRecognitionPhrase', class {
    constructor(readonly phrase: string, readonly boost: number) {}
  });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: undefined,
  });
  Object.defineProperty(window, 'isSecureContext', {
    configurable: true,
    value: true,
  });
}

async function teachWordInSettings(opts: {
  alias: string;
  category: 'symptom' | 'medicine' | 'beneficiary' | 'hint';
  targetValue: string;
  expectedReviewText: string | RegExp;
}) {
  fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
  fireEvent.change(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), { target: { value: opts.alias } });
  fireEvent.change(screen.getByLabelText(p2Copy.vocabulary.categoryLabel), { target: { value: opts.category } });
  fireEvent.change(screen.getByLabelText(p2Copy.vocabulary.targetLabel), { target: { value: opts.targetValue } });
  expect(screen.queryByRole('button', { name: p2Copy.vocabulary.saveButton })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
  expect(screen.getByTestId('vocabulary-review-step')).toHaveTextContent(opts.expectedReviewText);
  fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));
}

async function confirmRequiredPromptsInUi(count = 3) {
  for (let i = 0; i < count; i += 1) {
    const yesBtn = await waitFor(() => {
      const btn = screen.getByRole('button', { name: 'हाँ, सही है' });
      expect(btn).toBeEnabled();
      return btn;
    });
    fireEvent.click(yesBtn);
  }
}

async function acknowledgeAndSaveFinalReview() {
  await waitFor(() => expect(screen.getByRole('heading', { name: 'अंतिम जाँच' })).toBeVisible());
  for (const checkbox of screen.getAllByRole('checkbox')) {
    fireEvent.click(checkbox);
  }
  const saveBtn = screen.getByRole('button', { name: persistenceCopy.save });
  expect(saveBtn).toBeEnabled();
  await act(async () => {
    fireEvent.click(saveBtn);
  });
}

afterEach(() => {
  cleanup();
  setLang('hi');
  signOut();
  localStorage.clear();
  MockBrowserRecognition.instances = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('P1 + P2 Independent Adversarial QA', () => {
  it('runs full P2+P1+P0 integrated journey through <App />: teach vocabulary -> assistant nickname -> capture -> offline ANM request hidden -> online delivery -> r2 auto-sync -> stale r1 reject -> r2 verify -> deduped claims -> P1-02 follow-up completion', async () => {
    installBrowserSpeechMock();
    let nowMs = Date.parse('2026-11-27T04:30:00.000Z');
    const stepClock = () => {
      nowMs += 1_000;
      return new Date(nowMs);
    };
    const repository = createLocalVisitRepository({ clock: stepClock });
    const synthesis = createSynthesisMock();

    const ui = render(<App clock={stepClock} repository={repository} synthesis={synthesis} />);

    // 1. Open Settings -> teach vocabulary with dictation preview (no auto-save on cancel)
    fireEvent.click(screen.getByRole('button', { name: 'सेटिंग्स' }));

    // Grant voice consent via VocabularyManager and test dictation + cancel-no-auto-save
    fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.allowConsent }));
    fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.speakWord }));
    const dictInstance = MockBrowserRecognition.instances.at(-1)!;
    expect(dictInstance).toBeDefined();
    act(() => {
      dictInstance.emitResult('पांव भारी');
    });
    fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.stopListening }));
    expect(screen.getByLabelText(p2Copy.vocabulary.aliasLabel)).toHaveValue('पांव भारी');
    // Still 0 saved entries before review & save
    expect(selectActiveVocabulary(repository.getSnapshot(), 'local-demo').entries).toHaveLength(0);
    // Cancel during review writes zero entries
    fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    expect(screen.getByTestId('vocabulary-review-step')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.cancelButton }));
    expect(selectActiveVocabulary(repository.getSnapshot(), 'local-demo').entries).toHaveLength(0);

    // Explicitly approve and save symptom alias, medicine alias, and beneficiary nickname
    await teachWordInSettings({
      alias: 'पांव भारी',
      category: 'symptom',
      targetValue: 'swelling',
      expectedReviewText: /मानचित्रण जाँचें: पांव भारी → सूजन/,
    });
    await teachWordInSettings({
      alias: 'ताकत पुड़िया',
      category: 'medicine',
      targetValue: 'IFA',
      expectedReviewText: /मानचित्रण जाँचें: ताकत पुड़िया → IFA/,
    });
    await teachWordInSettings({
      alias: 'बड़ी दीदी',
      category: 'beneficiary',
      targetValue: 'P01',
      expectedReviewText: /बड़ी दीदी → सुनीता देवी · पति: रमेश · घर 12/,
    });

    const savedVocab = selectActiveVocabulary(repository.getSnapshot(), 'local-demo');
    expect(savedVocab.entries).toHaveLength(3);
    expect(screen.getByTestId('vocabulary-list')).toHaveTextContent('पांव भारी');
    expect(screen.getByTestId('vocabulary-list')).toHaveTextContent('ताकत पुड़िया');
    expect(screen.getByTestId('vocabulary-list')).toHaveTextContent('बड़ी दीदी');

    // Return to Today
    fireEvent.click(screen.getByRole('button', { name: 'वापस' }));

    // 2. Trigger VoiceAssistant using custom nickname -> resolve P01 -> capture visit with custom aliases -> finalize & sync r1
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    const assistantInput = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(assistantInput, { target: { value: 'बड़ी दीदी की मुलाकात शुरू करो' } });
    fireEvent.submit(assistantInput.closest('form')!);
    expect(screen.getByRole('dialog')).toHaveTextContent(/सुनीता देवी · पति: रमेश · घर 12/);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'चुनें' }));

    // Voice consent already granted via Settings dictation -> enters Capture directly
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P01');
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-phase', 'ready');

    // Type transcript using custom symptom & medicine aliases; verify live checklist preview matches them
    const transcriptBox = screen.getByLabelText('मुलाक़ात का विवरण लिखें');
    fireEvent.change(transcriptBox, {
      target: { value: 'सात महीने की गर्भवती है, BP 130 by 90 है, पांव भारी है, ताकत पुड़िया दे दी, एक हफ्ते बाद फॉलो अप।' },
    });
    const symptomsPill = screen.getByRole('button', { name: /लक्षण/ });
    const medsPill = screen.getByRole('button', { name: /दी गई दवाइयाँ/ });
    expect(symptomsPill).toHaveAttribute('data-state', 'ready');
    expect(symptomsPill).toHaveTextContent('सूजन');
    expect(medsPill).toHaveAttribute('data-state', 'ready');
    expect(medsPill).toHaveTextContent('IFA');

    fireEvent.click(screen.getByRole('button', { name: 'जानकारी तैयार करें' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'निकाली गई जानकारी' })).toBeVisible());
    expect(screen.getByText('सूजन')).toBeInTheDocument();
    expect(screen.getByText('IFA')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'जानकारी की पुष्टि करें' }));
    await confirmRequiredPromptsInUi(3);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'लक्षण और दवा की जाँच' })).toBeVisible());
    fireEvent.click(screen.getByRole('button', { name: 'आगे बढ़ें — अंतिम जाँच' }));

    await acknowledgeAndSaveFinalReview();
    await waitFor(() => expect(screen.getByRole('heading', { name: persistenceCopy.saved })).toBeVisible());
    fireEvent.click(screen.getByRole('button', { name: 'आज की सूची पर जाएँ' }));

    await waitFor(() => {
      expect(repository.getSnapshot()!.remoteVisits).toHaveLength(1);
    });
    const r1 = repository.getSnapshot()!.remoteVisits[0]!;
    expect(r1.revision).toBe(1);
    expect(r1.followUpDate.value).toBe('2026-12-04');
    expect(r1.symptoms.value).toEqual(['swelling']);
    expect(r1.medicinesGiven.value).toEqual(['IFA']);

    // 3. Switch to offline -> open ANM -> request correction on r1 -> verify hidden from ASHA until online delivery
    fireEvent.click(screen.getByRole('button', { name: 'सेटिंग्स' }));
    fireEvent.click(screen.getByRole('switch', { name: 'ऑफ़लाइन डेमो' }));
    expect(repository.getSnapshot()!.settings.simulatedOffline).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'ANM डेमो खोलें' }));
    fireEvent.click(screen.getByRole('button', { name: 'समीक्षा खोलें' }));
    fireEvent.click(screen.getByRole('button', { name: p1Copy.anm.requestCorrectionToggle }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'ब्लड प्रेशर' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'अगली मुलाक़ात' }));
    fireEvent.change(screen.getByLabelText(p1Copy.anm.reasonLabel), {
      target: { value: 'BP और अगली तारीख दोबारा जाँचें' },
    });
    fireEvent.click(screen.getByRole('button', { name: p1Copy.anm.submitRequest }));

    expect(screen.getByText(p1Copy.anm.deliveredNo)).toBeVisible();
    expect(screen.getByRole('button', { name: 'सत्यापित करें' })).toBeDisabled();
    expect(selectDeliveredOpenCorrections(repository.getSnapshot()!)).toHaveLength(0);

    // Return to ASHA while offline -> DueList and Assistant must NOT show undelivered correction
    fireEvent.click(screen.getByRole('button', { name: 'ASHA मोड पर लौटें' }));
    expect(screen.queryByText(p0Copy.correction.sectionHeading)).not.toBeInTheDocument();
    expect(screen.queryByText(p0Copy.followUp.awaitingDateCorrection)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    const offlineAssistantInput = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(offlineAssistantInput, { target: { value: 'कौन से रिकॉर्ड ठीक करने हैं' } });
    fireEvent.submit(offlineAssistantInput.closest('form')!);
    expect(screen.getByRole('dialog')).toHaveTextContent(p0Copy.assistant.noCorrectionTasks);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: p0Copy.assistant.cancel }));

    // Turn offline OFF -> sync runner delivers correction automatically
    fireEvent.click(screen.getByRole('button', { name: 'सेटिंग्स' }));
    fireEvent.click(screen.getByRole('switch', { name: 'ऑफ़लाइन डेमो' }));
    await waitFor(() => {
      expect(selectDeliveredOpenCorrections(repository.getSnapshot()!)).toHaveLength(1);
    });
    fireEvent.click(screen.getByRole('button', { name: 'वापस' }));
    expect(screen.getByText(p0Copy.correction.sectionHeading)).toBeVisible();
    expect(screen.getByText(p0Copy.followUp.awaitingDateCorrection)).toBeVisible();

    // 4. Open correction via VoiceAssistant using custom nickname ('बड़ी दीदी का रिकॉर्ड ठीक करो')
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    const corrInput = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(corrInput, { target: { value: 'बड़ी दीदी का रिकॉर्ड ठीक करो' } });
    fireEvent.submit(corrInput.closest('form')!);
    expect(screen.getByRole('dialog')).toHaveTextContent(/सुनीता देवी/);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: p0Copy.assistant.startCorrection }));

    await waitFor(() => expect(screen.getByRole('heading', { name: 'निकाली गई जानकारी' })).toBeVisible());
    fireEvent.click(screen.getByRole('button', { name: 'जानकारी की पुष्टि करें' }));

    // Edit BP -> 120/80
    await waitFor(() => expect(screen.getByRole('heading', { name: 'ब्लड प्रेशर' })).toBeVisible());
    fireEvent.click(screen.getByRole('button', { name: 'नहीं, बदलें' }));
    fireEvent.change(screen.getByLabelText('सही जानकारी लिखें'), { target: { value: '120 by 80' } });
    fireEvent.click(screen.getByRole('button', { name: 'जानकारी जाँचें' }));
    await confirmRequiredPromptsInUi(1);

    // Edit followUpDate -> 3 din baad (2026-11-30)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'अगली मुलाक़ात' })).toBeVisible());
    const changeFollowUpBtn = await waitFor(() => {
      const btn = screen.getByRole('button', { name: 'नहीं, बदलें' });
      expect(btn).toBeEnabled();
      return btn;
    });
    fireEvent.click(changeFollowUpBtn);
    fireEvent.change(screen.getByLabelText('सही जानकारी लिखें'), { target: { value: '3 din baad follow-up' } });
    fireEvent.click(screen.getByRole('button', { name: 'जानकारी जाँचें' }));
    await confirmRequiredPromptsInUi(1);

    await waitFor(() => expect(screen.getByRole('heading', { name: 'लक्षण और दवा की जाँच' })).toBeVisible());
    fireEvent.click(screen.getByRole('button', { name: 'आगे बढ़ें — अंतिम जाँच' }));

    // FinalReview shows r1 -> r2 correction details and both fields resolved
    expect(screen.getByText(p1Copy.correctionReview.revisionBadge(1, 2))).toBeVisible();
    await acknowledgeAndSaveFinalReview();
    await waitFor(() => expect(screen.getByRole('heading', { name: persistenceCopy.saved })).toBeVisible());
    fireEvent.click(screen.getByRole('button', { name: 'आज की सूची पर जाएँ' }));

    // Online r2 MUST auto-sync without toggling offline
    await waitFor(() => {
      const snap = repository.getSnapshot()!;
      expect(snap.remoteVisits[0]?.revision).toBe(2);
      expect(snap.correctionRequests?.[0]?.status).toBe('resolved_after_sync');
    });

    // Stale r1 verification must be rejected; exact r2 verification must succeed
    const staleVerify = repository.verifyVisit({
      visitId: r1.id,
      revision: 1,
      expectedGeneration: repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(r1),
    });
    expect(staleVerify).toEqual({ ok: false, code: 'RECORD_MISMATCH' });

    fireEvent.click(screen.getByRole('button', { name: 'सेटिंग्स' }));
    fireEvent.click(screen.getByRole('button', { name: 'ANM डेमो खोलें' }));
    fireEvent.click(screen.getByRole('button', { name: 'समीक्षा खोलें' }));
    expect(screen.getByText(/पहले: 130 \/ 90 → नया: 120 \/ 80/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'सत्यापित करें' }));
    expect(screen.getByText(p1Copy.anm.verifiedImmutableNotice)).toBeVisible();
    expect(repository.getSnapshot()!.savedVisits[0]?.verificationStatus).toBe('verified');
    expect(repository.getSnapshot()!.savedVisits[0]?.verifiedRevision).toBe(2);

    // MonthlyClaims must show 1 recorded & 1 claimReady (never duplicate r1 + r2)
    fireEvent.click(screen.getByRole('button', { name: 'ASHA मोड पर लौटें' }));
    fireEvent.click(screen.getByRole('button', { name: /^दावा/ }));
    expect(screen.getByTestId('claim-total-recorded')).toHaveTextContent('1');
    expect(screen.getByTestId('claim-total-claimReady')).toHaveTextContent('1');

    // 5. P1-02 follow-up task becomes overdue on 2026-12-01; complete via DueList and verify atomic linkage
    nowMs = Date.parse('2026-12-01T04:30:00.000Z');
    ui.unmount();
    const reloadedRepo = createLocalVisitRepository({ clock: stepClock });
    render(<App clock={stepClock} repository={reloadedRepo} synthesis={synthesis} />);

    expect(screen.getByText(p0Copy.followUp.overdueOneDay)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: p0Copy.followUp.startFollowUp }));
    fireEvent.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    fireEvent.change(screen.getByLabelText('मुलाक़ात का विवरण लिखें'), {
      target: { value: 'आठ महीने की गर्भवती है, BP 118 by 78 है, पांव भारी है, ताकत पुड़िया दे दी, दो हफ्ते बाद फॉलो अप।' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'जानकारी तैयार करें' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'निकाली गई जानकारी' })).toBeVisible());
    fireEvent.click(screen.getByRole('button', { name: 'जानकारी की पुष्टि करें' }));
    await confirmRequiredPromptsInUi(3);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'लक्षण और दवा की जाँच' })).toBeVisible());
    fireEvent.click(screen.getByRole('button', { name: 'आगे बढ़ें — अंतिम जाँच' }));
    await acknowledgeAndSaveFinalReview();
    await waitFor(() => expect(screen.getByRole('heading', { name: persistenceCopy.saved })).toBeVisible());
    fireEvent.click(screen.getByRole('button', { name: 'आज की सूची पर जाएँ' }));

    const afterFollowUp = reloadedRepo.getSnapshot()!;
    expect(afterFollowUp.followUpCompletions).toHaveLength(1);
    expect(afterFollowUp.followUpCompletions![0]).toMatchObject({
      taskId: `followup:${r1.id}`,
      sourceVisitId: r1.id,
      sourceRevisionAtCompletion: 2,
      dueDateAtCompletion: '2026-11-30',
    });
    const tasks = selectFollowUpTasks(
      afterFollowUp.savedVisits,
      afterFollowUp.correctionRequests,
      afterFollowUp.followUpCompletions,
      '2026-12-01',
    );
    expect(selectFollowUpSummary(tasks, '2026-12-01')).toMatchObject({
      completedTodayCount: 1,
      upcomingCount: 1,
      overdueCount: 0,
    });
  }, 35_000);

  it('enforces stale r1 verify rejection (open correction & post-r2) and atomic follow-up stale/duplicate guards', async () => {
    let nowMs = Date.parse('2026-11-27T04:30:00.000Z');
    const stepClock = () => {
      nowMs += 1_000;
      return new Date(nowMs);
    };
    const repository = createLocalVisitRepository({ clock: stepClock });
    const controller = createVisitController({ clock: stepClock, persistence: repository });
    const benP01 = repository.getSnapshot()!.beneficiaries.find((b) => b.id === 'P01')!;

    // Save & sync r1
    expect(controller.start(benP01, 'declined')).toBe(true);
    if (controller.getSnapshot().phase === 'consent_required') {
      controller.consent('declined', controller.getSnapshot().context!);
    }
    await controller.submitTranscript('सात महीने, BP 130 by 90, एक हफ्ते बाद फॉलो अप।', 'typed', controller.getSnapshot().context!);
    controller.continue(controller.getSnapshot().context!);
    for (let i = 0; i < 3; i += 1) {
      controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    controller.continue(controller.getSnapshot().context!);
    controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, controller.getSnapshot().context!);
    await controller.finalize(controller.getSnapshot().context!);
    controller.closeReceipt();

    const { createSyncRunner } = await import('../../src/services/sync');
    const sync = createSyncRunner({ repository, clock: stepClock, isOnline: () => true });
    await sync.run();
    const r1 = repository.getSnapshot()!.remoteVisits[0]!;
    const r1Fp = getVerificationFingerprint(r1);

    // Open correction while offline -> verify r1 must reject with CORRECTION_OPEN
    expect(repository.updatePreferences({ simulatedOffline: true }).ok).toBe(true);
    const reqRes = repository.requestCorrection({
      visitId: r1.id,
      expectedRevision: 1,
      expectedFingerprint: r1Fp,
      expectedGeneration: repository.getGeneration(),
      requestId: 'req-stale-guard',
      fields: ['bp'],
      reason: 'Check BP',
    });
    expect(reqRes.ok).toBe(true);
    expect(repository.verifyVisit({
      visitId: r1.id,
      revision: 1,
      expectedGeneration: repository.getGeneration(),
      expectedFingerprint: r1Fp,
    })).toEqual({ ok: false, code: 'CORRECTION_OPEN' });

    // Deliver request and commit r2 offline (remote still has r1)
    expect(repository.updatePreferences({ simulatedOffline: false }).ok).toBe(true);
    await sync.run();
    expect(repository.updatePreferences({ simulatedOffline: true }).ok).toBe(true);

    const openReq = repository.getSnapshot()!.correctionRequests![0]!;
    expect(controller.startCorrection(r1, openReq, 'declined')).toBe(true);
    controller.editField('bp', controller.getSnapshot().context!);
    const bpOrigin = controller.getSnapshot().engine!.activeParseRequest!.origin;
    if (!('field' in bpOrigin)) throw new Error('Expected targeted BP origin');
    await controller.submitCorrection('122 by 82', 'typed', bpOrigin);
    controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    controller.continue(controller.getSnapshot().context!);
    controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, controller.getSnapshot().context!);
    await controller.finalize(controller.getSnapshot().context!);
    controller.closeReceipt();

    // While r2 is local/queued and remote still holds r1, verifying r1 OR unsynced r2 must reject
    expect(repository.verifyVisit({
      visitId: r1.id,
      revision: 1,
      expectedGeneration: repository.getGeneration(),
      expectedFingerprint: r1Fp,
    })).toEqual({ ok: false, code: 'RECORD_MISMATCH' });

    const r2Local = repository.getSnapshot()!.savedVisits[0]!;
    expect(repository.verifyVisit({
      visitId: r1.id,
      revision: 2,
      expectedGeneration: repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(r2Local),
    })).toEqual({ ok: false, code: 'RECORD_MISMATCH' });

    // Sync r2 -> r1 verify still rejected; r2 with r1 fingerprint rejected; r2 with r2 fingerprint succeeds
    expect(repository.updatePreferences({ simulatedOffline: false }).ok).toBe(true);
    await sync.run();
    const r2Remote = repository.getSnapshot()!.remoteVisits[0]!;
    expect(repository.verifyVisit({
      visitId: r1.id,
      revision: 1,
      expectedGeneration: repository.getGeneration(),
      expectedFingerprint: r1Fp,
    })).toEqual({ ok: false, code: 'RECORD_MISMATCH' });
    expect(repository.verifyVisit({
      visitId: r1.id,
      revision: 2,
      expectedGeneration: repository.getGeneration(),
      expectedFingerprint: r1Fp,
    })).toEqual({ ok: false, code: 'RECORD_MISMATCH' });
    expect(repository.verifyVisit({
      visitId: r1.id,
      revision: 2,
      expectedGeneration: repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(r2Remote),
    })).toMatchObject({ ok: true, duplicate: false });

    // Stale follow-up guard: start follow-up linked to stale sourceRevision: 1 (when r2 is current)
    expect(controller.startFollowUp(benP01, {
      taskId: `followup:${r1.id}`,
      sourceVisitId: r1.id,
      sourceRevision: 1,
      dueDate: r1.followUpDate.value!,
    }, 'declined')).toBe(true);
    await controller.submitTranscript('आठ महीने, BP 118 by 78, दो हफ्ते बाद फॉलो अप।', 'typed', controller.getSnapshot().context!);
    controller.continue(controller.getSnapshot().context!);
    for (let i = 0; i < 3; i += 1) {
      controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    controller.continue(controller.getSnapshot().context!);
    controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, controller.getSnapshot().context!);
    await controller.finalize(controller.getSnapshot().context!);
    expect(controller.getSnapshot().staleFollowUpRecovery).toBe(true);
    expect(repository.getSnapshot()!.followUpCompletions).toHaveLength(0);

    // Clear stale link -> saves as regular visit -> then test duplicate follow-up completion guard
    expect(controller.clearFollowUpLink(controller.getSnapshot().context!)).toBe(true);
    await controller.finalize(controller.getSnapshot().context!);
    expect(controller.getSnapshot().phase).toBe('finalized');
    controller.closeReceipt();

    // Complete real r2 follow-up task, then attempt duplicate completion against same taskId
    expect(controller.startFollowUp(benP01, {
      taskId: `followup:${r1.id}`,
      sourceVisitId: r1.id,
      sourceRevision: 2,
      dueDate: r2Remote.followUpDate.value!,
    }, 'declined')).toBe(true);
    await controller.submitTranscript('आठ महीने, BP 116 by 76, दो हफ्ते बाद फॉलो अप।', 'typed', controller.getSnapshot().context!);
    controller.continue(controller.getSnapshot().context!);
    for (let i = 0; i < 3; i += 1) {
      controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    controller.continue(controller.getSnapshot().context!);
    controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, controller.getSnapshot().context!);
    await controller.finalize(controller.getSnapshot().context!);
    expect(controller.getSnapshot().phase).toBe('finalized');
    controller.closeReceipt();
    expect(repository.getSnapshot()!.followUpCompletions).toHaveLength(1);

    // Duplicate attempt on already completed follow-up task triggers stale/duplicate recovery without adding completion
    expect(controller.startFollowUp(benP01, {
      taskId: `followup:${r1.id}`,
      sourceVisitId: r1.id,
      sourceRevision: 2,
      dueDate: r2Remote.followUpDate.value!,
    }, 'declined')).toBe(true);
    await controller.submitTranscript('नौ महीने, BP 114 by 74, एक हफ्ते बाद फॉलो अप।', 'typed', controller.getSnapshot().context!);
    controller.continue(controller.getSnapshot().context!);
    for (let i = 0; i < 3; i += 1) {
      controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    controller.continue(controller.getSnapshot().context!);
    controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, controller.getSnapshot().context!);
    await controller.finalize(controller.getSnapshot().context!);
    expect(controller.getSnapshot().staleFollowUpRecovery).toBe(true);
    expect(repository.getSnapshot()!.followUpCompletions).toHaveLength(1);
  });

  it('preserves full atomicity and reports honest errors when QuotaExceededError occurs during commitCorrection and updateVocabulary', async () => {
    let nowMs = Date.parse('2026-11-27T04:30:00.000Z');
    const stepClock = () => {
      nowMs += 1_000;
      return new Date(nowMs);
    };
    const harness = createMemoryStorageHarness();
    const repository = createLocalVisitRepository({ storage: harness.storage, clock: stepClock });
    const controller = createVisitController({ clock: stepClock, persistence: repository });

    // Commit & sync r1
    const p01 = repository.getSnapshot()!.beneficiaries.find((b) => b.id === 'P01')!;
    expect(controller.start(p01, 'declined')).toBe(true);
    if (controller.getSnapshot().phase === 'consent_required') {
      controller.consent('declined', controller.getSnapshot().context!);
    }
    await controller.submitTranscript('सात महीने, BP 130 by 90, एक हफ्ते बाद फॉलो अप।', 'typed', controller.getSnapshot().context!);
    controller.continue(controller.getSnapshot().context!);
    for (let i = 0; i < 3; i += 1) {
      controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    controller.continue(controller.getSnapshot().context!);
    controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, controller.getSnapshot().context!);
    await controller.finalize(controller.getSnapshot().context!);
    controller.closeReceipt();

    const { createSyncRunner } = await import('../../src/services/sync');
    const sync = createSyncRunner({ repository, clock: stepClock, isOnline: () => true });
    await sync.run();
    const r1 = repository.getSnapshot()!.remoteVisits[0]!;

    expect(repository.requestCorrection({
      visitId: r1.id,
      expectedRevision: 1,
      expectedFingerprint: getVerificationFingerprint(r1),
      expectedGeneration: repository.getGeneration(),
      requestId: 'req-quota',
      fields: ['bp'],
      reason: 'Check BP',
    }).ok).toBe(true);

    // 1. Fail storage write during updateVocabulary (repository + VocabularyManager UI) -> state/version stay intact
    function VocabHost() {
      const snap = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
      return (
        <VocabularyManager
          beneficiaries={snap!.beneficiaries}
          vocabulary={selectActiveVocabulary(snap, 'local-demo')}
          repository={repository}
        />
      );
    }
    const vocabUi = render(<VocabHost />);
    harness.setFailWrite(true);
    await teachWordInSettings({
      alias: 'पांव भारी',
      category: 'symptom',
      targetValue: 'swelling',
      expectedReviewText: /पांव भारी → सूजन/,
    });
    expect(screen.getByTestId('vocabulary-storage-error')).toHaveTextContent(
      p2Copy.vocabulary.storageErrors.STORAGE_WRITE_FAILED!,
    );
    expect(screen.getByTestId('vocabulary-review-step')).toBeVisible();
    expect(repository.getSnapshot()!.vocabulary).toEqual({ version: 0, scopes: {} });

    const vocabFail = repository.updateVocabulary('local-demo', [{
      id: 'v-quota',
      alias: 'पांव भारी',
      normalizedAlias: 'पांव भारी',
      target: { kind: 'symptom', code: 'swelling' },
      enabled: true,
      createdAt: stepClock().toISOString(),
      updatedAt: stepClock().toISOString(),
    }], 0);
    expect(vocabFail).toEqual({ ok: false, code: 'STORAGE_WRITE_FAILED' });
    expect(repository.getSnapshot()!.vocabulary).toEqual({ version: 0, scopes: {} });
    vocabUi.unmount();

    // 2. Prepare correction draft in memory/storage, then fail QuotaExceededError on commitCorrection
    harness.setFailWrite(false);
    const openReq = repository.getSnapshot()!.correctionRequests![0]!;
    expect(controller.startCorrection(r1, openReq, 'declined')).toBe(true);
    controller.editField('bp', controller.getSnapshot().context!);
    const bpOrigin = controller.getSnapshot().engine!.activeParseRequest!.origin;
    if (!('field' in bpOrigin)) throw new Error('Expected targeted BP origin');
    await controller.submitCorrection('118 by 78', 'typed', bpOrigin);
    controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    controller.continue(controller.getSnapshot().context!);

    function FinalReviewHost() {
      const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
      return <FinalReview snapshot={snap} controller={controller} durable />;
    }
    render(<FinalReviewHost />);

    const snapBeforeFail = repository.getSnapshot()!;
    harness.setFailWrite(true);
    for (const checkbox of screen.getAllByRole('checkbox')) {
      fireEvent.click(checkbox);
    }
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: persistenceCopy.save }));
    });

    // UI stays on review with honest error; committed records/history/links/outbox/request stay untouched
    expect(screen.getByRole('alert')).toHaveTextContent(persistenceCopy.saveFailed);
    expect(controller.getSnapshot().phase).toBe('review');
    const snapAfterFail = repository.getSnapshot()!;
    expect(snapAfterFail.savedVisits).toEqual(snapBeforeFail.savedVisits);
    expect(snapAfterFail.savedVisits[0]!.revision).toBe(1);
    expect(snapAfterFail.revisionHistory).toEqual([]);
    expect(snapAfterFail.revisionLinks).toEqual([]);
    expect(snapAfterFail.correctionRequests![0]!.status).toBe('requested');
    expect(snapAfterFail.outbox).toEqual([]);
    expect(snapAfterFail.workingDraft?.visit.revision).toBe(2);

    // Storage recovers -> retry save succeeds cleanly
    harness.setFailWrite(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: persistenceCopy.save }));
    });
    await waitFor(() => expect(controller.getSnapshot().phase).toBe('finalized'));
    expect(repository.getSnapshot()!.savedVisits[0]!.revision).toBe(2);
    expect(repository.getSnapshot()!.revisionHistory).toHaveLength(1);
    expect(repository.getSnapshot()!.correctionRequests![0]!.status).toBe('resubmitted_locally');
  });

  it('PV-T13: stabilizes hints & ParseContext.vocabulary mid-recording across voice.start, voice.startAssistant, and VoiceAssistant spoken clarification', async () => {
    const repository = createLocalVisitRepository({ clock: fixedClock });
    const now = fixedClock().toISOString();
    const initialEntries: VocabularyEntry[] = [
      {
        id: 'sym-1',
        alias: 'पांव भारी',
        normalizedAlias: 'पांव भारी',
        target: { kind: 'symptom', code: 'swelling' },
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'nick-1',
        alias: 'मासी',
        normalizedAlias: 'मासी',
        target: { kind: 'beneficiary', beneficiaryId: 'P01' },
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'nick-2',
        alias: 'मासी',
        normalizedAlias: 'मासी',
        target: { kind: 'beneficiary', beneficiaryId: 'P05' },
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    ];
    expect(repository.updateVocabulary('local-demo', initialEntries, 0).ok).toBe(true);

    let active = false;
    let onRecUpdate: ((snap: RecordingSnapshot) => void) | null = null;
    const startedStreamCalls: Array<Parameters<NonNullable<LiveRecognizer['startWithStream']>>[0]> = [];
    const recognizer: LiveRecognizer = {
      start: vi.fn(() => false),
      startWithStream: vi.fn<NonNullable<LiveRecognizer['startWithStream']>>((options, update, stream) => {
        stream.getTracks().forEach((t) => t.stop());
        active = true;
        startedStreamCalls.push(options);
        onRecUpdate = update;
        return true;
      }),
      stop: vi.fn(() => { active = false; }),
      cancel: vi.fn(() => { active = false; onRecUpdate = null; }),
      isActive: () => active,
    };
    const emitRec = (snap: RecordingSnapshot) => {
      if (!onRecUpdate) throw new Error('No active recognizer callback');
      if (snap.status === 'completed' || snap.status === 'error' || snap.status === 'cancelled') active = false;
      onRecUpdate(snap);
    };
    const synthesis = createSynthesisMock();
    const getVocabulary = (): VocabularySnapshot => selectActiveVocabulary(repository.getSnapshot(), 'local-demo');
    const controller = createVisitController({
      clock: fixedClock,
      persistence: repository,
      getVocabulary,
      cancelSpeech: () => undefined,
    });

    let resolveMic!: (stream: { getTracks(): Array<{ stop(): void }> }) => void;
    const requestMicrophone = vi.fn(() => new Promise<{ getTracks(): Array<{ stop(): void }> }>((resolve) => {
      resolveMic = resolve;
    }));
    const capabilities: SpeechCapabilities = {
      recognition: 'standard',
      recognitionSupported: true,
      synthesisSupported: true,
      hindiVoiceAvailable: true,
    };

    const voice = createVoiceCapture({
      recognizer,
      synthesis,
      controller,
      isOnline: () => true,
      capabilities: () => capabilities,
      requestMicrophone,
      getVocabulary,
    });

    // 1. Start visit recording while 'पांव भारी' -> swelling is active
    const p01 = repository.getSnapshot()!.beneficiaries.find((b) => b.id === 'P01')!;
    expect(controller.start(p01, 'granted')).toBe(true);
    if (controller.getSnapshot().phase === 'consent_required') {
      expect(controller.consent('granted', controller.getSnapshot().context!)).toBe(true);
    }
    expect(voice.start({ kind: 'visit_summary' })).toBe(true);

    // Mutate repository mid-recording: delete 'पांव भारी', add 'माथा भारी' -> headache
    expect(repository.updateVocabulary('local-demo', [
      {
        id: 'sym-2',
        alias: 'माथा भारी',
        normalizedAlias: 'माथा भारी',
        target: { kind: 'symptom', code: 'headache' },
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
      initialEntries[1]!,
      initialEntries[2]!,
    ], 1).ok).toBe(true);

    resolveMic({ getTracks: () => [{ stop: vi.fn() }] });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Hints frozen at voice.start() -> contains 'पांव भारी', not 'माथा भारी' or 'मासी'
    expect(startedStreamCalls).toHaveLength(1);
    expect(startedStreamCalls[0]!.hints).toEqual(['पांव भारी']);

    // Complete recording with both aliases -> must parse using pre-recording frozen snapshot ONLY ('पांव भारी' -> swelling)
    await act(async () => {
      emitRec({
        recordingId: 'r-1',
        status: 'completed',
        finalText: 'सात महीने, BP 120 by 80, पांव भारी है, माथा भारी है, एक हफ्ते बाद फॉलो अप।',
        interimText: '',
        soundDetected: true,
        elapsedMs: 100,
        runCount: 1,
        endReason: 'stopped',
        error: null,
      });
      await Promise.resolve();
    });
    const afterVisit = controller.getSnapshot().engine!.visit;
    expect(afterVisit.symptoms.value).toEqual(['swelling']);
    expect(afterVisit.notes).toContain('माथा भारी');

    // 2. Assistant capture mid-recording mutation stability + spoken clarification
    controller.discard();
    const onSelectPatient = vi.fn();

    function AssistantHost() {
      const snap = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
      const vocab = selectActiveVocabulary(snap, 'local-demo');
      return (
        <VoiceAssistant
          open
          onOpen={vi.fn()}
          onClose={vi.fn()}
          voice={voice}
          voiceConsent="granted"
          onGrantConsent={vi.fn()}
          beneficiaries={snap!.beneficiaries}
          savedVisits={snap!.savedVisits}
          snapshot={snap}
          today="2026-11-27"
          activeClaimMonth="2026-11"
          inVisit={false}
          canRequestReview={false}
          sessionGeneration={0}
          currentRoute="today"
          onNavigate={vi.fn()}
          onSelectPatient={onSelectPatient}
          onOpenVisitDetail={vi.fn()}
          onOpenReview={vi.fn()}
          vocabulary={vocab}
        />
      );
    }

    render(<AssistantHost />);
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.startMic }));

    // Delete all nicknames in repository while assistant mic is open & pending permission
    act(() => {
      expect(repository.updateVocabulary('local-demo', [
        {
          id: 'sym-2',
          alias: 'माथा भारी',
          normalizedAlias: 'माथा भारी',
          target: { kind: 'symptom', code: 'headache' },
          enabled: true,
          createdAt: now,
          updatedAt: now,
        },
      ], 2).ok).toBe(true);
    });

    resolveMic({ getTracks: () => [{ stop: vi.fn() }] });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Assistant hints frozen at startAssistant ('माथा भारी' from version 2, never nicknames)
    expect(startedStreamCalls).toHaveLength(2);
    expect(startedStreamCalls[1]!.hints).toEqual(['माथा भारी']);

    // Emit shared nickname command -> must resolve via pre-recording frozen vocabulary to P01 + P05 clarification
    act(() => {
      emitRec({
        recordingId: 'r-2',
        status: 'completed',
        finalText: 'मासी की मुलाकात शुरू करो',
        interimText: '',
        soundDetected: true,
        elapsedMs: 100,
        runCount: 1,
        endReason: 'stopped',
        error: null,
      });
    });
    expect(screen.getByText(p0Copy.assistant.clarificationPrompt)).toBeVisible();
    expect(screen.getByRole('button', { name: /सुनीता देवी · रमेश · घर 12/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /सुनीता देवी · महेश · घर 27/ })).toBeVisible();

    // Spoken clarification via mic narrows cleanly to P05!
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.startMic }));
    resolveMic({ getTracks: () => [{ stop: vi.fn() }] });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      emitRec({
        recordingId: 'r-3',
        status: 'completed',
        finalText: 'घर 27',
        interimText: '',
        soundDetected: true,
        elapsedMs: 100,
        runCount: 1,
        endReason: 'stopped',
        error: null,
      });
    });
    expect(screen.getByRole('status')).toHaveTextContent(/सुनीता देवी · पति: महेश · घर 27/);
    fireEvent.click(screen.getByRole('button', { name: 'चुनें' }));
    expect(onSelectPatient).toHaveBeenCalledWith('P05');
  });

  it('PV-T16: isolates vocabulary across ashaId profile switches and wipes all scopes on reset()', async () => {
    installBrowserSpeechMock();
    signIn({ name: 'मीरा देवी', ashaId: '1001' });
    const repository = createLocalVisitRepository({ clock: fixedClock });
    const synthesis = createSynthesisMock();

    render(<App clock={fixedClock} repository={repository} synthesis={synthesis} />);

    // Profile 1001 teaches 'पांव भारी' -> swelling
    fireEvent.click(screen.getByRole('button', { name: 'सेटिंग्स' }));
    expect(screen.getByTestId('vocabulary-scope')).toHaveTextContent('1001');
    await teachWordInSettings({
      alias: 'पांव भारी',
      category: 'symptom',
      targetValue: 'swelling',
      expectedReviewText: /पांव भारी → सूजन/,
    });
    expect(selectActiveVocabulary(repository.getSnapshot(), '1001').entries).toHaveLength(1);

    // Switch to profile 2002 -> isolated scope, empty vocabulary
    act(() => {
      signIn({ name: 'सीता देवी', ashaId: '2002' });
    });
    expect(screen.getByTestId('vocabulary-scope')).toHaveTextContent('2002');
    expect(screen.getByTestId('vocabulary-empty')).toBeVisible();
    expect(screen.queryByText('पांव भारी')).not.toBeInTheDocument();

    // Teach 'ताकत पुड़िया' -> IFA under profile 2002
    await teachWordInSettings({
      alias: 'ताकत पुड़िया',
      category: 'medicine',
      targetValue: 'IFA',
      expectedReviewText: /ताकत पुड़िया → IFA/,
    });
    expect(selectActiveVocabulary(repository.getSnapshot(), '2002').entries).toHaveLength(1);
    expect(selectActiveVocabulary(repository.getSnapshot(), '1001').entries).toHaveLength(1);

    // Sign out -> scope returns to local-demo without exposing 1001 or 2002 words
    fireEvent.click(screen.getByRole('button', { name: 'साइन आउट' }));
    expect(screen.getByTestId('vocabulary-scope')).toHaveTextContent('local-demo');
    expect(screen.getByTestId('vocabulary-empty')).toBeVisible();

    // Reset demo wipes ALL vocabulary scopes cleanly
    fireEvent.click(screen.getByRole('button', { name: 'डेमो रीसेट करें' }));
    const confirmDialog = screen.getByRole('alertdialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'डेमो रीसेट करें' }));

    const afterReset = repository.getSnapshot()!;
    expect(afterReset.vocabulary).toEqual({ version: 0, scopes: {} });
    expect(selectActiveVocabulary(afterReset, '1001').entries).toEqual([]);
    expect(selectActiveVocabulary(afterReset, '2002').entries).toEqual([]);
    expect(selectActiveVocabulary(afterReset, 'local-demo').entries).toEqual([]);
  });

  it('enforces zero console PII, alias, transcript, or clinical note leaks across Settings dictation, VoiceAssistant lookup, Visit recording, and vocabulary updates', async () => {
    installBrowserSpeechMock();
    const consoleSpies = [
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'info').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
      vi.spyOn(console, 'debug').mockImplementation(() => undefined),
    ];

    const repository = createLocalVisitRepository({ clock: fixedClock });
    const synthesis = createSynthesisMock();
    render(<App clock={fixedClock} repository={repository} synthesis={synthesis} />);

    const sensitiveTokens = [
      'पांव भारी',
      'ताकत पुड़िया',
      'बड़ी दीदी',
      'सुनीता देवी',
      'रमेश',
      'गुप्त नोट्स विवरण',
      normalizeText('पांव भारी'),
    ];

    // 1. Settings dictation preview + teach + edit + disable + delete
    fireEvent.click(screen.getByRole('button', { name: 'सेटिंग्स' }));
    fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.teachButton }));
    fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.allowConsent }));
    fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.speakWord }));
    act(() => {
      MockBrowserRecognition.instances.at(-1)!.emitResult('पांव भारी');
    });
    fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.stopListening }));
    fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.reviewStepButton }));
    fireEvent.click(screen.getByRole('button', { name: p2Copy.vocabulary.saveButton }));

    await teachWordInSettings({
      alias: 'ताकत पुड़िया',
      category: 'medicine',
      targetValue: 'IFA',
      expectedReviewText: /ताकत पुड़िया → IFA/,
    });
    await teachWordInSettings({
      alias: 'बड़ी दीदी',
      category: 'beneficiary',
      targetValue: 'P01',
      expectedReviewText: /बड़ी दीदी → सुनीता देवी/,
    });
    fireEvent.click(screen.getByRole('button', { name: /बंद करें — ताकत पुड़िया/ }));
    fireEvent.click(screen.getByRole('button', { name: /चालू करें — ताकत पुड़िया/ }));

    // 2. VoiceAssistant nickname lookup via mic
    fireEvent.click(screen.getByRole('button', { name: 'वापस' }));
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.startMic }));
    act(() => {
      MockBrowserRecognition.instances.at(-1)!.emitResult('बड़ी दीदी की मुलाकात शुरू करो');
    });
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.stopMic }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'चुनें' }));
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-phase', 'ready');

    // 3. Visit recording using custom aliases and clinical notes
    fireEvent.click(screen.getByRole('button', { name: 'बोलना शुरू करें' }));
    act(() => {
      MockBrowserRecognition.instances.at(-1)!.emitResult(
        'सात महीने, BP 130 by 90, पांव भारी है, ताकत पुड़िया दे दी, गुप्त नोट्स विवरण, एक हफ्ते बाद फॉलो अप।',
      );
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: voiceCopy.stop }));
      await Promise.resolve();
    });

    const serializedConsoleOutput = consoleSpies
      .flatMap((spy) => spy.mock.calls.map((args) => JSON.stringify(args)))
      .join('\n');

    for (const token of sensitiveTokens) {
      expect(serializedConsoleOutput).not.toContain(token);
    }
    // Specifically verify error/warn/log/info had zero emissions
    for (const spy of consoleSpies.slice(0, 4)) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
