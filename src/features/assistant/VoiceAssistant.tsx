import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../../components/Icon';
import { Loader } from '../../components/Loader';
import { PrimaryButton } from '../../components/PrimaryButton';
import { WireLogo } from '../../components/WireLogo';
import {
  parseAssistantCommandWithTraceCore,
  resolveBeneficiaryQuery,
  type AssistantIntent,
  type AssistantParseResult,
} from '../../domain/assistantCore';
import { preloadAssistantNluModel } from '../../domain/nlu/modelLoader';
import { freezeClone } from '../../domain/confirmation';
import { formatClaimBlockers, selectClaimReadiness } from '../../domain/claims';
import { formatDailyBriefing, selectDailyBriefing, selectDueListSummary } from '../../domain/dailyBriefing';
import {
  formatFollowUpBriefing,
  selectFollowUpSummary,
  selectFollowUpTasks,
  type FollowUpTask,
} from '../../domain/followUpPlanner';
import { formatDateReadback, numberToHindiWords } from '../../domain/language/numberToWords';
import { formatPatientMemory, selectPatientMemory } from '../../domain/patientMemory';
import type { Beneficiary, CorrectionRequest, FollowUpDraftLink, Visit, VocabularySnapshot } from '../../domain/types';
import { formatDate, hi } from '../../i18n';
import { captureCopy } from '../../i18n/capture';
import { confirmationHi } from '../../i18n/confirmation';
import { hindiOf, useLang } from '../../i18n/locale';
import { personName } from '../../i18n/names';
import { p0Copy } from '../../i18n/p0';
import { failureMessage } from '../../i18n/voice';
import type { PersistedSnapshot } from '../../services/persistence/contracts';
import { selectDeliveredOpenCorrections } from '../../services/persistence/selectors';
import type { VoiceConsent } from '../visit-workflow/contracts';
import type { VoiceCapture } from '../voice/contracts';
import '../../styles/voice.css';

type Props = {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  disabled?: boolean;
  voice: VoiceCapture;
  voiceConsent: VoiceConsent;
  onGrantConsent: () => void;
  beneficiaries: readonly Beneficiary[];
  savedVisits: readonly Visit[];
  snapshot: PersistedSnapshot | null;
  today: string;
  activeClaimMonth: string;
  inVisit: boolean;
  canRequestReview: boolean;
  sessionGeneration: number;
  currentRoute: string;
  onNavigate: (dest: 'today' | 'visits' | 'claim') => void;
  onSelectPatient: (id: string) => void;
  onOpenVisitDetail: (visitId: string) => void;
  onOpenReview: () => void;
  onStartCorrection?: (visit: Visit, request: CorrectionRequest) => void;
  onStartFollowUp?: (beneficiary: Beneficiary, task: FollowUpDraftLink) => void;
  vocabulary?: VocabularySnapshot;
};

type CorrectionChoice = Readonly<{
  request: CorrectionRequest;
  visit: Visit;
  beneficiary: Beneficiary;
}>;

type FollowUpAction = Readonly<{
  task: FollowUpTask;
  beneficiary: Beneficiary;
  link: FollowUpDraftLink;
}>;

type AssistantPhase = 'idle' | 'listening' | 'processing' | 'clarification' | 'result' | 'error';
type AssistantState = {
  phase: AssistantPhase;
  pendingIntentKind?: 'select_patient' | 'patient_memory' | 'open_correction';
  matches?: readonly Beneficiary[];
  matchedBeneficiary?: Beneficiary;
  latestVisitId?: string | null;
  correctionChoices?: readonly CorrectionChoice[];
  matchedCorrection?: CorrectionChoice;
  followUpActions?: readonly FollowUpAction[];
  showOpenClaim?: boolean;
  message: string;
  spokenHindi?: string;
};

const IDLE_STATE: AssistantState = { phase: 'idle', message: '' };

function formatCorrectionDetails(
  item: CorrectionChoice,
  lang: 'hi' | 'en',
): { message: string; spokenHindi: string } {
  const { request, visit, beneficiary } = item;
  const fieldsText = request.fields.map((f) => captureCopy.labels[f]).join(', ');
  const fieldsHindi = request.fields.map((f) => hindiOf(captureCopy).labels[f]).join(', ');
  const houseHindi = hindiOf(hi).house;
  const message = lang === 'en'
    ? `${personName(beneficiary.name)} (${hi.husband}: ${personName(beneficiary.husbandName)} · ${hi.house} ${beneficiary.householdLabel}, ${formatDate(visit.visitDate)}): review ${fieldsText}. ANM reason: ${request.reason}`
    : `${personName(beneficiary.name)} (${hi.husband}: ${personName(beneficiary.husbandName)} · ${hi.house} ${beneficiary.householdLabel}, ${formatDate(visit.visitDate)}): ${fieldsText} की जाँच करें। ANM टिप्पणी: ${request.reason}`;
  const spokenHindi = `${beneficiary.name}, ${houseHindi} ${beneficiary.householdLabel} के ${formatDateReadback(visit.visitDate)} वाले रिकॉर्ड में ${fieldsHindi} सुधारने के लिए कहा गया है। कारण: ${request.reason}।`;
  return { message, spokenHindi };
}

