---
title: Sunucu sandbox’ları
description: Self-hosted sunucuda çalışma alanı konteynerlerinin nasıl oluşturulduğunu, sınırlandığını, izole edildiğini ve durdurulduğunu öğren.
keywords: sandbox, docker, dockerfile, runtime, ağ izolasyonu, güvenlik duvarı, idle timeout, preview proxy, docker.sock
---

Self-hosted Neuron Runner sunucusunda her çalışma alanı kodunu kendi Docker konteynerinde (*default runtime*) çalıştırır. Ajanın dosya/komut araçları, terminal ve port önizlemeleri bu konteyner üzerinde çalışır.

## Sandbox imajı

Depo kökündeki `Dockerfile.sandbox` varsayılan imajı derler:

```bash
docker build -f Dockerfile.sandbox -t neuronrunner-sandbox:latest .
```

Kendi imajını kullanmak için `DOCKER_SANDBOX_IMAGE` değişkenini ona yönlendir. Tercih edilen imaj bulunamazsa `DOCKER_SANDBOX_FALLBACK_IMAGE` (`python:3.11-slim`) kullanılır.

> [!TIP]
> Ajanın beklediği araçların korunması için özel imajını `FROM neuronrunner-sandbox:latest` satırıyla başlat.

## Dosyalar, kalıcılık ve izolasyon

- Çalışma alanı dosyaları sunucuda `LOCAL_WORKSPACE_ROOT` altında saklanır ve konteynere `/workspace` olarak bağlanır (VPS kurulumunda `deploy/data/workspaces`). Konteyner durdurulsa bile dosyalar silinmez.
- Konteynerler CPU, bellek ve süreç limitleri (`--pids-limit 256`) ile `--security-opt no-new-privileges` bayrağıyla başlatılır.
- [VPS kurulumu](./02-vps-install.md) `DOCKER_SANDBOX_NETWORK=nr-sandboxes` ağını ve güvenlik duvarı kurallarını ayarlayarak sandbox kodunun ana sunucuya, özel ağlara (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) ve bulut metadata adreslerine erişmesini engeller.

## Çalışma alanı başına birden fazla runtime

`SANDBOX_PROVIDER=docker` ile bir çalışma alanında aynı anda birden fazla sandbox (ör. API ve worker) çalıştırılabilir. Eşzamanlı sınır `DOCKER_SANDBOX_MAX_CONCURRENT` (varsayılan `3`, `0` sınırsız) ile yönetilir; tüm runtime’lar aynı `/workspace` dizinini paylaşır.

## Boşta kalma süresi, önizleme ve Docker soketi

- Etkinlik olmayan sandbox’lar `SANDBOX_IDLE_TIMEOUT_DEFAULT` saniye (varsayılan 30 dk) sonra durdurulur; gerektiğinde dosyalar korunarak yeniden başlar.
- HTTP portları `run_preview_proxy` (port `8090`) üzerinden kısa ömürlü Redis anahtarlarıyla sunulur; çerez güvenliği için önizleme vekilini uygulamadan ayrı bir alan adı/portta barındır.
- Backend `/var/run/docker.sock` üzerinden Docker ile haberleştiği için Neuron Runner’ı yalnızca buna ayrılmış bir sunucuda çalıştır.
