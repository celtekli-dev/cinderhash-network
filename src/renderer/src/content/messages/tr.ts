import type { EngineErrorCode, LogCode } from "@shared/ipc";

/**
 * Turkish UI copy (default language). The shape of this object is the
 * source of truth for `Messages`; every other language must match it.
 */
export const tr = {
  locale: "tr-TR",
  appName: "Cinderhash Network",

  titleBar: {
    minimize: "Küçült",
    close: "Kapat",
    closeToTray: "Tepsiye gizle",
  },

  nav: {
    label: "Ana menü",
    home: "Bağlantı",
    diagnostics: "Test",
    settings: "Ayarlar",
    about: "Hakkında",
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
  },

  profile: {
    label: "Profil",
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
      "Discord'u kapatıp bu uygulama üzerinden yeniden açar. Masaüstü Discord 'Update failed' ekranında kalırsa tarayıcıdan discord.com/app adresini kullanın; orada çalışır. Sesli kanallar (UDP) her zaman çalışmayabilir.",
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
    columnApp: "Uygulamayla",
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
    groupHelp: "Sorun giderme",
    dnsLabel: "Şifreli DNS sağlayıcısı",
    dnsDescription: "Site adları bu sağlayıcıya şifreli olarak sorulur; ağındaki kimse göremez.",
    dnsWhileConnected: "Bağlıyken yaptığın değişiklik, yeniden bağlandığında geçerli olur.",
    dns: {
      cloudflare: { name: "Cloudflare", note: "Hızlı, çoğu kişi için en iyisi" },
      google: { name: "Google", note: "Hızlı ve kararlı" },
      quad9: { name: "Quad9", note: "Zararlı siteleri engeller" },
      adguard: { name: "AdGuard", note: "Reklam ve izleyicileri engeller" },
    },
    autoConnect: "Açılınca otomatik bağlan",
    autoConnectHint: "Uygulama başlar başlamaz bağlanır.",
    launchAtStartup: "Windows ile başlat",
    launchAtStartupHint: "Bilgisayar açılınca tepside sessizce başlar.",
    minimizeToTray: "Kapatınca tepsiye gizle",
    minimizeToTrayHint: "Pencereyi kapattığında uygulama saatin yanında çalışmaya devam eder.",
    sound: "Sesler",
    soundHint: "Bağlanırken ve bağlantı değişince kısa sesler çalar.",
    volume: "Ses düzeyi",
    language: "Dil",
    saveFailed: "Ayar kaydedilemedi. Tekrar dene.",
    repairTitle: "Ağı onar",
    repairDescription:
      "İnternet ayarlarını bu uygulamadan önceki haline döndürür. Uygulamayı kapattıktan sonra internet açılmıyorsa kullan.",
    repairAction: "Ağı onar",
    repairDone: "Ağ ayarları onarıldı.",
    uninstallTitle: "Uygulamayı kaldır",
    uninstallDescription: "Yaptığı her değişikliği geri alır ve kendini bu bilgisayardan siler.",
    uninstallAction: "Uygulamayı kaldır",
  },

  uninstall: {
    title: "Uygulama kaldırılsın mı?",
    intro: "Onaylarsan sırasıyla şunlar olur:",
    steps: [
      "Bağlantı kesilir ve ağ ayarların eski haline döner.",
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
      "Site adları yalnızca seçtiğin DNS sağlayıcısına şifreli olarak sorulur.",
      "Bu bilgisayarda yalnızca ayarların saklanır. Gezinme verin kaydedilmez.",
      "Etkinlik kaydı sadece bellekte tutulur ve uygulama kapanınca silinir.",
    ],
    logHeading: "Etkinlik kaydı",
    logNote: "Yalnızca bu oturum. Uygulamayı kapatınca silinir.",
    logEmpty: "Henüz kayıt yok.",
    builtBy: "Built by Cinderhash",
    builtByLabel: "Cinderhash GitHub sayfasını tarayıcıda aç",
  },

  levels: {
    info: "Bilgi",
    success: "Başarılı",
    warn: "Uyarı",
    error: "Hata",
  },

  errors: {
    PORT_UNAVAILABLE:
      "Gereken yerel bağlantı noktası başka bir program tarafından kullanılıyor. Açık VPN veya proxy uygulamalarını kapatıp tekrar dene.",
    SYSTEM_PROXY_FAILED:
      'Windows proxy ayarı değiştirilemedi. Tekrar dene; olmazsa Ayarlar\'daki "Ağı onar" düğmesini kullan.',
    NO_WORKING_PROFILE: "Bu ağda işe yarayan bir yöntem bulunamadı. Başka bir profil seçip tekrar deneyebilirsin.",
    NO_INTERNET: "İnternet bağlantın yok gibi görünüyor. Bağlantını kontrol edip tekrar dene.",
    UNKNOWN: "Beklenmeyen bir sorun oluştu. Tekrar dene.",
  } satisfies Record<EngineErrorCode, string>,

  errorTitles: {
    PORT_UNAVAILABLE: "Port kullanımda",
    SYSTEM_PROXY_FAILED: "Proxy ayarlanamadı",
    NO_WORKING_PROFILE: "Çalışan yöntem yok",
    NO_INTERNET: "İnternet yok",
    UNKNOWN: "Bilinmeyen hata",
  } satisfies Record<EngineErrorCode, string>,

  common: {
    actionFailed: "İşlem tamamlanamadı. Tekrar dene.",
    errorCode: (code: string) => `Hata kodu: ${code}`,
    fatal: "Uygulama düzgün başlatılamadı. Kapatıp yeniden açmayı dene.",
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
    STALE_STATE_RECOVERED: () => "Önceki oturumdan kalan ağ ayarı temizlendi",
    DNS_FALLBACK: () => "Şifreli DNS yanıt vermedi, yedek sağlayıcıya geçildi",
    DISCORD_RELAUNCHED: () => "Discord yeniden başlatıldı",
    DISCORD_NOT_FOUND: () => "Discord bulunamadı",
    DIAGNOSTICS_DONE: () => "Bağlantı testi tamamlandı",
    SETTINGS_SAVED: () => "Ayarlar kaydedildi",
    NETWORK_REPAIRED: () => "Ağ ayarları onarıldı",
  } satisfies Record<LogCode, (detail: string) => string>,

  units: {
    bytes: ["B", "KB", "MB", "GB", "TB"],
    perSecond: "/sn",
  },
};

export type Messages = typeof tr;
