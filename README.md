# ASHA Sathi

Hindi-first ANC documentation prototype using **fictional beneficiaries only**. The repository contains the Phase 0/1 application foundation and the Phase 2 deterministic domain engine, including the Phase 2 corrective pass (contextual optional findings, coordinated medicines, parse-result origin binding), following the five project specifications in [docs](docs/01_TECHNICAL_REQUIREMENTS.md).

Phase 3 connects the engine to the guided visit workflow. Phase 4 adds browser voice capture, Hindi read-back and manual recovery. Phase 5 adds durable local saving, recoverable drafts, a persistent offline queue, local simulated synchronization and read-only visit history. The normal application uses one versioned localStorage snapshot; the in-memory adapter remains available for isolated tests. **Physical Android Chrome recognition and audible Hindi TTS remain unverified.** Phase 6 adds the ANM demo review queue, explicit revision-bound verification, monthly claim counts and history filters. Verification means documentation review; it does not authorize treatment or payment.

## Run locally

### Docker — judge startup

Prerequisites: a running Docker installation with the Compose plugin and Buildx (Docker Desktop includes these), an available host port **3000**, and internet access for the first image/dependency download. No host Node.js installation, `node_modules`, build output, API key, secret, `.env` file, database or backend is required.

From the repository root:

```bash
docker compose up --build
```

Open **http://localhost:3000**. The container serves the compiled ASHA Sathi application through Nginx. The first application screen asks for a fictional name and a 4–10 digit demo ASHA ID, such as `1234`; this is a local demo profile, not an authenticated account or secret credential. Stop with Ctrl+C, then run `docker compose down` to remove the stopped container/network. For background operation, use `docker compose up --build -d`.

The multi-stage [Dockerfile](Dockerfile) installs the committed lockfile with `npm ci`, runs the existing strict production build under Node 24.11.1, and copies only compiled output into the Nginx runtime. [docker-compose.yml](docker-compose.yml) maps host port 3000 to container port 80. [The server configuration](docker/nginx.conf) supports SPA navigation, returns 404 for missing assets, avoids caching the entry HTML and caches hashed assets. `/healthz` is available for an HTTP check.

Browser data stays in that browser's localStorage, including across reloads and container restarts; no container database volume is needed. Clearing site data removes the demo records. `localhost:3000` and the development server on `localhost:5173` are different browser origins, so their saved records are separate.

### Browser, voice and fallback demo

Live voice uses **browser Web Speech API recognition (`hi-IN`) and browser speech synthesis**. This build does not use the Wispr Flow SDK/API or Bhashini. Use a browser with recognition support, grant the app's recording consent, then grant the browser microphone permission when prompted. Recognition/language availability varies and may require internet and vendor-side audio processing; physical Android recognition and audible Hindi TTS remain unverified. See the [browser API documentation](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition).

`http://localhost:3000` is suitable for local review. Microphone access on a separate phone or a public host needs **HTTPS**; opening ordinary `http://<computer-LAN-IP>:3000` does not provide that secure origin. The microphone belongs to the browser, so Docker requires no audio-device mounts or microphone passthrough. The server does not add a policy that disables microphone access.

To demonstrate without live voice:

1. Enter a fictional profile, open Settings, and enable **ऑफ़लाइन डेमो** to keep a visit queued locally.
2. Select a beneficiary, choose **लिखकर भरें**, then **नमूना चलाएँ**. Confirm each value and the final review before saving. Alternatively, type the visit or use **एक-एक जानकारी भरें** with the keypad and date control.
3. Reload and open saved visits to see the same durable record. Disable offline simulation to allow the local simulated queue to sync.
4. Open **ANM डेमो**, review and explicitly verify the record, then view **मासिक दावा — ड्राफ्ट**. Claim-ready counts require verification; amounts remain blank.

The container does not add a real server integration, medical assessment, payment submission, offline speech or offline app-shell caching. Use synthetic data only. Initial page loading requires the running server. The final Docker build and smoke checks must be repeated in **Phase 8 after the Phase 7 changes are integrated**; Phase 7B does not replace that final gate.

### Optional public HTTPS hosting

