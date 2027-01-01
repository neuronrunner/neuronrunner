---
title: SSH sunucuları
description: Kendi Linux, GPU, Hetzner veya AWS sunucunu Desktop Denetim Merkezi üzerinden Ed25519 anahtarları, IDE açma ve port yönlendirme ile bağla.
badge: Desktop
keywords: ssh, uzak sunucu, ed25519, hetzner, aws, gpu, cursor, vscode, tünel, port yönlendirme
---

> [!NOTE]
> SSH sunucuları yönetilen [Bulut VM’lerden](./04-cloud-vms.md) ayrı olarak **Neuron Runner Desktop Denetim Merkezi** içinde yapılandırılır. Kendi sunucunu bağlamak Neuron Runner tarafında `$0/saat` ücretlidir.

Halihazırda bir Linux sunucun, GPU makinen, VPS’in (Hetzner, AWS, DigitalOcean, RunPod) veya iş istasyonun varsa **SSH sunucuları** akışıyla onu yerel ve bulut makinelerinle aynı yerden yönetebilirsin.

## Ön koşullar

- macOS, Windows veya Linux üzerinde kurulu [Neuron Runner Desktop](../01-getting-started/02-install-desktop.md).
- Uzak Linux makineye SSH erişimi (`host`, `port`, `kullanıcı adı`) ve sunucuda kurulu `git`.

## SSH sunucusu ekleme ve doğrulama

1. Desktop araç çubuğundan veya durum çubuğundan **Denetim Merkezi (Control Center)** penceresini aç.
2. **SSH Sunucuları** sekmesine geçip **SSH Sunucusu Ekle** düğmesine tıkla.
3. Sunucu adı, adres/IP, port (varsayılan `22`) ve kullanıcı adını gir.
4. **Kimlik doğrulama:** Mevcut bir SSH anahtarını seç veya Desktop’ın senin için otomatik bir **Ed25519** anahtar çifti oluşturmasına izin ver; ardından açık anahtarı uzak sunucudaki `~/.ssh/authorized_keys` dosyasına ekle:

```bash
mkdir -p ~/.ssh && chmod 700 ~/.ssh
echo "<acik-anahtari-buraya-yapistir>" >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
```

5. **Bağlantıyı Doğrula** düğmesine tıklayarak kimlik doğrulamayı ve uzak kabuk erişimini test et.

## Uzak klasörü IDE’de açma ve port yönlendirme

Bağlantı doğrulandıktan sonra sunucun Denetim Merkezi’nde hazır görünür:

- **IDE’de aç:** Bilgisayarında algılanan **Cursor** veya **VS Code** üzerinden tek tıkla uzak klasörü Remote-SSH ile aç (`~/.ssh/config` dosyasını elle düzenlemen gerekmez).
- **Yerel port yönlendirme (`127.0.0.1`):** Denetim Merkezi’ndeki **Port Yönlendirme** sekmesinde kaynak olarak **SSH Tüneli** seç, sunucunu belirle ve uzak bir portu (ör. `3000` veya `8000`) kendi bilgisayarında `127.0.0.1:<yerel-port>` adresine yönlendir.

## Bağlantı kopması ve yeniden bağlanma

- İşlemler kendi uzak sunucunda çalıştığı için laptopun kapansa veya internetin kopsa bile **uzak sunucudaki işlemler (özellikle `tmux` veya servis içindekiler) çalışmaya devam eder**.
- Ağ geri geldiğinde Denetim Merkezi üzerinden SSH tünelini ve IDE bağlantısını tekrar açman yeterlidir.

## SSH sunucularında geçerli olmayan özellikler

- **Yönetilen XFCE/noVNC masaüstü yoktur:** [Bulut VM’lerden](./04-cloud-vms.md) farklı olarak SSH sunucularında Neuron Runner tarafından yönetilen bir noVNC masaüstü sağlanmaz.
- **Aktif tüneller için Desktop gerekir:** SSH anahtarların bilgisayarında yerel olarak saklandığı için port yönlendirme tünelleri yalnızca Desktop açıkken çalışır.

## Beklenen sonuç ve ilk iki olası sorun

**Beklenen sonuç:** **Bağlantıyı Doğrula** yeşil onay verir, **IDE’de aç** uzak klasörü doğrudan açar ve yönlendirilen portlar `127.0.0.1` üzerinde yanıt verir.

- **`Permission denied (publickey)`:** Açık anahtarın doğru SSH kullanıcısının `~/.ssh/authorized_keys` dosyasına eklendiğini ve izinlerin doğru olduğunu kontrol et (`chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys`). Bkz. [SSH sorun giderme](../09-troubleshooting/01-troubleshooting.md#ssh-baglantisi-basarisiz-veya-koptu).
- **`Connection timed out` veya `Connection refused`:** Sunucu IP/portunu (`22` veya özel port), güvenlik duvarı kurallarını (`ufw` / security group) ve özel ağda ise VPN/Tailscale bağlantını doğrula.
