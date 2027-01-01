---
title: Projeler ve hazırlık betikleri
description: Git repolarını bağla, kurulum ve bakım betikleri tanımla, projeye özel şifreli gizli anahtarları ve bağımlılık önbelleğini yönet.
keywords: projeler, ortamlar, environments, kurulum betiği, bakım betiği, secrets, env, önbellek, monorepo, worktree
---

**Projeler** (eski adıyla ortamlar), Git repolarını tekrarlanabilir çalışma yapılandırmalarına bağlar: kurulum ve bakım betikleri, projeye özel şifreli gizli anahtarlar ve ajana özel talimatlar bir aradadır.

## Proje oluşturma

Her çalışma alanında sol menüden (**Projeler → +**) veya sohbet çubuğundan **sınırsız proje** oluşturabilirsin:

1. **GitHub Repo (önerilen):** Bağlı GitHub reponu seç (veya URL / `owner/repo` gir) ve varsayılan dalı belirle. Proje anında kaydedilir; repo ilk görevinde veya **Kurulumu çalıştır** dediğinde otomatik klonlanır.
2. **Yeni Klasör / Mevcut Klasör:** `/workspace` altında yeni bir Git klasörü oluştur veya mevcut bir klasörü bağla (Desktop’ta doğrudan bilgisayarındaki bir klasörü de açabilirsin).

İsteğe bağlı olarak **Kurulum betikleri, gizli anahtarlar ve talimatlar** bölümünü açıp şunları yapılandırabilirsin:

- **Teknoloji şablonları:** `Node / npm`, `pnpm`, `Python / uv`, `Go` ve `Rust` için tek tıkla varsayılanlar.
- **Kurulum betiği (Setup script):** Yeni başlangıçta veya kilit dosyaları değiştiğinde otomatik çalışır (ör. `npm ci`, `uv sync`).
- **Bakım betiği (Maintenance script):** Bir sohbet izole Git worktree açtığında otomatik çalışır.
- **Çalışma alt klasörü:** Monorepo’lar için alt dizin (ör. `apps/web`).
- **Proje gizli anahtarları (`.env`):** Şifreli saklanır ve yalnızca bu projedeki ajan çalıştırmalarına enjekte edilir. Aynı isimli anahtarlar çalışma alanı gizli anahtarlarını geçersiz kılar.
- **Ajan talimatları:** Repo kuralları, test komutları veya ek bağlam notları.

## Çalışmaların korunması ve bağımlılık önbelleği

- **Devam eden çalışma:** Commit edilmemiş değişiklikler, yeni dosyalar ve gönderilmemiş commit’ler oturumlar arasında otomatik korunur.
- **Bağımlılık önbelleği:** Kurulu bağımlılıklar (`node_modules`, Python sanal ortamları vb.) kilit dosyası bazında önbelleklenir; böylece sonraki oturumlar çok daha hızlı açılır. Kullanılmayan önbellekler 7 gün sonra temizlenir; istersen **Proje Ayarları → Betikler ve Önbellek → Önbelleği temizle** ile hemen silebilirsin.

> [!TIP]
> Git’i tek doğruluk kaynağı olarak kullan ve dallarını düzenli push et. Çok büyük veri setlerini, medya dosyalarını veya model ağırlıklarını çalışma klasöründe tutmak yerine S3/R2/Hugging Face gibi harici depolamada sakla ve yerel yolları `.gitignore` içine ekle.

## Projeyi başka bir makineye kopyalama

Desktop’ta proje menüsünden **Projeyi makineye kopyala** seçeneğiyle kayıtlı dosyaları ve Git geçmişini **Bu Bilgisayar**, **Yerel Docker** ve **Bulut VM** arasında taşıyabilirsin. Güvenlik gereği yerel `.env` dosyaları, bağımlılık önbellekleri, Git hook’ları ve sohbet geçmişi kopyalanmaz.

## Proje ayarları

Herhangi bir projenin yanındaki ayarlar simgesine tıklayarak şunları yönetebilirsin:

- **Genel:** Ad, açıklama, repo URL’si, varsayılan dal, çalışma alt klasörü ve ajan talimatları.
- **Betikler ve Önbellek:** Kurulum/bakım betikleri, durum (`Idle` / `Running` / `Ready` / `Failed`), son kurulum çıktısı, **Kurulumu çalıştır** ve **Önbelleği temizle**.
- **Gizli Anahtarlar (Secrets):** Projeye özel şifreli değişkenler (tek tek veya `.env` toplu yapıştırma) ve çalışma alanından miras alınan anahtarların özeti.
