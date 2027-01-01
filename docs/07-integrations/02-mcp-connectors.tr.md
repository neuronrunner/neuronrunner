---
title: MCP entegrasyonları
description: Ajanına Linear, Notion, Slack, Supabase ve Playwright gibi uzak Model Context Protocol (MCP) sunucularından araçlar ekle.
keywords: mcp, bağlayıcılar, connectors, entegrasyonlar, oauth, bearer token, linear, notion, slack, supabase, playwright
---

[Model Context Protocol (MCP)](https://modelcontextprotocol.io), harici servislerin yapay zeka ajanına araç ve bağlam sunmasını sağlar. Neuron Runner uzak MCP sunucularına bağlanır ve araçlarını doğrudan sohbet içinde kullanılabilir hâle getirir.

## MCP sunucusu ekleme

Sol menüden **Entegrasyonlar** sayfasını aç, katalogdan bir servis seç veya **Bağlayıcı ekle** diyerek sunucu URL’sini gir. Desteklenen kimlik doğrulama türleri:

- **OAuth:** Erişimi onaylaman için ilgili sağlayıcıya (ör. Linear, Notion, Slack, Supabase, Vercel) yönlendirilirsin.
- **Bearer token:** Sunucunun beklediği API anahtarını veya token’ı yapıştırırsın.
- **Kimlik doğrulamasız:** Herkese açık MCP sunucuları için.

Bağlantı kurulduğunda sunucunun araçları sohbette görünür ve ajan dosya, terminal ve Git araçlarıyla birlikte bunları çağırabilir.

## Yerleşik Playwright tarayıcı

Her çalışma alanında yerleşik bir Playwright MCP tarayıcı aracı bulunur; ajan önizleme URL’ni açabilir, DOM durumunu kontrol edebilir ve ekran görüntüsü alabilir. Self-hosted kurulumlarda `BUILTIN_BROWSER_ENABLED=false` ile kapatılabilir.

## Güvenlik ayarları (self-hosted kurulumlar)

Varsayılan olarak (`REMOTE_ONLY_MCP=true`) kullanıcılar yalnızca uzak HTTP/SSE MCP sunucuları ekleyebilir. Yerel `stdio` sunucuları backend makinesinde komut çalıştırdığı için yalnızca tüm kullanıcıların güvenilir olduğu kurulumlarda açılmalıdır.

| Değişken | Etki |
| --- | --- |
| `REMOTE_ONLY_MCP` | `false` yapıldığında yerel `stdio` sunucularına izin verir (varsayılan `true`). |
| `MCP_URL_VALIDATION_ENABLED` | Bağlanmadan önce sunucu URL’sini doğrular (varsayılan `true`). |
| `MCP_ALLOW_PRIVATE_URLS` | `10.x` veya `192.168.x` gibi özel ağ adreslerine izin verir (varsayılan `false`). |

> [!CAUTION]
> `MCP_ALLOW_PRIVATE_URLS` açıldığında kullanıcılar backend üzerinden iç ağa istek gönderebilir. Paylaşımlı sunucularda mutlaka kapalı bırak.
