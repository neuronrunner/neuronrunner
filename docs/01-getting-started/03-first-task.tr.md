---
title: İlk görevin
description: Ajanınla güvenli ve doğrulanabilir küçük bir değişiklik yap, Git panelinde farkı incele ve değişikliği nasıl geri alacağını veya PR açacağını gör.
badge: 3 dk
keywords: ilk görev, ilk oturum, istem, prompt, diff, geri al, readme, pull request, doğrulama
---

Üç kurulum yolu — **Yerel Desktop**, **Bulut VM** ve **SSH sunucusu** — bu noktada birleşir. İlk görevin amacı, seçili makinede ajana sınırları belli tek bir değişiklik yaptırıp sonucu Git farkından doğrulamaktır.

## Ön koşullar

1. Sol **Makine seçici** üzerinden seçilmiş bir makine ([Yerel Docker](../02-environments/02-local-docker.md), [Yerel klasör](../02-environments/03-local-folder.md), [Bulut VM](../02-environments/04-cloud-vms.md) veya [SSH](../02-environments/05-ssh-servers.md)).
2. **Projeler → +** üzerinden açılmış bir deneme deposu veya klasörü.
3. Bağlı bir ajan veya model — Claude Code, Codex, OpenCode, Antigravity oturumu ya da **Ayarlar → Sağlayıcı Anahtarları** altında tanımlı bir API anahtarı (bkz. [Desteklenen ajanlar](../03-ai-agents/01-supported-agents.md)).

## Adım 1: Sınırları belli ilk istemi gönder

Projen üzerinde yeni bir sohbet aç ve aşağıdaki istemi yapıştır. Bu istem, ajandan mevcut betikleri inceleyip doğrulayabildiği yerel çalıştırma komutunu commit oluşturmadan eklemesini ister:

```text
Bu projeyi incele. README.md dosyasına, var olan betiklerden doğrulayabildiğin yerel çalıştırma komutunu ekle. Yalnızca bu dosyayı değiştir. Komutu doğrulayamıyorsan dosyayı değiştirmeden nedenini açıkla. Commit oluşturma.
```

## Adım 2: Ajanın çalışmasını izle

Ajan çalışırken:

- **Sohbet akışında** dosya okuma, komut doğrulama ve düzenleme adımlarını canlı görürsün.
- İstediğin anda istem çubuğundaki **Durdur** düğmesiyle işlemi iptal edebilirsin.
- **Bulut VM** veya **Yerel Docker** üzerinde çalışıyorsan komutlar kendi ana sisteminden izole şekilde yürütülür.

## Adım 3: Beklenen sonucu doğrula

**Beklenen sonuç:**

- **Sohbette** ajan hangi betiği (`package.json`, `Makefile`, `pyproject.toml` vb.) kontrol ettiğini ve `README.md` dosyasına ne eklediğini özetler; doğrulanabilir komut bulamadıysa hiçbir dosyayı değiştirmeden gerekçesini yazar.
- Sağ paneldeki **Git** sekmesinde yalnızca **`README.md`** değişikliği görünür; dosyaya tıklayarak satır bazlı diff’i inceleyebilirsin.

Sonuç uygunsa değişikliği **Git** panelinden sahneleyip commit edebilirsin.

### Değişikliği geri alma

Deneme değişikliğini geri almak için iki yolun var:

- **Git panelinden:** Değişen dosyalar listesinde `README.md` satırından değişikliği geri al (discard).
- **Terminal sekmesinden:**

```bash
git checkout -- README.md
```

## İlk çalıştırmada sık karşılaşılan iki sorun

- **Kullanılabilir model yok uyarısı:** **Ayarlar → Sağlayıcı Anahtarları** üzerinden anahtar ekle veya bir CLI ajanında oturum aç (OpenCode’un ücretsiz modelleri anahtar gerektirmeden çalışır). Bkz. [Ajan başlamıyor](../09-troubleshooting/01-troubleshooting.md#ajan-baslamiyor-veya-kullanilabilir-model-yok).
- **Git paneli boş görünüyor:** Klasörün bir Git deposu olduğunu Terminal’de `git status` ile doğrula ve ajanın doğrulanabilir komut bulamadığı için dosyaya dokunmamış olup olmadığını sohbet özetinden kontrol et.

## İkinci rehber: Önizle, test et ve PR aç

İlk düzenlemen sorunsuz çalıştıktan sonra tam akışı dene:

1. Ajanından küçük bir arayüz veya API değişikliği yapmasını ve geliştirme sunucusunu başlatmasını iste.
2. Çalışan uygulamayı **Tarayıcı / Önizleme** sekmesinde (veya Desktop port yönlendirme ile `127.0.0.1` üzerinde) kontrol et ve **Terminal** sekmesinde testleri çalıştır.
3. **Git** panelinde farkı incele, dal oluşturup commit et.
4. **Depo yazma izni ve senin onayın:** GitHub bağlantısı çalışma alanına dal gönderme ve PR oluşturma yetkisi verir; ancak inceleme adımı ayrıdır — **Pull Request Oluştur** demeden önce diff’i, PR başlığını ve açıklamasını kendin onaylarsın (bkz. [Değişiklikler, Commit, PR ve CI](../05-git-and-reviews/01-git-and-github.md)).
