# ASHA Sathi — Technical Requirements Document

**Version:** 1.2 | **Status:** Proposed implementation baseline | **Scope:** Hackathon prototype, synthetic data only

## 1. Purpose and scope

ASHA Sathi transforms a selected beneficiary's spoken antenatal visit summary into a structured, explicitly confirmed visit record, queues it locally, exposes it for simulated ANM review and aggregates monthly draft claim counts. It is a documentation module, not a diagnostic system or a replacement for existing government health platforms. The submitted idea is the source of product requirements; this specification resolves implementation ambiguities explicitly.

### Users and outcomes

- **ASHA:** Hindi-first interface, natural code-switched dictation, fewer typing interactions, recovery from noise and connectivity loss.
- **ANM:** Review structured, synced visits, with protocol review flags first; verify an exact record revision.
- **Health platform integrator (future):** Reusable voice-to-record module with stable schemas and configurable validation rules.

### Boundaries

| Hackathon MVP | Future / not represented as implemented |
|---|---|
| React + TypeScript + Tailwind, mobile web, eight mock beneficiaries, no login | Authenticated production roles, real patient records |
| Browser Web Speech API (`hi-IN`); deterministic sample and typed/keypad modes. Static build, no backend, no secrets. | On-device speech recognition using Bhashini-compatible models (planned production capability, not yet tested) and dialect coverage. |
| LocalStorage, simulated synchronization and ANM review on same device | Cached offline app shell, encrypted production storage, real multi-device sync and Rajasthan CHIP integration |
| Antenatal record schema with ANC-1 to ANC-4 stages, demo risk rules, monthly counts | Other visit-type clinical schemas, approved incentive rates and government submission |

Speech recognition runs through the browser and may send audio to the browser vendor’s service; it usually needs a network connection. The app never stores audio. On-device STT is future work, not in this build.

### Prototype vs planned production

Pitch, demo narration and documentation must use this distinction and must not present a planned capability as built.

| Topic | This prototype | Planned production capability (not guaranteed) |
|---|---|---|
| Speech recognition | Browser Web Speech API; audio may be processed by the browser vendor | On-device recognition using Bhashini-compatible models, subject to device and accuracy testing |
| Offline | Records save locally and sync later (simulated); live voice needs a connection; typed/sample work without one | Offline voice capture, if on-device models prove workable on target phones |
| Audio | Never stored by the app | Never stored; no raw audio upload |
| App launch | Requires connectivity to load; no offline launch claim | Installable app shell that launches offline |

No real medical data, clinical decision-making, external notifications, payment calculation, diagnosis, treatment or referral automation in this build. An ANM review queue is not an emergency response mechanism. Existing referral procedures remain independent of the application.

## 2. Functional requirements

Priority P0 = mandatory release gate; P1 = polish after correctness.

