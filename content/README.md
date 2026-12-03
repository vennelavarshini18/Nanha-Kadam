# Content files: planned contracts

Store future reviewed content in this directory using UTF-8. JSON files contain a top-level JSON array of records unless noted; IDs and application-facing values are stable strings, while Hindi display text uses `_hi` fields. Dates use ISO `YYYY-MM-DD`; no secret values belong in content files.

| File | Format | Planned record schema |
|---|---|---|
| `action_library.json` | JSON array | `{ "code": "string", "title_hi": "string", "message_hi": "string", "risk_tier": "green\|yellow\|red", "active": true }` |
| `reason_templates.json` | JSON array | `{ "code": "string", "template_hi": "string", "placeholders": ["string"] }` |
| `uip_schedule.json` | JSON array | `{ "age_months": 0, "dose_code": "string", "name_hi": "string", "due_months": 0 }` |
| `sunaiye_scripts.json` | JSON array | `{ "code": "string", "title_hi": "string", "text_hi": "string", "audio_path": "string|null" }` |
| `abhyas_cases.json` | JSON array | `{ "case_id": "string", "title_hi": "string", "scenario_hi": "string", "expected_action_codes": ["string"] }` |
| `voice_test_set.jsonl` | JSON Lines, one JSON object per line | `{ "case_id": "string", "locale": "hi-IN", "expected_text": "string", "notes": "string" }` |
| `scripted_cast.json` | JSON array | `{ "child_id": "chd_...", "name_hi": "string", "age_months": 0, "is_scripted": true }` |

These are initial contracts for later review, not runtime feature implementations. Validate changes against the shared schema/change-control conventions before adding content.
