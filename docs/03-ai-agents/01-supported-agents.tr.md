---
title: Desteklenen ajanlar
description: Claude Code, OpenAI Codex, OpenCode ve Antigravity ajanlarını mevcut aboneliğinle (BYOS) veya API anahtarlarınla (BYOK) bağla.
badge: 4 ajan
keywords: claude code, codex, opencode, antigravity, byos, abonelik, cli, oturum aç, ajan
---

Neuron Runner, resmî CLI kodlama ajanlarını doğrudan seçtiğin makinenin (**Yerel Docker**, **Yerel klasör** veya **Bulut VM**) içinde çalıştırır; araç çağrılarını, dosya düzenlemelerini ve Git farklarını tek bir arayüzde canlı gösterir.

## Desteklenen ajanlar özeti

| Ajan | Ödeme / kimlik doğrulama | API anahtarsız çalışır mı? | Oturum bilgisi nerede durur? |
| --- | --- | --- | --- |
| **Claude Code** | Claude Pro / Max aboneliği veya Anthropic API anahtarı | Evet (Claude Pro / Max ile) | Makinenin kendi ev dizininde |
| **OpenAI Codex** | ChatGPT Plus / Pro aboneliği veya OpenAI API anahtarı | Evet (ChatGPT Plus / Pro ile) | Makinenin kendi ev dizininde |
| **OpenCode** | Ücretsiz yerleşik modeller veya herhangi bir sağlayıcı API anahtarı | Evet (ücretsiz modeller hazır) | Makinede veya şifreli çalışma alanı kasasında |
| **Antigravity** | Antigravity hesap oturumu | Evet | Makinede / yerel oturumda |

> [!TIP]
> **Henüz API anahtarı veya ücretli abonelik eklemeden denemek ister misin?** Ajan/model seçiciden **OpenCode** seç — her çalışma alanında ücretsiz modeller hazır olarak gelir.

## Her ajanı bağlama adımları

### Claude Code

1. Sohbet çubuğundaki **Ajan / Model seçiciyi** (veya **Ayarlar → Sağlayıcı Anahtarları**) aç.
2. **Claude Code** seçip **Bağlan / Oturum aç** düğmesine tıkla.
3. Tarayıcıda açılan resmî CLI oturum bağlantısını tamamla (istenirse doğrulama kodunu yapıştır).
4. Bağlantı tamamlandığında Claude Code seçicide hazır görünür ve oturumu makinenin ev dizininde kalıcı olarak saklanır.

### OpenAI Codex

1. Ajan seçiciden **Codex** seçip **Bağlan / Oturum aç** düğmesine tıkla.
2. Tarayıcıda ChatGPT Plus / Pro OAuth girişini tamamla (veya **Ayarlar → Sağlayıcı Anahtarları** altında OpenAI API anahtarı ekle).
3. Paralel açtığın Codex sohbetlerinin yanıt akışları ve iptal durumları birbirinden bağımsız çalışır.

### OpenCode

1. Ajan seçiciden **OpenCode** seç.
2. Ücretsiz modellerle hemen başla veya **Ayarlar → Sağlayıcı Anahtarları** altından OpenRouter, Anthropic, OpenAI, Gemini, DeepSeek, Groq ya da özel uç nokta ekle (bkz. [Modeller ve API anahtarları](./02-models-and-byok.md)).

### Antigravity

1. Bilgisayarında Antigravity oturumunu aç (Desktop yerel Antigravity oturum durumlarını otomatik algılar).
2. Ajan seçiciden **Antigravity** seçerek araç çağrıları ve dosya farklarıyla doğrudan çalış.

## Abonelik (BYOS) ve API anahtarı (BYOK) farkı

- **Abonelik (BYOS):** Mevcut Claude Pro/Max veya ChatGPT Plus/Pro planınla sabit aylık bütçeyle çalışmak için idealdir. Yalnızca abonelik kullanıldığında yan çağrılar (yapay zeka sohbet başlığı, özet, bellek çıkarımı) atlanır; bunları açmak için herhangi bir API anahtarı ekleyip yardımcı model seçebilirsin.
- **API anahtarı (BYOK):** OpenRouter, OpenAI, Anthropic, Google Gemini, DeepSeek, Groq veya yerel Ollama/vLLM sunucularıyla kullandığın kadar öde. Özel modeller ve yardımcı özellikleri etkinleştirir (bkz. [Modeller ve API anahtarları](./02-models-and-byok.md)).

## Beklenen sonuç ve ilk iki olası sorun

**Beklenen sonuç:** Seçicide ajanın yanında **Bağlı** durumu görünür, sohbette yanıt ve araç kartları canlı akar ve değişiklikler aktif makinede uygulanır.

- **Makine değiştirince ajan tekrar oturum açmamı istiyor:** CLI abonelik anahtarları her makinenin kendi ev dizininde saklanır (farklı makineler arasında kopyalanmaz). Yerel makine ve Bulut VM için birer kez oturum açman gerekir.
- **Desktop yerel ajanı veya Antigravity oturumunu algılamıyor:** İlgili CLI’nin makinede kurulu ve oturum açık olduğundan emin ol, ardından ajan seçiciyi yenile. Bkz. [Ajan sorun giderme](../09-troubleshooting/01-troubleshooting.md#ajan-baslamiyor-veya-kullanilabilir-model-yok).
