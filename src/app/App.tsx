import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { dateInTimeZone, systemClock, type Clock } from '../domain/clock';
import { createBeneficiaries } from '../fixtures/beneficiaries';
import type { LocalVisitRepository } from '../services/persistence/contracts';
import { createLocalVisitRepository } from '../services/persistence/localRepository';
import { createSyncRunner, type RemoteVisitAdapter, type SyncState } from '../services/sync';
import { detectSpeechCapabilities, subscribeSpeechCapabilities } from '../services/speech/capabilities';
import { createBrowserRecognizer } from '../services/speech/recognition';
import { createBrowserSpeechSynthesis } from '../services/speech/synthesis';
import type { SpeechSynthesisProvider } from '../services/speech/contracts';
import { BottomNav, type Tab } from '../components/BottomNav';
import { ConfirmActionDialog } from '../components/ConfirmActionDialog';
import { ConsentSheet } from '../components/ConsentSheet';
import { DraftSwitchDialog } from '../components/DraftSwitchDialog';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { PatientHeader } from '../components/PatientHeader';
import { PrimaryButton } from '../components/PrimaryButton';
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
import type { VisitController, WorkflowPersistenceError } from '../features/visit-workflow/contracts';
import { createVoiceCapture } from '../features/voice/voiceCapture';
import type { VoiceCapture } from '../features/voice/contracts';
import { formatDate, hi } from '../i18n';
import { persistenceCopy, recoveryReason } from '../i18n/persistence';
import { personName } from '../i18n/names';
import { Settings } from './Settings';
import { PrefToggles } from '../components/PrefToggles';
import { signOut, useProfile } from './profile';
import { useLang } from '../i18n/locale';
import { useConnectivity } from './useConnectivity';
import '../styles/workflow.css';

