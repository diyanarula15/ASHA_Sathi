import { useCallback, useEffect, useRef, useState } from 'react';
import { dateInTimeZone, systemClock, type Clock } from '../domain/clock';
import { createWorkingDraft } from '../domain/draft';
import type { Visit } from '../domain/types';
import { createBeneficiaries } from '../fixtures/beneficiaries';
import { detectSpeechCapabilities, subscribeSpeechCapabilities } from '../services/speech/capabilities';
import { BottomNav, type Tab } from '../components/BottomNav';
import { ConsentSheet } from '../components/ConsentSheet';
import { DraftSwitchDialog } from '../components/DraftSwitchDialog';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { PatientHeader } from '../components/PatientHeader';
import { PrimaryButton } from '../components/PrimaryButton';
import { StatusLabel } from '../components/StatusLabel';
import { CaptureFoundation } from '../features/capture/CaptureFoundation';
import { DueList } from '../features/due-list/DueList';
import { en, formatDate, hi } from '../i18n';
import { Settings, type ConsentStatus } from './Settings';
import { useConnectivity } from './useConnectivity';

type Page = Tab | 'settings' | 'anm' | 'consent' | 'capture';

export default function App({ clock = systemClock }: { clock?: Clock }) {
  const [beneficiaries] = useState(() => createBeneficiaries(clock));
  const [page, setPage] = useState<Page>('today');
  const [draft, setDraft] = useState<Visit | null>(null);
  const [consent, setConsent] = useState<ConsentStatus>('unknown');
  const [draftConsentHandled, setDraftConsentHandled] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const [capabilities, setCapabilities] = useState(detectSpeechCapabilities);
  const mainRef = useRef<HTMLElement>(null);
  const draftSwitchTriggerRef = useRef<HTMLElement | null>(null);
  const online = useConnectivity();
  const capturing = page === 'capture' || page === 'consent';
  const selected = beneficiaries.find((beneficiary) => beneficiary.id === draft?.beneficiaryId);
  const closeDialog = useCallback(() => setPendingId(null), []);

  useEffect(() => subscribeSpeechCapabilities(setCapabilities), []);
  useEffect(() => {
    mainRef.current?.querySelector<HTMLElement>('h1')?.focus();
  }, [page]);
  useEffect(() => {
    if (!draft) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [draft]);

  const openDraft = (id: string) => {
    const beneficiary = beneficiaries.find((candidate) => candidate.id === id);
    if (!beneficiary) return;
    setDraft(createWorkingDraft(beneficiary, { clock }));
    setDraftConsentHandled(consent === 'granted');
    setPage(consent === 'granted' ? 'capture' : 'consent');
  };

  const selectBeneficiary = (id: string) => {
    if (draft?.beneficiaryId === id) {
      setPage(draftConsentHandled ? 'capture' : 'consent');
      return;
    }
    if (draft) {
      draftSwitchTriggerRef.current = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
      setPendingId(id);
      return;
    }
    openDraft(id);
  };

  return (
    <>
      <div
        className={`app-shell${capturing || page === 'anm' ? ' without-nav' : ''}`}
        inert={pendingId !== null}
      >
        <header className="app-header">
          <div className="brand-row">
            <div className="brand">
              <span className="brand-icon"><Icon name="document" size={25} /></span>
              <span>
                <span className="brand-name" lang="en">{hi.brand}</span>
                <span className="brand-subtitle">{hi.brandSubtitle}</span>
              </span>
            </div>
            {!capturing && page !== 'anm' && page !== 'settings' && (
              <button type="button" className="settings-button" onClick={() => setPage('settings')}>
                <Icon name="settings" size={22} />
                <span>{hi.settings}</span>
              </button>
            )}
          </div>
          <p className="header-date">
            <Icon name="calendar" size={18} />
            <span>{formatDate(dateInTimeZone(clock()))}</span>
          </p>
          <div className="network-row">
            <p className="network-status" data-testid="actual-network" role="status">
              <Icon name="network" size={18} />
              <span>{hi.actualNetwork}: {online ? hi.online : hi.offline}</span>
            </p>
            <StatusLabel tone={simulatedOffline ? 'amber' : 'neutral'}>
              {simulatedOffline ? hi.simulationOn : hi.simulationOff}
            </StatusLabel>
          </div>
        </header>

        <main ref={mainRef} className="main-content">
          {capturing && selected && draft && (
            <div
              data-testid="working-draft"
              data-beneficiary-id={draft.beneficiaryId}
              data-visit-id={draft.id}
            >
              <button type="button" className="back-button" onClick={() => setPage('today')}>
                <Icon name="back" />{hi.back}
              </button>
              <PatientHeader beneficiary={selected} />
              {page === 'consent' ? (
                <ConsentSheet
                  onAllow={() => {
                    setConsent('granted');
                    setDraftConsentHandled(true);
                    setPage('capture');
                  }}
                  onDecline={() => {
                    setConsent('declined');
                    setDraftConsentHandled(true);
                    setPage('capture');
                  }}
                />
              ) : (
                <CaptureFoundation
                  draft={draft}
                  onTranscriptChange={(transcript) =>
                    setDraft((current) => current ? { ...current, transcript } : null)
                  }
                />
              )}
            </div>
          )}

          {page === 'today' && (
            <>
              {draft && selected && (
                <button
                  type="button"
                  className="resume-banner"
                  onClick={() => setPage(draftConsentHandled ? 'capture' : 'consent')}
                >
                  <Icon name="visits" />
                  <span>
                    {hi.draftResume}
                    <span className="small">{selected.name} · {hi.house} {selected.householdLabel}</span>
                  </span>
                </button>
              )}
              <DueList beneficiaries={beneficiaries} onSelect={selectBeneficiary} />
            </>
          )}

          {page === 'visits' && (
            <>
              <h1 tabIndex={-1}>{hi.visits}</h1>
              <p className="english" lang="en">{en.visits}</p>
              <EmptyState title={hi.visitsEmpty} description={hi.visitsHelp} icon="visits" />
            </>
          )}

          {page === 'claim' && (
            <>
              <h1 tabIndex={-1}>{hi.claimHeading}</h1>
              <p className="english" lang="en">{en.claim}</p>
              <EmptyState title={hi.claimEmpty} description={hi.claimHelp} icon="claim" />
            </>
          )}

          {page === 'settings' && (
            <>
              <button type="button" className="back-button" onClick={() => setPage('today')}>
                <Icon name="back" />{hi.back}
              </button>
              <Settings
                simulatedOffline={simulatedOffline}
                onToggleOffline={() => setSimulatedOffline((current) => !current)}
                capabilities={capabilities}
                consent={consent}
                onRevoke={() => {
                  setConsent('unknown');
                  setDraftConsentHandled(false);
                }}
                onAnm={() => setPage('anm')}
              />
            </>
          )}

          {page === 'anm' && (
            <>
              <h1 tabIndex={-1}>{hi.anmHeading}</h1>
              <p className="english" lang="en">{en.anm}</p>
              <EmptyState title={hi.anmEmpty} description={hi.anmHelp} icon="people" />
              <PrimaryButton variant="secondary" onClick={() => setPage('today')}>
                {hi.returnAsha}
              </PrimaryButton>
            </>
          )}

          <aside className="synthetic-disclaimer">
            <strong>{hi.synthetic} · {hi.prototype}</strong>
            <p>{hi.syntheticDetail}</p>
          </aside>
        </main>

        {!capturing && page !== 'anm' && (
          <BottomNav current={page as Tab | 'settings'} onNavigate={setPage} />
        )}
      </div>

      {pendingId && selected && (
        <DraftSwitchDialog
          current={selected}
          returnFocusTo={draftSwitchTriggerRef.current}
          onCancel={closeDialog}
          onResume={() => {
            setPendingId(null);
            setPage(draftConsentHandled ? 'capture' : 'consent');
          }}
          onDiscard={() => {
            openDraft(pendingId);
            setPendingId(null);
          }}
        />
      )}
    </>
  );
}
