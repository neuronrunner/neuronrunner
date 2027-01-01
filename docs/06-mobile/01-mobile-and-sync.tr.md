---
title: Telefondan takip ve senkronizasyon
description: Yerel veya bulut ajanlarını telefonundan ve tarayıcıdan canlı izle, durdur; Canlı Bulut Senkronizasyonu ve bağlantı kopması davranışını öğren.
keywords: mobil, telefon, senkronizasyon, cloud sync, çevrimdışı, uyku modu, bağlantı kopması, uzaktan iptal
---

Neuron Runner; sohbetlerini, Git farklarını ve ajan ilerlemesini Desktop, web ve mobil tarayıcılar arasında senkronize tutar. Masanda başlattığın bir görevi telefonundan canlı izleyip yönetebilirsin.

## Ortama göre telefondan yapabileceklerin

| Ortam | Telefondan canlı izleme | Telefondan durdurma / yönlendirme | Laptop kapalıyken yeni görev başlatma |
| --- | --- | --- | --- |
| **Bulut VM** | Evet (doğrudan web erişimi) | Evet | Evet — tamamen bulutta çalışır |
| **Yerel Docker** (Desktop) | Evet (laptop açık ve çevrimiçiyken) | Evet (Canlı Senkronizasyon ile uzaktan iptal ve devam) | Hayır — laptopun açık ve Desktop’ın çalışır olması gerekir |
| **Yerel klasör** (Desktop) | Evet (laptop açık ve çevrimiçiyken) | Evet (Canlı Senkronizasyon ile uzaktan iptal ve devam) | Hayır — laptopun açık ve Desktop’ın çalışır olması gerekir |
| **SSH sunucusu** (Desktop) | Senkronize geçmiş görünür; canlı tünel için Desktop gerekir | Aktif Desktop bağlantısına bağlı | Uzak sunucu açık kalır, yeni SSH tüneli için Desktop çevrimiçi olmalıdır |

## Desktop Canlı Bulut Senkronizasyonu nasıl çalışır?

**Neuron Runner Desktop** üzerinde hesabınla oturum açtığında:

- **İsteğe bağlı canlı akış:** Telefonundan veya başka bir tarayıcıdan çalışan yerel bir sohbeti açtığında ajanın yanıtı, araç çağrıları ve diff’ler Canlı Senkronizasyon ile akar.
- **Uzaktan durdurma:** Bilgisayarından uzaktayken yerel ajan yanlış yöne giderse telefonundan **Durdur** düğmesine basarak çalışmayı anında iptal edebilirsin.
- **Çevrimdışına dayanıklı kuyruk (outbox):** Laptopunun interneti kısa süreli koparsa Desktop sohbet güncellemelerini, belleği ve Git bilgisini yerel kuyruğa alır; bağlantı geldiğinde otomatik eşitler.

## Laptop uyursa veya bağlantı koparsa ne olur?

- **Bulut VM:** Hiçbir şey kesilmez. Bulut VM görev bitene kadar çalışmaya devam eder, ardından boşta kalma süresi dolunca (~90 sn) tüm dosyaları diskte tutarak uykuya geçer.
- **Yerel Docker / Yerel klasör:** Laptop uyuduğunda işletim sistemi yerel süreçleri duraklatır; kapağı açtığında Desktop otomatik yeniden bağlanır ve durumu bulutla eşitler.
- **Mobil tarayıcı bağlantısı koparsa:** Telefonundaki sekmeyi kapatmak ne Bulut VM’deki ne de Desktop’taki çalışan ajanı durdurur; istediğin zaman geri dönüp kaldığın yerden izleyebilirsin.

## Beklenen sonuç ve ilk iki olası sorun

**Beklenen sonuç:** Desktop’ta başlattığın bir görev, aynı hesap ve çalışma alanıyla telefon tarayıcısından açtığında birkaç saniye içinde canlı araç akışıyla görünür.

- **Yerel sohbet telefonda görünmüyor:** Desktop’ın **aynı hesap ve çalışma alanında** oturum açık olduğunu ve Denetim Merkezi’nde Canlı Senkronizasyon’un bağlı göründüğünü doğrula.
- **Laptop kapağını kapatınca canlı akış durdu:** Yerel Docker ve Yerel klasör görevleri bilgisayar uyuyunca duraklar. Kapağı kapattığında da devam etmesi gereken işleri [Bulut VM](../02-environments/04-cloud-vms.md) üzerinde çalıştır.