type Page = Tab | 'settings' | 'anm' | 'visit';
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
  const [runner] = useState(() => repository && createSyncRunner({ repository, clock, remote, isOnline: () => navigator.onLine }));
  const sync = useSyncExternalStore(runner?.subscribe ?? subscribeNoop, runner?.getState ?? getIdleSync);
  const [synthesis] = useState(() => suppliedSynthesis ?? createBrowserSpeechSynthesis());
  // The controller is created before the voice capture that depends on it, so it reaches voice through this ref.
  const voiceRef = useRef<VoiceCapture | null>(null);
  const [controller] = useState(() => suppliedController ?? createVisitController({
    clock, persistence: repository, cancelSpeech: () => { synthesis.cancel(); voiceRef.current?.cancel(); },
  }));
  const workflow = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  useLang(); // re-render the whole tree when the interface language changes
  const profile = useProfile();
  const [memoryBeneficiaries] = useState(() => repository ? [] : createBeneficiaries(clock));
  const beneficiaries = persisted?.beneficiaries ?? memoryBeneficiaries;
  const savedVisits = persisted?.savedVisits ?? [];
  const [page, setPage] = useState<Page>('today');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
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
  const savedVisitCount = savedVisits.length;
  const closeDialog = useCallback(() => { setPendingId(null); setActionDialog(null); }, []);
  const dialogOpen = pendingId !== null || actionDialog !== null;
  const inVisit = page === 'visit' && workflow.engine !== null;
  const selected = workflow.beneficiary;
  const [voice] = useState(() => suppliedVoice ?? createVoiceCapture({
    recognizer: createBrowserRecognizer(),
    synthesis,
    controller,
    // The recognizer polls this and ends the session with 'offline', keeping heard text as recovered text.
    isOnline: () => navigator.onLine && !liveRef.current.simulatedOffline,
    capabilities: () => liveRef.current.capabilities,
  }));
  // Speech output goes through the voice capture so the microphone is always stopped before the app speaks.
  const voiceSynthesis = useMemo<SpeechSynthesisProvider>(() => ({ ...synthesis, speak: voice.speak }), [synthesis, voice]);
  const stopSpeech = () => { synthesis.cancel(); voice.cancel(); };
  const retrySync = () => { void runner?.run(); };

  useEffect(() => subscribeSpeechCapabilities(setCapabilities), []);
  useEffect(() => { liveRef.current = { online, simulatedOffline, capabilities }; }, [online, simulatedOffline, capabilities]);
  useEffect(() => {
    runner?.setOnline(canSync);
    if (canSync) void runner?.run();
  }, [runner, canSync, savedVisitCount]);
  useEffect(() => () => runner?.cancel(), [runner]);
  useEffect(() => {
    voiceRef.current = voice;
    return () => { voiceRef.current = null; };
  }, [voice]);
  useEffect(() => {
    mainRef.current?.querySelector<HTMLElement>('h1')?.focus();
  }, [page, detailId, workflow.phase, workflow.engine?.activePrompt?.promptId]);
  useEffect(() => {
    if (!workflow.engine || workflow.phase === 'finalized' || (repository && !workflow.persistenceError)) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [repository, workflow.engine, workflow.phase, workflow.persistenceError]);
  useEffect(() => {
    const cancelOnHide = () => { if (document.hidden) { synthesis.cancel(); voice.cancel(); controller.suspend(); } };
    document.addEventListener('visibilitychange', cancelOnHide);
    return () => { document.removeEventListener('visibilitychange', cancelOnHide); synthesis.cancel(); voice.cancel(); };
  }, [controller, synthesis, voice]);

  const goToday = () => {
    stopSpeech();
    if (workflow.phase === 'finalized') controller.closeReceipt();
    else controller.suspend();
    setPage('today');
  };
  const selectBeneficiary = (id: string) => {
    const beneficiary = beneficiaries.find((item) => item.id === id);
    if (!beneficiary) return;
    if (workflow.phase === 'finalized' && !controller.closeReceipt()) return;
    const { engine } = controller.getSnapshot();
    if (engine?.visit.beneficiaryId === id) { setPage('visit'); return; }
    if (engine) {
      dialogTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setPendingId(id);
      return;
    }
    if (controller.start(beneficiary)) setPage('visit');
  };
  const openAction = (action: 'reset' | 'discard') => {
    stopSpeech();
    dialogTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setActionDialog(action);
  };
  const confirmAction = () => {
    stopSpeech();
    if (actionDialog === 'reset') {
      runner?.cancel();
      if (!controller.reset()) return;
      setMemoryOffline(false);
      setSettingsWriteFailed(false);
      setDetailId(null);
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
    controller.closeReceipt();
    setDetailId(id);
    setPage('visits');
  };

  const visitScreen = () => {
    const props = { snapshot: workflow, controller };
    switch (workflow.phase) {
      case 'consent_required':
        return <ConsentSheet
          onAllow={() => { if (workflow.context) controller.consent('granted', workflow.context); }}
          onDecline={() => { if (workflow.context) controller.consent('declined', workflow.context); }}
        />;
      case 'extracted': return <ExtractedReview {...props} />;
      case 'confirming': return <ConfirmationScreen {...props} synthesis={voiceSynthesis} voice={voice} />;
      case 'correcting':
      case 'asking_missing':
      case 'manual_field_entry': return <CorrectionScreen {...props} voice={voice} />;
      case 'reviewing_optional': return <OptionalReview {...props} />;
      case 'review':
      case 'finalizing': return <FinalReview {...props} durable={repository !== undefined} />;
      case 'finalized': return <SessionReceipt {...props}
        currentVisit={savedVisits.find(({ id, revision }) => id === workflow.receipt?.visit.id && revision === workflow.receipt?.visit.revision)}
        synthesis={voiceSynthesis} sync={sync} canSync={canSync} onRetry={retrySync}
        onDetails={showSavedDetails} onReturn={goToday} />;
      case 'processing':
        if (workflow.editingField === 'symptoms' || workflow.editingField === 'medicinesGiven') return <OptionalReview {...props} />;
        if (workflow.editingField) return <CorrectionScreen {...props} voice={voice} />;
        return <Capture {...props} voice={voice} />;
      default: return <Capture {...props} voice={voice} />;
    }
  };

  const workflowWriteError = workflow.persistenceError && persistenceErrorText(workflow.persistenceError);
  return <>
    <div className={`app-shell${inVisit || page === 'anm' || needsRecovery ? ' without-nav' : ''}`} inert={dialogOpen}>
      <header className="app-header">
        <div className="brand-row">
          <div className="brand">
            <div className="brand-text">
              <p className="brand-name">{profile ? `${hi.hello}, ${profile.name.split(' ')[0]}` : <span lang="en">{hi.brand}</span>}</p>
              <p className="header-meta">
                <span>{formatDate(dateInTimeZone(clock()))}</span>
                <span className="network-status" data-testid="actual-network" role="status">
                  <span className={`network-dot${online ? ' is-online' : ''}`} aria-hidden="true" />
                  <span className="sr-only">{hi.actualNetwork}: </span>{online ? hi.online : hi.offline}
                </span>
                {/* Only shown when on; screen readers always hear the demo mode. */}
                <span className={simulatedOffline ? 'header-sim' : 'sr-only'}>{simulatedOffline ? hi.simulationOn : hi.simulationOff}</span>
              </p>
            </div>
          </div>
          <div className="header-actions"><PrefToggles />
          {!needsRecovery && !inVisit && page !== 'anm' && page !== 'settings' && <button type="button" className="settings-button" onClick={() => setPage('settings')}><Icon name="settings" size={22} /><span className="sr-only">{hi.settings}</span></button>}</div>
        </div>
      </header>
      <main ref={mainRef} className="main-content">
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
          <DueList beneficiaries={beneficiaries} savedVisits={savedVisits} onSelect={selectBeneficiary} />
        </>}
        {page === 'visits' && <VisitHistory repositorySnapshot={persisted} detailId={detailId} onSelect={setDetailId} sync={sync} canSync={canSync} onRetry={retrySync} />}
        {page === 'claim' && <MonthlyClaims snapshot={persisted} clock={clock} />}
        {page === 'settings' && <>
          <button type="button" className="back-button" onClick={() => setPage('today')}><Icon name="back" />{hi.back}</button>
          {profile && <section className="settings-section profile-row" aria-label={hi.signedInAs}>
            <span className="bc-avatar" aria-hidden="true">{profile.name.charAt(0)}</span>
            <span className="profile-text"><strong>{profile.name}</strong><span className="small muted">{hi.ashaId} {profile.ashaId}</span></span>
            <button type="button" className="button button--secondary profile-signout" onClick={() => { stopSpeech(); controller.suspend(); signOut(); }}>{hi.signOut}</button>
          </section>}
          <Settings simulatedOffline={simulatedOffline} onToggleOffline={toggleOffline} settingsWriteFailed={settingsWriteFailed}
            pendingSync={persisted?.outbox.length} capabilities={capabilities} consent={workflow.consent}
            onRevoke={() => { stopSpeech(); controller.revokeConsent(); }} onAnm={() => { stopSpeech(); controller.suspend(); setPage('anm'); }} onReset={() => openAction('reset')} />
        </>}
        {page === 'anm' && (repository && persisted
          ? <AnmDashboard repository={repository} snapshot={persisted} onReturn={() => { stopSpeech(); setPage('today'); }} onReset={() => openAction('reset')} />
          : <><h1 tabIndex={-1}>{hi.anmHeading}</h1><EmptyState title={hi.anmEmpty} description={hi.anmHelp} icon="people" /><PrimaryButton variant="secondary" onClick={() => setPage('today')}>{hi.returnAsha}</PrimaryButton></>)}
        </>}
        {page === 'settings' && <aside className="synthetic-disclaimer"><strong>{hi.synthetic} · {hi.prototype}</strong><p>{hi.syntheticDetail}</p></aside>}
      </main>
      {!needsRecovery && !inVisit && page !== 'anm' && <BottomNav current={page as Tab | 'settings'} onNavigate={(tab) => { setDetailId(null); setPage(tab); }} />}
    </div>
    {pendingId && selected && <DraftSwitchDialog current={selected} returnFocusTo={dialogTrigger.current} onCancel={closeDialog}
      error={workflow.persistenceError === 'DISCARD_FAILED' ? persistenceCopy.discardFailed : undefined}
      onResume={() => { closeDialog(); setPage('visit'); }} onDiscard={() => {
        const beneficiary = beneficiaries.find((item) => item.id === pendingId);
        stopSpeech();
        if (!controller.discard()) return;
        closeDialog();
        if (beneficiary && controller.start(beneficiary)) setPage('visit');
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
