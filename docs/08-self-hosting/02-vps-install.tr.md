---
title: VPS kurulumu
description: Kendi sunucunda HTTPS, günlük yedekleme ve sandbox izolasyonu ile tek komutla Neuron Runner kur.
badge: 5 dk
keywords: vps, kurulum, caddy, https, yedekleme, restore, doctor, güvenlik duvarı, ollama, vllm, sslip, adduser, smtp
---

Kurulum betiği tek bir sunucuda gereken her şeyi otomatik hazırlar: Docker, uygulama, HTTPS sertifikaları, sandbox güvenlik duvarı kuralları, günlük yedeklemeler ve ilk yönetici hesabı. Elle `.env` düzenlemen gerekmez.

```bash
curl -fsSL https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/deploy/install.sh | sudo bash
```

Önce incelemek istersen indirip kontrol ettikten sonra çalıştırabilirsin:

```bash
curl -fsSL -o install.sh https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/deploy/install.sh
less install.sh
sudo bash install.sh
```

## Gereksinimler

| | |
| --- | --- |
| Sunucu | Temiz bir Ubuntu 22.04/24.04 veya Debian 12 VPS; en az 2 GB RAM (4 GB önerilir), 20 GB disk. |
| Erişim | Root (veya `sudo`). **80** ve **443** portları internete açık olmalıdır. |
| Alan adı | İsteğe bağlı. Alan adı vermezsen kurulum ücretsiz `<ip>.sslip.io` adıyla gerçek HTTPS oluşturur. |

> [!WARNING]
> Neuron Runner için ayrılmış bir sunucu kullan. Backend, sandbox konteynerlerini Docker soketi üzerinden başlattığı için o makinede root eşdeğeri yetkiye sahiptir.

## Kurulum neleri ayarlar?

1. Eksikse Docker’ı kurar ve Neuron Runner’ı `/opt/neuronrunner` altına yerleştirir.
2. Alan adını sorar (boş geçersen `sslip.io` kullanır) ve DNS kayıtlarını doğrular.
3. `SECRET_KEY`, sağlayıcı şifreleme anahtarı ve veritabanı parolasını üretip `/opt/neuronrunner/deploy/.env` dosyasına yazar.
4. Sandbox’lar için ayrı bir Docker ağı ve güvenlik duvarı kuralları oluşturur: sandbox kodları internete çıkabilir ancak ana makineye, özel ağlara veya bulut metadata adreslerine erişemez.
5. Önceden derlenmiş imajları çeker (veya gerekirse kaynak koddan derler), yığını başlatır ve sağlık kontrolünü bekler.
6. İlk yönetici hesabını oluşturup parolasını tek seferlik ekrana basar ve her gece 03:17’de son 7 yedeği saklayan günlük yedeklemeyi planlar.

## Kendi alan adınla kurulum

Üç A kaydını (veya `*.example.com` wildcard kaydını) sunucu IP’sine yönlendirip kurulumu çalıştır:

```text
example.com          A  203.0.113.10
api.example.com      A  203.0.113.10
preview.example.com  A  203.0.113.10
```

```bash
curl -fsSL https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/deploy/install.sh \
  | sudo bash -s -- --domain example.com --email you@example.com --admin-email you@example.com
```

> [!TIP]
> Port önizlemeleri güvenilmeyen kod çalıştırır. En güçlü izolasyon için farklı bir alan adı ver: `--preview-host nr-preview.example.net`.

## İlk giriş ve yerel modeller

Kurulumun ekrana bastığı e-posta ve parola ile giriş yap (`/opt/neuronrunner/deploy/.admin-credentials` dosyasında da saklanır; not aldıktan sonra bu dosyayı sil).

### Yerel model kullanma (Ollama, vLLM, llama.cpp)

OpenAI uyumlu bir taban URL ekle. İsteği backend konteyneri yaptığı için aynı sunucudaki Ollama için `localhost` yerine şu adresi kullan:

```text
http://host.docker.internal:11434/v1     # Aynı sunucudaki Ollama
```

Ollama’yı tüm arayüzlerde dinleyecek şekilde ayarla (`OLLAMA_HOST=0.0.0.0`) ve `ufw` kullanıyorsan Docker köprüsüne izin ver (`sudo ufw allow from 172.16.0.0/12 to any port 11434`).

## Kullanıcı ekleme ve e-posta (SMTP)

```bash
sudo neuronrunner adduser ekip@example.com
sudo neuronrunner adduser yonetici@example.com --admin
sudo neuronrunner smtp --host smtp.example.com --port 587 --user you@example.com --from "Neuron Runner <you@example.com>"
```

## Günlük yönetim komutları

```bash
sudo neuronrunner status            # konteynerler ve adresler
sudo neuronrunner logs backend      # logları canlı izle
sudo neuronrunner doctor            # DNS, HTTPS, servis ve güvenlik duvarı kontrolü
sudo neuronrunner update            # yedek alır, günceller ve yeniden başlatır
sudo neuronrunner domain yeni.example.com  # yeniden derlemeden alan adını taşır
sudo neuronrunner backup            # veritabanı + çalışma alanları + anahtarlar -> deploy/backups/
sudo neuronrunner restore deploy/backups/neuronrunner-YYYYmmdd-HHMMSS.tar.gz
sudo neuronrunner uninstall         # konteynerleri kaldırır (veriler kalır; --purge siler)
```

> [!IMPORTANT]
> Yedekler şifreleme anahtarlarını içerir ve aynı diske yazılır. Sunucu arızasına karşı yedekleri düzenli olarak başka bir sunucuya (`rsync`, `scp` veya `rclone`) kopyala.