| ID | Priority | Requirement / measurable acceptance |
|---|---|---|
| FR-01 | P0 | Seed exactly eight synthetic due-list beneficiaries; cards show name, husband's name, distinct household/lane number with icon, ANC stage (ANC-1 to ANC-4) and due date. The ANC stage comes from the due list only, never from speech or pregnancy duration. Two Sunita records have distinct immutable IDs and different husbands. |
| FR-02 | P0 | Select beneficiary by ID before capture; show persistent identity header; speech cannot assign or switch patient. Explicitly confirm selection visually before final save. |
| FR-03 | P0 | First-use consent clearly explains browser speech vendor processing and no app-side audio retention. Consent and browser permission are distinct; denial allows manual entry and sample. |
| FR-04 | P0 | One large mic button; active recording indicator plus a sound-detected indicator driven by recognition `soundstart`/`soundend`/`speechstart`/`speechend` events (shows detected sound, not volume). Stop on tap, three seconds of silence after the last result, or 60 s maximum; browser end events trigger a controlled restart while the session is active. Show interim transcript only when emitted by browser. |
| FR-05 | P0 | Browser Web Speech API (`hi-IN`) STT as the only live path, subject to consent and actual connectivity. Always expose labeled typed/sample and keypad entry. |
| FR-06 | P0 | Deterministic extraction of months pregnant, BP, symptoms, medicines explicitly reported as given, follow-up date and notes; support Hindi, Roman Hindi, Devanagari digits and listed dialect variants. |
| FR-07 | P0 | Field state is visible: missing, invalid, ambiguous, needs confirmation or confirmed. Do not infer unknown clinical values or silently discard unparsed words. |
| FR-08 | P0 | Speak back BP pair, gestational months and resolved follow-up date in Hindi number words (e.g. 130/90 → `एक सौ तीस बाय नब्बे`) generated by a deterministic number-to-words helper; show the same text on screen. Accept explicit spoken yes/no or tap. Bind confirmation to exact value and session. Editing resets affected confirmation. |
| FR-09 | P0 | Ask one missing or invalid field at a time, only in relevant context. Two failed attempts lead to manual control; rejected numbers get one voice correction attempt before keypad. |
| FR-10 | P0 | Enforce demo input ranges and cross-field validity. Show explicit error; no rounding, clamping, swapping or defaulting. Save remains blocked until requirements and confirmations pass. |
| FR-11 | P0 | Evaluate versioned, configurable review rules; show every matching reason, without diagnosis. Flagged records may be saved after confirmation. |
| FR-12 | P0 | Atomic logical save to local storage, durable after reload, one record per draft ID/revision. Speak success only after storage succeeds. |
| FR-13 | P0 | Offline toggle queues saved records; simulated sync on online transition is idempotent, retryable and visibly distinguished from actual network status. |
| FR-14 | P0 | ANM view shows only simulated-synced records, flags first, then oldest pending first; verify the visit (MVP records have a single revision); verification is idempotent and timestamps persisted. |
| FR-15 | P0 | Monthly claim groups saved visits by ANC stage (ANC-1 to ANC-4) and shows local queued, synced pending and verified counts separately. Only verified counts are claim-ready; amounts remain blank. |
| FR-16 | P0 | Reset demo data clears app-owned state, cancels active voice session and restores seed; confirm before destructive action. |
| FR-17 | P0 | Resume interrupted draft without claiming it was a completed visit; abandon explicitly; do not duplicate claims or retain previous patient's content when starting another draft. |
| FR-18 | P1 | Allow ANM to request correction with reason; return corrected revision for ASHA reconfirmation and ANM reverification. If omitted, verified records are immutable in MVP. |
| FR-19 | Deferred | Cached offline app shell, installable PWA manifest and anonymous synthetic performance counters. Until built, do not claim the app can launch or reload without connectivity. |

## 3. Architecture

Use a modular static React SPA with no backend, vendor SDK or secrets. Domain logic must not depend on React or browser speech APIs. A persistent mock remote store represents the supervisor-facing system; it is not a real server. Keep all production integration behind interfaces.

```mermaid
flowchart TD
  UI[ASHA and ANM React screens] --> FSM[Visit session controller]
  FSM --> STT[Browser STT adapter]
  STT --> B[Browser Web Speech API]
  STT --> M[Sample or typed input]
  FSM --> P[Normalizer and deterministic parser]
  P --> V[Validators and confirmation engine]
  V --> R[Versioned review rules]
  FSM --> S[Local repository]
  R --> FSM
  S --> Q[Outbox sync simulator]
  Q --> A[Mock ANM repository]
  S --> C[Claim projection]
  A --> C
  FSM --> VO[Hindi speech synthesis adapter]
```

### Suggested repository structure

```text
src/
  app/                 # routes, providers, shell
  domain/              # types, parser, normalization, validation, rules, claims
  features/
    due-list/
    capture/
    visit-review/
    history/
    claims/
    anm/
  services/
    speech/            # browser.ts, sample.ts, synthesis.ts, vad.ts (event/timer heuristic only)
    persistence/       # repository, schema version check (migration deferred)
    sync/              # outbox and mock remote adapter
  fixtures/            # fictional data, transcript cases, fixed clock
  components/          # accessible UI primitives
  i18n/                # Hindi and English copy
  styles/
public/                # local assets (service worker/manifest deferred)
tests/                 # unit, integration, E2E, browser STT contract
```

Recommended tooling: Vite, TypeScript strict mode, Tailwind, Vitest, React Testing Library, Playwright; Node LTS. Use the existing repository/toolchain if already initialized. Avoid new framework layers unless justified.

## 4. Domain contract

