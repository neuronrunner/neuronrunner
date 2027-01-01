---
title: Yapılandırma
description: Self-hosted backend ve frontend için ortam değişkenleri referansı.
keywords: yapılandırma, configuration, env, secret_key, postgres, redis, docker_sandbox_image, oauth, smtp, turnstile, vite_docs_enabled
---

Backend ayarlarını ortam değişkenlerinden okur. Geliştirme `docker-compose.yml` dosyası önce `backend/.env.example`, varsa ardından `backend/.env` değerlerini yükler. Frontend, geliştirme sırasında `VITE_*` değişkenlerini derleme anında okur; üretim imajı `API_URL` değerini açılışta `/config.js` üzerinden alır.

## VPS kurulum aracını mı kullandın?

Başlamak için bu sayfayı düzenlemen gerekmez. [VPS kurulumu](./02-vps-install.md) `SECRET_KEY`, `WORKSPACE_KEYS_ENCRYPTION_KEY` ve veritabanı parolasını otomatik üretip `deploy/.env` içine yazar. Alan adı ve SMTP değişikliklerini CLI ile yap:

- `neuronrunner domain` — yeniden derlemeden alan adlarını taşır.
- `neuronrunner smtp` — giden e-posta ayarlarını günceller.

Diğer değişkenleri `deploy/.env` dosyasına ekleyip `neuronrunner restart` çalıştırabilirsin.

## Üretim kontrol listesi

- [ ] Uzun ve rastgele bir `SECRET_KEY` belirle: `python3 -c "import secrets; print(secrets.token_urlsafe(50))"`
- [ ] `DEBUG=False` yap.
- [ ] `ALLOWED_HOSTS`, `FRONTEND_BASE_URL`, `CORS_ALLOWED_ORIGINS` ve `CSRF_TRUSTED_ORIGINS` değerlerini gerçek alan adlarına ayarla.
- [ ] `PREVIEW_PROXY_BASE_URL` değerini uygulamadan **farklı bir origin** olarak belirle (ör. `https://preview.example.com`).
- [ ] Giriş kodlarının ulaşması için gerçek bir SMTP e-posta arka ucu yapılandır.
- [ ] Frontend, API ve önizleme vekilini HTTPS arkasına al.

> [!IMPORTANT]
> BYOK sağlayıcı anahtarları `WORKSPACE_KEYS_ENCRYPTION_KEY` (boşsa `SECRET_KEY` türevi) ile şifrelenir. Bu anahtarlardan birini değiştirmek kayıtlı anahtarları okunamaz hâle getirir; sabit tut ve yedekle.

## Temel değişkenler

| Değişken | Açıklama | Varsayılan |
| --- | --- | --- |
| `SECRET_KEY` | Django gizli anahtarı. Üretimde zorunludur. | — |
| `DEBUG` | Hata ayıklama modu. | `False` |
| `ALLOWED_HOSTS` | API’nin yanıt vereceği virgülle ayrılmış alan adları. | — |
| `FRONTEND_BASE_URL` | Frontend genel adresi (CORS ve OAuth yönlendirmeleri). | `http://localhost:3000` |
| `CORS_ALLOWED_ORIGINS`, `CSRF_TRUSTED_ORIGINS` | İzin verilen origin listeleri. | — |

## Veritabanı ve önbellek

| Değişken | Açıklama | Varsayılan |
| --- | --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USER`, `DB_PASSWORD` | PostgreSQL bağlantısı. | `localhost`, `5432`, `neuronrunner`, `postgres`, `postgres` |
| `REDIS_URL` | Channels, önbellek, WebSocket biletleri ve önizleme anahtarları için Redis. | `redis://127.0.0.1:6379/0` |

## Sandbox

Ayrıntılar için [Sunucu sandbox’ları](./04-sandbox.md) sayfasına bak.

| Değişken | Açıklama | Varsayılan |
| --- | --- | --- |
| `SANDBOX_PROVIDER` | Sandbox sağlayıcısı. | `docker` |
| `DOCKER_SANDBOX_IMAGE` | Çalışma alanı konteyner imajı. | `neuronrunner-sandbox:latest` |
| `DOCKER_SANDBOX_FALLBACK_IMAGE` | Tercih edilen imaj yoksa yedek imaj. | `python:3.11-slim` |
| `DOCKER_SANDBOX_NETWORK` | Sandbox’ların bağlanacağı Docker ağı. | — |
| `DOCKER_SANDBOX_MAX_CONCURRENT` | Çalışma alanı başına eşzamanlı sandbox sınırı (`0` sınırsız). | `3` |
| `LOCAL_WORKSPACE_ROOT` | Çalışma alanı dosyalarının sunucudaki dizini. | `backend/workspaces` |
| `SANDBOX_IDLE_TIMEOUT_DEFAULT` | Sandbox’ın boşta kalınca durma süresi (saniye). | `1800` |
| `PREVIEW_PROXY_BASE_URL`, `PREVIEW_PROXY_PORT` | Önizleme vekil adresi ve portu. | `http://127.0.0.1:8090`, `8090` |

## Kimlik doğrulama, MCP ve Frontend

- **OAuth ve e-posta:** `GOOGLE_CLIENT_ID/SECRET`, `GITHUB_CLIENT_ID/SECRET/REDIRECT_URI` (bkz. [GitHub bağlantısı ve yetkiler](../07-integrations/01-github-integration.md)), `EMAIL_HOST/PORT/USER/PASSWORD`, `TURNSTILE_*`.
- **MCP ve tarayıcı:** `REMOTE_ONLY_MCP` (`true`), `MCP_URL_VALIDATION_ENABLED` (`true`), `MCP_ALLOW_PRIVATE_URLS` (`false`), `BUILTIN_BROWSER_ENABLED` (`true`).
- **Frontend:** `VITE_API_URL`, `VITE_GOOGLE_CLIENT_ID`, `VITE_TURNSTILE_SITE_KEY`, `VITE_DOCS_ENABLED` (`true` olduğunda `/docs` etkinleşir).
