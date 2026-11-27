# Browser speech feasibility — Phase 0

Observed 27 November 2026. Synthetic-data-only investigation; no audio captured or stored.

## Actual environment and evidence

- macOS Darwin 25.5.0, Apple Silicon (`darwin arm64`).
- Cached Playwright Chromium 159.0.8154.6, headless. The browser's reduced user-agent reports `HeadlessChrome/159.0.0.0`.
- Isolated page `/speech-spike.html`, served at `http://127.0.0.1:5183` for the probe; HTTP 200. The temporary server and browser were closed after the probe.
- Raw observation: [browser-capabilities.json](browser-capabilities.json), timestamp `2026-11-27T14:13:22.565Z`.
- Browser was inspected after a bounded two-second voice-list wait. No recognition start, microphone permission request, vendor call or TTS playback was performed.
- No physical Android Chrome device is exposed to this task; `adb` is unavailable. Headless desktop results cannot establish Android behavior.

## Findings

| Check | Status | Actual result / limitation |
|---|---|---|
| Isolated localhost page | PASS | HTTP 200; `isSecureContext === true`. |
| Recognition feature detection | PASS | Standard API present in the observed browser. Unit tests separately exercise standard, prefixed and missing APIs without constructing a recognizer. Presence does not prove recognition works. |
| Consent before start | PASS | Spike Start button disabled without explicit consent; initial log confirms no recognition or synthesis started. |
| Actual browser network indicator | PASS | `navigator.onLine === true` at observation time. This does not prove vendor-service connectivity. |
| Synthesis API and Hindi voice enumeration | PASS | 180 voices enumerated; Hindi `Lekha`, `hi-IN`, `localService: true`. This establishes availability in this desktop browser only. |
| Hindi TTS audible playback | NOT TESTED | No playback was started; audible quality and device speech events require a human check. |
| `hi-IN` recognition with actual synthetic speech | BLOCKED | Physical Android/microphone test unavailable. API presence does not establish Hindi support. |
| OS microphone permission allow/deny | BLOCKED | No interactive physical-device permission test. No permission grant was fabricated. |
| Android Chrome on HTTPS or localhost | BLOCKED | Desktop localhost is observed; physical Android secure-origin behavior remains unverified. Ordinary LAN HTTP is not a substitute for a secure device origin. |
| Hindi / English code switching | BLOCKED | No real utterance used. |
| Natural-pause end behavior | BLOCKED | No live recognition run; Android early-end/restart behavior unknown. |
| Actual interim and final transcripts | BLOCKED | Fake adapter tests are deterministic contract tests, not vendor recognition results. |
| Actual browser sound/speech events | BLOCKED | Spike can log `soundstart`, `soundend`, `speechstart`, `speechend`; no audio run performed. |
| Session isolation and cancellation contract | PASS | Automated fake-adapter tests verify timer cleanup, stale session rejection, bounded stop and deterministic events. |

No FAIL result was observed in the checks actually executed. BLOCKED and NOT TESTED rows remain outstanding and must not be presented as a successful live integration.

## Manual spike procedure

Start the documented development server and open `/speech-spike.html`. On an actual device, use HTTPS or a valid device-localhost tunnel. Use fictional utterances only. Review the browser-processing disclosure, explicitly check consent, then tap Start. Record device/browser, network, permission outcome, original synthetic utterance, actual interim/final text, natural-pause ending and sound/speech events. Start the Hindi TTS test separately if a Hindi voice is listed. Stop, cancel, revoke consent or hide the page to check cleanup. The spike makes no automatic restarts and does not parse or persist transcripts.

The application foundation keeps live recording unavailable. This isolated investigation is not a production voice workflow.

## Preserved Phase 4 obligations

Implement and verify controlled recognition restarts, finals deduplicated by run/result index, three-second silence heuristic, eight-second no-speech timeout, 60-second maximum session, bounded restarts and consecutive-failure limits. Never restart after manual stop, cancellation or permission denial. Use browser sound/speech events for a sound-detected indicator; never open a second microphone stream for a volume meter. Bind callbacks to the active session, clean up all timers/resources, and exclude synthesis while capturing. Parse actual final transcripts only; interim recovery requires explicit typed submission. Actual/simulated offline and unsupported/denied cases must offer labeled alternatives. No audio persistence, vendor SDK, token service or on-device/offline-voice claim.
