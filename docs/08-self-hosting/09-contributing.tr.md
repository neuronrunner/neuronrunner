---
title: Katkı sağlama
description: Neuron Runner kod tabanına ve dokümantasyonuna nasıl katkıda bulunacağını öğren.
keywords: katkı, contributing, pull request, agpl, lisans, doküman, test
---

Yazım düzeltmelerinden çevirilere ve yeni özelliklere kadar tüm katkılar memnuniyetle karşılanır.

## Çalışma akışı

1. Depoyu forklayıp `main` dalından yeni bir dal oluştur.
2. [Yerel geliştirme](./07-local-development.md) ortamını kur.
3. Odaklı bir değişiklik ve ilgili testleri ekle.
4. Aşağıdaki kontrolleri çalıştırıp pull request aç:

```bash tab="Backend"
cd backend && python manage.py check && python manage.py test
```

```bash tab="Frontend"
cd frontend && npm run typecheck && npm test && npm run build
```

## Pull request ilkeleri

- Her PR’ı tek bir özellik, hata düzeltmesi veya refaktörle sınırlı tut.
- Yeni davranışlar ve düzeltmeler için test ekle.
- Gizli anahtar, `.env` dosyası veya `dist/` derleme çıktısı ekleme.
- Davranış veya yapılandırma değiştiğinde ilgili dokümanı güncelle.

## Dokümanları iyileştirme

Bu sayfalar depodaki `docs/` klasöründe Markdown dosyaları olarak bulunur. Sağ menüdeki **Bu sayfayı GitHub'da düzenle** bağlantısıyla doğrudan düzenleme önerebilirsin.

## Lisans

Katkıda bulunarak değişikliklerinin GNU Affero General Public License v3.0 (AGPL-3.0) kapsamında lisanslanmasını kabul etmiş olursun.
