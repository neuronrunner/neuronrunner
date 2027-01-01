---
title: Sorun giderme
description: macOS, Windows, Linux, Bulut VM ve self-hosted kurulumlarda sık karşılaşılan belirtiler ve gerçek hata mesajları için hızlı çözümler.
badge: Başvuru
keywords: sorun giderme, troubleshooting, hata, docker bulunamıyor, docker daemon, 502 bad gateway, önizleme açılmıyor, permission denied, publickey, ssh, oturum açma, oom, exit code 137, libfuse2, ajan başlamıyor
---

Yaşadığın belirtiye veya gördüğün gerçek hata mesajına göre çözümü bul. `⌘K` (veya `Ctrl+K`) ile hata metnini doğrudan aramaya yapıştırabilirsin.

## Ajan başlamıyor veya kullanılabilir model yok

**Etkilenen platformlar:** Tümü (Desktop, Bulut VM, Self-hosted)

**Belirtiler:**
- Sohbet çubuğu kullanılabilir model/sağlayıcı olmadığını bildiriyor veya `/hello` sayfasına yönlendiriyor.
- Bir CLI ajanı (**Claude Code**, **Codex**, **OpenCode**, **Antigravity**) kimlik doğrulama hatasıyla hemen duruyor.

**Çözümler:**
1. **Ayarlar → Sağlayıcı Anahtarları** bölümünden en az bir API anahtarı ekle veya anahtar gerektirmeyen yerleşik ücretsiz modeller için **OpenCode** seç.
2. Makine değiştirdiysen (ör. **Yerel Docker** → **Bulut VM**), CLI ajanında yeniden oturum aç — CLI oturumları her makinenin kendi ev dizininde tutulur ve makineler arasında kopyalanmaz.
3. Desktop’ta **Antigravity** veya yerel CLI ajanları için ilgili CLI’nin bilgisayarında oturum açık olduğunu doğrulayıp ajan seçiciyi yenile.
4. Self-hosted sunucudaki yerel modellerde (Ollama / vLLM) `localhost` yerine `http://host.docker.internal:11434/v1` kullan ve **Test** düğmesine tıkla.

## Docker bulunamıyor veya servis çalışmıyor

**Etkilenen platformlar:** Desktop (macOS, Windows, Linux) ve Self-hosted

**Gerçek hata mesajları:**
- `Cannot connect to the Docker daemon at unix:///var/run/docker.sock`
- `permission denied while trying to connect to the Docker daemon socket`
- `docker: command not found`

**Çözümler:**

```bash tab="macOS"
# Docker Desktop (veya OrbStack / Colima) uygulamasını başlat ve doğrula:
docker info
```

```powershell tab="Windows (PowerShell)"
# WSL 2 arka ucu açık şekilde Docker Desktop’ı başlat ve doğrula:
docker info
```

```bash tab="Linux"
# Docker servisini başlat ve kullanıcını docker grubuna ekle:
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
# Oturumu kapatıp tekrar aç (veya `newgrp docker` çalıştır) ve doğrula:
docker info
```

`docker info` yanıt verdikten sonra Desktop Denetim Merkezi’nde **Yenile** düğmesine bas. Şu an Docker kuramıyorsan [Yerel klasör](../02-environments/03-local-folder.md) veya [Bulut VM](../02-environments/04-cloud-vms.md) kullanabilirsin.

## Önizleme açılmıyor veya 502 dönüyor

**Etkilenen platformlar:** Yerel Docker, Bulut VM, Self-hosted

**Gerçek hata mesajları:**
- Önizleme adresinde `502 Bad Gateway`
- Yönlendirilen portta boş sayfa veya `ERR_CONNECTION_REFUSED`

**Çözümler:**
1. **`127.0.0.1` yerine `0.0.0.0` dinle:** Konteyner veya Bulut VM içinde Vite, Next.js gibi araçlar varsayılan olarak yalnızca `localhost` (`127.0.0.1`) dinleyebilir; bu durumda önizleme vekili bağlanamaz:

```bash
# Örnekler:
npm run dev -- --host 0.0.0.0 --port 5173
python manage.py runserver 0.0.0.0:8000
uvicorn main:app --host 0.0.0.0 --port 8000
```

