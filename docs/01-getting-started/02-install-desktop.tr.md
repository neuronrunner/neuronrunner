---
title: Desktop kurulumu
description: Ajanları bilgisayarında $0/saat maliyetle çalıştırmak, port yönlendirmek ve SSH sunucuları bağlamak için Neuron Runner Desktop’ı kur.
badge: 2 dk
keywords: kurulum, indir, macos, windows, linux, dmg, pkg, exe, deb, appimage, curl, powershell, güncelleme
---

Neuron Runner Desktop; macOS, Windows ve Linux üzerinde **Yerel Docker** konteynerlerini, **Yerel klasör** projelerini, **SSH sunucularını**, **`127.0.0.1` port yönlendirmeyi** ve **Canlı Bulut Senkronizasyonunu** çalıştırmanı sağlar.

> [!NOTE]
> Yalnızca yönetilen [Bulut VM’leri](../02-environments/04-cloud-vms.md) kullanacaksan Desktop kurulumunu atlayıp doğrudan tarayıcı üzerinden çalışabilirsin.

## Tek komutla kurulum

İşletim sistemine uygun komutu terminalde çalıştır. Komut, platformunu algılayıp GitHub Releases üzerindeki en güncel sürümü kurar.

```bash tab="macOS / Linux"
curl -fsSL https://neuronrunner.com/install.sh | bash
```

```powershell tab="Windows (PowerShell)"
irm https://neuronrunner.com/install.ps1 | iex
```

## Platforma göre kurulum paketleri

Grafik kurulum aracı veya taşınabilir paket tercih ediyorsan [İndirme sayfasından](/download) veya [GitHub Releases](https://github.com/neuronrunner/neuronrunner/releases) üzerinden doğrudan indirebilirsin.

| Platform | Paket | Notlar |
| --- | --- | --- |
| **macOS (Apple Silicon)** | `.dmg` veya `.pkg` | macOS 13 (Ventura) ve üzeri. `.pkg` paketi Docker’ı otomatik kurma seçeneği sunar. |
| **macOS (Intel)** | `.dmg` veya `.pkg` | Intel işlemcili Mac’ler için özel `x86_64` paketi. |
| **Windows 10 / 11** | `.exe` (64-bit) | Standart kurulum ve arka planda otomatik güncelleme. |
| **Linux (Debian / Ubuntu)** | `.deb` (`amd64`) | `sudo apt install ./neuron-runner-*.deb` ile kurulur. |
| **Linux (Diğer dağıtımlar)** | `.AppImage` (`x86_64`) | `chmod +x NeuronRunner-*.AppImage` ile çalıştırılabilir yapılır. |

### Linux üzerinde `.deb` veya `.AppImage` kurulumu

```bash tab="Debian / Ubuntu (.deb)"
sudo apt install ./neuron-runner-*.deb
```

```bash tab="Taşınabilir (.AppImage)"
chmod +x NeuronRunner-*.AppImage
./NeuronRunner-*.AppImage
```

## İsteğe bağlı: Yerel Docker konteynerleri

İzole [Yerel Docker](../02-environments/02-local-docker.md) konteynerlerini (`$0/saat`) kullanmak için Docker’ın kurulu ve çalışır durumda olması gerekir:

- **macOS:** Docker Desktop, OrbStack veya Colima (`.pkg` paketi otomatik Docker kurulumunu destekler).
- **Windows:** WSL 2 arka ucu etkinleştirilmiş Docker Desktop.
- **Linux:** Docker Engine ve kullanıcının `docker` grubunda olması (`sudo usermod -aG docker $USER`, ardından oturumu kapatıp tekrar aç).

Docker olmadan da **Yerel klasör** modunu, **SSH sunucularını** ve **Bulut VM’leri** kullanabilirsin.

## İlk oturum açma ve güncellemeler

1. **Neuron Runner Desktop** uygulamasını aç.
2. Sistem tarayıcısı üzerinden oturum aç (OAuth veya e-posta kodu). Oturum anahtarları işletim sisteminin Anahtar Zinciri / Kimlik Bilgisi Yöneticisinde şifreli saklanır.
3. Desktop, GitHub Releases üzerinden yeni sürümleri otomatik denetler ve arka planda indirir.

## Beklenen sonuç ve ilk iki olası sorun

**Beklenen sonuç:** Sol kenar çubuğundaki **Makine seçici** içinde **Bu Bilgisayar** (Docker / Klasör) ve varsa çalışma alanındaki Bulut VM’ler görünür.

- **Docker bulunamıyor:** Docker Desktop’ı veya `docker` servisini başlatıp Denetim Merkezi’nde yenile. Bkz. [Docker bulunamıyor](../09-troubleshooting/01-troubleshooting.md#docker-bulunamiyor-veya-servis-calismiyor).
- **Linux AppImage açılmıyor (FUSE hatası):** Ubuntu 22.04+ sürümlerinde `sudo apt install libfuse2` kur veya doğrudan `.deb` paketini kullan.

## Sonraki adım

Artık bir ajan bağlayıp [İlk görevin](./03-first-task.md) rehberine geçebilirsin.
