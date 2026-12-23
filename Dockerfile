# Wearabouts: the backend serving the API, garment images and the built web app on :8000.

# --- web app ---------------------------------------------------------------
FROM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# --- backend ---------------------------------------------------------------
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    WEARABOUTS_DATA_DIR=/app/data \
    WEARABOUTS_WEB_DIST=/app/web/dist \
    U2NET_HOME=/app/data/models
RUN apt-get update && apt-get install -y --no-install-recommends curl libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt requirements-backend.txt ./
RUN pip install -r requirements-backend.txt
COPY pipeline/ pipeline/
COPY backend/ backend/
COPY config/ config/
COPY prompts/ prompts/
COPY --from=web /web/dist web/dist
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD curl -fs http://localhost:8000/api/health || exit 1
# Migrations run on startup (backend/app.py).
CMD ["uvicorn", "backend.app:app", "--host", "0.0.0.0", "--port", "8000"]
