# Redbul IPTV Player

Büyük M3U listeleri için hızlı, hafif bir IPTV oynatıcı. Tarayıcıda çalışır; arka planda küçük bir
Node.js sunucusu yayınları aktarır ve gerektiğinde ffmpeg ile dönüştürür.

## İndir ve çalıştır (Windows)

1. [RedbulIPTVPlayer.exe](https://github.com/murbil/iptv-web-player/releases/latest/download/RedbulIPTVPlayer.exe) dosyasını indirin.
2. Çift tıklayın. Oynatıcı varsayılan tarayıcınızda açılır.
3. İlk açılışta **Sunucular** penceresine IPTV sağlayıcınızın verdiği M3U adresini ekleyin.

Kapatmak için saat yanındaki simgeye sağ tıklayıp **Çıkış**'ı seçin.

Program imzasız olduğu için Windows ilk çalıştırmada "Windows kişisel bilgisayarınızı korudu" uyarısı
gösterebilir; **Ek bilgi → Yine de çalıştır** ile devam edilir.

### Başlatıcı ne yapar

- Bilgisayarda Node.js veya ffmpeg yoksa taşınabilir sürümlerini kendi klasörüne indirir
  (yalnızca ilk açılışta, yaklaşık 150 MB; sisteme kurulum yapılmaz, yönetici izni gerekmez).
- Her açılışta bu depodaki son sürüme bakar ve daha yenisi varsa uygulamayı günceller.
- Her şey `%LOCALAPPDATA%\IPTVPlayer` klasöründe durur. Kaldırmak için bu klasörü ve `.exe`'yi silmek yeterlidir.

| Klasör | İçerik |
|---|---|
| `app\` | Uygulama kodu; güncellemede değiştirilir |
| `data\` | Sunucu listeniz ve önbellek; güncellemeler dokunmaz |
| `runtime\` | İndirilen Node.js ve ffmpeg |

## Güncelleme yayınlamak

Değişiklikleri commit ettikten sonra:

```
pwsh launcherelease.ps1
```

Betik kodu GitHub'a gönderir, uygulamayı derler ve yeni bir sürüm yayınlar. Kullanıcılar bir sonraki
açılışta güncellemeyi alır.

Bu yolla `server.js`, `public/` ve bağımlılıklar güncellenir. Başlatıcının kendisi (`launcher/Launcher.cs`)
değiştiyse kullanıcıların yeni `RedbulIPTVPlayer.exe` dosyasını indirmesi gerekir.

## Geliştirme

```
npm install
npm start
```

Sunucu `http://localhost:3000` adresinde açılır. Sunucu listesi `servers.json` dosyasında tutulur;
adreslerde hesap bilgisi bulunduğu için bu dosya depoya eklenmez.

Başlatıcıyı yerelde derlemek için:

```
pwsh launcher\build.ps1
```

Çıktı `dist\RedbulIPTVPlayer.exe` olur. Yerel derlemeler güncelleme denetlemez; her zaman kendi içindeki kodu çalıştırır.
