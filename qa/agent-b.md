# Agent B — Domain contracts and synthetic fixtures

## Responsibility and references

Owned `src/domain/`, `src/fixtures/`, `tests/unit/domain.test.ts` and this report. Read all five v1.2 specifications before implementation; decisions reference technical requirements §§2–5 and 9, app flow S01–S03 and identity invariants, testing guide §§2, 4–5, implementation plan Phases 0–1, and design plan D01–D03. Shared interfaces were approved by the lead before implementation.

## Files and implementation

- `src/domain/types.ts`: approved field, beneficiary, visit, review, outbox and speech contracts. Identity/stage are readonly; MVP visit revision is literal `1`. Confirmation retains exact field version and timestamp. Sync and verification have separate states.
- `src/domain/clock.ts`: injectable clock and explicit timezone calendar formatter; IST date-only values are separate from UTC instants.
- `src/domain/draft.ts`: fresh draft ID and fields for each start; only the selected beneficiary provides identity, ANC stage and visit type. Unknown optional fields remain `null`. No previous draft is accepted as initialization input.
- `src/fixtures/clock.ts`: 27 November 2026 at 10:00 IST, returning fresh Date instances.
- `src/fixtures/beneficiaries.ts`: exactly P01–P08, two सुनीता देवी records (P01/रमेश/12; P05/महेश/27), all four ANC stages, distinct households, frozen identity records and clock-relative due dates.
- `src/fixtures/transcripts.ts`: all four exact requested synthetic transcripts, preserving primary BP 130/90.
- `tests/unit/domain.test.ts`: 12 foundation unit tests for fixture identity/coverage, clock determinism and boundaries, fresh visit IDs, draft isolation, unknown vs absent optional fields, initial statuses and exact transcript fixtures.

## Verification and limitations

At the workstream handoff, test execution was deferred to lead integration because Agent A was still installing the shared toolchain. Subsequently the lead and independent Agent E ran `npm run test` under Node 24.11.1: all 24 tests passed, including these 12 domain tests. Both inspected the actual domain/fixture source; independent UI/browser tests also verified identity isolation. See the final [phase report](phase-01-report.md) for integrated results; the original handoff did not claim an unexecuted PASS.

No parser, review engine, confirmation engine, claim aggregation, persistence or sync implementation was added. `ruleVersion` remains empty until rules are actually evaluated in Phase 2; an empty `flags` array is an unevaluated draft state, never a clinical clearance. UI must retain draft context in memory and explicitly guard beneficiary switches; durable recovery belongs to Phase 5.