```ts
type FieldState = 'missing' | 'invalid' | 'ambiguous' | 'needs_confirmation' | 'confirmed';
type Source = 'browser' | 'sample' | 'typed' | 'keypad';
type Field<T> = {
  value: T | null; state: FieldState; source: Source | null;
  evidence: string[]; version: number; confirmedVersion: number | null;
  confirmedAt: string | null;
};
type AncStage = 1 | 2 | 3 | 4; // assigned by the due list, never parsed from speech
type Beneficiary = {
  id: string; name: string; husbandName: string; householdLabel: string; visitType: 'ANC';
  ancStage: AncStage;
  dueDate: string; // YYYY-MM-DD, Asia/Kolkata
};
type Visit = {
  id: string; revision: number; // always 1 in MVP; revision history deferred with FR-18
  beneficiaryId: string; visitType: 'ANC'; ancStage: AncStage; // copied from beneficiary at draft creation
  visitDate: string; createdAt: string; savedAt: string | null;
  monthsPregnant: Field<number>;
  bp: Field<{ systolic: number; diastolic: number }>;
  followUpDate: Field<string>;
  symptoms: Field<string[]>; medicinesGiven: Field<string[]>;
  notes: string; transcript: string;
  flags: ReviewFlag[]; ruleVersion: string;
  status: 'working' | 'saved';
  syncStatus: 'not_queued' | 'queued' | 'syncing' | 'synced' | 'failed';
  verificationStatus: 'not_submitted' | 'pending' | 'verified';
  syncedAt: string | null; verifiedAt: string | null;
  verifiedRevision: number | null;
};
type ReviewFlag = { code: string; reason: string; evidence: string[] };
type OutboxItem = { visitId: string; revision: number; attempts: number; lastError: string | null };
```

Optional symptoms and medicines remain null when not mentioned; an explicitly reported absence is represented by an empty array with evidence, not by guessing. Notes preserve residual source text, including ambiguity and negation; never use raw notes as an automatic clinical decision. Persist dates as ISO date-only for local calendar values, timestamps as UTC ISO instants. Inject clock and timezone for tests. Keep transcript text only for mock audit/review; never store audio.

**Contract extension (Phase 2 corrections, v1.2.1).** A single `string[]` cannot hold independent positive and negative facts (`Bleeding nahi hai, lekin soojan hai`), so optional fields carry `findings?: ReportedFinding[]`, one per concept: `{ concept, status, context, evidence }` with status `present` (reported now; for medicines, administered), `absent` (explicitly denied / not administered), `ambiguous` (question, uncertainty, history, contradiction, `IFA ya TT`), `not_reported` (conditional, instruction, discussion, planned: never a finding) or `unresolved` (ambiguous, then explicitly acknowledged as unknown). `value` remains the list of present concepts, so existing semantics hold: `null` = nothing current established, `[]` with evidence = only absences. Review rules consume `present` findings only. An ambiguous finding blocks save until it is clarified or acknowledged as unresolved; an unresolved finding never becomes an affirmative fact. Parse results are also bound to a `ParseOrigin` (draft, beneficiary, session, request; plus field and field version for targeted corrections) captured when the request starts, and are rejected without mutation on any mismatch.

Seed IDs `P01`–`P08`, two Sunita beneficiaries `P01` and `P05` (e.g., husbands Ramesh and Mahesh; household numbers 12 and 27); vary due dates and spread ANC stages so all four (ANC-1 to ANC-4) appear, following national guidance of at least four antenatal check-ups. ANC only is an explicit scope decision; claim aggregation groups by ANC stage now and supports other visit types when more schemas are approved.

## 5. Voice implementation

### Speech adapter interface

```ts
interface SpeechProvider {
  start(options: { sessionId: string; language: string }, emit: (event: SpeechEvent) => void): Promise<void>;
  stop(): Promise<void>; // stop recognition and await final event with bounded timeout
  cancel(): void;       // dispose without applying late results
}
type SpeechEvent = { sessionId: string } & (
  { type: 'partial' | 'final'; text: string } |
  { type: 'error'; code: string; recoverable: boolean }
);
```

### Browser STT adapter

