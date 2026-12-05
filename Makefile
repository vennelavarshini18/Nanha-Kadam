.PHONY: setup run-api run-web seed test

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
	python -m pytest backend/tests
