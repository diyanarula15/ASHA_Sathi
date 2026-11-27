# Agent E — Independent foundation QA

Date: 27 November 2026 (Asia/Kolkata). Review scope: Phase 0/1 only, uncommitted local working tree. No live speech service, microphone capture or future-phase journey was exercised.

## Responsibilities and references

Independently read all five v1.2 specifications and the user's Phase 0/1 instructions before review/test implementation. Applied technical requirements §§2–5 and 9, app-flow S01–S03/S09–S13 and identity invariants, testing guide §§1–2/4–5/7–8, implementation-plan Phases 0/1 and design plan §§2–4/6–7.

Inspected actual source/configuration from Agents A–D rather than accepting their reports as proof. Owned this report and `tests/e2e/independent-qa.spec.ts`. Reviewed domain contracts and synthetic fixtures, draft initialization/isolation, speech detection/fake-session lifecycle, tooling/lockfile/scripts, the application shell/settings, consent, all shared components and CSS/i18n.

## Independent verification

- Node 24.11.1 LTS, macOS Apple Silicon; Playwright Chromium 159.0.8154.6 against the actual local Vite server.
- `npm run test`: **PASS**, 24 domain/speech unit tests.
- `npm run typecheck`: **PASS** after correction of unsupported RTL query options.
- `npm run lint`: **PASS**.
- `npm run test:integration`: **PASS**, 5 UI integration tests.
- `npm run build`: **PASS**, independently repeated after the final corrections; strict typecheck and production static assets (34 modules, JS 245.79 kB / gzip 75.85 kB, CSS 13.74 kB / gzip 3.61 kB).
- `npm run test:e2e -- tests/e2e/independent-qa.spec.ts --workers=2`: **PASS**, 6/6 independent browser tests in 8.9 s after corrections. Tests exercise modal keyboard/focus behavior, preserved patient identity/content, consent/capture/modal/settings/ANM widths and touch targets at 320/360/390/430 px, persistent identity while editing, and palette/contrast fundamentals.

Actual screenshots of Today at 320 px, consent, capture, settings and draft switching were visually inspected: Devanagari renders, vowel marks are not visibly clipped, both Sunita identities have distinct husbands/households/IDs, and unavailable speech/sample actions are labeled honestly. Corrected viewport screenshots [capture at 320 px](screenshots/qa-capture-320.png) and [modal at 390 px](screenshots/qa-modal-390.png) show the full selected identity while editing and the complete readable dialog. Device/system Hindi rendering and audible/screen-reader behavior on physical Android remain unverified.

## Defects, ownership and correction

| Finding | Severity / affected files | Reproduction and correction | Retest |
|---|---|---|---|
| RTL role queries passed unsupported `exact` options | S1 / lead `tests/integration/App.test.tsx` | `npm run typecheck` produced TS2769 at eight role queries. Lead removed `exact`; string role names are exact by default. | **PASS:** independently reran full typecheck and 5 integration tests. |
| Normal text used coral on coral-soft at 4.37:1 | S1 / D `src/styles/index.css` | Danger button, coral status and review-flag text were below 4.5:1. D kept approved tokens and changed normal text to ink; coral remains borders/icons. | **PASS:** inspected corrected selectors; independent browser palette/contrast test passed. |
| Switch dialog did not restore trigger focus after Escape | S1 / D `src/components/DraftSwitchDialog.tsx`, app focus handling | P01 → type draft → Back → P05 → Tab within dialog → Escape. Dialog closed, but P05 was not focused. D captured the trigger before background becomes inert and restores via `requestAnimationFrame` after it is lifted. | Initial independent browser run **FAIL**; independent final retest **PASS** for Tab containment, Escape, explicit cancel and preserved ID/text. |
| Patient identity scrolled completely away while editing | S1 / D active capture/consent CSS | At 390 px, fill/scroll textarea; `.patient-header` viewport ratio was 0. D added a solid sticky header scoped to active draft screens with safe-area offset and excluded dialog identity. | Targeted independent browser test initially **FAIL**; final independent retest **PASS** with identity viewport ratio 1 at all four widths. |

Minor centralization issue (navigation's literal Hindi accessible label) was assigned to D and corrected in the i18n dictionary. No palette values or product scope were changed.

## Contract, privacy and scope findings

The domain preserves selected beneficiary ID, ANC stage from the due list, exact-version confirmation fields, null optional unknowns, revision 1 and separate sync/verification statuses. Fresh draft fields/arrays prevent patient content transfer. Eight fixtures P01–P08 and all ANC stages are present; the primary 130/90 transcript is unchanged. Recognition detection constructs no recognizer; fake cancellation rejects old sessions and clears timers. The main application contains no recognition-start path.

Source scans found no audio recorder, second microphone stream, audio persistence, network submission, secret, backend, vendor SDK, parser, clinical rule engine, completed-visit save, synchronization engine, functional ANM verification, claim aggregation or service worker. All data is explicitly fictional. Working drafts remain session memory, with visible refresh-loss disclosure and a browser unload warning; durable recovery remains Phase 5.

Browser capability JSON and feasibility report correctly distinguish desktop API/voice enumeration from actual speech. Physical Android `hi-IN`, permission, code switching, natural pauses, actual interim/final text and sound events remain **BLOCKED**; audible Hindi TTS is **NOT TESTED**. These limits do not justify a live-voice claim.

## Final disposition and dependencies

**PASS for Phase 0/1 foundation QA. No unresolved S0/S1 defect remains.** Final corrected-source typecheck/build, lint, integration 5/5 and independent browser 6/6 were executed by QA. The lead owns the final combined browser run and acceptance mapping. No future-phase test is counted as passing. Phase 2 can begin separately; it was not implemented. Physical Android speech and usability checks remain an explicit later integration dependency.
