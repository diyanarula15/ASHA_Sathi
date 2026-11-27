# Phase 0 / Phase 1 implementation evidence

Date: 27 November 2026 (Asia/Kolkata). Scope: the five v1.2 specifications, Phase 0 and Phase 1 only. All records are fictional. This report describes a local repository implementation; no deployment, completed-visit save or live voice integration is claimed.

**Overall: PASS for Phase 0/1.** All software foundation gates pass. No unresolved S0/S1 defect remains. Physical-device speech checks remain explicitly BLOCKED and do not block the foundation under the requested phase boundary.

## Responsibilities and review

All agents read the five specifications before implementation or review. The lead approved the technical requirements §4 domain contracts, §5 speech contracts, module boundaries and UI integration interfaces before dependent implementation. All work used this repository without worktrees.

| Agent | File ownership | Implementation and review evidence |
|---|---|---|
| Lead | Integration tests, browser foundation tests, final integration and this report | PASS. Independently inspected actual A–D source and every correction; ran unit/integration/build/lint and final 14-test browser suite. |
| A — Infrastructure | Root tooling/configuration, bootstrap, lockfile, README setup, specification copies | PASS. [Agent A report](agent-a.md). Node 24.11.1, strict TypeScript, React/Vite/Tailwind, ESLint, Vitest/RTL and Playwright; reviewed independently by lead and E. |
| B — Domain | `src/domain/`, `src/fixtures/`, domain unit tests | PASS. [Agent B report](agent-b.md). Exact contracts, eight immutable-ID fixtures, IST clock, fresh isolated drafts; all 12 domain tests pass, actual source reviewed by lead and E. |
| C — Speech | `src/services/speech/`, isolated spike, speech unit tests, browser evidence | PASS for foundation. [Agent C report](agent-c.md). All 12 speech tests pass; lead and E reviewed detection, fake lifecycle and [actual browser findings](browser-feasibility.md). Live device checks BLOCKED. |
| D — UI | `src/app/`, `src/features/`, `src/components/`, `src/i18n/`, `src/styles/` | PASS. [Agent D report](agent-d.md). Mobile shell, complete due list, consent/capture foundations, guarded draft and settings; lead and E source/browser review, corrections independently retested. |
| E — Independent QA | Independent tests and QA report | PASS. [Independent findings and retest evidence](agent-e.md). Inspected source, ran app/checks, added six browser checks, reported defects and independently verified corrections. |

## Scope and semantics

Patient identity and ANC stage come only from the selected fixture. Each new draft has a unique visit ID, revision 1, fresh missing fields, unknown optional values (`null`), no confirmations, and separate sync/verification states. Working drafts remain in memory; a warning explains refresh loss. Resuming preserves the current draft; explicit discard and switch creates an empty draft for the new patient.

The interface uses the approved palette, Hindi-first local fonts, 18px body text, 56px minimum controls, a 480px maximum column and safe-area spacing. Visits, Claim and ANM are explicitly unfinished destinations. Consent neither requests microphone permission nor starts recognition. Live recording and sample processing are unavailable in the main workflow.

No parser, Hindi number engine, confirmation engine, clinical rules, save repository, persistent draft recovery, sync, ANM verification, claim aggregation, authentication, backend, vendor SDK, audio persistence or service worker was added. The primary 130/90 transcript is preserved as a fixture; its future OR-threshold review behavior has not been implemented or tested as completed functionality.

## Defects and corrections

| Finding | Severity / owner | Correction / verification |
|---|---|---|
| RTL test queries used Playwright-only `exact` options, blocking TypeScript | S1 / lead integration tests | Removed unsupported options; E independently reran typecheck and five integration tests: PASS. |
| E2E TypeScript library omitted iterable DOM declarations | Integration configuration / lead | Added `DOM.Iterable` to the Node/tooling TS configuration. |
| Coral normal text on coral-soft measured 4.37:1 | S1 accessibility / D | Changed normal text to ink, retained exact coral tokens for borders/icons. QA independently checked source, contrast and rendered layouts. |
| Escape closed the draft dialog without returning focus to its trigger | S1 accessibility / D | Captured opener before `inert`, restored focus after removal; E independently retested Tab containment, Escape/cancel focus and preserved content: PASS. |
| Patient identity scrolled completely out of view while editing the transcript | S1 identity visibility / D | Sticky header scoped to active draft screens; E independently checked complete header visibility while editing at all four widths: PASS. |

Lead reviewed all final corrections. D also formatted the main screen modules for maintainability. All reported defects are closed; initial failed checks remain documented in the independent QA report.

## Final commands and acceptance

Runtime: Node **24.11.1**, npm **11.6.2**, macOS arm64, Playwright **1.65.1** / Chromium **159.0.8154.6**. Tests use injectable 27 November 2026 IST clocks. Browser tests use localhost, synthetic text and no live microphone/vendor calls.

| Command / check | Actual final result |
|---|---|
| `npm ci --offline --cache /private/tmp/asha-sathi-npm-cache --no-audit --no-fund` | PASS, clean lockfile installation, 320 packages. The cache was populated by the initial registry installation; README documents normal `npm ci`. |
| `npm run dev` | PASS, Vite ready at `http://127.0.0.1:5173/`; rendered and exercised by both lead and QA. |
| `npm run build` | PASS, strict typecheck and static production assets in `dist/`; E reran after final UI corrections. |
| `npm run lint` | PASS, zero errors/warnings; independently rerun after corrections. |
| `npm run typecheck` | PASS, application, unit/integration tests, configuration and browser tests; independently rerun. |
| `npm run test` | PASS, **24/24**: 12 domain and 12 speech tests; independently rerun by lead and E. |
| `npm run test:integration` | PASS, **5/5**; independently rerun on corrected UI. |
| `npm run test:e2e -- --workers=2` | PASS, **14/14**, 10.5 seconds in the lead's final complete run. Includes E's six independently executed/retested checks. |
| Privacy/scope inspection | PASS for foundation: actual source/dependencies contain no recorder, secondary microphone stream, audio storage, app persistence/network submission, secrets or real patient dataset. No exhaustive dependency-security audit claimed. |

