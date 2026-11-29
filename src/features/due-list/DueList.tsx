import { useState } from 'react';
import type {
  Beneficiary,
  CorrectionRequest,
  FollowUpCompletion,
  FollowUpDraftLink,
  Visit,
} from '../../domain/types';
import { dateInTimeZone, systemClock } from '../../domain/clock';
import { formatDailyBriefing, selectDueListSummary, type DailyBriefing } from '../../domain/dailyBriefing';
import {
  formatFollowUpBriefing,
  selectFollowUpSummary,
  selectFollowUpTasks,
  type FollowUpSummary,
  type FollowUpTaskStatus,
} from '../../domain/followUpPlanner';
import { formatDateReadback, numberToHindiWords } from '../../domain/language/numberToWords';
import { normalizeText } from '../../domain/language/normalize';
import { foldHinglishPhonetic } from '../../domain/nlu/transliterate';
import { BeneficiaryCard } from '../../components/BeneficiaryCard';
import { Icon } from '../../components/Icon';
import { PrimaryButton } from '../../components/PrimaryButton';
import { StatusLabel } from '../../components/StatusLabel';
import { WireframeAccent } from '../../components/WireframeAccent';
import { formatDate, hi } from '../../i18n';
import { captureCopy } from '../../i18n/capture';
import { hindiOf, useLang } from '../../i18n/locale';
import { latinName, personName } from '../../i18n/names';
import { p0Copy } from '../../i18n/p0';
import { persistenceCopy } from '../../i18n/persistence';
import type { PersistedSnapshot } from '../../services/persistence/contracts';
import '../../styles/review.css';
import '../../styles/claims.css';

type Props = {
  beneficiaries: readonly Beneficiary[];
  savedVisits: readonly Visit[];
  onSelect: (id: string) => void;
  briefing?: DailyBriefing;
  speakingBriefing?: boolean;
  onSpeakBriefing?: (text: string) => void;
  onStopBriefing?: () => void;
  snapshot?: PersistedSnapshot | null;
  today?: string;
  correctionRequests?: readonly CorrectionRequest[];
  followUpCompletions?: readonly FollowUpCompletion[];
  onStartCorrection?: (visit: Visit, request: CorrectionRequest) => void;
  onStartFollowUp?: (beneficiary: Beneficiary, task: FollowUpDraftLink) => void;
  onViewVisit?: (visitId: string) => void;
  inProgressDraftId?: string | null;
  inProgressFollowUpTaskId?: string | null;
};

type PlannerFilter = 'all' | FollowUpTaskStatus;
type BeneficiaryFilter = 'all' | 'remaining' | 'done';

const TASK_STATUS_TONE: Record<FollowUpTaskStatus, 'coral' | 'amber' | 'neutral' | 'teal'> = {
  overdue: 'coral',
  today: 'amber',
  upcoming: 'neutral',
  completed: 'teal',
};

function formatReminderText(
  summary: FollowUpSummary,
  correctionCount: number,
  lang: 'hi' | 'en',
): string {
  const parts: string[] = [];
  if (summary.overdueCount > 0) {
    parts.push(lang === 'en'
      ? `${summary.overdueCount} overdue follow-up${summary.overdueCount === 1 ? '' : 's'}`
      : `${summary.overdueCount} देर से फॉलो-अप`);
  }
  if (summary.todayCount > 0) {
    parts.push(lang === 'en'
      ? `${summary.todayCount} follow-up${summary.todayCount === 1 ? '' : 's'} due today`
      : `${summary.todayCount} आज देय फॉलो-अप`);
  }
  if (correctionCount > 0) {
    parts.push(lang === 'en'
      ? `${correctionCount} ANM correction request${correctionCount === 1 ? '' : 's'}`
      : `${correctionCount} ANM सुधार अनुरोध`);
  }
  return parts.join(' · ');
}

