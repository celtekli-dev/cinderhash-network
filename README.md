# Cinderhash Network

A one-click, driverless connection helper for Windows. It opens sites that are
blocked by DNS tampering and SNI-based deep packet inspection, without a VPN
server in the middle: your traffic still goes straight from your PC to the site.

> No accounts. No telemetry. Nothing is stored except your local settings. The only
> other server it talks to on its own is GitHub, to look for and download new versions.

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/home-disconnected.png" width="160" alt="Home screen, not connected: the connect button in the middle and the profile picker below"><br><sub>Not connected</sub></td>
    <td align="center"><img src="docs/screenshots/home-connected.png" width="160" alt="Home screen, connected: green ring, session timer, upload and download speed"><br><sub>Connected</sub></td>
    <td align="center"><img src="docs/screenshots/settings-system-wide.png" width="160" alt="Settings, system-wide mode on with the Discord and Roblox presets"><br><sub>System-wide mode</sub></td>
    <td align="center"><img src="docs/screenshots/tour.png" width="160" alt="First-run tour explaining the connect button"><br><sub>First-run tour</sub></td>
    <td align="center"><img src="docs/screenshots/about.png" width="160" alt="About: update status with Check now, Discord contact with a copy button, activity log"><br><sub>Updates &amp; contact</sub></td>
  </tr>
</table>

## Download

