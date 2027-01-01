---
title: Yerel Docker
description: Yapay zeka kodlama ajanlarını kendi bilgisayarındaki izole Docker konteynerlerinde $0/saat maliyetle ve isteğe bağlı GPU desteğiyle çalıştır.
badge: $0/saat
keywords: yerel docker, konteyner, gpu, nvidia, docker desktop, orbstack, colima, desktop
---

Yerel Docker modu, projelerini **Neuron Runner Desktop** üzerinden kendi bilgisayarındaki izole bir Linux konteynerinde çalıştırır. Sandbox içinde komut çalıştırma, terminal ve port önizleme özelliklerini **`$0/saat`** bulut maliyetiyle kullanırsın.

## Ön koşullar

- Kurulu ve oturum açılmış [Neuron Runner Desktop](../01-getting-started/02-install-desktop.md).
- Çalışır durumda bir Docker servisi:
  - **macOS:** Docker Desktop, OrbStack veya Colima.
  - **Windows:** WSL 2 etkin Docker Desktop.
  - **Linux:** Docker Engine (`systemctl status docker`) ve kullanıcının `docker` grubunda olması.

## Yerel Docker konteyneri oluşturma ve başlatma

1. Sol menüdeki **Makine seçici** üzerinden **Yeni makine → Yerel Docker** seçeneğine tıkla (veya **Projeler → +** penceresinden doğrudan proje oluştur / repo klonla).
2. Konteynere ad ver; depo klonla, boş proje oluştur veya mevcut bir klasörü bağla.
3. **İsteğe bağlı GPU erişimi:** NVIDIA Container Toolkit kurulu desteklenen Linux/Windows sistemlerinde yeni konteyner oluştururken **GPU erişimi** seçeneğini açarak yerel GPU’nu konteynere paylaştırabilirsin.
4. Durdurulmuş bir Yerel Docker konteynerini kenar çubuğundan seçtiğinde otomatik olarak yeniden başlar.

## Neler izole edilir, neler korunur?

- **İzole edilenler:** Çalıştırılan komutlar, konteyner içine kurulan sistem paketleri ve arka plan süreçleri ana işletim sistemini kirletmez.
- **Korunanlar:** Konteyneri durdurup yeniden başlattığında proje dosyaların ve Git geçmişin diskte kalır.
- **Makine bazlı ayrım:** Yerel Docker ve Bulut VM arasında geçiş yaptığında projeler ve sohbet bağlamı ayrı tutulur; komutlar yanlış makinede çalışmaz.

## Desteklenmeyen durumlar ve sınırlar

- **Laptop uyku modu:** Bilgisayar uyuduğunda Docker konteyneri ve çalışan yerel ajan duraklar. Bilgisayar kapalıyken de devam etmesi gereken uzun işler için [Bulut VM](./04-cloud-vms.md) kullan.
- **macOS’ta GPU paylaşımı:** macOS üzerindeki Linux Docker sanal makineleri Apple Silicon Metal GPU’yu konteynere aktaramaz; native macOS/Metal gerektiren işler için [Yerel klasör](./03-local-folder.md) modunu kullan.

## Beklenen sonuç ve ilk iki olası sorun

**Beklenen sonuç:** Konteyner **Makine seçici** listesinde yeşil çalışıyor durumunda görünür, canlı CPU/RAM bilgisi güncellenir ve **Terminal** sekmesi konteyner kabuğuna bağlanır.

- **`Cannot connect to the Docker daemon` / Docker bulunamıyor:** Docker Desktop’ı (macOS/Windows) veya `sudo systemctl start docker` servisini (Linux) başlat ve Denetim Merkezi’nde yenile. Bkz. [Docker sorun giderme](../09-troubleshooting/01-troubleshooting.md#docker-bulunamiyor-veya-servis-calismiyor).
- **`/var/run/docker.sock` izin hatası (Linux):** `sudo usermod -aG docker $USER` komutunu çalıştırıp oturumu kapat ve yeniden aç.
