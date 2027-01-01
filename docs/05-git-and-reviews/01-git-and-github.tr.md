---
title: Değişiklikler, Commit, PR ve CI
description: Satır bazlı diff incele; dal, stash ve Git worktree yönet; sohbet içinden GitHub PR aç, incele ve CI sonuçlarını takip et.
keywords: git, diff, commit, dal, branch, stash, worktree, pull request, pr, inceleme, ci, github
---

Her Neuron Runner çalışma alanı, deponun üzerinde çalışan tam bir **Git** paneli ve sohbetle bütünleşik bir **Pull Requests** akışı sunar.

> [!NOTE]
> Sunucu tarafı GitHub OAuth uygulaması kurulumu (`GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`) veya depo yetkileri için [GitHub bağlantısı ve yetkiler](../07-integrations/01-github-integration.md) rehberine bak.

## Git panelinde değişiklikleri inceleme

Ajanın dokunduğu her satırı kontrol etmek için çalışma alanı panelinden **Git** sekmesini aç:

- **Sahnelenmiş ve sahnelenmemiş farklar:** Değişen, eklenen, silinen ve yeni dosyaları sözdizimi renklendirmeli diff görünümünde incele; tek tıkla **Editörde aç** diyerek dosyaya atla.
- **Stage, unstage ve geri alma:** Tüm değişiklikleri veya tek bir dosyayı sahnele, sahneden çıkar ya da istenmeyen düzenlemeyi geri al.
- **Commit ve Commit Grafiği:** Commit mesajı yazıp commit/push yap ve dal geçmişini görsel commit grafiğinde izle.
- **Dallar, Stash ve Worktree’ler:** Yeni dal oluştur, yarım kalan işleri stash’e al veya paralel ajan görevlerinin birbirine karışmaması için her görevi ayrı bir **Git worktree** içinde çalıştır.

## Pull Request açma (depo izni ve senin onayın)

İlk PR’ını açarken iki adımı ayrı düşün:

1. **Depo yazma izni:** Çalışma alanının dal gönderebilmesi ve PR oluşturabilmesi için GitHub hesabını bağla (bkz. [GitHub bağlantısı ve yetkiler](../07-integrations/01-github-integration.md)).
2. **Kullanıcı onayın:** GitHub bağlı olsa bile son diff’i gözden geçir, **Terminal** sekmesinde testleri çalıştır ve **Pull Request Oluştur** düğmesine tıklamadan önce hedef dalı, başlığı ve açıklamayı kendin onayla.

## Sohbet içinde PR inceleme ve CI takibi

- Sol menüden **Pull Requests** bölümünü aç veya bir GitHub PR bağlantısını doğrudan çalışma alanında açarak değişiklikleri incele.
- Dosya farklarına bak, inceleme yorumları bırak, **CI / GitHub Actions** durumlarını canlı takip et ve kontroller yeşile döndüğünde birleştir.
- Bağlı repolarda yeni PR’lar için otomatik inceleme geri bildirimi almak üzere **PR Otomatik İnceleme (Auto-Review)** özelliğini etkinleştirebilirsin.

## Beklenen sonuç ve ilk iki olası sorun

**Beklenen sonuç:** Ajanın her düzenlemesi anında **Git** sekmesinde görünür; PR oluşturduğunda dal GitHub’a gönderilir ve CI kontrollerinin durumu çalışma alanında canlı güncellenir.

- **Push veya PR oluşturma `403` / `Permission denied` hatası veriyor:** GitHub bağlantısını ilgili depo için yazma izniyle yenile veya `GITHUB_TOKEN` gizli anahtarının `repo` yetkisine sahip olduğunu doğrula.
- **Dal değiştirirken commit edilmemiş değişiklik uyarısı çıkıyor:** **Git** sekmesindeki **Stash** panelini kullan veya ikinci görev için ayrı bir **Worktree** aç.
