# ASHA Sathi — Application Flow & Interaction Specification

**Version:** 1.2 | **Audience:** Frontend, domain and QA | **Companion:** [Technical requirements](01_TECHNICAL_REQUIREMENTS.md)

## 1. Navigation and personas

Mobile-first, no login, synthetic demo. ASHA is the default role. Bottom tabs: Today (due list), Visits (history/queue), Claim (monthly draft). An explicitly labeled `ANM demo` switch sits in settings/header, not a fake authenticated login. ANM uses a separate review list and detail screen, with a return-to-ASHA action. Settings includes offline simulation, consent, browser STT status and reset. While in an active capture, hide bottom navigation or guard it with keep/discard confirmation. A back action never silently deletes progress.

| Screen ID | Screen | Main action | Exit |
|---|---|---|---|
| S01 | Due list | Select beneficiary card | S02 / S03 |
| S02 | Voice consent (first use) | Allow / type instead | S03 |
| S03 | Capture | Start/stop mic; type; sample | S04 |
| S04 | Extracted fields | Review candidate states | S05 or S06 |
| S05 | Number/date confirmation | Yes / no / correct | S05 / S06 / S07 |
| S06 | Missing/invalid field prompt | Respond by voice or manual | S05 / S06 / S07 |
| S07 | Final review | Confirm identity and save | S08 |
| S08 | Saved receipt | Back to today / visit details | S01 / S09 |
| S09 | Visits/history | Inspect status or retry sync | S08 / S01 |
| S10 | Monthly draft claim | Inspect counts and statuses | S09 |
| S11 | ANM review queue | Open visit | S12 |
| S12 | ANM visit detail | Verify record | S11 |
| S13 | Settings | Offline simulation / consent / reset | previous |

## 2. Primary journey

```mermaid
flowchart TD
  A[Select beneficiary] --> B{Voice consent granted?}
  B -->|No| C[Explain and request permission]
  B -->|Yes| D[Capture ready]
  C -->|Allow| D
  C -->|Decline| E[Manual or sample]
  D --> F[Start mic and listen]
  D --> E
  F --> G[Stop and finalize transcript]
  E --> G
  G --> H[Extract fields]
  H --> I{Present values need confirmation?}
  I -->|Yes| J[Read back one value]
  J -->|Yes| I
  J -->|No or invalid| K[Correct targeted field]
  K --> I
  I -->|No| L{Required fields missing or invalid?}
  L -->|Yes| M[Ask one question]
  M --> K
  L -->|No| N[Review details and flags]
  N --> O{Explicit save and valid record?}
  O -->|No| N
  O -->|Yes| P[Local saved receipt]
  P --> Q[Queue and simulated sync]
  Q --> R[ANM review]
  R --> S[Verify]
  P --> T[Monthly recorded count]
  S --> U[Claim-ready verified count]
```

### S01 — Due list

Header `आज की मुलाक़ातें` with count and clearly labeled simulated offline status. Show eight cards, Hindi names, husband's name, distinct household/lane number with icon, ANC stage label (ANC-1 to ANC-4, from the due list) and due date. Duplicate Sunitas visible with distinguishing names. Tapping card opens selected identity context; no microphone starts. If a working draft exists, offer resume or discard before selecting a different patient. A saved visit updates completion state for its mock due item, but repeat visits can be started explicitly with a new visit ID; do not mark a real government task complete.

### S02 — Consent

Explain microphone use in Hindi, including browser vendor transmission when online, and that the app does not save audio. E.g. `रिकॉर्डिंग आपकी अनुमति से होगी। ऑनलाइन पहचान के लिए आवाज़ सेवा को भेजी जा सकती है। ऐप आवाज़ सेव नहीं करता।` Show `अनुमति दें` and `लिखकर भरें`. No real patient data; demo disclaimer remains visible. Only after Allow and a capture action request browser permission. If denied, route to manual/sample without repeated OS prompts. Consent can be revoked in settings; revoke stops capture immediately. The first mic tap after consent requests browser permission; if denied, do not re-prompt automatically.

### S03 — Capture

