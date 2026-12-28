# Nanha Kadam (नन्हा कदम)

Nanha Kadam is an offline-first child nutrition and follow-up app for Anganwadi Workers (AWWs) and Mukhya Sevikas. Workers record growth, attendance, and ration distribution in the field. Supervisors review ward trends, reconcile stock, and follow up on cases that need attention. The interface supports English and Hindi.

## Features

### Anganwadi Worker

| Feature | What it does |
| --- | --- |
| **Beneficiary roster** | Browse and search child, pregnancy, and lactation profiles. |
| **Child registration and household records** | Register a child with a first measurement, connect the child to a household, update a home location, and record when the family moves away. |
| **Daily priorities and home visits** | See three priority actions, review a child's visit history, listen to a record-based briefing, and record GPS proximity checks where location data is available. |
| **Growth measurements** | Record weight, length or height, and MUAC. Use Hindi dictation or typed entry, review data-quality warnings, and edit or delete an earlier reading. |
| **Growth and risk timeline** | Review WHO Z-scores, growth trends, plain-language risk reasons, the Kalman forecast where available, and recovery monitoring. |
| **Immunisation and illness** | Review the vaccine schedule and overdue doses, mark a dose given, and view recorded illness history. |
| **Referrals** | Prepare a prefilled referral for the recommended facility, print or save it as a PDF, and open a WhatsApp share preview. |
| **Centre attendance and meals** | Mark absentees in a batch roll-call, record meal participation and activity, and surface follow-ups for repeated misses or danger signs. |
| **VHSND weighing sessions** | Run a batch weighing session, track attendance, and record a repeat measurement to check scale discrepancies. |
| **Take-Home Ration (THR)** | Receive stock by batch, record pickups with a four-digit family code, log unverified handovers, and track the remaining balance. |

### Mukhya Sevika (Supervisor)

| Feature | What it does |
| --- | --- |
| **Ward heatmap and village map** | Compare child nutrition, weighing coverage, and field activity across wards. Open supporting records from an indicator. |
| **Cluster surveillance** | Review ward-level early-drift signals, EWMA charts, and the evidence behind a cluster investigation. |
| **Referral oversight** | Review referral status and outstanding cases across the sector. |
| **Data quality and scale spot checks** | See rapid-entry, uniform-growth, and stock discrepancy findings. Review a small sample of children for scale spot checks. |
| **Household location audit** | Review location corrections, out-of-range visits, and migration records. |
| **THR reconciliation and callbacks** | Compare stock received, distributed, verified, and remaining. Record a callback result and open an investigation when a family reports missing ration. Hindi IVRS has integration endpoints and requires a connected dialer for outbound calls. |
| **Promises Kept** | Review follow-up evidence, assign an owner and due date, and track completion. |
| **Readiness and impact** | Review Abhyas training readiness and worker impact, including ward stories based on verified records. |

### Guidance, training, and offline use

- **Poochhiye** answers questions using the guidebook or scoped records and asks the worker to confirm a near match for a child's name.
- **Sunaiye and teach-back** provide counselling audio and comprehension prompts.
- **Abhyas** offers practice cases, hints, and a voice drill in a separate practice workspace.
- **Replay** lets the team review an earlier snapshot in read-only mode.
- **Offline access and sync** use ward-scoped records cached in Dexie. After an initial online sign-in and load, workers can reopen their workspace, save supported changes offline, and sync on reconnect. Voice recognition depends on the browser and connection.

The repo also contains feature-flagged experiments for what-if risk simulation, local food guidance, route planning, and MUAC band entry.

## Architecture

- **Frontend** uses React, Vite, and a Workbox service worker. Dexie manages local records and the sync queue. [Frontend](frontend)
- **Backend** uses FastAPI, SQLAlchemy, and Alembic. It scopes access by role and ward, syncs offline records, and stores operational data in SQLite locally or PostgreSQL on Render. [Backend](backend)
- **Risk engine** combines WHO growth rules, indicators such as repeated missed meals, and the browser's compact logistic model. Growth charts can show Kalman-filtered trends. Recovery rules require follow-up evidence before lowering a tier. The API also evaluates risk using server-side rules. [Browser engine](frontend/src/lib/riskEngine.js) · [Backend engine](backend/app/services/risk_engine.py)
- **Knowledge and research** include bilingual guidance, synthetic seed data, training and evaluation scripts, and shared test fixtures. The LightGBM benchmark is documented in the research pipeline. [Content](content) · [ML](ml) · [Contract tests](contract-tests/golden)

## Run a local demo

The commands below assume you are in the repository root and have Python and Node.js installed. The Render Blueprint pins Python 3.12 and Node.js 22.

```bash
git clone https://github.com/vennelavarshini18/Nanha-Kadam.git
cd Nanha-Kadam
cp .env.example .env
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements.txt -r datagen/requirements.txt
npm --prefix frontend ci
```

For the local synthetic demo, set `DATABASE_URL=sqlite:///./nanha_kadam.db`, `DEMO_MODE=true`, and a persistent `JWT_SECRET_KEY` in your local `.env`. Generate a signing key with `python -c "import secrets; print(secrets.token_urlsafe(32))"`. Keep `.env` out of Git. The bundled JSON supplies the demo data.

Apply migrations and seed a fresh local SQLite database. The explicit database URL below keeps this step local even if your checkout has a hosted database configured.

```bash
export DATABASE_URL=sqlite:///./nanha_kadam.db
export DEMO_MODE=true
python -m alembic -c backend/alembic.ini upgrade head
PYTHONPATH=backend python - <<'PY'
from app.db.session import SessionLocal
from app.services.seed_db import seed_database_from_village

with SessionLocal() as db:
    print(seed_database_from_village(db, demo_bundle=True))
PY
```

Start FastAPI in the same shell.

```bash
python -m uvicorn --app-dir backend app.main:app --reload --port 8000
```

Start Vite in another terminal. When using the command below, Vite proxies requests to the local API.

```bash
VITE_API_BASE_URL= VITE_API_TARGET=http://127.0.0.1:8000 npm --prefix frontend run dev
```

Open [the local app](http://localhost:5173/), [the health endpoint](http://localhost:8000/health), or [the API docs](http://localhost:8000/docs).

| Demo role | User ID | PIN |
| --- | --- | --- |
| Anganwadi Worker, Ward 3 | `usr_aww_3` | `1234` |
| Mukhya Sevika | `usr_sup_01` | `1234` |

These credentials apply in Demo Mode. Use the bilingual click paths and recording fixtures for an end-to-end walkthrough. [Demo runbook](docs/DEMO_RUNBOOK.md)

## Checks

```bash
DATABASE_URL=sqlite:///:memory: python -m pytest backend/tests
python -m pytest datagen/tests/test_acceptance.py
python content/validate_content.py
npm --prefix frontend test
npm --prefix frontend run build
make parity PYTHON=.venv/bin/python
```

See the [schema reference](docs/SCHEMA.md), [API register](docs/api-register.md), and [Render deployment guide](docs/deploy-render.md).
