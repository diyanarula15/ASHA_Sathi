# ASHA Sathi

Hindi-first antenatal care (ANC) documentation companion prototype using **fictional beneficiaries only**.

ASHA Sathi combines a deterministic clinical extraction and confirmation engine, a local RAM-only Hindi-specialized Whisper speech service (`faster-whisper` + `ukta-app/whisper-hindi-ct2`, Apache-2.0), an offline pure-TypeScript voice-assistant intent engine (**ASHA-NLU v3**), durable offline-first browser persistence with automatic schema migration, an ANM verification and revision-bound correction workflow, a smart follow-up planner, monthly claim readiness intelligence, and per-worker local vocabulary personalization.

> **Prototype safety notice:** All beneficiaries, visits, sync records, ANM verification states, and claim counts are synthetic demonstration data. Verification represents documentation review only — this application does not diagnose, prescribe, authorize treatment, submit government claims, or calculate real payouts.

---

## Judge Quick Start (Docker)

Prerequisites: Docker with the Compose plugin and Buildx (included in Docker Desktop), available host port **3000**, and internet access during the initial `docker compose up --build` to pull base images, npm packages, Python dependencies, and the pinned public Hindi Whisper weights.

No host Node.js, Python, `node_modules`, API keys, HuggingFace tokens, `.env` files, manual model downloads, or local `qa/` artifacts are required.

From the repository root:

```bash
docker compose up --build
```

Open **http://localhost:3000**.

- **First screen:** Enter any fictional name and a 4–10 digit demo ASHA ID (for example `1234`). This creates a local demo profile only, not an authenticated account.
- **Zero-config Hindi-specialized Whisper model:** [server/speech/Dockerfile](server/speech/Dockerfile) automatically downloads and verifies the pinned public Apache-2.0 CTranslate2 int8 conversion of IIT Madras's `vasista22/whisper-hindi-small` (`ukta-app/whisper-hindi-ct2`, pinned at commit `da34ed3b394c7466bd4277c1b3088b7f8a63aa2e`, ~248 MB) into `/opt/whisper-hindi-ct2` during the Docker build — **with no API keys and no bind mount to ignored `qa/` paths**. The container boots ready in seconds even if disconnected from the internet after build.
- **Two-service Compose stack ([docker-compose.yml](docker-compose.yml)):**
  - `web`: Multi-stage Node 24.11.1 build (`npm ci && npm run build`) served by Nginx on host port `3000` ([docker/nginx.conf](docker/nginx.conf)). Exposes `/healthz` and proxies same-origin `/api/speech/*` to `speech:8000`.
  - `speech`: FastAPI + `faster-whisper` (`ctranslate2` int8 CPU) RAM-only transcription service exposing `/api/speech/status` and `/api/speech/transcribe`. Verify readiness with:
    ```bash
    curl http://localhost:3000/api/speech/status
    # {"available":true,"state":"ready","provider":"faster-whisper","model":"hindi-small"}
    ```
- **Stop / clean up:** Press `Ctrl+C`, then `docker compose down`. Use `docker compose up --build -d` for background mode.

### Microphone & Offline/Fallback Demo

- `http://localhost:3000` is a browser secure context for local microphone use. Opening the app over plain `http://<LAN-IP>:3000` on a separate phone requires **HTTPS** for microphone permission. The browser owns the microphone, so Docker needs no host audio-device passthrough.
- **To demo without a microphone:**
  1. Sign in with a fictional profile, open **Settings**, and toggle **ऑफ़लाइन डेमो** (Offline Demo) on to observe local queuing.
  2. Pick a beneficiary on **Today**, choose **लिखकर भरें** (Type instead) or **नमूना चलाएँ** (Run sample), confirm every required field via the guided confirmation flow, and save at **Final Review**.
  3. Reload the page to confirm durable `localStorage` recovery, disable offline simulation to trigger demo sync, then open **Settings → ANM डेमो** to verify or request a targeted revision-bound correction.
  4. Check **दावा (Monthly Claim — Draft)** to inspect stage-by-stage readiness and blockers; use **सहायक (Voice Assistant)** by voice or typed Hindi/Hinglish/English commands.

---

## Local Development (Without Docker)

Use **Node.js 24 LTS** (pinned in `.nvmrc`) and npm 11+. For local Whisper speech outside Docker, Python 3.12 with `server/speech/requirements.txt` is optional (the app falls back gracefully to Browser Web Speech API and typed/sample/keypad entry when the local speech service is not running).

```bash
nvm install
nvm use
npm ci

# Web app only (Vite on http://127.0.0.1:5173):
npm run dev

# Local Whisper speech server only (FastAPI on http://127.0.0.1:8765):
# (First time: pip install -r server/speech/requirements.txt)
npm run dev:speech

# Both web app + local speech server together:
npm run dev:all
```

