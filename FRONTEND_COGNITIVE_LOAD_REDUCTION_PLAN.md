# Frontend Plan: Reduce Cognitive Load Across ASHA Sathi

**Status:** Proposed plan for review and implementation by another LLM. No UI changes are made by this document.  
**Goal:** Show less competing information at once while preserving every existing feature, field, action, safety check, status and route. This is a presentation change, not a change to clinical, persistence or sync behavior.

**Context:** Prepared from the current source and README on 29 November 2026. Inspect the actual checkout before implementing: it may have changed. Suggested wording requires review with workers and Hindi/English speakers.

## 1. Outcome and guardrails

On every screen a worker should be able to identify where they are, whose record they are working on, what needs attention, what to do next, and where to find details. Reducing visible text does not by itself prove lower cognitive load; validate the result with workers.

The implementing LLM must:

- Preserve all routes, actions, data, filters, metrics, source/evidence, notes, language/theme controls, audio controls, settings, statuses, disclosures, errors and conditional states. Moved features must remain discoverable and usable.
- Do not change the domain engine, parsing, clinical rules, state machine, storage schema, sync, claims selectors, verification or revision logic to simplify the UI. Invoke existing actions with the same semantics.
- Keep safety-critical context visible at the point of decision: patient name plus distinguishing identity, exact current value and unit/date, active errors, unmet requirements, correction requests, flags and review reasons. Do not hide required acknowledgments, ambiguity or confirmation controls; never auto-confirm.
- Distinguish unsaved, locally saved, queued, syncing, failed, demo-synced, pending review, verified, correction requested and claim-ready; distinguish actual network from simulated offline. Never imply diagnosis, actual government submission or payment.
- Preserve entered text, active voice state, confirmations and the selected patient when sections open or close. If form content can unmount, lift or preserve its state. Never start or stop audio just because a panel opens.
- Use accessible, labeled controls with keyboard and screen-reader support; preserve focus handling and status announcements. Open a collapsed section containing an actionable error and focus or link to it.
- Use the existing i18n system; provide Hindi and English labels and maintain existing voice-language behavior. Avoid duplicate translations on screen if a language is already selected, while retaining language switching and all material meaning.
- Make no new mandatory onboarding, mode, feature, dependency or extra step for every routine action. Preserve uncommitted user changes. No changes to this plan authorize real-patient use.

## 2. Shared visual approach

Order content consistently: **context → things requiring attention → primary task and action → secondary actions → supplementary details**. Keep one visually dominant next step but leave alternatives clearly available. Use short, concrete labels and concise explanations; preserve complete privacy and consent information before consent is given.

Use descriptive disclosures such as “View source,” “Previous visits,” “More filters,” and their reviewed Hindi equivalents. Show a summary and count when useful; avoid nested disclosures. Keep critical warnings visible outside collapsed sections. Keep active filter selections visible. Do not hide an item's identity, a blocker or an action solely behind an unlabeled ellipsis.

Use a single mobile column, consistent spacing, readable text and large targets. Sticky actions are optional and must not obscure content, focus, the keyboard or safe areas. Use text and icons as well as color. Preserve the existing overall visual identity and navigation familiarity.

## 3. Screen-by-screen plan

For each screen: **First** describes the default hierarchy; **Group** identifies secondary material suitable for disclosure; **Preserve/test** lists particularly important behavior. File paths are starting points, not a complete list. Resolve all Hindi/English wording through existing i18n.

### S01. Sign-in / local demo profile

**Files:** `src/app/SignIn.tsx`, `src/app/Root.tsx`.

- **First:** title, one sentence explaining local demo profile, name, demo ID, continue.
- **Group:** expanded ID-format and profile help; keep short constraints beside fields and errors visible when triggered.
- **Preserve/test:** every field and validation, local demo/non-authentication wording, language/theme controls and profile restoration. Test missing and invalid values and keyboard use.

