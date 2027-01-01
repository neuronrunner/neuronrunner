---
title: Bulut VM’ler
description: Bulut makinelerinin nasıl başlayıp uyuduğunu, ücretlerini, oturumlar arasında nelerin saklandığını ve sınırlarını öğren.
keywords: bulut vm, cloud vm, fiyat, small, large, ultra, uyku modu, vnc, masaüstü, oom
---

> [!NOTE]
> Bu sayfa Neuron Runner Cloud içindir. Kendi sunucuna kurduğunda yerel Docker sandbox’ları kullanılır — bkz. [Sunucu sandbox’ları](../08-self-hosting/04-sandbox.md).

Neuron Runner Cloud’da her çalışma alanı kendi izole Linux sanal makinesinde çalışır; yerleşik terminal, tarayıcı ve canlı XFCE masaüstü ile gelir. Kullandığında saniyeler içinde uyanır, laptopunu kapatsan bile ajan çalışmaya devam eder ve işin bittiğinde uyku moduna geçer.

## Başlatma ve uyku modu

Terminal, masaüstü veya Dosyalar sekmesi açıkken ya da bir ajan çalışırken makine açık kalır. Boşta kalma süresi dolduğunda (varsayılan ~90 saniye, yeni VM oluştururken ayarlanabilir) çalışan süreçler durur ve makine uykuya geçer. Bir sonraki mesajında veya paneli açtığında saniyeler içinde tekrar uyanır.

## Makine boyutları ve ücretlendirme

| Boyut | Fiziksel çekirdek | Bellek | Disk | Plan kotası içi | Kota sonrası |
| --- | --- | --- | --- | --- | --- |
| Small | 2 | 8 GB | 100 GB | $0.24/saat ($0.004/dk) | $0.36/saat |
| Large | 4 | 16 GB | 100 GB | $0.48/saat ($0.008/dk) | $0.72/saat |
| Ultra | 8 | 32 GB | 100 GB | $1.44/saat ($0.024/dk) | $2.16/saat |

Hesaplama yalnızca makine çalışırken saniye bazlı ücretlendirilir; durmuş bir makine `$0.00` tutar. Kullanım önce planının aylık kotasından, ardından ön ödemeli bakiyenden kota sonrası tarifeyle düşülür. Free plan Small makineleri çalıştırır; Pro, Max ve Team tüm boyutları kullanabilir. Planlar için [Fiyatlandırma](https://neuronrunner.com/pricing) sayfasına bak.

Makine ayarlarından boyutu değiştirebilirsin; yeni boyut makine bir sonraki açılışında geçerli olur.

## Oturumlar arasında korunanlar

Makinenin kalıcı diski vardır; uykuya geçmesi diske yazılmış dosyaları silmez:

- **Dosyaların:** `/workspace` altındaki her şey — commit edilmemiş düzenlemeler, yeni dosyalar ve gönderilmemiş commit’ler dahil.
- **Ev dizinin:** CLI ajan oturumları (Claude Code, Codex, Gemini), SSH anahtarları, Git yapılandırması ve kabuk geçmişi.
- **Kurulu araçlar:** Homebrew (`brew install ...`) paketleri ve projen içindeki `npm` / `pip` bağımlılıkları.
- **Gizli anahtarlar (Secrets):** Çalışma alanı ve proje gizli değişkenleri şifreli saklanır ve her oturuma enjekte edilir.

## Yeniden başlayanlar

- **Çalışan süreçler:** Makine durduğunda açık terminaller ve geliştirme sunucuları kapanır. Otomatik hazırlanması gereken adımları projenin **Kurulum betiği (Setup script)** içine ekle (bkz. [Projeler ve hazırlık betikleri](../04-workspace/01-environments.md)).

> [!WARNING]
> Tek doğruluk kaynağı olarak Git (GitHub / GitLab) kullan ve çalışmalarını düzenli push et. Disk oturumlar arasında korunur ancak yedekleme yerine geçmez.

## Kullanılmayan makineler

Ücretli planı veya ön ödemeli bakiyesi olmayan bir çalışma alanında 30 gün boyunca durmuş kalan bir makine diskiyle birlikte silinir. Tekrar başlatıldığında temiz, boş bir makine açılır. Ücretli plandaki veya bakiyesi bulunan çalışma alanlarının makineleri korunur.

## Bulut VM sınırları

- **İç içe Docker yok:** Bulut VM içinde Docker konteyneri çalıştırılamaz. Projen `docker compose` gerektiriyorsa [Yerel Docker](./02-local-docker.md) veya [SSH sunucusu](./05-ssh-servers.md) kullan.
- **Bellek taşması (OOM):** Makine belleği dolduğunda sistemin ayakta kalması için en büyük süreç sonlandırılır. Ağır derlemeler için daha büyük boyut seç.
- **Bakım yeniden başlatmaları:** Nadir bakım işlemleri sırasında makine yeniden başlayabilir; diskteki dosyalar korunur, çalışan süreçler durur.
- **Ağ erişimi:** Makine internete erişebilir; başka kullanıcıların makinelerine erişemez.

## Beklenen sonuç ve ilk iki olası sorun

**Beklenen sonuç:** Bulut VM’yi seçtiğinde makine saniyeler içinde uyanır, `/workspace` **Dosyalar** sekmesinde açılır; **Terminal** ve **Masaüstü (VNC)** yerel kurulum gerekmeden bağlanır.

- **Derleme aniden kesiliyor (`Killed` / çıkış kodu `137`):** VM bellek sınırına ulaşmıştır. Makine ayarlarından **Large (16 GB)** veya **Ultra (32 GB)** boyutuna geçip yeniden başlat.
- **Bir süre sonra dev sunucusu kapanmış oluyor:** Boşta kalma süresi dolunca VM uykuya geçmiştir. Dosyaların korunur; sunucuyu tekrar başlat veya başlangıç komutlarını **Kurulum betiğine** ekle.
