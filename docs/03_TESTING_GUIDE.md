# ASHA Sathi — Testing & Validation Guide

**Version:** 1.2 | **Scope:** Synthetic prototype QA + proposed future field evaluation | **Status:** Test plan, not test results

Companions: [Technical requirements](01_TECHNICAL_REQUIREMENTS.md), [App flow](02_APP_FLOW.md).

## 1. Test strategy

Correctness first: patient isolation, deterministic extraction, explicit confirmation, durable save, idempotent sync/claims. Test real browser STT separately from mock/sample so passing sample tests cannot be misreported as speech recognition accuracy. Use only fictional transcripts and mock beneficiaries; never record real ASHA patient information during prototype QA.

| Layer | Tools (proposed) | Focus |
|---|---|---|
| Unit | Vitest | Normalization, numbers, parser, dates, negation, validations, flags, claims, reducer |
| Integration | Vitest + React Testing Library | Capture controller, confirmation, stale events, storage/outbox, role view |
| E2E | Playwright (mobile viewport) | Complete journeys, failure recovery, reload, simulated and actual network loss (no offline reload) |
| Browser STT contract | Feature detection, mocked events and manual device checks | Permission, interim/final, error handling and cleanup; no automated vendor calls |
| Manual device | Low-end Android Chrome and secondary browser | Permission, Hindi TTS, noise, touch, real latency, fallback |
| Field evaluation (future) | Approved study protocol | Workflow impact, dialect accuracy, safety and adoption |

## 2. Setup and reproducibility

1. Install project dependencies with `npm ci`; use documented Node LTS version. No secrets or speech `.env` required.
2. Start documented dev server commands; use localhost or HTTPS on physical device. Seed via Reset Demo Data. Use a fixed test clock of 2026-11-27 IST for date assertions; fixture due dates relative to it. Tests should not depend on live wall clock.
3. Suggested scripts: `npm run test`, `npm run test:integration`, `npm run test:e2e`, `npm run build`, `npm run lint`, `npm run typecheck`. Implementation must define actual scripts; this is not an assertion they already exist.
4. Run default suite with fake browser STT adapters. For live STT, use separate opt-in command or manual run; record browser/device, date, latency, whether real audio or sample. Report unavailable browser capability/permissions as BLOCKED, not PASS.
5. For offline tests, load the app online, then use the simulation toggle and separately disable real browser network without reloading. Offline reload is deferred with the app shell (FR-19). Do not confuse app toggle with physical airplane mode.

## 3. Parser and validation test matrix

All rows use synthetic input. Dates are relative to 27 Nov 2026 in IST. Candidate states are not saved/confirmed merely because parsing succeeds.

