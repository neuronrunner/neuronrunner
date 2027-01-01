---
title: Yerel geliştirme
description: Neuron Runner backend ve frontend projelerini kaynak koddan hot-reload ile çalıştır.
keywords: yerel geliştirme, local development, kaynak kod, daphne, vite, postgres, redis, testler, vite_docs_enabled
---

Neuron Runner’ın kendi koduna katkı sağlarken bu kurulumu kullan. Sandbox’lar için Docker, veritabanı için PostgreSQL ve Channels için Redis gerekir (`localhost:5432` ve `localhost:6379`):

```bash
docker run -d --name nr-postgres -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=neuronrunner pgvector/pgvector:pg16
docker run -d --name nr-redis -p 6379:6379 redis:7-alpine
```

## Backend

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
python manage.py migrate
python manage.py createsuperuser
daphne -b 0.0.0.0 -p 8000 app.asgi:application
```

Port önizlemeleri için ikinci bir terminalde önizleme vekilini başlat:

```bash
python manage.py run_preview_proxy --host 127.0.0.1 --port 8090
```

## Frontend

```bash
cd frontend
npm ci
cp .env.example .env.local
npm run dev
```

Geliştirme sunucusu http://localhost:3000 adresinde açılır ve `VITE_API_URL` (`http://localhost:8000`) ile konuşur.

> [!TIP]
> Dokümantasyonu düzenlerken http://localhost:3000/docs altında canlı görmek için `frontend/.env.local` içine `VITE_DOCS_ENABLED=true` ekle.

## Testler

```bash tab="Backend"
cd backend
python manage.py check
python manage.py test
```

```bash tab="Frontend"
cd frontend
npm run typecheck
npm test
npm run build
```
