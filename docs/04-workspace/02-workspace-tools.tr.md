---
title: Dosyalar, Terminal, Tarayıcı ve VNC
description: Kod düzenle, terminal aç, geliştirme sunucularını önizle veya 127.0.0.1’e yönlendir ve canlı XFCE masaüstünü kullan.
keywords: dosyalar, editör, terminal, pty, tarayıcı, önizleme, port yönlendirme, localhost, vnc, novnc, xfce, masaüstü
---

**Sohbet** alanının yanında yer alan bölünmüş çalışma alanı sekmeleri sayesinde ajanın ürettiği her şeyi uygulamadan çıkmadan inceleyip doğrulayabilirsin.

## Dosyalar ve Kod Editörü

- Aktif makinenin tam dizin ağacını **Dosyalar** sekmesinde gez.
- Sözdizimi renklendirmeli editörde dosyaları doğrudan düzenle veya Git diff görünümünden tek tıkla ilgili dosyaya atla.
- Ajanın yaptığı düzenlemeler editöre ve dosya ağacına anında yansır.

## Terminal (PTY)

- Seçili makine içinde (**Yerel Docker**, **Yerel klasör**, **Bulut VM** veya self-hosted sandbox) bir veya daha fazla tam etkileşimli PTY kabuğu aç.
- Aktif makineyi değiştirdiğinde açık terminaller seçilen makineye otomatik yeniden bağlanır.
- Ajan çalışırken testleri koşmak, logları izlemek veya `git status` kontrol etmek için kullan.

## Port önizleme ve `127.0.0.1` yönlendirme

Sen veya ajanın bir HTTP sunucusu başlattığında (ör. Vite `5173`, Next.js `3000`, Django `8000`):

- **Konteyner/VM içinde `0.0.0.0` adresine bağlan:** Sunucunun yalnızca `127.0.0.1` yerine `0.0.0.0` dinlediğinden emin ol (ör. `npm run dev -- --host 0.0.0.0`).
- **Web ve Bulut önizleme vekili:** Neuron Runner dinlenen portları algılar ve uygulama kodunun çerezlerini ana uygulamadan ayırmak için ayrı bir önizleme adresinden sunar.
- **Desktop `127.0.0.1` port yönlendirme:** **Desktop Denetim Merkezi → Port Yönlendirme** sekmesinden Bulut VM veya SSH sunucusundaki herhangi bir portu kendi bilgisayarında `http://127.0.0.1:<port>` adresine bağlayabilirsin — OAuth geri dönüşleri ve kendi tarayıcı DevTools incelemesi için idealdir.

## Yerleşik Tarayıcı ve Canlı Masaüstü (VNC)

| Özellik | Yerel Docker | Yerel klasör | Bulut VM | SSH sunucusu |
| --- | --- | --- | --- | --- |
| **Dosyalar ve Kod Editörü** | Desteklenir | Desteklenir | Desteklenir | IDE / terminal üzerinden |
| **Etkileşimli Terminal** | Desteklenir | Desteklenir | Desteklenir | Desteklenir |
| **Port önizleme / `127.0.0.1` yönlendirme** | Desteklenir | Doğrudan `localhost` | Desteklenir (proxy + Desktop tüneli) | Desktop SSH tüneli ile |
| **Yerleşik Playwright Tarayıcı aracı** | Desteklenir (açıksa) | Desteklenir (açıksa) | Desteklenir | Uzak araçlara bağlı |
| **Canlı XFCE Masaüstü (noVNC)** | Yalnızca masaüstü imajında | Gerekmez (kendi ekranın) | Yerleşik (ses ve tam ekran destekli) | Neuron Runner tarafından yönetilmez |

## Beklenen sonuç ve ilk iki olası sorun

**Beklenen sonuç:** **Terminal**, **Dosyalar** veya **Masaüstü** sekmeleri seçili makineye bağlanır; `0.0.0.0:<port>` üzerinde başlatılan bir sunucu birkaç saniye içinde önizlenebilir.

- **Önizleme `502 Bad Gateway` veya boş sayfa dönüyor:** Geliştirme sunucusunun hâlâ çalıştığını ve `127.0.0.1` yerine `0.0.0.0` dinlediğini kontrol et. Bkz. [Önizleme açılmıyor](../09-troubleshooting/01-troubleshooting.md#onizleme-acilmiyor-veya-502-donuyor).
- **Canlı Masaüstü "zaman aşımı" veya "oturum durdu" gösteriyor:** **Masaüstünü yeniden bağla** düğmesine tıkla; Bulut VM uykudaysa uyanması için birkaç saniye bekle.
