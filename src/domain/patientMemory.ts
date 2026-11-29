import { freezeClone, getRecordFingerprint } from './confirmation';
import { isISODate, isUTCInstant } from './date';
import { REQUIRED_FIELD_ORDER, type ClinicalField } from './engineContracts';
import { formatBPReadback, formatDateReadback, formatMonthsReadback } from './language/numberToWords';
import type { AncStage, Visit } from './types';
import { validateClinicalField } from './validation';

export type PatientBPPoint = Readonly<{
  visitId: string;
  visitDate: string;
  ancStage: AncStage;
  systolic: number;
  diastolic: number;
}>;

export type PatientVisitSummary = Readonly<{
  visitId: string;
  revision?: number;
  visitDate: string;
  savedAt: string;
  ancStage: AncStage;
  syncStatus: Visit['syncStatus'];
  verificationStatus: Visit['verificationStatus'];
  bp: Readonly<{ systolic: number; diastolic: number }> | null;
  monthsPregnant: number | null;
  followUpDate: string | null;
  symptoms: readonly string[] | null;
  medicinesGiven: readonly string[] | null;
  flagged: boolean;
}>;

export type PatientMemory = Readonly<{
  beneficiaryId: string;
  visitCount: number;
  visits: readonly PatientVisitSummary[];
  latest: PatientVisitSummary | null;
  bpHistory: readonly PatientBPPoint[];
}>;

export type OptionalComparison = Readonly<{
  status: 'both_established' | 'prior_only_current_unknown' | 'current_only' | 'both_unknown';
  previous: readonly string[] | null;
  current: readonly string[] | null;
  added: readonly string[];
  absentInCurrent: readonly string[];
}>;

export type VisitComparison = Readonly<{
  previousVisitId: string;
  previousVisitDate: string;
  currentVisitId: string;
  currentVisitDate: string;
  currentSaved: boolean;
  bpDelta: Readonly<{
    systolicDelta: number;
    diastolicDelta: number;
    previous: { systolic: number; diastolic: number };
    current: { systolic: number; diastolic: number };
  }> | null;
  bpUnconfirmed: boolean;
  monthsDelta: number | null;
  symptoms: OptionalComparison;
  medicinesGiven: OptionalComparison;
}>;

export type PatientMemorySelectOptions = Readonly<{
  excludeVisitId?: string;
  beforeSavedAt?: string | null;
  beforeCreatedAt?: string | null;
}>;

const SYMPTOM_HI: Readonly<Record<string, string>> = {
  swelling: 'सूजन', fever: 'बुखार', headache: 'सिर दर्द', bleeding: 'खून आना', blurred_vision: 'धुंधला दिखना',
};
const SYMPTOM_EN: Readonly<Record<string, string>> = {
  swelling: 'swelling', fever: 'fever', headache: 'headache', bleeding: 'bleeding', blurred_vision: 'blurred vision',
};

function isConfirmedField(visit: Visit, name: ClinicalField): boolean {
  const field = visit[name];
  return field.state === 'confirmed'
    && Number.isSafeInteger(field.version) && field.version >= 1
    && field.confirmedVersion === field.version
    && isUTCInstant(field.confirmedAt)
    && validateClinicalField(name, field.value, visit.visitDate).valid;
}

function isValidSavedVisit(visit: Visit): boolean {
  return typeof visit.id === 'string' && visit.id.trim().length > 0
    && typeof visit.beneficiaryId === 'string' && visit.beneficiaryId.trim().length > 0
    && visit.status === 'saved' && visit.visitType === 'ANC'
    && Number.isSafeInteger(visit.revision) && visit.revision >= 1
    && isISODate(visit.visitDate) && isUTCInstant(visit.savedAt)
    && REQUIRED_FIELD_ORDER.every((name) => isConfirmedField(visit, name));
}

function sameEncounterIdentity(left: Visit, right: Visit): boolean {
  return left.id === right.id
    && left.beneficiaryId === right.beneficiaryId
    && left.visitType === right.visitType
    && left.ancStage === right.ancStage
    && left.visitDate === right.visitDate
    && left.createdAt === right.createdAt;
}

