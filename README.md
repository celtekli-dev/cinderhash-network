# Cinderhash Network

A one-click, driverless connection helper for Windows. It opens sites that are
blocked by DNS tampering and SNI-based deep packet inspection, without a VPN
server in the middle: your traffic still goes straight from your PC to the site.

> No accounts. No telemetry. Nothing is stored except your local settings.

## How it works

| Layer              | What the app does                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| DNS blocking       | Resolves names itself over encrypted DNS (DoH: Cloudflare, Google, Quad9, AdGuard)                               |
| SNI inspection     | Fragments only the first TLS packet (ClientHello) so the hostname cannot be read in one piece                    |
| System integration | Points Windows at a local PAC file that falls back to a direct connection, so a crash never breaks your internet |
| Speed              | After the first packet, data is piped untouched; there is no remote server and no added hop                      |
| Desktop apps       | Optional system-wide mode: a local DNS server sends only listed app domains to a local SNI forwarder             |

Profiles: **Auto** (tries the others and keeps the first that works), **Light**
(TCP split), **Balanced** (TLS record fragmentation), **Strong** (smaller
fragments with short delays).

### System-wide mode (optional, no driver)

Some desktop apps ignore the Windows proxy setting (the Discord updater, Roblox).
System-wide mode reaches them through DNS instead of the proxy:

1. A local DNS server runs on `127.0.0.1:53` (and `[::1]:53`). Names on the app
   list (Discord and Roblox presets plus your own domains) are answered with
   `127.66.77.1` while you are connected; every other query is relayed unchanged
   over encrypted DNS (DoH) and cached by its TTL. Queried names are never logged.
2. A forwarder on `127.66.77.1:443` (and `:80`) reads the hostname from the TLS SNI
   (or HTTP `Host`), refuses anything not on the list, resolves it over DoH,
   sends the first packet fragmented with the active profile and then pipes the
   connection untouched. TLS is never terminated.
3. Turning the mode on points every connected physical adapter's DNS at
   `127.0.0.1` with `1.1.1.1` as the backup (IPv6: `::1` and
   `2606:4700:4700::1111`). The previous per-adapter configuration (DHCP or
   static, IPv4 and IPv6) is saved first and restored exactly when you turn it
   off. Windows asks for administrator permission once to turn it on and once
   to turn it off; connecting, disconnecting and starting with Windows never ask.
4. Fail-open: when disconnected the DNS server is a plain DoH relay; when the app
   is closed Windows uses the backup resolver. Unrelated traffic is never routed
   through the app.

## Features

- Connect / disconnect with one button or from the tray
- Start with Windows and auto-connect (both off by default)
- Diagnostics screen: what is blocked directly and what opens through the app
- First-run tour (replayable) and an explanation on every control
- "Repair network" and a full uninstall that restores every setting it touched
- Optional system-wide mode for desktop apps (Discord desktop and its updater, Roblox,
  your own domains), with exact DNS snapshot/restore
- Turkish and English interface, synthesized sounds, reduced-motion support
- Installer and portable builds; no administrator rights required (system-wide
  mode asks once when you turn it on and once when you turn it off)

## Known limitations

- Without system-wide mode it works for apps that honour the Windows system proxy
  (all major browsers).
- **Discord desktop**: its updater ignores system proxies, so without system-wide
  mode it can stay on "Update failed". Turn system-wide mode on, or use
  `discord.com/app` in a browser.
- System-wide mode only carries TCP ports 443 and 80 of listed domains (port 80 only
  if it is free). Other ports on those names do not work while connected.
- While system-wide mode is on, names that only your router knows (e.g. `nas.lan`,
  `fritz.box`) are no longer resolved by the router, and the DNS of virtual adapters
  (Hyper-V, VPN clients) is left alone.
- After a DoH outage Windows may keep preferring the backup resolver for a while;
  listed app domains then resolve to their real (possibly blocked) addresses until
  Windows switches back.
- Voice/UDP traffic is not proxied.
- Blocking methods differ between ISPs; no method is guaranteed everywhere.
- Binaries are unsigned, so Windows SmartScreen shows a warning on first run.

## Stack

Electron · TypeScript (strict) · React · Tailwind CSS v4 · Motion · Vitest · electron-builder

## Development

```bash
pnpm install
pnpm dev        # run the app
pnpm test       # unit tests
pnpm lint && pnpm typecheck
pnpm smoke      # real-network engine test (does not touch system settings)
pnpm smoke:system-wide  # local DNS server + forwarder on real ports (no admin, no DNS change)
pnpm dist       # build installer + portable exe into dist/
```

No environment variables are required.

## Legal

This tool only changes how your own computer connects to the internet. You are
responsible for complying with the laws that apply to you.

Licensed under [MIT](LICENSE). Third-party assets: [CREDITS.md](CREDITS.md).
Security reports: [SECURITY.md](SECURITY.md).

---

# Cinderhash Network (Türkçe)

