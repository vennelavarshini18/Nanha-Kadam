# API and service register

| Service | Purpose | Owner | Access Method | Env Var / Storage | Limits / Notes | Verification Status | Fallback |
|---|---|---|---|---|---|---|---|
| WHO Growth Tables | Reference growth standards | TBD | Bundled local reference files | `/data/reference/who/` | Verify source, version, and checksum | Pending | No network dependency; retain reviewed local tables |
| NFHS-5 UP & UIP Schedule | Contextual reference information | TBD | Reviewed local reference files | `/data/reference/` | Confirm applicable source and licensing | Pending | Show unavailable status; do not infer missing data |
| Claude API | Future language assistance | TBD | HTTPS API | `ANTHROPIC_API_KEY` | Optional; never required for core offline workflows | Pending | Hindi templates and deterministic local flow |
| Bhashini (ULCA) | Hindi speech services | TBD | HTTPS API | `BHASHINI_USER_ID`, `BHASHINI_API_KEY`, `BHASHINI_PIPELINE_ID` | Network-dependent; credentials must remain private | Pending | Browser speech facilities or manual input |
| Browser Web Speech & TTS | Speech input/output | TBD | Browser APIs | Browser runtime | Device/browser support and offline availability vary | Pending | Text input and visible text |
| Render Hosting | Deploy web/API services | TBD | Deployment platform | Platform-managed configuration | Hosting plan and offline caching to be verified | Pending | Local installation/use |
| WhatsApp (wa.me) | Optional user-initiated sharing | TBD | External URL handoff | No credentials stored | Requires network and explicit user action | Pending | Print or copy text |
| jsPDF / Print HTML | Generate printable slips | TBD | Local browser code | Browser | Verify output on low-end Android devices | Pending | Browser print dialog |
| Poshan Tracker / OSM (Out of Scope / Skipped) | Not integrated | N/A | None | None | Explicitly out of scope | Skipped | None |
