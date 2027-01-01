---
title: İlk ajanını çalıştır
description: Kodunun nerede çalışacağını seç, ajanına küçük bir görev ver ve sonucu doğrudan incele.
badge: Başlangıç
keywords: başlarken, genel bakış, yerel docker, bulut vm, ssh, ilk ajan, desktop, self-host
---

Neuron Runner; **Claude Code**, **OpenAI Codex**, **OpenCode** ve **Antigravity** gibi yapay zeka kodlama ajanlarını terminal, dosya editörü, Git diff görünümü ve canlı önizleme ile tek çalışma alanında çalıştırmanı sağlar.

İlk karar, **kodunun hangi makinede çalışacağıdır**. Hangi yolu seçersen seç, hepsi aynı çalışma alanına ve aynı [ilk görev rehberine](./03-first-task.md) bağlanır.

## Kodun nerede çalışsın?

| Seçim | İlk işlem | Sonraki adım |
| --- | --- | --- |
| **Bu bilgisayarda** (`$0/saat`) | [Desktop uygulamasını kur](./02-install-desktop.md) | [Yerel Docker](../02-environments/02-local-docker.md) konteyneri veya [Yerel klasör](../02-environments/03-local-folder.md) seç |
| **Bulutta** | Web üzerinden oturum aç ve [Bulut VM](../02-environments/04-cloud-vms.md) seç | Depo bağla ve görev başlat (indirme gerekmez) |
| **Kendi sunucumda** | Desktop **Denetim Merkezi → SSH** bölümünü aç | [SSH sunucusunu](../02-environments/05-ssh-servers.md) doğrula ve proje aç |

> [!TIP]
> **Yalnızca Bulut VM kullanacaksan** Desktop indirme adımını atlayıp doğrudan tarayıcıda başlayabilirsin. Ücretsiz yerel Docker, `127.0.0.1` port yönlendirme veya SSH sunucusu gerektiğinde Desktop’ı istediğin zaman kurabilirsin.

## Yerel ajan çalıştırma ve platform barındırma farkı

İki farklı kullanım şekli vardır:

- **Kendi bilgisayarında ajan çalıştırma (çoğu kullanıcı):** [Neuron Runner Desktop](./02-install-desktop.md) uygulamasını kur. Bilgisayarında tek bir izole Docker konteynerinde veya yerel klasörde `$0/saat` maliyetle çalışır; PostgreSQL, Redis veya Docker Compose kurulumu gerektirmez.
- **Tüm platformu kendi sunucunda barındırma (ekipler ve yöneticiler):** Açık kaynak Neuron Runner sunucusunu (PostgreSQL, Redis, backend API, önizleme vekili ve web arayüzü) kendi altyapında çalıştırmak için [Docker Compose ile self-hosting](../08-self-hosting/01-quickstart.md) veya [VPS kurulumu](../08-self-hosting/02-vps-install.md) rehberini izle.

## Çalışma alanının bölümleri

Kodun hangi makinede çalışırsa çalışsın arayüz aynıdır:

- **Makine seçici (sol menü):** **Yerel Docker**, **Yerel klasör**, **Bulut VM** ve bağlı makineler arasında geçiş yap; canlı CPU/RAM kullanımını izle.
- **Ajan sohbeti (orta alan):** Ajanını veya modelini seç, görevi yaz, araç çağrılarını canlı takip et ve istediğin anda durdur.
- **Araç paneli (sağ / bölünmüş sekmeler):** **Dosyalar** editöründe kodu incele, **Terminal** aç, **Git** panelinde satır bazlı farklara bak, **Tarayıcı** ile port önizle veya Bulut VM üzerinde canlı **Masaüstü (VNC)** kullan.

## Sonraki adımlar

1. **Yerel çalışma veya SSH kullanacaksan:** [Desktop kurulumu](./02-install-desktop.md) (`2 dk`).
2. **Makinen hazırsa:** Doğrudan [İlk görevin](./03-first-task.md) rehberine geçip küçük, güvenli bir değişikliği doğrula.
3. **Hangi ortamı seçeceğinden emin değilsen:** [Çalıştırma seçenekleri](../02-environments/01-ways-to-run.md) sayfasında dosya konumu, ücret, bağlantı kopması ve izinleri karşılaştır.
4. **Platformu kendi sunucuna kurmak istiyorsan:** [Docker Compose ile self-hosting](../08-self-hosting/01-quickstart.md) veya [VPS kurulumu](../08-self-hosting/02-vps-install.md) bölümüne geç.