| ID | Input / condition | Expected result |
|---|---|---|
| U01 | Submitted sample `Saat mahine, BP 130 by 90, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up` | months 7, BP 130/90, swelling present, IFA given, 2026-12-04; numbers/date need confirmation; BP_REVIEW flag (diastolic 90) |
| U01b | Normal reading `Saat mahine, BP 120 by 80, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up` | same fields with BP 120/80; no demo flag (not a clinical clearance) |
| U02 | `सात महीने, बीपी १३०/९०, एक हफ्ते बाद` | months 7, BP 130/90, date 2026-12-04; optional fields unknown; BP_REVIEW |
| U03 | `BP ek sau tees upar nabbe` | BP 130/90, months/date missing |
| U04 | `7 mahino, sujan, tav, matho dukhe` | months 7; swelling, fever, headache aliases recognized; BP/date missing |
| U05 | `BP 150 by 100, sir dard` | BP_REVIEW and BP_WITH_SYMPTOMS; missing months/date; save blocked |
| U06 | `BP 13 by 90` | invalid systolic; no save, re-ask |
| U07 | BP 70/40 and 250/150 | within demo range and ordered; candidate confirmation required; no claim of clinical normality |
| U08 | BP 69/40, 251/90, 120/39, 200/151 | reject each; retain evidence |
| U09 | BP 90/130 or 90/90 | invalid pair; never swap |
| U10 | BP 139/89; 140/89; 139/90; 130/90 | first no BP flag, remaining flag |
| U11 | `bleeding hai` vs `bleeding nahi hai` | present flags; negated does not flag; unclear statement requires review |
| U12 | `BP 150/100, sir dard nahi hai` | BP flag only, no headache combination |
| U13 | `IFA kal dena hai`, `TT ke baare mein baat ki` | not marked given; preserve notes |
| U14 | `TT diya, IFA de diya` | both explicitly given |
| U15 | `BP 130/90 aur BP 150/100` | ambiguous field, ask which; no auto-select |
| U16 | `umar 25, IFA 30, saat mahine` | no hallucinated BP or date; unknown text preserved; extra numbers acknowledged at final review |
| U17 | months 0, 11, 7.5 | invalid; ask correct value |
| U18 | months 1, 10 | valid input range, needs confirmation |
| U19 | `kal follow-up` (ambiguous context) | ask exact day if uncertain; never assume without confirmation |
| U20 | `7 din baad`, `ek hafte baad` | 2026-12-04, confirm resolved date |
| U21 | explicit past date, invalid date (31 Feb) | invalid, no silent rollover |
| U22 | arbitrary dialect/unmapped phrase | retained in notes; no invented mapping |
| U23 | empty/noise-only text | zero fields, retry/manual; no save |
| U24 | `Sunita Mahesh` while P01 selected | identity stays P01; mention cannot switch beneficiary |
| U25 | repeated normalization and parse | deterministic identical output and original evidence retained |
| U26 | Hindi irregular numerals (e.g., `untees`, `sattais`, `ek sau iktalis`) | correct contextual conversion for supported lexicon; unknown/ambiguous forms not guessed |
| U27 | `BP 130/90, aankhon ke aage dhundhla` | BP and symptom-combination flag if alias confidently present; otherwise review ambiguity |
| U28 | Read-back text for 130/90, 120/80, 7 months, 70/40, 250/150 | `एक सौ तीस बाय नब्बे`, `एक सौ बीस बाय अस्सी`, `सात महीने`, correct words at range bounds; helper output round-trips through the parser |

Test each supported alias in both scripts where supported, case and punctuation variants, token boundaries (e.g., unrelated word containing `TT`), multiple numbers and residual notes. Include property checks: parser never assigns patient ID; no `NaN`, out-of-range value accepted, or empty confirmation. Check negation in mixed-language clauses.

## 4. Integration and safety matrix

| ID | Scenario | Pass criterion |
|---|---|---|
| I01 | Select first and second Sunita | Unique patient IDs and distinct household/lane numbers visible; no shared draft fields |
| I02 | Deny consent and browser mic permission separately | No audio capture; manual/sample works |
| I03 | Confirm BP then edit to new BP | Old confirmation invalid; save blocked until new explicit confirmation |
| I04 | `haan`, `nahin`, `haan nahi`, silence and stale yes callback | Only unambiguous current yes advances |
| I05 | Two failed correction attempts | Manual control appears; unrelated confirmed values preserved |
| I06 | Finalize with missing months/follow-up | One question at a time; new value read back |
| I07 | Partial/final out of order, old session after reset | Only current final applies; no cross-patient mutation |
| I08 | TTS playback overlaps requested mic | Capture waits/stops synthesis; app speech cannot confirm itself |
| I09 | Save unconfirmed/invalid fields via UI and direct domain call | Both reject; no visit/outbox/claim mutation |
| I10 | Save double click or retry after reload | One visit, one outbox key, one claim count |
| I11 | Storage quota/corrupt snapshot | Clear error; no success or silent reset; existing data not overwritten |
| I12 | Offline saved visit, reload, online sync | Record durable, synced exactly once; pending ANM appears only after ack |
| I13 | Mock sync failure and retry | Failed record retained; retry succeeds without duplicate |
| I14 | Reload while syncing | Requeue interrupted item; idempotent upsert |
| I15 | Verify twice; verify wrong revision | One verification and count; wrong revision rejected |
| I16 | Flags sorted before normal pending, then oldest | Correct order; verified history separate; flags retained after verify |
| I17 | Month boundary (IST), multiple records across ANC-1 to ANC-4, working draft | Counts grouped by ANC stage from the due list; only current saved visits; draft excluded; amounts blank |
| I18 | Switch beneficiary mid-draft | Explicit resume/discard; no content carried into another patient |
| I19 | Reset while recording/syncing | Recognition stopped/aborted, timers cleared; old callbacks ignored; only seed state remains |
| I20 | Revoke consent | Stops capture, prevents new speech until permission; manual allowed |
| I21 | Deferred with offline app shell (FR-19) | Not run in MVP; demo makes no offline-launch claim |
| I22 | Optional symptoms unknown vs explicitly absent | Distinct values and display; no false “healthy” status |
| I23 | Deferred with revision history (FR-18) | Not run in MVP; saved records are read-only |
| I24 | SpeechRecognition undefined | Typed/sample completes a visit end-to-end |
| I25 | `not-allowed` permission error | No retry loop; typed/sample offered |
| I26 | Actual or simulated offline | No live STT; typed/sample works; no queued audio |
| I27 | Interim 130, final 113; or final empty | Only final parsed; empty final retains editable interim text but no extraction until explicit typed submit |
| I28 | Browser `end` after first pause while session active; second run returns rest of sentence | Session restarts; transcript is both segments in order, each once; parser sees the full sentence |
| I29 | Re-emitted result index, manual stop, `not-allowed`, repeated immediate failures | No duplicated segment; no restart after stop or permission error; restart cap and two-consecutive-failure stop prevent loops |
| I30 | `soundstart`/`speechstart`/`speechend`/`soundend` events | Sound-detected indicator toggles; no `getUserMedia` stream opened; wording does not imply volume |