### S02. Header, navigation and global status

**Files:** `src/app/App.tsx`, `src/components/BottomNav.tsx`, `PrefToggles.tsx`.

- **First:** current destination, home, network state, relevant assistant/settings, and patient context during a visit.
- **Group:** date/greeting as quieter metadata; longer network explanation in a labeled detail. Keep offline and simulated-offline indicators visible when active.
- **Preserve/test:** all tabs, assistant eligibility, language/theme, settings, actual vs simulated network, current navigation guards, focus and recovery behavior. Do not make the only route to an action undiscoverable.

### S03. Today, due list, briefing and follow-ups

**Files:** `src/features/due-list/DueList.tsx`, `src/components/BeneficiaryCard.tsx`.

- **First:** resume draft when present, concise actionable summary, visible urgent follow-up/correction notices, beneficiary list with name, identifying details and status.
- **Group:** five daily briefing metrics and audio under a clearly labeled summary; planner lists under headings with counts; filters next to their own lists. Summarize empty sections.
- **Preserve/test:** all beneficiaries and duplicate-name distinctions, ANC stage, due dates, status, every metric, audio start/stop, all/remaining/done filters, planner filters and tasks, correction requests, detail links, start follow-up/correction and draft resume/switch. Urgent notices must remain visible without expansion.

### S04. Consent and microphone states

**Files:** `src/components/ConsentSheet.tsx`, `src/features/voice/MicControl.tsx`.

- **First:** full material consent disclosure in concise language, clear Allow and Type instead choices; microphone state and one prominent start/stop action when recording is available.
- **Group:** browser-specific troubleshooting under labeled help, automatically exposed when relevant. Avoid repeating the same instruction in several places.
- **Preserve/test:** app consent versus browser permission, privacy disclosure, grant/decline/revoke, providers, live/interim/recovered text, sound indication, hold and single-tap alternatives, errors, timeouts, sample/manual input and denied-permission behavior. Playback must not confirm and expansion must not activate the mic.

### S05. Capture visit

**Files:** `src/features/capture/Capture.tsx`, `PatientMemoryCard.tsx`, `MicControl.tsx`.

- **First:** patient and distinguishing detail, short instruction, mic and obvious typed/one-by-one alternatives, current transcript/input state.
- **Group:** extra examples, long instructions and previous patient memory behind named sections; show a compact memory summary. Expose the editor when needed for typing or reviewing recognized text.
- **Preserve/test:** voice/sample/typed/keypad paths, append voice, transcript editing, every example/chip, memory and audio controls, submission, consent and all errors. Do not hide active recording, recovered text or lose draft input when toggling sections.

### S06. Extracted information

**Files:** `src/features/visit-review/ExtractedReview.tsx`, `ClinicalFieldCards.tsx`, `src/components/FieldCard.tsx`.

- **First:** candidates clearly labeled unconfirmed, required values and states, identity, invalid/missing/ambiguous items and confirmation action.
- **Group:** original transcript, field evidence and extended explanations in labeled disclosures; optional information may be grouped, but show unresolved problems visibly.
- **Preserve/test:** all values, edit actions, unknown/absent/ambiguous distinctions, evidence, notes, flags and return to transcript. Test sample, conflicting values, missing data and each edit/source control.

### S07. Confirm a required value

**File:** `src/features/confirmation/ConfirmationScreen.tsx`.

- **First:** patient, field name, large exact value with units or resolved date, question, explicit yes/change actions.
- **Group:** longer help and audio troubleshooting; keep replay, voice and typed alternatives clearly discoverable.
- **Preserve/test:** exact read-back, current prompt identity, replay/stop, voice and typed answers, yes/no, stale-event guards and invalidation after edits. Silence, playback or an unclear answer must never confirm.

### S08. Correction, missing values, keypad and date picker

**Files:** `src/features/confirmation/CorrectionScreen.tsx`, `NumericKeypad.tsx`.