- Feature-detect `window.SpeechRecognition || window.webkitSpeechRecognition`; if absent, expose labeled sample and typed modes.
- Set `lang='hi-IN'`, `interimResults=true`, `continuous=false`, `maxAlternatives=1`. Start only after consent and explicit mic tap. Max utterance 60s; no-speech timeout 8s. No commit API. Clear all timers on end/cancel/error.
- **Controlled restarts.** On Android Chrome, recognition with `continuous=false` often ends at the first pause, so a single recognition run cannot cover a summary spoken with pauses. The recording session therefore spans several recognition runs: on browser `end`, restart only if the session is still active (not stopped by tap, silence timer, max duration, cancel or navigation) and the last error was not `not-allowed`, `audio-capture`, `service-not-allowed` or `language-not-supported`. The session stops on tap, three seconds after the last result or speech event, or at 60 seconds. Append each run's final segment once, keyed by run number and result index so re-emitted results are not duplicated. Cap restarts per session (e.g. 10) and stop with a recoverable error after two consecutive immediate failures, so no restart loop is possible. Behavior varies by browser and must be checked on the target Android Chrome device.
- **Sound-detected indicator.** Drive a simple state (`आवाज़ आ रही है` / `आवाज़ नहीं आ रही`) from recognition `soundstart`, `soundend`, `speechstart` and `speechend` events. It shows that sound was detected, not its volume, and opens no second microphone stream.
- Handle `not-allowed` → typed/sample, no permission retry loop; `audio-capture` → typed/sample; `no-speech` → one retry then manual; `network` → retry or manual; `language-not-supported` / `service-not-allowed` → manual/sample; `aborted` → ignore expected cancel, otherwise recoverable error. After two failures expose manual entry. Guard all callbacks by session ID.
- Interim results may be sparse. Show only actual received text. Parse final results only; if final absent, retain interim text in an editable typed box, but do not parse until explicit typed submission. Never carry superseded interim values into fields.
- No volume-measuring level bar: a `getUserMedia` meter would open a second microphone stream that can conflict with recognition on Android. Use recording state, elapsed time and the sound-detected indicator; `vad.ts` is an event/timer helper, not audio-level VAD. No vocabulary/phrase hints dependency (the browser API offers no dependable equivalent); compensate through parser aliases. Browser recognition may use remote vendor processing; no on-device claim.
- Stop/abort recognition, detach callbacks and release any acquired resources on stop/cancel/error/navigation. Keep mic and `speechSynthesis` mutually exclusive. Never persist audio or transmit patient context from the app.

### Fallback and offline

Browser STT is the primary and only live path. If unsupported, permission-denied, actually offline, simulated offline, or erroring twice, route to labeled sample or typed/keypad. Retain existing finalized text and draft; no raw audio queue. `speechSynthesis` selects Hindi voice if available, otherwise show exact text and allow taps. Sample is clearly labeled and passes through the same parser and confirmation flow. Browser connectivity and Hindi availability must be checked on target device; offline speech is not an MVP feature.

## 6. Parsing, validation and confirmation

Pipeline: normalize Unicode/digits → tokenize with original evidence spans → recognize field anchors and aliases → parse contextual numbers/date → detect contradictory values and negation → validate → emit structured candidates and residual notes.

| Field | Input contract | Validity / confirmation |
|---|---|---|
| Pregnancy months | `saat mahine`, `7 mahino`, `सात महीने` | integer 1–10 (prototype plausibility, not clinical assessment); confirm spoken value |
| BP | `BP 130 by 90`, `बीपी १३०/९०`, `ek sau tees upar nabbe` | systolic 70–250, diastolic 40–150 inclusive, systolic > diastolic; pair confirmed together |
| Follow-up | `ek hafte baad`, `7 din baad`, explicit unambiguous date | resolve relative to visit date in IST; same day or future, confirm exact calendar date; ambiguity requires clarification |
| Symptoms | `soojan/sujan/सूजन`, `bukhaar/tav`, `sir dard/matho dukhe`, bleeding and blurred vision aliases | distinguish explicit present, absent, unknown/ambiguous; review candidates |
| Medicine | `IFA de diya`, `TT diya` | only record explicitly reported administration; mere mention or planned action is not administration |
| Notes | remaining words and original evidence | preserve text; do not guess meaning |