function recordKey(visit: Visit): string {
  return getRecordFingerprint({
    ...visit,
    syncStatus: 'not_queued',
    syncedAt: null,
    verificationStatus: 'not_submitted',
    verifiedAt: null,
    verifiedRevision: null,
  });
}

function syncRank(visit: Visit): number {
  if (visit.verificationStatus === 'verified') return 3;
  if (visit.syncStatus === 'synced') return 2;
  if (visit.syncStatus === 'queued' || visit.syncStatus === 'syncing') return 1;
  return 0;
}

function formatCalendarDate(dateOnly: string, locale: 'hi' | 'en'): string {
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-IN' : 'hi-IN', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata',
  }).format(new Date(`${dateOnly}T00:00:00+05:30`));
}

function compareOptional(
  previous: Visit['symptoms'] | Visit['medicinesGiven'],
  previousConfirmed: boolean,
  current: Visit['symptoms'] | Visit['medicinesGiven'],
  currentConfirmed: boolean,
): OptionalComparison {
  const prevValues = previousConfirmed && Array.isArray(previous.value) ? [...previous.value] : null;
  const currValues = currentConfirmed && Array.isArray(current.value) ? [...current.value] : null;
  if (prevValues !== null && currValues !== null) {
    const prevSet = new Set(prevValues);
    const currSet = new Set(currValues);
    return {
      status: 'both_established',
      previous: prevValues,
      current: currValues,
      added: currValues.filter((item) => !prevSet.has(item)),
      absentInCurrent: prevValues.filter((item) => !currSet.has(item)),
    };
  }
  if (prevValues !== null) {
    return { status: 'prior_only_current_unknown', previous: prevValues, current: null, added: [], absentInCurrent: [] };
  }
  if (currValues !== null) {
    return { status: 'current_only', previous: null, current: currValues, added: [...currValues], absentInCurrent: [] };
  }
  return { status: 'both_unknown', previous: null, current: null, added: [], absentInCurrent: [] };
}

function toSummary(visit: Visit): PatientVisitSummary {
  const symptomsOk = isConfirmedField(visit, 'symptoms') && Array.isArray(visit.symptoms.value);
  const medsOk = isConfirmedField(visit, 'medicinesGiven') && Array.isArray(visit.medicinesGiven.value);
  return {
    visitId: visit.id,
    revision: visit.revision,
    visitDate: visit.visitDate,
    savedAt: visit.savedAt!,
    ancStage: visit.ancStage,
    syncStatus: visit.syncStatus,
    verificationStatus: visit.verificationStatus,
    bp: visit.bp.value ? { ...visit.bp.value } : null,
    monthsPregnant: visit.monthsPregnant.value,
    followUpDate: visit.followUpDate.value,
    symptoms: symptomsOk ? [...visit.symptoms.value!] : null,
    medicinesGiven: medsOk ? [...visit.medicinesGiven.value!] : null,
    flagged: visit.flags.length > 0,
  };
}