Windows için tek tıkla çalışan, sürücü kurmayan bir bağlantı yardımcısı. DNS
engeli ve SNI tabanlı derin paket incelemesi (DPI) ile kapatılmış siteleri açar.
Arada bir VPN sunucusu yoktur: trafiğiniz bilgisayarınızdan doğrudan siteye gider.

> Hesap yok. Takip yok. Yerel ayarlarınız dışında hiçbir şey saklanmaz.

## Nasıl çalışır

- **DNS engeli:** alan adlarını şifreli DNS (DoH) ile kendisi çözer.
- **SNI incelemesi:** yalnızca ilk TLS paketini parçalar; site adı tek parçada okunamaz.
- **Windows ayarı:** doğrudan bağlantıya geri düşebilen yerel bir PAC dosyası kullanır; uygulama çökse bile internetiniz kesilmez.
- **Hız:** ilk paketten sonra veri olduğu gibi aktarılır; uzak sunucu yoktur.
- **Masaüstü uygulamaları (isteğe bağlı sistem geneli mod, sürücüsüz):** proxy ayarını
  dinlemeyen uygulamalar (Discord güncelleyicisi, Roblox) için:
  1. `127.0.0.1:53` (ve `[::1]:53`) üzerinde yerel bir DNS sunucusu çalışır. Uygulama
     listesindeki adlar (Discord, Roblox ve eklediğiniz alan adları) bağlıyken
     `127.66.77.1` olarak yanıtlanır; diğer tüm sorgular şifreli DNS (DoH) ile
     değiştirilmeden iletilir ve TTL süresince önbelleğe alınır. Sorulan adlar kaydedilmez.
  2. `127.66.77.1:443` (ve `:80`) üzerindeki yönlendirici site adını TLS SNI'dan (veya
     HTTP `Host` başlığından) okur, listede olmayanı reddeder, adı DoH ile çözer, ilk
     paketi etkin profile göre parçalayarak gönderir ve bağlantıyı olduğu gibi aktarır.
     TLS asla açılmaz.
  3. Mod açılınca bağlı her fiziksel bağdaştırıcının DNS'i `127.0.0.1` + yedek
     `1.1.1.1` yapılır (IPv6: `::1` + `2606:4700:4700::1111`). Önceki ayar (DHCP ya da
     sabit, IPv4 ve IPv6) önce kaydedilir, mod kapatılınca birebir geri yüklenir.
     Windows açarken bir, kapatırken bir kez yönetici izni ister; bağlanma, bağlantıyı
     kesme ve Windows ile başlama izin istemez.
  4. Bağlı değilken DNS sunucusu düz bir DoH aktarıcısıdır; uygulama kapalıyken Windows
     yedek DNS'i kullanır. İlgisiz trafik uygulamadan geçmez.

## Özellikler

- Tek düğmeyle veya tepsi simgesinden bağlan / bağlantıyı kes
- Windows ile başlatma ve otomatik bağlanma (varsayılan kapalı)
- Test ekranı: neyin engelli olduğunu ve uygulamayla neyin açıldığını gösterir
- İlk açılışta tanıtım turu (sonradan tekrar izlenebilir) ve her düğmede açıklama
- "Ağı onar" ve dokunduğu tüm ayarları geri alan tam kaldırma
- Masaüstü uygulamaları için isteğe bağlı sistem geneli mod (masaüstü Discord ve
  güncelleyicisi, Roblox, kendi alan adlarınız); DNS ayarı birebir kaydedilip geri yüklenir
- Kurulum ve taşınabilir sürüm; yönetici izni gerekmez (sistem geneli mod açarken ve
  kapatırken birer kez ister)

## Bilinen sınırlar

- Sistem geneli mod kapalıyken sistem proxy'sini kullanan uygulamalarda çalışır (tüm yaygın tarayıcılar).
- **Discord masaüstü:** güncelleyicisi sistem proxy'sini kullanmadığı için sistem geneli mod kapalıyken "Update failed" ekranında kalabilir. Sistem geneli modu açın ya da tarayıcıdan `discord.com/app` kullanın.
- Sistem geneli mod listedeki alan adlarının yalnızca TCP 443 ve 80 portlarını taşır (80 yalnızca boşsa). Bağlıyken bu adlarda başka portlar çalışmaz.
- Sistem geneli mod açıkken yalnızca modeminizin bildiği adlar (ör. `nas.lan`, `fritz.box`) çözülmez; sanal bağdaştırıcıların (Hyper-V, VPN istemcileri) DNS'ine dokunulmaz.
- DoH bir süre yanıt vermezse Windows bir süre yedek DNS'i tercih edebilir; o sırada listedeki adlar gerçek (engelli olabilecek) adreslerine çözülür.
- Ses/UDP trafiği proxy'den geçmez.
- Engelleme yöntemi operatöre göre değişir; hiçbir yöntem her yerde garanti değildir.
- Dosyalar imzasızdır; Windows SmartScreen ilk açılışta uyarı gösterir.

## Kurulum (geliştirici)

Yukarıdaki "Development" bölümündeki komutlar geçerlidir.