For read-back, a deterministic number-to-Hindi-words helper (the inverse of the parser lexicon, covering 0–250) produces the spoken and displayed text, e.g. `एक सौ तीस बाय नब्बे`; do not rely on the TTS voice to pronounce digits. Use deterministic Hindi number lexicon (0–100 including irregular forms; hundreds composition through BP bounds), Devanagari transliteration/alias tables, token-boundary matching, and anchor-aware number parsing. Do not extract age or dosage as BP. Multiple competing readings: require targeted disambiguation, never choose latest unless explicit correction is supported and still confirmed. Explicit negation (e.g., `bleeding nahi hai`) must not trigger affirmative symptom flag. Complex negation or uncertainty requires manual review. Do not infer missing gestation from existing patient data.

Confirmation order: BP → months → follow-up among present values; then one missing/invalid field at a time in same priority and confirm each new value. Review optional fields as part of final explicit save. Any extra numbers in notes/optional facts require explicit acknowledgment or remain clearly marked unstructured; do not silently promote them to confirmed facts. Patient ID confirmation is visual because identity is selected, not dictated. Yes/no utterances only accepted in current prompt context with an unambiguous response and matching session/version. Silence, `haan nahi`, late events, unrelated speech and low confidence never imply yes.

Rejected number: invalidate previous confirmation, repeat targeted prompt once; if still invalid/rejected/unavailable, keypad (date picker/text for dates). At any stage two failed attempts expose manual form. Manual edits use same validation and confirmation controls, not bypasses.

## 7. Demo protocol review engine

Rules are for synthetic demonstration only; configuration `demo-anc-v1`, not approved Rajasthan clinical protocol. Evaluate confirmed values at save, recompute after edits; provisional reasons may be previewed before confirmation but must be labeled.

| Rule | Condition | Reason displayed |
|---|---|---|
| BP_REVIEW | systolic >= 140 OR diastolic >= 90 | BP threshold reached |
| BLEEDING_REVIEW | explicitly present bleeding | Bleeding reported |
| BP_WITH_SYMPTOMS | BP_REVIEW and confirmed/present headache or blurred vision | Elevated BP with reported symptom |

The submitted phrase “140 over 90 or higher” is interpreted as OR to avoid missing isolated elevations; 130/90 therefore flags. The submitted demo sample (130/90) is kept and shows the BP_REVIEW flag; 120/80 is an additional normal-reading test case. A flag is not a diagnosis. Input-range rejection is a data quality check, not a statement that a reading outside range cannot occur; copy asks to recheck and follow existing procedures if concerned. No rule automatically diagnoses, prescribes, escalates to a real person or clears a patient. Missing/unknown symptoms do not imply absence of risk. All visits require ANM verification. Production thresholds, warning language, urgency and care workflow require local clinical approval; do not use the demo in care.

## 8. Persistence, sync and claims

- Versioned localStorage snapshot (e.g. `asha-sathi:v1`) includes beneficiaries, current working draft, saved visits, outbox, mock remote records, consent and settings. Use one repository write per logical transaction to avoid partial saves. Catch quota/parse errors; do not report save success. Never silently overwrite corrupt data; surface recovery/reset. On an unknown schema version, show the recovery/reset message rather than migrating (migration deferred). Prototype assumes a single active tab; multi-tab detection is deferred.
- Offline toggle is simulation, separate from `navigator.onLine`/actual browser STT availability. Service-worker caching of the app shell is deferred (FR-19); the app needs connectivity to load and the demo must not claim offline launch or reload.
- On valid final save: snapshot visit and enqueue `(visitId, revision)` together, set saved/queued, clear working state. If already saved, return same record; duplicate taps cannot create new IDs. Sync adapter upserts by key and acknowledges before marking synced. Restart in-flight items as queued after reload. Failed sync retains data, exposes retry; no unbounded retry loop. Simulated remote data is never a real external submission.
- ANM Verify uses exact synced revision, stores timestamp, no clinical approval claim. Pending and verified remain separate from flags. If corrections are implemented, create a new revision, reset verification and upsert; verified historical revision must not count twice. MVP otherwise locks saved fields.
- Claim period based on visitDate in IST; counts grouped by ANC stage and derived from unique current saved visits, not stored counters. Show recorded = queued/failed/syncing + synced pending + verified. Claim-ready = verified; no monetary calculation or submission, no payment status without actual integration. Previous months excluded from current month; repeat sync/verify cannot change counts incorrectly.

