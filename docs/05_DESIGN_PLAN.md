# ASHA Sathi — UX/UI Design Plan

**Version:** 1.2 | **Design direction:** Quiet, trustworthy, Hindi-first, voice-led | **Status:** Proposed design specification, not rendered or implemented UI

Companions: [App flow](02_APP_FLOW.md) and [Technical requirements](01_TECHNICAL_REQUIREMENTS.md).

## 1. Design objective

The experience must feel like a short conversation with a familiar documentation assistant, not a complicated government register. The ASHA should be able to select a patient, speak naturally, understand what was captured, correct mistakes and confidently save in a few clear steps. The interface supports low-end Android phones, limited digital literacy, outdoor visibility and one-handed use. Voice is primary but never the only path.

Principles: one dominant action per step; identity visible; Hindi first; explicit state and feedback; no decorative complexity; no reliance on color alone; no false clinical reassurance; never hide uncertainty. ANM interface is review-oriented, not a clinician diagnostic console.

## 2. Visual design system

### Color tokens (proposed hex values)

| Token | Hex | Usage |
|---|---|---|
| canvas | `#F7F8F3` | Warm off-white app background |
| surface | `#FFFFFF` | Cards, sheets, forms |
| primary | `#176B60` | Main CTA, active navigation, mic idle |
| primary-pressed | `#11564D` | Pressed CTA |
| primary-soft | `#DCEFE9` | Selected/confirmed backgrounds |
| ink | `#18312E` | Main text |
| muted | `#52635F` | Secondary text on light surfaces |
| border | `#D6DFDA` | Nonessential dividers/card outlines |
| control-border | `#778A84` | Essential input outline |
| coral | `#B64A3B` | Review flags/error text and icons |
| coral-soft | `#FBE7E2` | Review flag background |
| amber | `#815610` | Needs confirmation/queued status text |
| amber-soft | `#FFF0D3` | Confirmation/queue backgrounds |
| focus | `#195CB3` | Keyboard focus outline |

White on primary and dark text on soft backgrounds; verify rendered WCAG AA contrast (4.5:1 normal text, 3:1 large text and relevant graphical controls). Coral means review or error only with distinct icon and text, never emergency diagnosis. Do not use gradients, glassmorphism, neon effects, heavy shadows or tiny gray text. Soft teal is the overall brand, deep teal is the accessible interaction color.

### Typography, spacing and components

- Prefer device-native Hindi-capable font stack (`Noto Sans Devanagari` if locally available, `system-ui`, sans-serif); no blocking network fonts. Optional bundled subset only if needed and licensed. Hindi text line-height 1.5–1.65; avoid clipping vowel marks.
- Page heading 26–28 px semibold, section 22 px, body/field label 18 px, values 24 px, BP read-back 36–44 px tabular digits; English subtitle 14–16 px secondary, never sole source of information.
- Use 4/8 px spacing scale: 16 px screen gutter, 16 px card padding, 12 px between cards, 24 px sections. Radius 12–16 px cards, 16 px buttons; no excessive pills.
- Minimum tap area 56×56 CSS px; 60 px full-width primary buttons; large mic 96–112 px. Separate Yes/No controls by 12 px; keypad buttons 64 px min height. Back and settings also 56 px targets.
- Icons: consistent simple outline style; mic, stop, calendar, people, check, edit, alert, cloud-off, clipboard. Always pair critical icons with Hindi text. No icon-only primary actions.
- Layout: centered phone column max 480 px, width 100%, desktop outside canvas neutral background; 320 px minimum supported viewport, safe-area bottom padding, flexible heights and scroll, no fixed height that clips Hindi or keyboard. Use `100dvh` progressively; bottom CTA respects keyboard.

## 3. Information architecture

```text
ASHA Sathi
├── आज / Today
│   ├── Due beneficiary list
│   └── Select → Consent → Capture → Confirm → Review → Save
├── मुलाक़ातें / Visits
│   ├── Saved history / sync status
│   └── Visit details
├── दावा / Claim
│   └── Month summary / recorded vs verified
└── Settings
    ├── Offline simulation / browser STT status / consent / reset
    └── ANM demo → Review queue → Record detail → Verify
```

