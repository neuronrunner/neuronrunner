---
title: Çalıştırma seçenekleri
description: Yerel Docker, Yerel klasör, Bulut VM ve SSH sunucularını dosya konumu, ücret, bağlantı kopması ve izinler açısından karşılaştır.
keywords: karşılaştırma, çalıştırma seçenekleri, yerel docker, yerel klasör, bulut vm, ssh, ücret, izolasyon, uyku modu
---

Neuron Runner’da her görev seçtiğin bir **makine** üzerinde çalışır. Sol taraftaki **Makine seçici** üzerinden makineler arasında geçiş yapabilir veya bir projeyi başka bir makineye kopyalayabilirsin.

## Dört çalışma ortamının karşılaştırması

| Özellik | Yerel Docker | Yerel klasör | Bulut VM | SSH sunucusu |
| --- | --- | --- | --- | --- |
| **Desktop gerekli mi?** | Evet | Evet | Hayır (tarayıcıda ve Desktop’ta çalışır) | Evet |
| **Dosyalar nerede durur?** | Bilgisayarındaki izole konteyner biriminde | Seçtiğin yerel klasörde | Bulut Linux VM’nin kalıcı diskinde (`/workspace`) | Uzak sunucundaki klasörde |
| **Hesaplama ücreti** | `$0/saat` (kendi donanımın) | `$0/saat` (kendi donanımın) | Yalnızca çalışırken saniye bazlı (durduğunda `$0.00`) | Neuron Runner ücreti `$0/saat` (kendi sunucun) |
| **İzolasyon ve izinler** | İzole Linux konteyneri; desteklenen sistemlerde GPU paylaşımı | Ana makinede çalışır (Linux’ta mümkünse `bwrap` izolasyonu ile) | Ayrı Linux VM; iç içe Docker desteklenmez | Uzak sunucudaki SSH kullanıcının izinleri |
| **Laptop uyursa / bağlantı koparsa** | Laptop uyuduğunda konteyner ve ajan duraklar | Laptop uyuduğunda yerel ajan durur | Bulutta çalışmaya devam eder; boşta kalınca uyur | Uzak sunucu açık kalır; dönünce SSH tüneli yeniden bağlanır |
| **Canlı masaüstü (noVNC) ve tarayıcı** | Masaüstü destekli sandbox imajında kullanılabilir | Bilgisayarındaki tarayıcıyı doğrudan kullanır | Yerleşik XFCE canlı masaüstü + Playwright tarayıcı | Terminal, dosyalar, Git, IDE açma ve SSH port yönlendirme (yönetilen noVNC yok) |
| **Telefondan izleme / iptal** | Evet (laptop açıkken Desktop Canlı Senkronizasyon ile) | Evet (laptop açıkken Desktop Canlı Senkronizasyon ile) | Evet (her zaman doğrudan web erişimi) | Senkronize geçmiş görünür; canlı SSH tüneli Desktop açıkken çalışır |

## Hangisini seçmelisin?

- **[Yerel Docker](./02-local-docker.md) seç:** Bilgisayarında izole, `$0/saat` maliyetli ve isteğe bağlı GPU erişimli temiz bir Linux ortamı istiyorsan.
- **[Yerel klasör](./03-local-folder.md) seç:** Mevcut projen yerel veritabanlarına, Xcode veya yalnızca ana sistemde kurulu araçlara bağımlıysa.
- **[Bulut VM](./04-cloud-vms.md) seç:** Kurulum yapmadan başlamak, laptop kapağını kapattığında bile ajanın çalışmaya devam etmesini istemek veya telefondan doğrudan çalışmak istiyorsan.
- **[SSH sunucusu](./05-ssh-servers.md) seç:** Halihazırda bir GPU sunucun, Hetzner/AWS makinen veya ofis iş istasyonun varsa ve Ed25519 anahtarıyla bağlanıp uzak klasörü Cursor/VS Code içinde açmak istiyorsan.

## Makineler arası proje taşıma

Tek bir ortama bağlı kalmazsın. Desktop’ta proje menüsünden **Projeyi makineye kopyala** seçeneğini kullanarak kayıtlı dosyaları ve Git geçmişini **Bu Bilgisayar**, **Yerel Docker** ve **Bulut VM** arasında taşıyabilirsin. Güvenlik gereği yerel `.env` dosyaları, bağımlılık önbellekleri, Git hook’ları ve sohbet geçmişi kopyalanmaz.
