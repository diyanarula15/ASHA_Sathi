# Clinical Parser & ASHA-NLU v3

ASHA Sathi separates **clinical record extraction** (strictly deterministic, zero generative guessing) from **voice navigation intent classification** (safety-gated offline hybrid neural NLU).

## 1. Deterministic Clinical Parser (`src/domain/parser/`)

Clinical vitals and medicines are never generated or completed by a language model:
- **Normalization (`src/domain/language/`):** Converts Devanagari numerals, spoken Hindi/Hinglish number phrases (for example `एक सौ तीस बाय नब्बे` or `वन हंड्रड ट्वेलव बाई सेवेंटी फोर`), and colloquial date expressions into canonical values.
- **Evidence Spans:** Every extracted field carries non-overlapping UTF-16 character offsets pointing to the exact transcript phrase so the worker can inspect `स्रोत देखें` (View source).
- **Negation & Ambiguity Handling:** Symptoms and medicines resolve to explicit states (`present`, `absent`, `ambiguous`, `not_reported`, `unresolved`). Unspoken fields always remain `not_reported` rather than being inferred, and backward-negation guards prevent a single `नहीं` from spilling across unrelated clauses.
- **Follow-Up Anchoring:** Dates are extracted for `followUpDate` only when anchored to follow-up cues (`हफ्ते बाद`, `follow-up`, `अगली मुलाक़ात`), preventing DOB or LMP mentions from overwriting follow-up schedules.
- **Human Confirmation Gate:** Every required value (`bp`, `monthsPregnant`, `followUpDate`) must pass explicit spoken/tap confirmation (`हाँ, सही है`) plus four final-review acknowledgments before a record can be saved.

## 2. Offline Voice Navigation Assistant — ASHA-NLU v3 (`src/domain/assistantCore.ts`, `src/domain/nlu/`)

The Voice Assistant is strictly **read-only and navigation-scoped**. It opens screens, locates beneficiaries, reads patient memory, summarizes daily briefings, explains monthly claim blockers, lists overdue/upcoming follow-ups, and opens ANM correction requests.

### Four-Stage Execution Pipeline
1. **Hard Safety Vetoes (Deterministic):** `UNSAFE_WORDS`, negation checks (with explicit exemptions for Hindi/Hinglish claim-blocker phrasing such as `क्यों रुका है`), and multi-intent conflict vetoes execute before any ML model. Clinical save, confirm, verify, and destructive intents are blocked deterministically and `request_review` is never reachable via NLU fallback.
2. **Deterministic Rule Parser:** Canonical Hindi, Hinglish, and English voice commands resolve immediately with zero inference overhead.
3. **ASHA-NLU v3 (`V3_HYBRID`) Offline Fallback:** Unmatched utterances fall back to a pure-TypeScript, zero-dependency, offline ensemble:
   - **3-Layer INT8 Contextual Mini-Transformer (`miniTransformer.ts`):** Distilled offline from BGE-M3 representations and quantized to INT8 weights (`intentModel.json`, ~1.30 MB gzipped chunk).
   - **Cross-Script Phonetic NBSVM (`intentClassifier.ts`, `transliterate.ts`, `features.ts`):** Character n-gram and cross-script Latin/Devanagari phonetic scoring calibrated with the neural branch.
   - **Hindi ASR Phonetic Repair & Name Recovery (`asrRepair.ts`, `resolveBeneficiaryQuery`):** Repairs common Whisper Hindi/Hinglish confusions and matches rural village/beneficiary name spelling variants.
4. **Lazy Chunk Loading (`modelLoader.ts`):** `intentModel.json` is code-split into a separate Vite chunk (`intentModel-*.js`) prefetched during browser idle time so initial page load stays fast while warm inference runs in under 15 ms in-browser.

### Local Speech Transcription Prompts (`server/speech/model_config.py`)
`faster-whisper` (`ukta-app/whisper-hindi-ct2`, `hindi-small`, INT8, `beam_size=1`) uses context-scoped Hindi domain prompts (`visit_summary`, `confirmation`, `assistant`, `bp`, `monthsPregnant`, `followUpDate`, `symptoms`, `medicinesGiven`) with 18-second chunk windows and Silero VAD tuned for rural Hindi speech pauses (`min_silence_duration_ms=500`, `speech_pad_ms=300`). Patient values are never placed into model prompts.