- **First:** one question, exact invalid/ambiguous value and actionable error, primary input and check action.
- **Group:** examples and old evidence under “See earlier details”; place alternate voice, typed, keypad and date controls in a clear group. Consolidate repetitive alerts only if all distinct meanings remain available.
- **Preserve/test:** correction counts, all input modes/shortcuts, evidence, failure reasons, keypad and date validation, retry and read-back. Test 13/90, reversed BP, missing months/date and targeted “पांच दिन”/“पांच हफ्ते”; corrected data requires confirmation.

### S09. Symptoms, medicines, clarifications and notes

**Files:** `src/features/visit-review/OptionalReview.tsx`, `OptionalFindings.tsx`.

- **First:** summary of findings and every clarification requiring a response, one concise question and adjacent choices per concept.
- **Group:** evidence/context under source disclosures; notes as a summary plus obvious review/edit action, with active edits visible.
- **Preserve/test:** present/absent/ambiguous/not reported/unresolved distinctions, acknowledged unknown, all edit/voice/typed routes, notes and continue gate. Never infer “absent” from unknown; collapsing does not resolve a finding.

### S10. Final review, linked follow-up and correction resolution

**File:** `src/features/visit-review/FinalReview.tsx`.

- **First:** patient identity, all required confirmed values, visible flags/reasons, unresolved correction requirements, the four existing acknowledgment controls and save. Show exact unmet requirements near save.
- **Group:** detailed evidence, previous-visit comparisons and extended history. Keep correction reason, field resolution inputs and material information required for the decision visible. Provide a visible link to any hidden section with an actionable issue.
- **Preserve/test:** every record field, notes, unknowns, source, edit, follow-up link/unlink, revision context, correction old/new values, explanation/unchanged controls, flags and four acknowledgments. Check each gate, edit invalidation, correction workflow, stale link and save failure/retry.

### S11. Save receipt

**File:** `src/features/visit-review/SessionReceipt.tsx`.

- **First:** actual save result, patient, current sync/review status, relevant flags, next action and failure/retry if needed.
- **Group:** supplementary status explanations and detailed review reasons, without hiding the existence of a relevant flag.
- **Preserve/test:** live queued/syncing/synced/failed status, retry, details, return and any audio; no claim of ANM verification just from demo sync. Check reload and duplicate prevention.

### S12. Visits list and record/history detail

**File:** `src/features/visit-review/VisitHistory.tsx`, `PatientMemoryCard.tsx`.

- **First:** list rows with patient, date, status and a detail action; in detail show patient, visit date/revision, current values, relevant flag and actionable correction/error.
- **Group:** month/status filters behind “Filters,” with active selections visible; detailed evidence, previous revisions and patient memory under labeled sections.
- **Preserve/test:** all records, filters/reset, read-only fields, notes, evidence, revisions/comparisons, memory/audio, flags, corrections and retry. A filtered list must not appear complete. Exercise all filters, statuses, versions and return navigation.

### S13. Monthly claims and readiness

**File:** `src/features/claims/MonthlyClaims.tsx`.

- **First:** month, draft/demo label, concise overall counts and actionable blockers. Distinguish queued, pending, verified and claim-ready.
- **Group:** stage breakdown and record list in labeled sections with counts; filters under “Filters” with active selections summarized; detailed reasons on expansion.
- **Preserve/test:** every ANC stage, month and status filter, counts, per-record reason and link, blank amounts, retry, history link and government/payment limitations. Compare with existing selectors; do not combine dissimilar statuses.

### S14. ANM queue, record review and correction request

**File:** `src/features/anm/AnmDashboard.tsx`.

- **First:** role/demo label, pending work and selected record's identity, revision, flags/reasons and review action. Show verification blockers next to the action.
- **Group:** queue/history filters, source, previous revisions and patient history. Reveal the existing correction form when its action is chosen.
- **Preserve/test:** queue order, statuses, remote-only behavior, evidence, verified history, timestamps, verify, all correction fields/reasons, cancel/back and stale-revision/idempotency guards. Active flags and required explanations stay visible. Test pending/verified, correction, stale revision, offline isolation and return to ASHA.