## 5. Browser STT contract and privacy tests

- Feature detection for standard/prefixed API; unsupported or `hi-IN` unavailable → labeled typed/sample. Verify first mic tap after consent invokes permission; `not-allowed` → no retry loop. Exercise all TRD error codes with mocked events; vendor integration tested manually.
- Check interim/final mismatch, empty final, timeout, cancellation, session cleanup and no TTS/mic overlap. Only final parsed; interim text recoverable via explicit typed submission.
- Controlled restarts (I28–I29): on the physical Android Chrome device, speak the submitted sample with natural pauses and record whether the browser ended early, how many restarts occurred and whether the joined transcript is complete and unduplicated.
- Recognition stopped/aborted and any acquired mic tracks released after stop/cancel/error/navigation; timers and callbacks cleaned up. No Blob/audio in localStorage, IndexedDB, caches, console, files or telemetry. Consent explains browser vendor audio processing.
- Actual and simulated offline → typed/sample only; no audio queue. Missing Hindi TTS → visible prompts/taps.
- Live smoke: five synthetic utterances on physical Android Chrome covering canonical sample, Hindi numerals, correction, negation, dialect. Record actual vs expected transcript and extracted values; device-dependent, not an accuracy estimate.

## 6. End-to-end acceptance (required)

| ID | Procedure | Expected |
|---|---|---|
| E01 | Reset → first Sunita → submitted sample → hear `BP एक सौ तीस बाय नब्बे` → confirm BP/month/date → save | Exact expected record; 130/90, 7 months, swelling, IFA, follow-up 2026-12-04; ANM review flag with reason shown; no diagnosis; saved receipt |
| E02 | Offline simulation on → save another visit → reload → online → ANM verify → Claim | Queued then synced; exactly one record; pending then verified; count once, blank amount |
| E03 | `BP 150 by 100, sir dard` → fill missing fields → confirm → review | Both reasons visible; save blocked until all required confirmed |
| E04 | `BP 13 by 90` → failed retry → keypad 130/90 → confirm | Invalid value never saved; corrected value needs confirmation |
| E05 | Second Sunita → different content → save | Both records mapped to correct patient IDs |
| E06 | Block mic / simulate STT failure | Manual/sample end-to-end, clearly labeled mode |
| E07 | Actual network lost after app has loaded (no reload) | Typed/sample save works; voice shown unavailable; reconnect restores voice; truthful status. Offline reload deferred (FR-19) |
| E08 | Refresh during incomplete session | Working draft recoverable, mic off; no claim until confirmed save |
| E09 | Change confirmed value on review and attempt save | Block until reconfirmed; recompute flags |
| E10 | Reset data | Clear own visits/queue/consent, restore eight seed beneficiaries; no stale events |
| E11 | Launch without SpeechRecognition | Labeled sample and typed flow each complete E01 |

Run E01–E11 once per release candidate; run real browser STT smoke on actual device before presenting live integration. Test sample and live paths independently.

### Never-defer tests

