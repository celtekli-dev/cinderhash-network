import type { DomainProblem } from "@shared/app-domains";
import type { EngineErrorCode, LogCode, SystemWideErrorCode, UpdateErrorCode } from "@shared/ipc";

/**
 * Turkish UI copy (default language). The shape of this object is the
 * source of truth for `Messages`; every other language must match it.
 */
export const tr = {
  locale: "tr-TR",
  appName: "Cinderhash Network",

  titleBar: {
    minimize: "Küçült",
    minimizeHint: "Pencereyi görev çubuğuna indirir. Bağlantın açık kalır.",
    close: "Kapat",
    closeHint: "Uygulamayı tamamen kapatır. Bağlıysan bağlantı kesilir ve ağ ayarların eski haline döner.",
    closeToTray: "Tepsiye gizle",
    closeToTrayHint:
      "Pencereyi gizler. Uygulama saatin yanındaki küçük simgede çalışmaya devam eder; bağlantın kesilmez.",
    tour: "Tanıtımı aç",
    tourHint: "Uygulamanın kısa tanıtımını baştan gösterir.",
  },

  nav: {
    label: "Ana menü",
    home: "Bağlantı",
    diagnostics: "Test",
    settings: "Ayarlar",
    about: "Hakkında",
    hints: {
      home: "Bağlan, bağlantıyı kes ve ne olup bittiğini gör.",
      diagnostics: "Hangi sitelerin açıldığını dene.",
      settings: "Uygulamanın nasıl çalışacağını seç.",
      about: "Gizlilik sözü, sürüm, güncellemeler, iletişim ve etkinlik kaydı.",
    },
    shortcut: (keys: string) => `Kısayol: ${keys}`,
  },

  state: {
    idle: { title: "Bağlı değil", hint: "Bağlanmak için ortadaki düğmeye bas." },
    connecting: { title: "Bağlanıyor…", hint: "Ağına uyan yöntem aranıyor." },
    connected: { title: "Bağlandı", hint: "Discord ve engelli siteler artık açılmalı." },
    disconnecting: { title: "Bağlantı kesiliyor…", hint: "Ağ ayarların eski haline dönüyor." },
    error: { title: "Bağlanılamadı" },
  },

  core: {
    connect: "Bağlan",
    disconnect: "Bağlantıyı kes",
    cancel: "Vazgeç",
    retry: "Tekrar dene",
    busy: "Bekle…",
    hint: "Bağlanmak için dokun, kesmek için yeniden dokun. Sönük kor: bağlı değil. Kızaran ateş: bağlanıyor. Yeşil halka: bağlı. Kırmızı kıvılcım: bir sorun var.",
  },

  home: {
    heading: "Bağlantı",
    intro: "Tek dokunuşla Discord'a ve engelli sitelere ulaş. Sürücü kurmaz, hiçbir veri toplamaz.",
    preparing: "Hazırlanıyor…",
    probing: (profile: string) => `Deneniyor: ${profile}`,
    uptime: "Bağlantı süresi",
    upload: "Gönderilen",
    download: "İndirilen",
    total: (amount: string) => `toplam ${amount}`,
    profileInUse: (profile: string) => `${profile} profil`,
    port: (port: string) => `port ${port}`,
    activeConnections: (count: string) => `${count} etkin bağlantı`,
    uptimeHint: "Bağlandığından beri geçen süre.",
    uploadHint: "Şu anda saniyede ne kadar veri gönderdiğin. Alttaki sayı, bağlandığından beri gönderilen toplam.",
    downloadHint: "Şu anda saniyede ne kadar veri indirdiğin. Alttaki sayı, bağlandığından beri indirilen toplam.",
    profileInUseHint:
      "Bu bağlantıda kullanılan yöntem. Otomatik'i seçtiysen uygulamanın senin ağında çalışır bulduğu profil budur.",
    portHint:
      "Uygulamanın bilgisayarının içinde dinlediği kapı numarası. Senin bir şey yapman gerekmez; bir sorunu anlatırken işe yarar.",
    activeConnectionsHint:
      "Şu anda uygulamanın üzerinden geçen bağlantı sayısı. Açık sekme ve program arttıkça yükselir.",
    updateReady: (version: string) => `Güncelleme hazır (sürüm ${version}). Kurmak için yeniden başlat.`,
    updateAvailable: (version: string) => `Yeni sürüm çıktı: ${version}.`,
  },

  profile: {
    label: "Profil",
    hint: "Profil, engeli aşmak için kullanılan yöntemdir. Emin değilsen Otomatik'te bırak; ağında hangisi çalışıyorsa uygulama onu kendisi bulur.",
    recommended: "Önerilen",
    names: {
      auto: "Otomatik",
      light: "Hafif",
      balanced: "Dengeli",
      aggressive: "Güçlü",
    },
    descriptions: {
      auto: "Senin ağında hangisi çalışıyorsa onu kendisi bulur.",
      light: "En az müdahale, en hızlısı. Çoğu ağda yeterli.",
      balanced: "Daha inatçı engeller için. Biraz daha fazla iş yapar.",
      aggressive: "En zorlu engeller için. Bağlantıyı biraz yavaşlatabilir.",
    },
    pendingChange: "Yeni profil sonraki bağlantıda geçerli olur.",
    reconnectNow: "Şimdi yeniden bağlan",
  },

  discord: {
    title: "Discord",
    action: "Discord'u yeniden başlat",
    description:
      "Discord'u kapatıp bu uygulama üzerinden yeniden açar. Sistem geneli mod açık ve Discord listedeyse masaüstü Discord güncelleyicisiyle birlikte çalışır; değilse 'Update failed' ekranında kalabilir, o zaman tarayıcıdan discord.com/app adresini kullan. Bu modda Discord'un güncelleme denetimi de uygulama üzerinden geçirilir; bunun için Discord'un ayar dosyasına bir satır eklenir ve bağlantıyı kesince geri alınır. Sesli kanallar (UDP) her zaman çalışmayabilir.",
    systemWideOn: "Sistem geneli mod açık: masaüstü Discord da, güncelleyicisi dahil, uygulamadan geçer.",
    systemWideOnIdle: "Sistem geneli mod açık: bağlanınca masaüstü Discord da çalışır.",
    systemWideOff: "Masaüstü Discord güncellenmiyor mu?",
    systemWideOpen: "Sistem geneli modu aç",
    systemWideNotListed: "Sistem geneli mod açık ama Discord listesi henüz uygulanmadı.",
    systemWideOpenList: "Listeyi aç",
    systemWideOpenHint: "Ayarlar'daki Sistem geneli mod bölümünü açar. Orada ne yaptığını okuyup açabilirsin.",
    needsConnection: "Önce bağlan.",
    notInstalled: "Bu bilgisayarda Discord bulunamadı.",
    done: "Discord yeniden başlatıldı.",
  },

  diagnostics: {
    heading: "Bağlantı testi",
    intro:
      "Bilinen siteleri hem normal bağlantınla hem de bu uygulamayla dener. Hangisinin işe yaradığını burada görürsün.",
    run: "Testi başlat",
    rerun: "Testi tekrarla",
    running: "Test ediliyor…",
    runningHint: "Bu birkaç saniye sürebilir.",
    columnSite: "Site",
    columnDirect: "Normal",
    columnDirectHint:
      'Bu uygulama olmadan, internetinin kendi haliyle açılıyor mu? "Açılmıyor" yazıyorsa o site engellenmiş demektir.',
    columnApp: "Uygulamayla",
    columnAppHint:
      "Bu uygulama üzerinden açılıyor mu? Alttaki ms (milisaniye), sitenin ne kadar çabuk cevap verdiğidir; sayı küçüldükçe daha hızlıdır.",
    reachable: "Açılıyor",
    blocked: "Açılmıyor",
    latency: (ms: string) => `${ms} ms`,
    summary: (ok: string, total: string) => `${total} sitenin ${ok} tanesi uygulamayla açılıyor.`,
    lastRun: (time: string) => `Son test ${time}`,
    empty: "Test edilecek site bulunamadı.",
    placeholder: "Testi başlatınca sonuçlar burada görünür.",
    failed: "Test çalıştırılamadı. Biraz sonra tekrar dene.",
  },

  settings: {
    heading: "Ayarlar",
    groupConnection: "Bağlantı",
    groupApp: "Uygulama",
    groupSound: "Ses",
    groupHelp: "Yardım ve sorun giderme",
    dnsLabel: "Şifreli DNS sağlayıcısı",
    dnsHint:
      'DNS, internetin adres defteri gibidir: "discord.com" gibi bir adı bilgisayarının bağlanabileceği bir numaraya çevirir. Şifreli olunca bu soruyu ağındaki kimse göremez ve değiştiremez.',
    dnsDescription: "Site adları bu sağlayıcıya şifreli olarak sorulur; ağındaki kimse göremez.",
    dnsWhileConnected: "Bağlıyken yaptığın değişiklik, yeniden bağlandığında geçerli olur.",
    dns: {
      cloudflare: {
        name: "Cloudflare",
        note: "Hızlı, çoğu kişi için en iyisi",
        hint: "Hızlıdır ve hiçbir siteyi engellemez. Emin değilsen bunu seç.",
      },
      google: {
        name: "Google",
        note: "Hızlı ve kararlı",
        hint: "Google'ın adres defteri hizmeti. Hızlı ve kararlıdır, hiçbir siteyi engellemez.",
      },
      quad9: {
        name: "Quad9",
        note: "Zararlı siteleri engeller",
        hint: "Bilinen dolandırıcılık ve virüs sitelerini açmaz. Geri kalan her şey normal çalışır.",
      },
      adguard: {
        name: "AdGuard",
        note: "Reklam ve izleyicileri engeller",
        hint: "Reklamları ve seni izleyen kodları engeller. Bazı sitelerde reklam alanları boş ya da bozuk görünebilir.",
      },
    },
    autoConnect: "Açılınca otomatik bağlan",
    autoConnectHint: "Uygulama başlar başlamaz bağlanır.",
    launchAtStartup: "Windows ile başlat",
    launchAtStartupHint:
      "Windows'a giriş yapınca tepside başlar (Windows bunu bir iki dakika geciktirebilir) ve bağlanınca haber verir.",
    openWindowAtStartup: "Açılışta pencereyi göster",
    openWindowAtStartupHint:
      "Uygulama Windows ile başladığında tepside beklemek yerine penceresi açılır. Windows ile başlat açık olmalı.",
    minimizeToTray: "Kapatınca tepsiye gizle",
    minimizeToTrayHint: "Pencereyi kapattığında uygulama saatin yanında çalışmaya devam eder.",
    autoUpdate: "Otomatik güncelle",
    autoUpdateHint:
      "Açılıştan biraz sonra ve birkaç saatte bir yeni sürüm var mı diye bakar; kurulu sürüm onu arka planda indirir, yeniden başlatınca ya da kapatınca kurar. Bunun için yalnızca GitHub'a (github.com ve GitHub'ın dosya sunucusu) bağlanır ve yalnızca yeni sürümü sorup indirir; senin hakkında hiçbir bilgi gönderilmez. Taşınabilir sürüm kendini değiştiremez, yalnızca haber verir. Kapalıyken yalnızca Hakkında'daki \"Şimdi denetle\"ye basınca bakar.",
    sound: "Sesler",
    soundHint: "Bağlanırken ve bağlantı değişince kısa sesler çalar.",
    volume: "Ses düzeyi",
    volumeHint:
      "Uygulama seslerinin ne kadar yüksek çalacağı. Kaydırıcıyı bırakınca örnek bir ses duyarsın. Sesler kapalıyken değiştirilemez.",
    language: "Dil",
    languageHint: "Menülerin ve yazıların dili. Seçtiğin anda değişir.",
    saveFailed: "Ayar kaydedilemedi. Tekrar dene.",
    tourTitle: "Tanıtım",
    tourDescription: "Uygulamanın nasıl kullanıldığını adım adım yeniden gösterir. Hiçbir ayarı değiştirmez.",
    tourAction: "Tanıtımı tekrar izle",
    repairTitle: "Ağı onar",
    repairDescription:
      "İnternet ayarlarını bu uygulamadan önceki haline döndürür; sistem geneli mod açıksa onu da kapatır ve Windows'a eklediği kuralları siler (Windows yönetici izni ister). Uygulamayı kapattıktan sonra internet açılmıyorsa kullan.",
    repairAction: "Ağı onar",
    repairDone: "Ağ ayarları onarıldı.",
    uninstallTitle: "Uygulamayı kaldır",
    uninstallDescription: "Yaptığı her değişikliği geri alır ve kendini bu bilgisayardan siler.",
    uninstallAction: "Uygulamayı kaldır",
    systemWide: {
      group: "Sistem geneli mod",
      title: "Masaüstü uygulamalarını da yönlendir",
      hint: "Açınca Windows'a bir ad çözümleme kuralı eklenir: yalnızca aşağıdaki listedeki adresler bu uygulamaya sorulur. Diğer bütün adresler ve uygulamalar eskisi gibi kendi DNS ayarınla çalışır, yavaşlamaz. Bağlıyken listedeki adresler uygulamadan geçer; bağlı değilken gerçek adreslerine gider.",
      description:
        "Discord gibi masaüstü uygulamaları da çalışır; Windows proxy ayarını dinlemeyen programlar dahil. Discord'un güncelleme denetimi de uygulama üzerinden geçirilir; bunun için Discord'un ayar dosyasına bir satır eklenir ve bağlantı kesilince ya da mod kapanınca geri alınır. Yalnızca eski TLS 1.2 bağlantısı kuran bazı masaüstü programları yine de açılmayabilir.",
      adminNote:
        "Açarken, kapatırken ve listeyi değiştirip uyguladığında Windows bir kez yönetici izni ister. Bilgisayarının DNS ayarına dokunmaz; yalnızca listedeki adresler için kural ekler, kapatınca siler. Mod açıkken uygulama kapalıysa listedeki adresler açılmaz.",
      enabling: "Windows'un izin penceresini onayla…",
      disabling: "Kurallar siliniyor, izin penceresini onayla…",
      applying: "Liste uygulanıyor, izin penceresini onayla…",
      onConnected: "Açık. Listedeki uygulamalar şu an bu uygulamadan geçiyor.",
      onIdle: "Açık. Bağlanınca listedeki uygulamalar da yönlendirilir.",
      onPending: "Açık. Listede henüz uygulanmamış değişiklik var.",
      dnsDown:
        "Açık, ama yerel DNS sunucusu başlatılamadı; listedeki adresler şu an açılmaz. Uygulamayı yeniden başlatmayı dene.",
      pendingTitle: "Değişiklikler henüz uygulanmadı",
      pendingBody:
        "Windows'taki kurallar hâlâ önceki listeye göre çalışıyor. Uygulayınca Windows bir kez yönetici izni ister.",
      missingBody:
        "Windows'taki kurallar bulunamadı (Windows ya da başka bir program silmiş olabilir). Yeniden eklemek için listeyi uygula; Windows bir kez yönetici izni ister.",
      applyAction: "Listeyi uygula",
      applied: "Liste uygulandı.",
      unsupported: "Sistem geneli mod yalnızca Windows'ta kullanılabilir.",
      appsTitle: "Yönlendirilecek uygulamalar",
      presets: {
        discord: { label: "Discord", hint: "discord.com, discord.gg, discordapp.com ve Discord'un diğer adresleri." },
        roblox: {
          label: "Roblox",
          hint: "roblox.com ve rbxcdn.com adresleri. Roblox web sitesi bu yolla açılır; masaüstü Roblox'un eski TLS 1.2 bağlantısı kuran bölümleri çalışmayabilir.",
        },
      },
      restartStuckDiscord: "Güncelleme ekranında takılan Discord'u yeniden başlat",
      restartStuckDiscordHint:
        "Discord güncelleme yolunu yalnızca açılırken okur. Uygulama bağlanmadan önce açıldıysa (örneğin oturum açar açmaz) güncelleme ekranında takılabilir; uygulama onu bir kez, odağı çalmadan yeniden başlatır. Açık olan Discord'a asla dokunulmaz.",
      customTitle: "Ek adresler",
      customHint:
        "Başka bir oyun ya da uygulama da engelliyse adresini ekle (ör. ornek-oyun.com). Alt adresleri de kapsar.",
      customLabel: "Eklenecek adres",
      customPlaceholder: "ornek-oyun.com",
      customAdd: "Ekle",
      customRemove: (domain: string) => `${domain} adresini kaldır`,
      customCount: (count: string, max: string) => `${count} / ${max} adres`,
      customAdded: (domain: string) => `${domain} eklendi.`,
      emptyList: "Listede hiç adres yok; hiçbir uygulama yönlendirilmez.",
      problems: {
        empty: "Bir adres yaz.",
        invalid: "Bu geçerli bir alan adı değil. Örnek: ornek-oyun.com",
        ip: "IP adresi değil, alan adı yaz (ör. ornek-oyun.com).",
        "single-label": "Tam adresi yaz (ör. ornek-oyun.com).",
        local: "Yerel ağ adresleri eklenemez.",
        "too-long": "Bu adres çok uzun.",
        duplicate: "Bu adres zaten listede.",
        preset: "Bu adres yukarıdaki hazır listelerden birinde zaten var.",
        full: "En fazla 100 ek adres eklenebilir.",
      } satisfies Record<DomainProblem | "duplicate" | "preset" | "full", string>,
    },
  },

  uninstall: {
    title: "Uygulama kaldırılsın mı?",
    intro: "Onaylarsan sırasıyla şunlar olur:",
    steps: [
      "Bağlantı kesilir ve ağ ayarların eski haline döner. Sistem geneli mod açıksa Windows'a eklenen kurallar da silinir (Windows bir kez yönetici izni ister).",
      "Windows ile başlatma kaydı silinir.",
      "Ayarların dahil tüm yerel veriler silinir.",
    ],
    finalInstalled: "Uygulama kapanır ve kaldırma programı çalışır.",
    finalPortable: "Uygulama kapanır. Taşınabilir sürümü kullandığın için .exe dosyasını sonra kendin silmelisin.",
    finalDev: "Uygulama kapanır (geliştirme sürümü, hiçbir şey kaldırılmaz).",
    irreversible: "Bu işlem geri alınamaz.",
    confirm: "Uygulamayı kaldır",
    cancel: "Vazgeç",
    working: "Kaldırılıyor…",
  },

  about: {
    heading: "Hakkında",
    version: (version: string) => `Sürüm ${version}`,
    distribution: {
      portable: "Taşınabilir",
      installed: "Kurulu",
      dev: "Geliştirme",
    },
    tagline: "Sürücüsüz, tek tıkla engel aşma. Yerel proxy, şifreli DNS ve paket bölme; hepsi kendi kodumuz.",
    privacyHeading: "Gizlilik",
    privacy: [
      "Hesap yok, telemetri yok. Hiçbir şey toplanmaz, hiçbir yere gönderilmez.",
      "Trafiğin doğrudan bilgisayarından sitelere gider. Arada Cinderhash sunucusu yok.",
      "Güncelleme denetimi yalnızca GitHub'a bağlanır, yalnızca yeni sürümü sorup indirmek için; senin hakkında hiçbir bilgi gönderilmez. Ayarlar'dan kapatabilirsin.",
      "Site adları yalnızca seçtiğin DNS sağlayıcısına şifreli olarak sorulur.",
      "Sistem geneli mod açıkken yalnızca listedeki adresler bu uygulamaya sorulur ve seçtiğin DNS sağlayıcısına şifreli gider. Diğer uygulamaların DNS sorgularına dokunulmaz. Sorulan adresler hiçbir yere yazılmaz.",
      "Bağlıyken Discord'un güncelleme denetimi bu bilgisayardaki küçük bir aktarıcıdan geçer; aktarıcı yalnızca Discord'un güncelleme sunucularına bağlanır.",
      "Bu bilgisayarda yalnızca ayarların saklanır. Gezinme verin kaydedilmez.",
      "Etkinlik kaydı sadece bellekte tutulur ve uygulama kapanınca silinir.",
    ],
    logHeading: "Etkinlik kaydı",
    logHint:
      "Uygulamanın bu oturumda yaptıklarının listesi. Bir şey ters giderse nedenini burada görürsün. Gezdiğin siteler yazılmaz.",
    logNote: "Yalnızca bu oturum. Uygulamayı kapatınca silinir.",
    logEmpty: "Henüz kayıt yok.",
    levelsLabel: "Kayıt türleri",
    replayTour: "Tanıtımı tekrar izle",
    builtBy: "Built by Cinderhash",
    builtByLabel: "Cinderhash GitHub sayfasını tarayıcıda aç",
    updates: {
      heading: "Güncellemeler",
      hint: "Uygulamanın yeni sürümleri yalnızca GitHub'daki sürüm sayfasından, HTTPS ile gelir; eski ya da deneme sürümü kurulmaz. İndirilen dosyanın SHA-512 özeti indirince ve kurmadan hemen önce yeniden denetlenir; tutmazsa kurulmaz. Dosyalar henüz imzalı değil: otomatik güncelleme, aynı sürümü GitHub'dan kendin indirmen kadar güvenilirdir.",
      idle: "Henüz denetlenmedi.",
      checking: "Denetleniyor…",
      upToDate: "Güncelsin, en son sürümü kullanıyorsun.",
      available: (version: string) => `Sürüm ${version} çıktı.`,
      availablePortable: (version: string) =>
        `Sürüm ${version} çıktı. Taşınabilir sürüm kendini güncelleyemez; yeni .exe'yi indirme sayfasından al.`,
      downloading: (version: string, percent: string) => `Sürüm ${version} indiriliyor… %${percent}`,
      ready: (version: string) => `Güncelleme hazır: sürüm ${version}. Yeniden başlatınca kurulur.`,
      devNote: "Geliştirme sürümünde güncelleme denetlenmez.",
      lastChecked: (time: string) => `Son denetim ${time}`,
      checkNow: "Şimdi denetle",
      checkNowHint:
        "GitHub'da daha yeni bir sürüm var mı diye hemen bakar (Otomatik güncelle kapalıyken de çalışır). Kurulu sürüm bulduğunu arka planda indirir.",
      restart: "Yeniden başlat ve kur",
      restartHint:
        "Bağlantıyı keser; ağ ayarlarını ve Discord'un ayarını uygulamadan çıkarken olduğu gibi geri alır, sonra güncellemeyi kurar ve yeni sürümü açar.",
      openRelease: "İndirme sayfasını aç",
      openReleaseHint: "GitHub'daki sürüm sayfasını tarayıcıda açar. Oradan yeni Portable .exe dosyasını indir.",
      openReleaseHintSetup:
        "GitHub'daki sürüm sayfasını tarayıcıda açar. Oradan yeni Setup .exe dosyasını indirip çalıştırarak elle güncelleyebilirsin.",
      errors: {
        CHECK_FAILED: "Güncelleme denetlenemedi. İnternet bağlantını kontrol edip sonra tekrar dene.",
        DOWNLOAD_FAILED:
          "Güncelleme indirilemedi ya da doğrulanamadı, bu yüzden kurulmadı. Sonraki denetimde yeniden denenir.",
        VERIFY_FAILED:
          "İndirilen güncelleme kurulmadan hemen önceki SHA-512 denetiminden geçemedi, bu yüzden kurulmadı. Sonraki denetimde yeniden indirilir.",
        INSTALL_FAILED: "Güncelleme kurulamadı. Uygulamayı yeniden açıp tekrar dene.",
      } satisfies Record<UpdateErrorCode, string>,
    },
    contact: {
      heading: "İletişim ve destek",
      body: "Soru, öneri ya da hata bildirimi için Discord'dan yaz:",
      copy: "Kopyala",
      copyHint:
        "Discord kullanıcı adını (cinderhash) panoya kopyalar. Discord'da Arkadaş Ekle alanına yapıştırabilirsin.",
      copied: "Kopyalandı.",
      copyFailed: "Kopyalanamadı; adı elle seçip kopyala.",
    },
  },

  levels: {
    info: "Bilgi",
    success: "Başarılı",
    warn: "Uyarı",
    error: "Hata",
  },

  levelHints: {
    info: "Olağan bir adım. Bir şey yapman gerekmez.",
    success: "Bir işlem başarıyla tamamlandı.",
    warn: "Dikkat edilecek ama uygulamayı durdurmayan bir durum.",
    error: "Bir şey başarısız oldu. Satırda nedeni yazar.",
  },

  tour: {
    stepOf: (current: string, total: string) => `Adım ${current} / ${total}`,
    back: "Geri",
    next: "İleri",
    skip: "Atla",
    finish: "Bitir",
    steps: {
      welcome: {
        title: "Cinderhash Network'e hoş geldin",
        body: "Bu uygulama, Discord'a ve engellenen sitelere tek dokunuşla ulaşmanı sağlar. Hesap yok, takip yok; bu bilgisayarda ayarların dışında hiçbir şey saklanmaz.",
      },
      core: {
        title: "Bağlanma düğmesi",
        body: "Bağlanmak için ortadaki kora dokun, kesmek için yeniden dokun. Sönük kor bağlı değil, kızaran ateş bağlanıyor, yeşil halka bağlı, kırmızı kıvılcım ise bir sorun var demektir.",
      },
      profile: {
        title: "Profil",
        body: "Profil, engeli aşmak için kullanılan yöntemdir. Otomatik'te bırak; ağında hangisi çalışıyorsa uygulama onu kendisi bulur.",
      },
      discord: {
        title: "Discord",
        body: "Bağlandıktan sonra bu düğme masaüstü Discord'u yeniden açar. Discord \"Update failed\" ekranında kalırsa Ayarlar'daki sistem geneli modu aç ya da tarayıcıda discord.com/app adresini kullan.",
      },
      diagnostics: {
        title: "Bağlantı testi",
        body: "Test ekranı bilinen siteleri hem normal bağlantınla hem de uygulamayla dener. Neyin engelli olduğunu ve uygulamanın neyi açtığını burada görürsün.",
      },
      handsFree: {
        title: "Hiç uğraşmadan",
        body: '"Açılınca otomatik bağlan" ile "Windows ile başlat"ı birlikte açarsan, bilgisayar açıldığında uygulama kendiliğinden başlar ve bağlanır.',
      },
      systemWide: {
        title: "Sistem geneli mod",
        body: "Masaüstü Discord açılmıyorsa bunu aç. Windows bir kez yönetici izni ister ve yalnızca listedeki adresler için bir kural eklenir; diğer her şey eskisi gibi çalışır. Discord'un güncelleme denetimi de uygulamadan geçer. Kapatınca kural silinir.",
      },
      troubleshooting: {
        title: "Bir sorun olursa",
        body: 'İnternet bir gün tuhaf davranırsa "Ağı onar"a bas; ağ ayarların eski haline döner. "Uygulamayı kaldır" yaptığı her değişikliği geri alır ve kendini siler.',
      },
      closing: {
        title: "Hazırsın",
        body: "Pencereyi kapatınca uygulama saatin yanındaki küçük simgede çalışmaya devam eder; simgeye tıklayınca geri gelir. Bu tanıtımı buradaki ? düğmesinden, Ayarlar'dan ya da Hakkında'dan yeniden izleyebilirsin.",
        bodyNoTray:
          "Pencereyi kapatınca uygulama tamamen kapanır ve bağlantı kesilir. Bu tanıtımı buradaki ? düğmesinden, Ayarlar'dan ya da Hakkında'dan yeniden izleyebilirsin.",
      },
    },
  },

  errors: {
    PORT_UNAVAILABLE:
      "Gereken yerel bağlantı noktası başka bir program tarafından kullanılıyor. Açık VPN veya proxy uygulamalarını kapatıp tekrar dene.",
    SYSTEM_PROXY_FAILED:
      'Windows proxy ayarı değiştirilemedi. Tekrar dene; olmazsa Ayarlar\'daki "Ağı onar" düğmesini kullan.',
    NO_WORKING_PROFILE: "Bu ağda işe yarayan bir yöntem bulunamadı. Başka bir profil seçip tekrar deneyebilirsin.",
    NO_INTERNET: "İnternet bağlantın yok gibi görünüyor. Bağlantını kontrol edip tekrar dene.",
    UNKNOWN: "Beklenmeyen bir sorun oluştu. Tekrar dene.",
    ELEVATION_DECLINED:
      'Windows yönetici izni verilmedi, hiçbir şey değişmedi. Tekrar denediğinde açılan pencerede "Evet"e bas.',
    DNS_PORT_UNAVAILABLE:
      "Yerel DNS bağlantı noktası (53) başka bir program tarafından kullanılıyor (ör. başka bir DNS aracı, VPN ya da Docker). Onu kapatıp tekrar dene; Windows'ta hiçbir şey değiştirilmedi.",
    FORWARDER_PORT_UNAVAILABLE:
      "Gereken yerel bağlantı noktası (443) başka bir program tarafından kullanılıyor. Onu kapatıp tekrar dene; Windows'ta hiçbir şey değiştirilmedi.",
    SYSTEM_DNS_FAILED:
      'Windows ad çözümleme kuralları eklenemedi ya da silinemedi. Tekrar dene; olmazsa Ayarlar\'daki "Ağı onar" düğmesini kullan. İş ya da okul bilgisayarlarında grup ilkesi buna izin vermeyebilir.',
    UNSUPPORTED: "Bu özellik yalnızca Windows'ta çalışır.",
    UPDATE_RELAY_UNAVAILABLE:
      "Discord'un güncelleme denetimi uygulamaya yönlendirilemedi (yerel aktarıcı çalışmıyor ya da Discord'un ayar dosyası yazılamadı). Bağlantıyı kesip yeniden bağlan, sonra tekrar dene.",
  } satisfies Record<EngineErrorCode | SystemWideErrorCode, string>,

  errorTitles: {
    PORT_UNAVAILABLE: "Port kullanımda",
    SYSTEM_PROXY_FAILED: "Proxy ayarlanamadı",
    NO_WORKING_PROFILE: "Çalışan yöntem yok",
    NO_INTERNET: "İnternet yok",
    UNKNOWN: "Bilinmeyen hata",
    ELEVATION_DECLINED: "İzin verilmedi",
    DNS_PORT_UNAVAILABLE: "DNS portu kullanımda",
    FORWARDER_PORT_UNAVAILABLE: "Port 443 kullanımda",
    SYSTEM_DNS_FAILED: "Kural eklenemedi",
    UNSUPPORTED: "Desteklenmiyor",
    UPDATE_RELAY_UNAVAILABLE: "Güncelleme aktarıcısı yok",
  } satisfies Record<EngineErrorCode | SystemWideErrorCode, string>,

  common: {
    actionFailed: "İşlem tamamlanamadı. Tekrar dene.",
    errorCode: (code: string) => `Hata kodu: ${code}`,
    fatal: "Uygulama düzgün başlatılamadı. Kapatıp yeniden açmayı dene.",
    moreAbout: (thing: string) => `${thing} hakkında bilgi`,
  },

  logs: {
    ENGINE_STARTING: () => "Motor başlatılıyor",
    PROFILE_PROBING: (detail: string) => `Profil deneniyor: ${detail}`,
    PROFILE_SELECTED: (detail: string) => `Profil seçildi: ${detail}`,
    PROXY_LISTENING: (detail: string) => `Yerel proxy hazır (port ${detail})`,
    SYSTEM_PROXY_SET: () => "Windows proxy ayarı etkinleştirildi",
    SYSTEM_PROXY_RESTORED: () => "Windows proxy ayarı eski haline döndü",
    ENGINE_STOPPED: () => "Bağlantı kapatıldı",
    ENGINE_ERROR: (detail: string) => `Hata: ${detail}`,
    STALE_STATE_RECOVERED: (detail: string): string =>
      detail === "system-wide"
        ? "Önceki oturumdan kalan Windows kuralları bulundu; sistem geneli mod açık olarak sürüyor"
        : "Önceki oturumdan kalan ağ ayarı temizlendi",
    DNS_FALLBACK: () => "Şifreli DNS yanıt vermedi, yedek sağlayıcıya geçildi",
    DISCORD_RELAUNCHED: () => "Discord yeniden başlatıldı",
    DISCORD_NOT_FOUND: () => "Discord bulunamadı",
    DIAGNOSTICS_DONE: () => "Bağlantı testi tamamlandı",
    SETTINGS_SAVED: () => "Ayarlar kaydedildi",
    NETWORK_REPAIRED: () => "Ağ ayarları onarıldı",
    DNS_SERVER_LISTENING: (detail: string) => `Yerel DNS sunucusu hazır (${detail})`,
    FORWARDER_LISTENING: (detail: string) => `Uygulama yönlendiricisi hazır (${detail})`,
    NAME_RULES_SET: (detail: string) => `Windows'a ad çözümleme kuralları eklendi (${detail} adres)`,
    NAME_RULES_REMOVED: () => "Windows'taki ad çözümleme kuralları silindi",
    NAME_RULES_MISSING: () => "Sistem geneli mod açık ama Windows'taki kurallar bulunamadı; listeyi yeniden uygula",
    ELEVATION_DECLINED: () => "Yönetici izni verilmedi; Windows'ta hiçbir şey değişmedi",
    UPDATE_RELAY_LISTENING: (detail: string) => `Discord güncelleme aktarıcısı hazır (${detail})`,
    DISCORD_UPDATER_ROUTED: (detail: string) =>
      `Discord'un güncelleme denetimi uygulamaya yönlendirildi (${detail} kurulum)`,
    DISCORD_UPDATER_RESTORED: () => "Discord'un güncelleme ayarı eski haline döndü",
    DISCORD_RESTARTED_FOR_UPDATE: () => "Discord güncelleme ekranında takılmıştı, yeniden başlatıldı",
    FIRST_FLIGHT_FALLBACK: (detail: string) =>
      detail === "passthrough"
        ? "Bir site hiçbir atlatma yöntemini kabul etmedi; bağlantıları birkaç dakika değiştirilmeden gidiyor"
        : `Bir site etkin profili kabul etmedi; bağlantıları bir süre ${detail} profiliyle gidiyor`,
    APP_UPDATE_AVAILABLE: (detail: string) => `Yeni sürüm bulundu: ${detail}`,
    APP_UPDATE_READY: (detail: string) => `Güncelleme indirildi ve doğrulandı: ${detail}`,
    APP_UPDATE_FAILED: (detail: string): string =>
      detail === "CHECK_FAILED"
        ? "Güncelleme denetlenemedi"
        : detail === "DOWNLOAD_FAILED"
          ? "Güncelleme indirilemedi ya da doğrulanamadı"
          : detail === "VERIFY_FAILED"
            ? "İndirilen güncelleme son denetimden geçemedi; kurulmadı"
            : "Güncelleme kurulamadı",
  } satisfies Record<LogCode, (detail: string) => string>,

  units: {
    bytes: ["B", "KB", "MB", "GB", "TB"],
    perSecond: "/sn",
  },
};

export type Messages = typeof tr;