Persistent identity header (name, husband, household number, ANC stage). Prompt `बोलिए, जैसे ANM को बताती हैं।` One primary mic button; inactive, connecting, listening, stopping, processing and error states. Show actual recording state, elapsed time and a sound-detected indicator (`आवाज़ आ रही है` / `आवाज़ नहीं आ रही`) driven by recognition sound/speech events, not a volume bar; live transcript from browser interim results when emitted, or listening indicator if none. Mode labels: `ब्राउज़र पहचान (Chrome)`, `नमूना`, `लिखकर भरें`. Stop on second tap or 3 seconds of silence after the last result. If the browser ends recognition at a pause while the session is still active, restart it quietly and keep appending final segments without duplicating them; never restart after a manual stop or a permission error. Cap at 60 seconds; 8-second no-speech timeout. TTS prompt finishes before mic starts; stop or cancel on navigation or page hiding. Allow manual and labeled `नमूना चलाएँ` sample. Sample populates the example text, never bypasses parser/confirmation and is marked as sample.

### S04 — Extracted fields

Six cards: BP, months, follow-up, symptoms, medicines given, notes. Each shows value or explicit missing/unknown state, evidence snippet on expansion, state icon/text and Edit. Show all fields, not just successes. No fake percentages. BP `130/90` and `7 महीने` are candidates, not accepted facts. Next action `जानकारी की पुष्टि करें`. If no fields parsed, show retry and retain previous transcript; offer manual after failure limit.

### S05 — Confirm values

One prompt at a time: `BP एक सौ तीस बाय नब्बे। सही है?` Pair shown as large `130 / 90`. Spoken and written prompt text comes from the Hindi number-words helper. Yes and No buttons remain available even if speech synthesis fails. After TTS finishes, accept mic response in current yes/no state or tap. `हाँ` confirms exact value/version; `नहीं` starts correction. `हाँ नहीं`, silence or unrelated response must not advance. Read gestational months and follow-up date (not merely duration) as separate prompts. New field from a missing-field question goes through this same flow. Manual corrections invalidate old confirmation; replay new value.

### S06 — Targeted missing/invalid questions

Priority BP, months, follow-up. Only one question visible: `BP दोबारा बोलिए`, `गर्भ कितने महीने का है?`, `अगली मुलाक़ात कब है?`. Parse answer only for requested field; keep unrelated information in notes or ask before applying changes. Preserve confirmed fields. Use keypad for BP/months, date picker/text for follow-up, typed full summary for broader failure. Two failed attempts max before exposing manual controls; rejected number gets one voice correction retry. Explicitly confirm manual value with Yes.

### S07 — Final review and save

Show patient identity, full structured record, notes, confirmations, and review flag reasons with coral icon. Button `पुष्टि करके सेव करें` is disabled until required fields valid and confirmed. Final tap acknowledges patient identity and optional information; no auto-save of a completed visit. A working snapshot may be stored separately. Flag wording: `ANM की समीक्षा के लिए चिह्नित`; avoid diagnosis or a reassuring “safe” verdict. Show existing-care-procedure notice on flagged screens, not a claim that the ANM has been notified. Any correction returns to confirmation for affected field, with rules recomputed.

### S08–S10 — Save, history and monthly claim

On successful durable write, announce `मुलाक़ात सेव हो गई।` Receipt distinguishes queued locally from simulated synced. Show visit ID, date, review flag status and next action. On storage failure, stay on review with Retry; no success audio.

Visits lists saved records, with distinct sync and verification statuses (e.g. `फ़ोन में सेव`, `डेमो सिंक`, `ANM समीक्षा बाकी`, `सत्यापित`). Failed sync stays visible. Offline toggle is simulation; when online, drain queue, upsert once, acknowledge, then update state. Actual network availability and browser STT availability shown separately. Monthly claim shows current IST month, saved visits by ANC stage (ANC-1 to ANC-4), queued/sync-failed count, pending ANM count, verified count and blank amount (`—`). Only verified are claim-ready; no actual submission/pay status. Filter history by month/status if feasible.

### S11–S12 — ANM review

Demo supervisor view shows only simulated remote records. Pending flagged first, then pending unflagged, oldest first; verified history separate. Detail shows identity, confirmed values, optional evidence, reason codes in plain language, date, source and revision. `सत्यापित करें` verifies the displayed record (single revision in MVP); repeated tap is harmless. Do not hide flags after verification; verification confirms documentation, not diagnosis. Offline unsynced records are not visible in this view. P1 request-correction returns a new draft revision, invalidates relevant confirmations and old verification; otherwise saved records remain immutable.

## 3. State machine and invariants

