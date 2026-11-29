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
import { isSoundCuesEnabled, playEarcon, setSoundCuesEnabled } from '../../src/services/speech/earcons';
import { WireLaunchSplash } from '../../src/components/WireLaunchSplash';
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
  setSoundCuesEnabled(true);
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

    // Language remains one tap away in the header, including from Settings.
    expect(screen.getByRole('button', { name: hi.switchLanguage })).toBeInTheDocument();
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

  it('filters Today beneficiaries instantaneously across Hindi, Roman Hinglish, husband, house, and ID', () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const { container } = render(
      <DueList
        beneficiaries={beneficiaries}
        savedVisits={[]}
        onSelect={() => {}}
        today="2026-04-20"
      />,
    );

    const search = screen.getByRole('searchbox', { name: hi.searchBeneficiaries });
    expect(container.querySelectorAll('.beneficiary-card')).toHaveLength(beneficiaries.length);

    // Cross-script Roman Hinglish search matches both Sunita Devi households (P01, P05)
    fireEvent.change(search, { target: { value: 'sunita' } });
    expect(container.querySelectorAll('.beneficiary-card')).toHaveLength(2);

    // Refining with husband's Roman name narrows uniquely to P01
    fireEvent.change(search, { target: { value: 'sunita ramesh' } });
    expect(container.querySelectorAll('.beneficiary-card')).toHaveLength(1);
    expect(container.querySelector('[data-beneficiary-id="P01"]')).toBeInTheDocument();

    // Direct patient ID search matches P03
    fireEvent.change(search, { target: { value: 'p03' } });
    expect(container.querySelectorAll('.beneficiary-card')).toHaveLength(1);
    expect(container.querySelector('[data-beneficiary-id="P03"]')).toBeInTheDocument();

    // Unmatched query displays empty message and 1-tap Clear Search restores full list
    fireEvent.change(search, { target: { value: 'zzzz-unknown' } });
    expect(container.querySelectorAll('.beneficiary-card')).toHaveLength(0);
    expect(screen.getByText(hi.searchNoResults)).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: hi.clearSearch })[0]!);
    expect(container.querySelectorAll('.beneficiary-card')).toHaveLength(beneficiaries.length);
  });

  it('toggles acoustic sound cues in Settings and keeps earcons and launch splash safe under jsdom', () => {
    const repository = createLocalVisitRepository({ clock: fixedClock });
    render(<App clock={fixedClock} repository={repository} />);

    fireEvent.click(screen.getByRole('button', { name: hi.settings }));
    const toggle = screen.getByRole('switch', { name: hi.soundCuesLabel });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(isSoundCuesEnabled()).toBe(true);

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(isSoundCuesEnabled()).toBe(false);
    expect(() => playEarcon('start')).not.toThrow();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(() => playEarcon('save')).not.toThrow();

    // Launch splash cleanly skips in jsdom so tests never block.
    const { container } = render(<WireLaunchSplash />);
    expect(container.querySelector('[data-testid="wire-launch-splash"]')).toBeNull();
  });
});