function formatFollowUpScheduleSpokenHindi(summary: FollowUpSummary): string {
  if (summary.totalOpen === 0) {
    return `अभी कोई फॉलो-अप काम बाकी नहीं है।${summary.completedTodayCount > 0 ? ` आज ${numberToHindiWords(summary.completedTodayCount)} फॉलो-अप पूरा हुआ है।` : ''}`;
  }
  const parts: string[] = [];
  if (summary.overdueCount > 0) parts.push(`${numberToHindiWords(summary.overdueCount)} देर से`);
  if (summary.todayCount > 0) parts.push(`${numberToHindiWords(summary.todayCount)} आज के लिए`);
  if (summary.upcomingCount > 0) parts.push(`${numberToHindiWords(summary.upcomingCount)} आने वाले`);
  if (summary.completedTodayCount > 0) parts.push(`${numberToHindiWords(summary.completedTodayCount)} आज पूरे हुए`);
  return `फॉलो-अप सूची में ${parts.join(', ')} हैं।`;
}

function matchesBeneficiaryQuery(beneficiary: Beneficiary, rawQuery: string): boolean {
  const normalized = normalizeText(rawQuery);
  if (!normalized) return true;
  const terms = normalized.split(/\s+/).filter(Boolean);
  const haystackRaw = normalizeText([
    beneficiary.name,
    latinName(beneficiary.name),
    beneficiary.husbandName,
    latinName(beneficiary.husbandName),
    beneficiary.householdLabel,
    `घर ${beneficiary.householdLabel}`,
    `house ${beneficiary.householdLabel}`,
    beneficiary.id,
    `anc-${beneficiary.ancStage}`,
    `anc ${beneficiary.ancStage}`,
  ].join(' '));
  const haystackFolded = foldHinglishPhonetic(haystackRaw);
  return terms.every((term) => {
    if (haystackRaw.includes(term)) return true;
    const folded = foldHinglishPhonetic(term);
    return folded.length >= 2 && haystackFolded.includes(folded);
  });
}

