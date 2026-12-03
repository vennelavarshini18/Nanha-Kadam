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
	python datagen/generate.py --seed 42 --asof 2026-10-15

test:
	python -m pytest backend/tests
