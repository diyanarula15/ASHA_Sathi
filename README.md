# ASHA Sathi

Hindi-first, mobile-first ANC documentation prototype using **fictional beneficiaries only**. This repository currently implements the Phase 0/1 application foundation from the five v1.2 specifications in [docs](docs/01_TECHNICAL_REQUIREMENTS.md).

Use **Node.js 24 LTS** (tested version **24.11.1**, pinned in `.nvmrc`) and npm 11 or later. No environment variables, API keys, backend or vendor SDKs are needed.

```bash
nvm install
nvm use
npm ci
npm run dev
```

Open the printed localhost URL, normally `http://127.0.0.1:5173`. The server binds to localhost; do not use an ordinary LAN HTTP URL for device microphone testing. Production output is static and belongs on HTTPS.

```bash
npm run build             # Typecheck, then build static assets into dist/
npm run preview           # Preview production output on localhost:4173
npm run lint
npm run typecheck
npm run test              # Foundation domain and speech unit tests
npm run test:integration  # Foundation UI integration tests
npx playwright install chromium  # Once per machine for browser tests
npm run test:e2e          # Foundation browser tests only; starts the dev server
```

The dependency lockfile is included with exact direct package versions. `npm ci` installs that lockfile. Browser tests require a Playwright Chromium download; they do not call a speech vendor. If an existing compatible Chromium is used for local verification, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to its executable; normal setup needs no override.

## Current implementation boundary

Phase 0/1 covers tooling, shared contracts, fictional fixtures, due-list selection, isolated in-memory working drafts, application navigation, consent and capture foundations, and replaceable speech interfaces with deterministic test adapters. The microphone action is unavailable in the main application. A working draft is **not a completed or durably saved visit**, and reloading clears this phase's in-memory state.

Parsing, numeric confirmation, clinical review rules, completed-visit saves, persistent draft recovery, synchronization, functional ANM verification and monthly claim aggregation belong to later phases. Empty destinations describe their current availability. No real government submission, payment calculation, authentication or medical advice exists.

The automated suites cover foundation acceptance FND-01–21 only. They do not execute or claim the later parser/save/sync journeys E01–E11 from the full testing guide. Tests inject 27 November 2026 in IST; the running due list uses the current IST date. Original root specifications are preserved, with identical copies in `docs/`.

## Browser and data limitations

Browser Web Speech API is the only planned live recognition path. API presence alone does not prove `hi-IN`, microphone permission or vendor connectivity. Recognition may need internet and may send audio to the browser vendor. The application stores no audio. Consent is separate from browser microphone permission and never starts recognition automatically.

Hindi speech synthesis depends on installed browser/device voices; written Hindi remains available. Core fonts use local Devanagari-compatible system fallbacks with no external font request. Actual browser network state is shown separately from simulated offline mode. No service worker or offline launch/reload capability is implemented.

Use synthetic data only. This prototype is unsuitable for real patient records or clinical decisions. See [browser feasibility](qa/browser-feasibility.md) and the [Phase 0/1 evidence report](qa/phase-01-report.md) for actual checks, device limitations and remaining work. Physical Android speech testing must be completed before any claim that live recognition works.

For a separate manual capability investigation, open `http://127.0.0.1:5173/speech-spike.html` after starting the dev server. It requires its own consent and explicit Start, logs actual browser events in memory, and does not implement production restarts or structured record processing. Follow the procedure in the browser feasibility report; use HTTPS or device localhost when testing a physical phone.