Scope cuts may drop non-critical edge cases, but these must exist and pass in every release: patient identity (I01, I07, I18, U24, E05), incorrect numbers (U06, U08, U09, U17, E04), confirmation bypass (I03, I04, I09, E09), duplicate claims (I10, I12–I15, I17, E02) and data loss (I11, I13, I14, E08).

## 7. UI/device and accessibility checklist

- [ ] Android Chrome on a low-end physical phone or constrained representative device; 320, 360, 390, 430 px; no horizontal scroll or clipped Hindi.
- [ ] 18 px primary text, 56 px interactive targets, readable Devanagari, visible focus, text+icon statuses, contrast checked with actual colors.
- [ ] Screen reader announces meaningful state changes without continuously reading interim transcript; keyboard usable; focus moves to new question.
- [ ] First mic tap requests browser permission; denial handled without second automatic prompt.
- [ ] Mic state obvious; reduced motion; no giant animations or loading dead ends; sticky CTA not covered by keyboard/safe-area.
- [ ] Outdoor/noisy synthetic scenario, quiet room, background chatter (consenting test participants only), varied speakers, Hindi/Marwari/Mewari-inspired phrases. Note that alias tests do not prove dialect STT accuracy.
- [ ] Performance: measure parser p95 for >=100 fixture runs, local save duration, capture-to-final latency; record device and network. Proposed targets from TRD, not measured outcomes.

## 8. Evidence and release gate

Use report columns: ID, date, commit, device/browser, input mode, expected, actual, PASS/FAIL/BLOCKED, evidence path, severity, owner. Capture screenshots of duplicate Sunita cards, read-back, sound-detected indicator, missing field, invalid BP, flagged review, queued/synced status, ANM verify and monthly counts by ANC stage. Use only mock data and avoid logging personal information. Attach test command outputs and production build result. Suggested paths: `qa/results.md`, `qa/screenshots/`, `qa/browser-stt-smoke.md`.

Severity: S0 wrong patient, unconfirmed/invalid save, lost records, leaked audio or false clinical claim — release blocked. S1 broken core flow, duplicate claims, offline failure, nonfunctional fallback — release blocked. S2 noncritical polish/accessibility defects triaged with documented workaround; core accessibility failures are S1. All P0 requirements must pass; blocked browser STT smoke means live voice unverified; demo explicitly sample-only. No fabricated test numbers or claims of production readiness.

## 9. Proposed future ASHA/ANM study (not part of prototype QA)

Before recruitment, obtain applicable ethics/IRB and district permissions, privacy approval and clinician sign-off. Interview ASHAs/ANMs about duplicate entry, actual claim bottlenecks, required fields, urgent escalation and device access. Validate whether CHIP integration is practical. Do not expose patients to an unvalidated workflow.

Proposed crossover: about 20 ASHAs; two balanced sequences (paper→voice and voice→paper), matched visit types, training before measurement, 2–4 weeks total; record district/dialect strata and device conditions. If measuring week-four retention, ensure four-week follow-up even if crossover ends earlier. Obtain independent verified reference, not self-confirmation alone. Predefine comparable time windows and account for learning/order effects, missing data and case complexity. This small pilot is exploratory, not proof of population-wide effect.

| Metric | Definition | Proposed target |
|---|---|---|
| Time per record | start of documentation to complete verified-ready record, including corrections | >=33% reduction against paired paper baseline |
| Field error rate | incorrect fields / audited fields; separately numeric, identity, missing | no higher than paper; report by dialect and district |
| Claim correction/rejection | rejected or returned eligible claims / submitted claims | lower vs comparable historical period |
| Risk-review delay | verified timestamp of relevant reading to ANM review; do not delay existing care | shorter |
| Payment delay | visit to submission to ANM verification to block approval/payment | shorter, identify stage responsible |
| Adoption | ASHAs choosing voice at week 4 / enrolled eligible ASHAs, report attrition | >=70% |

Report paired differences and uncertainty, sample sizes, missing data and adverse events. Stop if voice increases errors, any serious identity/clinical documentation incident occurs, or protocol/consent breached. Claim delays may originate after ASHA submission; do not attribute all gains to app. Never report proposed targets as results.

## 10. Decisions and limitations

Testing toolchain, fixed clock, test ranges and severity definitions are proposed. No codebase, device or study data were supplied; nothing in this plan has been executed. See TRD for browser STT references and clinical caveats.