/** Pure selector: retrieves longitudinal saved history strictly by immutable beneficiaryId. */
export function selectPatientMemory(
  beneficiaryId: string,
  visits: readonly Visit[],
  referenceDate: string,
  options: PatientMemorySelectOptions = {},
): PatientMemory {
  if (!isISODate(referenceDate)) {
    throw new RangeError('Patient memory requires a valid ISO reference date.');
  }
  const groups = new Map<string, Visit[]>();

  for (const visit of visits) {
    if (visit.status === 'working' || visit.beneficiaryId !== beneficiaryId) continue;
    if (options.excludeVisitId && visit.id === options.excludeVisitId) continue;
    if (!isValidSavedVisit(visit)) continue;
    if (visit.visitDate > referenceDate) continue;
    if (visit.visitDate === referenceDate) {
      if (options.beforeCreatedAt && isUTCInstant(options.beforeCreatedAt)) {
        if (Date.parse(visit.createdAt) >= Date.parse(options.beforeCreatedAt)) continue;
      } else if (options.beforeSavedAt && isUTCInstant(options.beforeSavedAt)) {
        const cmpInstant = visit.revision > 1 ? visit.createdAt : visit.savedAt!;
        if (Date.parse(cmpInstant) >= Date.parse(options.beforeSavedAt)) continue;
      }
    }
    const group = groups.get(visit.id) ?? [];
    group.push(visit);
    groups.set(visit.id, group);
  }

  const canonical: Visit[] = [];
  for (const group of groups.values()) {
    const anchor = group[0]!;
    if (group.some((visit) => !sameEncounterIdentity(anchor, visit))) continue;

    const byRevision = new Map<number, Visit[]>();
    let maxRevision = -1;
    for (const visit of group) {
      const bucket = byRevision.get(visit.revision) ?? [];
      bucket.push(visit);
      byRevision.set(visit.revision, bucket);
      if (visit.revision > maxRevision) maxRevision = visit.revision;
    }

    let conflicted = false;
    for (const bucket of byRevision.values()) {
      if (new Set(bucket.map(recordKey)).size !== 1) {
        conflicted = true;
        break;
      }
    }
    if (conflicted) continue;

    const latestBucket = byRevision.get(maxRevision)!;
    let best = latestBucket[0]!;
    for (let index = 1; index < latestBucket.length; index += 1) {
      const candidate = latestBucket[index]!;
      if (syncRank(candidate) > syncRank(best)) best = candidate;
    }
    canonical.push(best);
  }

  const ordered = canonical.sort((left, right) =>
    left.visitDate.localeCompare(right.visitDate)
    || (Date.parse(left.createdAt) - Date.parse(right.createdAt))
    || (Date.parse(left.savedAt!) - Date.parse(right.savedAt!))
    || left.id.localeCompare(right.id),
  );
  const summaries = ordered.map(toSummary);
  const bpHistory: PatientBPPoint[] = summaries
    .filter((item): item is PatientVisitSummary & { bp: NonNullable<PatientVisitSummary['bp']> } => item.bp !== null)
    .map((item) => ({
      visitId: item.visitId,
      visitDate: item.visitDate,
      ancStage: item.ancStage,
      systolic: item.bp.systolic,
      diastolic: item.bp.diastolic,
    }));

  return freezeClone({
    beneficiaryId,
    visitCount: summaries.length,
    visits: summaries,
    latest: summaries.at(-1) ?? null,
    bpHistory,
  });
}

/** Compares two visits without inferring absent or unconfirmed values. */
export function compareConfirmedVisits(previous: Visit, current: Visit): VisitComparison {
  const prevBpOk = isConfirmedField(previous, 'bp') && previous.bp.value !== null;
  const currBpOk = isConfirmedField(current, 'bp') && current.bp.value !== null;
  const bpDelta = prevBpOk && currBpOk ? {
    systolicDelta: current.bp.value!.systolic - previous.bp.value!.systolic,
    diastolicDelta: current.bp.value!.diastolic - previous.bp.value!.diastolic,
    previous: { ...previous.bp.value! },
    current: { ...current.bp.value! },
  } : null;

  const prevMonthsOk = isConfirmedField(previous, 'monthsPregnant') && previous.monthsPregnant.value !== null;
  const currMonthsOk = isConfirmedField(current, 'monthsPregnant') && current.monthsPregnant.value !== null;
  const monthsDelta = prevMonthsOk && currMonthsOk
    ? current.monthsPregnant.value! - previous.monthsPregnant.value!
    : null;

  return freezeClone({
    previousVisitId: previous.id,
    previousVisitDate: previous.visitDate,
    currentVisitId: current.id,
    currentVisitDate: current.visitDate,
    currentSaved: current.status === 'saved',
    bpDelta,
    bpUnconfirmed: !currBpOk,
    monthsDelta,
    symptoms: compareOptional(
      previous.symptoms,
      isConfirmedField(previous, 'symptoms'),
      current.symptoms,
      isConfirmedField(current, 'symptoms'),
    ),
    medicinesGiven: compareOptional(
      previous.medicinesGiven,
      isConfirmedField(previous, 'medicinesGiven'),
      current.medicinesGiven,
      isConfirmedField(current, 'medicinesGiven'),
    ),
  });
}