### S15. Settings, profile, offline and recovery

**Files:** `src/app/Settings.tsx`, `src/app/App.tsx`, `src/components/ConfirmActionDialog.tsx`.

- **First:** profile and clearly named Voice, Connection and demo sync, ANM demo, Personal words, and Data/reset groups; show active consent and offline-demo state in summaries.
- **Group:** longer capability, troubleshooting and limitation details within their relevant group. Place reset separately and keep its complete confirmation disclosure.
- **Preserve/test:** sign-out, language/theme access, recognition/TTS status, consent, actual network and simulation, pending count, ANM role, vocabulary, prototype limits, reset, errors/retry and recovery. Blocking storage failures remain visible.

### S16. Personal vocabulary / nickname manager

**File:** `src/features/vocabulary/VocabularyManager.tsx`.

- **First:** concise purpose, add/teach action, saved terms with meaning and active status.
- **Group:** add/edit fields revealed when chosen; normalized details and less frequent item actions in labeled expandable details. Keep review mapping and any collision warning visible before save.
- **Preserve/test:** typed/spoken input, consent, every category and target, preview, duplicates/collisions, explicit review, limits/errors, edit/enable/disable/delete and speech disclosure. Ensure collapsing cannot lose a form draft.

### S17. Voice assistant modal

**File:** `src/features/assistant/VoiceAssistant.tsx`.

- **First:** purpose, voice action, visible typed alternative, current response/error and safely distinguishable patient/correction matches.
- **Group:** a few examples first, remainder under “More examples”; secondary guidance under help. After a result emphasize its available next action.
- **Preserve/test:** all quick commands, voice/typing, consent, results, disambiguation, follow-up/claims routes, replay/stop, modal close/Escape/focus, stale callbacks and read-only safety guards. No assistant action may silently confirm/save/verify or perform destructive changes.

### S18. Dialogs, empty/loading/error and recovery states

**Files:** `DraftSwitchDialog.tsx`, `ConfirmActionDialog.tsx`, `EmptyState.tsx`, `Loader.tsx` and feature-level alerts.

- **First:** clear title, concise consequence and explicit choices; identify the existing patient draft on switch. For errors state what failed, what was saved and the next action when known.
- **Group:** technical details under “Details”; do not hide a blocking error or a material deletion warning. Display truthful progress and existing cancel action.
- **Preserve/test:** every resume/discard/cancel/reset option, confirmation, storage/corruption/reopen/retry behavior, loading/busy states, focus trap/return and live announcements. Do not silently reset corrupt data. Test empty, processing, failed write, other-tab change and recovery states.

## 4. Feature-preservation inventory

Before changing a screen, the implementing LLM should inspect its JSX, props and conditional branches and write a mapping of **every existing action and information item**: current source, state/condition, intended new location and test. Include error-only, correction, role-specific, offline, empty, loading and disabled states. Keep this inventory as part of the implementation deliverable.

| Screen | Existing action/information | New location | Condition | Verification |
|---|---|---|---|---|
| Capture | Run sample | Input choices | Existing availability | Sample reaches extracted review |
| Final review | Four acknowledgments | Visible before save | Required per domain | Each unchecked item blocks save |
| ANM detail | Request correction | Labeled action + form | Eligible revision | Request/cancel/stale revision |

This example is not exhaustive and does not authorize removal of unlisted features. If a proposal makes an action difficult to find or hides information needed for a decision, revise the hierarchy.

## 5. Implementation sequence

