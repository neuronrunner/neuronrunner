---
title: Modeller ve API anahtarları
description: Kendi API anahtarlarını (BYOK) ekle, yardımcı model seç ve yerel Ollama veya vLLM sunucularını bağla.
keywords: modeller, byok, api anahtarı, openrouter, openai, anthropic, gemini, deepseek, groq, ollama, vllm, embeddings
---

Neuron Runner seni tek bir modele bağlamaz: her çalışma alanı kullanmak istediği API anahtarlarını veya [CLI aboneliklerini](./01-supported-agents.md) doğrudan bağlar ve ödemeyi ilgili sağlayıcıya yapar.

## İlk kurulum (Hello sayfası ve Ayarlar)

Henüz kullanılabilir bir modeli olmayan çalışma alanı ilk sohbetten önce model kurulumuna yönlendirilir. Sahip veya yönetici şunları yapabilir:

- **API anahtarı ekle:** OpenRouter, OpenAI, Anthropic, Google Gemini, DeepSeek, Groq veya OpenAI uyumlu herhangi bir özel uç nokta. Anahtar doğrulanır, model listesi çekilir ve sohbette görünecek modelleri seçersin. OpenRouter’da ücretsiz modelleri filtreleyip bakiye eklemeden deneyebilirsin.
- **CLI aboneliği kullan (BYOS):** Claude Code, OpenAI Codex, OpenCode veya Antigravity ile oturum aç (bkz. [Desteklenen ajanlar](./01-supported-agents.md)).

Yönetici olmayan üyeler, yöneticiden sağlayıcı bağlamasını isteyen bir mesaj görür. Anahtarlar ve modeller istediğin zaman **Ayarlar → Sağlayıcı Anahtarları** bölümünden değiştirilebilir.

## Kendi anahtarını getir (BYOK)

Sağlayıcı anahtarları:

- yalnızca ait olduğu çalışma alanının isteklerinde kullanılır,
- disk üzerinde şifreli saklanır (bkz. [Yapılandırma](../08-self-hosting/03-configuration.md) içindeki `WORKSPACE_KEYS_ENCRYPTION_KEY`),
- sohbet başlığı, akıl yürütme özeti, bellek çıkarımı ve proje önerileri gibi küçük yan çağrıları da karşılar.

## Başlıklar ve bellek için yardımcı model

Yan çağrılar çalışma alanının **yardımcı modeli (auxiliary model)** üzerinden çalışır; böylece kısa bir başlık üretmek en pahalı akıl yürütme modelini harcamaz. Fiyat bilgisi yayınlayan sağlayıcılarda (OpenRouter gibi) seçtiğin en ucuz ücretli model otomatik atanır. Bunu **Ayarlar → Sağlayıcı Anahtarları → Modeller** bölümünden değiştirebilirsin.

Yalnızca abonelik (BYOS) kullanan bir çalışma alanında yan çağrılar için API anahtarı yoktur: başlıklar mesajın ilk satırından alınır; özet, bellek çıkarımı ve yapay zeka proje önerileri atlanır. Herhangi bir API anahtarı ekleyip yardımcı model seçerek bu özellikleri açabilirsin.

## Özel ve yerel modeller (Ollama, vLLM, LM Studio)

OpenAI uyumlu herhangi bir taban URL’si (ör. Ollama veya vLLM) özel model olarak eklenebilir. Kaydetmeden önce **Test** düğmesiyle bağlantıyı doğrula.

> [!NOTE]
> Self-hosted Docker Compose / VPS kurulumlarında isteği tarayıcın değil **backend konteyneri** yapar. Ana makinedeki `http://localhost:11434` yerine `http://host.docker.internal:11434/v1` (veya sunucu/VPN IP’si) kullan. Bkz. [Yerel model kullanma](../08-self-hosting/02-vps-install.md#yerel-model-kullanma-ollama-vllm-llamacpp).

## Bellek gömmeleri (Embeddings)

Ajan belleği varsayılan olarak tam metin aramayla çalışır. Self-hosted kurulumlarda anlamsal arama için `MEMORY_EMBEDDING_MODEL` değişkenini ayarla (ör. `openrouter:openai/text-embedding-3-small`). Ayarladıktan sonra modeli değiştirme; farklı modellerin vektörleri karşılaştırılamaz.