function listLabels(items: readonly string[] | null, locale: 'hi' | 'en', isSymptom: boolean): string {
  if (items === null) return locale === 'en' ? 'unknown' : 'ज्ञात नहीं';
  if (items.length === 0) return locale === 'en' ? 'none' : 'कोई नहीं';
  const map = isSymptom ? (locale === 'en' ? SYMPTOM_EN : SYMPTOM_HI) : null;
  return items.map((item) => (map ? map[item] ?? item : item)).join(', ');
}

function signedDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : String(delta);
}

/** Produces localized read-only text and deterministic Hindi read-aloud text. */
export function formatPatientMemory(
  memory: PatientMemory,
  locale: 'hi' | 'en',
  comparison?: VisitComparison | null,
): { summary: string; spokenHindi: string } {
  if (!memory.latest) {
    return {
      summary: locale === 'en'
        ? 'No previous saved visits recorded yet.'
        : 'कोई पिछली दर्ज मुलाक़ात उपलब्ध नहीं है।',
      spokenHindi: 'इस लाभार्थी की कोई पिछली दर्ज मुलाक़ात नहीं है।',
    };
  }
  const latest = memory.latest;
  const dateDisplay = formatCalendarDate(latest.visitDate, locale);
  const bpDisplay = latest.bp ? `${latest.bp.systolic}/${latest.bp.diastolic}` : (locale === 'en' ? 'unknown' : 'ज्ञात नहीं');
  const symDisplay = listLabels(latest.symptoms, locale, true);
  const medDisplay = listLabels(latest.medicinesGiven, locale, false);
  const followDisplay = latest.followUpDate ? formatCalendarDate(latest.followUpDate, locale) : (locale === 'en' ? 'unknown' : 'ज्ञात नहीं');

  let summary = locale === 'en'
    ? `Last visit (${dateDisplay}, ANC-${latest.ancStage}): BP ${bpDisplay}, ${latest.monthsPregnant ?? '?'} months, symptoms: ${symDisplay}, medicines: ${medDisplay}, follow-up: ${followDisplay}.`
    : `आख़िरी मुलाक़ात (${dateDisplay}, ANC-${latest.ancStage}): BP ${bpDisplay}, ${latest.monthsPregnant ?? '?'} महीने, लक्षण: ${symDisplay}, दवाइयाँ: ${medDisplay}, अगली जाँच: ${followDisplay}।`;

  if (comparison?.bpDelta) {
    const sys = signedDelta(comparison.bpDelta.systolicDelta);
    const dia = signedDelta(comparison.bpDelta.diastolicDelta);
    summary += locale === 'en'
      ? ` BP change: systolic ${sys}, diastolic ${dia}.`
      : ` पिछली बार से BP बदलाव: ऊपर ${sys}, नीचे ${dia}।`;
  } else if (comparison?.bpUnconfirmed) {
    summary += locale === 'en'
      ? ' Current BP is unconfirmed.'
      : ' मौजूदा BP अभी पुष्ट नहीं है।';
  }

  const parts: string[] = [
    `आख़िरी दर्ज मुलाक़ात ${formatDateReadback(latest.visitDate)} को हुई थी।`,
  ];
  if (latest.bp) parts.push(`पुष्ट बीपी ${formatBPReadback(latest.bp)} था।`);
  if (latest.monthsPregnant !== null) parts.push(`गर्भावस्था ${formatMonthsReadback(latest.monthsPregnant)} थी।`);
  if (latest.symptoms !== null) parts.push(`दर्ज लक्षण: ${listLabels(latest.symptoms, 'hi', true)}।`);
  if (latest.medicinesGiven !== null) parts.push(`दी गई दवाइयाँ: ${listLabels(latest.medicinesGiven, 'hi', false)}।`);
  if (latest.followUpDate) parts.push(`अगली मुलाक़ात ${formatDateReadback(latest.followUpDate)} को तय थी।`);

  return { summary, spokenHindi: parts.join(' ') };
}