Get the latest **Setup** (installer) or **Portable** build from the
[Releases page](https://github.com/celtekli-dev/cinderhash-network/releases/latest).
Requires 64-bit Windows 10 (1903+) or Windows 11. Nothing else needs to be installed.

1. Run the app and press **Connect**.
2. For desktop Discord, turn on **System-wide mode** in Settings and approve the Windows prompt.
3. Press **Restart Discord** on the home screen.

The builds are not code-signed yet, so Windows SmartScreen shows a warning on first
run (More info → Run anyway). Verify the file against `SHA256SUMS.txt` in the release.

## Automatic updates

From version 1.1.0 on, the app keeps itself up to date from this repository's
[Releases](https://github.com/celtekli-dev/cinderhash-network/releases):

- **Installed (Setup) build:** about 20 seconds after start, and then every four hours,
  it asks GitHub whether a newer release exists. A new version is downloaded in the
  background and its SHA-512 checksum (from the release's `latest.yml`) is checked before
  it can run. "Update ready" then appears on the home screen and in About with a
  **Restart and install** button. Restarting first disconnects and puts your network
  settings and Discord's setting back exactly as quitting does. If you just quit, the
  update installs then.
- **Portable build:** it cannot replace itself, so it only checks and shows
  "New version" with a button that opens the release page.
- **Off switch:** Settings → _Update automatically_. When it is off the app never
  contacts GitHub by itself; About → _Check now_ still works.

Privacy: the update check talks to GitHub only (`github.com` and GitHub's release download
hosts on `githubusercontent.com`), HTTPS only, and only to read the list of releases and
download the new version. Nothing about you is sent: electron-updater's per-install rollout
ID is replaced by a constant and never created.

Trust: the builds are not code-signed yet, so an automatic update is exactly as trustworthy
as downloading the same release from the Releases page yourself. The feed is fixed to this
repository, older versions and pre-releases are refused, and the installer's SHA-512 (from
the release's `latest.yml`) is checked after the download and again right before it starts;
each release also lists `SHA256SUMS.txt`. If you prefer to update by hand, turn
_Update automatically_ off. Details: [SECURITY.md](SECURITY.md).

Version 1.0.0 has no updater, so install 1.1.0 once by hand.

## How it works

| Layer              | What the app does                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DNS blocking       | Resolves names itself over encrypted DNS (DoH: Cloudflare, Google, Quad9, AdGuard)                                                                                  |
| SNI inspection     | Fragments only the first TLS packet (ClientHello) so the hostname cannot be read in one piece                                                                       |
| System integration | Points Windows at a local PAC file that falls back to a direct connection, so a crash never breaks your internet                                                    |
| Speed              | After the first packet, data is piped untouched; there is no remote server and no added hop                                                                         |
| Desktop apps       | Optional system-wide mode: Windows rules send only listed app domains to a local DNS server and SNI forwarder; Discord's updater goes through a local TLS 1.3 relay |

Profiles: **Auto** (tries the others and keeps the first that works), **Light**
(TCP split), **Balanced** (TLS record fragmentation), **Strong** (smaller
fragments with short delays).

### System-wide mode (optional, no driver)

Some desktop apps ignore the Windows proxy setting (the Discord updater, Roblox).
System-wide mode reaches them through name resolution instead of the proxy,
without touching your adapters' DNS settings:

1. Turning the mode on adds Windows Name Resolution Policy Table (NRPT) rules for
   exactly the app list (Discord and Roblox presets plus your own domains): each
   domain and its subdomains are looked up at `127.0.0.1`. Every other name keeps
   using your normal DNS, untouched. The rules carry the display name
   `CinderhashNetwork`, and the app only ever changes or removes rules with that tag.
2. A local DNS server on `127.0.0.1:53` answers those names: while you are
   connected with `127.66.77.1`, otherwise with their real addresses over
   encrypted DNS (DoH), so the apps keep working (unprotected) instead of failing.
   Queried names are never logged.
3. A forwarder on `127.66.77.1:443` (and `:80`) reads the hostname from the TLS SNI
   (or HTTP `Host`), refuses anything not on the list, resolves it over DoH,
   sends the first packet fragmented with the active profile and then pipes the
   connection untouched. TLS is never terminated.
4. Discord's updater only speaks TLS 1.2, and some blocking equipment resets a
   TLS 1.2 handshake when it sees the server's certificate, which TLS 1.2 sends
   unencrypted. Splitting the first packet cannot fix that. So while you are connected
   with the mode on, the app also runs a small update relay on
   a per-session loopback port (`http://127.0.0.1:<port>/`) and adds one line (`NEW_UPDATE_ENDPOINT`) to Discord's
   own `settings.json` (stable, PTB and Canary, whichever exist). Discord then asks the
   relay for its update list. The relay fetches it from `updates.discord.com` over
   TLS 1.3 (normal certificate check, first packet fragmented), points the download
   links in it at itself and streams the packages from Discord's download servers the
   same way. It only accepts `GET`/`HEAD` and only talks to Discord's update and
   download hosts. The line is removed, leaving the file as it was, when you
   disconnect, turn off the mode or the Discord preset, repair the network, uninstall
   or quit. After a crash it is removed at the next start. Discord reads the line only
   when it starts, so use "Restart Discord" in the app.
5. Adding or removing rules needs administrator permission: Windows asks once to
   turn the mode on, once to turn it off, and once each time you apply an edited
   app list (edits are collected and applied with one "Apply the list" click).
   Connecting, disconnecting and starting with Windows never ask.

## Features

- Connect / disconnect with one button or from the tray
- Automatic updates from GitHub Releases (installed build; the portable build only
  tells you), with an off switch
- Start with Windows and auto-connect (both off by default)
- Diagnostics screen: what is blocked directly and what opens through the app
- First-run tour (replayable) and an explanation on every control
- "Repair network" and a full uninstall that restores every setting it touched
- Optional system-wide mode for desktop apps (Discord desktop and its updater, Roblox's
  website and TLS 1.3 connections, your own domains) that adds name-resolution rules
  for the listed domains only
- Turkish and English interface, synthesized sounds, reduced-motion support
- Installer and portable builds; no administrator rights required (system-wide
  mode asks when you turn it on or off and when you apply a changed list)

## Known limitations

- Without system-wide mode it works for apps that honour the Windows system proxy
  (all major browsers).
- **Discord desktop**: its updater ignores system proxies and only speaks TLS 1.2, so
  without system-wide mode it can stay on "Update failed". Turn system-wide mode on
  (the update relay above handles the updater) and use "Restart Discord", or use
  `discord.com/app` in a browser.
- **Other desktop programs that only speak TLS 1.2**: where the blocking equipment
  resets TLS 1.2 handshakes on the server's unencrypted certificate, the forwarder
  cannot help, because that certificate comes from the server after the fragmented
  first packet. Only Discord's updater has a relay. For **Roblox** this means the
  website and everything that uses TLS 1.3 work; desktop parts that only speak
  TLS 1.2 may still fail.
- System-wide mode only carries TCP ports 443 and 80 of listed domains (port 80 only
  if it is free). Other ports on those names do not work while connected.
- While system-wide mode is on and the app is not running, the listed domains do not
  resolve at all (nothing answers on `127.0.0.1:53`). Every other name is unaffected.
- Programs that skip the Windows resolver (`nslookup`, apps with their own resolver
  or their own DNS-over-HTTPS) are not affected by the rules; use `Resolve-DnsName`
  to check what Windows itself resolves. Browsers are covered by the proxy anyway.
- On work or school PCs, Group Policy name-resolution rules make Windows ignore local
  ones; the app then refuses to turn the mode on instead of pretending it works.
- Voice/UDP traffic is not proxied.
- Blocking methods differ between ISPs; no method is guaranteed everywhere.
- Binaries are unsigned, so Windows SmartScreen shows a warning on first run.

## Troubleshooting

- **It doesn't seem to start with Windows.** Windows can hold startup apps back for a
  minute or two after you sign in (longer on a busy PC or right after Windows updates).
  A start with Windows opens no window: look for the icon next to the clock (maybe
  behind the ^ arrow). When the automatic connect has finished, a tray notice says
  whether you are connected; with _Connect on launch_ off it says so right away. To see
  the window instead, turn on Settings → _Open the window at startup_.
- **Desktop Discord hangs on its update screen after you sign in.** Discord reads its
  update route only when it opens, and at sign-in it often starts before the app has set
  that route up. With system-wide mode on, the app watches for up to a minute after
  connecting; if Discord started before then and is stuck in its updater, it is
  restarted once, in the background, without taking the focus. A Discord that got past
  its updater is never touched. The switch is Settings → System-wide mode →
  _Restart Discord if its update screen hangs_; _Restart Discord_ on the home screen
  still works any time.
- **One site won't load while connected (the connection is reset).** Some servers drop
  the connection when the first TLS packet arrives split into several records. The app
  notices that and retries that site with gentler methods (a plain TCP split, and as a
  last resort the unmodified packet) and remembers what worked for that site for a
  while; reloading the page once is usually enough. The activity log shows "A site
  refused the active profile…" (never the site's name). Discord, Roblox and your own
  domains always stay split. If the site still fails, try another profile.
- **"Couldn't check for updates."** The check needs `github.com`. It runs again every
  four hours, or use About → _Check now_. If the installed build cannot download or
  verify an update, the home screen offers the release page so you can run the new Setup
  by hand.

## Stack

Electron · TypeScript (strict) · React · Tailwind CSS v4 · Motion · Vitest · electron-builder

## Development

```bash
pnpm install
pnpm dev        # run the app
pnpm test       # unit tests
pnpm lint && pnpm typecheck
pnpm smoke      # real-network engine test (does not touch system settings)
pnpm smoke:system-wide  # local DNS server + forwarder + update relay on real ports (no admin, nothing changed in Windows or Discord)
pnpm dist       # build installer + portable exe into dist/
```

No environment variables are required.

Releasing: `pnpm dist` also writes `latest.yml` and the installer's `.blockmap` next to
the two exe files. A release (tag `v<version>`) needs the Setup exe, its `.blockmap` and
`latest.yml` for automatic updates, plus the Portable exe and `SHA256SUMS.txt`. Builds
never upload anything unless electron-builder is run with `--publish`.

## Contact & support

Questions, ideas or bug reports: message **@cinderhash** on Discord (also shown in
the app under About, with a copy button), or open an
[issue](https://github.com/celtekli-dev/cinderhash-network/issues).
Security problems: see [SECURITY.md](SECURITY.md).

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

> Hesap yok. Takip yok. Yerel ayarlarınız dışında hiçbir şey saklanmaz. Uygulamanın
> kendiliğinden konuştuğu tek başka sunucu GitHub'dır: yeni sürüme bakmak ve onu indirmek için.

Ekran görüntüleri İngilizce arayüzdendir; uygulama Türkçe de kullanılabilir.

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/home-disconnected.png" width="160" alt="Ana ekran, bağlı değil: ortada bağlan düğmesi, altında profil seçimi"><br><sub>Bağlı değil</sub></td>
    <td align="center"><img src="docs/screenshots/home-connected.png" width="160" alt="Ana ekran, bağlı: yeşil halka, oturum süresi, gönderme ve alma hızı"><br><sub>Bağlı</sub></td>
    <td align="center"><img src="docs/screenshots/settings-system-wide.png" width="160" alt="Ayarlar, sistem geneli mod açık; Discord ve Roblox hazır listeleri"><br><sub>Sistem geneli mod</sub></td>
    <td align="center"><img src="docs/screenshots/tour.png" width="160" alt="Bağlan düğmesini anlatan ilk açılış turu"><br><sub>Tanıtım turu</sub></td>
    <td align="center"><img src="docs/screenshots/about.png" width="160" alt="Hakkında: güncelleme durumu ve Şimdi denetle, kopyalama düğmeli Discord iletişimi, etkinlik kaydı"><br><sub>Güncellemeler ve iletişim</sub></td>
  </tr>
</table>

## İndir

En güncel **Setup** (kurulum) veya **Portable** (taşınabilir) sürümü
[Releases sayfasından](https://github.com/celtekli-dev/cinderhash-network/releases/latest) indirin.
64 bit Windows 10 (1903+) veya Windows 11 gerekir. Başka bir şey kurmanız gerekmez.

1. Uygulamayı açın ve **Bağlan**a basın.
2. Masaüstü Discord için Ayarlar’dan **Sistem geneli mod**u açın ve Windows izin penceresini onaylayın.
3. Ana ekrandan **Discord’u yeniden başlat**a basın.

Dosyalar henüz imzalı değildir; Windows SmartScreen ilk açılışta uyarı gösterir
(Ek bilgi → Yine de çalıştır). İndirdiğiniz dosyayı sürümdeki `SHA256SUMS.txt` ile doğrulayın.

## Otomatik güncelleme

1.1.0 sürümünden itibaren uygulama kendini bu deponun
[Releases](https://github.com/celtekli-dev/cinderhash-network/releases) sayfasından günceller:

- **Kurulu (Setup) sürüm:** açılıştan yaklaşık 20 saniye sonra ve sonra dört saatte bir
  GitHub'a daha yeni bir sürüm olup olmadığını sorar. Yeni sürüm arka planda indirilir ve
  çalıştırılmadan önce SHA-512 özeti (sürümdeki `latest.yml` dosyasından) doğrulanır. Ardından
  ana ekranda ve Hakkında'da "Güncelleme hazır" yazısı ve **Yeniden başlat ve kur** düğmesi
  çıkar. Yeniden başlatmak önce bağlantıyı keser; ağ ayarlarınızı ve Discord'un ayarını
  uygulamadan çıkarken olduğu gibi geri alır. Uygulamayı doğrudan kapatırsanız güncelleme o
  zaman kurulur.
- **Taşınabilir (Portable) sürüm:** kendini değiştiremez; yalnızca denetler ve "Yeni sürüm"
  yazısıyla sürüm sayfasını açan bir düğme gösterir.
- **Kapatmak için:** Ayarlar → _Otomatik güncelle_. Kapalıyken uygulama GitHub'a kendiliğinden
  hiç bağlanmaz; Hakkında → _Şimdi denetle_ yine çalışır.

Gizlilik: güncelleme denetimi yalnızca GitHub'la (`github.com` ve GitHub'ın
`githubusercontent.com` üzerindeki sürüm indirme sunucuları), yalnızca HTTPS ile konuşur;
yalnızca sürüm listesini okumak ve yeni sürümü indirmek için. Sizinle ilgili hiçbir şey
gönderilmez: electron-updater'ın kuruluma özel dağıtım kimliği sabit bir değerle değiştirilir
ve hiç oluşturulmaz.

Güven: dosyalar henüz imzalı değildir; bu yüzden otomatik güncelleme, aynı sürümü Releases
sayfasından kendiniz indirmeniz kadar güvenilirdir. Kaynak bu depoya sabittir, eski sürümler ve
deneme sürümleri reddedilir; kurulum dosyasının SHA-512 özeti (sürümdeki `latest.yml`'den)
indirmeden sonra ve kurulum başlamadan hemen önce yeniden denetlenir. Her sürümde ayrıca
`SHA256SUMS.txt` bulunur. Elle güncellemeyi tercih ederseniz _Otomatik güncelle_ ayarını
kapatın. Ayrıntılar: [SECURITY.md](SECURITY.md).

1.0.0 sürümünde güncelleyici yoktur; 1.1.0'ı bir kez elle kurun.

## Nasıl çalışır

- **DNS engeli:** alan adlarını şifreli DNS (DoH) ile kendisi çözer.
- **SNI incelemesi:** yalnızca ilk TLS paketini parçalar; site adı tek parçada okunamaz.
- **Windows ayarı:** doğrudan bağlantıya geri düşebilen yerel bir PAC dosyası kullanır; uygulama çökse bile internetiniz kesilmez.
- **Hız:** ilk paketten sonra veri olduğu gibi aktarılır; uzak sunucu yoktur.
- **Masaüstü uygulamaları (isteğe bağlı sistem geneli mod, sürücüsüz):** proxy ayarını
  dinlemeyen uygulamalar (Discord güncelleyicisi, Roblox) için; bağdaştırıcıların DNS
  ayarına dokunmaz:
  1. Mod açılınca Windows'a, yalnızca uygulama listesindeki alan adları (Discord,
     Roblox ve eklediğiniz adlar) için Ad Çözümleme İlke Tablosu (NRPT) kuralları
     eklenir: bu adlar ve alt adları `127.0.0.1`'e sorulur. Diğer bütün adlar normal
     DNS'inizi değişmeden kullanır. Kuralların görünen adı `CinderhashNetwork`'tür;
     uygulama yalnızca bu etiketi taşıyan kuralları değiştirir ya da siler.
  2. `127.0.0.1:53` üzerindeki yerel DNS sunucusu bu adları bağlıyken `127.66.77.1`,
     bağlı değilken şifreli DNS (DoH) ile bulduğu gerçek adresleriyle yanıtlar; böylece
     uygulamalar hata vermek yerine (korumasız) çalışmaya devam eder. Sorulan adlar kaydedilmez.
  3. `127.66.77.1:443` (ve `:80`) üzerindeki yönlendirici site adını TLS SNI'dan (veya
     HTTP `Host` başlığından) okur, listede olmayanı reddeder, adı DoH ile çözer, ilk
     paketi etkin profile göre parçalayarak gönderir ve bağlantıyı olduğu gibi aktarır.
     TLS asla açılmaz.
  4. Discord'un güncelleyicisi yalnızca TLS 1.2 konuşur. Bazı engelleme cihazları,
     TLS 1.2'de şifresiz gelen sunucu sertifikasını görünce bağlantıyı keser; ilk paketi
     parçalamak bunu çözemez. Bu yüzden mod açıkken bağlandığınızda uygulama
     her oturumda değişen bir yerel portta (`http://127.0.0.1:<port>/`) küçük bir güncelleme aktarıcısı da çalıştırır ve
     Discord'un kendi `settings.json` dosyasına (stable, PTB ve Canary; hangisi kuruluysa)
     tek bir satır (`NEW_UPDATE_ENDPOINT`) ekler. Discord güncelleme listesini aktarıcıdan
     ister; aktarıcı listeyi `updates.discord.com`'dan TLS 1.3 ile (sertifika normal
     şekilde denetlenir, ilk paket parçalanır) alır, içindeki indirme bağlantılarını
     kendisine yönlendirir ve paketleri Discord'un indirme sunucularından aynı yolla
     aktarır. Yalnızca `GET`/`HEAD` kabul eder ve yalnızca Discord'un güncelleme ve
     indirme sunucularıyla konuşur. Bağlantıyı kestiğinizde, modu ya da Discord ön
     ayarını kapattığınızda, ağı onardığınızda, kaldırdığınızda veya uygulamadan
     çıktığınızda satır silinir ve dosya eski haline döner; çökme olursa bir sonraki
     açılışta silinir. Discord bu satırı yalnızca açılırken okur; bu yüzden uygulamadaki
     "Discord'u yeniden başlat" düğmesini kullanın.
  5. Kural eklemek ve silmek yönetici izni ister: Windows açarken bir, kapatırken bir
     ve değiştirilmiş listeyi her uyguladığınızda bir kez sorar (değişiklikler toplanır,
     tek "Listeyi uygula" tıklamasıyla uygulanır). Bağlanma, bağlantıyı kesme ve Windows
     ile başlama izin istemez.

## Özellikler

- Tek düğmeyle veya tepsi simgesinden bağlan / bağlantıyı kes
- GitHub Releases'tan otomatik güncelleme (kurulu sürüm; taşınabilir sürüm yalnızca haber
  verir), kapatılabilir
- Windows ile başlatma ve otomatik bağlanma (varsayılan kapalı)
- Test ekranı: neyin engelli olduğunu ve uygulamayla neyin açıldığını gösterir
- İlk açılışta tanıtım turu (sonradan tekrar izlenebilir) ve her düğmede açıklama
- "Ağı onar" ve dokunduğu tüm ayarları geri alan tam kaldırma
- Masaüstü uygulamaları için isteğe bağlı sistem geneli mod (masaüstü Discord ve
  güncelleyicisi, Roblox'un sitesi ve TLS 1.3 bağlantıları, kendi alan adlarınız);
  yalnızca listedeki adlar için kural ekler
- Kurulum ve taşınabilir sürüm; yönetici izni gerekmez (sistem geneli mod açarken,
  kapatırken ve değişen listeyi uygularken birer kez ister)

## Bilinen sınırlar

- Sistem geneli mod kapalıyken sistem proxy'sini kullanan uygulamalarda çalışır (tüm yaygın tarayıcılar).
- **Discord masaüstü:** güncelleyicisi sistem proxy'sini kullanmaz ve yalnızca TLS 1.2 konuşur; bu yüzden sistem geneli mod kapalıyken "Update failed" ekranında kalabilir. Sistem geneli modu açıp (güncelleyiciyi yukarıdaki aktarıcı taşır) "Discord'u yeniden başlat"ı kullanın ya da tarayıcıdan `discord.com/app` kullanın.
- **Yalnızca TLS 1.2 konuşan diğer masaüstü programları:** engelleme cihazı TLS 1.2 bağlantısını sunucunun şifresiz sertifikasını görünce kesiyorsa yönlendirici yardımcı olamaz; o sertifika parçalanan ilk paketten sonra sunucudan gelir. Aktarıcı yalnızca Discord'un güncelleyicisi için vardır. **Roblox** için bu şu demek: site ve TLS 1.3 kullanan her şey çalışır; yalnızca TLS 1.2 konuşan masaüstü parçaları yine de açılmayabilir.
- Sistem geneli mod listedeki alan adlarının yalnızca TCP 443 ve 80 portlarını taşır (80 yalnızca boşsa). Bağlıyken bu adlarda başka portlar çalışmaz.
- Sistem geneli mod açıkken uygulama çalışmıyorsa listedeki adlar hiç çözülmez (`127.0.0.1:53`'te yanıt veren yoktur). Diğer adlar etkilenmez.
- Windows'un çözücüsünü kullanmayan programlar (`nslookup`, kendi çözücüsü ya da kendi DNS-over-HTTPS ayarı olan uygulamalar) kurallardan etkilenmez; Windows'un ne çözdüğünü görmek için `Resolve-DnsName` kullanın. Tarayıcılar zaten proxy ile çalışır.
- İş ya da okul bilgisayarlarında grup ilkesiyle gelen ad çözümleme kuralları yerel kuralları geçersiz kılar; uygulama bu durumda modu açmayı reddeder.
- Ses/UDP trafiği proxy'den geçmez.
- Engelleme yöntemi operatöre göre değişir; hiçbir yöntem her yerde garanti değildir.
- Dosyalar imzasızdır; Windows SmartScreen ilk açılışta uyarı gösterir.

## Sorun giderme

- **Windows ile başlamıyor gibi görünüyor.** Windows, girişten sonra başlangıç
  uygulamalarını bir iki dakika geciktirebilir (yoğun bir bilgisayarda ya da Windows
  güncellemesinden hemen sonra daha uzun). Windows ile başlayınca pencere açılmaz: saatin
  yanındaki simgeye bakın (^ okunun altında olabilir). Otomatik bağlanma bitince tepsiden
  bağlanıp bağlanmadığınızı söyleyen bir bildirim gelir; _Açılınca otomatik bağlan_
  kapalıysa bunu hemen söyler. Pencereyi görmek isterseniz Ayarlar → _Açılışta pencereyi
  göster_ ayarını açın.
- **Masaüstü Discord girişten sonra güncelleme ekranında takılıyor.** Discord güncelleme
  yolunu yalnızca açılırken okur; girişte çoğu zaman uygulama bu yolu kurmadan önce
  başlar. Sistem geneli mod açıkken uygulama bağlandıktan sonra bir dakikaya kadar bakar;
  Discord bundan önce başlamış ve güncelleyicide takılmışsa onu arka planda, öne
  getirmeden bir kez yeniden başlatır. Güncelleyiciyi geçmiş bir Discord'a hiç dokunulmaz.
  Ayarı Ayarlar → Sistem geneli mod → _Güncelleme ekranında takılan Discord'u yeniden
  başlat_ altındadır; ana ekrandaki _Discord'u yeniden başlat_ her zaman çalışır.
- **Bağlıyken tek bir site açılmıyor (bağlantı sıfırlanıyor).** Bazı sunucular ilk TLS
  paketi birkaç parçaya bölünmüş gelince bağlantıyı keser. Uygulama bunu fark eder, o siteyi
  daha yumuşak yöntemlerle (düz TCP bölme, son çare olarak değiştirilmemiş paket) yeniden
  dener ve işe yarayanı o site için bir süre hatırlar; sayfayı bir kez yenilemek genelde
  yeter. Etkinlik kaydında "Bir site etkin profili kabul etmedi…" yazar (sitenin adı asla
  yazılmaz). Discord, Roblox ve kendi alan adlarınız her zaman bölünerek gider. Site yine
  açılmazsa başka bir profil deneyin.
- **"Güncelleme denetlenemedi."** Denetim `github.com`'a ulaşabilmelidir. Dört saatte bir
  yeniden dener; Hakkında → _Şimdi denetle_ ile hemen deneyebilirsiniz. Kurulu sürüm bir
  güncellemeyi indiremez ya da doğrulayamazsa ana ekran sürüm sayfasını açmayı önerir;
  yeni Setup dosyasını elle çalıştırabilirsiniz.

## Kurulum (geliştirici)

Yukarıdaki "Development" bölümündeki komutlar geçerlidir.

## İletişim ve destek

Soru, öneri ya da hata bildirimi için Discord'da **@cinderhash** kullanıcısına yazın
(uygulamada Hakkında ekranında da kopyalama düğmesiyle yer alır) ya da bir
[issue](https://github.com/celtekli-dev/cinderhash-network/issues) açın. Güvenlik
sorunları için [SECURITY.md](SECURITY.md)'ye bakın.
