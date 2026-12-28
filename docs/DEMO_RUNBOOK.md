# Nanha Kadam live demo runbook

## Audit result · 9 December 2026

This audit preserves the existing six-clip runbook below. Source labels and seed records were inspected; the isolated fixture in the appendix was executed successfully against a newly migrated temporary SQLite database. The main database and bundled seeds were not reset or modified.

| Check executed | Result |
| --- | --- |
| `npm --prefix frontend run build` | PASS; production service worker generated. Node deprecation and large-bundle warnings remain. |
| `npm --prefix frontend test` | PASS: 112 tests. |
| `.venv/bin/python -m pytest backend/tests -q` | PASS: 164 tests; two SQLAlchemy identity-map warnings in the demo-reset test. |
| `.venv/bin/python content/validate_content.py` | PASS, including 7 golden suites / 48 vectors; sandbox CPU-probe warnings emitted. |
| `make parity PYTHON=.venv/bin/python` | PASS. |
| Uvicorn startup and `GET /health` on temporary port 8011 | PASS: HTTP 200, `status: ok`, schema `0.1.0`. |
| Appendix migration and recording fixture | PASS on a fresh isolated database for 2026-12-09 IST. |
| Browser click-through, console, microphone, offline reload and reconnect | NOT executed in this audit. Complete the rehearsal checks below before claiming an end-to-end clean recording. |

**Corrections to the proposed script:** Centre #14 is not a login option; choose Ward 3 (AWC_SG_03). All these screens use `/`, with React state navigation. Aarav's bundled latest weight is 8.4 kg. The raw seeds have October measurements and illnesses, so use the dated appendix fixture for the 7.6 → 8.2 kg advisory, recovery insert and fourth-miss attendance alert. Replay is read-only: leave it before recording writes. Do not claim identical full JS/Python ML execution, production LightGBM/SHAP, Bhashini, jsPDF, or guaranteed 30-second audio. The README distinguishes the browser compact model from the backend rule evaluator; PDF uses browser printing.

### Final browser acceptance checklist

- [ ] Fresh recording database plus fresh browser profile; online AWW login succeeds, fixture data has synced before disconnecting.
- [ ] Confirm Priya Yadav is Watch with the dated baseline and recent illness; Rohan Maurya displays Recovery monitoring; Rohan's fourth absence creates tomorrow's alert.
- [ ] Wait for the production service worker to control the page; offline reload opens the cached signed-in workspace.
- [ ] Save the measurement offline, see pending work, reconnect and confirm one saved reading with no duplicate after another sync.
- [ ] Verify THR counters 33 → 42 → 41 → 40 and both pickup badges; sync before switching accounts.
- [ ] Supervisor shows the fixture's rapid-entry finding and callback evidence. Confirm browser Console has no uncaught errors throughout.
- [ ] Rehearse Hindi microphone/audio separately; use typed measurement fields if recognition is unavailable. Do not send a WhatsApp message merely to demonstrate its preview.

The appendix creates a new take without erasing existing work. The application's Reset Data control is not a substitute for recreating these extra recording fixtures.

**Recording target** 4 minutes 45 seconds across six clips. Use the synthetic recording database below. The fixed THR counts and expiry date were checked on **9 December 2026 IST** against the December demo stock.

## Start a clean take