**43 foundation tests pass.** No future-phase parser/save/sync acceptance journey E01–E11 was run or counted.

| ID | Result | Evidence |
|---|---|---|
| FND-01 | PASS | Actual Vite launch and browser HTTP/rendered journeys. |
| FND-02 | PASS | Final production build. |
| FND-03 | PASS | Final strict typecheck and ESLint. |
| FND-04 | PASS | Domain assertions and browser count: exactly eight fixtures/cards. |
| FND-05 | PASS | Exact P01–P08 set and eight unique IDs. |
| FND-06 | PASS | P01/रमेश/12 and P05/महेश/27, source, integration and browser assertions. |
| FND-07 | PASS | All four ANC stages asserted in fixture and rendered cards. |
| FND-08 | PASS | Selection maps immutable ID/stage to draft and visible patient context. |
| FND-09 | PASS | Fresh UUID tests and browser assertion that switched draft ID differs. |
| FND-10 | PASS | Domain fields/arrays isolated; UI resume preserves P01 text and explicit discard starts empty P05. |
| FND-11 | PASS | Browser recognizer-construction/microphone spies remain zero through selection and consent. |
| FND-12 | PASS | Unsupported detection unit and browser settings state without crash. |
| FND-13 | PASS | Scheduled fake partial/final/error events, exact active session IDs. |
| FND-14 | PASS | Cancellation/stale-session/stop-timeout tests and cleared timers. |
| FND-15 | PASS | Browser geometry at 320/360/390/430px across due list, consent, capture, modal, settings and ANM; controls at least 56px. |
| FND-16 | PASS | Today/Visits/Claim, settings, offline toggle, consent revoke, ANM and return-to-ASHA interactions. |
| FND-17 | PASS in tested desktop browser | Actual Devanagari screenshots inspected by lead and E, no visible clipped marks; physical Android typography remains unverified. |
| FND-18 | PASS | All three exact consent sentences, browser-processing explanation, no automatic permission. |
| FND-19 | PASS | Separate simulation toggle; Playwright actual browser offline/online events update the network label independently. |
| FND-20 | PASS for repository scope | Fictional fixtures only, actual source/dependency inspection and no audio/storage/secret implementation. |
| FND-21 | PASS | Unavailable mic/sample and honest Visits/Claim/ANM foundations; no fabricated saved/synced/verified record. |

Requirement traceability is partial where later work is required:

| Requirement | Foundation evidence / remaining scope |
|---|---|
| FR-01 | Complete eight-record due-list foundation: FND-04–07. |
| FR-02 | Selected identity, unique working ID and persistent header: FND-08–11. Final identity confirmation/save remains later. |
| FR-03 | Accurate disclosure, separate consent and revoke: FND-11/18. Real permission/fallback workflow remains later. |
| FR-17 | In-memory resume/discard and isolation: FND-09/10. Durable interrupted-draft recovery remains Phase 5. |
| NFR-01 | Tested 320–430px, 18px body, 56px targets, max 480px CSS and Hindi screenshots. Target-device usability remains later. |
| NFR-02 | Keyboard/modal focus, text statuses, palette/contrast checks, reduced-motion CSS. Physical screen-reader/user audit not performed. |
| NFR-04 | No audio persistence, secure-localhost spike, synthetic data. Production privacy suitability not claimed. |
| NFR-07 | Local font stack, no external font/CDN dependency, minimal runtime dependencies. |
| NFR-08 | README commands, actual browser evidence, explicit phase and device limitations. |

Actual screenshots: [Today 320px](screenshots/today-320.png), [360px](screenshots/today-360.png), [390px](screenshots/today-390.png), [430px](screenshots/today-430.png), [consent](screenshots/consent.png), [capture foundation](screenshots/capture-foundation.png), [sticky identity during editing](screenshots/qa-capture-320.png), [draft switch](screenshots/qa-modal-390.png), [settings](screenshots/settings.png). A fixed bottom navigation appears at the viewport edge within full-page captures; the app content remains scrollable with bottom padding.

## Browser limits and next phase

The isolated headless macOS Chromium 159 localhost probe returned HTTP 200 and a secure context, exposed standard recognition and synthesis APIs, and enumerated Hindi `Lekha hi-IN`. No audio was captured, no permission was requested and no synthesis played. Physical Android Chrome is unavailable. Actual `hi-IN`, permission, code switching, natural pauses, interim/final transcripts and sound events remain BLOCKED; audible Hindi TTS remains NOT TESTED. These limits do not block the remaining foundation work and do not establish working live voice.

**Ready for Phase 2, with no remaining software foundation blocker.** Phase 2 must implement deterministic parsing, validation, exact-version confirmation, Hindi read-back and review rules. It has not been started. Physical-device voice verification remains a later integration dependency; the complete FR-02/03/17 and NFR requirements are not claimed satisfied by these foundation checks. Working drafts are not durable, as required by this phase boundary. No live voice, offline launch, clinical validity or production-readiness claim is made.