export function DueList({
  beneficiaries,
  savedVisits,
  onSelect,
  briefing,
  speakingBriefing = false,
  onSpeakBriefing,
  onStopBriefing,
  snapshot,
  today,
  correctionRequests,
  followUpCompletions,
  onStartCorrection,
  onStartFollowUp,
  onViewVisit,
  inProgressDraftId = null,
  inProgressFollowUpTaskId = null,
}: Props) {
  const lang = useLang();
  const [plannerFilter, setPlannerFilter] = useState<PlannerFilter>('all');
  const [beneficiaryFilter, setBeneficiaryFilter] = useState<BeneficiaryFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [audioSource, setAudioSource] = useState<string | null>(null);
  const activeAudio = speakingBriefing ? audioSource : null;

  const storageUnavailable = snapshot === null || briefing?.available === false;
  const effectiveBeneficiaries = snapshot?.beneficiaries ?? beneficiaries;
  const effectiveSavedVisits = snapshot?.savedVisits ?? savedVisits;
  const effectiveCorrections = correctionRequests ?? snapshot?.correctionRequests ?? [];
  const effectiveCompletions = followUpCompletions ?? snapshot?.followUpCompletions ?? [];
  const effectiveToday = today ?? (briefing ? briefing.today : dateInTimeZone(systemClock()));

  const summary = selectDueListSummary(effectiveBeneficiaries, effectiveSavedVisits);
  const completedIds = new Set(summary.completedIds);
  const done = summary.completedCount;
  const total = summary.totalCount;
  const next = summary.nextBeneficiary;

  const beneficiaryById = new Map(effectiveBeneficiaries.map((item) => [item.id, item]));
  const visitById = new Map(effectiveSavedVisits.map((item) => [item.id, item]));

  // Only delivered open correction requests may be shown in the local ASHA view.
  const deliveredCorrections = storageUnavailable
    ? []
    : effectiveCorrections
        .filter((req) => req.deliveredToLocal && req.status === 'requested')
        .map((request) => {
          const visit = visitById.get(request.visitId);
          return visit ? { request, visit } : null;
        })
        .filter((entry): entry is { request: CorrectionRequest; visit: Visit } => entry !== null);

  const visibleCorrectionsForPlanner = storageUnavailable
    ? []
    : effectiveCorrections.filter((req) => req.deliveredToLocal || req.status !== 'requested');
  const followUpTasks = storageUnavailable
    ? []
    : selectFollowUpTasks(effectiveSavedVisits, visibleCorrectionsForPlanner, effectiveCompletions, effectiveToday);
  const followUpSummary = storageUnavailable
    ? null
    : selectFollowUpSummary(followUpTasks, effectiveToday);

  const showReminder = Boolean(
    !storageUnavailable
    && followUpSummary
    && (followUpSummary.overdueCount > 0 || followUpSummary.todayCount > 0 || deliveredCorrections.length > 0),
  );

  const filteredTasks = followUpTasks.filter((task) =>
    plannerFilter === 'all' ? true : task.status === plannerFilter,
  );
  const filterOptions: readonly { value: PlannerFilter; label: string }[] = [
    { value: 'all', label: p0Copy.followUp.filters.all },
    { value: 'overdue', label: p0Copy.followUp.filters.overdue },
    { value: 'today', label: p0Copy.followUp.filters.today },
    { value: 'upcoming', label: p0Copy.followUp.filters.upcoming },
    { value: 'completed', label: p0Copy.followUp.filters.completed },
  ];

  const visitsFor = (beneficiary: Beneficiary) => effectiveSavedVisits.filter(
    (visit) => visit.status === 'saved' && visit.beneficiaryId === beneficiary.id && visit.ancStage === beneficiary.ancStage,
  );
  const latestFor = (matchingVisits: readonly Visit[]) => matchingVisits.at(-1);
  const remainingCount = Math.max(0, total - done);
  const hasSearch = searchQuery.trim().length > 0;
  const filteredBeneficiaries = effectiveBeneficiaries.filter((beneficiary) => {
    if (beneficiaryFilter === 'remaining' && completedIds.has(beneficiary.id)) return false;
    if (beneficiaryFilter === 'done' && !completedIds.has(beneficiary.id)) return false;
    return matchesBeneficiaryQuery(beneficiary, searchQuery);
  });
  const showPlannerBelowPatients = !storageUnavailable && followUpTasks.length === 0;

  const plannerSection = (
    <section id="due-planner" className="due-planner" aria-label={p0Copy.followUp.heading}>
      {storageUnavailable || !followUpSummary ? (
        <>
          <h2 className="due-briefing-title">{p0Copy.followUp.heading}</h2>
          <p className="due-briefing-unavailable" role="status">{p0Copy.followUp.unavailable}</p>
        </>
      ) : (
        <>
          <div className="due-planner-head">
            <h2 className="due-briefing-title">{p0Copy.followUp.heading}</h2>
            {onSpeakBriefing && (
              <button
                type="button"
                className="due-audio-pill"
                aria-label={speakingBriefing && activeAudio === 'followup' ? p0Copy.followUp.stopListening : p0Copy.followUp.listen}
                onClick={() => {
                  const isSpeakingSchedule = speakingBriefing && activeAudio === 'followup';
                  if (isSpeakingSchedule) {
                    setAudioSource(null);
                    onStopBriefing?.();
                  } else {
                    setAudioSource('followup');
                    onSpeakBriefing(formatFollowUpScheduleSpokenHindi(followUpSummary));
                  }
                }}
              >
                <Icon name={speakingBriefing && activeAudio === 'followup' ? 'stop' : 'volume'} size={16} />
                <span aria-hidden="true">{speakingBriefing && activeAudio === 'followup' ? hi.stopShort : hi.listenShort}</span>
              </button>
            )}
          </div>
          <p className="due-briefing-text">{formatFollowUpBriefing(followUpSummary, lang)}</p>
          <div className="due-filter-row" role="group" aria-label={p0Copy.followUp.filterLabel}>
            {filterOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                className="claims-chip due-chip"
                aria-pressed={plannerFilter === option.value}
                onClick={() => setPlannerFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          {filteredTasks.length === 0 ? (
            <p className="due-empty">{p0Copy.followUp.empty}</p>
          ) : (
            <div className="due-task-list">
              {filteredTasks.map((task) => {
                const beneficiary = beneficiaryById.get(task.beneficiaryId);
                const sourceVisit = visitById.get(task.sourceVisitId);
                const syncTone = task.sourceSyncStatus === 'synced'
                  ? 'teal'
                  : task.sourceSyncStatus === 'failed'
                    ? 'coral'
                    : 'amber';
                const syncLabel = task.sourceSyncStatus === 'synced'
                  ? persistenceCopy.synced
                  : task.sourceSyncStatus === 'failed'
                    ? persistenceCopy.syncFailed
                    : persistenceCopy.queued;
                const statusText = task.status === 'overdue'
                  ? (task.overdueDays === 1
                    ? p0Copy.followUp.overdueOneDay
                    : `${task.overdueDays} ${p0Copy.followUp.overdueDaysSuffix}`)
                  : p0Copy.followUp.statusLabels[task.status];
                const isResuming = inProgressFollowUpTaskId === task.id;
                const draftLink: FollowUpDraftLink = {
                  taskId: task.id,
                  sourceVisitId: task.sourceVisitId,
                  sourceRevision: task.sourceRevision,
                  dueDate: task.dueDate,
                };
                return (
                  <article
                    className="due-task-card"
                    key={task.id}
                    data-follow-up-task-id={task.id}
                    data-task-beneficiary-id={task.beneficiaryId}
                  >
                    <div className="due-task-head">
                      <div>
                        <h3 className="due-task-name">{beneficiary ? personName(beneficiary.name) : task.beneficiaryId}</h3>
                        <p className="due-task-meta">
                          {beneficiary
                            ? `${hi.husband}: ${personName(beneficiary.husbandName)} · ${hi.house} ${beneficiary.householdLabel} · `
                            : ''}
                          <span className="patient-code">{task.beneficiaryId}</span>
                        </p>
                      </div>
                      <StatusLabel tone={TASK_STATUS_TONE[task.status]}>{statusText}</StatusLabel>
                    </div>
                    <p className="due-task-meta">
                      {p0Copy.followUp.sourceVisit}: <time dateTime={task.visitDate}>{formatDate(task.visitDate)}</time>
                      {sourceVisit ? ` · ANC-${sourceVisit.ancStage}` : ''}
                      {' · '}
                      {p0Copy.followUp.dueDate}: <time dateTime={task.dueDate}>{formatDate(task.dueDate)}</time>
                    </p>
                    <div className="due-task-badges">
                      <StatusLabel tone={syncTone}>{syncLabel}</StatusLabel>
                      {task.awaitingDateCorrection && (
                        <StatusLabel tone="amber">{p0Copy.followUp.awaitingDateCorrection}</StatusLabel>
                      )}
                    </div>
                    <div className="due-task-actions">
                      {task.status !== 'completed' && beneficiary && onStartFollowUp && (
                        <PrimaryButton onClick={() => onStartFollowUp(beneficiary, draftLink)}>
                          {isResuming ? p0Copy.followUp.resumeDraft : p0Copy.followUp.startFollowUp}
                        </PrimaryButton>
                      )}
                      {onViewVisit && (
                        <PrimaryButton variant="secondary" onClick={() => onViewVisit(task.sourceVisitId)}>
                          {p0Copy.followUp.viewSource}
                        </PrimaryButton>
                      )}
                      {task.status === 'completed' && task.completedByVisitId && onViewVisit && (
                        <PrimaryButton variant="secondary" onClick={() => onViewVisit(task.completedByVisitId!)}>
                          {p0Copy.followUp.viewCompleted}
                        </PrimaryButton>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );

  const beneficiarySection = (
    <section className="due-list-section" aria-label={hi.todayHeading}>
      <div className="due-list-head">
        <p className="list-title">{hi.todayHelp}</p>
        <div className="due-seg-filter" role="group" aria-label={hi.todayHeading}>
          <button
            type="button"
            className="due-seg-btn"
            aria-pressed={beneficiaryFilter === 'all'}
            onClick={() => setBeneficiaryFilter('all')}
          >
            {hi.filterAll} ({total})
          </button>
          <button
            type="button"
            className="due-seg-btn"
            aria-pressed={beneficiaryFilter === 'remaining'}
            onClick={() => setBeneficiaryFilter('remaining')}
          >
            {hi.remaining} ({remainingCount})
          </button>
          <button
            type="button"
            className="due-seg-btn"
            aria-pressed={beneficiaryFilter === 'done'}
            onClick={() => setBeneficiaryFilter('done')}
          >
            {hi.filterDone} ({done})
          </button>
        </div>
        <div className="due-search-wrap">
          <span className="due-search-icon" aria-hidden="true">
            <Icon name="search" size={18} />
          </span>
          <input
            type="search"
            className="due-search-input"
            value={searchQuery}
            placeholder={hi.searchPlaceholder}
            aria-label={hi.searchBeneficiaries}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
          {hasSearch && (
            <button
              type="button"
              className="due-search-clear"
              aria-label={hi.clearSearch}
              onClick={() => setSearchQuery('')}
            >
              <Icon name="close" size={16} />
            </button>
          )}
        </div>
      </div>
      {filteredBeneficiaries.length === 0 ? (
        <div className="due-empty-box">
          <p className="due-empty">
            {hasSearch
              ? hi.searchNoResults
              : beneficiaryFilter === 'remaining'
                ? hi.filterEmptyRemaining
                : hi.filterEmptyDone}
          </p>
          {hasSearch && (
            <button type="button" className="due-seg-btn" onClick={() => setSearchQuery('')}>
              {hi.clearSearch}
            </button>
          )}
        </div>
      ) : (
        <div className="beneficiary-list">
          {filteredBeneficiaries.map((beneficiary) => {
            const matchingVisits = visitsFor(beneficiary);
            const latestVisit = latestFor(matchingVisits);
            const completed = completedIds.has(beneficiary.id);
            const latestVerified = latestVisit?.verificationStatus === 'verified';
            const syncStatus = completed && (!latestVerified || (latestVisit && latestVisit.syncStatus !== 'synced'))
              ? latestVisit?.syncStatus
              : undefined;
            return <BeneficiaryCard
              key={beneficiary.id}
              beneficiary={beneficiary}
              completed={completed}
              verified={latestVerified}
              syncStatus={syncStatus}
              onSelect={onSelect}
            />;
          })}
        </div>
      )}
    </section>
  );

  return <>
    <section className="today-hero" aria-labelledby="today-heading">
      <WireframeAccent variant="geodesic-corner" />
      <div className="today-hero-top">
        <h1 id="today-heading" tabIndex={-1}>{hi.todayHeading}</h1>
        <p className="today-count"><span className="today-count-big">{done}</span><span className="today-count-total"> / {total}</span><span className="sr-only"> {hi.todayDone}</span></p>
      </div>
      <div className="today-progress" role="progressbar" aria-label={hi.todayDone} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <span style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      {next
        ? <button type="button" className="today-next" onClick={() => onSelect(next.id)}>
            <span>{hi.nextVisit} · <b>{personName(next.name)}</b>, {hi.house} {next.householdLabel}</span>
            <span className="today-next-go" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg></span>
          </button>
        : <p className="today-next">{hi.allDone}</p>}
    </section>

    {showReminder && followUpSummary && (
      <section
        className={`field-card due-reminder${
          followUpSummary.overdueCount > 0 || deliveredCorrections.length > 0 ? ' due-reminder--urgent' : ''
        }`}
        aria-label={p0Copy.followUp.reminderTitle}
        data-testid="follow-up-reminder"
      >
        <div className="due-briefing-head">
          <h2 className="due-briefing-title">{p0Copy.followUp.reminderTitle}</h2>
          <button
            type="button"
            className="due-reminder-jump"
            onClick={() => {
              const targetId = deliveredCorrections.length > 0 ? 'due-corrections' : 'due-planner';
              document.getElementById(targetId)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
            }}
          >
            <StatusLabel tone={followUpSummary.overdueCount > 0 || deliveredCorrections.length > 0 ? 'coral' : 'amber'}>
              {formatReminderText(followUpSummary, deliveredCorrections.length, lang)}
            </StatusLabel>
          </button>
        </div>
      </section>
    )}

    {briefing && (
      <section className="due-briefing" aria-label={p0Copy.briefing.heading}>
        {!briefing.available ? (
          <>
            <h2 className="due-briefing-title">{p0Copy.briefing.heading}</h2>
            <p className="due-briefing-unavailable" role="status">{p0Copy.briefing.unavailable}</p>
          </>
        ) : (
          <BriefingDetails
            briefing={briefing}
            lang={lang}
            speakingBriefing={speakingBriefing && (activeAudio === null || activeAudio === 'briefing')}
            onSpeakBriefing={onSpeakBriefing ? (text) => { setAudioSource('briefing'); onSpeakBriefing(text); } : undefined}
            onStopBriefing={() => { setAudioSource(null); onStopBriefing?.(); }}
          />
        )}
      </section>
    )}

    {deliveredCorrections.length > 0 && (
      <section id="due-corrections" className="field-card due-corrections" aria-label={p0Copy.correction.sectionHeading}>
        <div className="due-briefing-head">
          <h2 className="due-briefing-title">{p0Copy.correction.sectionHeading}</h2>
          <StatusLabel tone="coral">{deliveredCorrections.length}</StatusLabel>
        </div>
        <div className="due-task-list">
          {deliveredCorrections.map(({ request, visit }) => {
            const beneficiary = beneficiaryById.get(visit.beneficiaryId);
            const fieldsText = request.fields.map((f) => captureCopy.labels[f]).join(', ');
            const fieldsHindi = request.fields.map((f) => hindiOf(captureCopy).labels[f]).join(', ');
            const audioKey = `correction:${request.id}`;
            const isSpeakingThis = speakingBriefing && activeAudio === audioKey;
            const spokenText = `${beneficiary?.name ?? visit.beneficiaryId}, ${hindiOf(hi).house} ${beneficiary?.householdLabel ?? ''} के ${formatDateReadback(visit.visitDate)} वाले रिकॉर्ड में ${fieldsHindi} सुधारने के लिए कहा गया है। कारण: ${request.reason}।`;
            const isResuming = inProgressDraftId === visit.id;
            return (
              <article className="due-task-card due-correction-card" key={request.id} data-correction-id={request.id}>
                <div className="due-task-head">
                  <div>
                    <h3 className="due-task-name">{beneficiary ? personName(beneficiary.name) : visit.beneficiaryId}</h3>
                    <p className="due-task-meta">
                      {beneficiary
                        ? `${hi.husband}: ${personName(beneficiary.husbandName)} · ${hi.house} ${beneficiary.householdLabel} · `
                        : ''}
                      <span className="patient-code">{visit.beneficiaryId}</span>
                    </p>
                  </div>
                  <StatusLabel tone="coral">ANC-{visit.ancStage} · {`r${visit.revision}`}</StatusLabel>
                </div>
                <p className="due-task-meta">
                  {p0Copy.correction.encounterLabel}: <time dateTime={visit.visitDate}>{formatDate(visit.visitDate)}</time>
                </p>
                <p className="small"><strong>{p0Copy.correction.fieldsLabel}:</strong> {fieldsText}</p>
                <p className="small"><strong>{p0Copy.correction.reasonLabel}:</strong> {request.reason}</p>
                <div className="due-task-actions">
                  {onStartCorrection && (
                    <PrimaryButton onClick={() => onStartCorrection(visit, request)}>
                      {isResuming ? p0Copy.correction.resumeCorrection : p0Copy.correction.startCorrection}
                    </PrimaryButton>
                  )}
                  {onSpeakBriefing && (
                    <PrimaryButton
                      variant="secondary"
                      onClick={() => {
                        if (isSpeakingThis) {
                          setAudioSource(null);
                          onStopBriefing?.();
                        } else {
                          setAudioSource(audioKey);
                          onSpeakBriefing(spokenText);
                        }
                      }}
                    >
                      {isSpeakingThis ? p0Copy.correction.stopListening : p0Copy.correction.listen}
                    </PrimaryButton>
                  )}
                  {onViewVisit && (
                    <PrimaryButton variant="secondary" onClick={() => onViewVisit(visit.id)}>
                      {p0Copy.correction.viewSource}
                    </PrimaryButton>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>
    )}

    {showPlannerBelowPatients ? (
      <>
        {beneficiarySection}
        {plannerSection}
      </>
    ) : (
      <>
        {plannerSection}
        {beneficiarySection}
      </>
    )}
  </>;
}

function BriefingDetails({
  briefing,
  lang,
  speakingBriefing,
  onSpeakBriefing,
  onStopBriefing,
}: {
  briefing: Extract<DailyBriefing, { available: true }>;
  lang: 'hi' | 'en';
  speakingBriefing: boolean;
  onSpeakBriefing?: (text: string) => void;
  onStopBriefing?: () => void;
}) {
  const { text, spokenHindi } = formatDailyBriefing(briefing, lang);
  const metrics = [
    ['saved-today', p0Copy.briefing.savedToday, briefing.savedTodayCount],
    ['list-remaining', p0Copy.briefing.remainingList, briefing.listRemainingCount],
    ['today-queued', p0Copy.briefing.todayQueued, briefing.todayQueuedCount],
    ['today-pending-anm', p0Copy.briefing.todayPendingAnm, briefing.todayAwaitingAnmCount],
    ['monthly-ready', p0Copy.briefing.monthlyReady, briefing.monthlyClaimReadyCount],
  ] as const;

  return (
    <>
      <div className="due-briefing-head">
        <div className="due-briefing-title-group">
          <h2 className="due-briefing-title">{p0Copy.briefing.heading}</h2>
          <span className="due-briefing-sub">{p0Copy.briefing.demoListNote}</span>
        </div>
        {onSpeakBriefing && (
          <button
            type="button"
            className="due-audio-pill"
            aria-label={speakingBriefing ? p0Copy.briefing.stopListening : p0Copy.briefing.listen}
            onClick={() => (speakingBriefing ? onStopBriefing?.() : onSpeakBriefing(spokenHindi))}
          >
            <Icon name={speakingBriefing ? 'stop' : 'volume'} size={16} />
            <span aria-hidden="true">{speakingBriefing ? hi.stopShort : hi.listenShort}</span>
          </button>
        )}
      </div>
      <p className="due-briefing-text">{text}</p>
      <details className="information-disclosure">
        <summary>{lang === 'hi' ? 'सभी गिनती देखें' : 'View all counts'}</summary>
        <dl className="due-briefing-grid">
          {metrics.map(([key, label, value]) => (
            <div className="due-briefing-metric" key={key}>
              <dt>{label}</dt>
              <dd data-testid={`briefing-${key}`}>{value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </>
  );
}