When run outside Docker without a local `SPEECH_MODEL_DIR` or cached directory, `server/speech/model_config.py` automatically downloads the same pinned public `ukta-app/whisper-hindi-ct2@da34ed3b394c7466bd4277c1b3088b7f8a63aa2e` weights on startup with no API keys.

### Verification Commands

```bash
npm run typecheck                                        # Strict TS check (app + node configs)
npm run lint                                             # ESLint (--max-warnings 0)
npm run test                                             # Node unit + Phase 2 domain + NLU tests
npm run test:domain                                      # Domain integration tests & parser benchmark
npm run test:integration                                 # UI, workflow, persistence, ANM, P0-P2 tests
npm run build                                            # Strict typecheck + production Vite bundle
npm run preview                                          # Production preview on localhost:4173
python3 -m unittest server/speech/test_app.py            # Speech server protocol, decode & config tests
npm run test:e2e -- tests/e2e/phase5.spec.ts             # Playwright E2E (requires Chromium)
npm run test:e2e -- tests/e2e/phase6.spec.ts             # Playwright ANM/claims/responsive E2E
```

---

## Implemented Architecture & Features

### 1. Local Hindi Speech Server & Voice Capture (`server/speech/`, `src/services/speech/`)
- **Primary live STT:** Same-origin `POST /api/speech/transcribe` decodes bounded audio (`<= 8 MB`, `<= 61 s`) in memory via PyAV, applies Silero VAD tuned for natural Hindi pauses (`min_silence_duration_ms=500`, `speech_pad_ms=300`), and transcribes with `faster-whisper` (`ukta-app/whisper-hindi-ct2`, `int8`, `beam_size=1`) using context-scoped Hindi medical prompts (`visit_summary`, `confirmation`, `assistant`, `bp`, `monthsPregnant`, `followUpDate`, `symptoms`, `medicinesGiven`).
- **Privacy & resilience:** Audio is held strictly in RAM during inference and never written to disk or logged. Cross-origin uploads are rejected (`403`), and post-cancel follow-up requests wait cleanly for any draining decode instead of returning `429`.
- **Automatic fallback:** If the local speech server is unavailable, `createPreferredRecognizer` falls back to Browser Web Speech API (`hi-IN`) with bounded retries, recovered-text preservation, and optional browser phrase hints. Starting recording always cancels TTS, and speaking a prompt always cancels recording.
- **License & notices:** Third-party model and runtime attributions live in [server/speech/licenses/NOTICE](server/speech/licenses/NOTICE).

### 2. Offline Voice Navigation Assistant & ASHA-NLU v3 (`src/domain/assistantCore.ts`, `src/domain/nlu/`)
- Single-turn, strictly read/navigation assistant (`VoiceAssistant.tsx`): opens screens, locates beneficiaries, reads patient memory, summarizes daily progress, explains monthly claim blockers, lists overdue/today/upcoming follow-ups, and opens ANM correction requests. **Clinical save, confirm, verify, and destructive commands are blocked deterministically and can never be executed by the assistant.**
- **Hybrid ASHA-NLU v3 fallback (`src/domain/nlu/`):**
  1. Deterministic safety guards (`UNSAFE_WORDS`, negation vetoes with explicit Hindi/Hinglish claim-blocker exemptions, multi-hit conflict vetoes) run first and remain authoritative.
  2. Deterministic rule parser handles canonical Hindi/Hinglish/English commands with zero latency.
  3. Unmatched utterances fall back to **ASHA-NLU v3** (`V3_HYBRID`): a pure-TypeScript, offline, zero-API-key ensemble combining a **3-layer INT8 Contextual Mini-Transformer** (`miniTransformer.ts`), **Cross-Script Phonetic NBSVM** (`intentClassifier.ts`, `transliterate.ts`, `features.ts`), **Hindi ASR phonetic repair** (`asrRepair.ts`), and **phonetic beneficiary name recovery** (`resolveBeneficiaryQuery`).
  4. `intentModel.json` is code-split into a lazy async chunk (`modelLoader.ts` -> `intentModel-*.js`) prefetched during browser idle time (`App.tsx`), keeping the initial app bundle slim while preserving `< 15 ms` warm inference. `request_review` is never reachable via NLU fallback.

