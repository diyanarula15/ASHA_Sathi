import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { isFinalReviewEligible } from '../domain/confirmation';
import { dateInTimeZone, systemClock, type Clock } from '../domain/clock';
import { selectDailyBriefing } from '../domain/dailyBriefing';
import { preloadAssistantNluModel } from '../domain/nlu/modelLoader';
import type { Beneficiary, CorrectionRequest, FollowUpDraftLink, Visit, VocabularySnapshot } from '../domain/types';
import { selectActiveVocabulary, vocabularyScopeFor } from '../domain/vocabulary';
import { createBeneficiaries } from '../fixtures/beneficiaries';
import type { LocalVisitRepository } from '../services/persistence/contracts';
import { createLocalVisitRepository } from '../services/persistence/localRepository';
import { createSyncRunner, type RemoteVisitAdapter, type SyncState } from '../services/sync';
import { detectSpeechCapabilities, subscribeSpeechCapabilities } from '../services/speech/capabilities';
import { createPreferredRecognizer } from '../services/speech/preferredRecognizer';
import { getLocalSpeechStatus, localCaptureSupported } from '../services/speech/localStatus';
import { createBrowserSpeechSynthesis } from '../services/speech/synthesis';
import type { SpeechSynthesisProvider } from '../services/speech/contracts';
import { BottomNav, type Tab } from '../components/BottomNav';
import { ConfirmActionDialog } from '../components/ConfirmActionDialog';
import { ConsentSheet } from '../components/ConsentSheet';
import { DraftSwitchDialog } from '../components/DraftSwitchDialog';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { PatientHeader } from '../components/PatientHeader';
import { LanguageToggle } from '../components/PrefToggles';
import { PrimaryButton } from '../components/PrimaryButton';
import { WireLogo } from '../components/WireLogo';
import { VoiceAssistant } from '../features/assistant/VoiceAssistant';
import { Capture } from '../features/capture/Capture';
import { ConfirmationScreen } from '../features/confirmation/ConfirmationScreen';
import { CorrectionScreen } from '../features/confirmation/CorrectionScreen';
import { DueList } from '../features/due-list/DueList';
import { MonthlyClaims } from '../features/claims/MonthlyClaims';
import { AnmDashboard } from '../features/anm/AnmDashboard';
import { ExtractedReview } from '../features/visit-review/ExtractedReview';
import { OptionalReview } from '../features/visit-review/OptionalReview';
import { FinalReview } from '../features/visit-review/FinalReview';
import { SessionReceipt } from '../features/visit-review/SessionReceipt';
import { VisitHistory } from '../features/visit-review/VisitHistory';
import { createVisitController } from '../features/visit-workflow/controller';
import type { VisitController, VisitWorkflowPhase, WorkflowPersistenceError } from '../features/visit-workflow/contracts';
import { createVoiceCapture } from '../features/voice/voiceCapture';
import type { VoiceCapture } from '../features/voice/contracts';
import { formatDate, hi } from '../i18n';
import { persistenceCopy, recoveryReason } from '../i18n/persistence';
import { personName } from '../i18n/names';
import { Settings } from './Settings';
import { signOut, useProfile } from './profile';
import { useLang } from '../i18n/locale';
import { useConnectivity } from './useConnectivity';
import '../styles/workflow.css';

type Page = Tab | 'settings' | 'anm' | 'visit';
type PendingSwitchAction =
  | { kind: 'beneficiary'; id: string; autoArmMic?: boolean }
  | { kind: 'correction'; visit: Visit; request: CorrectionRequest }
  | { kind: 'follow_up'; beneficiary: Beneficiary; task: FollowUpDraftLink };
type Props = {
  clock?: Clock;
  controller?: VisitController;
  repository?: LocalVisitRepository;
  remote?: RemoteVisitAdapter;
  synthesis?: SpeechSynthesisProvider;
  voice?: VoiceCapture;
};
const idleSync: SyncState = { running: false, error: null };
const subscribeNoop = () => () => {};
const noSnapshot = () => null;
const getIdleSync = () => idleSync;
const ASSISTANT_BLOCKED_PHASES = new Set<VisitWorkflowPhase>([
  'confirming', 'correcting', 'asking_missing', 'manual_field_entry',
  'consent_required', 'finalizing', 'finalized',
]);
// A function, not a module-level map, so the text follows the interface language at render time.
function persistenceErrorText(error: WorkflowPersistenceError): string {
  const texts: Record<WorkflowPersistenceError, string> = {
    DRAFT_WRITE_FAILED: persistenceCopy.draftWriteFailed,
    CONSENT_WRITE_FAILED: persistenceCopy.consentWriteFailed,
    DISCARD_FAILED: persistenceCopy.discardFailed,
    RESET_FAILED: persistenceCopy.resetFailed,
  };
  return texts[error];
}

