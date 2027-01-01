---
title: Yerel klasör
description: Docker gerektirmeden bilgisayarındaki mevcut bir klasör üzerinde yerel araçlarınla doğrudan ajan çalıştır.
badge: $0/saat
keywords: yerel klasör, bwrap, bubblewrap, ana makine, xcode, metal, desktop
---

Yerel klasör modu, **Neuron Runner Desktop** üzerinden bilgisayarındaki herhangi bir klasörü Docker konteyneri başlatmadan açıp ajan çalıştırmanı sağlar.

## Ne zaman Yerel klasör seçmelisin?

- **Xcode**, **Apple Silicon Metal**, yerel **Postgres/Redis** veya donanım aygıtları gibi yalnızca ana işletim sisteminde çalışan araçlara ihtiyacın varsa.
- Bilgisayarında Docker kurulu değilse.
- Hâlihazırda büyük derleme önbellekleri bulunan yerel bir depoda doğrudan çalışmak istiyorsan.

## Yerel klasör açma

1. **Neuron Runner Desktop** sol menüsündeki **Makine seçici** içinden **Bu Bilgisayar** seçeneğini seç.
2. **Projeler → +** düğmesine tıkla ve **Mevcut klasörü aç** (veya yeni proje oluştur / klonla) seçeneğini kullan.
3. Klasörü seçtiğinde **Dosyalar**, **Terminal** ve **Git** panelleri doğrudan bu dizine bağlanır.

## İzolasyon ve izinler

- **Linux:** Sistemde `bwrap` (bubblewrap) kuruluysa, ana sistem araçları okunabilir kalırken yazma erişimi seçili proje klasörüyle sınırlandırılır.
- **macOS ve Windows:** Komutlar mevcut işletim sistemi kullanıcının yetkileriyle seçili klasörde çalışır. Commit veya push öncesinde **Git** panelindeki diff’i mutlaka gözden geçir.

> [!IMPORTANT]
> Yerel klasör modu doğrudan diskindeki dosyaları düzenlediği için büyük yeniden düzenlemelerden önce klasörün Git ile takip edildiğinden emin ol.

## Docker ve Bulut VM’ye göre farklar

- **Yönetilen noVNC masaüstü yoktur:** Uzak masaüstü yerine doğrudan kendi bilgisayarındaki tarayıcı ve pencereleri kullanırsın.
- **Bağlı Git worktree klasörleri:** Bir linked worktree klasörü açtıysan başka makineye proje kopyalama kapalıdır; kopyalama için ana depo klasörünü aç.
- **Laptop uyku modu:** Yerel Docker’da olduğu gibi bilgisayar uyuduğunda yerel ajan da duraklar.

## Beklenen sonuç ve ilk iki olası sorun

**Beklenen sonuç:** Klasörün **Dosyalar** ağacında görünür, **Git** sekmesi anlık değişiklikleri gösterir ve ajanın yaptığı düzenlemeler yerel IDE’nde de anında yansır.

- **Klasör seçici açılamıyor veya erişim reddedildi (macOS):** **Sistem Ayarları → Gizlilik ve Güvenlik → Dosyalar ve Klasörler** altında **Neuron Runner Desktop** iznini etkinleştir.
- **Ajan `node`, `python` veya `git` komutunu bulamıyor:** Aracın giriş kabuğu `PATH` değişkeninde olduğunu doğrula (`which node` / `where.exe node`) ve profil güncellemesinden sonra Desktop’ı yeniden başlat.
