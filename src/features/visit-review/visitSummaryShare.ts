import { isISODate } from '../../domain/date';
import type { Beneficiary, Visit } from '../../domain/types';
import { formatDate, hi } from '../../i18n';
import { captureCopy, findingLabel } from '../../i18n/capture';
import { personName } from '../../i18n/names';
import { persistenceCopy } from '../../i18n/persistence';
import { reviewCopy, reviewFlagReasons } from '../../i18n/review';

function formatFindingList(
  items: readonly string[] | null,
  state: Visit['symptoms']['state'],
  noneText: string,
): string {
  if (state === 'missing' || items === null) return captureCopy.unknown;
  if (items.length === 0) return noneText;
  return items.map(findingLabel).join(', ');
}

function formatSyncLine(visit: Visit): string {
  const parts: string[] = [];
  if (visit.syncStatus === 'synced') parts.push(persistenceCopy.synced);
  else if (visit.syncStatus === 'queued') parts.push(persistenceCopy.queued);
  else if (visit.syncStatus === 'syncing') parts.push(persistenceCopy.syncing);
  else if (visit.syncStatus === 'failed') parts.push(persistenceCopy.syncFailed);
  else parts.push(persistenceCopy.savedLocally);
  if (visit.verificationStatus === 'verified') parts.push(persistenceCopy.reviewVerified);
  else if (visit.verificationStatus === 'pending') parts.push(persistenceCopy.reviewPending);
  else parts.push(persistenceCopy.reviewNotSubmitted);
  return parts.join(' · ');
}

/**
 * Builds a concise, human-readable WhatsApp / register handoff summary from confirmed visit fields.
 * Always leads with review flags when present and includes the synthetic/non-diagnostic safety line.
 */
export function formatVisitHandoffSummary(
  visit: Visit,
  beneficiary: Beneficiary | undefined,
  lang: 'hi' | 'en',
): string {
  const lines: string[] = [reviewCopy.summaryTitle];

  if (visit.flags.length > 0) {
    const reasons = visit.flags
      .map((flag) => reviewFlagReasons[flag.code] ?? flag.reason)
      .join('; ');
    lines.push(`⚠️ ${reviewCopy.summaryFlagHeader}: ${reasons}`);
  }

  const nameLine = beneficiary
    ? `${personName(beneficiary.name)} (${hi.husband}: ${personName(beneficiary.husbandName)} · ${hi.house} ${beneficiary.householdLabel} · ${beneficiary.id})`
    : visit.beneficiaryId;
  lines.push(`${reviewCopy.patientHeading}: ${nameLine}`);
  lines.push(
    `${hi.anc}: ANC-${beneficiary?.ancStage ?? visit.ancStage} · ${formatDate(visit.visitDate)} (r${visit.revision})`,
  );

  const bpText = visit.bp.value
    ? `${visit.bp.value.systolic}/${visit.bp.value.diastolic} mmHg`
    : hi.unknown;
  const monthsText = visit.monthsPregnant.value !== null
    ? `${visit.monthsPregnant.value} ${captureCopy.months}`
    : hi.unknown;
  const followUpText = visit.followUpDate.value
    ? (isISODate(visit.followUpDate.value) ? formatDate(visit.followUpDate.value) : visit.followUpDate.value)
    : hi.unknown;

  lines.push(`${captureCopy.labels.bp}: ${bpText}`);
  lines.push(`${captureCopy.labels.monthsPregnant}: ${monthsText}`);
  lines.push(`${captureCopy.labels.followUpDate}: ${followUpText}`);
  lines.push(
    `${captureCopy.labels.symptoms}: ${formatFindingList(visit.symptoms.value, visit.symptoms.state, captureCopy.noSymptoms)}`,
  );
  lines.push(
    `${captureCopy.labels.medicinesGiven}: ${formatFindingList(visit.medicinesGiven.value, visit.medicinesGiven.state, captureCopy.noMedicines)}`,
  );

  const trimmedNotes = visit.notes.trim();
  if (trimmedNotes) {
    lines.push(`${reviewCopy.notesLabel}: ${trimmedNotes}`);
  }

  const syncLine = formatSyncLine(visit);
  if (syncLine) {
    lines.push(`${lang === 'en' ? 'Status' : 'स्थिति'}: ${syncLine}`);
  }
  lines.push(`${reviewCopy.visitId}: ${visit.id}`);
  lines.push(reviewCopy.summaryDisclaimer);
  return lines.join('\n');
}

export type ShareSummaryOutcome = 'shared' | 'copied' | 'cancelled' | 'failed';

/** Uses Web Share API when available, falling back cleanly to clipboard copy or manual selection. */
export async function shareOrCopyVisitSummary(text: string, title: string): Promise<ShareSummaryOutcome> {
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return 'shared';
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return 'cancelled';
      // Fall through to clipboard copy if share is unsupported in this browser context.
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return 'copied';
    } catch {
      // Fall through to legacy textarea copy.
    }
  }

  if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    area.style.pointerEvents = 'none';
    document.body.appendChild(area);
    try {
      area.select();
      const copied = document.execCommand('copy');
      return copied ? 'copied' : 'failed';
    } catch {
      return 'failed';
    } finally {
      document.body.removeChild(area);
    }
  }

  return 'failed';
}
