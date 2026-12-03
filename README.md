# Nanha Kadam (नन्हा कदम)

Offline-capable, Hindi voice-first PWA and early-warning malnutrition engine for Uttar Pradesh Anganwadi Workers.

## Local setup

1. Clone the repository and copy `.env.example` to `.env`. Keep `.env` local; never commit secrets.
2. Install dependencies with `make setup` (Python and Node.js/npm required).
3. Run the services in separate terminals: `make run-api` and `make run-web`.
4. Generate the configured village summary with `make seed`, or run `python datagen/generate.py --seed 42 --asof 2026-10-15`.

Run the backend test with `make test`. The API is available at `http://localhost:8000/health` and the Vite app at `http://localhost:5173`.