Bottom nav has three large destinations outside active capture. Capture uses back + persistent patient header + progress (“जानकारी बोलें”, “पुष्टि करें”, “सेव करें”) rather than global navigation. ANM switch explicitly labeled demo; no fake login.

## 4. Screen-by-screen layout specifications

### D01 — Today / due list (S01)

Top: brand wordmark `ASHA Sathi` with simple mic/health-document icon, date, connection/status text. Heading `आज की मुलाक़ातें`, count, compact helper `जिससे मिली हैं, उसे चुनें।` Cards vertically stacked, tappable full area. Name 22 px bold, husband's name 18 px, ANC stage (e.g. `गर्भावस्था जाँच · ANC-2`) and due date, arrow/right action. Two Sunitas both visible with different husbands and prominent distinct household/lane numbers with a house icon (e.g. 12 and 27). No ambiguous avatar-based identification, no patient photos. Completed mock task gets text label; do not remove from history. Bottom tabs.

```text
┌─────────────────────────────┐
│ ASHA Sathi       [सेटिंग्स] │
│ ऑनलाइन · डेमो               │
│ आज की मुलाक़ातें (8)         │
│ जिससे मिली हैं, उसे चुनें।  │
│ ┌─────────────────────────┐ │
│ │ सुनीता देवी              │ │
│ │ पति: रमेश · घर 12         │ │
│ │ गर्भावस्था जाँच ANC-3 · आज ›│ │
│ └─────────────────────────┘ │
│ [अन्य लाभार्थी कार्ड ...]    │
│ आज     मुलाक़ातें     दावा   │
└─────────────────────────────┘
```

### D02 — Consent (S02)

Simple full-screen sheet or accessible modal, microphone outline, Hindi disclosure of cloud processing and no app audio storage, synthetic demo notice. Primary Allow, secondary type instead. No preselected consent or pressure language. Consent revocation available in settings. Hindi clause: `आवाज़ पहचान ब्राउज़र की सेवा से होती है; ऐप ऑडियो सेव नहीं करता।` Do not rely on audio to communicate consent.

### D03 — Capture (S03)

Identity header name + husband + household number + ANC stage, progress step 1 of 3. Central large mic circle, instruction `बोलिए, जैसे ANM को बताती हैं।` Actual recording uses visible stop square plus `रिकॉर्डिंग चल रही है`; recording status and elapsed time; a sound-detected chip below the mic (`आवाज़ आ रही है` with filled dot / `आवाज़ नहीं आ रही` with hollow dot), driven by recognition sound/speech events. It is on/off, not a volume bar, and is never animated as a fake waveform. Silent recognition restarts at pauses are invisible to the user: recording state and transcript stay continuous. Below: transcript surface, wraps and scrolls; state `सुन रहे हैं` if no partial yet. Secondary controls `लिखकर भरें` and `नमूना चलाएँ` with sample badge/label. Input mode visible: `ब्राउज़र पहचान · ऑनलाइन`, `नमूना`, `लिखकर भरें`. Avoid fake waveforms in actual app. If permission or browser STT fails, show inline recovery.

```text
┌─────────────────────────────┐
│ ‹ वापस          चरण 1 / 3   │
│ सुनीता देवी · पति: रमेश      │
│ गर्भावस्था जाँच               │
│                             │
│ बोलिए, जैसे ANM को बताती हैं │
│           ( MIC )            │
│       [elapsed time]          │
│     ● आवाज़ आ रही है          │
│       बोलना शुरू करें        │
│ ┌─────────────────────────┐ │
│ │ आपने कहा ...             │ │
│ └─────────────────────────┘ │
│ [लिखकर भरें] [नमूना चलाएँ]  │
└─────────────────────────────┘
```

### D04 — Extracted field review (S04)

Six vertical cards: BP, months, follow-up, symptoms, medicines, notes. Each has icon, Hindi label, small English subtitle, large value, text status and Edit. Status missing = neutral outline/question mark; invalid = coral error; ambiguous = amber question; needs confirmation = amber; confirmed = teal/check. Unknown optional field explicitly `नहीं बताया गया`, not `कोई लक्षण नहीं`. Evidence accessible by expand, not cluttering main view. Bottom CTA `जानकारी की पुष्टि करें`.

