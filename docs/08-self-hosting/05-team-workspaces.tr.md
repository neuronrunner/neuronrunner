---
title: Ekip çalışma alanları ve kullanıcılar
description: Sandbox, gizli anahtar ve sağlayıcı anahtarlarını ekibinle paylaş; rolleri ve kullanıcı davetlerini yönet.
keywords: ekip, çalışma alanı, workspace, roller, owner, admin, member, davet, adduser, secrets, smtp
---

Çalışma alanı (workspace), Neuron Runner’daki paylaşım birimidir. Üyeler makineleri, dosyaları, gizli anahtarları ve sağlayıcı anahtarlarını paylaşır.

## Roller

| Rol | Yetkiler |
| --- | --- |
| `owner` | Çalışma alanını silme ve sahiplik devri dahil her şey. |
| `admin` | Üye davet etme/çıkarma; sağlayıcı anahtarları, özel modeller ve gizli anahtarları yönetme. |
| `member` | Çalışma alanını kullanma: sohbet, dosyalar, terminal, Git ve önizlemeler. |

## Kişi davet etme ve hesap oluşturma

Yöneticiler ekip arkadaşlarını e-posta ile davet eder. Davetlerin gitmesi için çalışan bir SMTP arka ucu gerekir (bkz. [Yapılandırma](./03-configuration.md)); varsayılan konsol arka ucunda e-postalar backend loglarına yazılır.

[VPS kurulumu](./02-vps-install.md) ile kurulan sunucularda `sudo neuronrunner smtp` ile e-posta ayarlayabilir veya doğrudan `sudo neuronrunner adduser ekip@example.com` ile hesap oluşturabilirsin.

## Gizli anahtarlar (Secrets)

Çalışma alanı gizli anahtarları şifreli ortam değişkenleridir ve sandbox’a enjekte edilir. Tek tek ekleyebilir veya `.env` dosyasını toplu yapıştırabilirsin; kaydedildikten sonra değerler tekrar gösterilmez. Projeye özel geçersiz kılmalar için [Projeler ve hazırlık betikleri](../04-workspace/01-environments.md) sayfasına bak.

## Self-hosted sınırları

Self-hosted sürümde plan limiti yoktur: çalışma alanı başına sınırsız üye ve sandbox desteklenir; tek sınır sunucunun kaynaklarıdır.
