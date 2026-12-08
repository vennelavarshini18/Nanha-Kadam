# Nanha Kadam (नन्हा कदम)

Offline-capable, Hindi voice-first PWA and layered-authority early-warning malnutrition engine for Uttar Pradesh Anganwadi Workers (AWWs) and Mukhya Sevikas.

The browser uses the compact risk model and the API uses a rule-based risk evaluator. Both preserve the WHO L1 minimum tier. The LightGBM results in the model card describe the synthetic benchmark.

---

## Quick Start (New User)

### 1. Clone & Configure Environment
```bash
git clone https://github.com/vennelavarshini18/Nanha-Kadam.git
cd Nanha-Kadam
cp .env.example .env
```
- The example uses local SQLite (`DATABASE_URL=sqlite:///./nanha_kadam.db`) and deterministic Hindi voice parsing. Generate a signing key with `python -c "import secrets; print(secrets.token_urlsafe(32))"` and set it as `JWT_SECRET_KEY` in `.env`.
- Set `DATA_ENCRYPTION_KEY` before starting the API or loading data. Follow the field encryption setup below for a new installation or an upgrade.
- Set `DEMO_MODE=true` with synthetic demo data. The built-in accounts use PIN `1234`. A single-process demo with no valid signing key uses a temporary key and needs a new online sign-in after the API restarts. With Demo Mode off, each account needs its own server-provisioned PIN and the server needs a configured signing key.
- Sign in online once on the device. A demo session can then reopen offline without a time limit. Other sessions can reopen offline for up to seven days after the last online verification. API access still expires after 24 hours. Queued records stay on the device and sync after the worker signs in online again. Signing out removes offline access.
- Voice measurements are parsed on the first-party server. With `ANTHROPIC_API_KEY` set, the server can send allowlisted number phrases to convert spoken measurement values. The voice audit keeps structured fields and omits the transcript and child reference. Never commit `.env`.

### 2. Install Dependencies
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt
pip install -r datagen/requirements.txt
npm --prefix frontend install
```

### 3. Generate Datasets & Offline Seeds
```bash
python datagen/generate.py --seed 42 --asof 2026-10-15
```

The demo uses the bundled JSON files in `frontend/public/seeds`. Run the generator above only if you need the separate research dataset.

### 4. Initialize & Seed Database

Run these commands from the repository root so migration, seeding, and the API all use the same SQLite file.

```bash
python -m alembic -c backend/alembic.ini upgrade head
python -c "
import sys; sys.path.insert(0, 'backend')
from datetime import date
from app.db.session import SessionLocal
from app.services.seed_db import seed_database_from_village
with SessionLocal() as db:
    print(seed_database_from_village(db, asof=date(2026, 10, 15), demo_bundle=True))
"
```

Use a fresh database for this demo seed. The seeder keeps data in an already populated database.

After pulling an update, run `python -m alembic -c backend/alembic.ini upgrade head` against the database configured for the API before restarting it. Run the encryption backfill once when upgrading an existing database to field encryption.

### 5. Run the Web App (2 Terminals)
**Terminal 1 — FastAPI Backend (`http://localhost:8000`):**
```bash
uvicorn --app-dir backend app.main:app --reload --port 8000
```
- Health check: `http://localhost:8000/health`
- Interactive API docs: `http://localhost:8000/docs`

**Terminal 2 — React + Vite PWA (`http://localhost:5173`):**
```bash
npm --prefix frontend run dev
```

### First-time child registration

Sign in as an Anganwadi Worker and open **Today → Add New Child**. Enter the child's name once and review its Hindi spelling. On browsers with speech recognition, tap a field’s microphone to dictate in Hindi. The form creates a new household and requires the caregiver details, first measurement and health-history responses. You can skip GPS. Saving opens the child profile immediately and queues one registration transaction for automatic sync.