### D05 — Number confirmation (S05)

Focus screen, not crowded form. Identity header, step count, speaker replay button with text `फिर सुनें`, large BP `130 / 90`, spoken/written prompt in Hindi number words (`एक सौ तीस बाय नब्बे`). Two equal wide controls `हाँ, सही है` and `नहीं, बदलें`, distinguish via text/icon, not green/red alone. Mic response optional with clear listening state after TTS ends. Confirmed values use brief check feedback (150–200 ms, reduced motion safe), then next prompt. Do not auto-advance on uncertain speech.

```text
┌─────────────────────────────┐
│ सुनीता देवी · पति: रमेश      │
│ पुष्टि 1 / 3                 │
│                             │
│       ब्लड प्रेशर             │
│         130 / 90             │
│    एक सौ तीस बाय नब्बे        │
│        [फिर सुनें]           │
│       क्या यह सही है?         │
│ [✓ हाँ, सही] [✎ नहीं, बदलें] │
│       [बोलकर जवाब दें]       │
└─────────────────────────────┘
```

### D06 — Missing field / correction / keypad (S06)

Keep identity and only one question. Large field-specific mic, written prompt and visible manual option. Error explanation `BP दोबारा बोलिए` without blaming user. Keypad sheet has labeled systolic and diastolic slots, digits 0–9, backspace, clear, Next/Confirm, invalid-range message. No auto-swapping; confirm actual pair after input. Date picker/text uses unambiguous day/month/year and exact date read-back. After two failures show manual by default, with optional retry. Keep already-confirmed fields untouched.

### D07 — Final review and save (S07)

Identity strip, structured summary rows, confirmation check marks, notes and optional unknowns. Coral review flag card only when relevant: `ANM की समीक्षा के लिए चिह्नित`, plain reason `BP सीमा तक पहुँचा` or `सिरदर्द के साथ बढ़ा हुआ BP बताया गया`; show each reason. Copy distinguishes review flag from diagnosis and says app does not replace existing referral procedure. No “all clear” banner for unflagged records. Save CTA full-width; disabled with exact missing requirement, never inexplicably gray. Explicit final tap confirms identity and record.

### D08 — Saved receipt / history (S08/S09)

Success icon and `मुलाक़ात सेव हो गई`, only after durable write. Separate chips: `फ़ोन में सेव` or `डेमो सिंक हुआ`; `ANM समीक्षा बाकी` or `सत्यापित`. Pending/failed sync uses amber and Retry, not success color. Show patient, time and visit ID. CTA `आज की सूची पर जाएँ`, secondary view details. History rows provide same statuses, date and flag reason summary. Empty state explains no saved visits yet.

### D09 — Monthly claim (S10)

Month selector/current month, heading `मासिक दावा — ड्राफ्ट`. Main recorded count and breakdown in readable rows: pending sync, awaiting ANM, verified/claim-ready. Count table with one row per ANC stage (ANC-1, ANC-2, ANC-3, ANC-4) and amount `—`; no rupee figure or estimated payout. Clearly state actual government submission/payment not implemented. Link to relevant records if helpful. Avoid analytics-heavy dashboard or pie chart for a simple count.

### D10 — ANM review (S11/S12)

Distinct `ANM डेमो` header and back-to-ASHA. Queue with flagged pending first, coral flag reason and patient identity. Unflagged pending separate, verified history available. Detail: confirmed BP/month/date, symptoms/medicine/notes, evidence and rule reasons, sync time and revision. Full-width Verify CTA; after success show verification timestamp and disable repeat action. Verification is record review, not diagnosis. No unsynced record visible. Empty queue clarifies sync needed.

### D11 — Settings (S13)

Actual network status, separate `ऑफ़लाइन डेमो` toggle, active input mode, consent revoke, labeled reset with confirmation. Show `केवल नमूना डेटा` disclaimer and concise limitations. Reset cancels active session and restores fixture data. No hidden debug settings on primary workflow.

## 5. Interaction and microcopy