## 9. Non-functional requirements and release checks

| ID | Requirement / proposed target |
|---|---|
| NFR-01 | 320–430 px mobile widths, no horizontal overflow; primary body/labels >=18 CSS px, touch targets >=56 px; Hindi primary, small English subtitles >=14 px. |
| NFR-02 | WCAG 2.2 AA-oriented contrast and keyboard navigation, meaningful accessible names, focus management, reduced motion, status conveyed by text/icon not color alone. |
| NFR-03 | On target low-end Android, parser p95 <100 ms for <=1,000-character synthetic transcripts; local save visible within 300 ms where storage available; measure, do not claim before test. |
| NFR-04 | No persistent audio; HTTPS/localhost for mic. Synthetic data only; localStorage not suitable for real health records. |
| NFR-05 | No unconfirmed/invalid required fields saved; no false identity association or duplicate counts in test suite. |
| NFR-06 | Deterministic sample and typed flow work without any speech service. Offline launch/reload is not claimed (deferred). Browser STT, including controlled restarts, must be exercised on a real target Android device to claim it works; otherwise label demo sample-only. |
| NFR-07 | No external font dependence for core Hindi rendering; system fallback; minimal dependencies and clear error/retry states. |
| NFR-08 | README documents setup, actual browser capabilities, demo limitations and test commands; no speech environment configuration. |

## 10. Production readiness and pilot

Before real use: district permission and applicable ethics/IRB approval; ASHA/ANM interviews; verified CHIP interfaces, official record schemas and incentive policy; data protection/security review, patient consent, browser speech vendor terms and retention; on-device STT evaluation, identity/auth, encrypted storage, actual sync and audit logs, clinical rule sign-off, validated local-language models and device performance. On-device recognition using Bhashini-compatible models is a planned production capability, not a guaranteed one; make no offline-voice claim until it is tested on target devices. Plan 20 ASHAs, 2–4 week crossover with matched visit complexity; compare time, field errors, claim corrections, risk-review delay, payment delay by stage and continued week-four use. Proposed targets: >=33% time reduction, errors no higher than paper, fewer rejections, shorter payment delay and >=70% week-four adoption. Stop if voice worsens errors. See testing guide for study boundaries.

## 11. Reference and decision log

- Submitted ASHA Sathi idea/prompt/impact statement, 27 Nov 2026 conversation: baseline.
- MDN [SpeechRecognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) and [Web Speech guide](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API): cloud/local distinction and browser feature detection.
- WHO [pre-eclampsia overview](https://www.who.int/news-room/fact-sheets/detail/pre-eclampsia); ACOG [pregnancy BP overview](https://www.acog.org/womens-health/faqs/preeclampsia-and-high-blood-pressure). Background only; not a substitute for local clinical validation.
- Speech-to-text change from the submission: the submitted prompt specified the Wispr Flow Voice Interface API as the main path with the browser Web Speech API as fallback. The Wispr Flow API could not be used for this build, so the browser Web Speech API (`hi-IN`) became the only live path. This removes the backend token service, vocabulary context and API secrets.
- Decisions fixed for MVP: ANC-only with ANC-1 to ANC-4 stages from the due list; OR BP threshold (130/90 flags); hard save gate; demo sample restored to the submitted 130/90 (shows BP_REVIEW flag), 120/80 kept as a normal-reading test, flagged sample 150/100 + sir dard; static browser-only STT with controlled restarts, no SDK/backend/secrets. Volume bar replaced by sound-detected indicator from recognition events; final transcript only, interim recovery requires explicit typed submission. Hindi number-words helper for read-back. Distinct household numbers accompany duplicate names.
- Deferred from MVP: multi-tab detection, PWA/offline app shell, record revision history (with FR-18), storage migration, production integrations, analytics and exhaustive non-critical edge-case tests. Tests covering patient identity, incorrect numbers, confirmation bypass, duplicate claims and data loss are never deferred.
- Remaining implementation choices: claim-ready meaning verified, local date/time handling, immutable saved MVP records and simulated same-device remote. These are conservative implementation choices, not verified CHIP requirements.
