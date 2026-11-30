# Architecture

ASHA Sathi separates clinical domain logic, speech transcription, and browser persistence into isolated layers so core visit capture works without external APIs or network connectivity.

## Layer Breakdown

### 1. Frontend Application (`src/`)
- **UI & Workflow (`src/app/`, `src/features/`):** React 19 + TypeScript single-page application styled for outdoor daylight legibility (Buttercream light theme), night dark mode, 56 px touch targets, reduced-motion support, and live Hindi/English (`hi` / `en`) switching without discarding active drafts.
- **Voice Capture & Synthesis (`src/services/speech/`):** `createPreferredRecognizer` automatically probes `/api/speech/status` and routes audio to the local FastAPI Whisper service when available, falling back cleanly to browser Web Speech API (`hi-IN`) and typed/keypad/sample entry. Recording always cancels active TTS, and TTS read-back cancels active recording.
- **Web Audio Cues (`src/services/audio/`):** Synthesizes five distinct non-verbal audio cues for mic start, stop, confirmation, save, and alert feedback.

### 2. Pure Clinical Domain Engine (`src/domain/`)
Zero React, network, speech, or storage dependencies. All date calculations use explicit IST (`Asia/Kolkata`).
- **Extraction (`src/domain/language/`, `src/domain/parser/`):** Bilingual Hindi/Hinglish/English normalization, bounded transcript processing (`4,000` char cap), non-overlapping UTF-16 evidence spans, negation spill guards, and explicit follow-up date anchoring.
- **Confirmation & Validation (`src/domain/confirmation/`, `src/domain/validation/`):** Frozen draft snapshots, per-field spoken/tap confirmation receipts, targeted single-field voice/keypad edits, and four mandatory final acknowledgments before persistence.
- **Clinical Flags (`src/domain/rules/`):** Versioned `demo-anc-v1` review rules flagging `BP >= 140/90`, danger symptoms (bleeding, headache/blurred vision with elevated BP), and combined risk signals for ANM review.
- **Companion Projections (`src/domain/patientMemory.ts`, `dailyBriefing.ts`, `followUpPlanner.ts`, `claims/`, `vocabulary/`):** Pure deterministic selectors deriving longitudinal BP trends, daily briefings, overdue/upcoming follow-up queues, ANC-1..ANC-4 monthly claim readiness, and per-worker approved local vocabulary mappings.

### 3. Browser Persistence & Offline Sync (`src/services/persistence/`, `src/services/sync/`)
- **Storage:** Single versioned `localStorage` key (`asha-sathi:v1`) validated by runtime schema checks (`schema.ts`).
- **Automatic Schema Migration:** Legacy 8-key snapshots are migrated automatically on read via `migrateLegacySnapshotToCanonical()` to the canonical 13-key schema (`revisionHistory`, `revisionLinks`, `correctionRequests`, `followUpCompletions`, `vocabulary`, `verifiedRevision`). Corrupted payloads never overwrite stored data silently and surface explicit recovery controls.
- **Immutable Revisions (`r1 -> r2`):** ANM correction requests produce new immutable visit revisions while archiving prior versions and field diffs; stale-revision verifications are rejected atomically.
- **Outbox Sync Runner (`src/services/sync/`):** FIFO local queue supporting offline capture simulation, reconnect retry, exact ID/revision acknowledgment, and cross-tab stale-storage detection.

### 4. Local Hindi Speech Container (`server/speech/`)
- **Runtime:** FastAPI + `uvicorn` + `faster-whisper` (`ctranslate2` INT8 CPU) + PyAV + Silero VAD.
- **Model:** Pinned Apache-2.0 CTranslate2 INT8 weights of IIT Madras's `vasista22/whisper-hindi-small` (`ukta-app/whisper-hindi-ct2`, commit `da34ed3b394c7466bd4277c1b3088b7f8a63aa2e`), baked into `/opt/whisper-hindi-ct2` during Docker build.
- **Privacy & Bounds:** Audio uploads (`<= 8 MB`, `<= 61 s`) are decoded incrementally in volatile RAM via `BytesIO` and never written to disk or logged. Same-origin `Origin` vs `Host` enforcement rejects unauthorized cross-origin uploads (`403`).

### 5. Reverse Proxy & Deployment (`docker-compose.yml`, `Dockerfile`, `docker/nginx.conf`, `vercel.json`)
- **Local / Judge Deployment (`docker-compose.yml`):** `web` (Nginx on port `3000:80`) serves the static Vite build and proxies `/api/speech/*` to `speech:8000` with `Permissions-Policy: microphone=(self)`.
- **Hosted Production (`vercel.json`):** Static frontend deployed to Vercel, proxying `/api/speech/*` to a separate Vercel Docker Container Function (`asha-sathi-speech`) running the same `faster-whisper` INT8 container.