| Situation | Hindi primary copy | English meaning |
|---|---|---|
| Ready | बोलना शुरू करें | Start speaking |
| Listening | सुन रहे हैं… | Listening |
| Sound detected | आवाज़ आ रही है | Sound detected |
| No sound | आवाज़ नहीं आ रही | No sound detected |
| Processing | जानकारी तैयार हो रही है… | Preparing record |
| Empty/noisy | आवाज़ साफ़ नहीं आई। फिर बोलिए। | Could not hear clearly; retry |
| Missing BP | BP कितना था? | What was the BP? |
| Invalid BP | BP दोबारा बोलिए। | Say BP again |
| Missing months | गर्भ कितने महीने का है? | How many months pregnant? |
| Missing follow-up | अगली मुलाक़ात कब है? | When is the next visit? |
| Confirm | क्या यह सही है? | Is this correct? |
| Manual | लिखकर भरें | Enter manually |
| Local save | मुलाक़ात सेव हो गई। | Visit saved |
| Queued | फ़ोन में सेव है। डेमो सिंक बाकी है। | Saved locally; demo sync pending |
| Flag | ANM की समीक्षा के लिए चिह्नित | Marked for ANM review |
| No Hindi TTS | जवाब नीचे चुनें। | Choose response below |
| Browser STT unsupported | इस फ़ोन पर आवाज़ पहचान उपलब्ध नहीं है। लिखकर भरें या नमूना चलाएँ। | Voice recognition unavailable; type or play sample |
| Permission denied | माइक की अनुमति नहीं मिली। लिखकर भरें। | Mic permission denied; type |
| Storage failed | सेव नहीं हो पाया। फिर कोशिश करें। | Save failed; retry |
| Sync failed | डेमो सिंक नहीं हुआ। फिर कोशिश करें। | Demo sync failed; retry |
| Consent declined | अनुमति के बिना आवाज़ नहीं ली जाएगी। लिखकर भर सकती हैं। | No voice without consent; type instead |

Copy is proposed, to be reviewed by Hindi-speaking ASHAs/ANMs. Use familiar BP/IFA/TT terms; no unnecessary formal medical Hindi. Do not force Roman or Devanagari transcription, accept both. Prompts should be brief; don't read entire screen aloud. No sensitive patient name spoken by app during public use unless future privacy review approves it.

## 6. Motion, voice and accessibility

- Mic states use a modest recording-state ring while actual capture is active, plus the on/off sound-detected chip; no audio-level meter. No endless animated pulse when mic is off. Stop indicator always explicit. Transitions 150–200 ms; reduced-motion turns animation off. No sound effects competing with speech.
- TTS only after explicit flow action, one prompt at a time; replay on demand; stop before capture. Written equivalent always available. Spoken yes/no and tap both valid; no voice-only blocking.
- Use semantic buttons, headings, labels, focus order and live regions for final statuses, not every interim word. Move focus to new question; maintain focus on errors. Modal focus trap, escape/back support, screen reader announces status and error. Do not color-code alone.
- Outdoor readability: high contrast, ample whitespace, strong outlines, 18 px main text. Use system settings zoom, responsive wrapping and no text truncation of identity. Avoid decorative photos/illustrations that slow down app.

## 7. Design implementation and acceptance

Define shared Tailwind/CSS variables for palette, typography, spacing and state tokens. Build primitives `PrimaryButton`, `PatientHeader`, `MicControl`, `FieldCard`, `StatusLabel`, `ReviewFlag`, `NumberConfirm`, `NumericKeypad`, `BottomNav`, `ConsentSheet`. Domain state drives all UI; no hardcoded “confirmed” classes unrelated to actual state.

Acceptance: compare at 320/360/390/430 px; measure hit areas and color contrast; check Hindi rendering, keyboard/safe-area, keyboard and screen reader, reduced motion. Verify duplicate names, ANC stage labels, sound-detected chip, disabled save explanation, live vs sample label, offline distinction, error states, no fake success, correct flag reason and blank claim amount. Use physical Android test before declaring design usable. Record screenshots for each key screen and failure state.

## 8. Decisions and open design issues

Exact palette, font stack, max width, navigation, screen hierarchy and Hindi wording are design recommendations derived from the submitted soft-teal/off-white/coral direction. No existing UI files, brand assets or field-user feedback supplied. This is a design plan with text wireframes, not a finished visual mockup. Validate language, numeracy, cultural fit and usability with target users before production; do not infer real-world adoption from prototype polish.