2. **Sunucunun hâlâ çalıştığını doğrula:** **Terminal** sekmesine bak. Bulut VM uykuya geçtiyse arka plan sunucuları durur; VM uyandıktan sonra dev sunucusunu tekrar başlat.
3. **Self-hosted ters vekil:** `PREVIEW_PROXY_BASE_URL` değerinin ayrı bir origin/port (`:8090`) gösterdiğini ve `run_preview_proxy` servisinin çalıştığını doğrula (VPS kurulumunda `sudo neuronrunner doctor`).

## SSH bağlantısı başarısız veya koptu

**Etkilenen platformlar:** Desktop (macOS, Windows, Linux)

**Gerçek hata mesajları:**
- `Permission denied (publickey)`
- `Connection timed out` / `Connection refused`
- `Host key verification failed`

**Çözümler:**
1. **Açık anahtar eşleşmiyor:** Desktop’ın oluşturduğu Ed25519 açık anahtarını doğru uzak kullanıcının `~/.ssh/authorized_keys` dosyasına ekle ve sunucuda izinleri düzelt:

```bash
chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys
```

2. **Güvenlik duvarı veya port engeli:** Kendi terminalinden `ssh -v -p 22 kullanici@sunucu` ile erişimi, `ufw` / bulut güvenlik kurallarını veya VPN/Tailscale bağlantısını kontrol et.
3. **Uyku sonrası kopan tünel:** **Desktop Denetim Merkezi → SSH Sunucuları / Port Yönlendirme** ekranını açıp **Bağlantıyı Doğrula** düğmesine tıkla.

## Oturum açma ve OAuth sorunları

**Etkilenen platformlar:** Web, Desktop, Self-hosted

**Gerçek hata mesajları:**
- Giriş e-posta kodu gelmiyor
- GitHub veya Google OAuth sırasında `redirect_uri_mismatch`
- Desktop tekrar tekrar oturum açma istiyor

**Çözümler:**
1. **Self-hosted e-posta kodu gelmiyor:** Docker Compose varsayılan olarak konsol e-posta arka ucunu kullanır; kodu `docker compose logs -f backend` çıktısında görebilirsin. VPS kurulumunda `sudo neuronrunner smtp` çalıştır veya `sudo neuronrunner adduser kullanici@ornek.com` ile hesap oluştur.
2. **OAuth `redirect_uri_mismatch`:** `FRONTEND_BASE_URL` ve `GITHUB_REDIRECT_URI` değerlerinin HTTPS alan adın ve callback yolunla birebir aynı olduğunu doğrula.
3. **Desktop Anahtar Zinciri (Keychain):** Sistem tarayıcısının Neuron Runner Desktop’a geri yönlendirmeye izin verdiğinden ve işletim sistemi Anahtar Zincirinin kilidinin açık olduğundan emin ol.

## Bellek taşması (`Killed` / çıkış kodu `137`) veya yavaş derleme

**Etkilenen platformlar:** Bulut VM, Yerel Docker

**Belirtiler:**
- `vite build`, `next build`, `cargo build` veya `pip` işlemleri `Killed`, `JavaScript heap out of memory` veya çıkış kodu `137` ile kesiliyor.

**Çözümler:**
1. **Bulut VM:** Makine ayarlarından boyutu **Large (16 GB)** veya **Ultra (32 GB)** yapıp makineyi yeniden başlat.
2. **Yerel Docker (macOS / Windows):** Docker Desktop (**Settings → Resources → Memory**) bellek sınırını en az `6–8 GB` seviyesine çıkar.
3. **Node.js derlemeleri:** Node varsayılan heap sınırı yetmiyorsa `NODE_OPTIONS=--max-old-space-size=4096` ile çalıştır.

## Linux AppImage açılmıyor (`dlopen(): error loading libfuse.so.2`)

**Etkilenen platformlar:** Linux Desktop

Debian/Ubuntu sistemlerde `.deb` paketini kur veya FUSE 2 kütüphanesini ekle:

```bash tab="Debian / Ubuntu (.deb önerilen)"
sudo apt install ./neuron-runner-*.deb
```

```bash tab="AppImage için FUSE 2 kur"
sudo apt update && sudo apt install -y libfuse2
chmod +x NeuronRunner-*.AppImage
./NeuronRunner-*.AppImage
```