### 3. Deterministic Clinical Domain Engine (`src/domain/`)
- Zero React, speech, network, or storage dependencies; all date math runs in explicit IST (`Asia/Kolkata`).
- **Language & Parser (`src/domain/language/`, `src/domain/parser/`):** Unicode/Devanagari/Roman number normalization with non-overlapping UTF-16 evidence spans, bounded input cap (`MAX_PARSER_TRANSCRIPT_CHARS = 4,000`), backward-negation spill protection on unpunctuated transcripts, contextual symptom/medicine findings (`present`, `absent`, `ambiguous`, `not_reported`, `unresolved`), and explicit follow-up anchoring so DOB/LMP dates are never mistaken for follow-up dates.
- **Validation, Confirmation & Rules (`src/domain/validation/`, `src/domain/confirmation/`, `src/domain/rules/`):** Immutable frozen snapshots, version- and session-bound confirmation receipts, targeted single-field voice/keypad edits, mandatory final acknowledgments, and versioned `demo-anc-v1` ANM review flags (`BP >= 140/90`, danger symptoms, combined `BP_WITH_SYMPTOMS`).

### 4. P0, P1, and P2 Product Capabilities
- **P0-01 Longitudinal Patient Memory (`src/domain/patientMemory.ts`, `PatientMemoryCard.tsx`):** Read-only longitudinal summary of prior confirmed visits, BP trend deltas, and Hindi audio read-back during Capture, Visit Detail, and ANM Review.
- **P0-02 Voice Navigation Assistant (`src/features/assistant/VoiceAssistant.tsx`):** Accessible modal with Escape-key focus recovery, voice + typed input, quick-command chips, ambiguous-name disambiguation, and ASHA-NLU v3 paraphrase handling.
- **P0-03 Daily Briefing (`src/domain/dailyBriefing.ts`, `DueList.tsx`):** Compact 5-metric daily bento strip (saved today, remaining, queued, awaiting ANM, monthly claim-ready) with inline Hindi audio read-back, plus mobile-first `सभी / बाकी / पूर्ण` quick filters.
- **P0-04 Claim Readiness Intelligence (`src/domain/claims/`, `MonthlyClaims.tsx`):** Pure IST monthly projection across ANC-1..ANC-4 stages with per-record readiness reasons, stage/status filters, duplicate-claim prevention across revisions, and intentionally blank payout amounts (`—`).
- **P1-01 ANM Revision-Bound Correction Loop (`src/features/anm/AnmDashboard.tsx`, `src/services/persistence/localRepository.ts`):** ANM can request targeted corrections on allowlisted fields; offline isolation keeps undelivered requests hidden until sync; ASHA resubmits as a new immutable revision (`r2`, `r3`, ...) with full prior revision archive and field diffs; stale-revision verification is rejected atomically.
- **P1-02 Smart Follow-Up Planner (`src/domain/followUpPlanner.ts`, `DueList.tsx`):** Derives overdue, today, upcoming, and completed follow-up tasks from saved visits, surfaces urgent banners on Today, supports filter chips + audio summary, and links follow-up visits cleanly upon save.
- **P2 Personalized Local Vocabulary (`src/domain/vocabulary/`, `src/features/vocabulary/VocabularyManager.tsx`):** Profile-scoped local phrase/nickname mappings (explicitly reviewed and approved by the worker, collision-checked, bounded to 40 entries per scope, zero extra AI models or API keys) that feed both the clinical parser and assistant nickname resolution.

### 5. Persistence, Automatic Migration & Sync (`src/services/persistence/`, `src/services/sync/`)
- Single versioned `localStorage` key (`asha-sathi:v1`) guarded by strict runtime schema validation (`schema.ts`).
- **Automatic legacy migration:** Existing legacy v1 snapshots (8-key Phase 5/6 format) are automatically migrated on read via `migrateLegacySnapshotToCanonical()` to the canonical 13-key P1/P2 schema (`revisionHistory`, `revisionLinks`, `correctionRequests`, `followUpCompletions`, `vocabulary`, `verifiedRevision`) without data loss. Corrupt or unrecognized schemas never silently overwrite data and offer explicit recovery/reset.
- **Simulated offline sync:** FIFO outbox runner (`src/services/sync/`) handles offline queueing, retry on reconnect, exact ID/revision acknowledgment, and stale-storage detection across tabs.

---

## Known Prototype Limits

- **Synthetic data only:** Do not enter real patient names or health records. `localStorage` is browser-scoped demonstration storage, not a production EHR.
- **Manual device testing:** Live Hindi/Hinglish microphone capture, audio quality in noisy rooms, and audible Hindi TTS on physical Android devices require manual hardware verification on an HTTPS origin.
- **Simulated supervisor & sync:** Demo sync runs locally in the browser; ANM mode is a demonstration role switcher without real authentication, backend database, or government portal/payment submission.
- **Offline launch:** Saved records and offline simulation persist across reloads once loaded, but initial app-shell loading requires a running web server (no service worker offline app-shell caching).
- Generated audit reports, synthetic audio corpora, and screenshots live locally under `qa/`, which is intentionally excluded by `.gitignore`.
