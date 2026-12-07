.PHONY: setup run-api run-web seed test golden parity coverage-content flags-check
PYTHON ?= /opt/anaconda3/bin/python3

setup:
	python -m pip install -r backend/requirements.txt
	python -m pip install -r datagen/requirements.txt
	npm --prefix frontend install

run-api:
	python -m uvicorn --app-dir backend app.main:app --reload

run-web:
	npm --prefix frontend run dev

seed:
	python -m alembic -c backend/alembic.ini upgrade head
	python backend/scripts/load_synth.py --seed 42 --asof 2026-12-05 --village-dir data/synth/village --reset --with-hero-extras
	python backend/scripts/compute_derived.py --asof 2026-12-05
	python -m pytest backend/tests/test_db_seed.py

test:
	$(PYTHON) -m pytest backend/tests ml/tests

golden:
	$(PYTHON) ml/generate_golden.py

parity:
	npm --prefix frontend test
	$(PYTHON) -m pytest ml/tests/test_kalman_conformal.py

coverage-content:
	$(PYTHON) content/validate_content.py

flags-check:
	$(PYTHON) -c 'import json; f=json.load(open("config/features.json")); stretch=["whatif","foods","route","muac_band"]; assert all(f.get(k) is False for k in stretch), f; print("Stretch flags safe (all false):", {k: f.get(k) for k in stretch})'
