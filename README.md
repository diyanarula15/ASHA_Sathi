# ASHA Sathi

Hindi-first ANC documentation prototype using **fictional beneficiaries only**. The repository contains the Phase 0/1 application foundation and the Phase 2 deterministic domain engine, following the five v1.2 specifications in [docs](docs/01_TECHNICAL_REQUIREMENTS.md).

The running application remains a foundation UI. The domain engine is not connected to a guided capture/confirmation flow yet. Live recording, completed-visit persistence, synchronization, functional ANM verification and the monthly claim screen remain later-phase work.

## Run locally

Use **Node.js 24 LTS** (tested 24.11.1, pinned in `.nvmrc`) and npm 11 or later. No environment variables, API keys, backend or speech SDKs are required.

```bash
nvm install
nvm use
npm ci
npm run dev
```

Open the printed URL, normally `http://127.0.0.1:5173`. Production output is static and requires HTTPS for future microphone use. Ordinary LAN HTTP is not a secure physical-device microphone origin.

```bash
npm run typecheck
npm run lint
npm run test              # Node unit tests and Phase 2 domain integration tests
npm run test:domain       # Only the Phase 2 domain integration tests and benchmark
npm run test:integration  # Existing foundation UI integration tests
npm run build             # Strict typecheck followed by static build into dist/
npm run preview           # Production preview on localhost:4173
```

Foundation browser tests remain available with `npx playwright install chromium` followed by `npm run test:e2e`. Phase 2 does not add or claim future parser/save/sync browser journeys. All direct dependencies and the lockfile are retained; no new runtime dependency was added for the record engine.

## Domain engine

The engine depends on neither React nor browser speech, synthesis, storage or network services. Its input is finalized browser text or explicitly submitted typed/sample text, with a selected working draft, source and ISO visit date. Date arithmetic uses the IST calendar date without machine-local timezone assumptions. Automated tests use 27 November 2026 IST.

- `src/domain/language/`: Unicode/digit normalization with original UTF-16 offsets, explicit Hindi/Roman number lexicon, medical aliases and deterministic Hindi read-back. Numeric clinical inputs support 0–250; cardinal composition/read-back also supports years through 9999. Invalid values are not clamped or rounded.
- `src/domain/parser/parseVisit.ts`: `parseVisit` and `parseTargetedField` return clinical candidates, original evidence spans, ambiguities and residual notes. Parser output contains no identity, ANC stage or workflow state assignments.
- `src/domain/validation/`: integer BP/month bounds, ordered BP pairs, strict future-or-same-day dates and supported optional facts.
- `src/domain/confirmation/`: frozen cloned engine state, exact-value/version/session receipts, targeted edits, confirmation-priority selectors, final acknowledgment and structured domain-level save rejection reasons.
- `src/domain/rules/`: versioned `demo-anc-v1` provisional/final reasons. The BP rule is systolic >=140 **OR** diastolic >=90: the submitted 130/90 sample flags; 120/80 does not. Rules produce review reasons, not diagnoses or a clinical clearance.
- `src/domain/claims/`: pure `selectMonthlyClaims` projection by ANC stage and ISO calendar month, unique saved visits, separate queue/pending/verified counts and blank amounts. This does not implement saving, synchronization, payment or a claim UI.
- `src/domain/process.ts`: composition helpers `processTranscript`, `processTargetedAnswer` and `prepareRecordFinalization`.

## Consumption by the Phase 3 controller

1. Select the beneficiary by immutable ID, create its working draft, and call `initializeEngine(draft, sessionId)` with a fresh session ID.
2. Pass only finalized or explicitly submitted text to `processTranscript(state, text, source)`. Display actual candidate states, evidence, unresolved details and the explicitly provisional review result.
3. Use `getNextRequiredField`. Present valid candidates for confirmation before asking for missing/invalid values, in BP, months, follow-up order.
4. `beginConfirmation` creates an active prompt bound to the draft, patient, session, field version and exact value/evidence. Submit its identity plus an explicit response to `respondToConfirmation`. Ambiguous, stale or unrelated responses do not confirm anything. Read-back helpers provide the exact Hindi text for a future synthesis adapter.
5. Use `processTargetedAnswer` for one-field corrections. It preserves unrelated confirmations, versions the changed field and invalidates the final acknowledgment. Session/event routing remains the controller's responsibility.
6. After review, `acknowledgeFinalReview` requires explicit identity, record, optional-information and residual-notes acknowledgments. Unknown optional values remain `null`; contradictory or mixed optional facts need clarification.
7. Call `prepareRecordFinalization`. It revalidates receipts, current values, selected identity and the exact acknowledged record, then recomputes authoritative review flags. Success returns a frozen **working candidate**, with `savedAt: null` and no queue/status change. Later persistence must consume this validation contract before creating a completed record.

Never mutate an engine snapshot, reuse old prompt/session context, infer patient identity from speech, or treat a successful parse as confirmation. Actual storage success, success speech, and synchronization remain outside Phase 2.

## Supported-input limits and evidence

Only enumerated Hindi/Roman vocabulary and conservative number compositions are supported. Unknown words, dosage details, extra numbers and unclear statements remain in notes/evidence. Explicit calendar follow-up dates require a follow-up anchor or a targeted date answer, preventing DOB/LMP dates from being mistaken for follow-up. `kal` and competing readings require clarification. Mixed positive and negative optional facts that cannot fit the existing array schema remain ambiguous rather than losing information. This is not comprehensive dialect support.

The Hindi irregular-number inventory was checked against the [NIT Hamirpur Hindi Language Cell reference](https://nith.ac.in/library/hindi/hindi_count.php). Tests include U01–U28 and U01b, domain portions of I03/I04/I09/I17/I22, additional unseen inputs and mutation/bypass checks. The lightweight parser benchmark measures synthetic inputs up to 1,000 characters on the actual desktop environment; it does not establish Android performance.

Generated QA reports, browser evidence, screenshots and benchmark results live locally in `qa/`, which is deliberately ignored by Git. Test source files remain part of the repository. Specifications are preserved unchanged, including the original root copies.

## Browser and prototype limits

Browser Web Speech API is the only planned live STT path. Main-app recording and sample processing remain unavailable until their workflow phases. API presence does not establish `hi-IN`, permission or vendor connectivity; browser recognition may need internet and vendor-side audio processing. The app never stores audio.

The earlier isolated desktop localhost probe found speech APIs and a Hindi voice; physical Android recognition remains unverified, and audible Hindi TTS was not tested. The manual `/speech-spike.html` remains separate from the application and requires its own consent and explicit Start. Use fictional utterances only.

Working drafts, consent and settings remain in memory and clear on reload. Actual browser network state is distinct from the offline simulation setting. No service worker, offline launch/reload, real government submission, authentication, payment or clinical decision-making is implemented. Core Hindi fonts use local system fallbacks without external font requests. This prototype is unsuitable for real patient records or clinical care.
