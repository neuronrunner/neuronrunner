---
title: Eklentiler
description: Çekirdeği forklamadan Neuron Runner’a yeni uygulamalar, rotalar, çalışma zamanları ve arayüz bileşenleri ekle.
keywords: eklentiler, extensions, plugin, registry, cloud_frontend_dir, runtime
---

Neuron Runner, çekirdeği değiştirmeden ayrı bir paketle özellik ekleyebilmen için hafif bir eklenti sistemi sunar. Eklenti tanımlı değilse self-hosted varsayılanları (yerel Docker sandbox’lar ve sınırsız plan) kullanılır.

## Backend eklentileri

`NEURONRUNNER_EXTENSION_PLUGIN` değişkenini kayıt nesnesini alan bir fonksiyona yönlendir:

```bash
NEURONRUNNER_EXTENSION_PLUGIN=my_extension.plugin:register
```

```python
# my_extension/plugin.py
def register(registry, settings):
    registry.app.extra_installed_apps.append("my_extension")
    registry.app.extra_urlpatterns.append(("api/my-extension/", "my_extension.urls"))
    registry.app.extra_config_payload = lambda s: {"my_feature": True}
```

### Kanca (hook) grupları

| Grup | Amaç |
| --- | --- |
| `registry.app` | Ek Django uygulamaları, URL kalıpları, CORS/host ayarları, yapılandırma ve yönetici ek alanları. |
| `registry.runtime` | Yerel Docker yerine uzak VM gibi özel sandbox sağlayıcıları. |
| `registry.quota` | Çalışma alanı çözümleme, kullanım ölçümü ve kota kontrolleri. |

## Frontend eklentileri

Frontend, `@cloud` takma adından eklentisini yükler (varsayılan `frontend/src/extensions/noop`). Kendi eklentinle derlemek için `CLOUD_FRONTEND_DIR` değişkenini ayarla:

```bash
CLOUD_FRONTEND_DIR=../my-extension/frontend npm run build
```

Arayüz sözleşmesi `frontend/src/extensions/types.ts` dosyasındadır.

> [!NOTE]
> Eklentiler kod düzeyinde bütünleşir; kullandığın Neuron Runner sürümüyle uyumlu tut.
