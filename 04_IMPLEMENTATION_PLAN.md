# ASHA Sathi — Implementation Plan

**Version:** 1.2 | **Approach:** Incremental, correctness-first | **Status:** Proposed plan

Use [technical requirements](01_TECHNICAL_REQUIREMENTS.md) as the contract, [app flow](02_APP_FLOW.md) for states, [design plan](05_DESIGN_PLAN.md) for UI and [testing guide](03_TESTING_GUIDE.md) for gates. No existing codebase or team size/deadline supplied; phases are dependency-based rather than invented fixed delivery dates. Each phase must leave the app runnable. Do not build unrelated features or redesign approved scope mid-phase.

## 1. Engineering decisions

- Modular React/TypeScript/Tailwind static SPA deployable on HTTPS. Browser Web Speech API only; no vendor SDK, backend, token service or secrets. The submitted Wispr Flow API path could not be used for this build, so the browser fallback became the main path (see TRD decision log). Use current project setup if it already exists; document deviations.
- One shared domain model and deterministic state machine. UI cannot bypass validators, and sample path cannot bypass real processing logic.
- Implement end-to-end synthetic flow before depending on external STT. Check target Android Chrome capability early; integrate through browser STT adapter.
- LocalStorage single snapshot, local queue and mock remote for MVP. No offline app shell (deferred), real backend sync, real patient data or actual government claim.
- Use real browser STT only where supported and online; visible input mode. No audio storage or fake live transcript. No separate clinical AI model.

## 2. Delivery sequence

```mermaid
flowchart LR
  P0[0 Contracts and spike] --> P1[1 Foundation and due list]
  P1 --> P2[2 Domain engine]
  P2 --> P3[3 Guided capture flow]
  P3 --> P4[4 Browser voice integration]
  P3 --> P5[5 Persistence and sync]
  P5 --> P6[6 ANM and claims]
  P4 --> P7[7 Resilience and UI]
  P6 --> P7
  P7 --> P8[8 Release audit and demo]
```

Indicative effort allocation (relative, not elapsed time): setup 5%, foundation 10%, domain 20%, guided workflow 15%, browser voice integration 15%, persistence 10%, ANM/claims 10%, resilience/design 10%, release 5%. Adjust after device capability check. If time is constrained, cut P1 enhancements, never confirmation, identity, validation, fallback or queue integrity.

### MVP scope

| Keep in MVP | Deferred |
|---|---|
| Beneficiary selection (ANC-1 to ANC-4 from due list) | Multi-tab detection |
| Live browser speech recognition with controlled restarts | Offline app shell / PWA features |
| Deterministic parser | Record revision history and ANM correction (FR-18) |
| Number read-back (Hindi number words) and corrections | Storage schema migration |
| Missing-field questions | Exhaustive non-critical edge-case tests |
| Hard save gate | Production integrations (CHIP, Bhashini) |
| Risk flagging | Advanced analytics |
| Local persistence and sync simulation | |
| ANM verification | |
| Monthly claims by ANC stage | |

Tests covering patient identity, incorrect numbers, confirmation bypass, duplicate claims and data loss are never deferred (testing guide, "Never-defer tests"). Deferring the offline app shell means the demo must not claim the app launches or reloads without connectivity.

## 3. Phase specifications

### Phase 0 — Contracts, repository and browser feasibility

**Goal:** Establish interfaces and remove integration uncertainty before large implementation.

Tasks:
- Inspect repository, existing package manager, scripts, style and environment; preserve useful code. If empty, initialize Vite React TypeScript, Tailwind and testing tooling. Set strict type checking and linting.
- Establish domain types, field statuses, visit revision, outbox, speech event interfaces and fake browser STT adapter. Confirm all cross-document decisions with team; note any changes.
- Create mock fixture plan. Pin dependency lockfile. Define commands for dev, build, lint, test and e2e.
- Confirm Android Chrome SpeechRecognition with hi-IN and mic on HTTPS/localhost; record result. Check Hindi TTS. Check whether recognition ends at the first pause on Android Chrome (informs controlled restarts). Confirm ANC-only with ANC-1 to ANC-4 stages, hard save gate, OR-threshold (130/90 flags), submitted sample 130/90 (flagged) plus 120/80 normal test. Use a sound-detected indicator from recognition events instead of a volume bar, to avoid competing mic streams.

Gate: runnable shell, test runner, agreed contracts, browser capability and permission result recorded. Live spike can be blocked without blocking sample implementation; no claim of live working integration.

### Phase 1 — App foundation, design system and due list

**Dependencies:** Phase 0 contracts.

