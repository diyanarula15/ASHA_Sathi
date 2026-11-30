# Testing & Verification

## Automated Test Commands

Run from the repository root after `npm ci`:

```bash
# Static checks
npm run typecheck                                   # Strict TypeScript (tsconfig.app.json + tsconfig.node.json)
npm run lint                                        # ESLint with --max-warnings 0

# Automated test suites
npm run test                                        # 48 unit, domain, parser, NLU & invariant test files
npm run test:domain                                 # Phase 2 domain integration & clinical parser benchmarks
npm run test:integration                            # 30 React UI, persistence, sync, ANM & P0-P2 suites
npm run build                                       # Full typecheck + production Vite bundle

# Local Hindi Whisper speech server tests (Python 3.12+ with server/speech/requirements.txt)
python3 -m unittest server/speech/test_app.py       # 29 protocol, RAM-decode, VAD & origin-guard tests

# End-to-end Playwright browser suites (requires Chromium)
npm run test:e2e -- tests/e2e/phase5.spec.ts
npm run test:e2e -- tests/e2e/phase6.spec.ts
```

## Coverage Areas

| Suite | Scope |
|---|---|
| `tests/unit/` | Bilingual Hindi/Hinglish clinical parser, ASR repair, negation guards, confirmation state machine, ASHA-NLU v3 inference & latency (`lightweight-nlu.test.ts`), follow-up planner, monthly claims, local vocabulary, and 240 randomized multi-step safety invariant seeds |
| `tests/domain-integration/` | End-to-end deterministic extraction benchmarks across noisy Hindi/Hinglish transcripts and ANM review rule flags |
| `tests/integration/` | Full React workflow, `localStorage` durability and legacy v1 schema migration, offline queue/sync simulation, ANM verification and revision-bound corrections (`r1 -> r2`), hands-free voice orchestration, and WhatsApp/register summary sharing |
| `server/speech/test_app.py` | Bounded RAM audio decoding (`<= 8 MB`, `<= 61 s`), same-origin enforcement (`403`), request cancellation draining, status retries, and pinned model resolution |
| `tests/e2e/` | Multi-screen Chromium journeys across ASHA capture, offline save, ANM review, and responsive mobile viewports |

## Verified Docker Smoke Check

```bash
docker compose up --build
curl http://localhost:3000/healthz
# ok
curl http://localhost:3000/api/speech/status
# {"available":true,"state":"ready","provider":"faster-whisper","model":"hindi-small"}
```
