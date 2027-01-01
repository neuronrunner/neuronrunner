---
title: Mimari
description: React frontend, Django ASGI backend, sandbox’lar ve önizleme vekilinin birlikte nasıl çalıştığını gör.
keywords: mimari, architecture, react, vite, django, asgi, daphne, channels, postgres, pgvector, redis, docker
---

Neuron Runner, Django ASGI arka ucuyla konuşan bir React uygulamasıdır (aynı arayüz Electron tabanlı Desktop uygulaması olarak da paketlenir). Backend verileri PostgreSQL ve Redis’te tutar ve çalışma alanları için izole sandbox’lar çalıştırır.

```text
React 19 + Vite web uygulaması / Neuron Runner Desktop
  Sohbet | Dosyalar | Editör | Terminal | Git & PR | Tarayıcı | VNC
        │  HTTP (REST / SSE) + WebSocket
        ▼
Django 5.2 ASGI API (Daphne + Channels)
  chat | sandbox | mcp | model | issues | authentication | user
   │              │                 │
   ▼              ▼                 ▼
PostgreSQL     Redis             Docker / Bulut VM ──► Önizleme vekili (:8090)
+ pgvector     channels, cache,  izole çalışma
               WS biletleri,     ortamı
               önizleme token’ı
```

## Backend modülleri

| Uygulama | Sorumluluk |
| --- | --- |
| `authentication` | JWT kimlik doğrulama, tek kullanımlık e-posta kodu, Google/GitHub OAuth, isteğe bağlı Turnstile |
| `chat` | Akışlı LLM sohbeti, araç çağrıları, bellek, notlar, ekler |
| `sandbox` | Docker/VM çalışma zamanı, PTY terminal, port önizleme, Git, BYOK anahtarları, gizli anahtarlar |
| `mcp` | Model Context Protocol istemcisi, OAuth ve araç çalıştırma |
| `model` | Model kataloğu ve akıl yürütme ayarları |
| `issues` | Proje kapsamlı görev/sorun takibi |
| `openai_compat` | OpenAI uyumlu `/v1/chat/completions` ve `/v1/responses` uç noktaları |
| `user` | Kullanıcı modeli, profiller ve API anahtarları |
| `core` | Eklenti kayıt sistemi (bkz. [Eklentiler](./08-extensions.md)) |

## İstek akışı ve izolasyon

1. Sohbet yanıtları Server-Sent Events (yerel makinelerde Desktop köprüsü) üzerinden canlı akar.
2. Terminal bağlantıları Redis’te saklanan tek kullanımlık imzalı biletlerle WebSocket (yerelde Desktop IPC) üzerinden kurulur.
3. Port önizlemeleri ayrı bir origin üzerinden sunulduğu için sandbox içindeki uygulamalar Neuron Runner’ın çerezlerine veya depolamasına erişemez.
