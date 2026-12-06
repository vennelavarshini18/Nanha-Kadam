# Nanha Kadam (नन्हा कदम)

Offline-capable, Hindi voice-first PWA and layered-authority early-warning malnutrition engine for Uttar Pradesh Anganwadi Workers (AWWs) and Mukhya Sevikas.

---

## Quick Start (New User)

### 1. Clone & Configure Environment
```bash
git clone https://github.com/vennelavarshini18/Nanha-Kadam.git
cd Nanha-Kadam
cp .env.example .env
```
- Default `.env` works out-of-the-box with local SQLite (`DATABASE_URL=sqlite:///./nanha_kadam.db`) and deterministic Hindi voice parsing.
- Optional keys: `ANTHROPIC_API_KEY` (or `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENAI_API_KEY`) for LLM voice extraction, and `BHASHINI_*` for Bhashini ASR. Never commit `.env`.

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
python frontend/scripts/export_seeds.py
```

### 4. Initialize & Seed Database
```bash
(cd backend && alembic upgrade head)
python -c "
import sys; sys.path.insert(0, 'backend')
from datetime import date
from app.db.session import SessionLocal
from app.services.seed_db import seed_database_from_village
with SessionLocal() as db:
    print(seed_database_from_village(db, asof=date(2026, 10, 15)))
"
```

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

---

## Verification & Tests
```bash
# Datagen & WHO acceptance tests (11 tests)
pytest datagen/tests/test_acceptance.py -v

# Backend API, RBAC, L0/L1/L2, RAG & DB seed tests
pytest backend/tests -v

# Content schema & WHO alignment validation
python content/validate_content.py

# Frontend production PWA build
npm --prefix frontend run build
```
