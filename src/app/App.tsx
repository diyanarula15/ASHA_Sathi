import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { dateInTimeZone, systemClock, type Clock } from '../domain/clock';
import { createBeneficiaries } from '../fixtures/beneficiaries';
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
import { StatusLabel } from '../components/StatusLabel';
import { Capture } from '../features/capture/Capture';
import { ConfirmationScreen } from '../features/confirmation/ConfirmationScreen';
import { CorrectionScreen } from '../features/confirmation/CorrectionScreen';
import { DueList } from '../features/due-list/DueList';
import { ExtractedReview } from '../features/visit-review/ExtractedReview';
import { OptionalReview } from '../features/visit-review/OptionalReview';
import { FinalReview } from '../features/visit-review/FinalReview';
import { SessionReceipt } from '../features/visit-review/SessionReceipt';
import { createVisitController } from '../features/visit-workflow/controller';
import type { VisitController } from '../features/visit-workflow/contracts';
import { createVoiceCapture } from '../features/voice/voiceCapture';
import type { VoiceCapture } from '../features/voice/contracts';
import { en, formatDate, hi } from '../i18n';
import { Settings } from './Settings';
import { useConnectivity } from './useConnectivity';
import '../styles/workflow.css';

type Page = Tab | 'settings' | 'anm' | 'visit';
type Props = { clock?: Clock; controller?: VisitController; synthesis?: SpeechSynthesisProvider; voice?: VoiceCapture };