1. **Baseline and inventory:** inspect repo instructions and Git status, read target components, run relevant existing checks and record pre-existing failures. Capture synthetic-data screenshots at 320, 390 and 430 CSS px for major screens and key states. Record language and theme. Preserve existing uncommitted work.
2. **Shared patterns:** identify reusable heading, spacing, compact-summary, disclosure and error patterns using the existing component/style system. No new design framework is required. Specify behavior for focus, expanded state and error visibility.
3. **Core worker journey:** update shell, Today, consent, capture, extraction, confirmation, correction, optional review, final review and receipt. Verify safety gates and preservation before proceeding.
4. **Other journeys:** history, claims, ANM/corrections, settings, vocabulary and assistant. Retain existing links between them and data sources.
5. **Exception states:** test empty/loading, denied mic, offline, storage failure, reset, corrupt snapshot, draft switch, stale revisions, filters and keyboard/screen-reader focus.
6. **Audit and report:** compare rendered features with the inventory; run relevant tests; report changed files, interaction changes, results, regressions and anything not verified. Do not weaken safety assertions to make tests pass or claim accessibility conformance without an audit.

## 6. Acceptance and testing

### Functional preservation

- [ ] Every inventory item remains reachable, including every evidence view, filter, briefing metric, sync status, vocabulary action, revision and assistant route.
- [ ] Complete a synthetic visit using sample, typed and keypad paths, plus mocked voice where appropriate. Compare saved identity, values, flags and acknowledgments with baseline.
- [ ] Wrong patient cannot silently be selected; invalid/unconfirmed required fields cannot be saved; changes invalidate confirmation as before. Unknown and absent stay distinct.
- [ ] Exercise correction request → ASHA correction → new revision → ANM review; verify history, stale revision handling and claim selector counts.
- [ ] Open/close disclosures during typing, voice and errors; no data loss, audio side effects, hidden error or bypass. Exercise lists with multiple items, filters, actual offline and simulated offline separately.
- [ ] Fault-test save, retry, reset cancellation, draft recovery and corrupted storage without claiming data was saved before a successful write.

### Presentation and accessibility

- [ ] At 320, 390 and 430 CSS px plus representative landscape, essential content and controls do not clip or overlap the keyboard/safe area.
- [ ] At 200% text enlargement, patient identifiers, values, disclosures and controls remain readable and usable.
- [ ] Keyboard-only and TalkBack checks cover navigation, disclosure state, dialogs, confirmation, errors and save. Names, focus and announcements remain meaningful; no critical state depends only on color/sound.
- [ ] Both language settings and themes remain usable. On every screen the next action is easy to find without expanding unrelated content; supplementary sections have clear labels.

### Automated and human verification

Run the current repository's relevant tests plus `npm run typecheck`, `npm run lint`, `npm run test`, `npm run test:integration`, `npm run build`, and appropriate Playwright journeys, including Phase 5/6 and modified screens. Record pre-existing failures separately from regressions. Add focused tests for reachability, preserved state and focus where they protect meaningful behavior; avoid tests that only mirror layout implementation.

Ask a small, diverse group of workers to complete the same fictional tasks on the old and new presentation without coaching: find a patient with a duplicate name; capture a visit; correct BP; set a follow-up; understand local save vs demo sync vs ANM review; find a correction; recover from denied mic or failed save; and locate an existing feature placed in a disclosure. Record task completion, help requests, time, wrong-patient/wrong-value attempts, recovery and participant feedback, along with device, language, version and sample size. Observe in representative lighting, connectivity and phone conditions. Do not infer universal usability or lower cognitive load from a small pilot.

## 7. Handoff prompt

> Read `FRONTEND_COGNITIVE_LOAD_REDUCTION_PLAN.md`, repository instructions and the current screen files. Make the feature-preservation inventory first, then implement the screen-by-screen presentation changes in small, testable increments. Preserve all behavior, safety-critical information, actions, data and uncommitted work. Do not alter the clinical engine, workflow contracts, persistence or sync to simplify the UI. Test the flows and document verified behavior, existing failures, limitations and decisions needing product review.
