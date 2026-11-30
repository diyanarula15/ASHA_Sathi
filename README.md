# ASHA Sathi

**Speak in Hindi. Confirm safely. Never lose a visit.**

ASHA Sathi is an offline-first, Hindi-first antenatal care (ANC) documentation companion built for rural ASHA community health workers in India. Workers speak naturally in Hindi or Hinglish during home visits, verify every extracted clinical number aloud before saving, queue records offline without mobile data, and close the monthly ANM verification loop with zero cloud AI APIs.

> **Prototype notice:** All beneficiaries, visit records, sync queues, ANM verification states, and claim counts are synthetic demonstration data. Verification models documentation review only — this application does not diagnose, prescribe, or submit real government claims.

![React](https://img.shields.io/badge/React-19-1F1D1A?style=flat-square&logo=react&logoColor=7C8CFF)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-1F1D1A?style=flat-square&logo=typescript&logoColor=7C8CFF)
![FastAPI](https://img.shields.io/badge/FastAPI-0.115-1F1D1A?style=flat-square&logo=fastapi&logoColor=7C8CFF)
![faster-whisper](https://img.shields.io/badge/faster--whisper-Hindi%20INT8-2F4BE8?style=flat-square)
![Docker](https://img.shields.io/badge/Docker-Compose-1F1D1A?style=flat-square&logo=docker&logoColor=7C8CFF)

![ASHA Sathi workflow: Today, Hindi Voice Capture, Spoken Confirmation, and ANM-Verified Claims](assets/homepage.png)

## Features

| Feature | What It Does & Why It Matters | Status |
|---|---|---|
| **Hindi / Hinglish Voice Capture** | Transcribes noisy rural Hindi and Hinglish visit summaries locally via RAM-only `faster-whisper` (`ukta-app/whisper-hindi-ct2`, INT8) + Silero VAD, with automatic browser speech, typing, and numeric keypad fallbacks. | Implemented |
| **Deterministic Clinical Extraction** | Parses blood pressure, gestational age, follow-up dates, symptoms, and IFA/TT medicines with exact transcript evidence spans and negation checks — unspoken fields stay missing and are never guessed. | Implemented |
| **Spoken Confirmation & 4-Tick Final Gate** | Reads every required clinical value back aloud in Hindi for explicit `हाँ / नहीं` confirmation, followed by four mandatory final-review acknowledgments before saving. | Implemented |
| **Offline Queue & Durable Storage** | Saves visits locally in versioned browser storage (`asha-sathi:v1`) with automatic legacy schema migration and queues updates cleanly across reloads when offline. | Implemented *(localStorage demo sync)* |
| **Offline Voice Assistant (ASHA-NLU v3)** | Answers read-only Hindi, Hinglish, and English navigation queries (daily counts, overdue follow-ups, claim blockers, patient lookup) in-browser in `< 15 ms` via a distilled 3-layer INT8 Mini-Transformer + Cross-Script NBSVM, while deterministically blocking clinical writes. | Implemented |
| **Longitudinal Patient Memory & Follow-Up Planner** | Summarizes prior confirmed visits, blood-pressure deltas (`118/76 -> 130/90`), and overdue/today/upcoming visit queues with inline Hindi audio read-back. | Implemented |
| **ANM Verification & Immutable Revisions (`r1 -> r2`)** | Flags `BP >= 140/90` and danger symptoms for ANM review, supports field-level correction requests, and stores resubmissions as immutable revisions with full field diffs. | Implemented *(demo role switcher)* |
| **Monthly Claim Readiness & Handoff Sharing** | Projects stage-by-stage ANC-1..ANC-4 claim readiness, surfaces blockers per visit, prevents duplicate revision claims, and exports a 1-tap structured WhatsApp/register summary. | Implemented *(synthetic claims)* |
| **Field Accessibility & Village Vocabulary** | Daylight-legible Buttercream and night Dark themes, 56 px one-hand targets, live `हिन्दी ⇄ English` switching, five synthesized Web Audio cues, reduced-motion support, and worker-approved local dialect words without model retraining. | Implemented |
| **Hospital Edition & ABDM / RCH Integration** | Adapted voice-to-EMR workflow for OPD intake and bedside nursing rounds, regional Indian dialect packs, and FHIR / ABDM (ABHA) server sync. | Planned |

## Quick Start

### Prerequisites

- **Docker path (recommended):** Docker Desktop (with Compose plugin and Buildx) and free host port `3000`. Internet access is needed only during the first image build to pull base images, packages, and the pinned public Hindi Whisper model (~248 MB).
- **Local dev path (optional):** Node.js 24 LTS (`.nvmrc`), npm 11+, and Python 3.12+ (only if running the local Whisper speech server outside Docker).
- **Secrets / API keys:** **None required.** The application starts cleanly without a `.env` file (optional non-secret runtime overrides are documented in [.env.example](.env.example)).

### Installation

```bash
git clone https://github.com/diyanarula15/ASHA_Sathi.git
cd ASHA_Sathi
```

### Running the Application

#### Option 1 — One-Command Docker Stack (Web + Local Hindi Whisper)

```bash
docker compose up --build
```

- **App URL:** http://localhost:3000 (serves the web app and proxies `/api/speech/*` to the speech container)
- **Speech readiness check:**
  ```bash
  curl http://localhost:3000/api/speech/status
  # {"available":true,"state":"ready","provider":"faster-whisper","model":"hindi-small"}
  ```
- **Stop:** Press `Ctrl+C`, then run `docker compose down`.

#### Option 2 — Local Development (Without Docker)

```bash
npm ci

# Frontend only (http://127.0.0.1:5173 — uses browser speech / typing / sample fallback):
npm run dev

# Frontend + local FastAPI Whisper server (http://127.0.0.1:8765):
# First time: pip install -r server/speech/requirements.txt
npm run dev:all
```

## Try It

Use this 2-minute walkthrough immediately after opening **http://localhost:3000** (or the live link **https://asha-sathi.vercel.app**):

- **Demo ASHA Profile:** Name `सरला यादव`, ASHA ID `482107` *(any fictional name and 4–10 digit ID works)*
- **Beneficiary:** `सुनीता देवी` (`P01 · घर 12 · ANC-3`)
- **Voice or Sample Input:** Click **नमूना चलाएँ** (Run sample) or speak in Hindi: `"सात महीने, BP 130 by 90, पैरों में हल्की सूजन, IFA दे दिया, एक हफ्ते बाद follow-up"`
- **Voice Assistant Query:** Tap **सहायक** (Assistant) and say or type `"मेरे पैसों का काम कहाँ रुका है?"` or `"आज का सारांश बताओ"`

```mermaid
flowchart LR
    A["Sign in (सरला यादव · 482107)"] --> B["Toggle Offline Demo in Settings"]
    B --> C["Open सुनीता देवी (P01) & speak or run sample"]
    C --> D["Confirm BP, months & date aloud (हाँ, सही है)"]
    D --> E["Tick 4 safety checks & save offline"]
    E --> F["Reconnect, verify in ANM Demo & view Claim"]
```

1. Toggle **ऑफ़लाइन डेमो** (Offline Demo) on in **Settings** to observe offline local queuing.
2. Open **सुनीता देवी (P01)** on **Today**, speak or tap **नमूना चलाएँ**, confirm each required field, tick all four checkboxes on **अंतिम जाँच** (Final Review), and save — reload the page to verify persistence across refreshes.
3. Disable **ऑफ़लाइन डेमो** to trigger sync, open **Settings → ANM डेमो** to verify the visit (or request a targeted `r1 -> r2` correction), then open **दावा** (Monthly Claims) to see `1 दावा-योग्य · 1 सत्यापित`.

## How It Works

ASHA Sathi keeps clinical data extraction strictly deterministic while running all speech and navigation intelligence locally:

1. **Local Hindi Speech Capture (`server/speech/`):** Bounded audio (`<= 8 MB`, `<= 61 s`) is decoded in RAM via PyAV, filtered with Silero VAD tuned for Hindi speech pauses, and transcribed with `faster-whisper` (`ukta-app/whisper-hindi-ct2`, INT8, Apache-2.0) using context-specific medical prompts. Audio is never written to disk.
2. **Deterministic Clinical Parser (`src/domain/parser/`):** Normalizes Devanagari and Hinglish numerals, extracts structured vitals with UTF-16 transcript evidence spans, resolves negated symptoms/medicines cleanly, and leaves unspoken fields empty rather than hallucinating defaults.
3. **Human Confirmation & Safety Rules (`src/domain/confirmation/`, `src/domain/rules/`):** Requires spoken/tap confirmation of every required value and four final acknowledgments before persistence, then applies versioned `demo-anc-v1` review flags (`BP >= 140/90`, bleeding, elevated BP with headache/blurred vision).
4. **Offline Voice Assistant (`src/domain/nlu/`):** Evaluates hard safety vetoes and deterministic rules first, then falls back to **ASHA-NLU v3** — a pure-TypeScript ensemble combining a distilled 3-layer INT8 Mini-Transformer (`1.30 MB` lazy chunk) with a Cross-Script Phonetic NBSVM and Hindi ASR repair, running completely offline in the browser.
5. **Durable Local Storage & Claim Projection (`src/services/persistence/`, `src/domain/claims/`):** Persists immutable revision logs (`r1 -> r2`) and an offline FIFO sync outbox under `asha-sathi:v1`, projecting monthly ANC-1..ANC-4 claim readiness in explicit IST (`Asia/Kolkata`).

Detailed algorithm notes live in [docs/NLU_AND_PARSER.md](docs/NLU_AND_PARSER.md).

## Architecture

```mermaid
flowchart TB
    subgraph Browser["Browser SPA (React 19 · TypeScript · Vite)"]
        UI["Field UI & Accessibility<br/>Today · Capture · Confirm · ANM · Claims"]
        Voice["Voice Orchestrator<br/>Local STT -> Web Speech -> Typed / Keypad<br/>Hindi TTS + 5 Web Audio Cues"]
        Domain["Pure Domain Engine (src/domain/)<br/>Clinical Parser · Safety Rules · Follow-Up & Claims"]
        NLU["ASHA-NLU v3 (Offline Pure-TS)<br/>Safety Vetoes + 3L INT8 Mini-Transformer + NBSVM"]
        Store["Persistence & Sync<br/>localStorage (asha-sathi:v1) · Schema Migration · Outbox"]

        UI --> Voice
        UI --> Domain
        UI --> NLU
        UI --> Store
        Domain --> Store
    end

    subgraph Edge["Reverse Proxy (Nginx :3000 / Vercel)"]
        Proxy["Static SPA + Same-Origin /api/speech/* Proxy"]
    end

    subgraph Speech["Speech Container (server/speech/ · Port 8000)"]
        API["FastAPI + PyAV (RAM-only decode)"]
        Whisper["faster-whisper INT8 + Silero VAD<br/>ukta-app/whisper-hindi-ct2 (Apache-2.0)"]
        API --> Whisper
    end

    Voice -->|"POST /api/speech/transcribe (audio <= 8MB)"| Proxy
    Proxy --> API
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for module boundaries, security headers, and deployment topology.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript 5.9, Vite 8, Tailwind CSS |
| Local Speech Server | Python 3.12, FastAPI, Uvicorn, PyAV, `faster-whisper` (CTranslate2 INT8), Silero VAD |
| Speech Weights | `ukta-app/whisper-hindi-ct2` (`vasista22/whisper-hindi-small` CT2 INT8, Apache-2.0) |
| Offline Voice NLU | Pure TypeScript 3-Layer INT8 Mini-Transformer (distilled from BGE-M3) + Cross-Script NBSVM |
| Clinical Extraction | Pure TypeScript deterministic bilingual parser, normalizer, and `demo-anc-v1` rule engine |
| Persistence & Sync | Browser `localStorage` (`asha-sathi:v1`) with strict schema validation and FIFO offline outbox |
| Container & Hosting | Docker Compose + Nginx (`web` + `speech`), Vercel (production SPA + Container Function) |
| Testing | Vitest, React Testing Library, Playwright, Python `unittest`, ESLint |

## Testing

```bash
npm run typecheck                                   # Strict TypeScript check (0 errors)
npm run lint                                        # ESLint --max-warnings 0 (0 warnings)
npm run test                                        # 48 unit, parser, NLU & invariant suites (1,268 tests)
npm run test:integration                            # 30 UI, persistence, sync & ANM suites (233 tests)
python3 -m unittest server/speech/test_app.py       # 29 speech server protocol & RAM-decode tests
```

Verified locally:
- **Static checks:** `npm run typecheck`, `npm run lint`, and `npm run build` pass with zero errors and zero warnings.
- **Speech server (`server/speech/test_app.py`):** 29 / 29 tests passing (`0.41 s`), verifying bounded RAM decoding, same-origin enforcement (`403`), cancellation draining, and model resolution.
- **ASHA-NLU v3 (`tests/unit/lightweight-nlu.test.ts`):** 9 / 9 tests passing, including warm inference latency `< 15 ms` per utterance and zero false accepts on blocked/unsafe clinical commands.
- **Domain safety invariants (`tests/unit/`):** Verified across 240 randomized multi-step operation seeds.

Full testing instructions and Playwright E2E commands are documented in [docs/TESTING.md](docs/TESTING.md).

## Problem Statement Coverage

| Requirement | Implementation | Status |
|---|---|---|
| Hands-free Hindi / Hinglish doorstep capture | Local `faster-whisper` Hindi INT8 + Silero VAD with Web Speech & typed/keypad fallbacks | Implemented |
| Prevent hallucinated clinical vitals | Deterministic parser with evidence spans, negation handling, spoken read-back, and 4-tick final lock | Implemented |
| Work reliably in zero-signal rural dead zones | Offline-first browser persistence (`asha-sathi:v1`), Offline Demo mode, and FIFO outbox queue | Implemented *(simulated sync)* |
| Protect ASHA monthly ANC incentives | ANM verification dashboard, `r1 -> r2` correction loop, and ANC-1..ANC-4 claim readiness tracker | Implemented *(synthetic data)* |
| Zero secret keys & one-command judge startup | `docker compose up --build` exposes app on port `3000` with baked Apache-2.0 weights and no `.env` | Implemented |
| Public GitHub + live deployment + `.env.example` | Public repo, [.env.example](.env.example), and live HTTPS deployment on Vercel (SPA + speech container) | Implemented |

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — System layers, persistence migration, RAM-only speech bounds, and deployment topology
- [docs/NLU_AND_PARSER.md](docs/NLU_AND_PARSER.md) — Deterministic clinical parser rules and ASHA-NLU v3 offline ensemble design
- [docs/TESTING.md](docs/TESTING.md) — Full test commands, suite coverage, and Docker smoke verification
- [server/speech/licenses/NOTICE](server/speech/licenses/NOTICE) — Third-party model and runtime license attributions
- [docker-compose.yml](docker-compose.yml) and [.env.example](.env.example) — Container orchestration and optional runtime settings

## Demo & Submission

- **Live Deployed App (HTTPS + Live Hindi Whisper):** https://asha-sathi.vercel.app
- **Source Repository:** https://github.com/diyanarula15/ASHA_Sathi
- **Pitch Deck (PDF):** Exported from the local pitch deck (`ASHA_Sathi_Pitch.pptx`) covering problem statement, target user scale, dependencies/fallbacks, architecture, impact, and launch plan
- **Demo Video (YouTube):** *Add unlisted YouTube walkthrough link (<= 3 minutes) before final submission*

## Team

- **Diya Narula** — Product engineering, frontend architecture, speech & NLU integration, deployment
- **Rachit Bhandari** — Engineering & collaboration

## Contributing

1. Fork or branch from `main`.
2. Run `npm run typecheck`, `npm run lint`, `npm run test`, and `python3 -m unittest server/speech/test_app.py` before opening a pull request.
3. Keep all fixtures strictly synthetic — never commit real patient data or audio recordings.

## License

This project is a hackathon prototype repository. Third-party speech model and runtime licenses (Apache-2.0 for `ukta-app/whisper-hindi-ct2` / `vasista22/whisper-hindi-small` and MIT for `faster-whisper` / OpenAI Whisper / Silero VAD) are documented in [server/speech/licenses/NOTICE](server/speech/licenses/NOTICE).
