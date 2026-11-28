import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MonthlyClaims } from '../../src/features/claims/MonthlyClaims';
import { acknowledgeFinalReview, beginConfirmation, initializeEngine, respondToConfirmation, validateForFinalization } from '../../src/domain/confirmation';
import { addCalendarDays } from '../../src/domain/date';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import type { Field, Visit } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import type { PersistedSnapshot } from '../../src/services/persistence/contracts';

function confirmedField<T>(value: T, evidence: string): Field<T> {
  const confirmedAt = fixedClock().toISOString();
  return { value, state: 'confirmed', source: 'typed', evidence: [evidence], version: 1, confirmedVersion: 1, confirmedAt };
}

function savedVisit(id: string, stage: 1 | 2 | 3 | 4, status: 'queued' | 'synced' = 'queued', verified = false): Visit {
  const beneficiary = createBeneficiaries(fixedClock).find((item) => item.ancStage === stage)!;
  const draft = createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => id });
  let engine = initializeEngine({
    ...draft,
    bp: confirmedField({ systolic: 120, diastolic: 80 }, 'BP 120 by 80'),
    monthsPregnant: confirmedField(7, 'Saat mahine'),
    followUpDate: confirmedField(addCalendarDays(draft.visitDate, 7)!, 'Ek hafte baad'),
  }, `claims-${id}`);
  for (const name of REQUIRED_FIELD_ORDER) {
    engine = beginConfirmation(engine, name);
    engine = respondToConfirmation(engine, { ...engine.activePrompt!, response: 'हाँ' }, fixedClock).state;
  }
  engine = acknowledgeFinalReview(engine, { identity: true, record: true, optional: true, notes: true }, fixedClock);
  const result = validateForFinalization(engine);
  if (!result.ok) throw new Error('Could not construct a valid saved visit fixture');
  const statusTime = status === 'synced' ? '2026-11-27T04:32:00.000Z' : null;
  return {
    ...result.candidate.visit,
    status: 'saved', savedAt: '2026-11-27T04:31:00.000Z',
    syncStatus: status, syncedAt: statusTime,
    verificationStatus: verified ? 'verified' : status === 'synced' ? 'pending' : 'not_submitted',
    verifiedAt: verified ? '2026-11-27T04:33:00.000Z' : null,
    verifiedRevision: verified ? 1 : null,
  };
}

function snapshot(visits: Visit[]): PersistedSnapshot {
  return { schemaVersion: 1, beneficiaries: createBeneficiaries(fixedClock), workingDraft: null,
    savedVisits: visits, outbox: [], remoteVisits: [], consent: 'unknown', settings: { simulatedOffline: false } };
}

describe('MonthlyClaims (FR-15, I15–I17, D09)', () => {
  it('uses the injected IST clock, renders all status totals and four complete stage cards', () => {
    const visits = [savedVisit('queued-1', 1), savedVisit('pending-2', 2, 'synced'), savedVisit('ready-3', 3, 'synced', true)];
    render(<MonthlyClaims snapshot={snapshot(visits)} clock={() => new Date('2026-11-30T19:00:00.000Z')} />);
    expect(screen.getByRole('heading', { name: 'मासिक दावा — ड्राफ्ट' })).toBeVisible();
    expect(screen.getByLabelText('महीना चुनें')).toHaveValue('2026-12');
    expect(screen.getByTestId('claim-total-recorded')).toHaveTextContent('0');
    fireEvent.change(screen.getByLabelText('महीना चुनें'), { target: { value: '2026-11' } });
    expect(screen.getByTestId('claim-total-recorded')).toHaveTextContent('3');
    expect(screen.getByTestId('claim-total-localQueued')).toHaveTextContent('1');
    expect(screen.getByTestId('claim-total-syncedPending')).toHaveTextContent('1');
    expect(screen.getByTestId('claim-total-verified')).toHaveTextContent('1');
    expect(screen.getByTestId('claim-total-claimReady')).toHaveTextContent('1');
    expect(screen.getByTestId('claim-total-amount')).toHaveTextContent('—');
    for (let stage = 1; stage <= 4; stage += 1) {
      const card = screen.getByTestId(`claim-stage-${stage}`);
      expect(card).toBeVisible();
      expect(card.querySelector('dl')?.children).toHaveLength(6);
    }
    expect(screen.getByTestId('claim-stage-3')).toHaveTextContent('1');
    expect(screen.getByTestId('claim-stage-4')).toHaveTextContent('0');
    expect(screen.getByText(/सरकारी जमा और भुगतान उपलब्ध नहीं हैं/)).toBeVisible();
  });

  it('shows safe empty counts for a null snapshot and guards an invalid month without throwing', () => {
    render(<MonthlyClaims snapshot={null} clock={() => new Date('2026-11-28T12:00:00.000Z')} />);
    expect(screen.getByLabelText('महीना चुनें')).toHaveValue('2026-11');
    expect(screen.getByTestId('claim-total-recorded')).toHaveTextContent('0');
    fireEvent.change(screen.getByLabelText('महीना चुनें'), { target: { value: '' } });
    expect(screen.getByRole('alert')).toHaveTextContent('मान्य महीना');
    expect(screen.getByTestId('claim-total-recorded')).toHaveTextContent('0');
  });

  it('discloses IDs excluded by the authoritative selector for conflicting saved representations', () => {
    const visit = savedVisit('conflicted', 1);
    const contradictory = { ...visit, ancStage: 2 as const };
    render(<MonthlyClaims snapshot={snapshot([visit, contradictory])} clock={fixedClock} />);
    expect(screen.getByRole('status')).toHaveTextContent('conflicted');
    expect(screen.getByTestId('claim-total-recorded')).toHaveTextContent('0');
  });
});