On the child profile, use **Household and enrollment** to update a home pin with a reason or record that the child moved out. Synced pin changes and out-of-range visits are visible to supervisors under **DQ & THR → Household location audit**. Migrated children remain accessible in the archived roster and leave active work queues. Household pins are stored with scoped access. Visit checks sync the result and accuracy without the raw visit coordinates.

---

## Verification & Tests
```bash
# Datagen & WHO acceptance tests
pytest datagen/tests/test_acceptance.py -v

# Backend API, RBAC, L0/L1/L2, RAG & DB seed tests
pytest backend/tests -v

# Content schema & WHO alignment validation
python content/validate_content.py

# Frontend production PWA build
npm --prefix frontend run build

# Frontend regression tests
npm --prefix frontend test
```

## Field encryption setup

From the repo root, create or update the private `.env`. This PowerShell command
generates a key only when an existing value is absent or blank and writes it
directly to the file.

```powershell
if (!(Test-Path -LiteralPath '.env')) { Copy-Item '.env.example' '.env' }
if (!(Select-String -LiteralPath '.env' -Pattern '^\s*DATA_ENCRYPTION_KEY\s*=\s*\S' -Quiet)) {
    $nkEncryptionBytes = New-Object byte[] 32
    $nkRng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $nkRng.GetBytes($nkEncryptionBytes) } finally { $nkRng.Dispose() }
    $nkEnvLines = @(Get-Content -LiteralPath '.env' | Where-Object { $_ -notmatch '^\s*DATA_ENCRYPTION_KEY\s*=' })
    $nkEnvLines += 'DATA_ENCRYPTION_KEY=' + [Convert]::ToBase64String($nkEncryptionBytes)
    [IO.File]::WriteAllLines((Resolve-Path -LiteralPath '.env').Path, [string[]]$nkEnvLines)
    Remove-Variable nkEncryptionBytes,nkEnvLines
}
```

Keep a protected backup of the key in an approved secrets store, separate from the
database backup. Make sure all API instances use the same key and keep it separate
from `JWT_SECRET_KEY`. For an existing database, stop API workers and sync
traffic, back up the database, then run the following with the same
`DATABASE_URL` used by the API.

```powershell
& .\.venv312\Scripts\python.exe -m pip install -r backend/requirements.txt
& .\.venv312\Scripts\python.exe -m alembic -c backend/alembic.ini upgrade head
& .\.venv312\Scripts\python.exe backend/scripts/encrypt_existing_text.py
```

Use your own environment's Python path if it differs. A second backfill with the
same key should report zero updated rows. The migration widens bounded columns
on PostgreSQL. SQLite already accepts ciphertext at any length in those columns.
Backfill uses one database transaction and leaves existing sync versions intact.

To rotate the key, stop the API, take a protected backup, and keep the **old key**
set in `.env`. Generate a new 32-byte Base64 key in your secrets store, run
`python backend/scripts/encrypt_existing_text.py --rotate`, and enter the new key
at its hidden prompt. After it succeeds, replace `DATA_ENCRYPTION_KEY` in the
environment for all workers and restart. Keep the old key available to restore
backups taken before rotation. If the command fails, keep the old environment
and investigate before restarting.

The browser keeps a separate account database and a non-exportable encryption key
in its local account vault. Loss of the browser profile or key can make unsynced
records unrecoverable. Offline access follows the signed session grant. On upgrade,
legacy maternal records are imported only when their account or legacy ward can
be verified. Unattributed records are left in place for authorized recovery.

Use HTTPS in production, restrict access to the API and browser profile, and use
database-volume, device, and backup encryption. Numeric measurements, GPS,
dates, identifiers, enums, and risk flags remain in their original columns.
Plaintext may remain in pre-migration backups, transaction logs, or old disk
pages. Field encryption preserves authorized reads, so compromised application
code, browser script execution, or access to the browser profile can expose data.
Free-form visit drafts, teach-back replies, and cluster questions stay out of
external LLM requests. The manual visit and teach-back workflows remain available.