export default function App({
  clock = systemClock, controller: suppliedController, repository: suppliedRepository, remote,
  synthesis: suppliedSynthesis, voice: suppliedVoice,
}: Props) {
  const [repository] = useState(() => suppliedRepository ?? (suppliedController ? undefined : createLocalVisitRepository({ clock })));
  const persisted = useSyncExternalStore(repository?.subscribe ?? subscribeNoop, repository?.getSnapshot ?? noSnapshot);
  const profile = useProfile();
  const vocabularyScope = vocabularyScopeFor(profile);
  const activeVocabulary = useMemo(() => selectActiveVocabulary(persisted, vocabularyScope), [persisted, vocabularyScope]);
  const profileRef = useRef(profile);
  const vocabRef = useRef<VocabularySnapshot>(activeVocabulary);
  const getCurrentVocabulary = () => (
    repository
      ? selectActiveVocabulary(repository.getSnapshot(), vocabularyScopeFor(profileRef.current))
      : vocabRef.current
  );
  const [runner] = useState(() => repository && createSyncRunner({ repository, clock, remote, isOnline: () => navigator.onLine }));
  const sync = useSyncExternalStore(runner?.subscribe ?? subscribeNoop, runner?.getState ?? getIdleSync);
  const [synthesis] = useState(() => suppliedSynthesis ?? createBrowserSpeechSynthesis());
  // The controller is created before the voice capture that depends on it, so it reaches voice through this ref.
  const voiceRef = useRef<VoiceCapture | null>(null);
  const [controller] = useState(() => suppliedController ?? createVisitController({
    clock,
    persistence: repository,
    cancelSpeech: () => { synthesis.cancel(); voiceRef.current?.cancel(); },
    getVocabulary: getCurrentVocabulary,
  }));
  const workflow = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const lang = useLang(); // re-render the whole tree when the interface language changes
  const [memoryBeneficiaries] = useState(() => repository ? [] : createBeneficiaries(clock));
  const beneficiaries = persisted?.beneficiaries ?? memoryBeneficiaries;
  const savedVisits = persisted?.savedVisits ?? [];
  const [page, setPage] = useState<Page>('today');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [historyMonth, setHistoryMonth] = useState<string | undefined>(undefined);
  const today = dateInTimeZone(clock());
  const currentMonth = today.slice(0, 7);
  const [selectedClaimMonth, setSelectedClaimMonth] = useState<string | null>(null);
  const claimMonth = selectedClaimMonth ?? currentMonth;
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantConsent, setAssistantConsent] = useState(false);
  const [pendingAutoArm, setPendingAutoArm] = useState<{ beneficiaryId: string; token: number } | null>(null);
  const [handsFreeSessionId, setHandsFreeSessionId] = useState<string | null>(null);
  const autoArmSeqRef = useRef(0);
  const consumeAutoArm = useCallback((token: number) => {
    setPendingAutoArm((cur) => (cur?.token === token ? null : cur));
  }, []);
  const [speakingBriefing, setSpeakingBriefing] = useState(false);
  const briefingSpeakIdRef = useRef(0);
  const [pendingAction, setPendingAction] = useState<PendingSwitchAction | null>(null);
  const [actionDialog, setActionDialog] = useState<'reset' | 'discard' | null>(null);
  const [memoryOffline, setMemoryOffline] = useState(false);
  const [settingsWriteFailed, setSettingsWriteFailed] = useState(false);
  const simulatedOffline = persisted?.settings.simulatedOffline ?? memoryOffline;
  const [capabilities, setCapabilities] = useState(detectSpeechCapabilities);
  // Read by the voice capture at start time, so it always sees the current network and simulation state.
  const liveRef = useRef({ online: true, simulatedOffline: false, capabilities: detectSpeechCapabilities() });
  const mainRef = useRef<HTMLElement>(null);
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const online = useConnectivity();
  const needsRecovery = repository !== undefined && persisted === null;
  const canSync = online && !simulatedOffline && persisted !== null;
  const outboxSignature = (persisted?.outbox ?? []).map((item) => `${item.visitId}:${item.revision}`).join('|');
  const undeliveredCorrectionCount = (persisted?.correctionRequests ?? []).filter((req) => !req.deliveredToLocal).length;
  const closeDialog = useCallback(() => { setPendingAction(null); setActionDialog(null); }, []);
  const dialogOpen = pendingAction !== null || actionDialog !== null;
  const inVisit = page === 'visit' && workflow.engine !== null;
  const selected = workflow.beneficiary;
  const [voice] = useState(() => suppliedVoice ?? createVoiceCapture({
    recognizer: createPreferredRecognizer(),
    synthesis,
    controller,
    // The recognizer polls this and ends the session with 'offline', keeping heard text as recovered text.
    isOnline: () => !liveRef.current.simulatedOffline && (navigator.onLine || (localCaptureSupported() && getLocalSpeechStatus().state === 'ready')),
    capabilities: () => liveRef.current.capabilities,
    getVocabulary: getCurrentVocabulary,
  }));
  const voiceState = useSyncExternalStore(voice.subscribe, voice.getState, voice.getState);
  const briefing = useMemo(() => selectDailyBriefing(persisted, today), [persisted, today]);
  // Speech output goes through the voice capture so the microphone is always stopped before the app speaks.
  const voiceSynthesis = useMemo<SpeechSynthesisProvider>(() => ({ ...synthesis, speak: voice.speak }), [synthesis, voice]);
  const stopSpeech = useCallback(() => {
    briefingSpeakIdRef.current += 1;
    setSpeakingBriefing(false);
    synthesis.cancel();
    voice.cancelAssistant?.();
    voice.cancel();
  }, [synthesis, voice]);
  const retrySync = () => { void runner?.run(); };

  useEffect(() => subscribeSpeechCapabilities(setCapabilities), []);
  useEffect(() => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(() => { void preloadAssistantNluModel(); }, { timeout: 2500 });
      return () => { win.cancelIdleCallback?.(id); };
    }
    const timer = window.setTimeout(() => { void preloadAssistantNluModel(); }, 1500);
    return () => { window.clearTimeout(timer); };
  }, []);
  useEffect(() => { liveRef.current = { online, simulatedOffline, capabilities }; }, [online, simulatedOffline, capabilities]);
  useEffect(() => { profileRef.current = profile; vocabRef.current = activeVocabulary; }, [profile, activeVocabulary]);
  useEffect(() => {
    runner?.setOnline(canSync);
    if (canSync) void runner?.run();
  }, [runner, canSync, outboxSignature, undeliveredCorrectionCount]);
  useEffect(() => () => runner?.cancel(), [runner]);
  useEffect(() => {
    voiceRef.current = voice;
    return () => { voiceRef.current = null; };
  }, [voice]);
  useEffect(() => {
    try { window.scrollTo?.(0, 0); } catch { /* jsdom has no layout scroll */ }
    mainRef.current?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
  }, [page, detailId, workflow.phase, workflow.engine?.activePrompt?.promptId]);
  useEffect(() => {
    let sectionTitle: string = hi.todayHeading;
    if (inVisit && selected) sectionTitle = personName(selected.name);
    else if (page === 'visits') sectionTitle = detailId ? persistenceCopy.details : hi.visits;
    else if (page === 'claim') sectionTitle = hi.claimHeading;
    else if (page === 'settings') sectionTitle = hi.settings;
    else if (page === 'anm') sectionTitle = hi.anmHeading;
    document.title = `${hi.brandHindi} · ${sectionTitle}`;
  }, [lang, page, detailId, inVisit, selected]);
  useEffect(() => {
    if (!workflow.engine || workflow.phase === 'finalized' || (repository && !workflow.persistenceError)) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [repository, workflow.engine, workflow.phase, workflow.persistenceError]);
  useEffect(() => {
    const cancelOnHide = () => {
      if (document.hidden) {
        briefingSpeakIdRef.current += 1;
        setSpeakingBriefing(false);
        setPendingAutoArm(null);
        synthesis.cancel();
        voice.cancelAssistant?.();
        voice.cancel();
        controller.suspend();
      }
    };
    document.addEventListener('visibilitychange', cancelOnHide);
    return () => {
      document.removeEventListener('visibilitychange', cancelOnHide);
      synthesis.cancel();
      voice.cancelAssistant?.();
      voice.cancel();
    };
  }, [controller, synthesis, voice]);

  const goToday = () => {
    stopSpeech();
    setPendingAutoArm(null);
    setHandsFreeSessionId(null);
    setAssistantOpen(false);
    setDetailId(null);
    if (workflow.phase === 'finalized') controller.closeReceipt();
    else controller.suspend();
    setPage('today');
  };
  const selectBeneficiary = (id: string, options?: { autoArmMic?: boolean }) => {
    const beneficiary = beneficiaries.find((item) => item.id === id);
    if (!beneficiary) return;
    if (workflow.phase === 'finalized' && !controller.closeReceipt()) return;
    const canQueueAutoArm = Boolean(options?.autoArmMic) && effectiveVoiceConsent === 'granted';
    const { engine } = controller.getSnapshot();
    if (engine?.visit.beneficiaryId === id && !workflow.correctionMeta && !workflow.followUpTask) {
      setPage('visit');
      setPendingAutoArm(
        canQueueAutoArm ? { beneficiaryId: id, token: ++autoArmSeqRef.current } : null,
      );
      setHandsFreeSessionId(canQueueAutoArm ? (controller.getSnapshot().context?.sessionId ?? null) : null);
      return;
    }
    if (engine) {
      setPendingAutoArm(null);
      dialogTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setPendingAction({ kind: 'beneficiary', id, autoArmMic: canQueueAutoArm });
      return;
    }
    if (controller.start(beneficiary)) {
      setPage('visit');
      setPendingAutoArm(
        canQueueAutoArm ? { beneficiaryId: id, token: ++autoArmSeqRef.current } : null,
      );
      setHandsFreeSessionId(canQueueAutoArm ? (controller.getSnapshot().context?.sessionId ?? null) : null);
    }
  };
  const startCorrectionTask = (visit: Visit, request: CorrectionRequest) => {
    stopSpeech();
    if (workflow.phase === 'finalized' && !controller.closeReceipt()) return;
    const current = controller.getSnapshot();
    if (current.engine) {
      if (current.correctionMeta?.request.id === request.id) {
        setPage('visit');
        return;
      }
      dialogTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setPendingAction({ kind: 'correction', visit, request });
      return;
    }
    if (controller.startCorrection(visit, request)) setPage('visit');
  };
  const startFollowUpTask = (beneficiary: Beneficiary, task: FollowUpDraftLink) => {
    stopSpeech();
    if (workflow.phase === 'finalized' && !controller.closeReceipt()) return;
    const current = controller.getSnapshot();
    if (current.engine) {
      if (current.followUpTask?.taskId === task.taskId) {
        setPage('visit');
        return;
      }
      dialogTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setPendingAction({ kind: 'follow_up', beneficiary, task });
      return;
    }
    if (controller.startFollowUp(beneficiary, task)) setPage('visit');
  };
  const openAction = (action: 'reset' | 'discard') => {
    stopSpeech();
    setPendingAutoArm(null);
    setAssistantOpen(false);
    dialogTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setActionDialog(action);
  };
  const confirmAction = () => {
    stopSpeech();
    setPendingAutoArm(null);
    setHandsFreeSessionId(null);
    setAssistantOpen(false);
    if (actionDialog === 'reset') {
      runner?.cancel();
      if (!controller.reset()) return;
      setAssistantConsent(false);
      setMemoryOffline(false);
      setSettingsWriteFailed(false);
      setDetailId(null);
      setHistoryMonth(undefined);
      setSelectedClaimMonth(null);
    } else if (!controller.discard()) return;
    closeDialog();
    setPage('today');
  };
  const toggleOffline = () => {
    const next = !simulatedOffline;
    if (repository && !repository.updatePreferences({ simulatedOffline: next }).ok) {
      setSettingsWriteFailed(true);
      return;
    }
    liveRef.current.simulatedOffline = next;
    if (!repository) setMemoryOffline(next);
    setSettingsWriteFailed(false);
  };
  const showSavedDetails = (id: string) => {
    stopSpeech();
    if (workflow.phase === 'finalized') controller.closeReceipt();
    else controller.suspend();
    setHistoryMonth(undefined);
    setDetailId(id);
    setPage('visits');
  };

  const sessionGeneration = repository?.getGeneration?.() ?? 0;
  const activeClaimMonth = page === 'claim' ? claimMonth : today.slice(0, 7);
  const currentRoute = page === 'visits' && detailId
    ? `visits:${detailId}`
    : inVisit ? `visit:${workflow.context?.sessionId ?? ''}` : page;
  const assistantEligible = !needsRecovery && page !== 'anm';
  const clinicalBlocked = inVisit && ASSISTANT_BLOCKED_PHASES.has(workflow.phase);
  const voiceBusy = Boolean(
    voiceState.recording && ['connecting', 'listening', 'stopping'].includes(voiceState.recording.status),
  ) || Boolean(voice.isBusy?.());
  const assistantDisabled = clinicalBlocked || dialogOpen || voiceBusy;
  const modalOpen = assistantOpen && assistantEligible && !clinicalBlocked && !dialogOpen;
  const effectiveVoiceConsent = workflow.consent === 'granted' || assistantConsent ? 'granted' : workflow.consent;
  const canRequestReview = Boolean(
    inVisit && workflow.engine && workflow.editingField === null
    && (workflow.phase === 'review'
      || (workflow.phase === 'reviewing_optional'
        && isFinalReviewEligible(workflow.engine)
        && (workflow.summary?.optionalClarifications.length ?? 0) === 0)),
  );

  const navigateFromAssistant = (dest: 'today' | 'visits' | 'claim') => {
    stopSpeech();
    if (dest === 'today') { goToday(); return; }
    if (workflow.phase === 'finalized') controller.closeReceipt();
    else controller.suspend();
    setDetailId(null);
    setHistoryMonth(undefined);
    setPage(dest);
  };
  const openReviewFromAssistant = () => {
    if (!inVisit || !workflow.engine || !workflow.context) return;
    if (workflow.phase === 'review') { setPage('visit'); return; }
    if (canRequestReview && controller.continue(workflow.context)) setPage('visit');
  };
  const grantAssistantConsent = () => {
    if (controller.grantConsent) {
      controller.grantConsent();
    } else if (workflow.phase === 'consent_required' && workflow.context) {
      controller.consent('granted', workflow.context);
    }
    setAssistantConsent(true);
  };
  const speakBriefing = (text: string) => {
    const id = ++briefingSpeakIdRef.current;
    setSpeakingBriefing(true);
    void voice.speak({ sessionId: `briefing-${id}`, language: 'hi-IN', text }).then(
      () => { if (briefingSpeakIdRef.current === id) setSpeakingBriefing(false); },
      () => { if (briefingSpeakIdRef.current === id) setSpeakingBriefing(false); },
    );
  };
  const stopBriefing = () => {
    briefingSpeakIdRef.current += 1;
    setSpeakingBriefing(false);
    voice.cancel();
  };

  const visitScreen = () => {
    const props = { snapshot: workflow, controller };
    switch (workflow.phase) {
      case 'consent_required':
        return <ConsentSheet
          liveSpeechAvailable={!simulatedOffline && (capabilities.recognition === 'local' || (online && capabilities.recognitionSupported))}
          onAllow={() => { if (workflow.context) controller.consent('granted', workflow.context); }}
          onDecline={() => { setAssistantConsent(false); if (workflow.context) controller.consent('declined', workflow.context); }}
        />;
      case 'extracted': return <ExtractedReview
        {...props}
        handsFreeAutoAdvance={handsFreeSessionId !== null && handsFreeSessionId === workflow.context?.sessionId}
        onCancelHandsFree={() => setHandsFreeSessionId(null)}
      />;
      case 'confirming': return <ConfirmationScreen {...props} synthesis={voiceSynthesis} voice={voice} />;
      case 'correcting':
      case 'asking_missing':
      case 'manual_field_entry': return <CorrectionScreen {...props} voice={voice} />;
      case 'reviewing_optional': return <OptionalReview
        {...props}
        voice={voice}
        handsFreeAutoAdvance={handsFreeSessionId !== null && handsFreeSessionId === workflow.context?.sessionId}
        onCancelHandsFree={() => setHandsFreeSessionId(null)}
      />;
      case 'review':
      case 'finalizing': return <FinalReview
        {...props}
        durable={repository !== undefined}
        savedVisits={savedVisits}
        onClearFollowUpLink={() => { if (workflow.context) controller.clearFollowUpLink(workflow.context); }}
      />;
      case 'finalized': return <SessionReceipt {...props}
        currentVisit={savedVisits.find(({ id, revision }) => id === workflow.receipt?.visit.id && revision === workflow.receipt?.visit.revision)}
        synthesis={voiceSynthesis} sync={sync} canSync={canSync} onRetry={retrySync}
        onDetails={showSavedDetails} onReturn={goToday} />;
      case 'processing':
        if (workflow.editingField === 'symptoms' || workflow.editingField === 'medicinesGiven') return <OptionalReview {...props} voice={voice} />;
        if (workflow.editingField) return <CorrectionScreen {...props} voice={voice} />;
        return <Capture {...props} voice={voice} savedVisits={savedVisits} vocabulary={activeVocabulary} />;
      default: return (
        <Capture
          {...props}
          voice={voice}
          savedVisits={savedVisits}
          vocabulary={activeVocabulary}
          autoArmToken={
            page === 'visit'
            && workflow.phase === 'ready'
            && pendingAutoArm !== null
            && pendingAutoArm.beneficiaryId === workflow.engine?.visit.beneficiaryId
              ? pendingAutoArm.token
              : null
          }
          onConsumeAutoArm={consumeAutoArm}
        />
      );
    }
  };

  const workflowWriteError = workflow.persistenceError && persistenceErrorText(workflow.persistenceError);
  return <>
    <div className={`app-shell${inVisit || page === 'anm' || needsRecovery ? ' without-nav' : ''}`} inert={dialogOpen || modalOpen}>
      <a href="#main-content" className="skip-link">{hi.skipToContent}</a>
      <header className="app-header">
        <div className="brand-row">
          <div className="brand">
            <button
              type="button"
              className="brand-home"
              onClick={goToday}
              disabled={needsRecovery}
              aria-label={hi.homeLogoLabel}
              aria-current={page === 'today' && !inVisit ? 'page' : undefined}
            >
              <span className="brand-mark" aria-hidden="true">
                <WireLogo size={34} />
              </span>
              <span className="brand-text">
                <span className="brand-name notranslate" translate="no">
                  {profile ? (
                    <>
                      <span className="brand-greet">{hi.hello}, </span>
                      <strong className="brand-person">{profile.name.split(' ')[0]}</strong>
                    </>
                  ) : (
                    <span lang="en">{hi.brand}</span>
                  )}
                </span>
              </span>
            </button>
          </div>
          <div className="header-actions">
          {assistantEligible && <VoiceAssistant
            open={modalOpen}
            onOpen={() => { if (!assistantDisabled) { stopSpeech(); setAssistantOpen(true); } }}
            onClose={() => setAssistantOpen(false)}
            disabled={assistantDisabled}
            voice={voice}
            voiceConsent={effectiveVoiceConsent}
            onGrantConsent={grantAssistantConsent}
            beneficiaries={beneficiaries}
            savedVisits={savedVisits}
            snapshot={persisted}
            today={today}
            activeClaimMonth={activeClaimMonth}
            inVisit={inVisit}
            canRequestReview={canRequestReview}
            sessionGeneration={sessionGeneration}
            currentRoute={currentRoute}
            onNavigate={navigateFromAssistant}
            onSelectPatient={(id) => { setAssistantOpen(false); selectBeneficiary(id); }}
            onHandsFreeSelectPatient={(id) => { setAssistantOpen(false); selectBeneficiary(id, { autoArmMic: true }); }}
            onOpenVisitDetail={(visitId) => { setAssistantOpen(false); showSavedDetails(visitId); }}
            onOpenReview={() => { setAssistantOpen(false); openReviewFromAssistant(); }}
            onStartCorrection={(visit, req) => { setAssistantOpen(false); startCorrectionTask(visit, req); }}
            onStartFollowUp={(beneficiary, task) => { setAssistantOpen(false); startFollowUpTask(beneficiary, task); }}
            vocabulary={activeVocabulary}
          />}
          {!needsRecovery && !inVisit && page !== 'anm' && page !== 'settings' && <button type="button" className="settings-button" title={hi.settings} onClick={() => { stopSpeech(); setPage('settings'); }}><Icon name="settings" size={20} /><span className="sr-only">{hi.settings}</span></button>}
          <LanguageToggle /></div>
        </div>
        <p className="header-meta">
          <span>{formatDate(today)}</span>
          <span className="header-meta-right">
            <span className="network-status" data-testid="actual-network" role="status">
              <span className={`network-dot${online ? ' is-online' : ''}`} aria-hidden="true" />
              <span className="sr-only">{hi.actualNetwork}: </span>{online ? hi.online : hi.offline}
            </span>
            {/* Only shown when on; screen readers always hear the demo mode. */}
            <span className={simulatedOffline ? 'header-sim' : 'sr-only'}>{simulatedOffline ? hi.simulationOn : hi.simulationOff}</span>
          </span>
        </p>
      </header>
      <main id="main-content" ref={mainRef} className="main-content">
        {needsRecovery ? <section className="review-screen" aria-labelledby="recovery-title">
          <h1 id="recovery-title" tabIndex={-1}>{persistenceCopy.recoveryHeading}</h1>
          <p role="alert">{recoveryReason(repository.getRecoveryError())}</p>
          <p>{persistenceCopy.recoveryHelp}</p>
          <PrimaryButton variant="danger" onClick={() => openAction('reset')}>{hi.reset}</PrimaryButton>
        </section> : <>
        {repository?.getRecoveryError() === 'STORAGE_CHANGED' && <div className="button-stack">
          <p role="alert">{recoveryReason('STORAGE_CHANGED')}</p>
          <PrimaryButton variant="secondary" onClick={() => window.location.reload()}>{persistenceCopy.reopenPage}</PrimaryButton>
        </div>}
        {!dialogOpen && workflowWriteError && <div className="button-stack">
          <p className="capture-error" role="alert">{workflowWriteError}</p>
          {(workflow.persistenceError === 'DRAFT_WRITE_FAILED' || workflow.persistenceError === 'CONSENT_WRITE_FAILED')
            && <PrimaryButton variant="secondary" onClick={() => controller.retryPersistence()}>{persistenceCopy.retry}</PrimaryButton>}
        </div>}
        {inVisit && selected && workflow.engine && <div className="visit-workflow" data-testid="working-draft" data-beneficiary-id={workflow.engine.visit.beneficiaryId} data-visit-id={workflow.engine.visit.id} data-phase={workflow.phase}>
          <div className="workflow-navigation">
            <button type="button" className="back-button" onClick={goToday}><Icon name="back" />{hi.back}</button>
            {workflow.phase !== 'finalized' && <button type="button" className="workflow-discard" onClick={() => openAction('discard')}>{hi.discard}</button>}
          </div>
          <PatientHeader beneficiary={selected} />
          {visitScreen()}
        </div>}
        {page === 'today' && <>
          {workflow.engine && selected && workflow.phase !== 'finalized' && <button type="button" className="resume-banner" onClick={() => setPage('visit')}><Icon name="visits" /><span>{hi.draftResume}<span className="small">{personName(selected.name)} · {hi.house} {selected.householdLabel}</span></span></button>}
          <DueList
            beneficiaries={beneficiaries}
            savedVisits={savedVisits}
            onSelect={selectBeneficiary}
            briefing={briefing}
            speakingBriefing={speakingBriefing}
            onSpeakBriefing={speakBriefing}
            onStopBriefing={stopBriefing}
            snapshot={persisted}
            today={today}
            correctionRequests={persisted?.correctionRequests}
            followUpCompletions={persisted?.followUpCompletions}
            onStartCorrection={startCorrectionTask}
            onStartFollowUp={startFollowUpTask}
            onViewVisit={showSavedDetails}
            inProgressDraftId={workflow.engine?.visit.id ?? null}
            inProgressFollowUpTaskId={workflow.followUpTask?.taskId ?? null}
          />
        </>}
        {page === 'visits' && (
          <VisitHistory
            key={historyMonth ?? 'all'}
            repositorySnapshot={persisted}
            detailId={detailId}
            onSelect={setDetailId}
            initialMonth={historyMonth}
            sync={sync}
            canSync={canSync}
            onRetry={retrySync}
          />
        )}
        {page === 'claim' && (
          <MonthlyClaims
            snapshot={persisted}
            clock={clock}
            month={claimMonth}
            onMonthChange={(nextMonth) => setSelectedClaimMonth(nextMonth === currentMonth ? null : nextMonth)}
            onOpenDetail={showSavedDetails}
            sync={sync}
            canSync={canSync}
            onRetry={retrySync}
            onOpenVisits={(month) => {
              setHistoryMonth(month);
              setDetailId(null);
              setPage('visits');
            }}
          />
        )}
        {page === 'settings' && <>
          <button type="button" className="back-button" onClick={() => setPage('today')}><Icon name="back" />{hi.back}</button>
          {profile && <section className="settings-section profile-row" aria-label={hi.signedInAs}>
            <span className="bc-avatar" aria-hidden="true">{profile.name.charAt(0)}</span>
            <span className="profile-text"><strong>{profile.name}</strong><span className="small muted">{hi.ashaId} {profile.ashaId}</span></span>
            <button type="button" className="button button--secondary profile-signout" onClick={() => { setPendingAutoArm(null); setHandsFreeSessionId(null); setAssistantConsent(false); setAssistantOpen(false); stopSpeech(); controller.suspend(); signOut(); }}>{hi.signOut}</button>
          </section>}
          <Settings simulatedOffline={simulatedOffline} onToggleOffline={toggleOffline} settingsWriteFailed={settingsWriteFailed}
            pendingSync={persisted?.outbox.length} capabilities={capabilities} consent={effectiveVoiceConsent}
            vocabulary={activeVocabulary} beneficiaries={beneficiaries} repository={repository} voice={voice}
            onGrantConsent={grantAssistantConsent}
            onRevoke={() => { setPendingAutoArm(null); setHandsFreeSessionId(null); setAssistantConsent(false); setAssistantOpen(false); stopSpeech(); controller.revokeConsent(); }} onAnm={() => { setPendingAutoArm(null); setHandsFreeSessionId(null); setAssistantOpen(false); stopSpeech(); controller.suspend(); setPage('anm'); }} onReset={() => openAction('reset')} />
        </>}
        {page === 'anm' && (repository && persisted
          ? <AnmDashboard repository={repository} snapshot={persisted} onReturn={() => { stopSpeech(); setPage('today'); }} onReset={() => openAction('reset')} />
          : <><h1 tabIndex={-1}>{hi.anmHeading}</h1><EmptyState title={hi.anmEmpty} description={hi.anmHelp} icon="people" /><PrimaryButton variant="secondary" onClick={() => setPage('today')}>{hi.returnAsha}</PrimaryButton></>)}
        </>}
        {page === 'settings' && <aside className="synthetic-disclaimer"><strong>{hi.synthetic} · {hi.prototype}</strong><p>{hi.syntheticDetail}</p></aside>}
      </main>
      {!needsRecovery && !inVisit && page !== 'anm' && <BottomNav current={page as Tab | 'settings'} onNavigate={(tab) => { stopSpeech(); setDetailId(null); setHistoryMonth(undefined); setPage(tab); }} />}
    </div>
    {pendingAction && selected && <DraftSwitchDialog current={selected} returnFocusTo={dialogTrigger.current} onCancel={closeDialog}
      error={workflow.persistenceError === 'DISCARD_FAILED' ? persistenceCopy.discardFailed : undefined}
      onResume={() => { closeDialog(); setPage('visit'); }} onDiscard={() => {
        const nextAction = pendingAction;
        stopSpeech();
        if (!controller.discard()) return;
        closeDialog();
        if (nextAction.kind === 'beneficiary') {
          const beneficiary = beneficiaries.find((item) => item.id === nextAction.id);
          if (beneficiary && controller.start(beneficiary)) {
            setPage('visit');
            if (nextAction.autoArmMic) {
              setPendingAutoArm({ beneficiaryId: beneficiary.id, token: ++autoArmSeqRef.current });
              setHandsFreeSessionId(controller.getSnapshot().context?.sessionId ?? null);
            } else {
              setHandsFreeSessionId(null);
            }
          }
        } else if (nextAction.kind === 'correction') {
          if (controller.startCorrection(nextAction.visit, nextAction.request)) setPage('visit');
        } else if (controller.startFollowUp(nextAction.beneficiary, nextAction.task)) {
          setPage('visit');
        }
      }} />}
    {actionDialog && <ConfirmActionDialog title={actionDialog === 'reset' ? hi.resetTitle : hi.discardTitle}
      description={actionDialog === 'reset' ? repository ? hi.resetHelp : hi.resetMemoryHelp : hi.discardHelp}
      confirmLabel={actionDialog === 'reset' ? hi.reset : hi.discard} returnFocusTo={dialogTrigger.current} onConfirm={confirmAction} onCancel={closeDialog}>
      {((actionDialog === 'reset' && workflow.persistenceError === 'RESET_FAILED')
        || (actionDialog === 'discard' && workflow.persistenceError === 'DISCARD_FAILED'))
        && <p className="capture-error" role="alert">{workflowWriteError}</p>}
    </ConfirmActionDialog>}
  </>;
}
