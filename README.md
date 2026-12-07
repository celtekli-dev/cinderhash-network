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

Profiles: **Auto** (tries the others and keeps the first that works), **Light**
(TCP split), **Balanced** (TLS record fragmentation), **Strong** (smaller
fragments with short delays).

## Features

- Connect / disconnect with one button or from the tray
- Start with Windows and auto-connect (both off by default)
- Diagnostics screen: what is blocked directly and what opens through the app
- First-run tour (replayable) and an explanation on every control
- "Repair network" and a full uninstall that restores every setting it touched
- Turkish and English interface, synthesized sounds, reduced-motion support
- Installer and portable builds; no administrator rights required

## Known limitations

- Works for apps that honour the Windows system proxy (all major browsers).
- **Discord desktop**: its updater ignores system proxies, so it can stay on
  "Update failed". Use `discord.com/app` in a browser.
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

## Özellikler

- Tek düğmeyle veya tepsi simgesinden bağlan / bağlantıyı kes
- Windows ile başlatma ve otomatik bağlanma (varsayılan kapalı)
- Test ekranı: neyin engelli olduğunu ve uygulamayla neyin açıldığını gösterir
- İlk açılışta tanıtım turu (sonradan tekrar izlenebilir) ve her düğmede açıklama
- "Ağı onar" ve dokunduğu tüm ayarları geri alan tam kaldırma
- Kurulum ve taşınabilir sürüm; yönetici izni gerekmez

## Bilinen sınırlar

- Sistem proxy'sini kullanan uygulamalarda çalışır (tüm yaygın tarayıcılar).
- **Discord masaüstü:** güncelleyicisi sistem proxy'sini kullanmadığı için "Update failed" ekranında kalabilir. Tarayıcıdan `discord.com/app` kullanın.
- Ses/UDP trafiği proxy'den geçmez.
- Engelleme yöntemi operatöre göre değişir; hiçbir yöntem her yerde garanti değildir.
- Dosyalar imzasızdır; Windows SmartScreen ilk açılışta uyarı gösterir.

## Kurulum (geliştirici)

Yukarıdaki "Development" bölümündeki komutlar geçerlidir.