Tasks: implement mobile app shell, typography/colors/touch targets, Hindi copy dictionary, settings, ASHA/ANM demo role switch scaffolding. Seed eight ANC beneficiaries covering all four ANC stages, duplicate Sunita names, distinct household/lane numbers, fixed IDs and relative due dates. Identity selection creates unique working visit ID; no recording on select. Draft switch guard and empty states. Build reusable patient header, field card, status chip, primary button and alert component.

Gate: FR-01/02 and layout part of NFR-01; due list selection test, duplicate IDs distinct, no overflow 320–430 px. No raw audio/network needed.

### Phase 2 — Deterministic record engine

**Dependencies:** Phase 0 types and fixture agreement.

Tasks: normalize Unicode/digits, alias lexicon, Hindi numbers and contextual extraction; preserve evidence and notes. Parse BP/months/follow-up, optional symptoms/medicine, explicit negation, ambiguity. Inject date clock, implement ranges and semantic validity, confirmation versions, save gate, demo risk rules with OR threshold, Hindi number-to-words helper for read-back, pure claim selectors grouped by ANC stage. Create unit fixtures before UI coupling; no probabilistic clinical output.

Gate: U01–U28 relevant unit cases pass, unknowns preserved, no invented fields, 130/90 flagged, 120/80 not flagged, read-back words correct, invalid BP 13/90 rejected, any edit invalidates confirmation. Test direct save guard. FR-06/07/08/10/11 domain portion complete.

### Phase 3 — Guided visit workflow with sample/manual input

**Dependencies:** Phase 1 and 2.

Tasks: implement reducer/state controller, consent screen, capture screen with typed and sample adapters, review field cards, number read-back UI and explicit yes/no, one missing field at a time, correction/retry counters, large keypad/date control, final confirmation and save gate (temporary repository interface until phase 5). TTS adapter with Hindi fallback, keyboard navigation, stale session guards. Sample must exercise exact same parser and validation as real STT. Do not use hardcoded sample results.

Gate: E01/E03/E04 through review using sample or typed input; invalid/unconfirmed cannot save even via domain; optional unknown states distinct. Phase ends with functional demo without external credentials. FR-03/07–10 complete except live voice portions.

### Phase 4 — Browser voice integration

**Dependencies:** Phase 3 and browser capability check (or recorded blocker).

Tasks: implement standard/prefixed SpeechRecognition wrapper with `lang='hi-IN'`, `interimResults=true`, `continuous=false`, `maxAlternatives=1`; session stops on tap, three seconds after the last result or 60s max; 8s no-speech timeout. Controlled restarts per TRD §5: restart on browser `end` only while the session is active, append each final segment once, no restart after manual stop/cancel or permission-type errors, restart cap and consecutive-failure stop. Sound-detected indicator from `soundstart`/`soundend`/`speechstart`/`speechend`. Handle error codes defined in TRD, permission denial without retry loop, stale callbacks and timer cleanup. Parse final results only; empty final preserves editable interim text for explicit typed submission. Hindi speech synthesis with visible fallback; mutual exclusion of TTS/mic. No audio persistence, no volume meter or fake transcript. Unsupported/offline/error twice → labeled sample/typed/keypad.

Gate: FR-04/05 and voice parts FR-08/09; I24–I30, E11, browser contract and actual Android Chrome smoke (including a paused sentence) or explicitly recorded sample-only limitation. Confirm cleanup and truthful mode labels.

### Phase 5 — Local persistence, offline and synchronization

**Dependencies:** Phase 3 save contract.

Tasks: versioned localStorage repository, schema version check (unknown version → recovery/reset message; migration deferred), atomic logical snapshot/outbox write, draft recovery, storage error handling, idempotent save, reset. Implement simulated remote adapter and outbox runner, status transitions, failure/retry, restart recovery, actual network indicator separate from simulation. No service worker in MVP (offline app shell deferred). Ensure reset cancels in-flight callbacks.

Gate: I09–I14, I19 and E02/E07/E08/E10; reload retains draft and saved record, duplicate sync cannot duplicate counts. FR-12/13/16/17 complete.

### Phase 6 — ANM dashboard and monthly claims

**Dependencies:** Phase 5.

Tasks: review queue sourced exclusively from mock synced store, flagged-first sorting, detail with evidence and reason, verify with timestamp, idempotent update. Claim selector grouped by ANC stage (ANC-1 to ANC-4) and month, queued/pending/verified breakdown, blank amounts and clear draft label. History filter/status. Saved records are read-only; correction with revision history is deferred.

Gate: FR-14/15, I15–I17, E02/E05; count once and only verified claim-ready; offline records absent from ANM view; no real payment or care claim.

### Phase 7 — Resilience, accessibility and visual polish

**Dependencies:** Phases 4–6 (document any live browser STT blocker).

