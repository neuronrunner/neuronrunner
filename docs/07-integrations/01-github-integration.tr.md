---
title: GitHub bağlantısı ve yetkiler
description: Özel depoları klonlamak, PR açmak ve PR Otomatik İnceleme için GitHub bağla; self-hosted sunucular için OAuth kurulumunu gör.
keywords: github, oauth, yetkiler, izinler, pat, github_token, auto-review, callback, client_id, self-host
---

GitHub bağlantısı; tek tıkla depo klonlama, dal gönderme, PR açma/inceleme, Issue görüntüleme ve isteğe bağlı **PR Otomatik İnceleme (Auto-Review)** özelliklerini etkinleştirir.

## GitHub hesabını bağlama (kullanıcılar)

1. **Ayarlar → Entegrasyonlar** (veya proje oluşturucu / Pull Requests sayfasındaki **GitHub Bağla**) düğmesini aç.
2. GitHub üzerinde depo erişim izinlerini onayla.
3. Bağlantı tamamlandığında [Projeler ve hazırlık betikleri](../04-workspace/01-environments.md) üzerinden depolarını seçebilir ve [Değişiklikler, Commit, PR ve CI](../05-git-and-reviews/01-git-and-github.md) akışını kullanabilirsin.

### OAuth olmadan özel depolar (Personal Access Token)

GitHub OAuth bağlamak istemiyorsan (ör. minimal self-hosted kurulumda), çalışma alanı veya proje gizli anahtarı olarak `GITHUB_TOKEN` adıyla bir Personal Access Token ekleyebilirsin. Anahtar şifreli saklanır ve sandbox’a ortam değişkeni olarak enjekte edilir.

## Sunucu yöneticisi kurulumu (self-hosted GitHub OAuth)

> [!NOTE]
> **Neuron Runner Cloud** üzerinde GitHub OAuth zaten yapılandırılmıştır. Bu bölümü yalnızca kendi self-hosted sunucunu işletiyorsan uygula.

1. GitHub’da **Settings → Developer settings → OAuth Apps → New OAuth App** yolunu aç.
2. **Authorization callback URL** alanını backend geri dönüş adresine ayarla (`GITHUB_REDIRECT_URI` değeriyle birebir aynı olmalıdır, ör. `https://api.example.com/auth/github/callback/`).
3. Kimlik bilgilerini `backend/.env` (veya VPS kurulumunda `/opt/neuronrunner/deploy/.env`) dosyasına ekleyip backend’i yeniden başlat:

```bash
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
GITHUB_REDIRECT_URI=https://api.example.com/auth/github/callback/
```

Aynı OAuth uygulaması hem **GitHub ile giriş yap** hem de çalışma alanı depo erişimi için kullanılır.

## Beklenen sonuç ve ilk iki olası sorun

**Beklenen sonuç:** GitHub depoların **Projeler → +** listesinde görünür; dal push ve PR açma işlemleri parola sormadan tamamlanır.

- **Kuruluş (Organization) deposu listede görünmüyor:** GitHub kuruluş ayarlarındaki **Third-party access** bölümünden Neuron Runner erişiminin onaylandığını kontrol et.
- **Self-hosted girişte `redirect_uri_mismatch` hatası:** `backend/.env` içindeki `GITHUB_REDIRECT_URI` değerinin GitHub OAuth App kaydındaki URL ile (`https://` ve son `/` dahil) birebir aynı olduğunu doğrula.
