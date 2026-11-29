# Cognitive-load changes: feature inventory and remaining work

This is an implementation record for [the frontend plan](FRONTEND_COGNITIVE_LOAD_REDUCTION_PLAN.md). It records the changes made, not a claim that every proposed screen redesign or manual audit is complete.

| Area | Existing information or action | Current presentation | Verification |
|---|---|---|---|
| Header / settings / visit | Hindi/English switch; theme remains in settings | Language button in top-right header; sign-in retains original controls | Browser tests switch on Today and within an active draft, preserving text and patient; 320/390/430 px |
| Shared screen titles | Repeated English subtitle under an already translated heading | Duplicate subtitle suppressed; selected language remains available via switch | Build and navigation tests; full translation audit still needed |
| Today | Five briefing metrics, explanation and audio | Audio remains alongside heading; metrics and explanation in “View all counts” | Browser test expands/collapses and checks beneficiary list |
| Capture | Prior-visit values and audio | “View previous visits” disclosure | Cross-feature journeys expand it and verify values |
| Visit detail | Prior-visit comparison and history | “View previous visits” disclosure | Cross-feature history journey expands and verifies comparison |
| ANM detail | Prior synchronized visits, comparison and revision history | Labeled disclosures; revision history starts open during active review, and current record and review blockers remain visible | Correction UI tests; further manual ANM review advisable |
| Claims | Stage and status filters | Labeled disclosure; selected stage and status remain visible when closed | Filter unit and browser tests check selections and reachability |
| Visits | Month and status filters | Labeled disclosure; active status and month remain visible when closed | History filtering tests and browser check |
| Settings | Voice capability, available modes and help | Current status and controls stay visible; additional voice details in “About voice” | Voice settings tests |
| Assistant | Every example command | First two shown; remaining commands in “More examples” | Existing assistant tests and integration journeys; manual review still needed |
| Final review | Prior comparison, required values, flags, four acknowledgments | Kept visible because relevant to a safety-sensitive decision | Existing end-to-end integration journey |
| Consent, corrections, optional review, receipt, vocabulary, dialogs and recovery | Existing actions and safeguards | No broad redesign beyond shared heading/header presentation | Full screen-by-screen presentation audit and worker testing remain |

Disclosure content stays mounted, so toggling it does not unmount its controls. No domain, storage, synchronization or clinical logic was intentionally changed. Changes should still be evaluated by actual workers, including screen-reader and real-device testing; fewer visible details alone do not prove reduced cognitive load.
