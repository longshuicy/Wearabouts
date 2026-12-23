# Wearabouts: FastAPI backend + React web app. Everything (photos, labels, looks) runs in the backend.
PY ?= .venv/bin/python
PYTHON_BOOTSTRAP ?= python3

.PHONY: setup dev api serve up down test web-build

setup:
	$(PYTHON_BOOTSTRAP) -m venv .venv
	.venv/bin/pip install --upgrade pip
	.venv/bin/pip install -r requirements-backend.txt pytest httpx
	npm --prefix web install
	git config core.hooksPath .githooks   # pre-commit hook that blocks secrets

# Backend (:8000) + Vite (:5173, proxies /api and /media to the backend). Ctrl-C stops both.
dev:
	trap 'kill 0' INT TERM EXIT; $(PY) -m uvicorn backend.app:app --reload --port 8000 & npm --prefix web run dev

api:
	$(PY) -m uvicorn backend.app:app --reload --port 8000

# Build the web app and serve everything from the backend on :8000.
serve: web-build
	$(PY) -m uvicorn backend.app:app --port 8000

web-build:
	npm --prefix web run build

# Docker: build and start on http://localhost:8000 (data stays in ./data).
up:
	docker compose up -d --build

down:
	docker compose down

test:
	$(PY) -m pytest -q tests
