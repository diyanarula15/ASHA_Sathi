// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import App from '../../src/app/App';
import { DueList } from '../../src/features/due-list/DueList';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { hi } from '../../src/i18n';
import { setLang } from '../../src/i18n/locale';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import type { Field, Visit } from '../../src/domain/types';

function confirmed<T>(value: T): Field<T> {
  return {
    value,
    state: 'confirmed',
    source: 'typed',
    evidence: ['test'],
    version: 1,
    confirmedVersion: 1,
    confirmedAt: fixedClock().toISOString(),
  };
}

function makeSavedVisit(beneficiaryId: string, ancStage: 1 | 2 | 3 | 4, followUpDate: string | null): Visit {
  return {
    id: `visit-${beneficiaryId}`,
    beneficiaryId,
    visitType: 'ANC',
    ancStage,
    revision: 1,
    status: 'saved',
    visitDate: '2026-04-20',
    createdAt: fixedClock().toISOString(),
    savedAt: fixedClock().toISOString(),
    syncedAt: null,
    verifiedAt: null,
    verifiedRevision: null,
    syncStatus: 'queued',
    verificationStatus: 'not_submitted',
    transcript: 'test',
    ruleVersion: 'test',
    flags: [],
    monthsPregnant: confirmed(6),
    bp: confirmed({ systolic: 118, diastolic: 76 }),
    followUpDate: followUpDate
      ? confirmed(followUpDate)
      : { value: null, state: 'missing', source: null, evidence: [], version: 0, confirmedVersion: null, confirmedAt: null },
    symptoms: { value: [], state: 'confirmed', source: 'typed', evidence: [], version: 1, confirmedVersion: 1, confirmedAt: fixedClock().toISOString() },
    medicinesGiven: { value: [], state: 'confirmed', source: 'typed', evidence: [], version: 1, confirmedVersion: 1, confirmedAt: fixedClock().toISOString() },
    notes: '',
  };
}

afterEach(() => {
  cleanup();
  setLang('hi');
  window.localStorage.clear();
});

describe('Header wireframe home logo & Today mobile-first decluttering', () => {
  it('returns to Today from Claims, Visits, Settings, ANM, and Capture when clicking the wireframe logo', () => {
    const repository = createLocalVisitRepository({ clock: fixedClock });
    render(<App clock={fixedClock} repository={repository} />);

    const homeButton = () => screen.getByRole('button', { name: hi.homeLogoLabel });
    expect(homeButton().querySelector('canvas.wire-logo')).toBeInTheDocument();

    // Claims -> click wireframe home logo -> Today
    fireEvent.click(screen.getByRole('button', { name: new RegExp(hi.claim) }));
    expect(screen.getByRole('heading', { level: 1, name: /मासिक दावा/ })).toBeInTheDocument();
    fireEvent.click(homeButton());
    expect(screen.getByRole('heading', { level: 1, name: hi.todayHeading })).toBeInTheDocument();

    // Visits -> click wireframe home logo -> Today
    fireEvent.click(screen.getByRole('button', { name: new RegExp(hi.visits) }));
    expect(screen.getByText(hi.visitsEmpty)).toBeInTheDocument();
    fireEvent.click(homeButton());
    expect(screen.getByRole('heading', { level: 1, name: hi.todayHeading })).toBeInTheDocument();

    // Settings houses Language & Theme controls (removed from main app header)
    expect(screen.queryByRole('button', { name: hi.switchLanguage })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: hi.settings }));
    expect(screen.getByRole('button', { name: hi.switchLanguage })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /ANM डेमो/ }));
    expect(screen.getByRole('heading', { level: 1, name: hi.anmHeading })).toBeInTheDocument();
    fireEvent.click(homeButton());
    expect(screen.getByRole('heading', { level: 1, name: hi.todayHeading })).toBeInTheDocument();

    // Active visit -> click wireframe home logo -> Today with draft preserved
    const firstPatient = screen.getAllByRole('button').find((btn) => btn.classList.contains('beneficiary-card'))!;
    fireEvent.click(firstPatient);
    expect(screen.getByRole('heading', { level: 1, name: hi.consentTitle })).toBeInTheDocument();
    fireEvent.click(homeButton());
    expect(screen.getByRole('heading', { level: 1, name: hi.todayHeading })).toBeInTheDocument();
    expect(screen.getByText(hi.draftResume)).toBeInTheDocument();
  });

  it('filters Today due list by all / remaining / done and surfaces patients above empty planner', () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const first = beneficiaries[0]!;
    const completedVisit = makeSavedVisit(first.id, first.ancStage, null);
    const { container } = render(
      <DueList
        beneficiaries={beneficiaries}
        savedVisits={[completedVisit]}
        onSelect={() => {}}
        today="2026-04-20"
      />,
    );

    // No follow-up tasks yet -> beneficiary list renders before the empty planner
    const listEl = container.querySelector('.beneficiary-list')!;
    const plannerEl = container.querySelector('.due-planner')!;
    expect(listEl.compareDocumentPosition(plannerEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Quick-filter pills accurately filter All / Remaining / Done
    expect(container.querySelectorAll('.beneficiary-card')).toHaveLength(beneficiaries.length);
    fireEvent.click(screen.getByRole('button', { name: `${hi.remaining} (${beneficiaries.length - 1})` }));
    expect(container.querySelectorAll('.beneficiary-card')).toHaveLength(beneficiaries.length - 1);
    fireEvent.click(screen.getByRole('button', { name: `${hi.filterDone} (1)` }));
    expect(container.querySelectorAll('.beneficiary-card')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: `${hi.filterAll} (${beneficiaries.length})` }));
    expect(container.querySelectorAll('.beneficiary-card')).toHaveLength(beneficiaries.length);
  });

  it('keeps follow-up planner above the beneficiary list when active follow-up tasks exist', () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const first = beneficiaries[0]!;
    const visitWithFollowUp = makeSavedVisit(first.id, first.ancStage, '2026-04-25');
    const { container } = render(
      <DueList
        beneficiaries={beneficiaries}
        savedVisits={[visitWithFollowUp]}
        onSelect={() => {}}
        today="2026-04-20"
      />,
    );

    const listEl = container.querySelector('.beneficiary-list')!;
    const plannerEl = container.querySelector('.due-planner')!;
    expect(plannerEl.compareDocumentPosition(listEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
