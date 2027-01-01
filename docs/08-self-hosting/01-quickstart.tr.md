---
title: Docker Compose ile self-hosting
description: Açık kaynak Neuron Runner platformunun tamamını (PostgreSQL, Redis, backend, önizleme vekili ve frontend) Docker Compose ile çalıştır.
badge: 5 dk
keywords: docker compose, self-host, quickstart, postgres, redis, backend, preview proxy, açık kaynak
---

> [!NOTE]
> Yalnızca kendi bilgisayarında `$0/saat` maliyetle ajan çalıştırmak istiyorsan Docker Compose’a ihtiyacın yoktur — bunun yerine [Desktop kurulumu](../01-getting-started/02-install-desktop.md) rehberini izle.

Bu rehber, kendi sunucun veya makinen üzerinde tüm Neuron Runner yığınını (PostgreSQL, Redis, backend, önizleme vekili ve frontend) Docker Compose ile başlatır.

> [!TIP]
> Üretim sunucusuna kurmak istiyorsan [VPS kurulumu](./02-vps-install.md) tek komutla HTTPS, gizli anahtarlar, sandbox güvenlik duvarı ve günlük yedekleme kurar.

## Ön koşullar

- Docker Engine ve Docker Compose v2
- En az bir LLM API anahtarı (OpenRouter, OpenAI, Anthropic, Gemini) veya yerel bir Ollama sunucusu

## 1. Depoyu klonla

```bash
git clone https://github.com/neuronrunner/neuronrunner.git
cd neuronrunner
cp backend/.env.example backend/.env
```

Yerel deneme için `backend/.env` isteğe bağlıdır. Dosya yoksa Compose, `backend/.env.example` varsayılanlarını (hata ayıklama modu ve geliştirme `SECRET_KEY`) kullanır.

> [!WARNING]
> Bu kurulum yerel değerlendirme içindir. İnternete açmadan önce [VPS kurulum aracını](./02-vps-install.md) kullan veya gerçek bir `SECRET_KEY` ile `DEBUG=False` ayarla (bkz. [Yapılandırma](./03-configuration.md)).

## 2. Sandbox imajını derle

```bash
docker build -f Dockerfile.sandbox -t neuronrunner-sandbox:latest .
```

Her çalışma alanı konteyneri bu imajı kullanır. Bu adımı atlarsan Neuron Runner `python:3.11-slim` yedek imajına düşer.

## 3. Yığını başlat

```bash
docker compose up -d --build
```

| Servis | Adres |
| --- | --- |
| Frontend | http://localhost:3000 |
| Backend API | http://localhost:8000 |
| Port önizleme vekili | http://localhost:8090 |

## 4. Oturum aç ve yapay zekanı bağla

1. http://localhost:3000 adresini aç ve hesap oluştur. Varsayılan konsol e-posta arka ucunda tek kullanımlık kod backend loglarında görünür: `docker compose logs -f backend`.
2. İlk girişte açılan **Hello** sayfasından bir API anahtarı bağla veya Claude, ChatGPT, Antigravity aboneliğinle giriş yap.
3. Yeni bir sohbet açıp [İlk görevin](../01-getting-started/03-first-task.md) adımlarını dene.

> [!TIP]
> Henüz kredi eklemediysen OpenRouter’da ücretsiz modelleri filtreleyebilir veya OpenCode’un ücretsiz modellerini kullanabilirsin. Bkz. [Modeller ve API anahtarları](../03-ai-agents/02-models-and-byok.md).