Tasks: low-end Android test, narrow screen/keyboard/safe-area fixes, visual state and contrast review, local assets, Devanagari rendering, focus/ARIA, error recovery. Verify actual vs simulated mode indicators; test interrupted recording, paused speech and restarts, mic denied, noisy speech, unknown aliases, no TTS, stale events and storage failure (multi-tab warning deferred). Measure parser and save performance, tune bounds with evidence. Keep palette consistent and voice interactions primary; no feature creep.

Gate: NFR-01–07, manual device/accessibility checklist, S0/S1 issues resolved or release marked blocked. No fake latency, fake confidence or unsupported dialect claims.

### Phase 8 — Final release audit and demo

**Dependencies:** Phase 7.

Tasks: run full automated suite once on release candidate, clean build/lint/typecheck, live browser STT smoke on physical Android Chrome, all E2E acceptance paths, clean install from README, verify no audio tracked, document actual mode and limitations. Prepare repeatable demo reset and sample, screenshots and QA report. Update README mapping FR IDs to implemented features and test evidence. Record what is still blocked rather than adding superficial features.

Gate: all mandatory flows pass with evidence; live browser STT must be demonstrated on target Android Chrome to claim live voice. If unavailable, label demo sample-only and state this aloud. No claim of real offline speech, offline app launch, CHIP integration or clinical validity; describe Bhashini-compatible on-device recognition only as a planned production capability. No release with unresolved S0/S1 bugs.

## 4. Work split (optional, not assumed)

| Stream | Ownership | Interfaces |
|---|---|---|
| Domain/QA | Parser, validators, rules, fixtures, selectors | Field/Visit types, test cases |
| Voice/infrastructure | Browser STT adapters, audio lifecycle, repository, sync | SpeechProvider and repository interfaces |
| UI/product | App flow, screens, accessibility, visual system, demo | Session controller and domain actions |

For one developer, follow phases sequentially except early device capability check. For multiple developers, agree types first and assign modules; coordinate shared app wiring and schema changes. Domain and UI may develop against typed mocks, but merge into one working build and run relevant integration tests. Do not prescribe separate Git worktrees.

## 5. Requirement traceability

| Requirement group | Phase | Evidence |
|---|---|---|
| FR-01/02 | 1 | I01, E05 |
| FR-03–05 | 3/4 | I02, I08, E06, E11, I24–I27, browser STT smoke |
| FR-06–11 | 2/3/4 | U01–U27, I03–I09, E01/E03/E04/E09 |
| FR-12/13/16/17 | 5 | I10–I14, I18–I21, E02/E07/E08/E10 |
| FR-14/15 | 6 | I15–I17, E02 |
| FR-18/19 | deferred | not in MVP (I21, I23 deferred) |
| NFR-01–08 | 1/4/5/7/8 | device checklist, performance, privacy, clean build and README |

## 6. Risk register and scope protection

| Risk | Mitigation | Decision gate |
|---|---|---|
| Browser lacks SpeechRecognition / hi-IN | Labeled sample/manual | No live voice claim |
| Browser vendor processes audio remotely | Honest consent, no audio persistence | No on-device claim |
| Interim/final mismatch | Parse final only; editable interim requires explicit typed submission | I27 |
| Competing mic streams for sound meter | Sound-detected indicator from recognition events, no volume bar | I30 |
| Recognition ends at first pause on Android | Controlled restarts with de-duplicated segments and loop guards | I28–I29, device smoke |
| Browser STT not offline or Hindi absent | Actual capability detection; manual fallback | No claim of offline speech |
| Misheard number or wrong identity | Patient selection, read-back, revalidation | Zero S0 in safety suite |
| Browser STT auto-edits | Preserve returned text/evidence; confirm all numeric fields | Compare on synthetic live tests |
| Low-end phone freezes | Minimal assets, bounded audio/session, cache, small state | Device test |
| Claims duplicate or disappear | Stable IDs, atomic snapshots, idempotent outbox and derived counts | E02/I10–I17 |
| False clinical certainty | Demo rules, reason-only flags, approved workflow later | No diagnosis or triage substitute |
| Prototype scope creep | ANC only; defer real APIs, rates, multi-role auth | P0 before P1 |

## 7. Definition of done

A reproducible clean build with eight synthetic beneficiaries, confirmed voice/sample/manual visit flow, deterministic extraction, missing-field recovery, validated numeric input with Hindi read-back, review flags, durable local records, honest simulated offline sync, ANM verification, derived claims and reset. All test evidence recorded. Browser STT verified on at least one real Android Chrome device or demo explicitly labeled sample-only. Documentation and live integration limitations explicitly stated. This is a prototype release gate, not a healthcare deployment approval.

## 8. Decisions and dependencies

Proposed tooling, phase order, relative effort and optional role split are planning choices, not commitments from the user. Actual repository, deadline, team availability and target device are unknown. Production roadmap requires validated offline STT, authorized CHIP integration, clinical governance and data protection; not scheduled into this prototype.
