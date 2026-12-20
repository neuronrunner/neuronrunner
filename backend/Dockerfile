# Multi-stage Dockerfile for NeuronRunner Django ASGI Backend
FROM python:3.12-slim AS builder

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libpq-dev \
    curl \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --prefix=/install -r requirements.txt

# Final runtime stage
FROM python:3.12-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000

RUN apt-get update && apt-get install -y --no-install-recommends \
    libpq5 \
    curl \
    git \
    docker-cli \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /install /usr/local
RUN python -c "import nltk; nltk.download('stopwords', download_dir='/usr/local/share/nltk_data', raise_on_error=True)"

RUN groupadd --system --gid 10001 appuser \
    && useradd --system --uid 10001 --gid appuser --create-home --shell /usr/sbin/nologin appuser

COPY --chown=appuser:appuser . /app

RUN mkdir -p /app/workspaces /app/media /app/staticfiles \
    && chown -R appuser:appuser /app/workspaces /app/media /app/staticfiles

USER appuser
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:8000/health/ || exit 1

CMD ["sh", "-c", "exec uvicorn app.asgi:application --host 0.0.0.0 --port ${PORT:-8000} --loop uvloop --http httptools --ws auto --workers ${ASGI_WORKERS:-1} --proxy-headers --forwarded-allow-ips='*' --timeout-graceful-shutdown 35"]