- Open the production PWA at [http://127.0.0.1:5179/](http://127.0.0.1:5179/). All user screens keep the URL at `/`. Use the named buttons below to navigate. The API health check is [http://127.0.0.1:8019/health](http://127.0.0.1:8019/health).
- Use a fresh Chrome profile and a fresh recording database for a retake. A new browser profile clears only browser state. The setup in the appendix creates another database for attendance, pickups, and callbacks. Keep the computer clock on its actual date. The fixture calculates its relative dates in India Standard Time.
- Sign in online once per recording profile. If the welcome tour appears, tap **Skip**. Click **Today / आज** after AWW login. The tab can carry over after switching roles. For an offline reload rehearsal, wait for the Workbox service worker to control the page before disconnecting. In Chrome DevTools check **Application → Service workers**.
- Start in **English** for the exact labels below. The header **हिन्दी** button switches the app to Hindi. Use **English** to switch back. Keep the PIN field masked while recording.

| Role button | Ward | User ID | Demo PIN |
| --- | --- | --- | --- |
| **Anganwadi Worker (AWW)** / **आंगनवाड़ी कार्यकर्ता (AWW)** | **Ward 3 (AWC_SG_03)** / **वार्ड 3 (AWC_SG_03)** | `usr_aww_3` | `1234` |
| **Anganwadi Worker (AWW)** / **आंगनवाड़ी कार्यकर्ता (AWW)** | **Ward 5 (AWC_SG_05)** / **वार्ड 5 (AWC_SG_05)** | `usr_aww_5` | `1234` |
| **Mukhya Sevika (Supervisor)** / **मुख्य सेविका (Supervisor)** | Sector access | `usr_sup_01` | `1234` |

From the landing page click **Login / लॉगिन**, choose the role, enter the PIN, and click **Login / लॉगिन करें** on the form. The public demo PIN applies in Demo Mode. Use **Logout / लॉगआउट** to return to landing, or **Settings / सेटिंग्स → Switch Role / भूमिका बदलें** to reopen sign-in. Sync pending records before changing accounts. Use a second browser profile for the Ward 5 recovery insert if you want a clean edit between clips.

## Cases to pin before recording

| What to show | Exact record | Expected starting evidence |
| --- | --- | --- |
| Urgent under-three case with flatline and missed THR | Ward 3 **Aarav / आरव** · `chd_scripted_aarav` | **Urgent**, last recorded age 14 months, last weight **8.4 kg**. The seed contains both flatline and missed-ration signals. The fixture adds an open visit follow-up so the briefing can cite it. |
| Watch case with recent diarrhoea | Ward 3 **Priya Yadav / प्रिया यादव** · `chd_vil_0083` | **Watch** before saving. Recording fixture copies the seed baseline of **7.6 kg**, **65.9 cm**, and **13.9 cm MUAC** to 25 days before recording. It adds a synthetic diarrhoea entry three days before recording. |
| Recovery step-down | Ward 5 **Rohan Maurya / रोहन मौर्य** · `chd_vil_0172` | **Watch** plus **Recovery monitoring**. The fixture shifts the dates of his original seeded sequence to end on the recording day so the 30-day recovery context stays current. |
| Four-miss roll-call | Ward 3 **Rohan / रोहन** · `chd_scripted_rohan` | Centre child. The fixture adds three earlier missed meals. Marking him absent today is the fourth. |
| THR pickup and callback | Ward 3 **Ananya Singh / अनन्या सिंह** and **Aditya Kumar / आदित्य कुमार** | Ananya’s household code is **6617**. Both have no pickup in the December seed cycle. Aditya is the unverified case. |
| Rapid-entry audit | Ward 3 | The fixture adds accepted audit timestamps to ten distinct existing measurements. They span **2 minutes 15 seconds**. |

## Clip 1 · Login, Today and the visit briefing · 0:00–0:40

1. Sign in as Ward 3 AWW. On **Today / आज**, show **Today's Top 3 Actions / आज के 3 काम**. Then open **Home Visits / गृह भ्रमण** and show **Home Visits (0–3 yrs) / गृह भ्रमण (0-3 वर्ष)**. Today’s three actions and the Home Visits roster are separate views.
2. For the same child in every take, go to **Today / आज → View All Children (…) / सभी बच्चे देखें (…)**. Enter `Aarav` in **Search beneficiary or child name... / लाभार्थी या बच्चे का नाम खोजें...**. Open the card named exactly **Aarav / आरव**, without a surname. Check **Urgent** and **14 mo**.
3. Open **The Next Visit / अगली गृह भेंट**. Show the dated record tags and the follow-up to confirm ration receipt and record a fresh weight. Tap **Listen to visit briefing / भेंट की जानकारी सुनें**. Play a short excerpt and tap **Stop audio / आवाज़ रोकें** if playback is still active. Rehearse audio on the recording machine. The installed browser voice controls pronunciation and speed. If playback is unavailable, show the text and read the excerpt yourself.

**Voiceover**  
“Nanha Kadam is an offline-first workspace for Anganwadi workers. Today puts three priority actions up front. Opening a child’s record gives the worker a visit briefing assembled from the readings, current risk, and recorded follow-up. The same record stays available on a device that has signed in and cached it.”

## Clip 2 · Clinical risk, growth chart and recovery · 0:40–1:40

1. On **Aarav / आरव**, show **Urgent**, the reason under his name, and **Growth Chart / वृद्धि ग्राफ → WHZ Forecast / WHZ अनुमान**. Point to the **Observed WHZ** and **Kalman Filtered** lines. A projection appears only when the recorded data supports it.
2. Cut to Ward 5 AWW. Use **Today → View All Children (…)**, search `Rohan Maurya`, and open **Rohan Maurya / रोहन मौर्य**. Show **Watch** and **Recovery monitoring / सुधार की निगरानी**. The expected line includes **“confirm continued improvement at visits at least 21 days apart”**. Record this insert before the Ward 3 writes or in a second signed-in profile.

**Voiceover**  
“The first layer applies WHO growth rules and the MUAC and oedema safety floor. The second checks for patterns like flat weight or repeated missed rations. The app’s compact logistic model adds a risk estimate. The chart displays the observed WHZ and its Kalman-filtered trajectory. Rohan’s improvement moves him to Watch, where the recovery rule requires further evidence before routine monitoring.”

## Clip 3 · Hindi measurement entry, advisory and offline sync · 1:40–2:35

1. Back in Ward 3, use the roster search to open **Priya Yadav / प्रिया यादव**. Check **Watch** and the recent **7.6 kg** baseline. Click **Record New Measurement / नया माप दर्ज करें → How to measure? / कैसे मापें?**. This case shows the under-24-month infantometer guide.
2. For deterministic capture, click **Type transcript instead / टाइप करके भरें**, enter `वजन 8.2 किलो, लंबाई 67.0 सेमी, MUAC 13.9 सेमी`, and click **Parse / भरें**. In **Verify Voice-Extracted Values / बोलकर मिली जानकारी जांचें**, confirm **8.2 kg**, **67.0 cm**, and **13.9 cm**. Click **Confirm & Fill Form / पुष्टि करें और फ़ॉर्म में भरें**. **Fill by Voice / बोलकर भरें** is the live microphone path. Use it if Hindi recognition works in the recording browser. Direct typed inputs give the same advisory.
3. Show **“Unusual weight gain inconsistent with illness/THR log”** or **“असामान्य वजन वृद्धि — बीमारी/राशन रिकॉर्ड से मेल नहीं खाती”**. This is a **0.6 kg** change in **25 days** with diarrhoea recorded **3 days** ago. The advisory itself leaves **Save Measurement / माप सहेजें** available.
4. In Chrome DevTools choose **Network → Offline**, then click **Save Measurement / माप सहेजें**. Look for **Great! Saved / शाबाश! सहेज लिया गया**. Click the header **Offline / ऑफ़लाइन** status to open **Sync Status / सिंक स्थिति**. Expect local-save copy and **Waiting for internet / इंटरनेट की प्रतीक्षा में**. The header shows **Offline** while disconnected.
5. For the sync proof, return DevTools to **No throttling**. Wait for **All synced / सब सुरक्षित** or use **Sync Now / अभी सिंक करें**. Reopen Priya’s **Weight & Growth History** and confirm the dated **8.2 kg** row. For the separate offline-shell rehearsal, reload once while offline after the save, then reconnect.

**Voiceover**  
“The measurement coach shows the correct posture for this child’s age. Hindi dictation fills editable fields. Priya’s new weight is 600 grams higher, which prompts a review alongside her recent diarrhoea record. The worker can save offline. When the connection returns, the saved reading syncs to FastAPI.”

## Clip 4 · Referral, Centre roll-call and Abhyas · 2:35–3:15

1. On Ward 3 **Aarav / आरव**, open **Urgent Health Referral Slip / तत्काल स्वास्थ्य रेफरल पर्ची**. Show the populated preview and point to **Share via WhatsApp (ASHA / Family) / WhatsApp से भेजें (आशा / परिवार)** and **Print / PDF / प्रिंट / PDF**. Stop at the preview for the take. To show the NRC-specific variant in rehearsal, select a child whose displayed classification is SAM and confirm the **NRC Referral Slip / NRC रेफरल पर्ची** label.
2. In the AWW navigation open **Centre / केंद्र**. Scroll below **Take-Home Ration** to **Centre Roll-Call / केंद्र उपस्थिति**. Tap the **Rohan / रोहन** chip with no surname. It switches from **Present / उपस्थित** to **Absent / अनुपस्थित**. Choose **Save Attendance (1 absent) / उपस्थिति सहेजें (1 अनुपस्थित)**. Look for **1 home-visit alert(s) scheduled for tomorrow**. The fourth recorded miss triggers the alert in this fixture.
3. Open **Practice / अभ्यास** and show **Practice sandbox · Sample ward records / अभ्यास सैंडबॉक्स · काल्पनिक वार्ड रिकॉर्ड**. Return to **Centre** for Clip 5.

**Voiceover**  
“The referral preview uses the child’s risk context and shows a print or WhatsApp option. For older children, Centre roll-call records the meal absences. Rohan’s fourth recorded miss creates a home-visit alert. Abhyas gives workers separate practice records.”

## Clip 5 · THR stock receipt and two pickups · 3:15–4:00

1. Open **Centre / केंद्र → Take-Home Ration / घर ले जाने वाला राशन**. The untouched Ward 3 December seed shows **33 available packets**. Open **Receive THR Stock / राशन स्टॉक प्राप्त करें**. Enter **Batch ID / बैच आईडी** `UP-SHG-DEMO-DEC09`, **Packets Received / प्राप्त पैकेट** `9`, and **Expiry Date / समाप्ति की तारीख** `2027-03-31`. Click **Save receipt / प्राप्ति सहेजें**. The banner becomes **Available stock · 42 packets**.
2. Under **Select child for ration pickup / राशन वितरण के लिए बच्चा चुनें**, select **Ananya Singh / अनन्या सिंह**. Enter `6617` in **Enter the 4-digit Family Ration Code / परिवार कोड दर्ज करें**. Wait for **Family Verified / परिवार द्वारा सत्यापित** and click **Save verified pickup / सत्यापित वितरण सहेजें**. The counter is **41**.
3. Select **Aditya Kumar / आदित्य कुमार**. Click **Code unavailable · Save Unverified / कोड उपलब्ध नहीं · असत्यापित सहेजें**. Expect the unverified callback-eligibility label and **40** packets. This sequence works while offline. Reconnect and wait for both pickups to sync before signing in as Supervisor.
4. To show where the code comes from, open Ananya’s child profile and locate **Family Ration Code (write on MCP card) / परिवार राशन कोड (MCP कार्ड पर लिखें)**. Do this before the clip or in a cutaway.

**Voiceover**  
“When an SHG batch arrives, the worker records the receipt and the centre’s available stock goes up. A matching family code verifies Ananya’s handover and deducts one packet. Aditya’s pickup also saves and deducts a packet when a code is unavailable. That pickup is eligible for the Supervisor’s verification sample.”

## Clip 6 · Supervisor heatmap, data checks and callback · 4:00–4:45

1. Sign in as **Mukhya Sevika (Supervisor) / मुख्य सेविका (Supervisor)**. Under **Ward Summary / वार्ड सारांश**, open **Ward Health & Field Heatmap / वार्ड स्वास्थ्य एवं कार्य हीटमैप**. In **Heatmap Grid / हीटमैप**, click Ward 3’s **Watch · MAM & drift / मध्यम कुपोषण और गिरावट** cell to open its audit drawer. The optional **Village Map / गाँव का नक्शा** is schematic. Select Ward 3 there for an alternate drawer view.
2. Close the drawer and choose **DQ & THR / डेटा व THR → Ward to review / समीक्षा के लिए वार्ड → Ward 3 / वार्ड 3**. Show **THR Supply & Distribution Ledger / राशन आपूर्ति और वितरण का हिसाब**. In **Ward Data-Quality Findings / वार्ड रिकॉर्ड की पुष्टि**, look for **Rapid batch entry** and **10 children** from the fixture. This detector uses at least 10 distinct children per worker within 3 minutes. The uniform-growth rule checks for identical positive monthly gains in at least 80% of eligible children. The THR check compares packet distribution and available stock.
3. In **Monthly Spot-Check Sample (3 Children) / मासिक नमूना जाँच (3 बच्चे)**, tap **✓ Scale Verified / ✓ तराज़ू की जाँच हुई** and then **⚠ Discrepancy (>0.4 kg) / ⚠ अंतर (>0.4 किग्रा)** on the same card. The pills show **Demo · Verified within ±0.3 kg** and **Demo · Locked to Supervisor Reading**. Use these as a preview of possible outcomes.
4. In **20% Hindi IVRS & Supervisor Callback Queue / 20% परिवारों की राशन पुष्टि कॉल**, find **Aditya Kumar / आदित्य कुमार** with **Unverified pickup**. Select **Discrepancy / राशन नहीं मिला**. Open **Follow-ups / फॉलो-अप → Promises Kept / पूरे किए वादे** and show Aditya’s investigation. This is the persistent discrepancy workflow.

**Voiceover**  
“The Supervisor can drill into each ward’s signals on the heatmap. In DQ & THR, the rapid-entry example prompts a check of the source readings. The spot-check buttons preview scale review outcomes. The callback queue is different. Recording that a household missed its ration flags the pickup and creates an investigation the Supervisor can assign.”

## Technical reference for narration

| On screen | Implementation |
| --- | --- |
| Sign-in and offline reload | React, Vite and Workbox serve the app shell. Dexie stores ward-scoped records and allows cached sessions to reopen after an online sign-in. FastAPI validates the JWT and ward scope. See [App](../frontend/src/App.jsx), [Dexie](../frontend/src/db/dexie.js) and [auth](../backend/app/services/auth.py). |
| Today and Next Visit | The Today queue sorts by risk tier and takes three eligible actions. Next Visit assembles a bilingual briefing from local measurements, risk, and the open follow-up. The browser provides speech synthesis. See [AWW home](../frontend/src/components/AwwHome.jsx) and [visit briefing](../frontend/src/lib/visitBriefing.js). |
| Risk and growth | L1 uses WHO LMS, MUAC and oedema. L2 checks observable risks, including weight flatline and missed THR or meals. L3 uses the shipped [compact logistic model](../ml/compact_model.json) for 30-day and 60-day probabilities. Kalman filtering and recovery gates use the recorded visit history, with 14-day and 21-day gates and an oedema-resolution path. LightGBM and SHAP are in the research training and explanation pipeline. The timeline shows the rule and risk reason. Describe chart forecasts as estimates. See the [JS engine](../frontend/src/lib/riskEngine.js), [Python engine](../backend/app/services/risk_engine.py) and [recovery contract](../contract-tests/golden/recovery_hysteresis.json). |
| Hindi entry, data checks and sync | Chrome’s `hi-IN` speech recognition supplies the transcript when available. The parser accepts Hindi or typed input and shows extracted values for review. The L0 contextual rule uses a gain over 0.5 kg within 35 days and recent illness or two consecutive non-stockout THR misses. Dexie writes the record and the outbox together. Sync pushes queued records and pulls server changes. See [Measurement form](../frontend/src/components/MeasurementForm.jsx), [integrity rules](../config/data_integrity.json) and [sync client](../frontend/src/lib/syncClient.js). |
| Referrals, Centre and practice | Referral context selects the slip and facility. PDF comes from browser printing. WhatsApp opens a share link. Centre saves the roll-call in one transaction and uses the recorded meal-miss threshold. Abhyas writes to practice stores. See [referral context](../content/referral_contexts.json), [roll-call](../frontend/src/components/AwwHome.jsx) and [practice cases](../content/abhyas_cases.json). |
| THR and Supervisor | One pickup writes one ledger debit. The ledger starts with receipt at the centre. The callback sample is stratified by household and fills up to the 20% target, with a minimum of three where possible. The heatmap uses a 150 m home-proximity radius where usable GPS evidence exists. A live Hindi IVRS call requires an external dialer. The built-in Supervisor callback outcome works from the app. See [THR lifecycle](../backend/app/services/thr_lifecycle.py), [ward heatmap](../frontend/src/components/WardAudit.jsx) and [ward integrity](../backend/app/services/ward_integrity.py). |

### Network and recording boundaries

- **Offline:** Reopen the cached AWW shell, view the chart and briefing text, use numeric inputs or the local transcript parser, save a measurement and THR handovers, use the practice sandbox, and view cached Supervisor records from a previously signed-in profile.
- **Reconnect for:** Switching to an uncached account, checking current server-computed Ward Data-Quality Findings, refreshing the stratified callback queue, and verifying the AWW and Supervisor see the same records. Rehearse Chrome’s microphone and installed Hindi speech voice separately. The WhatsApp handoff and a real IVRS call use separate services.
- At 1440 × 900, start at **100%** zoom or use **90%** for a wider heatmap. Keep a second profile ready for the Ward 5 cutaway, and leave a second of silence at clip boundaries.

## Appendix · Isolated setup used for the rehearsal

Run from the repo root. Reuse the value printed for `NK_TAKE_DIR` in the backend terminal. Use a fresh directory for each complete take.

```bash
export NK_TAKE_DIR="$(mktemp -d /tmp/nk-demotake.XXXXXX)"
export DATABASE_URL="sqlite:///$NK_TAKE_DIR/take.sqlite"
export DEMO_MODE=true
export JWT_SECRET_KEY="$(.venv/bin/python -c 'import secrets; print(secrets.token_urlsafe(32))')"
export OPENAI_API_KEY= ANTHROPIC_API_KEY= GEMINI_API_KEY= GROQ_API_KEY=
.venv/bin/python -m alembic -c backend/alembic.ini upgrade head
printf '%s\n' "$NK_TAKE_DIR"
```

In the same shell, run this fixture after the migration.

```bash
PYTHONPATH=backend .venv/bin/python - <<'PY'
import os
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import select

from app.db.session import SessionLocal, engine
from app.models.core import Attendance, Child, Illness, Measurement, MeasurementAudit
from app.models.followups import VisitFollowupEvent
from app.services.risk_engine import score_measurement_who
from app.services.seed_db import seed_database_from_village

target = Path(os.environ["NK_TAKE_DIR"]).resolve() / "take.sqlite"
assert engine.url.get_backend_name() == "sqlite" and Path(engine.url.database).resolve() == target
ist = ZoneInfo("Asia/Kolkata")
today = datetime.now(ist).date()
now = datetime.now(timezone.utc)
worker = "usr_aww_3"

def stamp(day, minutes=0):
    local = datetime.combine(day, time(0, 1), ist) + timedelta(minutes=minutes)
    return local.astimezone(timezone.utc)

with SessionLocal() as db:
    assert db.scalar(select(Child.child_id).limit(1)) is None, "Use a fresh recording database."
    seed_database_from_village(db, asof=date(2026, 10, 15), demo_bundle=True)

    # Priya Yadav keeps his real seed baseline values. Give the take a recent copy and an illness record.
    child_id, baseline = "chd_vil_0083", today - timedelta(days=25)
    child = db.get(Child, child_id)
    age = (baseline - child.dob).days
    db.add(Measurement(
        meas_id="meas_runbook_priya_baseline", child_id=child_id, ward_id="ward_3", date=baseline,
        measured_at=stamp(baseline), age_days=age, age_months=round(age / 30.4375, 1),
        weight_kg=7.6, len_ht_cm=65.9, muac_cm=13.9, oedema=False, meas_type="LENGTH", updated_at=now,
        **score_measurement_who(7.6, 65.9, child.sex, age, "LENGTH", 13.9, False),
    ))
    illness_day = today - timedelta(days=3)
    db.add(Illness(ill_id="ill_runbook_priya", child_id=child_id, ward_id="ward_3",
                   type="DIARRHOEA", severity="MILD", start=illness_day, end=illness_day, updated_at=now))

    # Shift Rohan Maurya's measured history as a unit so the seed recovery sequence ends on the recording day.
    shift = today - date(2026, 10, 15)
    for reading in db.scalars(select(Measurement).where(Measurement.child_id == "chd_vil_0172")):
        reading.date += shift
        reading.measured_at = stamp(reading.date)
        reading.updated_at = now + timedelta(seconds=1)
        reading.version += 1

    # Three prior HCM misses make today's Rohan roll-call the fourth.
    for days_ago in (3, 2, 1):
        db.add(Attendance(child_id="chd_scripted_rohan", ward_id="ward_3", date=today - timedelta(days=days_ago),
                          attendance_id=f"att_runbook_rohan_{days_ago}", present=False, hcm_taken=False, updated_at=now))

    # Supply a real follow-up and dated source tag for the audio card.
    followup = str(uuid4())
    db.add(VisitFollowupEvent(
        event_id=followup, followup_id=followup, stage="REPORTED", actor_id=worker, ward_id="ward_3",
        child_id="chd_scripted_aarav", note="Family asked to confirm their last ration pickup.",
        task="Confirm ration receipt and record a fresh weight.", due=today + timedelta(days=2), updated_at=now,
    ))

    # Use ten distinct existing readings. Only their synthetic audit timestamps form the rapid-entry example.
    audit_day = max(today.replace(day=1), today - timedelta(days=1))
    rows = db.scalars(select(Measurement).where(
        Measurement.ward_id == "ward_3", Measurement.is_scripted.is_(False), Measurement.date == date(2026, 10, 15),
    ).order_by(Measurement.child_id).limit(10)).all()
    assert len({row.child_id for row in rows}) == 10
    for index, row in enumerate(rows):
        db.add(MeasurementAudit(meas_id=row.meas_id, entered_by=worker,
                                entered_at=stamp(audit_day) + timedelta(seconds=15 * index),
                                entry_method="TYPED", accepted=True))
    db.commit()
print(f"Recording fixtures prepared for {today} IST")
PY
```

Start FastAPI in that shell.

```bash
.venv/bin/python -m uvicorn --app-dir backend app.main:app --host 127.0.0.1 --port 8019
```

In the second shell, set `NK_TAKE_DIR` to the path printed during setup. Build the production bundle into that take directory so another build cannot replace the recording assets or their API URL.

```bash
NK_TAKE_DIR=/tmp/nk-demotake.REPLACE_WITH_YOUR_DIRECTORY
VITE_API_BASE_URL=http://127.0.0.1:8019 npm --prefix frontend run build -- --outDir "$NK_TAKE_DIR/web"
npm --prefix frontend run preview -- --outDir "$NK_TAKE_DIR/web" --host 127.0.0.1 --port 5179 --strictPort
```

Check `http://127.0.0.1:8019/health` and the app root before recording. For technical checks, run `DATABASE_URL=sqlite:///:memory: .venv/bin/python -m pytest backend/tests -q` and `make parity PYTHON=.venv/bin/python` in the recording shell.