The same static application can use Vite-aware hosting such as [Vercel](https://vercel.com/docs/frameworks/frontend/vite) or [Netlify](https://docs.netlify.com/build/frameworks/framework-setup-guides/vite/). Select Node 24, install with `npm ci`, build with `npm run build`, and publish `dist/`. No application environment variables or extra service are needed. The current navigation works within the SPA entry point, so no provider-specific configuration is required. This is preparation only: no public deployment, hosting account or paid infrastructure was created in Phase 7B.

### Node development

Use **Node.js 24 LTS** (tested 24.11.1, pinned in `.nvmrc`) and npm 11 or later. No environment variables, API keys, backend or speech SDKs are required.

```bash
nvm install
nvm use
npm ci
npm run dev
```

Open the printed URL, normally `http://127.0.0.1:5173`. Production output is static and requires HTTPS for microphone use away from localhost. Ordinary LAN HTTP is not a secure physical-device microphone origin.

```bash
npm run typecheck
npm run lint
npm run test              # Node unit tests and Phase 2 domain integration tests
npm run test:domain       # Only the Phase 2 domain integration tests and benchmark
npm run test:integration  # UI integration tests, including ANM, claims and fault recovery
npm run build             # Strict typecheck followed by static build into dist/
npm run preview           # Production preview on localhost:4173
```

Browser tests require Chromium (`npx playwright install chromium`). Run the scoped Phase 5 journeys with `npm run test:e2e -- tests/e2e/phase5.spec.ts`; these cover durable save/reload, synchronization, draft recovery, storage failure, simulated remote failure, reset races and actual network interruption after loading. Fault injection lives in a test-only Vite HTML fixture and uses the production repository/controller/runner. Earlier acceptance files remain as historical phase-specific exercises and are not the Phase 5 gate. Run Phase 6 acceptance with `npm run test:e2e -- tests/e2e/phase6.spec.ts` (journeys A–H, E02/E05, and 320–430px layout checks). No runtime dependency was added for persistence or verification.

## Domain engine

The engine depends on neither React nor browser speech, synthesis, storage or network services. Its input is finalized browser text or explicitly submitted typed/sample text, with a selected working draft, source and ISO visit date. Date arithmetic uses the IST calendar date without machine-local timezone assumptions. Automated tests use 27 November 2026 IST.

- `src/domain/language/`: Unicode/digit normalization with original UTF-16 offsets, explicit Hindi/Roman number lexicon, medical aliases and deterministic Hindi read-back. Numeric clinical inputs support 0–250; cardinal composition/read-back also supports years through 9999. Invalid values are not clamped or rounded.
- `src/domain/parser/parseVisit.ts`: `parseVisit` and `parseTargetedField` return clinical candidates, original evidence spans, ambiguities and residual notes, and echo the request `origin` they were given. Parser output contains no identity, ANC stage or workflow state assignments.
- `src/domain/parser/optional.ts` + `src/domain/findings.ts`: per-concept symptom/medicine findings (`present`, `absent`, `ambiguous`, `not_reported`, `unresolved`) from reusable cue sets. Conditional, instruction, discussion and planned mentions never become findings; questions, uncertainty, history and contradictions need clarification; coordinated medicines share one administration verb (`IFA aur TT de diya`); `IFA ya TT diya` is ambiguous.
- `src/domain/validation/`: integer BP/month bounds, ordered BP pairs, strict future-or-same-day dates and supported optional facts.
- `src/domain/confirmation/`: frozen cloned engine state, exact-value/version/session receipts, targeted edits, confirmation-priority selectors, final acknowledgment and structured domain-level save rejection reasons.
- `src/domain/rules/`: versioned `demo-anc-v1` provisional/final reasons, using only `present` symptom findings. The BP rule is systolic >=140 **OR** diastolic >=90: the submitted 130/90 sample flags; 120/80 does not. Rules produce review reasons, not diagnoses or a clinical clearance.
- `src/domain/claims/`: pure `selectMonthlyClaims` projection by ANC stage and ISO calendar month, unique saved visits, separate queue/pending/verified counts and blank amounts. This does not implement saving, synchronization, payment or a claim UI.
- `src/domain/process.ts`: composition helpers `processTranscript`, `processTargetedAnswer` and `prepareRecordFinalization`.

## Phase 3 visit workflow

`src/features/visit-workflow/controller.ts` (`createVisitController`) is the single owner of workflow state: phase, selected beneficiary, engine state, session ID, input mode, transcript, editing field, correction attempts, review result, record status summary, save eligibility and receipt. Screens subscribe with `useSyncExternalStore` and call controller actions bound to a `VisitSessionContext` (draft, beneficiary, session); they never compute flags, eligibility or confirmation. Every async step carries a generation ticket plus the domain parse origin, so results arriving after an edit, a newer submit, cancel, discard, reset or a patient switch are dropped. The controller coordinates failed logical recordings and rejected corrections for FR-09: one targeted voice correction after a rejected numerical read-back, or two missing-field failures, then manual entry. Browser recognition restarts do not count. Finalization goes through `prepareRecordFinalization` and the local repository (one saved record per draft ID/revision). Durable `discard(draftId)` removes only the matching unfinished draft; memory-adapter cleanup never deletes a durable saved visit.

Screens: `features/capture/Capture` (S02 consent via `ConsentSheet`, S03), `visit-review/ExtractedReview` (S04), `confirmation/ConfirmationScreen` (S05), `confirmation/CorrectionScreen` + `NumericKeypad` (S06), `visit-review/OptionalReview` + `FinalReview` (S07), `visit-review/SessionReceipt` (S08 foundation). Report: `qa/phase-03-report.md`.

## Engine consumption contract (used by the controller)

1. Select the beneficiary by immutable ID, create its working draft, and call `initializeEngine(draft, sessionId)` with a fresh session ID.
2. Pass only finalized or explicitly submitted text to `processTranscript(state, text, source)`. It begins a parse request, binds the result to it and returns `outcome`/`reason`. For asynchronous capture, call `beginParseRequest` (or `beginTargetedParseRequest`) when capture starts, pass its `origin` into the parser, and apply with `tryApplyParseResult` / `tryApplyTargetedParseResult`; a result for another draft, patient, session, superseded or cancelled request, or a changed field version is rejected with no mutation. Use `cancelParseRequest` on cancel, and a fresh unique session ID for every engine (request IDs are deterministic within a session). Display actual candidate states, evidence, unresolved details and the explicitly provisional review result.
3. Use `getNextRequiredField`. Present valid candidates for confirmation before asking for missing/invalid values, in BP, months, follow-up order.
4. `beginConfirmation` creates an active prompt bound to the draft, patient, session, field version and exact value/evidence. Submit its identity plus an explicit response to `respondToConfirmation`. Ambiguous, stale or unrelated responses do not confirm anything. Read-back helpers provide the exact Hindi text for a future synthesis adapter.
5. Use `processTargetedAnswer` for one-field corrections. It preserves unrelated confirmations, versions the changed field and invalidates the final acknowledgment. Session/event routing remains the controller's responsibility.
6. Use `getRecordStatusSummary` / `getOptionalClarifications` to separate missing, invalid, ambiguous and unconfirmed required fields from confirmed optional findings and optional findings needing clarification. Resolve each ambiguous finding with `resolveOptionalFinding` (`present`, `absent`, or `unresolved` = acknowledged unknown, never affirmative); it is bound to draft, patient, session and field version. After review, `acknowledgeFinalReview` requires explicit identity, record, optional-information and residual-notes acknowledgments. Unknown optional values remain `null`; an ambiguous optional finding blocks save until resolved.
7. Call `prepareRecordFinalization`. It revalidates receipts, current values, selected identity and the exact acknowledged record, then recomputes authoritative review flags. Success returns a frozen **working candidate**, with `savedAt: null` and no queue/status change. The local repository rechecks this candidate before atomically creating a saved record and outbox entry.

Never mutate an engine snapshot, reuse old prompt/session context, infer patient identity from speech, or treat a successful parse as confirmation. Storage success, success speech and synchronization belong to the application/repository layer.

## Supported-input limits and evidence

Only enumerated Hindi/Roman vocabulary and conservative number compositions are supported. Unknown words, dosage details, extra numbers and unclear statements remain in notes/evidence. Explicit calendar follow-up dates require a follow-up anchor or a targeted date answer, preventing DOB/LMP dates from being mistaken for follow-up. `kal` and competing readings require clarification. Mixed positive and negative optional facts are kept per concept (`Bleeding nahi hai, lekin soojan hai` = bleeding absent, swelling present); only a contradiction about the same concept is ambiguous. Cue sets are enumerated, not a general grammar: unlisted phrasings may still be misread, so every optional fact remains subject to final review. This is not comprehensive dialect support.

The Hindi irregular-number inventory was checked against the [NIT Hamirpur Hindi Language Cell reference](https://nith.ac.in/library/hindi/hindi_count.php). Tests include U01–U28 and U01b, domain portions of I03/I04/I09/I17/I22, additional unseen inputs and mutation/bypass checks. The lightweight parser benchmark measures synthetic inputs up to 1,000 characters on the actual desktop environment; it does not establish Android performance.

Generated QA reports, browser evidence, screenshots and benchmark results live locally in `qa/`, which is deliberately ignored by Git. Test source files remain part of the repository. Specifications are preserved unchanged, including the original root copies.

## Phase 5 persistence and synchronization

`src/services/persistence/localRepository.ts` owns `asha-sathi:v1`. Schema version 1 stores the eight seeded beneficiaries, one working draft, saved visits, outbox, simulated remote visits, consent and the offline simulation preference. `schema.ts` checks exact runtime shapes, identity relationships, field versions, timestamps, review rules and status/queue/remote consistency. Corrupt or unsupported snapshots remain untouched until an explicit reset; automatic migration and multi-tab coordination are deferred.

Each new save requires its authoritative working draft to exist with matching identity and exact finalized clinical content, then revalidates the `FinalizationCandidate` and review rules. Discarded/reset candidates and candidates for another active draft are rejected; identical already committed records remain idempotent lookups. It preserves the visit ID, revision 1, identity, clinical fields, findings, notes, evidence and visit date. A single validated snapshot write adds the saved/queued/not-submitted visit and its outbox entry and clears the matching working draft. Subscribers and the saved receipt are updated only after that write succeeds. A failed write leaves the previous committed snapshot intact and the final review available for retry. Identical repeats return the original saved record; a conflicting payload with that ID is rejected.

The controller persists meaningful draft changes synchronously, including recent typed text, while excluding recognition objects, interim events, audio, timers, active parse requests and prompts. Recovery keeps the patient, draft ID, values, versions, findings and notes. It creates a fresh session and requires reconfirmation rather than rebinding old confirmation receipts. The user explicitly resumes the draft; reload never starts the microphone or TTS. A previously stored voice grant is historical consent, so every new runtime requires explicit session consent before live recording. Failed revocation immediately blocks recording, shows a persistence error and Retry, and cannot silently restore authorization after reload. Sample and manual input remain available even if a consent write fails. A failed draft write keeps the entered text in memory with a retry warning.

`src/services/sync/` contains one active runner per repository and a simulated remote adapter. Startup, a new save, reconnection or disabling offline simulation can drain the queue. Each item is attempted once per run in FIFO order, with a ten-second adapter timeout; failed items remain durable and have an explicit retry. Attempts move queued/failed → syncing → synced or failed. The exact ID/revision acknowledgment is required. Local synced/pending status, the simulated remote copy and outbox removal are committed together. No request reaches a server. Synced means **demo sync**, never ANM verification.

Offline/cancel/reset invalidate attempts and reject late callbacks. Interrupted syncing records are requeued on startup. If the acknowledgment transaction fails, the saved record and queue remain retryable; a later idempotent upsert cannot create another remote revision. Reset stops speech, parsing interactions and synchronization, clears only app-owned data and restores eight fictional beneficiaries. A failed reset reports failure and preserves the committed state.

Visit history and read-only details use committed repository records. Due-list completion labels use saved visits without deleting fixture beneficiaries. The receipt reads current synchronization state rather than a stale success object. Settings show pending synchronization separately from actual browser network status and the offline simulation.

Phase 6 integration: `src/services/persistence/selectors.ts` exposes saved, queued, failed, remote and pending-review records. Pass `selectClaimInputs(snapshot)` to the existing pure `selectMonthlyClaims` function; never maintain separate mutable claim counters. The ANM dashboard consumes the simulated remote selector exclusively. Saved clinical fields stay read-only. Claim counters are projections; they are never separately persisted.

Generated reports stay local under ignored `qa/`, including `phase-05-report.md` and independent agent review evidence. Test source remains tracked. No Git commits, pushes or author/co-author attribution are created by this task.

## Phase 6 ANM review and monthly claims

Open **Settings → ANM demo** to switch demonstration roles. This is not authentication. The supervisor queue reads only committed simulated remote records. It separates flagged pending records, other pending records and verified history; pending groups sort by oldest save time, then visit ID. Details show the selected beneficiary, household, ANC stage, confirmed values, distinct optional findings, stored review reasons, field evidence, original transcript, source, confirmation times and rule version. Switching modes or viewing claims preserves the ASHA working draft.

`LocalVisitRepository.verifyVisit(request)` is a dedicated operation; the general sync transaction still cannot verify records. `VerifyVisitRequest` binds the opened visit ID, revision, repository generation and `getVerificationFingerprint(visit)`. Verification requires matching local/remote saved and synced copies, valid schema and a timestamp at or after synchronization. One complete write updates both copies to verified with the same timestamp and revision. It changes no clinical facts, evidence, flags, rule version, save time or sync time. An identical repeat returns the original verified record without another write. A failed write preserves both pending copies and leaves claim-ready counts unchanged. Reset invalidates captured detail requests.

The monthly claims screen calls `selectMonthlyClaims(selectClaimInputs(snapshot), month)` directly. Its default month uses IST; records belong to their stored visit-date month even if synchronized or verified later. It shows recorded, pending synchronization (including syncing and failed), awaiting ANM, verified and claim-ready totals, plus exactly four ANC stage cards. Recorded equals pending sync + awaiting ANM + verified, and claim-ready equals verified. Amounts always remain **—**. Malformed or conflicting selector inputs produce a visible integrity warning. No real submission, payment amount or payment status is calculated.

Saved history filters by status and visit month and reflects current verification metadata. Due-list status and saved details use the same committed snapshot. A minimal stale-storage guard rejects a blind overwrite if another instance changed the app-owned value; reload is required to read that change. This does not implement cross-tab synchronization, merging or supported concurrent editing.

The demonstration is: **offline local save → pending sync → disable simulation → demo sync → ANM pending review → explicitly verify → claim-ready count**. Reload retains verification and counts. Phase 6 coverage and independent review are documented locally in ignored `qa/phase-06-report.md` and `qa/p6-independent.md`. Phase 7 has not been started.

## Speech extraction and recovery

Medical matching accepts Roman Hindi, Devanagari and English numbers, exact spaced/punctuated BP/IFA/TT abbreviations, explicit medicine names such as iron folic acid, BP labels before or after a pair, and contextual relative follow-up wording. `normalizeMedicalTranscript` keeps a separate matching representation and maps every token to the original transcript offsets. It does not repair omitted BP components, invent medicine names or guess uncertain numbers. Unknown, historical, planned, negative and ambiguous facts remain distinct; required values still pass deterministic validation and explicit confirmation.

The extracted review can show the actual source description; **Change description** allows explicit editing and re-extraction. Missing required fields are asked separately, preserving confirmed values. An unknown medicine can be corrected by name/administration in optional review or remain unreported. Interrupted speech is offered for explicit text recovery for its original visit/prompt. An unlocked long press stops on release even during startup; a short tap remains hands-free, slide-to-lock continues, and pointer cancellation aborts the press.

Recognition requests up to three alternatives and always uses the provider's first result; lower-ranked text is retained only in the bounded in-memory recording snapshot and is never selected because its clinical values look plausible. Generic medical phrase biasing is attempted only when the browser exposes both `phrases` and `SpeechRecognitionPhrase`; a rejection triggers one bounded retry without hints. These experimental hints do not establish Hindi support or improved accuracy. Recognition stays `hi-IN` in both interface languages. No model weights, SDK, backend, keys or new runtime dependency are required.

Whisper/faster-whisper, browser ONNX recognition, IndicConformer and hosted Bhashini were assessed against the existing static deployment. No alternative was integrated without comparative speech evidence. This phase's automated evaluation uses synthetic **text**, including the user-reported browser transcript; it is not a speech recognition benchmark. Real multi-speaker Hindi/Hinglish audio quality, target-phone latency and Arc-specific initialization must be verified manually. Phase 7C release verification remains blocked until those checks pass; Phase 8 is not started.

## Browser and prototype limits

Browser Web Speech API is the only planned live STT path. Live recording uses `src/services/speech/recognition.ts` (`createBrowserRecognizer`): `hi-IN`, interim results, `continuous=false`, up to three provider-ranked alternatives, optional feature-detected medical phrase hints, and controlled restarts that join several short browser runs into one logical recording (final segments keyed by run + result index, never by text). Limits per logical session (`RECOGNITION_LIMITS`): 60 s max, 15 s connection deadline per browser run, 3 s silence heuristic (browser events, not audio-level VAD), 8 s no speech starting only after `onaudiostart`, browser no-speech after audio readiness → one retry, 10 restarts, stop after 2 immediate failures, 1.5 s stop grace. `onstart` means service startup; the screen shows Recording only after actual audio capture (`onaudiostart`). A stalled connection or service ending before capture is reported as an initialization failure, separately from microphone denial, device failure, network failure and genuine no speech. `src/features/voice/voiceCapture.ts` captures the listening context (visit summary, exact confirmation prompt, or targeted field origin) when the mic is tapped and routes only FINAL text into the existing controller (`submitTranscript` / `confirm` / `submitCorrection` with source `browser`, which the controller accepts only with granted consent). Interim or interrupted text is offered for explicit typed submission only. Starting a recording cancels TTS, and speaking a prompt cancels recording, so the app cannot hear itself as an answer. The sound chip appears only after a real browser sound/speech event; there is no level meter or audio storage. Clicking the microphone explicitly requests browser microphone access before recognition starts and releases the permission-check stream immediately. The app does not grant permission itself. A new browser/device with an undecided permission prompts the user; a saved browser grant or denial is controlled by the browser and cannot be forcibly re-prompted by this app. Permission denial is not re-prompted. Sample and typed input remain fully available. API presence does not establish `hi-IN`, permission or vendor connectivity; browser recognition may need internet and vendor-side audio processing. The app never stores audio.

The isolated desktop test opened the physical MacBook Air Microphone in Chromium and received both `onstart` and `onaudiostart`. The app reached Recording in both Hindi and English, including after reloading in English and switching the interface during capture. Browser microphone permission was explicitly granted by the test harness; this does not verify Arc permission prompting or real Hindi/Hinglish transcription. Arc initialization remains under investigation. Physical Android recognition and audible Hindi TTS remain unverified. Interface language changes the displayed copy; live recognition remains `hi-IN`.

For initialization troubleshooting, open `/speech-spike.html` on the same server, grant its consent, click **Check microphone**, then explicitly start recognition. The check uses `getUserMedia` only on this separate diagnostic page and immediately stops the returned tracks; recognition continues to use Web Speech API, after an explicit browser microphone permission request. The device check reports `permission-request-timeout` if its permission request remains unresolved for 15 seconds; a late stream is stopped rather than reported as a successful check. Note the microphone status and final lifecycle event/error codes: successful device access and speech-service startup are separate checks. No permission prompt alone does not establish permission: it may have been granted or blocked earlier, or the request may never have reached capture. Site permissions belong to the exact origin, so `localhost` and `127.0.0.1`, and different ports, are separate. On macOS also check [System Settings → Privacy & Security → Microphone](https://support.apple.com/guide/mac-help/control-access-to-the-microphone-mchla1b1e1fe/mac) for the browser; the OS default input is used unless the browser selects another device. Use fictional utterances only.

Development builds expose timestamped lifecycle metadata in the console under `[speech]` and through `window.__ASHA_SPEECH_DIAGNOSTICS__.getEvents()` (`clear()` resets the buffer). At most 100 events remain in memory; diagnostics record no transcripts, audio or clinical identifiers and are disabled in production application builds. The standalone spike intentionally displays metadata during an explicit diagnostic session, also without storing or displaying recognized words.

Working drafts, consent, simulation settings, saved records, outbox items and simulated remote records survive reload when localStorage is available and the app can load. Storage denial, quota failures, corrupt data and unknown schema versions have explicit recovery paths; reset is confirmed and updates only the app-owned key. Browser storage can still be cleared externally and is not production medical record storage. Actual browser network state is distinct from the offline simulation setting. No service worker, offline launch/reload, real government submission, authentication, payment or clinical decision-making is implemented. Core Hindi fonts use local system fallbacks without external font requests. This prototype is unsuitable for real patient records or clinical care.