| Current state | Event | Next state / action |
|---|---|---|
| idle | select patient | consent_required or ready; lock beneficiary ID |
| ready | mic tap | connecting, then listening if authorized |
| listening | stop/silence/max duration | finalizing; stop recognition once |
| listening | unsupported / `not-allowed` | error; typed/sample offered, no permission retry loop |
| listening/finalizing | error/cancel | recoverable error; preserve text; release resources |
| finalizing | final transcript for current session | extracted; parse once |
| ready/error | typed/sample submit | extracted via same parser |
| extracted | review candidates | confirming or asking_missing |
| confirming | explicit yes | next confirmation or asking_missing/review |
| confirming | no/invalid | correcting; reset current field confirmation |
| correcting/asking_missing | valid value | confirming for that field |
| correcting/asking_missing | second failure | manual field entry |
| review | edit | confirming or asking_missing; invalidate affected version |
| review | save (valid) | saving; atomic snapshot/outbox write |
| saving | storage success | saved receipt |
| saving | storage error | review with retry, no success |
| saved | sync attempt | queued → syncing → synced or failed |
| synced | ANM verify | verified current revision |
| any active session | discard/reset | cancel and ignore late events; clear working draft |

Invariants: one active capture; patient ID immutable within draft; no async event can mutate another session; one save per draft ID; no unconfirmed required fields in saved records; sync and verification separate; flags do not block confirmed save; no claim count for working drafts; no diagnosis output. Refresh restores working text/candidates, never resumes microphone automatically. After reset, old callbacks are invalid.

## 4. Failure routes

| Scenario | User-facing message/action | Data rule |
|---|---|---|
| Noisy or empty speech | `आवाज़ साफ़ नहीं आई। फिर बोलिए।` Retry | Keep finalized text and confirmed fields; interim text requires explicit typed submission |
| Browser STT unavailable or offline | Offer typed/sample | No live capture or queued audio |
| Mic blocked/unsupported | Manual text, keypad, sample | Do not loop permission requests |
| Speech synthesis unavailable | Show large written prompt and taps | Confirmation still required |
| BP 13/90 | `BP दोबारा बोलिए।` | Reject candidate, preserve evidence, do not clamp |
| Two BP readings | Ask which reading to record | No arbitrary selection |
| Network lost mid-utterance | Final unavailable; retain interim text in editable typed box; offer typed/sample | Parse only explicitly submitted typed text; no raw audio queue |
| Browser ends recognition at a pause | Silent restart while session active; transcript keeps growing | Append each final segment once; restart cap; no restart after stop or permission error |
| Reload while recording | Restore draft, ready to resume | No capture on load |
| Save double tap | One receipt | Idempotent by visit ID |
| Sync fail | Queued/failed and Retry | Do not lose record or mark synced |
| Storage quota/corruption | Explicit recovery error | No success; no silent reset |
| User switches patient | Resume/discard dialog | Never transfer clinical content |

## 5. Demo walkthrough (repeatable)

1. Reset demo; select first Sunita (Ramesh). Allow consent and browser mic permission; show mic or clearly labeled sample.
2. Speak/play the submitted sample `Saat mahine, BP 130 by 90, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.` Hear `BP एक सौ तीस बाय नब्बे। सही है?`, confirm BP, 7 months and resolved date. Review shows `ANM की समीक्षा के लिए चिह्नित` with reason `BP सीमा तक पहुँचा` (diastolic 90 meets the threshold; a flag, not a diagnosis). Save with offline simulation on. (Optional: `BP 120 by 80` shows a record with no flag, which is not a clinical clearance.)
3. Show queued history and monthly recorded count; ANM queue does not yet contain it. Switch online; simulated sync once; verify as ANM; claim-ready count increments once.
4. Second demo: select other Sunita; enter `BP 150 by 100, sir dard`. Confirm BP, answer missing months and follow-up; see both BP and symptom-combination reasons. Save or show blocked save until fields complete.
5. Start new draft; enter `BP 13 by 90`. Reject, retry, then keypad if necessary; show confirmation required. If SpeechRecognition is unsupported or offline, use the labeled sample; do not claim live voice.

Narration rule: describe live voice as browser speech recognition that needs a connection. On-device recognition using Bhashini-compatible models and offline voice are planned production capabilities, not features of this demo. Do not claim the app launches offline.

## 6. Implementation choices

Screen IDs, navigation, exact state names, stable confirmation order, date picker and ASHA/ANM switch are proposed UI decisions. The revised browser-only MVP flow is preserved. Demo uses ANC only (stages ANC-1 to ANC-4), the submitted 130/90 sample is flagged, no actual remote sync or clinical action. See technical requirements for browser STT and medical validation limitations.