/** Single-turn read/navigation voice assistant; never saves, confirms, or mutates clinical state. */
export function VoiceAssistant(props: Props) {
  const {
    open, onOpen, onClose, disabled, voice, voiceConsent, onGrantConsent,
    beneficiaries, savedVisits, snapshot, today, activeClaimMonth, inVisit,
    canRequestReview, sessionGeneration, currentRoute, onNavigate,
    onSelectPatient, onOpenVisitDetail, onOpenReview, onStartCorrection, onStartFollowUp,
    vocabulary,
  } = props;
  const lang = useLang();
  const voiceState = useSyncExternalStore(voice.subscribe, voice.getState, voice.getState);
  const [state, setState] = useState<AssistantState>(IDLE_STATE);
  const [typedCommand, setTypedCommand] = useState('');
  const [heardText, setHeardText] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const triggerButtonRef = useRef<HTMLButtonElement>(null);
  const speakIdRef = useRef(0);
  const guardRef = useRef({ reqId: 0, open: false, route: currentRoute, generation: sessionGeneration, active: false });

  const isFresh = useCallback((reqId: number, route: string, generation: number) => {
    const g = guardRef.current;
    return g.open && g.reqId === reqId && g.route === route && g.generation === generation;
  }, []);

  const stopSpeech = useCallback(() => {
    speakIdRef.current += 1;
    setSpeaking(false);
    voice.cancel();
  }, [voice]);

  const invalidate = useCallback((closeAfter: boolean) => {
    guardRef.current.reqId += 1;
    guardRef.current.active = false;
    speakIdRef.current += 1;
    setSpeaking(false);
    voice.cancelAssistant?.();
    voice.cancel();
    setState(IDLE_STATE);
    setHeardText('');
    setTypedCommand('');
    if (closeAfter) onClose();
  }, [onClose, voice]);

  useEffect(() => {
    const prev = guardRef.current;
    const wasOpen = prev.open;
    const closed = wasOpen && !open;
    const invalidated = prev.route !== currentRoute || prev.generation !== sessionGeneration;
    guardRef.current.open = open;
    guardRef.current.route = currentRoute;
    guardRef.current.generation = sessionGeneration;
    if (open && !wasOpen) {
      const active = document.activeElement;
      triggerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
      titleRef.current?.focus();
      void preloadAssistantNluModel();
    }
    if (closed || (invalidated && (wasOpen || prev.active))) invalidate(false);
    if (closed) {
      const target = triggerRef.current?.isConnected && triggerRef.current !== document.body
        ? triggerRef.current
        : triggerButtonRef.current;
      target?.focus();
      triggerRef.current = null;
    }
  }, [open, currentRoute, sessionGeneration, invalidate]);

  useEffect(() => {
    if (!open) return;
    const focusables = () => {
      const root = dialogRef.current;
      if (!root) return [];
      return [...root.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      )].filter((el) => el.offsetParent !== null || el === document.activeElement);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); invalidate(true); return; }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialogRef.current?.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, invalidate]);

  useEffect(() => () => {
    if (guardRef.current.active || guardRef.current.open) {
      guardRef.current.reqId += 1;
      guardRef.current.active = false;
      voice.cancelAssistant?.();
      voice.cancel();
    }
  }, [voice]);

  const speakText = useCallback((reqId: number, route: string, generation: number, text?: string) => {
    if (!text?.trim()) return;
    const speakId = ++speakIdRef.current;
    setSpeaking(true);
    void voice.speak({ sessionId: `assistant-${reqId}`, language: 'hi-IN', text }).then(
      () => { if (speakIdRef.current === speakId && isFresh(reqId, route, generation)) setSpeaking(false); },
      () => { if (speakIdRef.current === speakId && isFresh(reqId, route, generation)) setSpeaking(false); },
    );
  }, [isFresh, voice]);

  const getDeliveredCorrections = useCallback((): CorrectionChoice[] => {
    if (!snapshot) return [];
    return selectDeliveredOpenCorrections(snapshot)
      .map((request) => {
        const visit = savedVisits.find((v) => v.id === request.visitId);
        const beneficiary = visit ? beneficiaries.find((b) => b.id === visit.beneficiaryId) : undefined;
        return visit && beneficiary ? { request, visit, beneficiary } : null;
      })
      .filter((item): item is CorrectionChoice => item !== null);
  }, [beneficiaries, savedVisits, snapshot]);

  const resolveCorrectionChoice = useCallback((
    choice: CorrectionChoice,
    reqId: number,
    route: string,
    generation: number,
  ) => {
    if (!isFresh(reqId, route, generation)) return;
    const { message, spokenHindi } = formatCorrectionDetails(choice, lang);
    setState({
      phase: 'result',
      pendingIntentKind: 'open_correction',
      matchedCorrection: choice,
      message,
      spokenHindi,
    });
    speakText(reqId, route, generation, spokenHindi);
  }, [isFresh, lang, speakText]);

  const resolveSelection = useCallback((
    kind: 'select_patient' | 'patient_memory',
    beneficiary: Beneficiary,
    reqId: number,
    route: string,
    generation: number,
  ) => {
    if (!isFresh(reqId, route, generation)) return;
    if (kind === 'select_patient') {
      const msg = `${personName(beneficiary.name)} · ${hi.husband}: ${personName(beneficiary.husbandName)} · ${hi.house} ${beneficiary.householdLabel}`;
      const spoken = `${beneficiary.name}, ${hindiOf(hi).house} ${beneficiary.householdLabel}।`;
      setState({ phase: 'result', pendingIntentKind: kind, matchedBeneficiary: beneficiary, message: msg, spokenHindi: spoken });
      speakText(reqId, route, generation, spoken);
      return;
    }
    const memory = selectPatientMemory(beneficiary.id, savedVisits, today);
    const formatted = formatPatientMemory(memory, lang);
    setState({
      phase: 'result', pendingIntentKind: kind, matchedBeneficiary: beneficiary,
      latestVisitId: memory.latest?.visitId ?? null, message: formatted.summary, spokenHindi: formatted.spokenHindi,
    });
    speakText(reqId, route, generation, formatted.spokenHindi);
  }, [isFresh, lang, savedVisits, speakText, today]);

  const executeIntent = useCallback((
    intent: AssistantIntent,
    reqId: number,
    route: string,
    generation: number,
    capturedVocabulary?: VocabularySnapshot,
  ) => {
    const activeVocabulary = capturedVocabulary ?? vocabulary;
    if (!isFresh(reqId, route, generation)) return;
    if (intent.kind === 'cancel') { invalidate(true); return; }
    if (intent.kind === 'navigate') { invalidate(true); onNavigate(intent.destination); return; }
    if (intent.kind === 'request_review') {
      if (inVisit && canRequestReview) { invalidate(true); onOpenReview(); return; }
      setState({ phase: 'error', message: p0Copy.assistant.reviewUnavailable });
      return;
    }
    if (intent.kind === 'next_due') {
      const { nextBeneficiary } = selectDueListSummary(beneficiaries, savedVisits);
      if (!nextBeneficiary) {
        const spoken = hindiOf(hi).allDone;
        setState({ phase: 'result', message: hi.allDone, spokenHindi: spoken });
        speakText(reqId, route, generation, spoken);
        return;
      }
      const msg = `${hi.nextVisit}: ${personName(nextBeneficiary.name)} · ${hi.husband}: ${personName(nextBeneficiary.husbandName)} · ${hi.house} ${nextBeneficiary.householdLabel}`;
      const spoken = `${hindiOf(hi).nextVisit} ${nextBeneficiary.name}, ${hindiOf(hi).house} ${nextBeneficiary.householdLabel}।`;
      setState({ phase: 'result', pendingIntentKind: 'select_patient', matchedBeneficiary: nextBeneficiary, message: msg, spokenHindi: spoken });
      speakText(reqId, route, generation, spoken);
      return;
    }
    if (intent.kind === 'select_patient' || intent.kind === 'patient_memory') {
      const match = resolveBeneficiaryQuery(intent.query, beneficiaries, activeVocabulary);
      if (match.status === 'unique') { resolveSelection(intent.kind, match.beneficiary, reqId, route, generation); return; }
      if (match.status === 'ambiguous') {
        const spoken = hindiOf(p0Copy).assistant.clarificationPrompt;
        setState({ phase: 'clarification', pendingIntentKind: intent.kind, matches: match.matches, message: p0Copy.assistant.clarificationPrompt, spokenHindi: spoken });
        speakText(reqId, route, generation, spoken);
        return;
      }
      setState({ phase: 'error', message: p0Copy.assistant.unknownCommand });
      return;
    }
    if (intent.kind === 'correction_tasks') {
      if (!snapshot) {
        setState({ phase: 'error', message: p0Copy.assistant.recordsUnavailable });
        return;
      }
      const choices = getDeliveredCorrections();
      if (choices.length === 0) {
        const spoken = hindiOf(p0Copy).assistant.noCorrectionTasks;
        setState({ phase: 'result', message: p0Copy.assistant.noCorrectionTasks, spokenHindi: spoken });
        speakText(reqId, route, generation, spoken);
        return;
      }
      if (choices.length === 1) {
        resolveCorrectionChoice(choices[0]!, reqId, route, generation);
        return;
      }
      const summaryLines = choices.map(({ beneficiary, request }) =>
        `${personName(beneficiary.name)} (${hi.house} ${beneficiary.householdLabel}): ${request.fields.map((f) => captureCopy.labels[f]).join(', ')}`,
      );
      const msg = lang === 'en'
        ? `${choices.length} records need correction: ${summaryLines.join('; ')}.`
        : `${choices.length} रिकॉर्ड में सुधार बाकी है: ${summaryLines.join('; ')}।`;
      const namesHindi = choices.map(({ beneficiary, request }) =>
        `${beneficiary.name}, ${hindiOf(hi).house} ${beneficiary.householdLabel} (${request.fields.map((f) => hindiOf(captureCopy).labels[f]).join(', ')})`,
      ).join(' और ');
      const spoken = `ANM से ${numberToHindiWords(choices.length)} सुधार अनुरोध आए हैं: ${namesHindi}।`;
      setState({ phase: 'result', correctionChoices: choices, message: msg, spokenHindi: spoken });
      speakText(reqId, route, generation, spoken);
      return;
    }
    if (intent.kind === 'open_correction') {
      if (!snapshot) {
        setState({ phase: 'error', message: p0Copy.assistant.recordsUnavailable });
        return;
      }
      const choices = getDeliveredCorrections();
      const query = intent.beneficiaryQuery.trim();
      if (!query) {
        if (choices.length === 0) {
          const spoken = hindiOf(p0Copy).assistant.noCorrectionTasks;
          setState({ phase: 'result', message: p0Copy.assistant.noCorrectionTasks, spokenHindi: spoken });
          speakText(reqId, route, generation, spoken);
          return;
        }
        if (choices.length === 1) {
          resolveCorrectionChoice(choices[0]!, reqId, route, generation);
          return;
        }
        const spoken = hindiOf(p0Copy).assistant.clarificationPrompt;
        setState({
          phase: 'clarification',
          pendingIntentKind: 'open_correction',
          matches: choices.map((c) => c.beneficiary),
          correctionChoices: choices,
          message: p0Copy.assistant.clarificationPrompt,
          spokenHindi: spoken,
        });
        speakText(reqId, route, generation, spoken);
        return;
      }
      const match = resolveBeneficiaryQuery(query, beneficiaries, activeVocabulary);
      if (match.status === 'none') {
        setState({ phase: 'error', message: p0Copy.assistant.unknownCommand });
        return;
      }
      const matchedIds = new Set(
        match.status === 'unique' ? [match.beneficiary.id] : match.matches.map((b) => b.id),
      );
      const matchingChoices = choices.filter((item) => matchedIds.has(item.beneficiary.id));
      if (matchingChoices.length === 0) {
        const spoken = hindiOf(p0Copy).assistant.noCorrectionForPatient;
        setState({ phase: 'result', message: p0Copy.assistant.noCorrectionForPatient, spokenHindi: spoken });
        speakText(reqId, route, generation, spoken);
        return;
      }
      if (matchingChoices.length === 1) {
        resolveCorrectionChoice(matchingChoices[0]!, reqId, route, generation);
        return;
      }
      const spoken = hindiOf(p0Copy).assistant.clarificationPrompt;
      setState({
        phase: 'clarification',
        pendingIntentKind: 'open_correction',
        matches: matchingChoices.map((c) => c.beneficiary),
        correctionChoices: matchingChoices,
        message: p0Copy.assistant.clarificationPrompt,
        spokenHindi: spoken,
      });
      speakText(reqId, route, generation, spoken);
      return;
    }
    if (intent.kind === 'follow_up_summary') {
      if (!snapshot) {
        setState({ phase: 'error', message: p0Copy.assistant.recordsUnavailable });
        return;
      }
      const visibleCorrections = (snapshot.correctionRequests ?? []).filter(
        (req) => req.deliveredToLocal || req.status !== 'requested',
      );
      const tasks = selectFollowUpTasks(
        savedVisits,
        visibleCorrections,
        snapshot.followUpCompletions ?? [],
        today,
      );
      const summary = selectFollowUpSummary(tasks, today);
      const filter = intent.filter ?? 'all';
      const openTasks = tasks.filter((task) => task.status !== 'completed');
      const filtered = filter === 'all'
        ? openTasks
        : openTasks.filter((task) => task.status === filter);
      const actions: FollowUpAction[] = filtered
        .map((task) => {
          const beneficiary = beneficiaries.find((b) => b.id === task.beneficiaryId);
          if (!beneficiary) return null;
          return {
            task,
            beneficiary,
            link: {
              taskId: task.id,
              sourceVisitId: task.sourceVisitId,
              sourceRevision: task.sourceRevision,
              dueDate: task.dueDate,
            },
          };
        })
        .filter((item): item is FollowUpAction => item !== null);

      if (filter !== 'all' && filtered.length === 0) {
        const emptyKey = filter === 'overdue'
          ? 'noOverdueFollowUps'
          : filter === 'today'
            ? 'noTodayFollowUps'
            : 'noUpcomingFollowUps';
        const msg = p0Copy.assistant[emptyKey];
        const spoken = hindiOf(p0Copy).assistant[emptyKey];
        setState({ phase: 'result', message: msg, spokenHindi: spoken });
        speakText(reqId, route, generation, spoken);
        return;
      }

      const nextAction = actions[0] ?? null;
      const listSummaryText = actions
        .slice(0, 3)
        .map(({ beneficiary, task }) =>
          `${personName(beneficiary.name)} (${hi.house} ${beneficiary.householdLabel}, ${formatDate(task.dueDate)})`,
        )
        .join('; ');
      const listSpokenText = actions
        .slice(0, 3)
        .map(({ beneficiary, task }) =>
          `${beneficiary.name}, ${hindiOf(hi).house} ${beneficiary.householdLabel}, ${formatDateReadback(task.dueDate)}`,
        )
        .join(' और ');

      let msg: string;
      let spoken: string;
      if (filter === 'all') {
        const base = formatFollowUpBriefing(summary, lang);
        const nextLine = nextAction
          ? (lang === 'en'
            ? ` Next: ${personName(nextAction.beneficiary.name)} (${hi.house} ${nextAction.beneficiary.householdLabel}, ${formatDate(nextAction.task.dueDate)}).`
            : ` अगली: ${personName(nextAction.beneficiary.name)} (${hi.house} ${nextAction.beneficiary.householdLabel}, ${formatDate(nextAction.task.dueDate)})।`)
          : '';
        msg = `${base}${nextLine}`;
        if (summary.totalOpen === 0) {
          spoken = `अभी कोई फॉलो-अप काम बाकी नहीं है।${summary.completedTodayCount > 0 ? ` आज ${numberToHindiWords(summary.completedTodayCount)} फॉलो-अप पूरा हुआ है।` : ''}`;
        } else {
          const spokenParts: string[] = [];
          if (summary.overdueCount > 0) spokenParts.push(`${numberToHindiWords(summary.overdueCount)} देर से`);
          if (summary.todayCount > 0) spokenParts.push(`${numberToHindiWords(summary.todayCount)} आज के लिए`);
          if (summary.upcomingCount > 0) spokenParts.push(`${numberToHindiWords(summary.upcomingCount)} आने वाले`);
          spoken = `फॉलो-अप सूची में ${spokenParts.join(', ')} हैं।${
            nextAction
              ? ` अगली मुलाकात ${nextAction.beneficiary.name}, ${hindiOf(hi).house} ${nextAction.beneficiary.householdLabel}, ${formatDateReadback(nextAction.task.dueDate)} को है।`
              : ''
          }`;
        }
      } else {
        const filterLabelEn = filter === 'overdue' ? 'overdue' : filter === 'today' ? 'due today' : 'upcoming';
        const filterLabelHi = filter === 'overdue' ? 'देर से' : filter === 'today' ? 'आज के लिए' : 'आने वाले';
        msg = lang === 'en'
          ? `${filtered.length} ${filterLabelEn} follow-up${filtered.length === 1 ? '' : 's'}: ${listSummaryText}.`
          : `${filterLabelHi} ${filtered.length} फॉलो-अप हैं: ${listSummaryText}।`;
        spoken = `${filterLabelHi} ${numberToHindiWords(filtered.length)} फॉलो-अप हैं: ${listSpokenText}।`;
      }

      setState({ phase: 'result', followUpActions: actions, message: msg, spokenHindi: spoken });
      speakText(reqId, route, generation, spoken);
      return;
    }
    if (intent.kind === 'remaining_visits' || intent.kind === 'daily_briefing') {
      const formatted = formatDailyBriefing(selectDailyBriefing(snapshot, today), lang);
      setState({ phase: 'result', message: formatted.text, spokenHindi: formatted.spokenHindi });
      speakText(reqId, route, generation, formatted.spokenHindi);
      return;
    }
    const formatted = formatClaimBlockers(
      selectClaimReadiness(savedVisits, activeClaimMonth, snapshot?.correctionRequests ?? []),
      lang,
    );
    setState({ phase: 'result', message: formatted.text, spokenHindi: formatted.spokenHindi, showOpenClaim: true });
    speakText(reqId, route, generation, formatted.spokenHindi);
  }, [
    activeClaimMonth, beneficiaries, canRequestReview, getDeliveredCorrections, inVisit, invalidate, isFresh,
    lang, onNavigate, onOpenReview, resolveCorrectionChoice, resolveSelection, savedVisits, snapshot, speakText, today,
    vocabulary,
  ]);

  const applyParsedResult = useCallback((
    rawText: string,
    parsed: AssistantParseResult,
    reqId: number,
    route: string,
    generation: number,
    priorClarification: {
      pendingIntentKind: 'select_patient' | 'patient_memory' | 'open_correction';
      matches: readonly Beneficiary[];
      correctionChoices?: readonly CorrectionChoice[];
    } | null,
    activeVocabulary?: VocabularySnapshot,
  ) => {
    if (!isFresh(reqId, route, generation)) return;
    if (parsed.kind === 'intent') { executeIntent(parsed.intent, reqId, route, generation, activeVocabulary); return; }
    if (parsed.reason === 'unsafe') { setState({ phase: 'error', message: p0Copy.assistant.unsafeBlocked }); return; }
    if (priorClarification && parsed.reason === 'unsupported') {
      const refined = resolveBeneficiaryQuery(rawText, priorClarification.matches, activeVocabulary);
      if (priorClarification.pendingIntentKind === 'open_correction') {
        if (refined.status === 'unique') {
          const chosen = priorClarification.correctionChoices?.find((item) => item.beneficiary.id === refined.beneficiary.id);
          if (chosen) { resolveCorrectionChoice(chosen, reqId, route, generation); return; }
        } else if (refined.status === 'ambiguous') {
          const ids = new Set(refined.matches.map((b) => b.id));
          setState({
            phase: 'clarification',
            pendingIntentKind: 'open_correction',
            matches: refined.matches,
            correctionChoices: priorClarification.correctionChoices?.filter((item) => ids.has(item.beneficiary.id)),
            message: p0Copy.assistant.clarificationPrompt,
          });
          return;
        }
      } else {
        if (refined.status === 'unique') { resolveSelection(priorClarification.pendingIntentKind, refined.beneficiary, reqId, route, generation); return; }
        if (refined.status === 'ambiguous') {
          setState({ phase: 'clarification', pendingIntentKind: priorClarification.pendingIntentKind, matches: refined.matches, message: p0Copy.assistant.clarificationPrompt });
          return;
        }
      }
    }
    setState({ phase: 'error', message: p0Copy.assistant.unknownCommand });
  }, [executeIntent, isFresh, resolveCorrectionChoice, resolveSelection]);

  const runCommand = useCallback((
    rawText: string,
    captured?: { reqId: number; route: string; generation: number; vocabulary?: VocabularySnapshot },
  ) => {
    const reqId = captured?.reqId ?? ++guardRef.current.reqId;
    const route = captured?.route ?? currentRoute;
    const generation = captured?.generation ?? sessionGeneration;
    const activeVocabulary = captured?.vocabulary ?? vocabulary;
    if (!isFresh(reqId, route, generation)) return;
    const priorClarification = (state.phase === 'clarification' || state.phase === 'listening')
      && state.pendingIntentKind && state.matches?.length
      ? {
          pendingIntentKind: state.pendingIntentKind,
          matches: state.matches,
          correctionChoices: state.correctionChoices,
        }
      : null;
    setState((prev) => ({ ...prev, phase: 'processing', message: p0Copy.assistant.processing }));
    const trace = parseAssistantCommandWithTraceCore(rawText);
    if (!trace.nluPending) {
      applyParsedResult(rawText, trace.result, reqId, route, generation, priorClarification, activeVocabulary);
      return;
    }
    void preloadAssistantNluModel().then((artifact) => {
      if (!isFresh(reqId, route, generation)) return;
      const finalResult = artifact
        ? parseAssistantCommandWithTraceCore(rawText, { artifact }).result
        : trace.result;
      applyParsedResult(rawText, finalResult, reqId, route, generation, priorClarification, activeVocabulary);
    });
  }, [
    applyParsedResult, currentRoute, isFresh, sessionGeneration,
    state.correctionChoices, state.matches, state.pendingIntentKind, state.phase, vocabulary,
  ]);

  if (!open) {
    return (
      <button ref={triggerButtonRef} type="button" className="assistant-trigger" disabled={disabled} onClick={onOpen} aria-label={p0Copy.assistant.title}>
        <Icon name="mic" size={16} />
        <span>{p0Copy.assistant.trigger}</span>
      </button>
    );
  }

  const consentMissing = voiceConsent !== 'granted';
  const voiceUnavailable = !voice.startAssistant
    || (voiceState.availability !== 'available' && voiceState.availability !== 'no-consent');

  const handleStartMic = () => {
    if (consentMissing || voiceUnavailable || !voice.startAssistant) return;
    const reqId = ++guardRef.current.reqId;
    const route = currentRoute;
    const generation = sessionGeneration;
    const capturedVocabulary = vocabulary ? freezeClone(vocabulary) : undefined;
    guardRef.current.active = true;
    setHeardText('');
    setState((prev) => ({
      phase: 'listening',
      pendingIntentKind: prev.phase === 'clarification' ? prev.pendingIntentKind : undefined,
      matches: prev.phase === 'clarification' ? prev.matches : undefined,
      correctionChoices: prev.phase === 'clarification' ? prev.correctionChoices : undefined,
      message: p0Copy.assistant.listening,
    }));
    const started = voice.startAssistant({
      consentGranted: true,
      onUpdate: (recSnap) => {
        if (!isFresh(reqId, route, generation)) return;
        setHeardText([recSnap.finalText, recSnap.interimText].filter(Boolean).join(' '));
        if (recSnap.status === 'error') {
          guardRef.current.active = false;
          const denied = recSnap.error?.code === 'not-allowed' || recSnap.error?.code === 'audio-capture';
          setState({ phase: 'error', message: denied ? p0Copy.assistant.voiceUnavailable : failureMessage(recSnap.error?.code) });
        } else if (recSnap.status === 'completed' && !recSnap.finalText.trim()) {
          guardRef.current.active = false;
          setState({ phase: 'error', message: p0Copy.assistant.unknownCommand });
        } else if (recSnap.status === 'cancelled') {
          guardRef.current.active = false;
          setState((prev) => (prev.phase === 'listening' ? IDLE_STATE : prev));
        }
      },
      onFinal: (text) => {
        if (!isFresh(reqId, route, generation)) return;
        guardRef.current.active = false;
        runCommand(text, { reqId, route, generation, vocabulary: capturedVocabulary });
      },
    });
    if (!started) {
      guardRef.current.active = false;
      setState({ phase: 'error', message: p0Copy.assistant.voiceUnavailable });
    }
  };

  const handleTypedSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (guardRef.current.active) { guardRef.current.active = false; voice.cancelAssistant?.(); }
    const nextText = typedCommand;
    setTypedCommand('');
    runCommand(nextText);
  };

  const dialog = (
    <div className="modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) invalidate(true); }}>
      <div ref={dialogRef} className="draft-dialog assistant-sheet" role="dialog" aria-modal="true" aria-labelledby="assistant-title">
        <div className="assistant-header">
          <div className="assistant-brand">
            <span className="assistant-logo-wrap" aria-hidden="true">
              <WireLogo size={32} />
            </span>
            <div>
              <h2 id="assistant-title" ref={titleRef} tabIndex={-1}>{p0Copy.assistant.title}</h2>
              <p className="small muted">{p0Copy.assistant.subtitle}</p>
            </div>
          </div>
          <button type="button" className="assistant-close" onClick={() => invalidate(true)}>{p0Copy.assistant.cancel}</button>
        </div>

        {consentMissing ? (
          <div className="assistant-notice">
            <p>{p0Copy.assistant.consentNeeded}</p>
            <PrimaryButton variant="secondary" onClick={onGrantConsent}>{p0Copy.assistant.allowConsent}</PrimaryButton>
          </div>
        ) : voiceUnavailable ? (
          <p className="assistant-notice">{p0Copy.assistant.voiceUnavailable}</p>
        ) : null}

        {state.phase === 'listening' ? (
          <PrimaryButton onClick={() => voice.stopAssistant?.()}>{p0Copy.assistant.stopMic}</PrimaryButton>
        ) : (
          <PrimaryButton disabled={consentMissing || voiceUnavailable} onClick={handleStartMic}>{p0Copy.assistant.startMic}</PrimaryButton>
        )}
        {state.phase === 'listening' && (
          <p className="assistant-listening" role="status">{heardText || p0Copy.assistant.listening}</p>
        )}
        {state.phase === 'processing' && (
          <p className="assistant-listening" role="status">
            <Loader label={state.message} variant="wireframe" size={22} />
          </p>
        )}

        <form className="assistant-form" onSubmit={handleTypedSubmit}>
          <label htmlFor="assistant-command-input">{p0Copy.assistant.typedLabel}</label>
          <div className="assistant-input-row">
            <input id="assistant-command-input" type="text" value={typedCommand} placeholder={p0Copy.assistant.typedPlaceholder} onChange={(event) => setTypedCommand(event.target.value)} />
            <PrimaryButton type="submit" variant="secondary">{p0Copy.assistant.runCommand}</PrimaryButton>
          </div>
        </form>

        {(state.phase === 'clarification' || state.phase === 'result' || state.phase === 'error') && (
          <div className={`assistant-response${state.phase === 'error' ? ' assistant-response--error' : ''}`} role={state.phase === 'error' ? 'alert' : 'status'}>
            <p>{state.message}</p>
            {state.phase === 'clarification' && state.pendingIntentKind === 'open_correction' && state.correctionChoices && (
              <div className="assistant-matches" role="group" aria-label={p0Copy.assistant.clarificationPrompt}>
                {state.correctionChoices.map((choice) => (
                  <button
                    key={choice.request.id}
                    type="button"
                    className="assistant-match-btn"
                    onClick={() => {
                      const reqId = ++guardRef.current.reqId;
                      resolveCorrectionChoice(choice, reqId, currentRoute, sessionGeneration);
                    }}
                  >
                    {personName(choice.beneficiary.name)} · {personName(choice.beneficiary.husbandName)} · {hi.house} {choice.beneficiary.householdLabel} ·{' '}
                    {choice.request.fields.map((f) => captureCopy.labels[f]).join(', ')}
                  </button>
                ))}
              </div>
            )}
            {state.phase === 'clarification' && state.pendingIntentKind !== 'open_correction' && state.matches && (
              <div className="assistant-matches" role="group" aria-label={p0Copy.assistant.clarificationPrompt}>
                {state.matches.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    className="assistant-match-btn"
                    onClick={() => {
                      if (!state.pendingIntentKind || state.pendingIntentKind === 'open_correction') return;
                      const reqId = ++guardRef.current.reqId;
                      resolveSelection(state.pendingIntentKind, b, reqId, currentRoute, sessionGeneration);
                    }}
                  >
                    {personName(b.name)} · {personName(b.husbandName)} · {hi.house} {b.householdLabel}
                  </button>
                ))}
              </div>
            )}
            {state.phase === 'result' && state.correctionChoices && state.correctionChoices.length > 0 && (
              <div className="assistant-matches" role="group" aria-label={p0Copy.correction.sectionHeading}>
                {state.correctionChoices.map((choice) => (
                  <button
                    key={choice.request.id}
                    type="button"
                    className="assistant-match-btn"
                    onClick={() => {
                      const reqId = ++guardRef.current.reqId;
                      resolveCorrectionChoice(choice, reqId, currentRoute, sessionGeneration);
                    }}
                  >
                    {personName(choice.beneficiary.name)} · {personName(choice.beneficiary.husbandName)} · {hi.house} {choice.beneficiary.householdLabel} ·{' '}
                    {choice.request.fields.map((f) => captureCopy.labels[f]).join(', ')}
                  </button>
                ))}
              </div>
            )}
            {state.phase === 'result' && state.matchedCorrection && (
              <>
                {onStartCorrection && (
                  <PrimaryButton
                    onClick={() => {
                      const { visit, request } = state.matchedCorrection!;
                      invalidate(true);
                      onStartCorrection(visit, request);
                    }}
                  >
                    {p0Copy.assistant.startCorrection}
                  </PrimaryButton>
                )}
                <PrimaryButton
                  variant="secondary"
                  onClick={() => {
                    const visitId = state.matchedCorrection!.visit.id;
                    invalidate(true);
                    onOpenVisitDetail(visitId);
                  }}
                >
                  {p0Copy.claims.openRecord}
                </PrimaryButton>
              </>
            )}
            {state.phase === 'result' && state.followUpActions && state.followUpActions.length > 0 && onStartFollowUp && (
              state.followUpActions.length === 1 ? (
                <PrimaryButton
                  onClick={() => {
                    const action = state.followUpActions![0]!;
                    invalidate(true);
                    onStartFollowUp(action.beneficiary, action.link);
                  }}
                >
                  {p0Copy.assistant.startFollowUp}
                </PrimaryButton>
              ) : (
                <div className="assistant-matches" role="group" aria-label={p0Copy.followUp.heading}>
                  {state.followUpActions.map((action) => (
                    <button
                      key={action.task.id}
                      type="button"
                      className="assistant-match-btn"
                      onClick={() => {
                        invalidate(true);
                        onStartFollowUp(action.beneficiary, action.link);
                      }}
                    >
                      {p0Copy.assistant.startFollowUp}: {personName(action.beneficiary.name)} · {hi.house} {action.beneficiary.householdLabel} · {formatDate(action.task.dueDate)}
                    </button>
                  ))}
                </div>
              )
            )}
            {state.phase === 'result' && state.pendingIntentKind === 'select_patient' && state.matchedBeneficiary && (
              <PrimaryButton onClick={() => { const id = state.matchedBeneficiary!.id; invalidate(true); onSelectPatient(id); }}>
                {hi.select}
              </PrimaryButton>
            )}
            {state.phase === 'result' && state.pendingIntentKind === 'patient_memory' && state.latestVisitId && (
              <PrimaryButton variant="secondary" onClick={() => { const id = state.latestVisitId!; invalidate(true); onOpenVisitDetail(id); }}>
                {p0Copy.claims.openRecord}
              </PrimaryButton>
            )}
            {state.phase === 'result' && state.showOpenClaim && (
              <PrimaryButton variant="secondary" onClick={() => { invalidate(true); onNavigate('claim'); }}>
                {hi.claim}
              </PrimaryButton>
            )}
            {state.spokenHindi && (
              <PrimaryButton
                variant="secondary"
                onClick={() => (speaking ? stopSpeech() : speakText(++guardRef.current.reqId, currentRoute, sessionGeneration, state.spokenHindi))}
              >
                {speaking ? p0Copy.memory.stopListening : confirmationHi.replay}
              </PrimaryButton>
            )}
          </div>
        )}

        {(state.phase === 'idle' || state.phase === 'error') && (
          <div className="assistant-examples">
            <p>{p0Copy.assistant.examplesHeading}</p>
            <ul>
              {p0Copy.assistant.examples.slice(0, 2).map((example) => (
                <li key={example}>
                  <button type="button" className="capture-chip" onClick={() => runCommand(example)}>
                    {example}
                  </button>
                </li>
              ))}
            </ul>
            {p0Copy.assistant.examples.length > 2 && <details className="information-disclosure">
              <summary>{lang === 'hi' ? 'और उदाहरण देखें' : 'More examples'}</summary>
              <ul>{p0Copy.assistant.examples.slice(2).map((example) => (
                <li key={example}><button type="button" className="capture-chip" onClick={() => runCommand(example)}>{example}</button></li>
              ))}</ul>
            </details>}
          </div>
        )}
      </div>
    </div>
  );
  return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog;
}