export default function App({ clock = systemClock, controller: suppliedController, synthesis: suppliedSynthesis, voice: suppliedVoice }: Props) {
  const [synthesis] = useState(() => suppliedSynthesis ?? createBrowserSpeechSynthesis());
  // The controller is created before the voice capture that depends on it, so it reaches voice through this ref.
  const voiceRef = useRef<VoiceCapture | null>(null);
  const [controller] = useState(() => suppliedController ?? createVisitController({
    clock, cancelSpeech: () => { synthesis.cancel(); voiceRef.current?.cancel(); },
  }));
  const workflow = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [beneficiaries, setBeneficiaries] = useState(() => createBeneficiaries(clock));
  const [page, setPage] = useState<Page>('today');
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [actionDialog, setActionDialog] = useState<'reset' | 'discard' | null>(null);
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const [capabilities, setCapabilities] = useState(detectSpeechCapabilities);
  // Read by the voice capture at start time, so it always sees the current network and simulation state.
  const liveRef = useRef({ online: true, simulatedOffline: false, capabilities: detectSpeechCapabilities() });
  const mainRef = useRef<HTMLElement>(null);
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const online = useConnectivity();
  const closeDialog = useCallback(() => { setPendingId(null); setActionDialog(null); }, []);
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

  useEffect(() => subscribeSpeechCapabilities(setCapabilities), []);
  useEffect(() => { liveRef.current = { online, simulatedOffline, capabilities }; }, [online, simulatedOffline, capabilities]);
  useEffect(() => {
    voiceRef.current = voice;
    return () => { voiceRef.current = null; };
  }, [voice]);
  useEffect(() => {
    mainRef.current?.querySelector<HTMLElement>('h1')?.focus();
  }, [page, workflow.phase, workflow.engine?.activePrompt?.promptId]);
  useEffect(() => {
    if (!workflow.engine || workflow.phase === 'finalized') return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [workflow.engine, workflow.phase]);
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
    if (workflow.engine?.visit.beneficiaryId === id) { setPage('visit'); return; }
    if (workflow.engine) {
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
      controller.reset();
      setBeneficiaries(createBeneficiaries(clock));
      setSimulatedOffline(false);
    } else controller.discard();
    closeDialog();
    setPage('today');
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
      case 'finalizing': return <FinalReview {...props} />;
      case 'finalized': return <SessionReceipt {...props} onReturn={goToday} />;
      case 'processing':
        if (workflow.editingField === 'symptoms' || workflow.editingField === 'medicinesGiven') return <OptionalReview {...props} />;
        if (workflow.editingField) return <CorrectionScreen {...props} voice={voice} />;
        return <Capture {...props} voice={voice} />;
      default: return <Capture {...props} voice={voice} />;
    }
  };

  return <>
    <div className={`app-shell${inVisit || page === 'anm' ? ' without-nav' : ''}`} inert={pendingId !== null || actionDialog !== null}>
      <header className="app-header">
        <div className="brand-row">
          <div className="brand">
            <span className="brand-icon"><Icon name="document" size={25} /></span>
            <span><span className="brand-name" lang="en">{hi.brand}</span><span className="brand-subtitle">{hi.brandSubtitle}</span></span>
          </div>
          {!inVisit && page !== 'anm' && page !== 'settings' && <button type="button" className="settings-button" onClick={() => setPage('settings')}><Icon name="settings" size={22} /><span>{hi.settings}</span></button>}
        </div>
        <p className="header-date"><Icon name="calendar" size={18} /><span>{formatDate(dateInTimeZone(clock()))}</span></p>
        <div className="network-row">
          <p className="network-status" data-testid="actual-network" role="status"><Icon name="network" size={18} /><span>{hi.actualNetwork}: {online ? hi.online : hi.offline}</span></p>
          <StatusLabel tone={simulatedOffline ? 'amber' : 'neutral'}>{simulatedOffline ? hi.simulationOn : hi.simulationOff}</StatusLabel>
        </div>
      </header>
      <main ref={mainRef} className="main-content">
        {inVisit && selected && workflow.engine && <div className="visit-workflow" data-testid="working-draft" data-beneficiary-id={workflow.engine.visit.beneficiaryId} data-visit-id={workflow.engine.visit.id} data-phase={workflow.phase}>
          <div className="workflow-navigation">
            <button type="button" className="back-button" onClick={goToday}><Icon name="back" />{hi.back}</button>
            {workflow.phase !== 'finalized' && <button type="button" className="workflow-discard" onClick={() => openAction('discard')}>{hi.discard}</button>}
          </div>
          <PatientHeader beneficiary={selected} />
          {visitScreen()}
        </div>}
        {page === 'today' && <>
          {workflow.engine && selected && <button type="button" className="resume-banner" onClick={() => setPage('visit')}><Icon name="visits" /><span>{hi.draftResume}<span className="small">{selected.name} · {hi.house} {selected.householdLabel}</span></span></button>}
          <DueList beneficiaries={beneficiaries} onSelect={selectBeneficiary} />
        </>}
        {page === 'visits' && <><h1 tabIndex={-1}>{hi.visits}</h1><p className="english" lang="en">{en.visits}</p><EmptyState title={hi.visitsEmpty} description={hi.visitsHelp} icon="visits" /></>}
        {page === 'claim' && <><h1 tabIndex={-1}>{hi.claimHeading}</h1><p className="english" lang="en">{en.claim}</p><EmptyState title={hi.claimEmpty} description={hi.claimHelp} icon="claim" /></>}
        {page === 'settings' && <>
          <button type="button" className="back-button" onClick={() => setPage('today')}><Icon name="back" />{hi.back}</button>
          <Settings simulatedOffline={simulatedOffline} onToggleOffline={() => { const next = !simulatedOffline; liveRef.current.simulatedOffline = next; setSimulatedOffline(next); }} capabilities={capabilities} consent={workflow.consent}
            onRevoke={() => { stopSpeech(); controller.revokeConsent(); }} onAnm={() => setPage('anm')} onReset={() => openAction('reset')} />
        </>}
        {page === 'anm' && <><h1 tabIndex={-1}>{hi.anmHeading}</h1><p className="english" lang="en">{en.anm}</p><EmptyState title={hi.anmEmpty} description={hi.anmHelp} icon="people" /><PrimaryButton variant="secondary" onClick={() => setPage('today')}>{hi.returnAsha}</PrimaryButton></>}
        <aside className="synthetic-disclaimer"><strong>{hi.synthetic} · {hi.prototype}</strong><p>{hi.syntheticDetail}</p></aside>
      </main>
      {!inVisit && page !== 'anm' && <BottomNav current={page as Tab | 'settings'} onNavigate={setPage} />}
    </div>
    {pendingId && selected && <DraftSwitchDialog current={selected} returnFocusTo={dialogTrigger.current} onCancel={closeDialog}
      onResume={() => { closeDialog(); setPage('visit'); }} onDiscard={() => {
        const beneficiary = beneficiaries.find((item) => item.id === pendingId);
        stopSpeech(); controller.discard(); closeDialog();
        if (beneficiary && controller.start(beneficiary)) setPage('visit');
      }} />}
    {actionDialog && <ConfirmActionDialog title={actionDialog === 'reset' ? hi.resetTitle : hi.discardTitle} description={actionDialog === 'reset' ? hi.resetHelp : hi.discardHelp}
      confirmLabel={actionDialog === 'reset' ? hi.reset : hi.discard} returnFocusTo={dialogTrigger.current} onConfirm={confirmAction} onCancel={closeDialog} />}
  </>;
}
