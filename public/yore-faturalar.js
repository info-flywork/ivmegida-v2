const YORE_SESSION_KEY = "ivmegida_yore_faturalar";
/** Kart XML özeti (irsaliye/şube) — sayfa değişince yeniden Mikro XML çekilmesin. */
const YORE_XML_OZET_SESSION_KEY = "ivmegida_yore_xml_kart_ozet";
/** Günlük stok senkronunun bugün denendiği (YYYY-MM-DD). */
const STOK_GUNLUK_DENENDI_KEY = "ivmegida_stok_gunluk_denendi";
/** Önbellek doğrulama — konsolda görünmeli; yoksa eski JS çalışıyordur. */
const YORE_FATURALAR_JS_SURUM = "2026-10-30-kabul-sirasi-ekran";
if (typeof console !== "undefined") {
  console.info(`[ivmegida] yore-faturalar.js (${YORE_FATURALAR_JS_SURUM})`);
}
const API_PORT = "3000";
/** Aynı anda kaç fatura kartı için e-Belge XML isteği */
const XML_KART_ONYUKLEME_PARALEL = 4;
/** İki irsaliye API çağrısı arası (ms) */
const IRSALIYE_SYNC_SATIR_BEKLEME_MS = 400;
/** Mikro sth_miktar ile fatura miktarı eşit sayılır (IrsaliyeDuzelt atlanır). */
const IRSALIYE_MIKTAR_TOLERANS = 0.02;
/** Mikro sth_birimfiyat ile fatura birim fiyatı eşit sayılır (fiyat düzeltmesi atlanır). */
const IRSALIYE_FIYAT_TOLERANS = 0.005;
/**
 * Mikro sth_tutar ile fatura LineExtensionAmount eşit sayılır.
 * 0.01 çok gevşek kaldığında satırlar güncellenmeden geçip toplamda 1 kuruş
 * sapma bırakabiliyor; bu yüzden daha sıkı tutulur.
 */
const IRSALIYE_TUTAR_TOLERANS = 0.001;
/**
 * KDV dahil fatura üst toplamı (Not / LegalMonetary) ile satır satır yuvarlanmış
 * tahmin toplamı arasındaki fark bu eşiğin (TL) altındaysa ilk kalemin
 * sth_tutar’ına yedirilir; üstündeyse yedirme yapılmaz (gerçek uyuşmazlık
 * maskelenmesin).
 */
const TUTAR_KONTROL_ESIGI = 1.0;
/**
 * Rapor / özet / Excel’de gizlenecek kuruş sapması (TL).
 * Arka plandaki IrsaliyeDuzelt yine çalışır; yalnızca kullanıcı raporu etkilenmez.
 */
const RAPOR_KURUS_GIZLE_ESIGI = 0.05;

function raporSayiAbsFark(a, b) {
  if (a == null || b == null || a === "" || b === "" || a === "—") return null;
  const n1 = Number(String(a).replace(",", "."));
  const n2 = Number(String(b).replace(",", "."));
  if (!Number.isFinite(n1) || !Number.isFinite(n2)) return null;
  return Math.abs(n1 - n2);
}

function raporStokAyniMi(eski, yeni) {
  const a = String(eski ?? "").trim();
  const b = String(yeni ?? "").trim();
  if (!a || !b || a === "—" || b === "—") return true;
  return a.toLocaleLowerCase("tr-TR") === b.toLocaleLowerCase("tr-TR");
}

/**
 * Yalnızca kuruş/yuvarlama farkı mı? Stok veya miktar değiştiyse false.
 * @param {Record<string, unknown>} p
 */
function raporKurusGuncellemesiGizlensinMi(p) {
  if (!p || typeof p !== "object") return false;
  const stokEski = p.stokEski ?? p.mikroStokKodu;
  const stokYeni = p.stokYeni ?? p.stokKodu;
  if (!raporStokAyniMi(stokEski, stokYeni)) return false;
  const mikF = raporSayiAbsFark(
    p.miktarEski ?? p.mikroMiktar,
    p.miktarYeni ?? p.miktar,
  );
  if (mikF != null && mikF > IRSALIYE_MIKTAR_TOLERANS) return false;
  const tutarF = raporSayiAbsFark(
    p.tutarEski ?? p.mikroTutar,
    p.tutarYeni ?? p.faturaTutarHaric,
  );
  const bfF = raporSayiAbsFark(
    p.birimFiyatEski ?? p.mikroBirimFiyat,
    p.birimFiyatYeni ?? p.faturaBirimFiyat,
  );
  const vgF = raporSayiAbsFark(
    p.vergiEski ?? p.mikroVergi,
    p.vergiYeni ?? p.faturaVergi,
  );
  const paraFarkVar =
    (tutarF != null && tutarF > 0) ||
    (bfF != null && bfF > 0) ||
    (vgF != null && vgF > 0);
  if (!paraFarkVar) return false;
  return (
    (tutarF == null || tutarF <= RAPOR_KURUS_GIZLE_ESIGI) &&
    (bfF == null || bfF <= RAPOR_KURUS_GIZLE_ESIGI) &&
    (vgF == null || vgF <= RAPOR_KURUS_GIZLE_ESIGI)
  );
}

/**
 * `false` (önerilen): Önce GelenFaturalarKabulV2, sonra İrsaliyeden/AlımSatım — eski çalışan akış.
 * `true`: GİB kabul atlanır (yalnızca evrak testi); bazı kurulumlarda İrsaliyeden hata artabilir.
 */
/** Sunucu `/api/yore-mikro-ayar` ile güncellenir; dosyada false kalsın. */
let GELEN_FATURA_MIKRO_KABUL_ATLA = false;
/** İrsaliyeden fatura — kapayan cari (AlımSatım ile aynı). */
const MIKRO_KAPAYAN_CARI_KOD = "320.01.001";

/** @type {Record<string, string>} */
let MIKRO_STOK_MUH_ENTEGRASYON = {
  sto_muhgrup_kodu: "T",
  sto_muh_kod: "153.01.#HVO#",
  sto_muh_Iade_kod: "153.01.#HVO#",
  sto_muh_sat_muh_kod: "600.01.#HVO#",
  sto_muh_satIadmuhkod: "610.01.#HVO#",
  sto_muh_sat_isk_kod: "611",
  sto_muh_aIiskmuhkod: "153.01.#HVO#",
  sto_muh_satmalmuhkod: "621",
  sto_yurtdisi_satmuhk: "601",
  sto_ilavemasmuhkod: "153.01.#HVO#",
  sto_yatirimtesmuhkod: "258",
  sto_satfiyfarksmuhkod: "602.01.002",
  sto_depsatmuhkod: "600",
  sto_bagortsatmuhkod: "600",
};

/** @type {string[]} */
let mikroMuhUyarilar = [];

/** KDV % → Mikro vergi tablosu pointer (sto_perakende_vergi). */
const MIKRO_KDV_VERGI_PNTR_VARSAYILAN = Object.freeze({
  1: 1,
  10: 2,
  18: 3,
  20: 4,
});

/** @type {Record<number, number>} */
let mikroKdvVergiPntrHaritasi = { ...MIKRO_KDV_VERGI_PNTR_VARSAYILAN };

async function yoreMikroAyarSunucudanYukle() {
  try {
    const r = await fetch(`${apiBaseUrl()}/api/yore-mikro-ayar`);
    const j = await r.json().catch(() => ({}));
    GELEN_FATURA_MIKRO_KABUL_ATLA = j.gelenKabulAtla === true;
    if (j.stokMuhEntegrasyon && typeof j.stokMuhEntegrasyon === "object") {
      Object.assign(MIKRO_STOK_MUH_ENTEGRASYON, j.stokMuhEntegrasyon);
    }
    if (
      j.kdvYuzdeVergiPntrHaritasi &&
      typeof j.kdvYuzdeVergiPntrHaritasi === "object"
    ) {
      mikroKdvVergiPntrHaritasi = {
        ...MIKRO_KDV_VERGI_PNTR_VARSAYILAN,
        .../** @type {Record<number, number>} */ (j.kdvYuzdeVergiPntrHaritasi),
      };
    }
    mikroMuhUyarilar = Array.isArray(j.uyarilar)
      ? /** @type {string[]} */ (j.uyarilar)
      : [];
    if (GELEN_FATURA_MIKRO_KABUL_ATLA) {
      console.warn(
        "[ivmegida] GİB kabul ATLANIYOR (.env ATLA_GELEN_FATURALAR_KABUL=1). Tam akış için 0 yapın.",
      );
    }
    if (j.kdvYaprakHaritasi) {
      try {
        globalThis.__IVMEGIDA_KDV_YAPRAK = j.kdvYaprakHaritasi;
      } catch (_e) { }
    }
  } catch (e) {
    console.warn("[ivmegida] yore-mikro-ayar yüklenemedi:", e);
  }
}

/** @param {unknown} kdvYuzde */
function mikroKdvYuzdedenVergiPntr(kdvYuzde) {
  const n = Number(kdvYuzde);
  const k = Number.isFinite(n) && n >= 0 ? Math.round(n) : 1;
  const kk = k === 0 ? 1 : k;
  if (mikroKdvVergiPntrHaritasi[kk] != null) {
    return Math.round(mikroKdvVergiPntrHaritasi[kk]);
  }
  if (kk === 1) return 1;
  if (kk === 10) return 2;
  if (kk === 20) return 4;
  return 1;
}
/** Stok kartları sayfa boyutu; tampon bu kadarlık parçalarla çekilir, son sayfa boyuttan az kayıt dönünce durur. */
const STOK_LISTESI_TAMPON_SIZE = "500";
/** Yanlış Index davranışında sonsuz döngüye karşı üst sınır */
const STOK_LISTESI_TAMPON_MAX_TUR = 500;
/**
 * Mikro bazı kurulumlarda Index’i satır offset’i yerine sayfa numarası (0,1,2…) kullanır.
 * `localStorage.setItem("ivmegida_stok_index_sayfa","1")` → sayfa modu; sil veya "0" → offset modu.
 */
const STOK_LISTESI_INDEX_LS_ANAHTAR = "ivmegida_stok_index_sayfa";
/** İvme sohbet: bağlamda fatura başına en çok kaç kalem satırı */
const ASISTAN_BAGLAM_MAX_KALEM_SATIR = 72;
/** İvme sohbet: bağlamda en çok kaç fatura */
const ASISTAN_BAGLAM_MAX_FATURA = 65;
/** İvme sohbet: stok kartı örnek (tek istekte bağlama giden) üst sınırı */
const ASISTAN_STOK_ORNEK_KART = 36;
/** İvme sohbet: iki tampon arası değişiklik örnekleri üst sınırı */
const ASISTAN_STOK_DEGISIKLIK_ORNEK_MAX = 60;
/** Mikro stok tamponu — önceki / şimdiki karşılaştırma (localStorage) */
const STOK_SNAPSHOT_LS_ANAHTAR = "ivmegida_stok_snapshot_chain";

const grid = document.getElementById("fatura-grid");
const gridCokluIrsaliye = document.getElementById("fatura-grid-coklu-irsaliye");
const gridCokluIrsaliyeWrap = document.getElementById(
  "fatura-grid-coklu-irsaliye-wrap",
);
const gridCokluIrsaliyeSayac = document.getElementById(
  "fatura-grid-coklu-irsaliye-sayac",
);
const gridIrsaliyesiz = document.getElementById("fatura-grid-irsaliyesiz");
const gridIrsaliyesizWrap = document.getElementById(
  "fatura-grid-irsaliyesiz-wrap",
);
const gridIrsaliyesizSayac = document.getElementById(
  "fatura-grid-irsaliyesiz-sayac",
);

/** Ana grid + çoklu irsaliye + irsaliyesiz kart konteynerleri */
function tumFaturaGridKonteynerleri() {
  return [grid, gridCokluIrsaliye, gridIrsaliyesiz].filter(Boolean);
}
const emptyState = document.getElementById("empty-state");
const emptyMsg = document.getElementById("empty-msg");
const metaFiltre = document.getElementById("meta-filtre");
const sayacMetin = document.getElementById("sayac-metin");
const heroUnvan = document.getElementById("hero-unvan");
const bannerToplamTutar = document.getElementById("banner-toplam-tutar");
const bannerSonTarih = document.getElementById("banner-son-tarih");
const LISTE_YENILE_BTN_HTML =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.3" /><path d="M21 3v6h-6" /></svg> Listeyi güncelle';
const tarihIlk = document.getElementById("tarih-ilk");
const tarihSon = document.getElementById("tarih-son");
const listeYenileBtn = document.getElementById("liste-yenile-btn");
const filtreArama = document.getElementById("filtre-arama");
const filtreSube = document.getElementById("filtre-sube");
const filtreTemizle = document.getElementById("filtre-temizle");
const filtreBos = document.getElementById("filtre-bos");
const filtrePanel = document.getElementById("filtre-panel");

const pdfModal = document.getElementById("pdf-modal");
const pdfBackdrop = document.getElementById("pdf-modal-backdrop");
const pdfKapat = document.getElementById("pdf-modal-kapat");
const pdfYukleniyor = document.getElementById("pdf-yukleniyor");
const pdfCerceve = document.getElementById("pdf-cerceve");

const xmlModal = document.getElementById("xml-modal");
const xmlBackdrop = document.getElementById("xml-modal-backdrop");
const xmlKapat = document.getElementById("xml-modal-kapat");
const xmlYukleniyor = document.getElementById("xml-yukleniyor");
const kalemPanel = document.getElementById("kalem-panel");
const kalemOzet = document.getElementById("kalem-ozet");
const xmlEbelgeKimlikOzet = document.getElementById("xml-ebelge-kimlik-ozet");
const irsaliyeSatir = document.getElementById("irsaliye-satir");
const subeSatir = document.getElementById("sube-satir");
const kalemTbody = document.getElementById("kalem-tbody");

const analizPanel = document.getElementById("analiz-panel");
const analizDurum = document.getElementById("analiz-durum");
const analizDurumSoz = document.getElementById("analiz-durum-soz");
const analizIlerleme = document.getElementById("analiz-ilerleme");
const analizIcerik = document.getElementById("analiz-icerik");

const cariModal = document.getElementById("cari-modal");
const cariBackdrop = document.getElementById("cari-modal-backdrop");
const cariKapat = document.getElementById("cari-modal-kapat");
const cariArama = document.getElementById("cari-modal-arama");
const cariYenile = document.getElementById("cari-modal-yenile");
const cariDahaFazla = document.getElementById("cari-modal-daha-fazla");
const cariDurum = document.getElementById("cari-modal-durum");
const cariYukleniyor = document.getElementById("cari-yukleniyor");
const cariTbody = document.getElementById("cari-modal-tbody");

const stokListeAcBtn = document.getElementById("stok-listesi-ac-btn");
const stokModal = document.getElementById("stok-modal");
const stokBackdrop = document.getElementById("stok-modal-backdrop");
const stokKapat = document.getElementById("stok-modal-kapat");
const stokArama = document.getElementById("stok-modal-arama");
const stokYenile = document.getElementById("stok-modal-yenile");
const stokDurum = document.getElementById("stok-modal-durum");
const stokYukleniyor = document.getElementById("stok-modal-yukleniyor");
const stokTbody = document.getElementById("stok-modal-tbody");

const stokKaydetOnayModal = document.getElementById("stok-kaydet-onay-modal");
const stokKaydetOnayBackdrop = document.getElementById(
  "stok-kaydet-onay-backdrop",
);
const stokKaydetOnayKapat = document.getElementById("stok-kaydet-onay-kapat");
const stokKaydetOnayIptal = document.getElementById("stok-kaydet-onay-iptal");
const stokKaydetOnayOnayla = document.getElementById("stok-kaydet-onay-onayla");
const stokKaydetOnayBaglam = document.getElementById("stok-kaydet-onay-baglam");
const stokKaydetOnayMuh = document.getElementById("stok-kaydet-onay-muh");
const stokKaydetOnayInpKod = document.getElementById("stok-kaydet-onay-sto_kod");
const stokKaydetOnayInpIsim = document.getElementById(
  "stok-kaydet-onay-sto_isim",
);
const stokKaydetOnayInpBirim = document.getElementById(
  "stok-kaydet-onay-sto_birim1_ad",
);
const stokKaydetOnayInpAnagrup = document.getElementById(
  "stok-kaydet-onay-sto_anagrup_kod",
);
const stokKaydetOnayInpBar = document.getElementById("stok-kaydet-onay-bar_kodu");
const stokKaydetOnayInpFiyat = document.getElementById(
  "stok-kaydet-onay-sfiyat_fiyati",
);
const stokKaydetOnayInpPerVergi = document.getElementById(
  "stok-kaydet-onay-sto_perakende_vergi",
);
const stokKaydetOnayInpTopVergi = document.getElementById(
  "stok-kaydet-onay-sto_toptan_vergi",
);

const irsaliyeKaydetOnayModal = document.getElementById(
  "irsaliye-kaydet-onay-modal",
);
const irsaliyeKaydetOnayBackdrop = document.getElementById(
  "irsaliye-kaydet-onay-backdrop",
);
const irsaliyeKaydetOnayKapat = document.getElementById(
  "irsaliye-kaydet-onay-kapat",
);
const irsaliyeKaydetOnayIptal = document.getElementById(
  "irsaliye-kaydet-onay-iptal",
);
const irsaliyeKaydetOnayOnayla = document.getElementById(
  "irsaliye-kaydet-onay-onayla",
);
const irsaliyeKaydetOnayBaglam = document.getElementById(
  "irsaliye-kaydet-onay-baglam",
);
const irsaliyeKaydetOnayInpNo = document.getElementById(
  "irsaliye-kaydet-onay-no",
);
const irsaliyeKaydetOnayInpCari = document.getElementById(
  "irsaliye-kaydet-onay-cari",
);
const irsaliyeKaydetOnayInpGirisDepo = document.getElementById(
  "irsaliye-kaydet-onay-giris-depo",
);
const irsaliyeKaydetOnayInpCikisDepo = document.getElementById(
  "irsaliye-kaydet-onay-cikis-depo",
);
const irsaliyeKaydetOnayInpEvraktip = document.getElementById(
  "irsaliye-kaydet-onay-evraktip",
);
const irsaliyeKaydetOnayInpTip = document.getElementById(
  "irsaliye-kaydet-onay-tip",
);
const irsaliyeKaydetOnayInpIade = document.getElementById(
  "irsaliye-kaydet-onay-iade",
);
const irsaliyeKaydetOnayInpCins = document.getElementById(
  "irsaliye-kaydet-onay-cins",
);
const irsaliyeKaydetOnayInpSiparis = document.getElementById(
  "irsaliye-kaydet-onay-siparis",
);
const irsaliyeKaydetOnayTbody = document.getElementById(
  "irsaliye-kaydet-onay-tbody",
);

/** Mağaza no → depo etiketi (Mikro şube/depo; sth_giris_depo_no) */
const IRSALIYE_GIRIS_DEPO_SECENEKLERI = Object.freeze([
  { no: 1, etiket: "1 — MERKEZ" },
  { no: 3, etiket: "3 — SOGANLIK2" },
  { no: 5, etiket: "5 — MALTEPE" },
  { no: 6, etiket: "6 — SANCAKTEPE" },
  { no: 7, etiket: "7 — YAKACIK" },
  { no: 11, etiket: "11 — MALTEPE *3*" },
  { no: 13, etiket: "13 — ESENTEPE" },
]);

/** sth_tip — Hareket Tipi */
const IRSALIYE_STH_TIP_SECENEKLERI = Object.freeze([
  { no: 0, etiket: "Giriş" },
  { no: 1, etiket: "Çıkış" },
  { no: 2, etiket: "Depo Transfer" },
]);

/** sth_cins — Hareket Cinsi */
const IRSALIYE_STH_CINS_SECENEKLERI = Object.freeze([
  { no: 0, etiket: "Toptan" },
  { no: 1, etiket: "Perakende" },
  { no: 2, etiket: "Dış Ticaret" },
  { no: 3, etiket: "Stok Virman" },
  { no: 4, etiket: "Fire" },
  { no: 5, etiket: "Sarf" },
  { no: 6, etiket: "Transfer" },
  { no: 7, etiket: "Üretim" },
  { no: 8, etiket: "Fason" },
  { no: 9, etiket: "Değer Farkı" },
  { no: 10, etiket: "Sayım" },
  { no: 11, etiket: "Stok Açılış" },
  { no: 12, etiket: "İthalat-İhracat" },
  { no: 13, etiket: "Hal" },
  { no: 14, etiket: "Müstahsil" },
  { no: 15, etiket: "Müstahsil Değer Farkı" },
]);

/** sth_normal_iade */
const IRSALIYE_STH_IADE_SECENEKLERI = Object.freeze([
  { no: 0, etiket: "Normal" },
  { no: 1, etiket: "İade" },
]);

/** sth_evraktip — Evrak Tipi */
const IRSALIYE_STH_EVRAKTIP_SECENEKLERI = Object.freeze([
  { no: 0, etiket: "Depo Çıkış Fişi" },
  { no: 1, etiket: "Çıkış İrsaliyesi" },
  { no: 2, etiket: "Depo Transfer Fişi" },
  { no: 3, etiket: "Giriş Faturası" },
  { no: 4, etiket: "Çıkış Faturası" },
  { no: 5, etiket: "Stoklara İthalat Masraf Yansıtma Dekontu" },
  { no: 6, etiket: "Stok Virman Fişi" },
  { no: 7, etiket: "Üretim Fişi" },
  { no: 8, etiket: "İlave Enflasyon Maliyet Fişi" },
  { no: 9, etiket: "Stoklara İlave Maliyet Yedirme Fişi" },
  { no: 10, etiket: "Antrepolardan Mal Millileştirme Fişi" },
  { no: 11, etiket: "Antrepolar Arası Transfer Fişi" },
  { no: 12, etiket: "Depo Giriş Fişi" },
  { no: 13, etiket: "Giriş İrsaliyesi" },
  { no: 14, etiket: "Fason Giriş Çıkış Fişi" },
  { no: 15, etiket: "Depolar Arası Satış Fişi" },
  { no: 16, etiket: "Stok Gider Pusulası Fişi" },
  { no: 17, etiket: "Depolar Arası Nakliye Fişi" },
  { no: 18, etiket: "Demirbaşa Virman Dekontu" },
]);

/** @type {((v: { onaylandi: boolean, govde?: Record<string, unknown>, iptalMesaj?: string }) => void) | null} */
let irsaliyeKaydetOnayResolver = null;

/** sto_anagrup_kod whitelist (sunucu ile uyumlu). */
const STOK_ANAGRUP_ETIKETLERI = [
  ...Array.from({ length: 18 }, (_, i) => String(i + 1).padStart(2, "0")),
  "90",
  "91",
  "92",
  "93",
];

/** sto_anagrup_kod → görünen ad (sunucu STOK_CINS_SECENEKLERI ile aynı; yalnızca gösterim). */
const STOK_ANAGRUP_ADLARI = {
  "01": "Peynir",
  "02": "Yoğurt, ayran, süt",
  "03": "Tereyağı, krema, kaymak",
  "04": "Zeytin",
  "05": "Turşu",
  "06": "Et ürünleri",
  "07": "Konserve",
  "08": "Tatlı",
  "09": "Unlu mamuller",
  "10": "Kuru gıda",
  "11": "Yağ",
  "12": "Yumurta",
  "13": "İçecek",
  "14": "Dondurma",
  "15": "Kozmetik",
  "16": "Hediyelik eşya",
  "17": "Gemlik special ürünler",
  "18": "Çikolata, bisküvi",
  "90": "Fabrika",
  "91": "Hizmet",
  "92": "Ambalaj",
  "93": "Temizlik malzemeleri",
};

/** @type {((v: { onaylandi: boolean, govde?: Record<string, unknown>, iptalMesaj?: string }) => void) | null} */
let stokKaydetOnayResolver = null;

function stokKaydetAnagrupDatalistDoldur() {
  const dl = document.getElementById("stok-kaydet-anagrup-list");
  if (!dl) return;
  dl.innerHTML = STOK_ANAGRUP_ETIKETLERI.map(
    (v) =>
      `<option value="${v}" label="${v} – ${STOK_ANAGRUP_ADLARI[v] ?? ""}">${v} – ${STOK_ANAGRUP_ADLARI[v] ?? ""}</option>`,
  ).join("");
}
stokKaydetAnagrupDatalistDoldur();

/** «Ana grup adı» salt-okunur alanına seçili kodun adını yazar. */
function stokKaydetAnagrupAdiGuncelle() {
  const el = document.getElementById("stok-kaydet-onay-anagrup-adi");
  if (!el) return;
  const kod = mikroCevirStokAnagrupAlan(stokKaydetOnayInpAnagrup?.value);
  el.value = (kod && STOK_ANAGRUP_ADLARI[kod]) || "";
}
stokKaydetOnayInpAnagrup?.addEventListener("input", stokKaydetAnagrupAdiGuncelle);

const gecmisFaturalarAcBtn = document.getElementById("gecmis-faturalar-ac-btn");
const gridGorunurleriSecBtn = document.getElementById("grid-gorunurleri-sec");
/** «Tümünü otomatik kabul» yanındaki «Tümünü işaretle» (görünür kartların seçim kutuları). */
const gridTumunuIsaretleBtn = document.getElementById("grid-tumunu-isaretle");
const gridSecimTemizleBtn = document.getElementById("grid-secim-temizle");
const gridSecilenleriKabulBtn = document.getElementById(
  "grid-secilenleri-kabul",
);
const gridTumunuOtomatikKabulBtn = document.getElementById(
  "grid-tumunu-otomatik-kabul",
);
const gridSecilenleriYazdirBtn = document.getElementById(
  "grid-secilenleri-yazdir",
);
const gridTumunuYazdirBtn = document.getElementById("grid-tumunu-yazdir");
const gridJumpBaglamaYenidenBtn = /** @type {HTMLButtonElement | null} */ (
  document.getElementById("grid-jump-baglama-yeniden")
);
const jumpBaglamaYenidenModal = document.getElementById(
  "jump-baglama-yeniden-modal",
);
const jumpBaglamaYenidenBackdrop = document.getElementById(
  "jump-baglama-yeniden-backdrop",
);
const jumpBaglamaYenidenKapat = document.getElementById(
  "jump-baglama-yeniden-kapat",
);
const jumpBaglamaYenidenIptal = document.getElementById(
  "jump-baglama-yeniden-iptal",
);
const jumpBaglamaYenidenOnayla = /** @type {HTMLButtonElement | null} */ (
  document.getElementById("jump-baglama-yeniden-onayla")
);
const jumpBaglamaYenidenListe = document.getElementById(
  "jump-baglama-yeniden-liste",
);
const jumpBaglamaYenidenDurum = document.getElementById(
  "jump-baglama-yeniden-durum",
);
const gecmisModal = document.getElementById("gecmis-modal");
const gecmisBackdrop = document.getElementById("gecmis-modal-backdrop");
const gecmisKapat = document.getElementById("gecmis-modal-kapat");
const gecmisYenile = document.getElementById("gecmis-modal-yenile");
const gecmisDurum = document.getElementById("gecmis-modal-durum");
const gecmisTbody = document.getElementById("gecmis-modal-tbody");
const gecmisDetayOn = document.getElementById("gecmis-detay-panel");
const gecmisDetayKapat = document.getElementById("gecmis-detay-kapat");
const gecmisFiltreKabul = document.getElementById("gecmis-filtre-kabul");
const gecmisKabulBekleyenRoz = document.getElementById(
  "gecmis-kabul-bekleyen-rozet",
);

const kabulOzetModal = document.getElementById("kabul-ozet-modal");
const kabulOzetBackdrop = document.getElementById("kabul-ozet-backdrop");
const kabulOzetKapat = document.getElementById("kabul-ozet-kapat");
const kabulOzetIcerik = document.getElementById("kabul-ozet-icerik");
const kabulOzetRaporIndirBtn = /** @type {HTMLButtonElement | null} */ (
  document.getElementById("kabul-ozet-rapor-indir")
);
const kabulIlerlemeOverlay = document.getElementById("kabul-ilerleme-overlay");
const kabulIlerlemeBaslik = document.getElementById("kabul-ilerleme-baslik");
const kabulIlerlemeAlt = document.getElementById("kabul-ilerleme-alt");
const kabulIlerlemeBar = document.getElementById("kabul-ilerleme-bar");
const kabulIlerlemeAktifNo = document.getElementById("kabul-ilerleme-aktif-no");
const kabulIlerlemeAsamalar = document.getElementById("kabul-ilerleme-asamalar");
const kabulIlerlemeListe = document.getElementById("kabul-ilerleme-liste");
/** @type {Map<string, Promise<unknown>>} */
const kabulRaporKayitBekleyen = new Map();
/** @type {string[]} */
let kabulOzetRaporGuidler = [];
/** Kabul / toplu kabul sürerken UI kilitli */
let kabulIslemKilitli = false;
/**
 * @type {{
 *   toplam: number,
 *   biten: number,
 *   aktifGuid: string,
 *   faturalar: Map<string, { no: string, cari: string, sira: number, durum: string, asama: string, mesaj: string }>,
 *   bitenGuidler: Set<string>,
 * } | null}
 */
let kabulIlerlemeDurum = null;

const asistanFab = document.getElementById("asistan-fab");
const asistanPanel = document.getElementById("asistan-panel");
const asistanKapat = document.getElementById("asistan-kapat");
const asistanMesajAlani = document.getElementById("asistan-mesaj-alani");
const asistanDurum = document.getElementById("asistan-durum");
const asistanForm = document.getElementById("asistan-form");
const asistanGirdi = document.getElementById("asistan-girdi");
const asistanGonder = document.getElementById("asistan-gonder");

/** @type {{ role: "user" | "assistant" | "system", content: string }[]} */
let asistanMesajlari = [];

/** İvme bağlamı: GUID → UBL InvoiceLine satırları */
/** @type {Map<string, object[]>} */
const asistanKalemCache = new Map();

/** İvme bağlamı: GUID → XML irsaliye/sipariş + tahmini şube */
/** @type {Map<string, { irsaliyeler: string[], siparisler: string[], tahminiSubeAdi: string, tahminiMagazaNo: number | null }>} */
const asistanXmlMetaCache = new Map();

/** @type {ReturnType<typeof setInterval> | null} */
let analizDurumZamanlayici = null;

/** Liste yenilenince güncellenir; tamamlanan işçiler yalnızca güncel nesneye yazar. */
/** @type {{ toplamFatura: number, islenen: number, basariliParcalar: Array<{ meta: { guid: string, eFaturaID: string, faturaTipi: string }, lm: object, satirlar: object[] }> } | null} */
let aktifAnaliz = null;

const ANALIZ_DURUM_SOZLERI = [
  "Her faturanın ürün listesi okunuyor…",
  "Aynı ürün adları tek yerde toplanıyor…",
  "Satır tutarları Türk Lirası ile eşleniyor…",
  "Genel toplamlar ile satır toplamları karşılaştırılıyor…",
];

/** @type {{ auth?: { kullaniciKodu: string, sifre: string, calismaYili: string } } | null} */
let oturum = null;
/**
 * Kabul özet modalı kapanınca listeden silinecek GUID’ler
 * (yalnızca başarıyla kabul edilenler).
 * @type {string[]}
 */
let kabulOzetKapatilincaSilGuidler = [];
let sonPdfUrl = null;
/** Geçmiş faturalar detay panelinde gösterilen PDF blob URL */
let sonGecmisPdfUrl = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let filtreAramaZamanlayici = null;

/** Mikro cari modalı — birikmiş satırlar ve sayfalama */
const CARI_LISTE_SAYFA_BOYUT = 100;
/** @type {object[]} */
let cariListeTampon = [];
let cariListeSonrakiIndex = 0;
let cariListeSonSayfa = false;
/** @type {ReturnType<typeof setTimeout> | null} */
let cariAramaZamanlayici = null;

function apiBaseUrl() {
  const { protocol, port } = window.location;
  if (protocol === "file:") return `http://127.0.0.1:${API_PORT}`;
  const p =
    port ||
    (protocol === "https:" ? "443" : protocol === "http:" ? "80" : "");
  if (p === API_PORT) return "";
  return `http://127.0.0.1:${API_PORT}`;
}

/** `new URL(path, base)` ve fetch için; aynı origin'de apiBaseUrl boş döner */
function apiFetchOrigin() {
  const b = apiBaseUrl();
  return b || window.location.origin;
}

function pdfApiUrl() {
  return `${apiBaseUrl()}/api/fatura-pdf`;
}

/**
 * Fatura PDF blob’unu Mikro GelenFaturaPdfV2 üzerinden alır.
 * @param {string} guid
 * @returns {Promise<Blob>}
 */
async function faturaPdfBlobAl(guid) {
  const uid = String(guid || "").trim();
  if (!uid) throw new Error("PDF için GUID yok.");
  if (!oturum?.auth) throw new Error("Oturum bilgisi yok.");
  const r = await fetch(pdfApiUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      uuid: uid,
      kullaniciKodu: oturum.auth.kullaniciKodu,
      sifre: oturum.auth.sifre,
      calismaYili: oturum.auth.calismaYili,
    }),
  });
  const ct = (r.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("application/pdf")) {
    return await r.blob();
  }
  let msg = "PDF alınamadı.";
  try {
    const j = await r.json();
    msg = String(j?.hata || j?.message || msg).trim() || msg;
  } catch {
    /* */
  }
  throw new Error(msg);
}

/**
 * PDF blob’unu gizli iframe ile yazıcıya gönderir; afterprint veya zaman aşımı ile biter.
 * @param {Blob} blob
 * @returns {Promise<{ basarili: boolean, hata?: string }>}
 */
function faturaPdfBlobYazdir(blob) {
  return new Promise((resolve) => {
    if (!(blob instanceof Blob) || blob.size <= 0) {
      resolve({ basarili: false, hata: "Boş PDF." });
      return;
    }
    const url = URL.createObjectURL(blob);
    const iframe = document.createElement("iframe");
    iframe.setAttribute("title", "Fatura yazdır");
    iframe.style.cssText =
      "position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;pointer-events:none;";
    document.body.appendChild(iframe);

    let bitti = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let guvenlikZaman = null;
    const bitir = (ok, hata) => {
      if (bitti) return;
      bitti = true;
      if (guvenlikZaman != null) clearTimeout(guvenlikZaman);
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* */
      }
      try {
        iframe.remove();
      } catch {
        /* */
      }
      resolve(ok ? { basarili: true } : { basarili: false, hata: hata || "Yazdırma başarısız." });
    };

    iframe.onload = () => {
      try {
        const w = iframe.contentWindow;
        if (!w) {
          bitir(false, "Yazdırma penceresi açılamadı.");
          return;
        }
        const after = () => {
          try {
            w.removeEventListener("afterprint", after);
          } catch {
            /* */
          }
          bitir(true);
        };
        w.addEventListener("afterprint", after);
        // Diyalog kapanmazsa akış kilitlenmesin
        guvenlikZaman = setTimeout(() => bitir(true), 90_000);
        w.focus();
        w.print();
      } catch (e) {
        bitir(false, String(/** @type {Error} */ (e)?.message || e));
      }
    };
    iframe.onerror = () => bitir(false, "PDF çerçeveye yüklenemedi.");
    iframe.src = url;
  });
}

/**
 * Tek faturayı yazıcıya gönderir (önce PDF, sonra print).
 * @param {string} guid
 * @returns {Promise<{ basarili: boolean, hata?: string }>}
 */
async function faturaPdfYazdir(guid) {
  const uid = String(guid || "").trim();
  if (!uid) return { basarili: false, hata: "GUID yok." };
  try {
    const blob = await faturaPdfBlobAl(uid);
    return await faturaPdfBlobYazdir(blob);
  } catch (e) {
    return {
      basarili: false,
      hata: String(/** @type {Error} */ (e)?.message || e),
    };
  }
}

/**
 * Listedeki faturaları sırayla yazdırır (kabul akışından bağımsız).
 * @param {string[]} guidListe
 * @param {{ onIlerleme?: (sira: number, toplam: number, guid: string) => void }} [opts]
 * @returns {Promise<{ basarili: boolean, yazdirilan: number, hatalar: { guid: string, hata: string }[] }>}
 */
async function faturalariOnceYazdir(guidListe, opts = {}) {
  const liste = (Array.isArray(guidListe) ? guidListe : [])
    .map((g) => String(g || "").trim())
    .filter(Boolean);
  /** @type {{ guid: string, hata: string }[]} */
  const hatalar = [];
  let yazdirilan = 0;
  const yazBtns = [gridSecilenleriYazdirBtn, gridTumunuYazdirBtn].filter(Boolean);
  /** @type {{ btn: HTMLElement, onceki: string }[]} */
  const btnOnceki = yazBtns.map((btn) => ({
    btn,
    onceki: String(btn.textContent || "").trim(),
  }));
  for (const b of yazBtns) b.disabled = true;

  try {
    for (let i = 0; i < liste.length; i++) {
      const uid = liste[i];
      try {
        opts.onIlerleme?.(i + 1, liste.length, uid);
      } catch {
        /* */
      }
      const etiket =
        liste.length > 1
          ? `Yazdırılıyor (${i + 1}/${liste.length})…`
          : "Yazdırılıyor…";
      for (const { btn } of btnOnceki) btn.textContent = etiket;
      const son = await faturaPdfYazdir(uid);
      if (son.basarili) yazdirilan++;
      else {
        hatalar.push({
          guid: uid,
          hata: String(son.hata || "Yazdırılamadı."),
        });
      }
    }
  } finally {
    for (const { btn, onceki } of btnOnceki) {
      btn.textContent = onceki;
      btn.disabled = !oturum?.auth;
    }
  }
  return {
    basarili: hatalar.length === 0,
    yazdirilan,
    hatalar,
  };
}

function xmlApiUrl() {
  return `${apiBaseUrl()}/api/e-belge-xml`;
}

function notSubeLogApiUrl() {
  return `${apiBaseUrl()}/api/not-sube-log`;
}

function notSubeAiApiUrl() {
  return `${apiBaseUrl()}/api/not-sube-ai`;
}

function irsaliyeApiUrl() {
  return `${apiBaseUrl()}/api/irsaliye-duzelt`;
}

function irsaliyeKaydetApiUrl() {
  return `${apiBaseUrl()}/api/irsaliye-kaydet`;
}

function irsaliyeSatirlariApiUrl() {
  return `${apiBaseUrl()}/api/irsaliye-satirlari`;
}

function dahiliStokHareketApiUrl() {
  return `${apiBaseUrl()}/api/dahili-stok-hareket-duzelt`;
}

function dahiliStokHareketGuidSilApiUrl() {
  return `${apiBaseUrl()}/api/dahili-stok-hareket-guid-sil`;
}

/** Mikro IrsaliyeSatirSilV2 — irsaliye satır sil (birincil). */
function irsaliyeSatirSilApiUrl() {
  return `${apiBaseUrl()}/api/irsaliye-satir-sil`;
}

function stokKaydetApiUrl() {
  return `${apiBaseUrl()}/api/stok-kaydet`;
}

function stokAlanAiOneriApiUrl() {
  return `${apiBaseUrl()}/api/stok-alan-ai-oneri`;
}

/**
 * OpenAI ile sto_birim1_ad ve sto_anagrup_kod (whitelist) tahmini — StokKaydet öncesi.
 * @param {{ sto_isim: string, sto_kod?: string, invoicedQtyBirim?: string, invoicedQty?: string }} p
 */
async function stokAlanAiOnerisiAl(p) {
  try {
    const r = await fetch(stokAlanAiOneriApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sto_isim: p.sto_isim,
        sto_kod: p.sto_kod,
        invoicedQtyBirim: p.invoicedQtyBirim,
        invoicedQty: p.invoicedQty,
      }),
    });
    return await r.json().catch(() => ({
      basarili: false,
      hata: "Stok alanları (AI) yanıtı okunamadı.",
    }));
  } catch (e) {
    return { basarili: false, hata: String(e?.message || e) };
  }
}

/**
 * StokKaydetV2 gövdesi (sunucu proxy) — kullanıcı onayı veya otomatik akış.
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: number }} auth
 * @param {Record<string, unknown>} alanlar
 */
function satirKdvYuzdeCoz(k, yedek = 1) {
  const ham =
    k?.kdvYuzde ??
    (Array.isArray(k?.kdvOranlari) && k.kdvOranlari.length
      ? k.kdvOranlari[0]
      : null);
  if (ham !== undefined && ham !== null && ham !== "") {
    const n = Number(ham);
    if (Number.isFinite(n) && n >= 0) {
      const kdv = Math.round(n);
      return kdv === 0 ? 1 : kdv;
    }
  }
  const y = Number(yedek);
  const yu = Number.isFinite(y) && y >= 0 ? Math.round(y) : 1;
  return yu === 0 ? 1 : yu;
}

function stokKaydetGovdeBirlestir(auth, alanlar) {
  const sto_kod = String(alanlar.sto_kod ?? "").trim();
  const sto_isim = String(alanlar.sto_isim ?? "").trim();
  const sto_birim1_ad = mikroCevirStokBirimAlan(alanlar.sto_birim1_ad);
  const sto_anagrup_kod = mikroCevirStokAnagrupAlan(alanlar.sto_anagrup_kod);
  const kdvYuzde = satirKdvYuzdeCoz(alanlar, alanlar.kdvYuzde ?? 1);
  const vergiPntr = mikroKdvYuzdedenVergiPntr(kdvYuzde);

  /** @type {Record<string, unknown>} */
  const govde = {
    kullaniciKodu: auth.kullaniciKodu,
    sifre: auth.sifre,
    calismaYili: auth.calismaYili,
    sto_kod,
    sto_isim,
    sto_birim1_ad,
    sto_anagrup_kod,
    kdvYuzde,
    sto_perakende_vergi: vergiPntr,
    sto_toptan_vergi: vergiPntr,
  };

  const bar = String(alanlar.bar_kodu ?? "").trim();
  if (bar) govde.bar_kodu = bar;

  const fiyatHam = alanlar.sfiyat_fiyati;
  if (fiyatHam !== "" && fiyatHam != null) {
    const fiyat = Number(fiyatHam);
    if (Number.isFinite(fiyat) && fiyat >= 0) govde.sfiyat_fiyati = fiyat;
  }

  return govde;
}

/**
 * Yeni stok için kayıt öncesi taslak (AI birim/grup; henüz Mikro’ya yazılmaz).
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: number }} auth
 * @param {ReturnType<typeof ublSatirOku> | null | undefined} k
 * @param {{ sto_kod: string, sto_isim?: string, bar_kodu?: string, sto_birim1_ad?: string, sto_anagrup_kod?: string }} secenekler
 */
async function stokKaydetTaslakHazirla(auth, k, secenekler) {
  const sto_kod = String(secenekler?.sto_kod ?? "").trim();
  if (!sto_kod || !auth?.kullaniciKodu) {
    return { basarili: false, hata: "sto_kod veya oturum eksik." };
  }
  const sto_isim = String(
    secenekler?.sto_isim ??
    k?.urun ??
    `Stok ${sto_kod}`,
  ).trim();

  let agrAlan = mikroCevirStokAnagrupAlan(secenekler?.sto_anagrup_kod);
  let birAlan = mikroCevirStokBirimAlan(secenekler?.sto_birim1_ad);

  if (!birAlan || !agrAlan) {
    const ai = await stokAlanAiOnerisiAl({
      sto_isim,
      sto_kod,
      invoicedQtyBirim: String(k?.birim ?? "").trim(),
      invoicedQty: String(k?.qty ?? "").trim(),
    });
    if (!ai?.basarili) {
      return {
        basarili: false,
        hata: String(
          ai?.hata ?? "Stok birim / ana grup yapay zekâ önerisi alınamadı.",
        ),
      };
    }
    if (!birAlan) birAlan = mikroCevirStokBirimAlan(ai.sto_birim1_ad);
    if (!agrAlan) agrAlan = mikroCevirStokAnagrupAlan(ai.sto_anagrup_kod);
  }

  if (!birAlan || !agrAlan) {
    return {
      basarili: false,
      hata: `StokAlanAI eksik çıktı: birim«${birAlan || "—"}» anagrup«${agrAlan || "—"}».`,
    };
  }

  const unit = ebSatirSayiyaCevir(k?.bFiyat);
  const kdvYuzde = satirKdvYuzdeCoz(
    {
      kdvYuzde: secenekler?.kdvYuzde,
      kdvOranlari: k?.kdvOranlari,
    },
    1,
  );

  const bar = String(secenekler?.bar_kodu ?? "").trim();

  return {
    basarili: true,
    /** @type {Record<string, unknown>} */
    taslak: {
      sto_kod,
      sto_isim,
      sto_birim1_ad: birAlan,
      sto_anagrup_kod: agrAlan,
      bar_kodu: bar,
      kdvYuzde,
      sfiyat_fiyati:
        unit != null && Number.isFinite(unit) && unit >= 0 ? unit : "",
    },
  };
}

function stokKaydetOnayModalKapat() {
  if (stokKaydetOnayModal) stokKaydetOnayModal.hidden = true;
}

function stokKaydetOnayModalIptal(mesaj) {
  const coz = stokKaydetOnayResolver;
  stokKaydetOnayResolver = null;
  stokKaydetOnayModalKapat();
  if (coz) coz({ onaylandi: false, iptalMesaj: mesaj });
}

/**
 * Taslağı forma yazar ve kullanıcı onayını bekler.
 * Aynı adlı mevcut kart varsa operatör onu seçebilir; yeni kart ancak ayrıca onaylanırsa açılır.
 * @param {Record<string, unknown>} taslak
 * @param {{ satirIndex?: number, toplamSatir?: number, hataMetni?: string, urun?: string, adaylar?: { sto_kod?: string, sto_isim?: string, sto_birim1_ad?: string, bar_kodu?: string, sto_Guid?: string }[] }} meta
 */
function stokKaydetOnayModalBekle(taslak, meta = {}) {
  return new Promise((resolve) => {
    if (!stokKaydetOnayModal) {
      resolve({ onaylandi: true, govde: taslak });
      return;
    }
    stokKaydetOnayResolver = resolve;

    const sat = meta.satirIndex != null ? String(meta.satirIndex) : "?";
    const top =
      meta.toplamSatir != null ? String(meta.toplamSatir) : "?";
    const urun = String(meta.urun ?? taslak.sto_isim ?? "").trim();
    const hata = String(meta.hataMetni ?? "").trim();
    const adaylar = Array.isArray(meta.adaylar) ? meta.adaylar : [];

    if (stokKaydetOnayBaglam) {
      stokKaydetOnayBaglam.textContent =
        (adaylar.length
          ? `Fatura satırı ${sat}/${top}. Bu kod Mikro’da yok; aynı adlı mevcut kart varsa onu seçin. Yeni kart yalnızca alttaki formu onaylarsanız açılır.`
          : `Fatura satırı ${sat}/${top}. Mikro’da stok bulunamadı; aşağıdaki kart StokKaydetV2 ile oluşturulacak.`) +
        (urun ? ` Ürün: «${urun.slice(0, 120)}».` : "") +
        (hata ? ` Hata: ${hata.slice(0, 220)}` : "");
    }

    const adayKutu = document.getElementById("stok-kaydet-onay-adaylar");
    const adayListe = document.getElementById("stok-kaydet-onay-aday-liste");
    if (adayListe) adayListe.replaceChildren();
    if (adayKutu) adayKutu.hidden = adaylar.length === 0;
    if (adayListe) {
      for (const a of adaylar) {
        const kod = String(a?.sto_kod ?? "").trim();
        if (!kod) continue;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn-stok-kaydet-aday";
        const isim = String(a.sto_isim ?? "").trim();
        const birim = String(a.sto_birim1_ad ?? "").trim();
        btn.textContent = `${kod}${isim ? ` — ${isim}` : ""}${birim ? ` (${birim})` : ""}`;
        btn.addEventListener("click", () => {
          const coz = stokKaydetOnayResolver;
          stokKaydetOnayResolver = null;
          stokKaydetOnayModalKapat();
          if (coz) {
            coz({
              onaylandi: true,
              mevcutKart: {
                sto_kod: kod,
                sto_isim: isim,
                sto_birim1_ad: birim,
                sto_Guid: String(a.sto_Guid ?? "").trim(),
                bar_kodu: String(a.bar_kodu ?? "").trim(),
              },
            });
          }
        });
        adayListe.appendChild(btn);
      }
    }

    if (stokKaydetOnayInpKod)
      stokKaydetOnayInpKod.value = String(taslak.sto_kod ?? "");
    if (stokKaydetOnayInpIsim)
      stokKaydetOnayInpIsim.value = String(taslak.sto_isim ?? "");
    if (stokKaydetOnayInpBirim)
      stokKaydetOnayInpBirim.value = String(taslak.sto_birim1_ad ?? "");
    if (stokKaydetOnayInpAnagrup)
      stokKaydetOnayInpAnagrup.value = String(taslak.sto_anagrup_kod ?? "");
    stokKaydetAnagrupAdiGuncelle();
    if (stokKaydetOnayInpBar)
      stokKaydetOnayInpBar.value = String(taslak.bar_kodu ?? "");
    if (stokKaydetOnayInpFiyat) {
      const f = taslak.sfiyat_fiyati;
      stokKaydetOnayInpFiyat.value =
        f !== "" && f != null && Number.isFinite(Number(f)) ? String(f) : "";
    }
    const taslakKdv = satirKdvYuzdeCoz(taslak, 1);
    if (stokKaydetOnayInpPerVergi) {
      stokKaydetOnayInpPerVergi.value = String(taslakKdv);
    }
    if (stokKaydetOnayInpTopVergi) {
      stokKaydetOnayInpTopVergi.value = String(taslakKdv);
    }

    if (stokKaydetOnayMuh) {
      const m = MIKRO_STOK_MUH_ENTEGRASYON;
      stokKaydetOnayMuh.hidden = false;
      stokKaydetOnayMuh.textContent =
        `Muhasebe (KDV %${taslakKdv}): grup ${m.sto_muhgrup_kodu ?? "T"}, stok ${m.sto_muh_kod ?? "153.01.001"}, satış ${m.sto_muh_sat_muh_kod ?? "600.01.001"}. Mikro vergi işareti otomatik atanır.`;
    }

    if (stokKaydetOnayOnayla) {
      stokKaydetOnayOnayla.disabled = false;
      stokKaydetOnayOnayla.textContent = "Onayla ve kaydet";
    }

    stokKaydetOnayModal.hidden = false;
    if (stokKaydetOnayInpIsim) stokKaydetOnayInpIsim.focus();
  });
}

function stokKaydetOnayModalFormOku() {
  return {
    sto_kod: stokKaydetOnayInpKod?.value ?? "",
    sto_isim: stokKaydetOnayInpIsim?.value ?? "",
    sto_birim1_ad: stokKaydetOnayInpBirim?.value ?? "",
    sto_anagrup_kod: stokKaydetOnayInpAnagrup?.value ?? "",
    bar_kodu: stokKaydetOnayInpBar?.value ?? "",
    sfiyat_fiyati: stokKaydetOnayInpFiyat?.value ?? "",
    sto_perakende_vergi: stokKaydetOnayInpPerVergi?.value ?? "",
    sto_toptan_vergi: stokKaydetOnayInpTopVergi?.value ?? "",
  };
}

function stokKaydetOnayModalOnaylaTikla() {
  const alanlar = stokKaydetOnayModalFormOku();
  const kod = String(alanlar.sto_kod ?? "").trim();
  const isim = String(alanlar.sto_isim ?? "").trim();
  const birim = mikroCevirStokBirimAlan(alanlar.sto_birim1_ad);
  const anagrup = mikroCevirStokAnagrupAlan(alanlar.sto_anagrup_kod);
  if (!kod || !isim) {
    alert("Stok kodu ve stok adı zorunludur.");
    return;
  }
  if (!birim) {
    alert("Geçerli bir birim girin (ör. ADET, KİLOGRAM, LİTRE, PAKET).");
    return;
  }
  if (!anagrup || !STOK_ANAGRUP_ETIKETLERI.includes(anagrup)) {
    alert(
      `Ana grup kodu geçersiz. İzin verilen: ${STOK_ANAGRUP_ETIKETLERI.join(", ")}`,
    );
    return;
  }
  const pervNum = Number(alanlar.sto_perakende_vergi);
  let kdvYuzde = satirKdvYuzdeCoz(alanlar, 1);
  if (
    Number.isFinite(pervNum) &&
    pervNum >= 0 &&
    pervNum <= 100 &&
    String(alanlar.sto_perakende_vergi ?? "").trim() !== ""
  ) {
    kdvYuzde = Math.round(pervNum) || 1;
  }

  const coz = stokKaydetOnayResolver;
  stokKaydetOnayResolver = null;
  stokKaydetOnayModalKapat();
  if (coz) {
    coz({
      onaylandi: true,
      govde: {
        ...alanlar,
        sto_kod: kod,
        sto_isim: isim,
        sto_birim1_ad: birim,
        sto_anagrup_kod: anagrup,
        kdvYuzde,
      },
    });
  }
}

function irsaliyeKaydetOnayModalKapat() {
  if (irsaliyeKaydetOnayModal) irsaliyeKaydetOnayModal.hidden = true;
}

function irsaliyeKaydetOnayModalIptal(mesaj) {
  const coz = irsaliyeKaydetOnayResolver;
  irsaliyeKaydetOnayResolver = null;
  irsaliyeKaydetOnayModalKapat();
  if (coz) coz({ onaylandi: false, iptalMesaj: mesaj });
}

function irsaliyeKaydetGirisDepoSelectDoldur(secili, zorunluSecim = false) {
  if (!irsaliyeKaydetOnayInpGirisDepo) return;
  const sec = Number(secili);
  irsaliyeKaydetOnayInpGirisDepo.innerHTML = "";
  if (zorunluSecim) {
    // Şube faturadan çıkarılamıyor (irsaliyesiz): kullanıcı seçmeden onaylanamaz (depo 1 varsayılmaz).
    const bos = document.createElement("option");
    bos.value = "";
    bos.textContent = "— Şube seçin —";
    bos.selected = true;
    irsaliyeKaydetOnayInpGirisDepo.appendChild(bos);
    for (const o of IRSALIYE_GIRIS_DEPO_SECENEKLERI) {
      const opt = document.createElement("option");
      opt.value = String(o.no);
      opt.textContent = o.etiket;
      irsaliyeKaydetOnayInpGirisDepo.appendChild(opt);
    }
    irsaliyeKaydetOnayInpGirisDepo.value = "";
    return;
  }
  for (const o of IRSALIYE_GIRIS_DEPO_SECENEKLERI) {
    const opt = document.createElement("option");
    opt.value = String(o.no);
    opt.textContent = o.etiket;
    if (Number.isFinite(sec) && sec === o.no) opt.selected = true;
    irsaliyeKaydetOnayInpGirisDepo.appendChild(opt);
  }
  if (
    !Number.isFinite(sec) ||
    !IRSALIYE_GIRIS_DEPO_SECENEKLERI.some((x) => x.no === sec)
  ) {
    irsaliyeKaydetOnayInpGirisDepo.value = "1";
  }
}

/**
 * Select’e yazılı etiketler; value API numarası.
 * @param {HTMLSelectElement | null} el
 * @param {ReadonlyArray<{ no: number, etiket: string }>} secenekler
 * @param {unknown} secili
 * @param {number} [varsayilan]
 */
function irsaliyeKaydetSelectDoldur(el, secenekler, secili, varsayilan = 0) {
  if (!el) return;
  const sec = Number(secili);
  const vars = Number.isFinite(sec) ? sec : varsayilan;
  el.innerHTML = "";
  for (const o of secenekler) {
    const opt = document.createElement("option");
    opt.value = String(o.no);
    opt.textContent = o.etiket;
    if (o.no === vars) opt.selected = true;
    el.appendChild(opt);
  }
  if (!secenekler.some((x) => x.no === vars)) {
    el.value = String(varsayilan);
  }
}

/**
 * @param {Record<string, unknown>} taslak
 * @param {{ baglam?: string }} [meta]
 */
function irsaliyeKaydetOnayModalBekle(taslak, meta = {}) {
  return new Promise((resolve) => {
    if (!irsaliyeKaydetOnayModal) {
      resolve({ onaylandi: true, govde: taslak });
      return;
    }
    irsaliyeKaydetOnayResolver = resolve;

    if (irsaliyeKaydetOnayBaglam) {
      irsaliyeKaydetOnayBaglam.textContent =
        String(meta.baglam || "").trim() ||
        "Mikro’da irsaliye satırları eksik/yok. Aşağıdaki bilgilerle IrsaliyeKaydetV2 çağrılacak; onaylamadan devam edilmez.";
    }

    if (irsaliyeKaydetOnayInpNo)
      irsaliyeKaydetOnayInpNo.value = String(taslak.irsaliyeNo ?? "");
    if (irsaliyeKaydetOnayInpCari)
      irsaliyeKaydetOnayInpCari.value = String(taslak.sth_cari_kodu ?? "");
    irsaliyeKaydetGirisDepoSelectDoldur(taslak.sth_giris_depo_no, meta.depoSecimZorunlu === true);
    if (irsaliyeKaydetOnayInpCikisDepo)
      irsaliyeKaydetOnayInpCikisDepo.value = String(
        taslak.sth_cikis_depo_no ?? 1,
      );
    irsaliyeKaydetSelectDoldur(
      irsaliyeKaydetOnayInpEvraktip,
      IRSALIYE_STH_EVRAKTIP_SECENEKLERI,
      taslak.sth_evraktip,
      13,
    );
    irsaliyeKaydetSelectDoldur(
      irsaliyeKaydetOnayInpTip,
      IRSALIYE_STH_TIP_SECENEKLERI,
      taslak.sth_tip,
      0,
    );
    irsaliyeKaydetSelectDoldur(
      irsaliyeKaydetOnayInpIade,
      IRSALIYE_STH_IADE_SECENEKLERI,
      taslak.sth_normal_iade,
      0,
    );
    irsaliyeKaydetSelectDoldur(
      irsaliyeKaydetOnayInpCins,
      IRSALIYE_STH_CINS_SECENEKLERI,
      taslak.sth_cins,
      0,
    );
    if (irsaliyeKaydetOnayInpSiparis)
      irsaliyeKaydetOnayInpSiparis.value = String(taslak.siparisHam ?? "");

    if (irsaliyeKaydetOnayTbody) {
      irsaliyeKaydetOnayTbody.innerHTML = "";
      const satirlar = Array.isArray(taslak.satirlar) ? taslak.satirlar : [];
      for (let i = 0; i < satirlar.length; i++) {
        const s = /** @type {Record<string, unknown>} */ (satirlar[i] || {});
        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td>${i + 1}</td>
          <td><input data-alan="sth_stok_kod" value="${String(s.sth_stok_kod ?? "").replace(/"/g, "&quot;")}" /></td>
          <td><input data-alan="sth_miktar" type="number" step="any" value="${s.sth_miktar ?? ""}" /></td>
          <td><input data-alan="sth_tutar" type="number" step="any" value="${s.sth_tutar ?? ""}" /></td>
          <td><input data-alan="sth_birimfiyat" type="number" step="any" value="${s.sth_birimfiyat ?? ""}" /></td>
          <td><input data-alan="sth_vergi" type="number" step="any" value="${s.sth_vergi ?? ""}" /></td>`;
        irsaliyeKaydetOnayTbody.appendChild(tr);
      }
    }

    if (irsaliyeKaydetOnayOnayla) {
      irsaliyeKaydetOnayOnayla.disabled = false;
      irsaliyeKaydetOnayOnayla.textContent = "Onayla ve kaydet";
    }
    irsaliyeKaydetOnayModal.hidden = false;
    if (irsaliyeKaydetOnayInpCari) irsaliyeKaydetOnayInpCari.focus();
  });
}

function irsaliyeKaydetOnayModalFormOku() {
  /** @type {Record<string, unknown>[]} */
  const satirlar = [];
  if (irsaliyeKaydetOnayTbody) {
    for (const tr of irsaliyeKaydetOnayTbody.querySelectorAll("tr")) {
      /** @type {Record<string, unknown>} */
      const row = {};
      for (const inp of tr.querySelectorAll("input[data-alan]")) {
        const alan = inp.getAttribute("data-alan");
        if (!alan) continue;
        const ham = /** @type {HTMLInputElement} */ (inp).value;
        if (alan === "sth_stok_kod") row[alan] = String(ham || "").trim();
        else {
          const n = Number(String(ham).replace(",", ".").trim());
          if (Number.isFinite(n)) row[alan] = n;
        }
      }
      if (String(row.sth_stok_kod || "").trim()) satirlar.push(row);
    }
  }
  return {
    irsaliyeNo: String(irsaliyeKaydetOnayInpNo?.value ?? "").trim(),
    sth_cari_kodu: String(irsaliyeKaydetOnayInpCari?.value ?? "").trim(),
    sth_giris_depo_no: Number(irsaliyeKaydetOnayInpGirisDepo?.value ?? 1) || 1,
    sth_cikis_depo_no: Number(irsaliyeKaydetOnayInpCikisDepo?.value ?? 1) || 1,
    sth_evraktip: String(irsaliyeKaydetOnayInpEvraktip?.value ?? "13").trim() || "13",
    sth_tip: String(irsaliyeKaydetOnayInpTip?.value ?? "0").trim() || "0",
    sth_normal_iade: String(irsaliyeKaydetOnayInpIade?.value ?? "0").trim() || "0",
    sth_cins: String(irsaliyeKaydetOnayInpCins?.value ?? "0").trim() || "0",
    siparisHam: String(irsaliyeKaydetOnayInpSiparis?.value ?? "").trim(),
    satirlar,
  };
}

function irsaliyeKaydetOnayModalOnaylaTikla() {
  const alanlar = irsaliyeKaydetOnayModalFormOku();
  if (!alanlar.irsaliyeNo || !irsaliyeSeriSiraParse(alanlar.irsaliyeNo)) {
    alert("İrsaliye no SERİ-SIRA biçiminde olmalı (örn. CBC-106670).");
    return;
  }
  if (!alanlar.sth_cari_kodu) {
    alert("Cari kodu zorunludur.");
    return;
  }
  // Form okuyucu boş depoyu 1’e çeviriyor; «— Şube seçin —» seçiliyken onaylanmasın.
  if (!String(irsaliyeKaydetOnayInpGirisDepo?.value ?? "").trim()) {
    alert("Lütfen şubeyi (giriş deposu) seçin.");
    return;
  }
  const izinliDepo = IRSALIYE_GIRIS_DEPO_SECENEKLERI.some(
    (x) => x.no === alanlar.sth_giris_depo_no,
  );
  if (!izinliDepo) {
    alert("Lütfen şubeyi (giriş deposu) seçin.");
    return;
  }
  if (!alanlar.satirlar.length) {
    alert("En az bir stok satırı gerekli.");
    return;
  }
  for (let i = 0; i < alanlar.satirlar.length; i++) {
    const s = alanlar.satirlar[i];
    if (!(Number(s.sth_miktar) > 0)) {
      alert(`Satır ${i + 1}: miktar pozitif olmalı.`);
      return;
    }
    if (!(Number(s.sth_tutar) >= 0) || !Number.isFinite(Number(s.sth_tutar))) {
      alert(`Satır ${i + 1}: tutar geçerli olmalı.`);
      return;
    }
  }
  const coz = irsaliyeKaydetOnayResolver;
  irsaliyeKaydetOnayResolver = null;
  irsaliyeKaydetOnayModalKapat();
  if (coz) coz({ onaylandi: true, govde: alanlar });
}

/**
 * Mikro StokKaydetV2 (sunucu proxy) — yeni stok kartı; «stok kodu bulunamadı» sonrası.
 * İrsaliye akışında önce `stokKaydetOnayModalBekle`; `onayliGovde` ile çağrılır.
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: number }} auth
 * @param {ReturnType<typeof ublSatirOku> | null | undefined} k
 * @param {{ sto_kod: string, sto_isim?: string, bar_kodu?: string, sto_birim1_ad?: string, sto_anagrup_kod?: string, onayliGovde?: Record<string, unknown> }} secenekler
 */
async function mikroStokKaydetSatirdan(auth, k, secenekler) {
  const sto_kod = String(secenekler?.sto_kod ?? "").trim();
  if (!sto_kod || !auth?.kullaniciKodu) {
    return { basarili: false, hata: "sto_kod veya oturum eksik." };
  }
  if (stokKartAcmaEngelliMi(sto_kod)) {
    return {
      basarili: false,
      atlandi: true,
      hata: stokKartAcmaEngelMesaji(sto_kod),
    };
  }
  const stoIsimEngel = String(secenekler?.sto_isim ?? k?.urun ?? "").trim();
  if (stokKartAcmaIsimEngelliMi(stoIsimEngel)) {
    return {
      basarili: false,
      atlandi: true,
      hata: stokKartAcmaIsimEngelMesaji(stoIsimEngel),
    };
  }

  let govde;
  if (
    secenekler?.onayliGovde &&
    typeof secenekler.onayliGovde === "object" &&
    !Array.isArray(secenekler.onayliGovde)
  ) {
    govde = stokKaydetGovdeBirlestir(auth, secenekler.onayliGovde);
  } else {
    const taslakSon = await stokKaydetTaslakHazirla(auth, k, secenekler);
    if (!taslakSon.basarili) {
      return { basarili: false, hata: taslakSon.hata ?? "Stok taslak hazırlanamadı." };
    }
    govde = stokKaydetGovdeBirlestir(auth, taslakSon.taslak);
  }

  if (
    !String(govde.sto_kod ?? "").trim() ||
    !String(govde.sto_isim ?? "").trim() ||
    !String(govde.sto_birim1_ad ?? "").trim() ||
    !String(govde.sto_anagrup_kod ?? "").trim()
  ) {
    return {
      basarili: false,
      hata: "StokKaydet gövdesinde zorunlu alan eksik (kod, ad, birim, ana grup).",
    };
  }

  try {
    const r = await fetch(stokKaydetApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(govde),
    });
    const son = await r.json().catch(() => ({
      basarili: false,
      hata: "StokKaydet yanıtı okunamadı.",
    }));
    if (son.basarili) {
      stokListeOzetiTamponunuSifirla();
    }
    return son;
  } catch (e) {
    return { basarili: false, hata: String(e?.message || e) };
  }
}

/** Stok için istemci normalizasyonu — Mikro birim İSMİ (KG → KİLOGRAM vb.). */
function mikroCevirStokBirimAlan(ham) {
  let s =
    String(ham ?? "")
      .normalize("NFKC")
      .trim()
      .toLocaleUpperCase("tr-TR")
      .replace(/\s+/g, "") ?? "";
  if (!s) return "";
  /** @type {Record<string, string>} */
  const alias = {
    KG: "KİLOGRAM",
    KGM: "KİLOGRAM",
    KILOGRAM: "KİLOGRAM",
    KLG: "KİLOGRAM",
    GR: "GRAM",
    GRM: "GRAM",
    G: "GRAM",
    LT: "LİTRE",
    LTR: "LİTRE",
    L: "LİTRE",
    LITRE: "LİTRE",
    PK: "PAKET",
    PKT: "PAKET",
    KOLI: "KOLİ",
    COLI: "KOLİ",
    COLİ: "KOLİ",
  };
  if (alias[s]) s = alias[s];
  return s;
}

function mikroCevirStokAnagrupAlan(ham) {
  const raw = String(ham ?? "").trim();
  if (!raw) return "";
  if (/^(0[1-9]|1[0-8]|90|91|92|93)$/.test(raw)) return raw;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return "";
  if (n >= 1 && n <= 18) return String(n).padStart(2, "0");
  if (n >= 90 && n <= 93) return String(n);
  return "";
}

/**
 * Sunucu / Mikro JSON yanıtından insan tarafından okunabilir hata metni (üst düzey + result[0]).
 * @param {unknown} j
 */
function mikroApiJsonHataMetni(j) {
  if (!j || typeof j !== "object") return "";
  const O = /** @type {Record<string, unknown>} */ (j);
  /** @type {string[]} */
  const p = [];
  const push = (s) => {
    const t = String(s ?? "").trim();
    if (t) p.push(t);
  };
  push(O.hata);
  push(O.message);
  const derin = mikroDerinHataMetinleriTopla(O.yanit, 6);
  if (derin) push(derin);
  const yanit = O.yanit;
  if (yanit && typeof yanit === "object") {
    const Y = /** @type {Record<string, unknown>} */ (yanit);
    push(Y.hata);
    push(Y.message);
    const ra = Y.result;
    const r0 = Array.isArray(ra) ? ra[0] : null;
    if (r0 && typeof r0 === "object") {
      const R = /** @type {Record<string, unknown>} */ (r0);
      push(R.ErrorMessage);
      push(R.errorMessage);
      push(R.Mesaj);
      push(R.mesaj);
    }
  }
  const raTop = O.result;
  const rTop0 = Array.isArray(raTop) ? raTop[0] : null;
  if (rTop0 && typeof rTop0 === "object") {
    const R = /** @type {Record<string, unknown>} */ (rTop0);
    push(R.ErrorMessage);
    push(R.errorMessage);
  }
  return p.join(" — ");
}

/**
 * Mikro yanıt ağacında ErrorMessage / mesaj benzeri alanları düzleştirir (İrsaliye iç içe gövde).
 * @param {unknown} node
 * @param {number} [maxDepth]
 */
function mikroDerinHataMetinleriTopla(node, maxDepth = 5) {
  if (maxDepth <= 0 || node == null) return "";
  if (typeof node === "string") {
    const t = node.trim();
    return t.length > 2 ? t : "";
  }
  if (typeof node !== "object") return "";
  const O = /** @type {Record<string, unknown>} */ (node);
  /** @type {string[]} */
  const parcalar = [];
  for (const k of [
    "ErrorMessage",
    "errorMessage",
    "Mesaj",
    "mesaj",
    "Message",
    "message",
    "Hata",
    "hata",
    "Aciklama",
    "aciklama",
  ]) {
    const v = O[k];
    if (typeof v === "string" && v.trim()) parcalar.push(v.trim());
  }
  for (const v of Object.values(O)) {
    const ic = mikroDerinHataMetinleriTopla(v, maxDepth - 1);
    if (ic) parcalar.push(ic);
  }
  return parcalar.join(" — ");
}

/**
 * Mikro İrsaliye hata metninden stok / barkod kodu (örn. 8697911387959).
 * @param {string} metin
 */
function mikroIrsaliyeHatasindanStokKodu(metin) {
  const t = String(metin ?? "").trim();
  if (!t) return "";
  const mBas = /^(\d{8,14})\s*[.:,]?\s*Stok\s*kodu\s*bulunamad/i.exec(t);
  if (mBas) return mBas[1];
  const mSatir =
    /(?:satır|satir)\s*[.:]?\s*\d+\s*[.:]\s*(\d{8,14})\s*[.:]/i.exec(t);
  if (mSatir) return mSatir[1];
  const lower = t.toLocaleLowerCase("tr-TR");
  if (
    !lower.includes("stok") &&
    !lower.includes("hareket") &&
    !lower.includes("bulunamad") &&
    !lower.includes("kabul") &&
    !lower.includes("kaydedilemedi")
  )
    return "";
  /** @type {string[]} */
  const adaylar = [];
  const re = /\b(\d{8,14})\b/g;
  let m;
  while ((m = re.exec(t)) !== null) adaylar.push(m[1]);
  if (!adaylar.length) return "";
  adaylar.sort((a, b) => b.length - a.length);
  return adaylar[0];
}

/**
 * Mikro stok / kabul / hareket hatası gibi görünüyor mu (İrsaliye veya Gelen Kabul).
 * @param {unknown} metin
 */
function mikroHatasiStokKaynakliMi(metin) {
  const s = String(metin ?? "").toLocaleLowerCase("tr-TR");
  if (!s.trim()) return false;
  const anahtarTr = [
    "stok",
    "stok kodu bulunamadı",
    "stok kodu bulunamadi",
    "tanımsız",
    "tanimsiz",
    "bulunamadı",
    "bulunamadi",
    "kartı yok",
    "karti yok",
    "geçersiz stok",
    "gecersiz stok",
    "ürün",
    "urun",
    "tanımı yok",
    "tanimi yok",
    "depoda",
    "yetersiz",
    "kayıt kabul edilmedi",
    "kayit kabul edilmedi",
    "kabul edilmedi",
    "stok hareketi",
    "hareket kaydedilemedi",
    "kaydedilemedi",
    "hareketi kaydedilemedi",
  ];
  const anahtarEn = [
    "stock",
    "not found",
    "invalid item",
    "does not exist",
    "unknown item",
    "rejected",
  ];
  return (
    anahtarTr.some((x) => s.includes(x)) ||
    anahtarEn.some((x) => s.includes(x))
  );
}

function gelenFaturaKabulApiUrl() {
  return `${apiBaseUrl()}/api/gelen-faturalar-kabul`;
}

/** Mikro IrsaliyedenFaturaOlusturmaV2 köprüsü */
function irsaliyedenFaturaOlusturApiUrl() {
  return `${apiBaseUrl()}/api/irsaliyeden-fatura-olustur`;
}

function mikroJumpTopluBaglamaApiUrl() {
  return `${apiBaseUrl()}/api/mikro-jump-toplu-baglama`;
}

const JUMP_BAGLAMA_SON_LISTE_KEY = "ivmegida_jump_baglama_son_liste";

/**
 * @typedef {{
 *   gibIlkTarih: string,
 *   gibSonTarih: string,
 *   faturaBelgeNo: string,
 *   cariUnvan?: string,
 * }} JumpBaglamaFatura
 */

/**
 * @returns {JumpBaglamaFatura[]}
 */
function jumpBaglamaSonListeOku() {
  try {
    const raw = sessionStorage.getItem(JUMP_BAGLAMA_SON_LISTE_KEY);
    if (!raw) return [];
    const j = JSON.parse(raw);
    const liste = Array.isArray(j?.faturalar) ? j.faturalar : [];
    return liste
      .map((f) => ({
        gibIlkTarih: String(f?.gibIlkTarih ?? "").trim(),
        gibSonTarih: String(f?.gibSonTarih ?? "").trim(),
        faturaBelgeNo: mikroFaturaBelgeNoBuyukHarf(f?.faturaBelgeNo),
        cariUnvan: String(f?.cariUnvan ?? "").trim(),
      }))
      .filter((f) => f.gibIlkTarih && f.gibSonTarih && f.faturaBelgeNo);
  } catch {
    return [];
  }
}

/**
 * Mikro’da fatura belge no harfleri büyük olmalı (örn. ES12026000002729).
 * @param {unknown} no
 * @returns {string}
 */
function mikroFaturaBelgeNoBuyukHarf(no) {
  return String(no ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
}

/**
 * @param {JumpBaglamaFatura[]} faturalar
 */
function jumpBaglamaSonListeKaydet(faturalar) {
  const liste = (Array.isArray(faturalar) ? faturalar : [])
    .map((f) => ({
      gibIlkTarih: String(f?.gibIlkTarih ?? "").trim(),
      gibSonTarih: String(f?.gibSonTarih ?? "").trim(),
      faturaBelgeNo: mikroFaturaBelgeNoBuyukHarf(f?.faturaBelgeNo),
      cariUnvan: String(f?.cariUnvan ?? "").trim(),
    }))
    .filter((f) => f.gibIlkTarih && f.gibSonTarih && f.faturaBelgeNo);
  /** @type {Map<string, JumpBaglamaFatura>} */
  const map = new Map();
  for (const f of liste) map.set(f.faturaBelgeNo, f);
  const birlesik = [...map.values()];
  try {
    sessionStorage.setItem(
      JUMP_BAGLAMA_SON_LISTE_KEY,
      JSON.stringify({
        zaman: new Date().toISOString(),
        faturalar: birlesik,
      }),
    );
  } catch {
    /* */
  }
  jumpBaglamaYenidenButonunuGuncelle();
  return birlesik;
}

function jumpBaglamaYenidenButonunuGuncelle() {
  if (!gridJumpBaglamaYenidenBtn) return;
  const n = jumpBaglamaSonListeOku().length;
  const oturumOk = !!(oturum?.auth && oturum?.v >= 2);
  gridJumpBaglamaYenidenBtn.disabled = !oturumOk || n === 0 || kabulIslemAktifMi();
  gridJumpBaglamaYenidenBtn.title =
    n > 0
      ? `Son kabuldeki ${n} fatura için Mikro Jump bağlamayı yeniden başlat`
      : "Önce fatura kabul edin; bağlama listesi burada görünür";
}

function jumpBaglamaYenidenModalKapat() {
  if (jumpBaglamaYenidenModal) jumpBaglamaYenidenModal.hidden = true;
  if (jumpBaglamaYenidenDurum) {
    jumpBaglamaYenidenDurum.hidden = true;
    jumpBaglamaYenidenDurum.textContent = "";
    jumpBaglamaYenidenDurum.classList.remove(
      "cari-modal-durum-uyari",
      "cari-modal-durum-tamam",
    );
  }
}

function jumpBaglamaYenidenModalAc() {
  const liste = jumpBaglamaSonListeOku();
  if (!liste.length) {
    alert(
      "Yeniden bağlanacak fatura yok. Önce bir veya daha fazla fatura kabul edin.",
    );
    return;
  }
  if (!jumpBaglamaYenidenModal || !jumpBaglamaYenidenListe) return;
  jumpBaglamaYenidenListe.replaceChildren();
  for (const f of liste) {
    const li = document.createElement("li");
    li.className = "jump-yeniden-satir";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = true;
    cb.dataset.faturaNo = f.faturaBelgeNo;
    cb.setAttribute(
      "aria-label",
      `${f.faturaBelgeNo} bağlama listesinde`,
    );
    const metin = document.createElement("div");
    const no = document.createElement("div");
    no.className = "jump-yeniden-no";
    no.textContent = f.faturaBelgeNo;
    const meta = document.createElement("p");
    meta.className = "jump-yeniden-meta";
    const tarih =
      f.gibIlkTarih && f.gibSonTarih
        ? `${f.gibIlkTarih} – ${f.gibSonTarih}`
        : "";
    meta.textContent = [f.cariUnvan || "", tarih].filter(Boolean).join(" · ");
    metin.append(no, meta);
    li.append(cb, metin);
    jumpBaglamaYenidenListe.appendChild(li);
  }
  if (jumpBaglamaYenidenDurum) {
    jumpBaglamaYenidenDurum.hidden = true;
    jumpBaglamaYenidenDurum.textContent = "";
  }
  if (jumpBaglamaYenidenOnayla) jumpBaglamaYenidenOnayla.disabled = false;
  jumpBaglamaYenidenModal.hidden = false;
}

/**
 * @returns {JumpBaglamaFatura[]}
 */
function jumpBaglamaYenidenSecilenleriAl() {
  const kayitli = jumpBaglamaSonListeOku();
  /** @type {Set<string>} */
  const secili = new Set();
  if (jumpBaglamaYenidenListe) {
    for (const cb of jumpBaglamaYenidenListe.querySelectorAll(
      'input[type="checkbox"]',
    )) {
      if (cb instanceof HTMLInputElement && cb.checked) {
        const no = String(cb.dataset.faturaNo || "").trim();
        if (no) secili.add(no);
      }
    }
  }
  return kayitli.filter((f) => secili.has(f.faturaBelgeNo));
}

async function jumpBaglamaYenidenBaslat() {
  const secilen = jumpBaglamaYenidenSecilenleriAl();
  if (!secilen.length) {
    if (jumpBaglamaYenidenDurum) {
      jumpBaglamaYenidenDurum.hidden = false;
      jumpBaglamaYenidenDurum.classList.add("cari-modal-durum-uyari");
      jumpBaglamaYenidenDurum.classList.remove("cari-modal-durum-tamam");
      jumpBaglamaYenidenDurum.textContent =
        "En az bir fatura seçili olmalı.";
    }
    return;
  }
  if (kabulIslemAktifMi()) {
    alert("Devam eden bir kabul işlemi var; bitmesini bekleyin.");
    return;
  }
  if (jumpBaglamaYenidenOnayla) jumpBaglamaYenidenOnayla.disabled = true;
  if (jumpBaglamaYenidenDurum) {
    jumpBaglamaYenidenDurum.hidden = false;
    jumpBaglamaYenidenDurum.classList.remove(
      "cari-modal-durum-uyari",
      "cari-modal-durum-tamam",
    );
    jumpBaglamaYenidenDurum.textContent =
      "Mikro Jump kapatılıyor (açıksa) ve bağlama başlatılıyor…";
  }
  try {
    const r = await fetch(mikroJumpTopluBaglamaApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        faturalar: secilen,
        yenidenBaslat: true,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j?.basarili) {
      const msg =
        String(j?.hata || j?.mikroJump?.hata || "").trim() ||
        "Bağlama yeniden başlatılamadı.";
      if (jumpBaglamaYenidenDurum) {
        jumpBaglamaYenidenDurum.classList.add("cari-modal-durum-uyari");
        jumpBaglamaYenidenDurum.textContent = msg;
      }
      return;
    }
    jumpBaglamaSonListeKaydet(secilen);
    const adet = Number(j.faturaAdet) || secilen.length;
    const kapatildi = j?.mikroKapatma?.onceCalisiyordu
      ? j?.mikroKapatma?.kapandi
        ? "Mikro Jump kapatıldı; "
        : ""
      : "";
    if (jumpBaglamaYenidenDurum) {
      jumpBaglamaYenidenDurum.classList.add("cari-modal-durum-tamam");
      jumpBaglamaYenidenDurum.textContent =
        `${kapatildi}${adet} fatura için bağlama başlatıldı. Mikro Jump açılıp 360025 ile sırayla bağlanacak.`;
    }
    setTimeout(() => jumpBaglamaYenidenModalKapat(), 1600);
  } catch (e) {
    if (jumpBaglamaYenidenDurum) {
      jumpBaglamaYenidenDurum.classList.add("cari-modal-durum-uyari");
      jumpBaglamaYenidenDurum.textContent =
        e instanceof Error ? e.message : String(e);
    }
  } finally {
    if (jumpBaglamaYenidenOnayla) jumpBaglamaYenidenOnayla.disabled = false;
  }
}

/**
 * UBL bağlamından (İvme XML önbelleği) irsaliye numarası listesi.
 * @param {string} guid
 * @returns {string[]}
 */
function irsaliyeNoListesiXmlden(guid) {
  const g = String(guid ?? "").trim();
  const meta = asistanXmlMetaCache.get(g);
  const ir = meta?.irsaliyeler;
  if (!Array.isArray(ir)) return [];
  return ir.map((x) => String(x ?? "").trim()).filter(Boolean);
}

function faturaArsivApiUrl() {
  return `${apiBaseUrl()}/api/fatura-arsiv`;
}

function kabulRaporKaydetApiUrl() {
  return `${apiBaseUrl()}/api/kabul-rapor-kaydet`;
}

/**
 * İşlenen fatura özetini yerel SQLite arşivine yazar (sessiz; hata konsola düşer).
 * @param {Record<string, unknown>} payload guid dahil; kullaniciKodu eklenmez (oturumdan gelir).
 */
async function faturaArsivSunucuyaGonder(payload) {
  if (!oturum?.auth?.kullaniciKodu) return;
  try {
    const r = await fetch(faturaArsivApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: oturum.auth.kullaniciKodu,
        ...payload,
      }),
    });
    if (!r.ok) {
      const t = await r.text().catch(() => "");
      console.warn("[fatura-arsiv] HTTP", r.status, t.slice(0, 280));
    }
    void arsivKabulOzetYenile();
  } catch (e) {
    console.warn("[fatura-arsiv]", e);
  }
}

/**
 * Aşama durumunu kullanıcı diline çevirir.
 * @param {{ durum?: string, mesaj?: string } | null | undefined} asama
 * @param {string} bosMetin
 */
function kabulRaporAsamaMetni(asama, bosMetin) {
  const durum = String(asama?.durum || "").trim();
  const mesaj = String(asama?.mesaj || "").trim();
  if (durum === "tamam") return mesaj || "Tamamlandı.";
  if (durum === "atlandi") return mesaj || "Bu adım gerekmedi / atlandı.";
  if (durum === "hata") return mesaj || "Bu adımda hata oluştu.";
  if (durum === "beklemede") return mesaj || "Beklemede.";
  return mesaj || bosMetin;
}

/**
 * İrsaliye işlem adımlarından kullanıcıya gösterilecek detay satırlarını çıkarır.
 * @param {unknown[]} adimlarHam
 */
function kabulRaporDetaylariCikar(adimlarHam) {
  const adimlar = (Array.isArray(adimlarHam) ? adimlarHam : [])
    .map((x) => String(x ?? "").trim())
    .filter(Boolean);

  /** @type {Map<number, {
   *   satirNo: number,
   *   urunStok: string,
   *   alanlar: string,
   *   stokEski: string,
   *   stokYeni: string,
   *   miktarEski: string,
   *   miktarYeni: string,
   *   tutarEski: string,
   *   tutarYeni: string,
   *   birimFiyatEski: string,
   *   birimFiyatYeni: string,
   *   vergiEski: string,
   *   vergiYeni: string,
   * }>} */
  const guncMap = new Map();

  /** @type {{ satirNo: number, evrak: string, stok: string, miktar: string, satirNoMikro: string, tutar: string, birimFiyat: string, vergi: string, tarih: string }[]} */
  const ekleme = [];
  /** @type {Set<string>} */
  const eklemeSet = new Set();
  /** @type {{ stok: string, evrak: string, guid: string, api: string }[]} */
  const silme = [];
  /** @type {Set<string>} */
  const silmeSet = new Set();

  /**
   * @param {number} sn
   */
  function guncAl(sn) {
    const cur = guncMap.get(sn) || {
      satirNo: sn,
      urunStok: "",
      alanlar: "",
      stokEski: "",
      stokYeni: "",
      miktarEski: "",
      miktarYeni: "",
      tutarEski: "",
      tutarYeni: "",
      birimFiyatEski: "",
      birimFiyatYeni: "",
      vergiEski: "",
      vergiYeni: "",
    };
    guncMap.set(sn, cur);
    return cur;
  }

  for (const a of adimlar) {
    let m = a.match(
      /^\[Fazla Sql satır\]\s*silindi\s*—\s*stok=([^,]+),\s*evrak=([^,]+),\s*sth_Guid=([^,]+),\s*api=(.+)$/i,
    );
    if (m) {
      const stok = String(m[1] || "").trim();
      const evrak = String(m[2] || "").trim();
      const guid = String(m[3] || "").trim();
      const api = String(m[4] || "").trim();
      const anahtar = `${guid}|${stok}|${evrak}`;
      if (!silmeSet.has(anahtar)) {
        silmeSet.add(anahtar);
        silme.push({ stok, evrak, guid, api });
      }
      continue;
    }

    m = a.match(
      /^\[Kod değişimi\]\s*Satır\s+(\d+)(?:\/\d+)?:\s*(?:IrsaliyeDuzeltV2\s*—\s*)?(.+)$/i,
    );
    if (m) {
      const sn = Number(m[1]) || 0;
      const govde = String(m[2] || "").trim().replace(/\.$/, "");
      const cur = guncAl(sn);
      const st =
        govde.match(/stok\s*«([^»]*)»\s*→\s*«([^»]*)»/i) ||
        govde.match(/«([^»]*)»\s*→\s*«([^»]*)»/);
      if (st) {
        cur.stokEski = String(st[1] || "").trim() || cur.stokEski;
        cur.stokYeni = String(st[2] || "").trim() || cur.stokYeni;
        if (!cur.urunStok) cur.urunStok = cur.stokYeni || cur.stokEski;
      }
      const alanParca = st
        ? `stok «${cur.stokEski || "—"}» → «${cur.stokYeni || "—"}»`
        : govde.slice(0, 180);
      if (alanParca && !String(cur.alanlar || "").includes(alanParca)) {
        cur.alanlar = [cur.alanlar, alanParca].filter(Boolean).join("; ");
      }
      continue;
    }

    m = a.match(
      /^Satır\s+(\d+)\s+karşılaştırma:\s*stok Xml«([^»]*)»\/Mikro«([^»]*)»=([^;]+);\s*miktar\s+([^/]+)\/([^=]+)=([^;]+);\s*tutar\s+([^/]+)\/([^=]+)=([^;]+);\s*bf\s+([^/]+)\/([^=]+)=([^;]+);\s*vergi\s+([^/]+)\/([^=]+)=([^;.]+)/i,
    );
    if (m) {
      const sn = Number(m[1]) || 0;
      const stokFark = /fark/i.test(m[4]);
      const miktarFark = /fark/i.test(m[7]);
      const tutarFark = /fark/i.test(m[10]);
      const bfFark = /fark/i.test(m[13]);
      const vergiFark = /fark/i.test(m[16]);
      if (stokFark || miktarFark || tutarFark || bfFark || vergiFark) {
        const cur = guncAl(sn);
        if (stokFark) {
          cur.stokEski = String(m[3] || "").trim() || cur.stokEski;
          cur.stokYeni = String(m[2] || "").trim() || cur.stokYeni;
        }
        if (miktarFark) {
          cur.miktarEski = String(m[6] || "").trim() || cur.miktarEski;
          cur.miktarYeni = String(m[5] || "").trim() || cur.miktarYeni;
        }
        if (tutarFark) {
          cur.tutarEski = String(m[9] || "").trim() || cur.tutarEski;
          cur.tutarYeni = String(m[8] || "").trim() || cur.tutarYeni;
        }
        if (bfFark) {
          cur.birimFiyatEski = String(m[12] || "").trim() || cur.birimFiyatEski;
          cur.birimFiyatYeni = String(m[11] || "").trim() || cur.birimFiyatYeni;
        }
        if (vergiFark) {
          cur.vergiEski = String(m[15] || "").trim() || cur.vergiEski;
          cur.vergiYeni = String(m[14] || "").trim() || cur.vergiYeni;
        }
      }
      continue;
    }

    m = a.match(
      /^(?:\[Kod değişimi\]\s*)?Satır\s+(\d+)\/\d+:\s*(?:«([^»]*)»\s*)?(?:XML kaynak düzeltme|IrsaliyeDuzeltV2)\s*—\s*(.+)\.?$/i,
    );
    if (m) {
      const sn = Number(m[1]) || 0;
      const urunStok = String(m[2] || "").trim() || "—";
      const alanlar = String(m[3] || "").trim().replace(/\.$/, "");
      const cur = guncAl(sn);
      if (urunStok && urunStok !== "—" && !cur.urunStok) cur.urunStok = urunStok;
      if (urunStok && urunStok !== "—" && !cur.stokYeni) cur.stokYeni = urunStok;
      if (alanlar) {
        cur.alanlar = [cur.alanlar, alanlar].filter(Boolean).join("; ");
        const st = alanlar.match(/stok\s*«([^»]*)»\s*→\s*«([^»]*)»/i);
        if (st) {
          cur.stokEski = String(st[1] || "").trim() || cur.stokEski;
          cur.stokYeni = String(st[2] || "").trim() || cur.stokYeni;
        }
        const tut = alanlar.match(/tutar\s+([^\s→;]+)\s*→\s*([^\s;]+)/i);
        if (tut) {
          cur.tutarEski = String(tut[1] || "").trim() || cur.tutarEski;
          cur.tutarYeni = String(tut[2] || "").trim() || cur.tutarYeni;
        }
        const bf = alanlar.match(/\bbf\s+([^\s→;]+)\s*→\s*([^\s;]+)/i);
        if (bf) {
          cur.birimFiyatEski = String(bf[1] || "").trim() || cur.birimFiyatEski;
          cur.birimFiyatYeni = String(bf[2] || "").trim() || cur.birimFiyatYeni;
        }
        const vg = alanlar.match(/vergi\s+([^\s→;]+)\s*→\s*([^\s;]+)/i);
        if (vg) {
          cur.vergiEski = String(vg[1] || "").trim() || cur.vergiEski;
          cur.vergiYeni = String(vg[2] || "").trim() || cur.vergiYeni;
        }
      }
      continue;
    }

    m = a.match(
      /^\[Eksik satır\]\s*Satır\s+(\d+):\s*eklendi\s*—\s*evrak=([^,]+),\s*sth_satirno=([^,]+),\s*sth_stok_kod=([^,]+),\s*sth_miktar=([^,]+),\s*sth_tutar=([^,]+),\s*sth_birimfiyat=([^,]+),\s*sth_vergi=([^,]+),\s*sth_tarih=([^,]+),\s*yeni sth_Guid=/i,
    );
    if (m) {
      const sn = Number(m[1]) || 0;
      const evrak = String(m[2] || "").trim();
      const satirNoMikro = String(m[3] || "").trim();
      const stok = String(m[4] || "").trim();
      const miktar = String(m[5] || "").trim();
      const tutar = String(m[6] || "").trim();
      const birimFiyat = String(m[7] || "").trim();
      const vergi = String(m[8] || "").trim();
      const tarih = String(m[9] || "").trim();
      const anahtar = `${sn}|${evrak}|${satirNoMikro}|${stok}|${miktar}|${tutar}|${birimFiyat}|${vergi}|${tarih}`;
      if (!eklemeSet.has(anahtar)) {
        eklemeSet.add(anahtar);
        ekleme.push({
          satirNo: sn,
          evrak,
          stok,
          miktar,
          satirNoMikro,
          tutar,
          birimFiyat,
          vergi,
          tarih,
        });
      }
    }
  }

  const guncelleme = [...guncMap.values()].filter(
    (g) =>
      (g.alanlar ||
        g.stokEski ||
        g.miktarEski ||
        g.tutarEski ||
        g.birimFiyatEski ||
        g.vergiEski) &&
      !raporKurusGuncellemesiGizlensinMi(g),
  );
  return { guncelleme, ekleme, silme };
}

/**
 * Günlük Excel için yapısal kabul özeti.
 * @param {Record<string, unknown>} sonuc
 */
function kabulRaporYapisiOlustur(sonuc) {
  const oz =
    sonuc?.kabulOzeti && typeof sonuc.kabulOzeti === "object"
      ? /** @type {Record<string, unknown>} */ (sonuc.kabulOzeti)
      : {};
  const as =
    sonuc?.asamalar && typeof sonuc.asamalar === "object"
      ? /** @type {Record<string, { durum?: string, mesaj?: string }>} */ (
        sonuc.asamalar
      )
      : {};
  const adimlar = Array.isArray(sonuc?.islemAdimlari) ? sonuc.islemAdimlari : [];
  const detaylar = kabulRaporDetaylariCikar(adimlar);
  const irSatirlar = Array.isArray(sonuc?.irsaliyeSatirOzeti)
    ? /** @type {Record<string, unknown>[]} */ (sonuc.irsaliyeSatirOzeti)
    : Array.isArray(oz.irsaliyeSatirOzeti)
      ? /** @type {Record<string, unknown>[]} */ (oz.irsaliyeSatirOzeti)
      : [];
  const stokListe = Array.isArray(sonuc?.stokKartlariEklenen)
    ? sonuc.stokKartlariEklenen
    : Array.isArray(oz.stokKartlariEklenen)
      ? oz.stokKartlariEklenen
      : [];

  /** @type {Map<number, Record<string, unknown>>} */
  const guncMap = new Map();
  for (const d of detaylar.guncelleme) {
    guncMap.set(d.satirNo, { ...d, urun: d.urunStok });
  }
  for (const r of irSatirlar) {
    const durum = String(r.irsaliyeDurum || "");
    if (durum !== "guncellendi" && durum !== "stok_guncellendi") continue;
    const sn = Number(r.satirNo) || 0;
    const cur = guncMap.get(sn) || { satirNo: sn };
    if (!cur.urun) cur.urun = String(r.urun || "").trim();
    if (!cur.stokYeni) cur.stokYeni = String(r.stokKodu || "").trim();
    if (!cur.stokEski) cur.stokEski = String(r.mikroStokKodu || "").trim();
    if (cur.miktarYeni == null || cur.miktarYeni === "") {
      cur.miktarYeni = r.miktar != null ? String(r.miktar) : "";
    }
    if (cur.miktarEski == null || cur.miktarEski === "") {
      cur.miktarEski = r.mikroMiktar != null ? String(r.mikroMiktar) : "";
    }
    if (cur.tutarYeni == null || cur.tutarYeni === "") {
      cur.tutarYeni = r.faturaTutarHaric != null ? String(r.faturaTutarHaric) : "";
    }
    if (cur.tutarEski == null || cur.tutarEski === "") {
      cur.tutarEski = r.mikroTutar != null ? String(r.mikroTutar) : "";
    }
    if (cur.birimFiyatYeni == null || cur.birimFiyatYeni === "") {
      cur.birimFiyatYeni =
        r.faturaBirimFiyat != null ? String(r.faturaBirimFiyat) : "";
    }
    if (cur.birimFiyatEski == null || cur.birimFiyatEski === "") {
      cur.birimFiyatEski =
        r.mikroBirimFiyat != null ? String(r.mikroBirimFiyat) : "";
    }
    if (cur.vergiYeni == null || cur.vergiYeni === "") {
      cur.vergiYeni = r.faturaVergi != null ? String(r.faturaVergi) : "";
    }
    if (cur.vergiEski == null || cur.vergiEski === "") {
      cur.vergiEski = r.mikroVergi != null ? String(r.mikroVergi) : "";
    }
    guncMap.set(sn, cur);
  }

  const urunBySatir = new Map();
  for (const r of irSatirlar) {
    const sn = Number(r.satirNo) || 0;
    if (sn && r.urun) urunBySatir.set(sn, String(r.urun).trim());
  }
  const eklenenSatirlar = detaylar.ekleme.map((e) => ({
    ...e,
    urun: urunBySatir.get(e.satirNo) || "",
  }));
  const silinenSatirlar = Array.isArray(detaylar.silme) ? detaylar.silme : [];

  const fve = sonuc?.faturaVeEvrak || oz.faturaVeEvrak;
  const mikroIc = sonuc?.mikroIcEvrak || oz.mikroIcEvrak;
  const guid = String(sonuc?.guid || "").trim();

  return {
    faturaNo: String(sonuc?.eFaturaID || "").trim(),
    guid,
    cari: String(sonuc?.cariUnvan || "").trim(),
    sube: String(sonuc?.subeAdi || "").trim(),
    faturaTipi: String(sonuc?.faturaTipi || "").trim(),
    kabulZamani: new Date().toISOString(),
    irsaliyeNolar: irsaliyeNoListesiXmlden(guid),
    evrak:
      fve && typeof fve === "object" && !Array.isArray(fve) ? fve : null,
    mikroIcEvrak:
      mikroIc && typeof mikroIc === "object" && !Array.isArray(mikroIc)
        ? mikroIc
        : null,
    asamalar: {
      irsaliye: as.irsaliye || null,
      evrak: as.evrak || null,
      gibKabul: as.gibKabul || null,
    },
    guncellenenSatirlar: [...guncMap.values()].filter(
      (r) => !raporKurusGuncellemesiGizlensinMi(r),
    ),
    eklenenSatirlar,
    silinenSatirlar,
    yeniStokKartlari: stokListe,
    islemAdimlari: adimlar,
    irsaliyeSatirOzeti: irSatirlar,
  };
}

/**
 * Kullanıcıya yönelik kabul raporu metni (teknik API/SQL satırı yok).
 * @param {Record<string, unknown>} sonuc
 */
function kabulRaporMetniOlustur(sonuc) {
  const tarih = new Date().toLocaleString("tr-TR");
  const oz =
    sonuc?.kabulOzeti && typeof sonuc.kabulOzeti === "object"
      ? /** @type {Record<string, unknown>} */ (sonuc.kabulOzeti)
      : {};
  const as =
    sonuc?.asamalar && typeof sonuc.asamalar === "object"
      ? /** @type {Record<string, { durum?: string, mesaj?: string }>} */ (
        sonuc.asamalar
      )
      : {};

  const irSatirlar = Array.isArray(sonuc?.irsaliyeSatirOzeti)
    ? /** @type {Record<string, unknown>[]} */ (sonuc.irsaliyeSatirOzeti)
    : Array.isArray(oz.irsaliyeSatirOzeti)
      ? /** @type {Record<string, unknown>[]} */ (oz.irsaliyeSatirOzeti)
      : [];
  const stokListe = Array.isArray(sonuc?.stokKartlariEklenen)
    ? /** @type {{ kod?: string, ad?: string, barkod?: string }[]} */ (
      sonuc.stokKartlariEklenen
    )
    : Array.isArray(oz.stokKartlariEklenen)
      ? /** @type {{ kod?: string, ad?: string, barkod?: string }[]} */ (
        oz.stokKartlariEklenen
      )
      : [];
  const irSay =
    Number(sonuc?.irsaliyeGuncellenenSatir ?? oz.irsaliyeGuncellenenSatir ?? 0) ||
    0;
  const adimlar = Array.isArray(sonuc?.islemAdimlari) ? sonuc.islemAdimlari : [];
  const detaylar = kabulRaporDetaylariCikar(adimlar);

  const irGuncellenen = irSatirlar.filter(
    (r) => {
      const d = String(r.irsaliyeDurum || "");
      if (d !== "guncellendi" && d !== "stok_guncellendi") return false;
      return !raporKurusGuncellemesiGizlensinMi(r);
    },
  );
  const irZatenDogru = irSatirlar.filter(
    (r) => String(r.irsaliyeDurum || "") === "zaten_dogru",
  );
  const irNolar = irsaliyeNoListesiXmlden(String(sonuc?.guid || "").trim());

  /** @type {string[]} */
  const satirlar = [
    "FATURA KABUL RAPORU",
    `Tarih: ${tarih}`,
    `e-Fatura no: ${String(sonuc?.eFaturaID || "").trim() || "—"}`,
    `İrsaliye no: ${irNolar.length ? irNolar.join(", ") : "—"}`,
    `Cari: ${String(sonuc?.cariUnvan || "").trim() || "—"}`,
    `Şube: ${String(sonuc?.subeAdi || "").trim() || "—"}`,
    `Fatura tipi: ${String(sonuc?.faturaTipi || "").trim() || "—"}`,
    "",
    "NE YAPILDI?",
    `- İrsaliye: ${kabulRaporAsamaMetni(as.irsaliye, "İrsaliye adımı uygulanmadı.")}`,
    `- Alış faturası / evrak: ${kabulRaporAsamaMetni(as.evrak, "Evrak adımı uygulanmadı.")}`,
    `- Fatura kabulü: ${kabulRaporAsamaMetni(as.gibKabul, "Kabul adımı uygulanmadı.")}`,
  ];

  const fve = sonuc?.faturaVeEvrak || oz.faturaVeEvrak;
  if (fve && typeof fve === "object" && !Array.isArray(fve)) {
    const fv = /** @type {Record<string, unknown>} */ (fve);
    const gosterim = String(fv.gosterim ?? "").trim();
    const bel = String(fv.belgeNo ?? sonuc?.eFaturaID ?? "").trim();
    const ser = String(fv.evrakno_seri ?? "").trim();
    const sira = String(fv.evrakno_sira ?? "").trim();
    if (gosterim) {
      satirlar.push(`- Oluşan evrak: ${gosterim}`);
    } else if (bel && ser && sira) {
      satirlar.push(`- Oluşan evrak: ${bel} → ${ser} - ${sira}`);
    }
  }
  const mikroIc = sonuc?.mikroIcEvrak || oz.mikroIcEvrak;
  if (mikroIc && typeof mikroIc === "object" && !Array.isArray(mikroIc)) {
    const mi = /** @type {Record<string, unknown>} */ (mikroIc);
    const g =
      String(mi.gosterim || "").trim() ||
      `${String(mi.seri || "—")} / ${String(mi.siraMetin ?? mi.sira ?? "—")}`;
    if (g && g !== "— / —") {
      satirlar.push(`- Mikro takip no: ${g}`);
    }
  }

  const silinenListeOzet = Array.isArray(detaylar.silme) ? detaylar.silme : [];
  satirlar.push("", "İRSALİYEDE YAPILAN DEĞİŞİKLİKLER");
  if (
    irGuncellenen.length > 0 ||
    irZatenDogru.length > 0 ||
    detaylar.ekleme.length > 0 ||
    silinenListeOzet.length > 0
  ) {
    if (silinenListeOzet.length > 0) {
      satirlar.push(
        `- ${silinenListeOzet.length} fazla kalem irsaliyeden silindi.`,
      );
    }
    if (detaylar.ekleme.length > 0) {
      satirlar.push(
        `- ${detaylar.ekleme.length} eksik kalem irsaliyeye eklendi.`,
      );
    }
    if (irGuncellenen.length > 0 || detaylar.guncelleme.length > 0) {
      const n = Math.max(irGuncellenen.length, detaylar.guncelleme.length);
      satirlar.push(
        `- ${n} kalemde miktar / fiyat / stok düzeltmesi yapıldı.`,
      );
    }
    if (irZatenDogru.length > 0) {
      satirlar.push(
        `- ${irZatenDogru.length} kalem zaten doğruydu; değişiklik yapılmadı.`,
      );
    }
  } else if (irSay > 0) {
    satirlar.push(`- Toplam ${irSay} irsaliye kalemi işlendi.`);
  } else {
    satirlar.push(
      "- Bu işlemde irsaliye satırında düzeltme yapılmadı veya irsaliye adımı yoktu.",
    );
  }

  if (irGuncellenen.length > 0) {
    satirlar.push("", "Güncellenen kalemler:");
    for (const r of irGuncellenen.slice(0, 40)) {
      const sn = String(r.satirNo ?? "—");
      const urun = String(r.urun || "").trim() || "Ürün";
      const stok = String(r.stokKodu || "").trim() || "—";
      const miktar = r.miktar != null ? String(r.miktar) : "—";
      let fiyatNot = "";
      const mF = Number(r.mikroBirimFiyat);
      const fF = Number(r.faturaBirimFiyat);
      if (Number.isFinite(mF) && Number.isFinite(fF) && Math.abs(mF - fF) > 0.0001) {
        fiyatNot = ` (birim fiyat: ${analizFormatTRYTam(mF)} → ${analizFormatTRYTam(fF)})`;
      }
      satirlar.push(
        `  • Satır ${sn}: ${urun} · stok ${stok} · miktar ${miktar}${fiyatNot}`,
      );
    }
    if (irGuncellenen.length > 40) {
      satirlar.push(`  • … ve ${irGuncellenen.length - 40} kalem daha`);
    }
  }

  if (detaylar.guncelleme.length > 0) {
    satirlar.push("", "GÜNCELLEME DETAYI (ÖNCE → SONRA)");
    for (const d of detaylar.guncelleme.slice(0, 60)) {
      satirlar.push(
        `- Satır ${d.satirNo} (${d.urunStok}): ${d.alanlar}`,
      );
    }
    if (detaylar.guncelleme.length > 60) {
      satirlar.push(`- … ve ${detaylar.guncelleme.length - 60} güncelleme daha`);
    }
  }

  if (detaylar.ekleme.length > 0) {
    satirlar.push("", "EKLENEN KALEMLER (TÜM ALANLAR)");
    for (const d of detaylar.ekleme.slice(0, 60)) {
      satirlar.push(
        `- Satır ${d.satirNo}: evrak=${d.evrak}, sth_satirno=${d.satirNoMikro}, sth_stok_kod=${d.stok}, sth_miktar=${d.miktar}, sth_tutar=${d.tutar}, sth_birimfiyat=${d.birimFiyat}, sth_vergi=${d.vergi}, sth_tarih=${d.tarih}`,
      );
    }
    if (detaylar.ekleme.length > 60) {
      satirlar.push(`- … ve ${detaylar.ekleme.length - 60} eklenen kalem daha`);
    }
  }

  const silinenListe = Array.isArray(detaylar.silme) ? detaylar.silme : [];
  if (silinenListe.length > 0) {
    satirlar.push("", "SİLİNEN KALEMLER (FAZLA SQL SATIR)");
    for (const d of silinenListe.slice(0, 60)) {
      satirlar.push(
        `- Stok ${d.stok || "—"} · evrak ${d.evrak || "—"} · GUID ${String(d.guid || "").slice(0, 8)}… · API ${d.api || "—"}`,
      );
    }
    if (silinenListe.length > 60) {
      satirlar.push(`- … ve ${silinenListe.length - 60} silinen kalem daha`);
    }
  }

  satirlar.push("", "YENİ AÇILAN STOK KARTLARI");
  if (stokListe.length > 0) {
    for (const s of stokListe) {
      const kod = String(s.kod || "").trim() || "—";
      const ad = String(s.ad || "").trim() || "—";
      const bar = String(s.barkod || "").trim();
      satirlar.push(
        bar ? `- ${kod} — ${ad} (barkod: ${bar})` : `- ${kod} — ${ad}`,
      );
    }
  } else {
    satirlar.push("- Bu işlemde yeni stok kartı açılmadı.");
  }

  const { ozet } = islemAdimlariniKullaniciOzetineCevir(adimlar);
  if (ozet.length > 0) {
    satirlar.push("", "KISA ÖZET");
    for (const x of ozet) satirlar.push(`- ${x}`);
  }

  satirlar.push(
    "",
    "Bu rapor, kabul sırasında irsaliye ve evrakta yapılan değişikliklerin özetidir.",
  );
  return satirlar.join("\n");
}

/**
 * Başarılı kabul raporunu kalıcılaştırır (Bunny CDN + arşiv meta).
 * @param {Awaited<ReturnType<typeof tekFaturaTamKabulIsle>>} sonuc
 */
async function kabulRaporunuKaliciKaydet(sonuc) {
  if (!oturum?.auth?.kullaniciKodu || !sonuc?.basarili || !sonuc?.guid) return;
  const guid = String(sonuc.guid).trim();
  const islem = (async () => {
    try {
      console.info(
        `[ivmegida][kabul-rapor] başlatıldı: ${guid.slice(0, 8)}… / ${String(sonuc.eFaturaID || "—")}`,
      );
      const raporMetin = kabulRaporMetniOlustur(sonuc);
      const raporYapi = kabulRaporYapisiOlustur(sonuc);
      const r = await fetch(kabulRaporKaydetApiUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kullaniciKodu: oturum.auth.kullaniciKodu,
          guid,
          eFaturaID: sonuc.eFaturaID,
          raporBaslik: `Fatura kabul raporu — ${sonuc.eFaturaID || guid}`,
          raporMetin,
          raporYapi,
          topluKabul: sonuc?.telegramSustur === true,
        }),
      });
      if (!r.ok) {
        const t = await r.text().catch(() => "");
        console.warn("[kabul-rapor] HTTP", r.status, t.slice(0, 320));
        return;
      }
      const j = await r.json().catch(() => ({}));
      const htmlUrl = String(j?.rapor?.bunny?.htmlUrl || "").trim();
      console.info(
        `[ivmegida][kabul-rapor] tamam: ${guid.slice(0, 8)}…` +
          (htmlUrl ? ` (${htmlUrl})` : ""),
      );
    } catch (e) {
      console.warn("[kabul-rapor]", e);
    }
  })();
  kabulRaporKayitBekleyen.set(guid, islem);
  try {
    await islem;
  } finally {
    if (kabulRaporKayitBekleyen.get(guid) === islem) {
      kabulRaporKayitBekleyen.delete(guid);
    }
  }
}

/**
 * @param {string[]} guidler
 */
async function kabulRaporKayitlariniBekle(guidler) {
  const liste = (Array.isArray(guidler) ? guidler : [])
    .map((g) => String(g || "").trim())
    .filter(Boolean);
  /** @type {Promise<unknown>[]} */
  const bekleyen = [];
  for (const g of liste) {
    const p = kabulRaporKayitBekleyen.get(g);
    if (p) bekleyen.push(p);
  }
  if (bekleyen.length) await Promise.allSettled(bekleyen);
}

function istanbulBugunYmd() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * Kabul özeti modalındaki «Raporu İndir» butonunu bu GUID’lere bağlar.
 * @param {string[]} guidler
 */
function kabulOzetRaporIndirBtnAyarla(guidler) {
  const liste = [
    ...new Set(
      (Array.isArray(guidler) ? guidler : [])
        .map((g) => String(g || "").trim())
        .filter(Boolean),
    ),
  ];
  kabulOzetRaporGuidler = liste;
  if (!kabulOzetRaporIndirBtn) return;
  const varMi = liste.length > 0;
  kabulOzetRaporIndirBtn.hidden = !varMi;
  kabulOzetRaporIndirBtn.disabled = !varMi;
  kabulOzetRaporIndirBtn.textContent =
    liste.length > 1 ? `Raporu İndir (${liste.length})` : "Raporu İndir";
}

async function kabulOzetRaporunuIndir() {
  if (!oturum?.auth?.kullaniciKodu) {
    alert("Oturum bilgisi yok. Giriş sayfasından tekrar deneyin.");
    return;
  }
  const guidler = kabulOzetRaporGuidler.slice();
  if (!guidler.length) {
    alert("İndirilecek kabul edilmiş fatura yok.");
    return;
  }
  if (kabulOzetRaporIndirBtn) {
    kabulOzetRaporIndirBtn.disabled = true;
    kabulOzetRaporIndirBtn.textContent = "Hazırlanıyor…";
  }
  try {
    await kabulRaporKayitlariniBekle(guidler);
    const tarih = istanbulBugunYmd();
    const u = new URL("/api/gunluk-kabul-excel", apiFetchOrigin());
    u.searchParams.set("kullaniciKodu", oturum.auth.kullaniciKodu);
    u.searchParams.set("tarih", tarih);
    u.searchParams.set("guidler", guidler.join(","));
    const r = await fetch(u.href);
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (
      !r.ok ||
      (!ct.includes("spreadsheetml") &&
        !ct.includes("octet-stream") &&
        !ct.includes("excel"))
    ) {
      let msg = "Excel raporu alınamadı.";
      try {
        const j = await r.json();
        if (typeof j.hata === "string" && j.hata) msg = j.hata;
      } catch {
        /* */
      }
      alert(msg);
      return;
    }
    const blob = await r.blob();
    const ad =
      r.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ||
      `kabul-raporu-${tarih}-${guidler.length}fatura.xlsx`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = ad;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch (e) {
    alert(e instanceof Error ? e.message : String(e));
  } finally {
    if (kabulOzetRaporIndirBtn) {
      kabulOzetRaporIndirBtn.disabled = kabulOzetRaporGuidler.length === 0;
      kabulOzetRaporIndirBtn.textContent =
        kabulOzetRaporGuidler.length > 1
          ? `Raporu İndir (${kabulOzetRaporGuidler.length})`
          : "Raporu İndir";
    }
  }
}

/**
 * @param {string} guid
 * @param {Document} doc
 * @param {string} kaynak
 * @param {{ eFaturaID?: string, cariUnvan?: string, faturaTipi?: string, subeAdiFromDataset?: string }} kartMeta
 * @param {Record<string, unknown>} [ekstra]
 */
function docIleArsivPayload(guid, doc, kaynak, kartMeta, ekstra = {}) {
  const root = doc.documentElement;
  const irsaliyeler = irsaliyeNumaralariniTopla(doc);
  const siparisler = siparisNumaralariniTopla(doc);
  const sm = siparislerdenSubeOzeti(siparisler, irsaliyeler);
  const ds = String(kartMeta?.subeAdiFromDataset ?? "").trim();
  const subeAdi = ds || sm.subeAdi || "";
  return {
    guid,
    eFaturaID: String(kartMeta?.eFaturaID ?? "").trim(),
    cariUnvan: String(kartMeta?.cariUnvan ?? "").trim(),
    faturaTipi: String(kartMeta?.faturaTipi ?? "").trim(),
    issueDateIso: ublFaturaIssueDateIso(doc),
    subeAdi,
    kalemler: tumInvoiceLine(root).map(ublSatirOku),
    irsaliyeler,
    siparisler,
    legalMonetary: legalMonetaryToplamlari(doc),
    kaynak,
    ...ekstra,
  };
}

/**
 * İrsaliye Mikro güncellemesi başarılı olduktan sonra kartta «fatura kabul» kutusunu gösterir.
 * @param {HTMLElement} card
 */
function faturaKabulAlaniniGoster(card) {
  const wrap = card.querySelector('[data-ek="fatura-kabul-wrap"]');
  const btn = card.querySelector('button[data-ac="fatura-kabul"]');
  if (!wrap || !btn) return;
  card.dataset.kabulMikroHazir = "1";
  wrap.hidden = false;
  btn.disabled = false;
  btn.textContent = "Fatura kabul";
}

/**
 * StokKaydet özeti — aynı sto_kod tekrarını önler.
 * @param {{ kod: string, ad: string, barkod?: string }[]} liste
 */
function stokKartOzetiEkleBenzersiz(liste, kod, ad, barkod) {
  const k = String(kod ?? "").trim();
  if (!k || !Array.isArray(liste)) return;
  if (liste.some((x) => x.kod === k)) return;
  /** @type {{ kod: string, ad: string, barkod?: string }} */
  const o = {
    kod: k,
    ad: String(ad ?? "").trim() || `Ürün (${k})`,
  };
  const b = String(barkod ?? "").trim();
  if (b) o.barkod = b;
  liste.push(o);
}

/** @param {{ kod: string, ad: string, barkod?: string }[]} [a] @param {{ kod: string, ad: string, barkod?: string }[]} [b] */
function stokKartOzetiBirlestir(a, b) {
  const out = [];
  for (const x of a || []) stokKartOzetiEkleBenzersiz(out, x.kod, x.ad, x.barkod);
  for (const x of b || []) stokKartOzetiEkleBenzersiz(out, x.kod, x.ad, x.barkod);
  return out;
}

/**
 * Ham işlem günlüğünü kullanıcının okuyacağı kısa özet satırlarına çevirir.
 * Tekrarlayan satır loglarını birleştirir; SQL/API ham metnini gizler.
 * @param {unknown[]} adimlarHam
 * @returns {{ ozet: string[], hamSayisi: number }}
 */
function islemAdimlariniKullaniciOzetineCevir(adimlarHam) {
  const adimlar = (Array.isArray(adimlarHam) ? adimlarHam : [])
    .map((x) => String(x ?? "").trim())
    .filter(Boolean);
  if (adimlar.length === 0) return { ozet: [], hamSayisi: 0 };

  /** @type {string[]} */
  const ozet = [];
  let uyumluSatir = 0;
  let guncellenenSatir = 0;
  let stokKodGuncellenen = 0;
  let fazlaSatirSilinen = 0;
  let stokKartAcilan = 0;
  let eksikSatirEklenen = 0;
  let eksikSatirBasarisiz = 0;
  let irsaliyeKaydetOk = false;
  let irsaliyeKaydetFail = "";
  let sqlSatirSayisi = null;
  let xmlKalemSayisi = null;
  let irsaliyeNoListesi = "";
  /** @type {string[]} */
  const hatalar = [];
  /** @type {string[]} */
  const uyarilar = [];
  /** @type {string[]} */
  const digerOnemli = [];

  for (const a of adimlar) {
    let m;

    if (
      (m = a.match(
        /e-Belge XML alındı\s*—\s*(\d+)\s*InvoiceLine/i,
      ))
    ) {
      xmlKalemSayisi = Number(m[1]);
      continue;
    }

    if (/\[Fazla Sql satır\]\s*silindi\s*—/i.test(a)) {
      fazlaSatirSilinen++;
      continue;
    }
    if (/\[Kod değişimi\]/i.test(a)) {
      stokKodGuncellenen++;
      continue;
    }

    if (/\[sth_Guid\]\s*POST\s*\/api\/irsaliye-satirlari/i.test(a)) {
      const nos = a.match(/irsaliyeNos:\s*«([^»]+)»/i);
      if (nos) irsaliyeNoListesi = nos[1].replace(/»,\s*«/g, ", ");
      continue;
    }
    if (/Mikro SqlVeri SQLSorgu|SELECT sth_Guid/i.test(a)) continue;
    if (/\[sth_Guid\]\s*Sql evrak özeti/i.test(a)) {
      const sm = a.match(/:\s*(\d+)\s*satır/i);
      if (sm) sqlSatirSayisi = Number(sm[1]);
      continue;
    }
    if (
      (m = a.match(
        /SqlVeriOkuV2:.*?→\s*(\d+)\s*irsaliye satırı/i,
      ))
    ) {
      sqlSatirSayisi = Number(m[1]);
      continue;
    }
    if (/SqlVeriOkuV2:\s*kayıt yok/i.test(a)) {
      sqlSatirSayisi = 0;
      continue;
    }

    if (/XML ile uyumlu;\s*IrsaliyeDuzeltV2 atlandı/i.test(a)) {
      uyumluSatir++;
      continue;
    }
    if (
      /→\s*İrsaliyeDuzeltV2\.?\s*$/i.test(a) ||
      /XML kaynak düzeltme/i.test(a)
    ) {
      continue;
    }
    if (/İrsaliyeDuzeltV2 tamam/i.test(a)) {
      if (/kuruş düzeltmesi|kurus duzeltmesi/i.test(a)) continue;
      guncellenenSatir++;
      continue;
    }

    if (/StokKaydetV2 başarılı/i.test(a)) {
      stokKartAcilan++;
      continue;
    }
    if (/StokKaydetV2 reddi|stok kartı oluşturulamadı/i.test(a)) {
      hatalar.push("Yeni stok kartı açılamadı.");
      continue;
    }
    if (/Mikro stok kartı yok — StokKaydet/i.test(a)) continue;
    if (/Stok kartı açılması gereken/i.test(a)) {
      uyarilar.push("Bazı ürünler için stok kartı açılması gerekiyordu.");
      continue;
    }

    if (/sth_stok_kod güncell|stok «.*» → «|XML kaynak düzeltme.*stok/i.test(a)) {
      stokKodGuncellenen++;
      continue;
    }

    if (/satır eklendi ve yeni sth_Guid|^\[Eksik satır\].*:\s*eklendi\s*—/i.test(a)) {
      eksikSatirEklenen++;
      continue;
    }
    if (/satır ekleme denemesi/i.test(a)) continue;
    if (/ekleme reddi|ekleme isteği başarısız/i.test(a)) {
      eksikSatirBasarisiz++;
      continue;
    }

    if (/\[İrsaliyeKaydet\].*Tamam/i.test(a)) {
      irsaliyeKaydetOk = true;
      continue;
    }
    if (/\[İrsaliyeKaydet\].*(Red|Akış durdu|İstek hatası)/i.test(a)) {
      irsaliyeKaydetFail = a
        .replace(/^\[İrsaliyeKaydet\]\s*/i, "")
        .replace(/^(Red|Akış durdu|İstek hatası):\s*/i, "")
        .slice(0, 220);
      continue;
    }
    if (/Mikro’da .* yok.*IrsaliyeKaydetV2/i.test(a)) {
      continue;
    }
    if (/\[İrsaliyeKaydet\]\s*Sql yenileme/i.test(a)) continue;

    if (/İrsaliye eksik kaldı|Fatura oluşturma\/kabul akışı durduruldu/i.test(a)) {
      hatalar.push(
        a.replace(/^HATA:\s*/i, "").slice(0, 260),
      );
      continue;
    }
    if (/İrsaliyeDuzeltV2 reddi/i.test(a)) {
      hatalar.push(
        a.replace(/.*İrsaliyeDuzeltV2 reddi:\s*/i, "İrsaliye güncellemesi reddedildi: ").slice(0, 260),
      );
      continue;
    }
    if (/^UYARI:/i.test(a) || /KDV dahil fark/i.test(a)) {
      uyarilar.push(a.replace(/^UYARI:\s*/i, "").slice(0, 220));
      continue;
    }
    if (/İrsaliye toplam kontrolü:/i.test(a)) {
      digerOnemli.push("İrsaliye tutarları fatura ile kontrol edildi.");
      continue;
    }
    if (/İrsaliye özeti:/i.test(a)) {
      let t = a.replace(/^İrsaliye özeti:\s*/i, "");
      t = t
        .replace(/\(0 kalemde sth_Guid yok atlandı\)/gi, "")
        .replace(/(\d+) kalemde sth_Guid yok atlandı/gi, "$1 kalem bağlanamadı")
        .replace(/\s{2,}/g, " ")
        .trim();
      digerOnemli.push(`İrsaliye sonucu: ${t}`.slice(0, 220));
      continue;
    }
    if (/GUID boşluk|sth_Guid yok/i.test(a) && /atlandı/i.test(a)) {
      uyarilar.push("Bazı kalemler irsaliye satırına bağlanamadı.");
      continue;
    }
    if (/^Akış kesildi:/i.test(a)) {
      hatalar.push(a.replace(/^Akış kesildi:\s*/i, "").slice(0, 220));
      continue;
    }

    // Gürültü: ham teknik satırlar
    if (
      /sth_Guid|sth_stok_kod|sth_miktar|sth_tutar|sth_birimfiyat|sth_vergi|SqlVeri|InvoiceLine|POST \/api\//i.test(
        a,
      )
    ) {
      continue;
    }
  }

  if (xmlKalemSayisi != null) {
    ozet.push(`Fatura belgesi okundu (${xmlKalemSayisi} kalem).`);
  }
  if (irsaliyeNoListesi) {
    ozet.push(`İrsaliye no: ${irsaliyeNoListesi}.`);
  }
  if (sqlSatirSayisi === 0) {
    ozet.push("Mikro’da bu irsaliye belgesi bulunamadı.");
  } else if (sqlSatirSayisi != null) {
    ozet.push(`Mikro irsaliyesinde ${sqlSatirSayisi} satır bulundu.`);
  }
  if (irsaliyeKaydetOk) {
    ozet.push("Eksik irsaliye Mikro’da yeniden oluşturuldu.");
  }
  if (irsaliyeKaydetFail) {
    ozet.push(`İrsaliye oluşturulamadı: ${irsaliyeKaydetFail}`);
  }
  if (stokKartAcilan > 0) {
    ozet.push(
      stokKartAcilan === 1
        ? "1 yeni stok kartı açıldı."
        : `${stokKartAcilan} yeni stok kartı açıldı.`,
    );
  }
  if (fazlaSatirSilinen > 0) {
    ozet.push(
      fazlaSatirSilinen === 1
        ? "İrsaliyeden 1 fazla kalem silindi."
        : `İrsaliyeden ${fazlaSatirSilinen} fazla kalem silindi.`,
    );
  }
  if (eksikSatirEklenen > 0) {
    ozet.push(
      eksikSatirEklenen === 1
        ? "İrsaliyeye 1 eksik kalem eklendi."
        : `İrsaliyeye ${eksikSatirEklenen} eksik kalem eklendi.`,
    );
  }
  if (eksikSatirBasarisiz > 0) {
    ozet.push(
      `${eksikSatirBasarisiz} kalem irsaliyeye eklenemedi.`,
    );
  }
  if (uyumluSatir > 0) {
    ozet.push(
      uyumluSatir === 1
        ? "1 kalem zaten doğruydu; değişiklik yapılmadı."
        : `${uyumluSatir} kalem zaten doğruydu; değişiklik yapılmadı.`,
    );
  }
  if (stokKodGuncellenen > 0) {
    ozet.push(
      stokKodGuncellenen === 1
        ? "1 kalemde stok kodu güncellendi."
        : `${stokKodGuncellenen} kalemde stok kodu güncellendi.`,
    );
  }
  if (guncellenenSatir > 0) {
    ozet.push(
      guncellenenSatir === 1
        ? "1 kalemde miktar/fiyat düzeltmesi yapıldı."
        : `${guncellenenSatir} kalemde miktar/fiyat düzeltmesi yapıldı.`,
    );
  }
  for (const u of uyarilar.slice(0, 4)) ozet.push(`Uyarı: ${u}`);
  for (const h of hatalar.slice(0, 4)) ozet.push(`Hata: ${h}`);
  for (const d of digerOnemli.slice(0, 3)) {
    if (!ozet.includes(d)) ozet.push(d);
  }

  if (ozet.length === 0) {
    ozet.push(
      adimlar.length === 1
        ? "İşlem tamamlandı."
        : `İşlem tamamlandı (${adimlar.length} iç adım).`,
    );
  }

  return { ozet, hamSayisi: adimlar.length };
}

/**
 * Kullanıcı özeti + isteğe bağlı daraltılmış teknik günlük.
 * @param {HTMLElement} parent
 * @param {unknown[]} adimlarHam
 * @param {{ baslik?: string, faturaNo?: string, acikBasla?: boolean }} [secenekler]
 */
function kabulOzetIslemAdimlariEkle(parent, adimlarHam, secenekler = {}) {
  if (!parent || !Array.isArray(adimlarHam) || adimlarHam.length === 0) return;
  const { ozet, hamSayisi } = islemAdimlariniKullaniciOzetineCevir(adimlarHam);
  const faturaNo = String(secenekler.faturaNo || "").trim();

  const bolum = document.createElement("section");
  bolum.className = "kabul-ozet-bolum kabul-ozet-kullanici-adimlar";

  const h = document.createElement("h3");
  h.className = "kabul-ozet-bolum-baslik";
  h.textContent = secenekler.baslik || "Ne yapıldı?";
  bolum.appendChild(h);

  const ul = document.createElement("ul");
  ul.className = "kabul-ozet-adimlar kabul-ozet-adimlar-sade";
  for (const sat of ozet) {
    const li = document.createElement("li");
    li.textContent = sat;
    ul.appendChild(li);
  }
  bolum.appendChild(ul);

  const det = document.createElement("details");
  det.className = "kabul-ozet-teknik";
  if (secenekler.acikBasla) det.open = true;
  const summ = document.createElement("summary");
  summ.textContent = faturaNo
    ? `${faturaNo} — teknik ayrıntı (${hamSayisi})`
    : `Teknik ayrıntı (${hamSayisi})`;
  det.appendChild(summ);
  const ol = document.createElement("ol");
  ol.className = "kabul-ozet-adimlar kabul-ozet-adimlar-teknik";
  for (const sat of adimlarHam) {
    const li = document.createElement("li");
    li.textContent = String(sat ?? "");
    ol.appendChild(li);
  }
  det.appendChild(ol);
  bolum.appendChild(det);

  parent.appendChild(bolum);
}

/**
 * @param {string[]} guidler
 */
function kabulOzetiKapatincaSilAyarla(guidler) {
  const set = new Set(
    (Array.isArray(guidler) ? guidler : [])
      .map((g) => String(g || "").trim())
      .filter(Boolean),
  );
  kabulOzetKapatilincaSilGuidler = [...set];
}

function oturumuSessionaYaz() {
  if (!oturum) return;
  try {
    const kayit = {
      ...oturum,
      yoreAdet: Array.isArray(oturum.kalemler) ? oturum.kalemler.length : 0,
    };
    sessionStorage.setItem(YORE_SESSION_KEY, JSON.stringify(kayit));
  } catch {
    /* quota / private mode */
  }
}

/**
 * Kabul edilen faturaları DOM + oturum listesinden kaldırır.
 * @param {string[]} guidler
 */
function faturalariListedenSil(guidler) {
  const set = new Set(
    (Array.isArray(guidler) ? guidler : [])
      .map((g) => String(g || "").trim())
      .filter(Boolean),
  );
  if (!set.size) return;

  for (const g of set) {
    const art = kartGuidIleBul(g);
    if (art) art.remove();
    asistanXmlMetaCache.delete(g);
    asistanKalemCache.delete(g);
  }
  xmlKartOzetSessionSil([...set]);

  if (oturum && Array.isArray(oturum.kalemler)) {
    oturum.kalemler = oturum.kalemler.filter(
      (k) => !set.has(String(k?.guid || "").trim()),
    );
    oturum.yoreAdet = oturum.kalemler.length;
    oturumuSessionaYaz();
  }

  if (
    gridCokluIrsaliyeWrap &&
    gridCokluIrsaliye &&
    !gridCokluIrsaliye.querySelector("article.fatura-kart")
  ) {
    gridCokluIrsaliyeWrap.hidden = true;
  }
  if (
    gridIrsaliyesizWrap &&
    gridIrsaliyesiz &&
    !gridIrsaliyesiz.querySelector("article.fatura-kart")
  ) {
    gridIrsaliyesizWrap.hidden = true;
  }

  try {
    faturaFiltreUygula();
  } catch {
    yenileFaturaListeGorunurluk();
  }
}

function kabulOzetiModalKapat() {
  if (kabulOzetModal) kabulOzetModal.hidden = true;
  kabulOzetRaporIndirBtnAyarla([]);
  const sil = kabulOzetKapatilincaSilGuidler.splice(0);
  if (sil.length) faturalariListedenSil(sil);
}

/**
 * @param {"guncellendi"|"zaten_dogru"|string} durum
 */
function irsaliyeKalemDurumGosterim(durum) {
  if (durum === "guncellendi") {
    return {
      metin: "Güncellendi",
      etiketSinif: "kabul-ozet-durum-etiket kabul-ozet-durum-guncellendi",
      satirSinif: "kabul-ozet-irs-guncellendi",
    };
  }
  if (durum === "zaten_dogru") {
    return {
      metin: "Zaten doğru",
      etiketSinif: "kabul-ozet-durum-etiket kabul-ozet-durum-zaten-dogru",
      satirSinif: "",
    };
  }
  return {
    metin: "—",
    etiketSinif: "kabul-ozet-durum-etiket kabul-ozet-durum-bilinmiyor",
    satirSinif: "",
  };
}

/**
 * Toplam hücresi: üstte KDV hariç toplam, altında KDV dahil toplam.
 * @param {boolean} gecerli
 * @param {number} haric
 * @param {number} dahil
 * @returns {HTMLTableCellElement}
 */
function irsaliyeToplamHucresi(gecerli, haric, dahil) {
  const td = document.createElement("td");
  if (!gecerli) {
    td.textContent = "—";
    return td;
  }
  const ust = document.createElement("div");
  ust.textContent = analizFormatTRY(haric);
  td.appendChild(ust);
  const alt = document.createElement("div");
  alt.className = "kabul-ozet-fiyat-dahil";
  alt.textContent = `KDV dahil: ${analizFormatTRY(dahil)}`;
  td.appendChild(alt);
  return td;
}

/**
 * Bir fiyat hücresi kurar: üstte KDV hariç birim fiyat, altında KDV dahil değeri.
 * @param {number|null} fiyatHaric
 * @param {number} kdvOran
 * @param {boolean} farkli
 * @returns {HTMLTableCellElement}
 */
function irsaliyeFiyatHucresi(fiyatHaric, kdvOran, farkli) {
  const td = document.createElement("td");
  if (fiyatHaric == null || !Number.isFinite(fiyatHaric)) {
    td.textContent = "—";
    return td;
  }
  const ust = document.createElement("div");
  ust.textContent = analizFormatTRYTam(fiyatHaric);
  td.appendChild(ust);
  const dahil = fiyatHaric * (1 + (Number.isFinite(kdvOran) ? kdvOran : 0) / 100);
  const alt = document.createElement("div");
  alt.className = "kabul-ozet-fiyat-dahil";
  alt.textContent = `KDV dahil: ${analizFormatTRYTam(dahil)}`;
  td.appendChild(alt);
  if (farkli) td.classList.add("kabul-ozet-fiyat-farkli");
  return td;
}

/** @param {number} x */
function irsaliyeKurusYuvarla(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return n;
  // IEEE 754: örn. 2.175 * 100 → 217.4999…; toFixed ara adımı banker’s-komşu tuzaklarını keser.
  return Math.round(Number((n * 100).toFixed(8))) / 100;
}

/**
 * Mikro satır KDV tutarı tahmini (IrsaliyedenFatura öncesi irsaliye satırı).
 * @param {number} haric
 * @param {number} kdvYuzde
 */
function mikroSatirKdvTutariTahmin(haric, kdvYuzde) {
  const oran = Number.isFinite(Number(kdvYuzde)) ? Number(kdvYuzde) : 0;
  return irsaliyeKurusYuvarla((haric * oran) / 100);
}

/** @param {number} haric @param {number} kdvYuzde */
function mikroSatirKdvDahilTahmin(haric, kdvYuzde) {
  return irsaliyeKurusYuvarla(haric + mikroSatirKdvTutariTahmin(haric, kdvYuzde));
}

/**
 * Fatura KDV dahil hedef tutarı.
 * Öncelik: Not’taki yazı tutarı → LegalMonetary Payable → TaxInclusive.
 * @param {Document} doc
 */
function irsaliyeFaturaKdvDahilHedef(doc) {
  const notTutar = ublNotToplamTutar(doc);
  if (notTutar != null && Number.isFinite(notTutar) && notTutar > 0) {
    return notTutar;
  }
  const lm = legalMonetaryToplamlari(doc);
  if (lm.payable != null && Number.isFinite(Number(lm.payable))) {
    return Number(lm.payable);
  }
  if (lm.taxInclusive != null && Number.isFinite(Number(lm.taxInclusive))) {
    return Number(lm.taxInclusive);
  }
  return null;
}

/**
 * Mikro satır satır KDV’yi kuruşa yuvarlayıp topladığı için Σ satır, fatura
 * üst toplamından ±0,01 (bazen birkaç kuruş) sapabilir. Farkı
 * TUTAR_KONTROL_ESIGI içinde ilk uygun satırın sth_tutar’ına yedirir.
 * @param {{ tutarHaric: number, birimFiyat: number, miktar: number, kdvYuzde: number }[]} satirlar
 * @param {number} hedefDahil
 * @returns {{ yedirilen: number, indeks: number } | null}
 */
function irsaliyeSatirHedefleriniKdvDahilToplamaYedir(satirlar, hedefDahil) {
  if (!(hedefDahil > 0) || !Array.isArray(satirlar) || satirlar.length === 0) {
    return null;
  }

  const tahminiDahil = () => {
    let s = 0;
    for (const r of satirlar) {
      if (!(r.tutarHaric > 0)) continue;
      s += mikroSatirKdvDahilTahmin(r.tutarHaric, r.kdvYuzde);
    }
    return irsaliyeKurusYuvarla(s);
  };

  const hedef = irsaliyeKurusYuvarla(hedefDahil);
  let fark = irsaliyeKurusYuvarla(hedef - tahminiDahil());
  if (fark === 0) return null;
  if (Math.abs(fark) > TUTAR_KONTROL_ESIGI) return null;

  const adaylar = satirlar
    .map((r, i) => ({ i, r }))
    .filter(
      ({ r }) =>
        Number.isFinite(r.tutarHaric) &&
        r.tutarHaric > Math.abs(fark) + 0.01 &&
        r.miktar > 0,
    )
    // Görsel etkisi az olsun diye önce büyük tutarlı satırı dene.
    .sort((a, b) => Number(b.r.tutarHaric) - Number(a.r.tutarHaric));
  if (adaylar.length === 0) return null;

  const maxSteps = Math.round(TUTAR_KONTROL_ESIGI * 100);
  const hedefStep = Math.round(fark * 100);
  /** @type {number[]} */
  const stepSirasi = [];
  if (hedefStep !== 0 && Math.abs(hedefStep) <= maxSteps) stepSirasi.push(hedefStep);
  for (let d = 1; d <= maxSteps; d++) {
    const a = hedefStep - d;
    const b = hedefStep + d;
    if (a !== 0 && Math.abs(a) <= maxSteps) stepSirasi.push(a);
    if (b !== 0 && Math.abs(b) <= maxSteps) stepSirasi.push(b);
  }

  for (const { i: idx } of adaylar) {
    const origHaric = satirlar[idx].tutarHaric;
    const origBf = satirlar[idx].birimFiyat;
    for (const step of stepSirasi) {
      const yeniHaric = irsaliyeKurusYuvarla(origHaric + step / 100);
      if (!(yeniHaric > 0)) continue;
      satirlar[idx].tutarHaric = yeniHaric;
      satirlar[idx].birimFiyat =
        Math.round((yeniHaric / satirlar[idx].miktar) * 1e6) / 1e6;
      if (tahminiDahil() === hedef) {
        return {
          yedirilen: irsaliyeKurusYuvarla(yeniHaric - origHaric),
          indeks: idx,
        };
      }
    }
    satirlar[idx].tutarHaric = origHaric;
    satirlar[idx].birimFiyat = origBf;
  }

  return null;
}

/**
 * İrsaliye kalem tablosunu (Mikro ↔ fatura fiyat karşılaştırması + toplam satırı) oluşturur.
 * Toplamlar: Σ (miktar × birim fiyat) — hem KDV hariç hem KDV dahil.
 * @param {{ satirNo: number, stokKodu: string, miktar: number, urun: string, kdvYuzde?: number, irsaliyeDurum?: string, mikroBirimFiyat?: number|null, faturaBirimFiyat?: number|null }[]} irSatirlar
 */
function irsaliyeFiyatTablosuOlustur(irSatirlar) {
  const tbl = document.createElement("table");
  tbl.className = "kabul-ozet-mini-tablo kabul-ozet-irs-tablo";
  tbl.innerHTML =
    "<thead><tr><th>Sıra</th><th>Ürün</th><th>Stok kodu</th><th>Miktar</th><th>Mikro fiyat</th><th>Fatura fiyat</th><th>Durum</th></tr></thead>";
  const tb = document.createElement("tbody");

  let mikroToplam = 0;
  let faturaToplam = 0;
  let mikroToplamDahil = 0;
  let faturaToplamDahil = 0;
  let mikroToplamGecerli = false;
  let faturaToplamGecerli = false;

  for (const r of irSatirlar) {
    const tr = document.createElement("tr");
    const durumG = irsaliyeKalemDurumGosterim(String(r.irsaliyeDurum ?? ""));
    if (durumG.satirSinif) tr.className = durumG.satirSinif;

    const tdSn = document.createElement("td");
    tdSn.textContent = String(r.satirNo ?? "—");
    tr.appendChild(tdSn);

    const tdUr = document.createElement("td");
    tdUr.textContent = String(r.urun ?? "—");
    tr.appendChild(tdUr);

    const tdSt = document.createElement("td");
    tdSt.textContent = String(r.stokKodu ?? "—");
    tr.appendChild(tdSt);

    const miktar = Number(r.miktar);
    const kdvOran = Number(r.kdvYuzde);
    const tdMk = document.createElement("td");
    tdMk.textContent = String(r.miktar ?? "—");
    tr.appendChild(tdMk);

    const mFiyat = r.mikroBirimFiyat == null ? null : Number(r.mikroBirimFiyat);
    const fFiyat =
      r.faturaBirimFiyat == null ? null : Number(r.faturaBirimFiyat);
    const fiyatFarkli =
      mFiyat != null &&
      fFiyat != null &&
      Math.abs(mFiyat - fFiyat) > RAPOR_KURUS_GIZLE_ESIGI;

    // Toplam: satır tutarları (faturaTutarHaric / miktar×bf) — yuvarlamasız float
    // çarpan toplamı yerine Mikro’nun sth_tutar + satır KDV modeline yakın.
    const fHaric =
      r.faturaTutarHaric != null && Number.isFinite(Number(r.faturaTutarHaric))
        ? Number(r.faturaTutarHaric)
        : fFiyat != null && Number.isFinite(miktar)
          ? irsaliyeKurusYuvarla(miktar * fFiyat)
          : null;
    const mHaric =
      r.faturaTutarHaric != null &&
        Number.isFinite(Number(r.faturaTutarHaric)) &&
        (r.irsaliyeDurum === "guncellendi" || r.irsaliyeDurum === "zaten_dogru")
        ? Number(r.faturaTutarHaric)
        : mFiyat != null && Number.isFinite(miktar)
          ? irsaliyeKurusYuvarla(miktar * mFiyat)
          : null;

    if (mHaric != null && Number.isFinite(mHaric)) {
      mikroToplam += mHaric;
      mikroToplamDahil += mikroSatirKdvDahilTahmin(
        irsaliyeKurusYuvarla(mHaric),
        kdvOran,
      );
      mikroToplamGecerli = true;
    }
    if (fHaric != null && Number.isFinite(fHaric)) {
      faturaToplam += fHaric;
      faturaToplamDahil += mikroSatirKdvDahilTahmin(
        irsaliyeKurusYuvarla(fHaric),
        kdvOran,
      );
      faturaToplamGecerli = true;
    }

    tr.appendChild(irsaliyeFiyatHucresi(mFiyat, kdvOran, fiyatFarkli));
    tr.appendChild(irsaliyeFiyatHucresi(fFiyat, kdvOran, fiyatFarkli));

    const tdDr = document.createElement("td");
    const etiket = document.createElement("span");
    etiket.className = durumG.etiketSinif;
    etiket.textContent = durumG.metin;
    tdDr.appendChild(etiket);
    tr.appendChild(tdDr);

    tb.appendChild(tr);
  }
  tbl.appendChild(tb);

  if (mikroToplamGecerli) {
    mikroToplam = irsaliyeKurusYuvarla(mikroToplam);
    mikroToplamDahil = irsaliyeKurusYuvarla(mikroToplamDahil);
  }
  if (faturaToplamGecerli) {
    faturaToplam = irsaliyeKurusYuvarla(faturaToplam);
    faturaToplamDahil = irsaliyeKurusYuvarla(faturaToplamDahil);
  }

  const tfoot = document.createElement("tfoot");
  const trT = document.createElement("tr");
  trT.className = "kabul-ozet-irs-toplam";
  const tdLabel = document.createElement("td");
  tdLabel.colSpan = 4;
  tdLabel.textContent = "Toplam (Σ satır tutarı)";
  trT.appendChild(tdLabel);
  trT.appendChild(
    irsaliyeToplamHucresi(mikroToplamGecerli, mikroToplam, mikroToplamDahil),
  );
  trT.appendChild(
    irsaliyeToplamHucresi(faturaToplamGecerli, faturaToplam, faturaToplamDahil),
  );
  trT.appendChild(document.createElement("td"));
  tfoot.appendChild(trT);
  tbl.appendChild(tfoot);

  return tbl;
}

/**
 * @param {{
 *   guid: string,
 *   eFaturaID: string,
 *   cariUnvan: string,
 *   faturaTipi: string,
 *   subeAdi: string,
 *   irsaliyeGuncellenenSatir: number,
 *   mikroKabulZamanIso: string,
 *   mikroKabulZamanOzel?: string,
 *   mikroGelenKabulYapildi?: boolean,
 *   mikroEvrakOlusmadi?: boolean,
 *   islemAdimlari?: string[],
 *   irsaliyeSatirOzeti?: { satirNo: number, stokKodu: string, miktar: number, urun: string, irsaliyeDurum?: string, mikroBirimFiyat?: number|null, faturaBirimFiyat?: number|null }[],
 *   stokKartlariEklenen?: { kod: string, ad: string, barkod?: string }[],
 * }} o
 * mikroKabulZamanOzel: Mikro kabul zamanı için özel metin (test modu).
 * mikroGelenKabulYapildi: false ise modal «kabul atlandı» başlığı/bantı kullanır.
 */
function kabulOzetiModalGoster(o) {
  if (!kabulOzetModal || !kabulOzetIcerik) return;
  kabulOzetIcerik.replaceChildren();

  const mikroKabulTamam =
    o.mikroGelenKabulYapildi !== false;
  const mikroEvrakEksik = o.mikroEvrakOlusmadi === true;

  const baslikEl = document.getElementById("kabul-ozet-title");
  if (baslikEl) {
    baslikEl.textContent = mikroEvrakEksik
      ? "GİB kabul var — evrak yok"
      : mikroKabulTamam
        ? "Fatura kabul tamamlandı"
        : "Test özeti (gelen fatura kabulü atlandı)";
  }

  const banner = document.createElement("div");
  banner.className = "kabul-ozet-banner";
  const banStrong = document.createElement("strong");
  banStrong.textContent = mikroEvrakEksik
    ? "GİB kabul yapıldı; Mikro alış faturası oluşmadı."
    : mikroKabulTamam
      ? "Mikro işlemi başarıyla tamamlandı."
      : "Gelen fatura kabul isteği atlandı.";
  banner.appendChild(banStrong);
  banner.appendChild(
    document.createTextNode(
      mikroEvrakEksik
        ? " Gelen liste evrak seri/sıra boş kalır; 153 muhasebe veya irsaliye hatasını düzeltip «Fatura kabul»ü yeniden deneyin."
        : mikroKabulTamam
          ? " Özet aşağıdadır; teknik adım listesi en altta daraltılmış olarak yer alır."
          : " Aşağıda İrsaliyeden fatura vb. denemesi ve adım listesi; Mikro gelen evrak kaydı yapılmadı.",
    ),
  );

  function dlOlustur() {
    const d = document.createElement("dl");
    d.className = "kabul-ozet-dl";
    return d;
  }

  function dlSatir(dl, dt, dd) {
    const dtt = document.createElement("dt");
    dtt.textContent = dt;
    const ddt = document.createElement("dd");
    ddt.textContent = dd;
    dl.appendChild(dtt);
    dl.appendChild(ddt);
  }

  const dlGenel = dlOlustur();
  dlSatir(dlGenel, "e-Fatura numarası", o.eFaturaID || "—");
  const fve = o.faturaVeEvrak;
  if (fve && typeof fve === "object" && !Array.isArray(fve)) {
    const fv = /** @type {Record<string, unknown>} */ (fve);
    const gosterim = String(fv.gosterim ?? "").trim();
    const bel = String(fv.belgeNo ?? o.eFaturaID ?? "").trim();
    const ser = String(fv.evrakno_seri ?? "").trim();
    const sira = String(fv.evrakno_sira ?? "").trim();
    if (gosterim) dlSatir(dlGenel, "Fatura ve evrak", gosterim);
    else if (bel && ser && sira)
      dlSatir(dlGenel, "Fatura ve evrak", `${bel} → ${ser} - ${sira}`);
  }
  const mikroIc = o.mikroIcEvrak;
  if (mikroIc && Number(mikroIc.sira) > 0) {
    dlSatir(
      dlGenel,
      "Mikro iç evrak (takip)",
      String(
        mikroIc.gosterim ||
        `${mikroIc.seri || "—"} / ${mikroIc.siraMetin ?? mikroIc.sira}`,
      ),
    );
    if (mikroIc.evrakTip)
      dlSatir(dlGenel, "Mikro evrak tipi", String(mikroIc.evrakTip));
  }
  dlSatir(dlGenel, "Fatura tipi", o.faturaTipi || "—");
  dlSatir(dlGenel, "Cari ünvan", o.cariUnvan || "—");
  dlSatir(dlGenel, "Şube (kart / sipariş)", o.subeAdi || "—");
  dlSatir(
    dlGenel,
    "Mikro kabul zamanı",
    mikroEvrakEksik
      ? "— (evrak oluşmadı)"
      : o.mikroKabulZamanOzel ??
      gecmisIsoTr(o.mikroKabulZamanIso),
  );

  const bolumIr = document.createElement("section");
  bolumIr.className = "kabul-ozet-bolum";
  const hIr = document.createElement("h3");
  hIr.className = "kabul-ozet-bolum-baslik";
  hIr.textContent = "İrsaliye güncellemeleri (Mikro)";
  bolumIr.appendChild(hIr);
  const irSay = Number(o.irsaliyeGuncellenenSatir ?? 0) || 0;
  const irSatirlar = Array.isArray(o.irsaliyeSatirOzeti)
    ? o.irsaliyeSatirOzeti
    : [];
  const irGuncellenenN = irSatirlar.filter(
    (r) =>
      r.irsaliyeDurum === "guncellendi" &&
      !raporKurusGuncellemesiGizlensinMi(r),
  ).length;
  const irZatenDogruN = irSatirlar.filter(
    (r) => r.irsaliyeDurum === "zaten_dogru",
  ).length;
  const ozIr = document.createElement("p");
  ozIr.className = "kabul-ozet-bolum-aciklama";
  /** @type {string[]} */
  const ozIrParcalar = [];
  if (irGuncellenenN > 0) {
    ozIrParcalar.push(`${irGuncellenenN} kalem Mikro’da güncellendi`);
  }
  if (irZatenDogruN > 0) {
    ozIrParcalar.push(
      `${irZatenDogruN} kalem zaten doğruydu (düzeltme atlandı)`,
    );
  }
  if (ozIrParcalar.length > 0) {
    ozIr.textContent = `${ozIrParcalar.join("; ")}.`;
  } else if (irSay > 0) {
    ozIr.textContent = `Toplam ${irSay} irsaliye satırı işlendi.`;
  } else {
    ozIr.textContent =
      "Bu işlemde Mikro irsaliye satırı güncellemesi yapılmadı veya hiç uygun satır bulunmadı.";
  }
  bolumIr.appendChild(ozIr);

  if (irSatirlar.length > 0) {
    bolumIr.appendChild(irsaliyeFiyatTablosuOlustur(irSatirlar));
  }

  const bolumStok = document.createElement("section");
  bolumStok.className = "kabul-ozet-bolum";
  const hSt = document.createElement("h3");
  hSt.className = "kabul-ozet-bolum-baslik";
  hSt.textContent = "Yeni stok kartları (StokKaydetV2)";
  bolumStok.appendChild(hSt);
  const acSt = document.createElement("p");
  acSt.className = "kabul-ozet-bolum-aciklama";
  acSt.textContent =
    "Aşağıdaki satırlar Mikro’da «stok kodu bulunamadı» benzeri durumlarda otomatik olarak StokKaydetV2 ile oluşturulan kartlardır (aynı kod yalnızca bir kez listelenir). Dahili stok hareketi bu başlıkta gösterilmez.";
  bolumStok.appendChild(acSt);

  const stokListe = Array.isArray(o.stokKartlariEklenen)
    ? o.stokKartlariEklenen
    : [];
  if (stokListe.length === 0) {
    const bos = document.createElement("p");
    bos.className = "kabul-ozet-bos";
    bos.textContent =
      "Bu işlemde yeni stok kartı kaydı oluşturulmadı (mevcut stok kodları kullanıldı veya StokKaydet çağrısı gerekmedi).";
    bolumStok.appendChild(bos);
  } else {
    const tblS = document.createElement("table");
    tblS.className = "kabul-ozet-mini-tablo kabul-ozet-stok-vurgu";
    tblS.innerHTML =
      "<thead><tr><th>Stok kodu</th><th>Ürün adı</th><th>Barkod</th></tr></thead>";
    const tbS = document.createElement("tbody");
    for (const s of stokListe) {
      const tr = document.createElement("tr");
      const td1 = document.createElement("td");
      const st = document.createElement("strong");
      st.textContent = String(s.kod);
      td1.appendChild(st);
      const td2 = document.createElement("td");
      td2.textContent = String(s.ad ?? "—");
      const td3 = document.createElement("td");
      td3.textContent = s.barkod ? String(s.barkod) : "—";
      tr.appendChild(td1);
      tr.appendChild(td2);
      tr.appendChild(td3);
      tbS.appendChild(tr);
    }
    tblS.appendChild(tbS);
    bolumStok.appendChild(tblS);
  }

  kabulOzetIcerik.appendChild(banner);
  kabulOzetIcerik.appendChild(dlGenel);
  kabulOzetIcerik.appendChild(bolumIr);
  kabulOzetIcerik.appendChild(bolumStok);

  if (Array.isArray(o.islemAdimlari) && o.islemAdimlari.length > 0) {
    kabulOzetIslemAdimlariEkle(kabulOzetIcerik, o.islemAdimlari, {
      baslik: "Ne yapıldı?",
      faturaNo: o.eFaturaID || "",
    });
  }

  if (mikroKabulTamam && !mikroEvrakEksik && String(o.guid || "").trim()) {
    kabulOzetiKapatincaSilAyarla([String(o.guid).trim()]);
    kabulOzetRaporIndirBtnAyarla([String(o.guid).trim()]);
  } else {
    kabulOzetiKapatincaSilAyarla([]);
    kabulOzetRaporIndirBtnAyarla([]);
  }
  kabulOzetModal.hidden = false;
}

/**
 * Tek başına «İrsaliye» butonu sonrası: yalnızca fiyat karşılaştırma listesini gösterir.
 * @param {{
 *   eFaturaID?: string,
 *   cariUnvan?: string,
 *   irsaliyeGuncellenenSatir?: number,
 *   irsaliyeSatirOzeti?: { satirNo: number, stokKodu: string, miktar: number, urun: string, kdvYuzde?: number, irsaliyeDurum?: string, mikroBirimFiyat?: number|null, faturaBirimFiyat?: number|null }[],
 *   islemAdimlari?: string[],
 * }} o
 */
function irsaliyeFiyatListesiModalGoster(o) {
  if (!kabulOzetModal || !kabulOzetIcerik) return;
  kabulOzetiKapatincaSilAyarla([]);
  kabulOzetRaporIndirBtnAyarla([]);
  kabulOzetIcerik.replaceChildren();

  const baslikEl = document.getElementById("kabul-ozet-title");
  if (baslikEl) baslikEl.textContent = "İrsaliye senkron özeti";

  const banner = document.createElement("div");
  banner.className = "kabul-ozet-banner";
  const banStrong = document.createElement("strong");
  banStrong.textContent =
    "İrsaliye senkronu (kabul yok) — XML kalem ↔ Mikro satır karşılaştırması.";
  banner.appendChild(banStrong);
  const meta = [];
  if (o.eFaturaID) meta.push(`e-Fatura: ${o.eFaturaID}`);
  if (o.cariUnvan) meta.push(o.cariUnvan);
  if (meta.length > 0) {
    banner.appendChild(document.createTextNode(` ${meta.join(" — ")}`));
  }
  kabulOzetIcerik.appendChild(banner);

  const bolumIr = document.createElement("section");
  bolumIr.className = "kabul-ozet-bolum";
  const hIr = document.createElement("h3");
  hIr.className = "kabul-ozet-bolum-baslik";
  hIr.textContent = "İrsaliye kalemleri (Mikro)";
  bolumIr.appendChild(hIr);

  const irSatirlar = Array.isArray(o.irsaliyeSatirOzeti)
    ? o.irsaliyeSatirOzeti
    : [];
  const farkliN = irSatirlar.filter((r) => {
    const m = r.mikroBirimFiyat == null ? null : Number(r.mikroBirimFiyat);
    const f = r.faturaBirimFiyat == null ? null : Number(r.faturaBirimFiyat);
    return m != null && f != null && Math.abs(m - f) > 0.005;
  }).length;

  const oz = document.createElement("p");
  oz.className = "kabul-ozet-bolum-aciklama";
  if (irSatirlar.length === 0) {
    oz.textContent = "Bu irsaliye için eşleşen kalem bulunamadı.";
  } else {
    oz.textContent =
      `${irSatirlar.length} kalem listelendi` +
      (farkliN > 0
        ? `; ${farkliN} kalemde Mikro ile fatura birim fiyatı farklı (kırmızı).`
        : "; tüm birim fiyatlar Mikro ile aynı.");
  }
  bolumIr.appendChild(oz);

  if (irSatirlar.length > 0) {
    bolumIr.appendChild(irsaliyeFiyatTablosuOlustur(irSatirlar));
  }

  kabulOzetIcerik.appendChild(bolumIr);

  if (Array.isArray(o.islemAdimlari) && o.islemAdimlari.length > 0) {
    kabulOzetIslemAdimlariEkle(kabulOzetIcerik, o.islemAdimlari, {
      baslik: "Ne yapıldı?",
      faturaNo: o.eFaturaID || "",
    });
  }

  kabulOzetModal.hidden = false;
}

/**
 * Belge XML’indeki kalemler için sırayla DahiliStokHareketDuzeltV2 (kabul reddinde veya irsaliye öncesi).
 * @param {string} guid
 * @param {string[]} islemAdimlari
 * @param {string} [belEtiketi]
 */
async function dahiliStokTumKalemXmlIle(guid, islemAdimlari, belEtiketi = "") {
  const uid = String(guid || "").trim();
  const etik = belEtiketi ? `[${belEtiketi}…] ` : "";
  if (!uid || !oturum?.auth) {
    islemAdimlari.push(`${etik}Dahili stok: oturum veya GUID eksik.`);
    return { basarili: false, gonderilen: 0, stokKartlariEklenen: [] };
  }
  try {
    const r = await fetch(xmlApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuid: uid,
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
        eFaturaTipi: 1,
        eBelgeTipi: 1,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.basarili || typeof j.xml !== "string") {
      islemAdimlari.push(
        `${etik}Dahili stok: e-Belge XML alınamadı (${String(j.hata ?? r.status)}).`,
      );
      return { basarili: false, gonderilen: 0, stokKartlariEklenen: [] };
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(j.xml, "application/xml");
    if (doc.querySelector("parsererror")) {
      islemAdimlari.push(`${etik}Dahili stok: XML çözümlenemedi.`);
      return { basarili: false, gonderilen: 0, stokKartlariEklenen: [] };
    }
    const satirEl = tumInvoiceLine(doc.documentElement);
    const issueIso = ublFaturaIssueDateIso(doc);
    await stokListeOzetiTamponunuDoldur(oturum.auth, null);
    let gonderilen = 0;
    let atlanan = 0;
    /** @type {{ kod: string, ad: string, barkod?: string }[]} */
    const stokKartlariEklenen = [];
    for (let i = 0; i < satirEl.length; i++) {
      const k = ublSatirOku(satirEl[i]);
      const miktarF = ebSatirSayiyaCevir(k.qty);
      const miktar =
        miktarF != null && Number.isFinite(miktarF) ? Math.round(miktarF) : 0;
      if (miktar <= 0) {
        atlanan++;
        continue;
      }
      const xmlStok =
        String(k.stokKodu || "").trim() || urundenStokKoduYedek(k.urun);
      const stokOz = await stokOzetiFaturaKaleminden(k, oturum.auth);
      const canonStok = String(stokOz.sto_kod || xmlStok || "").trim();
      if (!canonStok) {
        atlanan++;
        continue;
      }

      const xmlBar = /^\d{8,14}$/.test(String(xmlStok || "").trim())
        ? String(xmlStok).trim()
        : "";

      const skOnce = await mikroStokKaydetSatirdan(oturum.auth, k, {
        sto_kod: canonStok,
        sto_isim: String(k.urun || "").trim() || `Stok ${canonStok}`,
        ...(xmlBar && xmlBar !== canonStok ? { bar_kodu: xmlBar } : {}),
      });
      if (skOnce.basarili) {
        const bark =
          xmlBar ||
          (/^\d{8,14}$/.test(canonStok) ? canonStok : "");
        stokKartOzetiEkleBenzersiz(
          stokKartlariEklenen,
          canonStok,
          String(k.urun || "").trim(),
          bark || undefined,
        );
        islemAdimlari.push(
          `${etik}StokKaydetV2 OK satır ${i + 1}: «${canonStok}»`,
        );
      } else {
        islemAdimlari.push(
          `${etik}StokKaydetV2 atlandı/reddedildi satır ${i + 1} «${canonStok}»: ${String(skOnce.hata || "?").slice(0, 220)}`,
        );
      }

      let sthTutar = ebSatirTutarHesapla(k);
      if (sthTutar == null || !Number.isFinite(sthTutar) || sthTutar <= 0) {
        sthTutar = miktar;
      }
      const dhResp = await fetch(dahiliStokHareketApiUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kullaniciKodu: oturum.auth.kullaniciKodu,
          sifre: oturum.auth.sifre,
          calismaYili: oturum.auth.calismaYili,
          issueDateIso,
          sth_stok_kod: canonStok,
          sth_miktar: miktar,
          sth_tutar: sthTutar,
        }),
      });
      const dh = await dhResp.json().catch(() => ({
        basarili: false,
        hata: "Dahili stok yanıtı okunamadı.",
      }));
      if (dh.basarili) {
        gonderilen++;
        islemAdimlari.push(
          `${etik}DahiliStok OK satır ${i + 1}: «${canonStok}» miktar=${miktar} tutar=${sthTutar}`,
        );
      } else {
        islemAdimlari.push(
          `${etik}DahiliStok RED satır ${i + 1} «${canonStok}»: ${String(dh.hata || "?").slice(0, 280)}`,
        );
      }
      if (i < satirEl.length - 1) {
        await new Promise((res) =>
          setTimeout(res, IRSALIYE_SYNC_SATIR_BEKLEME_MS),
        );
      }
    }
    if (gonderilen === 0) {
      islemAdimlari.push(
        `${etik}Dahili stok: uygun kalem yok veya tümü reddedildi (${satirEl.length} XML satırı, ${atlanan} atlandı).`,
      );
    }
    return { basarili: gonderilen > 0, gonderilen, stokKartlariEklenen };
  } catch (e) {
    islemAdimlari.push(
      `${etik}Dahili stok: hata ${String(e?.message || e)}`,
    );
    return { basarili: false, gonderilen: 0, stokKartlariEklenen: [] };
  }
}

/**
 * @param {string[]} guidListe
 * @param {{
 *   kabulOzeti?: {
 *     irsaliyeGuncellenenSatir?: number,
 *     islemAdimlari?: string[],
 *     irsaliyeSatirOzeti?: { satirNo: number, stokKodu: string, miktar: number, urun: string }[],
 *     stokKartlariEklenen?: { kod: string, ad: string, barkod?: string }[],
 *   },
 * }} [secenekler]
 * @returns {Promise<boolean>}
 */

/** XML’de irsaliye veya irsaliyesiz AlımSatım satırı varsa Mikro’da evrak beklenir. */
function belgeMikroEvrakGerekliMi(uid) {
  if (irsaliyeNoListesiXmlden(uid).length > 0) return true;
  return !!alimSatimEvragiSatirKurgula(uid).satir;
}

/**
 * @param {"tamam"|"hata"|"atlandi"|"beklemede"} durum
 * @param {string} [mesaj]
 */
function faturaKabulAsamaKaydi(durum, mesaj = "") {
  return { durum, mesaj: String(mesaj || "").trim() };
}

function kabulIslemAktifMi() {
  return kabulIslemKilitli === true;
}

/**
 * @param {string[]} guidListe
 */
function kabulIlerlemeAc(guidListe) {
  const liste = (Array.isArray(guidListe) ? guidListe : [])
    .map((g) => String(g || "").trim())
    .filter(Boolean);
  /** @type {Map<string, { no: string, cari: string, sira: number, durum: string, asama: string, mesaj: string }>} */
  const faturalar = new Map();
  liste.forEach((guid, i) => {
    const card = kartGuidIleBul(guid);
    faturalar.set(guid, {
      no: String(card?.dataset?.efaturaId ?? "").trim() || guid.slice(0, 8) + "…",
      cari: String(card?.dataset?.cariUnvan ?? "").trim() || "—",
      sira: i + 1,
      durum: "bekliyor",
      asama: "",
      mesaj: "Sırada",
    });
  });
  kabulIlerlemeDurum = {
    toplam: liste.length,
    biten: 0,
    aktifGuid: "",
    faturalar,
    bitenGuidler: new Set(),
  };
  kabulIslemKilitli = true;
  document.body.classList.add("kabul-islem-kilitli");
  if (kabulIlerlemeBaslik) {
    kabulIlerlemeBaslik.textContent =
      liste.length === 1
        ? "Fatura kabulü işleniyor"
        : `Toplu fatura kabulü (${liste.length} fatura)`;
  }
  if (kabulIlerlemeAlt) {
    kabulIlerlemeAlt.textContent =
      "Adımları buradan takip edebilirsiniz. Bu sırada diğer butonlar kilitlenir.";
  }
  if (kabulIlerlemeListe) {
    kabulIlerlemeListe.replaceChildren();
    for (const [guid, f] of faturalar) {
      const li = document.createElement("li");
      li.dataset.guid = guid;
      li.dataset.durum = f.durum;
      const sira = document.createElement("span");
      sira.className = "kabul-ilerleme-liste-sira";
      sira.textContent = `${f.sira}.`;
      const no = document.createElement("span");
      no.className = "kabul-ilerleme-liste-no";
      no.textContent = f.no;
      no.title = f.cari;
      const durum = document.createElement("span");
      durum.className = "kabul-ilerleme-liste-durum";
      durum.textContent = "Bekliyor";
      li.append(sira, no, durum);
      kabulIlerlemeListe.appendChild(li);
    }
  }
  kabulIlerlemeAsamalariCiz({ irsaliye: "beklemede", evrak: "beklemede", gib: "beklemede" });
  if (kabulIlerlemeAktifNo) kabulIlerlemeAktifNo.textContent = "Hazırlanıyor…";
  if (kabulIlerlemeBar) kabulIlerlemeBar.style.width = "0%";
  if (kabulIlerlemeOverlay) kabulIlerlemeOverlay.hidden = false;
}

/**
 * @param {{ irsaliye?: string, evrak?: string, gib?: string }} durumlar
 */
function kabulIlerlemeAsamalariCiz(durumlar) {
  if (!kabulIlerlemeAsamalar) return;
  for (const li of kabulIlerlemeAsamalar.querySelectorAll("li[data-asama]")) {
    const key = String(li.getAttribute("data-asama") || "");
    const d = String(
      (key === "irsaliye"
        ? durumlar.irsaliye
        : key === "evrak"
          ? durumlar.evrak
          : key === "gib"
            ? durumlar.gib
            : "beklemede") || "beklemede",
    );
    li.dataset.durum = d;
  }
}

/**
 * @param {string} guid
 * @param {{
 *   durum?: string,
 *   asama?: "irsaliye"|"evrak"|"gib"|"tamam"|"hata"|"ertelendi"|"",
 *   mesaj?: string,
 *   bitirdiMi?: boolean,
 * }} guncelle
 */
function kabulIlerlemeGuncelle(guid, guncelle = {}) {
  if (!kabulIlerlemeDurum) return;
  const g = String(guid || "").trim();
  const kayit = kabulIlerlemeDurum.faturalar.get(g);
  if (!kayit) return;

  if (guncelle.durum) kayit.durum = String(guncelle.durum);
  if (guncelle.asama != null) kayit.asama = String(guncelle.asama);
  if (guncelle.mesaj != null) kayit.mesaj = String(guncelle.mesaj);

  if (kayit.durum === "aktif") {
    kabulIlerlemeDurum.aktifGuid = g;
  }

  if (guncelle.bitirdiMi === true && !kabulIlerlemeDurum.bitenGuidler.has(g)) {
    kabulIlerlemeDurum.bitenGuidler.add(g);
    kabulIlerlemeDurum.biten = kabulIlerlemeDurum.bitenGuidler.size;
  }

  const pct =
    kabulIlerlemeDurum.toplam > 0
      ? Math.min(
          100,
          Math.round((kabulIlerlemeDurum.biten / kabulIlerlemeDurum.toplam) * 100),
        )
      : 0;
  if (kabulIlerlemeBar) kabulIlerlemeBar.style.width = `${pct}%`;

  if (kabulIlerlemeAlt) {
    kabulIlerlemeAlt.textContent = `${kabulIlerlemeDurum.biten} / ${kabulIlerlemeDurum.toplam} fatura tamamlandı · diğer butonlar kilitli`;
  }

  const aktifGuid = kabulIlerlemeDurum.aktifGuid || g;
  const aktif = kabulIlerlemeDurum.faturalar.get(aktifGuid) || kayit;
  if (kabulIlerlemeAktifNo) {
    kabulIlerlemeAktifNo.textContent =
      aktif.durum === "aktif" || aktifGuid === g
        ? `${aktif.no} — ${aktif.mesaj || "İşleniyor…"}`
        : aktif.no;
  }

  /** @type {{ irsaliye: string, evrak: string, gib: string }} */
  let asamaDurum = {
    irsaliye: "beklemede",
    evrak: "beklemede",
    gib: "beklemede",
  };
  if (aktif.asama === "irsaliye") {
    asamaDurum = { irsaliye: "aktif", evrak: "beklemede", gib: "beklemede" };
  } else if (aktif.asama === "evrak") {
    asamaDurum = { irsaliye: "tamam", evrak: "aktif", gib: "beklemede" };
  } else if (aktif.asama === "gib") {
    asamaDurum = { irsaliye: "tamam", evrak: "tamam", gib: "aktif" };
  } else if (aktif.asama === "tamam" || aktif.durum === "tamam") {
    asamaDurum = { irsaliye: "tamam", evrak: "tamam", gib: "tamam" };
  } else if (aktif.asama === "hata" || aktif.durum === "hata") {
    asamaDurum = {
      irsaliye: aktif.asama === "irsaliye" ? "hata" : "tamam",
      evrak: aktif.asama === "evrak" ? "hata" : aktif.asama === "gib" || aktif.asama === "tamam" ? "tamam" : "beklemede",
      gib: aktif.asama === "gib" ? "hata" : "beklemede",
    };
  } else if (aktif.asama === "ertelendi" || aktif.durum === "ertelendi") {
    asamaDurum = { irsaliye: "atlandi", evrak: "atlandi", gib: "atlandi" };
  }
  kabulIlerlemeAsamalariCiz(asamaDurum);

  if (kabulIlerlemeListe) {
    const li = [...kabulIlerlemeListe.children].find(
      (el) => el instanceof HTMLElement && el.dataset.guid === g,
    );
    if (li instanceof HTMLElement) {
      li.dataset.durum = kayit.durum;
      const durumEl = li.querySelector(".kabul-ilerleme-liste-durum");
      if (durumEl) {
        const etiket =
          kayit.durum === "tamam"
            ? "Tamam"
            : kayit.durum === "hata"
              ? "Hata"
              : kayit.durum === "ertelendi"
                ? "Sona alındı"
                : kayit.durum === "aktif"
                  ? kayit.asama === "irsaliye"
                    ? "İrsaliye…"
                    : kayit.asama === "evrak"
                      ? "Evrak…"
                      : kayit.asama === "gib"
                        ? "GİB…"
                        : "İşleniyor…"
                  : "Bekliyor";
        durumEl.textContent = etiket;
      }
      if (kayit.durum === "aktif") {
        try {
          li.scrollIntoView({ block: "nearest", behavior: "smooth" });
        } catch {
          /* */
        }
      }
    }
  }
}

function kabulIlerlemeKapat() {
  kabulIslemKilitli = false;
  kabulIlerlemeDurum = null;
  document.body.classList.remove("kabul-islem-kilitli");
  if (kabulIlerlemeOverlay) kabulIlerlemeOverlay.hidden = true;
}


/**
 * @param {string} uid
 * @param {string} [zamanIso]
 */
function faturaKartiKabulTamamlandiIsaretle(uid, zamanIso) {
  const card = kartGuidIleBul(uid);
  if (!card || GELEN_FATURA_MIKRO_KABUL_ATLA) return;
  const zaman = zamanIso || new Date().toISOString();
  void faturaArsivSunucuyaGonder({
    guid: uid,
    mikroKabulZaman: zaman,
    eFaturaID: card.dataset?.efaturaId,
    cariUnvan: card.dataset?.cariUnvan,
    faturaTipi: card.dataset?.faturaTipMetin,
  });
  const btn = card.querySelector('button[data-ac="fatura-kabul"]');
  if (btn) {
    btn.textContent = "Kabul gönderildi";
    btn.disabled = true;
  }
  card.dataset.mikroKabulTamam = "1";
  const btnIr = card.querySelector('button[data-ac="irsaliye-sync"]');
  if (btnIr) {
    btnIr.disabled = true;
    btnIr.textContent = "İrsaliye tamam";
    btnIr.title = "Mikro kabulü tamamlandı; irsaliye yeniden gönderilmez.";
  }
  const cb = card.querySelector('input[data-ek="kabul-sec"]');
  if (cb) {
    cb.checked = false;
    cb.disabled = true;
  }
}

/**
 * Tek belge: Mikro evrak + GİB kabul (irsaliye aşaması önceden bitmiş olmalı).
 * @param {string} uid
 * @param {Record<string, unknown>} [kabulOzeti]
 * @param {{ sessizAlert?: boolean, topluKabulAkisi?: boolean, onAsama?: (asama: string, mesaj?: string) => void }} [opts]
 */
/** Mal içermeyen (stoğa girmeyecek) fatura kalemleri — bunlar için irsaliye oluşturulmaz. */
const FIYAT_FARKI_KALEM_DESENI =
  /f[iı]yat\s*fark|[iı]ade\s*fark|kur\s*fark|vade\s*fark|fark\s*fatura|eko\s*[iı]ade|prim\b|bonus/i;

/**
 * İrsaliyesiz faturada (mal kalemli) irsaliyeyi otomatik oluşturur:
 * fiyat farkı vb. ise «manuel»; toplu kabul 1. turunda «ertelendi»; aksi halde sıradaki
 * OTO-n numarasıyla, şubesi kullanıcıya seçtirilen onay ekranı → IrsaliyeKaydetV2 → Mikro’dan doğrulama.
 * @param {string} uid
 * @param {{ stokKartiGerekirseErtele?: boolean, islemAdimlari: string[], card?: HTMLElement | null }} p
 * @returns {Promise<{ durum: "tamam"|"manuel"|"ertelendi"|"iptal"|"hata", irsaliyeNo?: string, mesaj: string, issueDateIso?: string }>}
 */
async function irsaliyesizOtomatikIrsaliyeHazirla(uid, p) {
  const islemAdimlari = p.islemAdimlari;
  try {
    const r = await fetch(xmlApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuid: uid,
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
        eFaturaTipi: 1,
        eBelgeTipi: 1,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.basarili || typeof j.xml !== "string") {
      return { durum: "hata", mesaj: `Fatura XML’i alınamadı (${String(j.hata ?? r.status)}).` };
    }
    const doc = new DOMParser().parseFromString(j.xml, "application/xml");
    if (doc.querySelector("parsererror")) {
      return { durum: "hata", mesaj: "Fatura XML’i çözümlenemedi." };
    }
    const satirEl = tumInvoiceLine(doc.documentElement);
    const kalemler = satirEl.map((el) => ublSatirOku(el));
    const malsiz = kalemler.filter((k) => FIYAT_FARKI_KALEM_DESENI.test(String(k.urun ?? "")));
    if (!kalemler.length || malsiz.length > 0) {
      const m =
        "Bu fatura mal içermiyor (fiyat farkı / iade farkı vb.: " +
        `${malsiz.map((k) => `«${String(k.urun ?? "").trim()}»`).slice(0, 3).join(", ") || "kalem yok"}). ` +
        "İrsaliye oluşturulmaz; Mikro’da elle işleyin. Evrak oluşturulmadı, GİB kabulü gönderilmedi.";
      islemAdimlari.push(`[İrsaliyesiz] ${m}`);
      return { durum: "manuel", mesaj: m };
    }

    if (p.stokKartiGerekirseErtele) {
      const m = "İrsaliyesiz fatura — «İrsaliye otomatik oluşturulsun mu?» onayı gerekiyor; toplu kabulde SONA ERTELENDİ.";
      islemAdimlari.push(`[İrsaliyesiz] ${m}`);
      return { durum: "ertelendi", mesaj: m };
    }

    const rs = await fetch(`${apiBaseUrl()}/api/irsaliye-sonraki-sira`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
      }),
    });
    const js = await rs.json().catch(() => ({}));
    if (!js.basarili || !js.irsaliyeNo) {
      return { durum: "hata", mesaj: `Otomatik irsaliye numarası alınamadı: ${String(js.hata || rs.status)}` };
    }
    const irsaliyeNo = String(js.irsaliyeNo);
    const issueDateIso = ublFaturaIssueDateIso(doc);
    try {
      await stokListeOzetiTamponunuDoldur(oturum.auth, null);
    } catch (eT) {
      // Önbellek yoksa stok kodları canlı aramayla / XML kodlarıyla çözülür; akış durmaz.
      islemAdimlari.push(`[İrsaliyesiz] Stok önbelleği yüklenemedi (${String(eT?.message || eT)}); devam ediliyor.`);
    }

    const belge = String(p.card?.dataset?.efaturaId ?? "").trim() || "bu fatura";
    islemAdimlari.push(`[İrsaliyesiz] «${belge}» için otomatik irsaliye önerisi: ${irsaliyeNo} (${satirEl.length} kalem) — onay bekleniyor.`);
    const kaydetSon = await irsaliyeMikrodaYoksaKaydet({
      auth: oturum.auth,
      irsaliyeNo,
      siparisHam: "",
      issueDateIso,
      satirEl,
      durum: null,
      islemAdimlari,
      card: p.card,
      depoSecimZorunlu: true,
      baglam:
        `«${belge}» faturasının irsaliyesi yok. İrsaliye otomatik oluşturulsun mu? ` +
        `Numara: ${irsaliyeNo}. Faturada şube bilgisi olmadığı için lütfen şubeyi (giriş deposu) seçin.`,
    });
    if (!kaydetSon.basarili) {
      return {
        durum: kaydetSon.iptal ? "iptal" : "hata",
        mesaj: kaydetSon.iptal
          ? "Otomatik irsaliye onaylanmadı; fatura işlenmedi."
          : `Otomatik irsaliye oluşturulamadı: ${kaydetSon.hata || "IrsaliyeKaydet başarısız."}`,
      };
    }

    // Oluştu mu? Mikro’dan oku (numara Mikro’da değiştiyse burada yakalanır).
    for (let deneme = 0; deneme < 3; deneme++) {
      if (deneme > 0) await new Promise((res) => setTimeout(res, 500 * deneme));
      const rY = await fetch(irsaliyeSatirlariApiUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kullaniciKodu: oturum.auth.kullaniciKodu,
          sifre: oturum.auth.sifre,
          calismaYili: oturum.auth.calismaYili,
          irsaliyeNos: [irsaliyeNo],
          belgeNoEsle: false,
        }),
      }).catch(() => null);
      const jY = rY ? await rY.json().catch(() => ({})) : {};
      if (Array.isArray(jY?.satirlar) && jY.satirlar.length > 0) {
        islemAdimlari.push(`[İrsaliyesiz] ${irsaliyeNo} oluşturuldu ve Mikro’da doğrulandı (${jY.satirlar.length} satır).`);
        return { durum: "tamam", irsaliyeNo, mesaj: `Otomatik irsaliye ${irsaliyeNo} oluşturuldu.`, issueDateIso };
      }
    }
    return {
      durum: "hata",
      mesaj: `${irsaliyeNo} kaydedildi görünüyor ancak Mikro’da okunamadı; fatura oluşturulmadı. Mikro’da kontrol edin.`,
    };
  } catch (e) {
    return { durum: "hata", mesaj: `Otomatik irsaliye hatası: ${String(e?.message || e)}` };
  }
}

const IRSALIYESIZ_FATURA_KAPALI_MESAJ =
  "Bu fatura irsaliyesiz (örn. fiyat farkı / iade farkı). Panel irsaliyesiz faturaları Mikro’ya işlemez; Mikro’da elle işleyin. Evrak oluşturulmadı, GİB kabulü gönderilmedi.";

async function gelenFaturaTekBelgeKabulEt(uid, kabulOzeti = {}, opts = {}) {
  const sessiz = opts.sessizAlert === true;
  const topluKabulAkisi = opts.topluKabulAkisi === true;
  /** @type {(asama: string, mesaj?: string) => void} */
  const onAsama =
    typeof opts.onAsama === "function" ? opts.onAsama : () => {};
  /** @type {string[]} */
  const kabulAdimlari = Array.isArray(kabulOzeti.islemAdimlari)
    ? [.../** @type {string[]} */ (kabulOzeti.islemAdimlari)]
    : [];
  /** @type {{ evrak: { durum: string, mesaj: string }, gibKabul: { durum: string, mesaj: string } }} */
  const asamalar = {
    evrak: faturaKabulAsamaKaydi("beklemede"),
    gibKabul: faturaKabulAsamaKaydi("beklemede"),
  };

  if (!oturum?.auth) {
    const m = "Oturum bilgisi yok.";
    asamalar.evrak = faturaKabulAsamaKaydi("hata", m);
    asamalar.gibKabul = faturaKabulAsamaKaydi("atlandi", "Oturum yok.");
    return { basarili: false, asamalar, hataOzeti: m, kabulAdimlari };
  }

  const card = kartGuidIleBul(uid);
  const belgeNo = String(card?.dataset?.efaturaId ?? "").trim();
  /** opts.irsaliyeListeOverride: irsaliyesiz faturada otomatik oluşturulan irsaliye (OTO-n). */
  const irliste =
    Array.isArray(opts.irsaliyeListeOverride) && opts.irsaliyeListeOverride.length
      ? opts.irsaliyeListeOverride.map((x) => String(x ?? "").trim()).filter(Boolean)
      : irsaliyeNoListesiXmlden(uid);

  // İrsaliyesiz faturalar (fiyat farkı / iade farkı vb.) panelden işlenmez:
  // AlımSatım yolu tutarsız evrak açıyordu (tutar 0, şube tahmini) ve evrak kurulamazsa
  // yalnızca GİB kabulü gönderiliyordu. Evrak da GİB kabul de gönderilmez; Mikro’da elle işlenir.
  if (irliste.length === 0) {
    const m = asistanXmlMetaCache.has(String(uid ?? "").trim())
      ? IRSALIYESIZ_FATURA_KAPALI_MESAJ
      : "Fatura XML’i (irsaliye bilgisi) henüz yüklenmedi; sayfayı yenileyip tekrar deneyin. Evrak oluşturulmadı, GİB kabulü gönderilmedi.";
    kabulAdimlari.push(`${uid.slice(0, 8)}… ${m}`);
    asamalar.evrak = faturaKabulAsamaKaydi("hata", m);
    asamalar.gibKabul = faturaKabulAsamaKaydi("atlandi", "İrsaliyesiz fatura — GİB kabul gönderilmedi.");
    onAsama("hata", m);
    return { basarili: false, asamalar, hataOzeti: m, kabulAdimlari };
  }

  const evrakGerekli = belgeMikroEvrakGerekliMi(uid);
  let evrakOk = false;
  /** @type {string} */
  let evrakHata = "";

  if (irliste.length > 0) {
    const meta = asistanXmlMetaCache.get(uid);
    const gibEvrakIr = gibFaturaNoEvrakKimligiCoz(belgeNo);
    const irOzSatir = Array.isArray(kabulOzeti.irsaliyeSatirOzeti)
      ? /** @type {unknown[]} */ (kabulOzeti.irsaliyeSatirOzeti)
      : [];
    const mikroMap =
      kabulOzeti.mikroIrsaliyeEvrakMap &&
        typeof kabulOzeti.mikroIrsaliyeEvrakMap === "object"
        ? /** @type {Record<string, { sth_evrakno_seri: string, sth_evrakno_sira: number, sth_evraktip?: number }>} */ (
          kabulOzeti.mikroIrsaliyeEvrakMap
        )
        : {};
    try {
      const iz = await irsaliyedenFaturaTekBelge(uid, irliste, {
        belgeNo,
        gibEvrakIr,
        issueDateIso:
          meta?.issueDateIso ??
          (typeof kabulOzeti.issueDateIso === "string"
            ? kabulOzeti.issueDateIso
            : undefined),
        mikroIrsaliyeEvrakMap: mikroMap,
        kabulAdimlari,
        irsaliyeSatirOzeti: irOzSatir,
        stokOnKontrolMuafKodlar: Array.isArray(kabulOzeti.stokOnKontrolMuafKodlar)
          ? /** @type {string[]} */ (kabulOzeti.stokOnKontrolMuafKodlar)
          : [],
        topluKabulAkisi,
      });
      const irTesh =
        iz.irsaliyedenTeshis != null &&
          typeof iz.irsaliyedenTeshis === "object" &&
          !Array.isArray(iz.irsaliyedenTeshis)
          ? /** @type {Record<string, unknown>} */ (iz.irsaliyedenTeshis)
          : null;
      const mikroIcTesh =
        irTesh?.mikroIcEvrak != null &&
          typeof irTesh.mikroIcEvrak === "object" &&
          !Array.isArray(irTesh.mikroIcEvrak)
          ? /** @type {{ gosterim?: string, seri?: string, sira?: number, siraMetin?: string, evrakTip?: string }} */ (
            irTesh.mikroIcEvrak
          )
          : null;
      if (mikroIcTesh) mikroIcEvrakKartaYaz(card, mikroIcTesh);
      if (irsaliyedenYanitEvrakOlustuMu(iz)) {
        evrakOk = true;
        const evOz = iz.evrakOzeti;
        const serM =
          evOz && typeof evOz === "object" && !Array.isArray(evOz)
            ? String(
                /** @type {Record<string, unknown>} */(evOz).evrakno_seri ?? "",
            ).trim()
            : "";
        const siraM =
          evOz && typeof evOz === "object" && !Array.isArray(evOz)
            ? String(
                /** @type {Record<string, unknown>} */(evOz).evrakno_sira ?? "",
            ).trim()
            : "";
        asamalar.evrak = faturaKabulAsamaKaydi(
          "tamam",
          serM && siraM
            ? `Alış faturası oluşturuldu (${serM}-${siraM})`
            : mikroIcTesh?.gosterim
              ? `Alış faturası oluşturuldu (${mikroIcTesh.gosterim})`
              : "İrsaliyeden fatura evrakı oluşturuldu",
        );
      } else {
        evrakHata =
          mikroApiJsonHataMetni(iz) ||
          String(iz.hata ?? "").trim() ||
          "Mikro evrak oluşmadı";
        asamalar.evrak = faturaKabulAsamaKaydi("hata", evrakHata);
        asamalar.gibKabul = faturaKabulAsamaKaydi(
          "atlandi",
          "Evrak oluşmadığı için GİB kabul gönderilmedi.",
        );
        return {
          basarili: false,
          asamalar,
          hataOzeti: evrakHata,
          kabulAdimlari,
        };
      }
    } catch (e) {
      evrakHata = String((e instanceof Error && e.message) || e);
      asamalar.evrak = faturaKabulAsamaKaydi("hata", evrakHata);
      asamalar.gibKabul = faturaKabulAsamaKaydi(
        "atlandi",
        "Evrak oluşmadığı için GİB kabul gönderilmedi.",
      );
      return {
        basarili: false,
        asamalar,
        hataOzeti: evrakHata,
        kabulAdimlari,
      };
    }
  } else if (evrakGerekli) {
    const { satir, uyari } = alimSatimEvragiSatirKurgula(uid);
    if (!satir) {
      evrakHata = uyari || "AlımSatım evrak satırı oluşturulamadı.";
      asamalar.evrak = faturaKabulAsamaKaydi("hata", evrakHata);
      asamalar.gibKabul = faturaKabulAsamaKaydi(
        "atlandi",
        "Evrak oluşmadığı için GİB kabul gönderilmedi.",
      );
      return {
        basarili: false,
        asamalar,
        hataOzeti: evrakHata,
        kabulAdimlari,
      };
    }
    try {
      const rAs = await fetch(gelenFaturaKabulApiUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kullaniciKodu: oturum.auth.kullaniciKodu,
          sifre: oturum.auth.sifre,
          calismaYili: oturum.auth.calismaYili,
          uuids: [uid],
          atlaGelenFaturalarKabul: true,
          sadeceEvrak: true,
          alimSatimEvraklari: [satir],
          alimSatimRootSubeNo: Number(satir.cha_subeno) || 0,
        }),
      });
      const jAs = await rAs.json().catch(() => ({}));
      const ae = jAs?.alimSatimEvragi;
      if (ae?.basarili) {
        evrakOk = true;
        const ozAs = ae?.evrakOzeti;
        const serM =
          ozAs && typeof ozAs === "object" && !Array.isArray(ozAs)
            ? String(
                /** @type {Record<string, unknown>} */(ozAs).evrakno_seri ?? "",
            ).trim()
            : "";
        const siraM =
          ozAs && typeof ozAs === "object" && !Array.isArray(ozAs)
            ? String(
                /** @type {Record<string, unknown>} */(ozAs).evrakno_sira ?? "",
            ).trim()
            : "";
        asamalar.evrak = faturaKabulAsamaKaydi(
          "tamam",
          serM && siraM
            ? `AlımSatım evrak kaydı (${serM}-${siraM})`
            : "AlımSatım evrak kaydı oluşturuldu",
        );
      } else {
        evrakHata =
          mikroApiJsonHataMetni(ae || jAs) ||
          String(jAs.hata ?? "AlımSatım reddedildi.");
        asamalar.evrak = faturaKabulAsamaKaydi("hata", evrakHata);
        asamalar.gibKabul = faturaKabulAsamaKaydi(
          "atlandi",
          "Evrak oluşmadığı için GİB kabul gönderilmedi.",
        );
        return {
          basarili: false,
          asamalar,
          hataOzeti: evrakHata,
          kabulAdimlari,
        };
      }
    } catch (e) {
      evrakHata = String((e instanceof Error && e.message) || e);
      asamalar.evrak = faturaKabulAsamaKaydi("hata", evrakHata);
      asamalar.gibKabul = faturaKabulAsamaKaydi(
        "atlandi",
        "Evrak oluşmadığı için GİB kabul gönderilmedi.",
      );
      return {
        basarili: false,
        asamalar,
        hataOzeti: evrakHata,
        kabulAdimlari,
      };
    }
  } else {
    evrakOk = true;
    asamalar.evrak = faturaKabulAsamaKaydi(
      "atlandi",
      "Bu belge için ayrı Mikro evrak adımı gerekmedi.",
    );
  }

  if (GELEN_FATURA_MIKRO_KABUL_ATLA) {
    asamalar.gibKabul = faturaKabulAsamaKaydi(
      "atlandi",
      "Test modu: GİB kabul atlandı (yalnızca evrak).",
    );
    if (evrakOk || !evrakGerekli) {
      return { basarili: true, asamalar, hataOzeti: "", kabulAdimlari };
    }
    return {
      basarili: false,
      asamalar,
      hataOzeti: evrakHata || "Evrak tamamlanamadı.",
      kabulAdimlari,
    };
  }

  if (!evrakOk && evrakGerekli) {
    asamalar.gibKabul = faturaKabulAsamaKaydi(
      "atlandi",
      "Evrak oluşmadığı için GİB kabul gönderilmedi.",
    );
    return {
      basarili: false,
      asamalar,
      hataOzeti: evrakHata || "Mikro evrak oluşmadı.",
      kabulAdimlari,
    };
  }

  /** @type {{ kod: string, ad: string, barkod?: string }[]} */
  let stokEkKabulSonrasi = [];
  const denemeUst = 2;
  /** @type {{ basarili?: boolean, hata?: string }} */
  let jSon = { basarili: false };
  onAsama("gib", "GİB kabul gönderiliyor…");
  for (let deneme = 1; deneme <= denemeUst; deneme++) {
    const r = await fetch(gelenFaturaKabulApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
        uuids: [uid],
        atlaGelenFaturalarKabul: false,
      }),
    });
    try {
      jSon = await r.json();
    } catch {
      jSon = { basarili: false, hata: "Sunucu yanıtı okunamadı." };
    }
    const errTam = mikroApiJsonHataMetni(jSon);
    if (jSon.basarili) break;

    kabulAdimlari.push(
      `GelenFaturalarKabul (${deneme}/${denemeUst}): reddedildi — ${errTam || jSon.hata || `HTTP ${r.status}`}`,
    );

    if (
      deneme === 1 &&
      mikroHatasiStokKaynakliMi(errTam || jSon.hata || "")
    ) {
      kabulAdimlari.push(
        "Stok kaynaklı reddetme; DahiliStok deneniyor, ardından GİB kabul tekrarlanacak.",
      );
      const dh = await dahiliStokTumKalemXmlIle(uid, kabulAdimlari, uid.slice(0, 8));
      stokEkKabulSonrasi = stokKartOzetiBirlestir(
        stokEkKabulSonrasi,
        dh.stokKartlariEklenen || [],
      );
      if (dh.basarili) {
        kabulAdimlari.push("Dahili stok güncellendi; GİB kabul yeniden gönderiliyor.");
        continue;
      }
      kabulAdimlari.push(
        "Dahili stok gönderimi başarısız — GİB kabul yeniden denenmeyecek.",
      );
    }

    const gibHata = errTam || jSon.hata || "Mikro fatura kabul reddedildi.";
    asamalar.gibKabul = faturaKabulAsamaKaydi("hata", gibHata);
    if (!sessiz) alert(gibHata);
    return {
      basarili: false,
      asamalar,
      hataOzeti: gibHata,
      kabulAdimlari,
      stokKartlariEklenen: stokEkKabulSonrasi,
    };
  }

  if (!jSon?.basarili) {
    const gibHata = String(jSon?.hata || "GİB kabul başarısız.");
    asamalar.gibKabul = faturaKabulAsamaKaydi("hata", gibHata);
    return {
      basarili: false,
      asamalar,
      hataOzeti: gibHata,
      kabulAdimlari,
      stokKartlariEklenen: stokEkKabulSonrasi,
    };
  }

  asamalar.gibKabul = faturaKabulAsamaKaydi(
    "tamam",
    "GİB gelen fatura kabulü tamamlandı.",
  );
  kabulAdimlari.push("GelenFaturalarKabul (GİB): başarılı.");
  return {
    basarili: true,
    asamalar,
    hataOzeti: "",
    kabulAdimlari,
    stokKartlariEklenen: stokEkKabulSonrasi,
  };
}

/**
 * Tek fatura: irsaliye → evrak → GİB (tam pipeline).
 * @param {string} uid
 * @param {{ topluKabulModu?: boolean, stokKartiGerekirseErtele?: boolean }} [opts]
 */
async function tekFaturaTamKabulIsle(uid, opts = {}) {
  const topluKabulModu = opts.topluKabulModu === true;
  const stokKartiGerekirseErtele = opts.stokKartiGerekirseErtele === true;
  // Çoklu kabulde per-fatura Telegram mesajı susturulur; toplu akış sonunda tek mesaj atılır.
  const telegramSustur = opts.telegramSustur === true;
  /** @type {(guid: string, asama: string, mesaj?: string) => void} */
  const onAsama =
    typeof opts.onAsama === "function" ? opts.onAsama : () => {};
  const g = String(uid || "").trim();
  const card = kartGuidIleBul(g);
  /** @type {{
   *   guid: string,
   *   eFaturaID: string,
   *   cariUnvan: string,
   *   faturaTipi: string,
   *   subeAdi: string,
   *   basarili: boolean,
   *   asamalar: { irsaliye: { durum: string, mesaj: string }, evrak: { durum: string, mesaj: string }, gibKabul: { durum: string, mesaj: string } },
   *   hataOzeti: string,
   *   islemAdimlari: string[],
   *   kabulOzeti?: Record<string, unknown>,
   * }} */
  const sonuc = {
    guid: g,
    eFaturaID: String(card?.dataset?.efaturaId ?? "").trim() || "—",
    cariUnvan: String(card?.dataset?.cariUnvan ?? "").trim() || "—",
    faturaTipi: String(card?.dataset?.faturaTipMetin ?? "").trim() || "—",
    subeAdi: String(card?.dataset?.subeAdi ?? "").trim() || "—",
    basarili: false,
    ertelendi: false,
    asamalar: {
      irsaliye: faturaKabulAsamaKaydi("beklemede"),
      evrak: faturaKabulAsamaKaydi("beklemede"),
      gibKabul: faturaKabulAsamaKaydi("beklemede"),
    },
    hataOzeti: "",
    islemAdimlari: [],
  };

  if (!g || !oturum?.auth) {
    sonuc.hataOzeti = "Oturum veya fatura GUID eksik.";
    sonuc.asamalar.irsaliye = faturaKabulAsamaKaydi("hata", sonuc.hataOzeti);
    sonuc.asamalar.evrak = faturaKabulAsamaKaydi("atlandi", "—");
    sonuc.asamalar.gibKabul = faturaKabulAsamaKaydi("atlandi", "—");
    onAsama(g, "hata", sonuc.hataOzeti);
    return sonuc;
  }

  if (card && cariArifogluMu(card.dataset.cariUnvan)) {
    sonuc.hataOzeti = ARIFOGLU_YORE_AKISI_KAPALI_MESAJ;
    sonuc.asamalar.irsaliye = faturaKabulAsamaKaydi("hata", sonuc.hataOzeti);
    sonuc.asamalar.evrak = faturaKabulAsamaKaydi("atlandi", "Arifoğlu — Yöre akışı kapalı.");
    sonuc.asamalar.gibKabul = faturaKabulAsamaKaydi("atlandi", "Arifoğlu — Yöre akışı kapalı.");
    onAsama(g, "hata", sonuc.hataOzeti);
    return sonuc;
  }

  /** @type {Record<string, unknown>} */
  let kabulOzeti = {};

  /** İrsaliyesiz faturada otomatik oluşturulan irsaliye (OTO-n) → evrak adımı irsaliyeden fatura yoluna gider. */
  /** @type {string[]} */
  let irsaliyeListeOverride = [];
  if (card && kartIrsaliyesizMi(card)) {
    onAsama(g, "irsaliye", "İrsaliyesiz fatura · otomatik irsaliye…");
    const ot = await irsaliyesizOtomatikIrsaliyeHazirla(g, {
      stokKartiGerekirseErtele,
      islemAdimlari: sonuc.islemAdimlari,
      card,
    });
    if (ot.durum === "ertelendi") {
      sonuc.ertelendi = true;
      sonuc.asamalar.irsaliye = faturaKabulAsamaKaydi("beklemede", ot.mesaj);
      sonuc.asamalar.evrak = faturaKabulAsamaKaydi("beklemede", "Ertelendi.");
      sonuc.asamalar.gibKabul = faturaKabulAsamaKaydi("beklemede", "Ertelendi.");
      onAsama(g, "ertelendi", ot.mesaj);
      return sonuc;
    }
    if (ot.durum !== "tamam" || !ot.irsaliyeNo) {
      sonuc.hataOzeti = ot.mesaj;
      sonuc.asamalar.irsaliye = faturaKabulAsamaKaydi("hata", ot.mesaj);
      sonuc.asamalar.evrak = faturaKabulAsamaKaydi("atlandi", "Otomatik irsaliye yok — evrak oluşturulmadı.");
      sonuc.asamalar.gibKabul = faturaKabulAsamaKaydi("atlandi", "GİB kabul gönderilmedi.");
      onAsama(g, "hata", ot.mesaj);
      return sonuc;
    }
    irsaliyeListeOverride = [ot.irsaliyeNo];
    kabulOzeti = { ...kabulOzeti, issueDateIso: ot.issueDateIso };
    sonuc.asamalar.irsaliye = faturaKabulAsamaKaydi("tamam", ot.mesaj);
    onAsama(g, "evrak", "Otomatik irsaliyeden fatura oluşturuluyor…");
  } else {
    onAsama(g, "irsaliye", "İrsaliye senkronu…");
    const ir = await irsaliyeKalemleriArkaPlanda(g, {
      sessizUyarilar: true,
      stokKartiGerekirseErtele,
    });
    sonuc.islemAdimlari = Array.isArray(ir.islemAdimlari)
      ? [...ir.islemAdimlari]
      : [];
    if (ir.ertelendi) {
      sonuc.ertelendi = true;
      const neden =
        ir.irsaliyeKaydetGerekli
          ? "İrsaliyeKaydet onayı gerekli — fatura sona ertelendi."
          : "Stok kartı / onay gerekli — fatura sona ertelendi.";
      sonuc.asamalar.irsaliye = faturaKabulAsamaKaydi("beklemede", neden);
      sonuc.asamalar.evrak = faturaKabulAsamaKaydi("beklemede", "Ertelendi.");
      sonuc.asamalar.gibKabul = faturaKabulAsamaKaydi("beklemede", "Ertelendi.");
      onAsama(g, "ertelendi", neden);
      return sonuc;
    }
    if (!ir.basarili) {
      const m = String(ir.hata || "İrsaliye tamamlanamadı.").trim();
      sonuc.asamalar.irsaliye = faturaKabulAsamaKaydi("hata", m);
      sonuc.asamalar.evrak = faturaKabulAsamaKaydi(
        "atlandi",
        "İrsaliye başarısız — evrak adımına geçilmedi.",
      );
      sonuc.asamalar.gibKabul = faturaKabulAsamaKaydi(
        "atlandi",
        "İrsaliye başarısız — GİB kabul gönderilmedi.",
      );
      sonuc.hataOzeti = m;
      onAsama(g, "hata", m);
      return sonuc;
    }
    const irSay = Number(ir.irsaliyeGuncellenenSatir ?? 0) || 0;
    sonuc.asamalar.irsaliye = faturaKabulAsamaKaydi(
      "tamam",
      irSay > 0
        ? `${irSay} irsaliye kalemi işlendi`
        : "İrsaliye senkronu tamamlandı",
    );
    kabulOzeti = {
      irsaliyeGuncellenenSatir: ir.irsaliyeGuncellenenSatir ?? 0,
      islemAdimlari: ir.islemAdimlari,
      irsaliyeSatirOzeti: ir.irsaliyeSatirOzeti,
      stokKartlariEklenen: ir.stokKartlariEklenen,
      stokOnKontrolMuafKodlar: ir.stokOnKontrolMuafKodlar,
      mikroIrsaliyeEvrakMap: ir.mikroIrsaliyeEvrakMap,
      issueDateIso: ir.issueDateIso,
    };
    onAsama(g, "evrak", "Evrak oluşturuluyor…");
  }

  const evrakGib = await gelenFaturaTekBelgeKabulEt(g, kabulOzeti, {
    sessizAlert: true,
    topluKabulAkisi: topluKabulModu,
    onAsama: (asama, mesaj) => onAsama(g, asama, mesaj),
    ...(irsaliyeListeOverride.length ? { irsaliyeListeOverride } : {}),
  });
  sonuc.asamalar.evrak = evrakGib.asamalar.evrak;
  sonuc.asamalar.gibKabul = evrakGib.asamalar.gibKabul;
  sonuc.islemAdimlari = sonuc.islemAdimlari.concat(
    evrakGib.kabulAdimlari || [],
  );
  sonuc.kabulOzeti = {
    ...kabulOzeti,
    stokKartlariEklenen: stokKartOzetiBirlestir(
      /** @type {{ kod: string, ad: string, barkod?: string }[]} */(
        kabulOzeti.stokKartlariEklenen || []
      ),
      evrakGib.stokKartlariEklenen || [],
    ),
  };

  if (evrakGib.basarili) {
    sonuc.basarili = true;
    faturaKartiKabulTamamlandiIsaretle(g);
    if (card) faturaKabulAlaniniGoster(card);
    onAsama(g, "tamam", "Kabul tamamlandı");
    void kabulRaporunuKaliciKaydet({
      ...sonuc,
      telegramSustur,
      irsaliyeGuncellenenSatir: kabulOzeti.irsaliyeGuncellenenSatir ?? 0,
      irsaliyeSatirOzeti: kabulOzeti.irsaliyeSatirOzeti || [],
      stokKartlariEklenen: sonuc.kabulOzeti?.stokKartlariEklenen || [],
      mikroIcEvrak:
        card?.dataset?.mikroEvrakSira
          ? {
            seri: String(card.dataset.mikroEvrakSeri ?? ""),
            sira: Number(card.dataset.mikroEvrakSira) || 0,
            siraMetin: String(card.dataset.mikroEvrakSira ?? ""),
            evrakTip: String(card.dataset.mikroEvrakTip ?? ""),
            gosterim: `${card.dataset.mikroEvrakSeri || "—"} / ${card.dataset.mikroEvrakSira}`,
          }
          : undefined,
    });
  } else {
    sonuc.hataOzeti =
      evrakGib.hataOzeti ||
      sonuc.asamalar.gibKabul.mesaj ||
      sonuc.asamalar.evrak.mesaj ||
      "Kabul tamamlanamadı.";
      onAsama(g, "hata", sonuc.hataOzeti);
  }

  return sonuc;
}

/**
 * @param {"tamam"|"hata"|"atlandi"|"beklemede"|string} durum
 */
function topluKabulAsamaHucre(durum) {
  const d = String(durum || "beklemede");
  const span = document.createElement("span");
  span.className = "toplu-kabul-asama-hucre";
  if (d === "tamam") {
    span.classList.add("toplu-kabul-asama-tamam");
    span.textContent = "Tamam";
    span.title = "Bu adım başarıyla tamamlandı";
  } else if (d === "hata") {
    span.classList.add("toplu-kabul-asama-hata");
    span.textContent = "Hata";
    span.title = "Bu adımda hata oluştu";
  } else if (d === "atlandi") {
    span.classList.add("toplu-kabul-asama-atlandi");
    span.textContent = "Atlandı";
    span.title = "Bu adım uygulanmadı veya gerekmedi";
  } else {
    span.classList.add("toplu-kabul-asama-beklemede");
    span.textContent = "—";
  }
  return span;
}

/**
 * @param {Awaited<ReturnType<typeof tekFaturaTamKabulIsle>>[]} sonuclar
 */
function topluKabulOzetiModalGoster(sonuclar) {
  if (!kabulOzetModal || !kabulOzetIcerik) return;
  kabulOzetIcerik.replaceChildren();

  const baslikEl = document.getElementById("kabul-ozet-title");
  const okN = sonuclar.filter((s) => s.basarili).length;
  const failN = sonuclar.length - okN;
  if (baslikEl) {
    baslikEl.textContent =
      failN === 0
        ? `Toplu kabul tamamlandı (${okN} fatura)`
        : `Toplu kabul özeti (${okN} başarılı, ${failN} başarısız)`;
  }

  const banner = document.createElement("div");
  banner.className = "kabul-ozet-banner toplu-kabul-banner";
  const banStrong = document.createElement("strong");
  banStrong.textContent =
    failN === 0
      ? "Seçilen faturaların tamamı kabul edildi."
      : `${okN} fatura kabul edildi, ${failN} fatura tamamlanamadı.`;
  banner.appendChild(banStrong);
  banner.appendChild(
    document.createTextNode(
      " Her satırda hangi aşamaların bittiğini görebilirsiniz; ayrıntılar için fatura altındaki özeti açın.",
    ),
  );

  const tbl = document.createElement("table");
  tbl.className = "kabul-ozet-mini-tablo toplu-kabul-ozet-tablo";
  tbl.innerHTML =
    "<thead><tr><th>Fatura</th><th>Cari</th><th>Sonuç</th><th>İrsaliye</th><th>Evrak</th><th>GİB kabul</th><th>Özet / neden</th></tr></thead>";
  const tb = document.createElement("tbody");

  for (const s of sonuclar) {
    const tr = document.createElement("tr");
    if (s.basarili) tr.classList.add("toplu-kabul-satir-ok");
    else tr.classList.add("toplu-kabul-satir-hata");

    const tdF = document.createElement("td");
    const fStrong = document.createElement("strong");
    fStrong.textContent = s.eFaturaID || "—";
    tdF.appendChild(fStrong);
    tr.appendChild(tdF);

    const tdC = document.createElement("td");
    tdC.textContent = s.cariUnvan || "—";
    tr.appendChild(tdC);

    const tdSon = document.createElement("td");
    const sonEt = document.createElement("span");
    sonEt.className = s.basarili
      ? "toplu-kabul-sonuc-etiket toplu-kabul-sonuc-ok"
      : "toplu-kabul-sonuc-etiket toplu-kabul-sonuc-hata";
    sonEt.textContent = s.basarili ? "Kabul edildi" : "Edilmedi";
    tdSon.appendChild(sonEt);
    tr.appendChild(tdSon);

    for (const key of /** @type {const} */ (["irsaliye", "evrak", "gibKabul"])) {
      const td = document.createElement("td");
      const hucre = topluKabulAsamaHucre(s.asamalar[key].durum);
      hucre.title = s.asamalar[key].mesaj || hucre.title;
      td.appendChild(hucre);
      tr.appendChild(td);
    }

    const tdN = document.createElement("td");
    tdN.className = "toplu-kabul-neden";
    if (s.basarili) {
      tdN.textContent = "Tüm gerekli adımlar tamamlandı.";
    } else {
      tdN.textContent = s.hataOzeti || "Bilinmeyen hata.";
    }
    tr.appendChild(tdN);

    tb.appendChild(tr);

    if (Array.isArray(s.islemAdimlari) && s.islemAdimlari.length > 0) {
      const trDet = document.createElement("tr");
      trDet.className = "toplu-kabul-detay-satir";
      const tdDet = document.createElement("td");
      tdDet.colSpan = 7;
      const wrap = document.createElement("div");
      wrap.className = "toplu-kabul-detay";
      kabulOzetIslemAdimlariEkle(wrap, s.islemAdimlari, {
        baslik: "Ne yapıldı?",
        faturaNo: s.eFaturaID || "",
      });
      // Başarılılarda özeti kapalı tut: dış details
      const dis = document.createElement("details");
      dis.className = "toplu-kabul-detay-kapak";
      if (!s.basarili) dis.open = true;
      const summ = document.createElement("summary");
      const { ozet } = islemAdimlariniKullaniciOzetineCevir(s.islemAdimlari);
      summ.textContent = s.basarili
        ? `${s.eFaturaID} — işlem özeti (${ozet.length} madde)`
        : `${s.eFaturaID} — hata ayrıntısı`;
      dis.appendChild(summ);
      while (wrap.firstChild) dis.appendChild(wrap.firstChild);
      tdDet.appendChild(dis);
      trDet.appendChild(tdDet);
      tb.appendChild(trDet);
    }
  }

  tbl.appendChild(tb);
  kabulOzetIcerik.appendChild(banner);
  kabulOzetIcerik.appendChild(tbl);
  const okGuidler = sonuclar
    .filter((s) => s?.basarili)
    .map((s) => String(s.guid || "").trim())
    .filter(Boolean);
  kabulOzetiKapatincaSilAyarla(okGuidler);
  kabulOzetRaporIndirBtnAyarla(okGuidler);
  kabulOzetModal.hidden = false;
}

/**
 * @param {string[]} guidListe
 */
/** Toplu kabul sırası seçimi (ekran / fatura no artan / azalan). */
const gridKabulSirasiSel = /** @type {HTMLSelectElement | null} */ (
  document.getElementById("grid-kabul-sirasi")
);
const KABUL_SIRASI_KEY = "ivmegida_kabul_sirasi";
try {
  const kayitli = localStorage.getItem(KABUL_SIRASI_KEY);
  if (gridKabulSirasiSel && kayitli && ["ekran", "artan", "azalan"].includes(kayitli)) {
    gridKabulSirasiSel.value = kayitli;
  }
} catch {
  /* tarayıcı depolaması kapalı olabilir */
}
gridKabulSirasiSel?.addEventListener("change", () => {
  try {
    localStorage.setItem(KABUL_SIRASI_KEY, gridKabulSirasiSel.value);
  } catch {
    /* yok say */
  }
  kartlariKabulSirasinaGoreGoster();
});

/**
 * Kartları ekranda da seçili kabul sırasına göre dizer (CSS order; DOM sırası değişmez,
 * «ekran» seçilince order temizlenir ve ilk diziliş geri gelir).
 */
function kartlariKabulSirasinaGoreGoster() {
  const kartlar = tumFaturaGridKonteynerleri().flatMap((k) => [...k.querySelectorAll("article.fatura-kart")]);
  const guidler = kartlar.map((a) => String(a.dataset.guid || ""));
  const mod = gridKabulSirasiSel?.value || "ekran";
  if (mod !== "artan" && mod !== "azalan") {
    for (const a of kartlar) a.style.order = "";
    return;
  }
  const sira = new Map(topluKabulSirasinaGoreDiz(guidler).map((g, i) => [g, i]));
  for (const a of kartlar) a.style.order = String(sira.get(String(a.dataset.guid || "")) ?? 0);
}

/**
 * Seçili kabul sırasına göre GUID listesini sıralar (fatura no doğal sıra; aynıysa ekran sırası korunur).
 * @param {string[]} liste
 */
function topluKabulSirasinaGoreDiz(liste) {
  const mod = gridKabulSirasiSel?.value || "ekran";
  if (mod !== "artan" && mod !== "azalan") return liste;
  const yon = mod === "artan" ? 1 : -1;
  const no = (g) => String(kartGuidIleBul(g)?.dataset?.efaturaId ?? "").trim().toUpperCase();
  return liste
    .map((g, i) => ({ g, i, n: no(g) }))
    .sort((a, b) => {
      if (!a.n && !b.n) return a.i - b.i;
      if (!a.n) return 1;
      if (!b.n) return -1;
      const c = a.n.localeCompare(b.n, "tr", { numeric: true });
      return c !== 0 ? c * yon : a.i - b.i;
    })
    .map((x) => x.g);
}

async function topluFaturaKabulAkisi(guidListe) {
  const liste = topluKabulSirasinaGoreDiz(
    (Array.isArray(guidListe) ? guidListe : [])
      .map((g) => String(g || "").trim())
      .filter(Boolean),
  );
  if (!liste.length) return;

  // Birden fazla fatura varsa: per-fatura Telegram sustur, sonda tek birleşik mesaj at.
  const coklukMu = liste.length > 1;

  if (!oturum?.auth) {
    alert("Oturum bilgisi yok. Giriş sayfasından tekrar deneyin.");
    return;
  }

  if (kabulIslemAktifMi()) {
    alert("Devam eden bir fatura kabul işlemi var. Lütfen bitmesini bekleyin.");
    return;
  }

  const topluBtns = [
    gridSecilenleriKabulBtn,
    gridTumunuOtomatikKabulBtn,
    gridSecilenleriYazdirBtn,
    gridTumunuYazdirBtn,
    gridGorunurleriSecBtn,
    gridSecimTemizleBtn,
    gridTumunuIsaretleBtn,
  ].filter(Boolean);
  for (const b of topluBtns) b.disabled = true;

  kabulIlerlemeAc(liste);

  /**
   * @param {string} guid
   * @param {string} asama
   * @param {string} [mesaj]
   */
  function asamaBildir(guid, asama, mesaj = "") {
    const a = String(asama || "");
    if (a === "ertelendi") {
      kabulIlerlemeGuncelle(guid, {
        durum: "ertelendi",
        asama: "ertelendi",
        mesaj: mesaj || "Sona alındı",
      });
      return;
    }
    if (a === "tamam") {
      kabulIlerlemeGuncelle(guid, {
        durum: "tamam",
        asama: "tamam",
        mesaj: mesaj || "Tamam",
        bitirdiMi: true,
      });
      return;
    }
    if (a === "hata") {
      kabulIlerlemeGuncelle(guid, {
        durum: "hata",
        asama: "hata",
        mesaj: mesaj || "Hata",
        bitirdiMi: true,
      });
      return;
    }
    kabulIlerlemeGuncelle(guid, {
      durum: "aktif",
      asama: a,
      mesaj: mesaj || "İşleniyor…",
    });
  }

  const tarihAralik = gibTarihAraligiGovdeden();
  /** @type {{ gibIlkTarih: string, gibSonTarih: string, faturaBelgeNo: string }[]} */
  const jumpBaglamaListesi = [];

  /** @type {Map<string, Awaited<ReturnType<typeof tekFaturaTamKabulIsle>>>} */
  const sonucMap = new Map();

  /**
   * @param {string} uid
   * @param {number} sira
   * @param {number} toplam
   * @param {boolean} stokKartiGerekirseErtele
   */
  async function faturayiIsle(uid, sira, toplam, stokKartiGerekirseErtele) {
    const card = kartGuidIleBul(uid);
    const btn = card?.querySelector('button[data-ac="fatura-kabul"]');
    if (btn) {
      btn.disabled = true;
      btn.textContent = `İşleniyor (${sira}/${toplam})…`;
    }
    asamaBildir(uid, "irsaliye", `Fatura ${sira}/${toplam} · irsaliye…`);
    const son = await tekFaturaTamKabulIsle(uid, {
      topluKabulModu: true,
      telegramSustur: coklukMu,
      stokKartiGerekirseErtele,
      onAsama: asamaBildir,
    });
    sonucMap.set(uid, son);
    if (son?.basarili) {
      const belgeNo = mikroFaturaBelgeNoBuyukHarf(son.eFaturaID);
      if (
        belgeNo &&
        belgeNo !== "—" &&
        tarihAralik.gibIlkTarih &&
        tarihAralik.gibSonTarih
      ) {
        jumpBaglamaListesi.push({
          gibIlkTarih: tarihAralik.gibIlkTarih,
          gibSonTarih: tarihAralik.gibSonTarih,
          faturaBelgeNo: belgeNo,
          cariUnvan: String(son.cariUnvan ?? "").trim(),
        });
      }
    }
    if (btn && son?.ertelendi) {
      btn.disabled = false;
      btn.textContent = "Fatura kabul (sona bırakıldı)…";
    } else if (btn && !son?.basarili) {
      btn.disabled = false;
      btn.textContent = "Fatura kabul";
    }
    return son;
  }

  try {
    // 1. tur: onay/stok gerektirmeyenleri hemen işle; gerektirenleri ertele.
    /** @type {string[]} */
    const ertelenenler = [];
    for (let i = 0; i < liste.length; i++) {
      const son = await faturayiIsle(liste[i], i + 1, liste.length, true);
      if (son?.ertelendi) ertelenenler.push(liste[i]);
    }

    // 2. tur: stok kartı / IrsaliyeKaydet onayı gereken (ertelenen) faturaları işle.
    if (ertelenenler.length > 0) {
      console.log(
        `[ivmegida][toplu-kabul] ${ertelenenler.length} fatura stok/IrsaliyeKaydet onayı gerektirdiği için sona bırakıldı; şimdi işleniyor.`,
      );
      for (let i = 0; i < ertelenenler.length; i++) {
        // Ertelenmiş kayıt tekrar işlenirken biten sayaçtan düşürülmesin diye yeniden aktif et
        kabulIlerlemeGuncelle(ertelenenler[i], {
          durum: "aktif",
          asama: "irsaliye",
          mesaj: "Onay sonrası yeniden işleniyor…",
        });
        await faturayiIsle(ertelenenler[i], i + 1, ertelenenler.length, false);
      }
    }

    /** @type {Awaited<ReturnType<typeof tekFaturaTamKabulIsle>>[]} */
    const sonuclar = liste
      .map((uid) => sonucMap.get(uid))
      .filter((s) => s != null);

    if (jumpBaglamaListesi.length > 0) {
      jumpBaglamaSonListeKaydet(jumpBaglamaListesi);
      if (kabulIlerlemeAlt) {
        kabulIlerlemeAlt.textContent = "Mikro Jump toplu bağlama başlatılıyor…";
      }
      try {
        const rJump = await fetch(mikroJumpTopluBaglamaApiUrl(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ faturalar: jumpBaglamaListesi }),
        });
        const jJump = await rJump.json().catch(() => ({}));
        if (jJump?.basarili) {
          console.log(
            `[ivmegida][toplu-kabul] Mikro Jump toplu bağlama başlatıldı (${jumpBaglamaListesi.length} fatura).`,
          );
        } else {
          console.warn(
            "[ivmegida][toplu-kabul] Mikro Jump toplu bağlama başlatılamadı:",
            jJump?.hata || jJump?.mikroJump?.hata || "bilinmeyen hata",
          );
        }
      } catch (eJump) {
        console.warn(
          "[ivmegida][toplu-kabul] Mikro Jump toplu bağlama isteği başarısız:",
          eJump instanceof Error ? eJump.message : eJump,
        );
      }
    }

    const okGuidler = sonuclar
      .filter((s) => s?.basarili)
      .map((s) => String(s.guid || "").trim())
      .filter(Boolean);
    await kabulRaporKayitlariniBekle(okGuidler);

    // Çoklu kabul: tek birleşik Telegram bildirimi (buton günlük excel raporuna bağlanır).
    if (coklukMu) {
      const kabulEdilenler = sonuclar
        .filter((s) => s?.basarili)
        .map((s) => ({
          faturaNo: String(s?.eFaturaID ?? "").trim(),
          cari: String(s?.cariUnvan ?? "").trim(),
        }))
        .filter((f) => f.faturaNo);
      if (kabulEdilenler.length > 0) {
        try {
          await fetch(`${apiBaseUrl()}/api/telegram-toplu-bildirim`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              kullaniciKodu: oturum.auth.kullaniciKodu,
              faturalar: kabulEdilenler,
            }),
          });
        } catch (tgErr) {
          console.warn("[ivmegida][toplu-kabul] telegram bildirimi:", tgErr);
        }
      }
    }

    kabulIlerlemeKapat();
    cariListeButonunuAyarla();
    topluKabulOzetiModalGoster(sonuclar);
    void arsivKabulOzetYenile();
  } catch (e) {
    console.error("[ivmegida][toplu-kabul]", e);
    kabulIlerlemeKapat();
    cariListeButonunuAyarla();
    alert(
      e instanceof Error
        ? e.message
        : "Toplu kabul sırasında beklenmeyen hata oluştu.",
    );
  }
}

/**
 * İrsaliyedenFatura yanıtında gerçekten evrak oluştu mu (yalnızca `basarili` yetmez).
 * Kabul isteği YALNIZCA burası true dönerse gönderilir; şüpheli durumda (kesin
 * evrak kanıtı yoksa) false döner ki evrak oluşmadan GİB kabulü gitmesin.
 */
function irsaliyedenYanitEvrakOlustuMu(iz) {
  if (!iz || iz.basarili !== true) return false;
  const tesh = iz.irsaliyedenTeshis;
  if (tesh && typeof tesh === "object" && !Array.isArray(tesh)) {
    const T = /** @type {Record<string, unknown>} */ (tesh);
    if (T.irsaliyeBulunamadi === true) return false;
    const mikroMesaj = String(T.mikroMesaj ?? "").trim();
    if (
      /irsaliye\s+bulunamad[ıi]/i.test(mikroMesaj) ||
      /uygun\s*irsaliye\s+bulunmad/i.test(mikroMesaj)
    ) {
      return false;
    }
    // Mikro açıkça «evrak oluşmadı» dediyse (evrakOlustu=false veya evrakKayit=0),
    // basarili=true olsa bile evrak yok say.
    if (T.evrakOlustu === false) return false;
    const ek = Number(T.evrakKayit);
    if (Number.isFinite(ek)) return ek >= 1;
    if (T.evrakOlustu === true) return true;
  }
  const evOz = iz.evrakOzeti;
  if (evOz && typeof evOz === "object" && !Array.isArray(evOz)) {
    // Yalnızca gerçek evrak numarası (evrakno_sira) evrak oluştuğunu kanıtlar;
    // tek başına guid yeterli sayılmaz (yanlış pozitif → kabulün boşa gitmesi).
    if (String(/** @type {Record<string, unknown>} */(evOz).evrakno_sira ?? "").trim())
      return true;
  }
  return false;
}

async function gelenFaturalarMikroKabulEt(guidListe, secenekler = {}) {
  const liste = (Array.isArray(guidListe) ? guidListe : [])
    .map((g) => String(g || "").trim())
    .filter(Boolean);
  if (!liste.length) return false;

  if (!oturum?.auth) {
    alert("Oturum bilgisi yok. Giriş sayfasından tekrar deneyin.");
    return false;
  }

  // (Eski toplu yol — şu an çağrılmıyor.) İrsaliyesiz faturalar panelden işlenmez.
  const irsaliyesizler = liste.filter((uid) => irsaliyeNoListesiXmlden(uid).length === 0);
  if (irsaliyesizler.length) {
    alert(`${irsaliyesizler.length} irsaliyesiz fatura var. ${IRSALIYESIZ_FATURA_KAPALI_MESAJ}`);
    return false;
  }

  const tek = liste.length === 1;
  const tekCard = tek ? kartGuidIleBul(liste[0]) : null;
  const tekBtn = tekCard?.querySelector('button[data-ac="fatura-kabul"]');
  const oncekiTek = "Fatura kabul";

  /** @type {{ btn: HTMLButtonElement, onceki: string | null }[]} */
  const cokBtns = [];
  if (!tek) {
    for (const uid of liste) {
      const c = kartGuidIleBul(uid);
      const b = c?.querySelector('button[data-ac="fatura-kabul"]');
      if (b) cokBtns.push({ btn: b, onceki: b.textContent });
    }
  }

  if (tekBtn) tekBtn.disabled = true;
  for (const { btn } of cokBtns) btn.disabled = true;

  const ozInit = secenekler.kabulOzeti || {};
  /** @type {string[]} */
  const kabulAdimlari = Array.isArray(ozInit.islemAdimlari)
    ? [...ozInit.islemAdimlari]
    : [];

  function kabulButonlariniSerbestBirak() {
    if (tekBtn) tekBtn.disabled = false;
    for (const { btn, onceki } of cokBtns) {
      btn.disabled = false;
      if (onceki != null) btn.textContent = onceki;
    }
  }

  try {
    /** @type {{ basarili?: boolean, hata?: string, yanit?: unknown } | null} */
    let jSon = null;
    /** @type {{ kod: string, ad: string, barkod?: string }[]} */
    let stokEkKabulSonrasi = [];

    /** @type {Record<string, unknown>[]} */
    const alimSatimEvraklari = [];
    for (const uid of liste) {
      /** XML'de irsaliye varsa stok iki kez faturalanmasın diye AlımSatım bu belgede atlanır; irsaliye→fatura ucu kullanılır */
      const irliste = irsaliyeNoListesiXmlden(uid);
      if (irliste.length > 0) {
        kabulAdimlari.push(
          `${uid.slice(0, 8)}…: XML'de irsaliye var (${irliste.join(", ")}) → AlımSatımEvragiKaydetV2 yerine İrsaliyedenFaturaOlusturmaV2 sırasına alındı.`,
        );
        continue;
      }
      const { satir, uyari } = alimSatimEvragiSatirKurgula(uid);
      if (satir) {
        alimSatimEvraklari.push(satir);
        kabulAdimlari.push(
          `${uid.slice(0, 8)}… AlımSatım evrak gövdesi: GİB ${String(satir.gibFaturaNo ?? "").slice(0, 20)} → SERİ=${String(satir.cha_evrakno_seri ?? "")} SIRA=${String(satir.cha_evrakno_sira ?? "")}`,
        );
      } else if (uyari) kabulAdimlari.push(`AlımSatım evrak (satır atlandı): ${uyari}`);
    }
    const tekSubeMi =
      alimSatimEvraklari.length > 0 &&
      alimSatimEvraklari.every(
        (e) =>
          Number(/** @type {Record<string, unknown>} */(e).cha_subeno) ===
          Number(
            /** @type {Record<string, unknown>} */(alimSatimEvraklari[0])
              .cha_subeno,
          ),
      );
    const alimSatimRootSubeNo =
      tekSubeMi &&
        Number.isFinite(
          Number(
          /** @type {Record<string, unknown>} */(alimSatimEvraklari[0])
              .cha_subeno,
          ),
        )
        ? Number(
            /** @type {Record<string, unknown>} */(alimSatimEvraklari[0])
            .cha_subeno,
        )
        : 0;

    console.groupCollapsed(
      `[ivmegida][gelen-kabul][istemci] Gönderim özeti (${liste.length} belge)`,
    );
    for (const uid of liste) {
      const ir = irsaliyeNoListesiXmlden(uid);
      console.log(
        `  ${uid.slice(0, 8)}… irsaliyeXml:`,
        ir.length ? ir.join(", ") : "(yok → AlımSatım satırı denenir)",
      );
    }
    console.log("alimSatimEvraklari adet:", alimSatimEvraklari.length);
    if (alimSatimEvraklari.length)
      console.table(
        alimSatimEvraklari.map((e) =>
          typeof e === "object" && e
            ? {
              cha_subeno: /** @type {Record<string, unknown>} */ (e)
                .cha_subeno,
              cha_tarihi: /** @type {Record<string, unknown>} */ (e)
                .cha_tarihi,
              cha_evrakno_seri: /** @type {Record<string, unknown>} */ (e)
                .cha_evrakno_seri,
              cha_evrakno_sira: /** @type {Record<string, unknown>} */ (e)
                .cha_evrakno_sira,
            }
            : {},
        ),
      );
    else {
      console.warn(
        "alimSatimEvraklari boş → sunucu yalnızca GIB kabul atar; evrak kolonları dolmayabilir.",
      );
    }
    console.log("alimSatimRootSubeNo:", alimSatimRootSubeNo || "(çok şube)");
    console.groupEnd();

    const atlaGibKabul = GELEN_FATURA_MIKRO_KABUL_ATLA;

    /** @type {Map<string, 'pending' | 'ok' | 'fail' | 'gib_only'>} */
    const evrakSonuc = new Map();
    for (const uid of liste) {
      evrakSonuc.set(
        uid,
        belgeMikroEvrakGerekliMi(uid) ? "pending" : "gib_only",
      );
    }

    if (atlaGibKabul) {
      kabulAdimlari.push(
        "GİB kabul atlandı (GelenFaturalarKabulV2 çağrılmadı) — yalnızca evrak: AlımSatım / İrsaliyedenFatura.",
      );
    } else {
      kabulAdimlari.push(
        "Sıra: önce Mikro evrak (İrsaliyeden / AlımSatım); GİB GelenFaturalarKabul yalnızca evrak oluştuysa gönderilir.",
      );
    }

    if (atlaGibKabul && alimSatimEvraklari.length === 0) {
      console.log(
        "[ivmegida][gelen-kabul][istemci] GİB kabul atlandı; AlımSatım yok → İrsaliyedenFatura döngüsü.",
        { belgeSayi: liste.length },
      );
      jSon = { basarili: true, sadeceEvrakModu: true };
    } else if (atlaGibKabul) {
      const r = await fetch(gelenFaturaKabulApiUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kullaniciKodu: oturum.auth.kullaniciKodu,
          sifre: oturum.auth.sifre,
          calismaYili: oturum.auth.calismaYili,
          uuids: liste,
          atlaGelenFaturalarKabul: true,
          sadeceEvrak: true,
          ...(alimSatimEvraklari.length > 0
            ? {
              alimSatimEvraklari,
              alimSatimRootSubeNo,
            }
            : {}),
        }),
      });
      try {
        jSon = await r.json();
      } catch {
        jSon = { basarili: false, hata: "Sunucu yanıtı okunamadı." };
      }
      const errTam = mikroApiJsonHataMetni(jSon);
      if (!jSon?.basarili) {
        kabulAdimlari.push(
          `AlımSatım evrak: reddedildi — ${errTam || jSon.hata || `HTTP ${r.status}`}`,
        );
        alert(errTam || jSon.hata || "Mikro evrak kaydı reddedildi.");
        kabulButonlariniSerbestBirak();
        return false;
      }
      for (const uid of liste) {
        if (irsaliyeNoListesiXmlden(uid).length > 0) continue;
        if (alimSatimEvragiSatirKurgula(uid).satir)
          evrakSonuc.set(uid, "ok");
      }
    } else {
      jSon = { basarili: true, evrakAsama: true };
    }

    if (
      typeof jSon === "object" &&
      jSon &&
      "alimSatimEvragi" in jSon &&
      jSon.alimSatimEvragi
    ) {
      const ae = /** @type {{ basarili?: boolean, hata?: string, yanit?: unknown, evrakOzeti?: Record<string, unknown>, evrakOzetleri?: Record<string, unknown>[] }} */ (
        /** @type {Record<string, unknown>} */ (jSon).alimSatimEvragi
      );
      let ozListe = ae?.evrakOzetleri;
      if (!Array.isArray(ozListe) && ae?.evrakOzeti) ozListe = [ae.evrakOzeti];
      if (ae?.basarili && ozListe?.length) {
        for (const oz of ozListe)
          kabulAdimlari.push(
            `AlımSatım evrak (Mikro) kayıt yanıtı: SERİ=${String(oz.evrakno_seri ?? "")} SIRA=${String(oz.evrakno_sira ?? "")} · Firma ${String(oz.firmaKodu ?? "")} FirmaNo=${String(oz.firmaNo ?? "")} Yıl=${String(oz.calismaYili ?? "")} SubeNo=${String(oz.subeNo ?? "")}. «Evrak ara» ile aynı ortamda arayın.`,
          );
      } else if (ae?.basarili)
        kabulAdimlari.push("AlımSatım evrak kaydı (Mikro): başarılı.");
      else
        kabulAdimlari.push(
          `AlımSatım evrak kaydı (Mikro) başarısız: ${mikroApiJsonHataMetni(ae || {}) || ae?.hata || "bilinmeyen yanıt"}`,
        );
    }

    /** XML'de irsaliye varken İrsaliyeden başarısızsa «kabul tamam» sayılmamalı (GİB kabul ≠ evrak). */
    let irsaliyedenZorunluBasarisiz = false;
    /** @type {string[]} */
    const irsaliyedenHataOzet = [];

    const kabulOz = secenekler.kabulOzeti || {};

    /** @type {{ belgeNo: string, evrakno_seri: string, evrakno_sira: string, gosterim: string } | undefined} */
    let mikroFaturaVeEvrak;

    for (const uid of liste) {
      const irliste = irsaliyeNoListesiXmlden(uid);
      if (irliste.length === 0) continue;
      const meta = asistanXmlMetaCache.get(uid);
      const card = kartGuidIleBul(uid);
      const belgeNo = String(card?.dataset?.efaturaId ?? "").trim();
      const gibEvrakIr = gibFaturaNoEvrakKimligiCoz(belgeNo);
      const irOzSatir = Array.isArray(kabulOz.irsaliyeSatirOzeti)
        ? kabulOz.irsaliyeSatirOzeti
        : [];
      const mikroMap =
        kabulOz.mikroIrsaliyeEvrakMap &&
          typeof kabulOz.mikroIrsaliyeEvrakMap === "object"
          ? /** @type {Record<string, { sth_evrakno_seri: string, sth_evrakno_sira: number, sth_evraktip?: number }>} */ (
            kabulOz.mikroIrsaliyeEvrakMap
          )
          : {};
      if (gibEvrakIr)
        kabulAdimlari.push(
          `${uid.slice(0, 8)}… GİB belge no seri=${gibEvrakIr.seri} (GİB son 5 sıra=${String(gibEvrakIr.sira)} — Mikro API’ye gönderilmez)`,
        );
      // const bagGuid =
      //   String(kabulOz.baglantiliHareketGuid ?? "").trim() ||
      //   String(
      //     irOzSatir.find((s) =>
      //       String(/** @type {{ sth_Guid?: string }} */ (s).sth_Guid ?? "").trim(),
      //     )?.sth_Guid ?? "",
      //   ).trim();
      if (Object.keys(mikroMap).length)
        kabulAdimlari.push(
          `${uid.slice(0, 8)}… İrsaliyeden iç evrak eşlemesi: ${Object.keys(mikroMap).join("; ")}`,
        );
      try {
        const iz = await irsaliyedenFaturaTekBelge(uid, irliste, {
          belgeNo,
          gibEvrakIr,
          issueDateIso: meta?.issueDateIso ?? kabulOz.issueDateIso,
          mikroIrsaliyeEvrakMap: mikroMap,
          kabulAdimlari,
          irsaliyeSatirOzeti: irOzSatir,
          stokOnKontrolMuafKodlar: Array.isArray(kabulOz.stokOnKontrolMuafKodlar)
            ? /** @type {string[]} */ (kabulOz.stokOnKontrolMuafKodlar)
            : [],
          topluKabulAkisi: !tek,
        });
        const evOz = iz.evrakOzeti;
        const irTesh =
          iz.irsaliyedenTeshis != null &&
            typeof iz.irsaliyedenTeshis === "object" &&
            !Array.isArray(iz.irsaliyedenTeshis)
            ? /** @type {Record<string, unknown>} */ (iz.irsaliyedenTeshis)
            : null;
        const mikroIcTesh =
          irTesh?.mikroIcEvrak != null &&
            typeof irTesh.mikroIcEvrak === "object" &&
            !Array.isArray(irTesh.mikroIcEvrak)
            ? /** @type {{ gosterim?: string, seri?: string, sira?: number, siraMetin?: string, evrakTip?: string }} */ (
              irTesh.mikroIcEvrak
            )
            : null;
        const cardIr = kartGuidIleBul(uid);
        if (mikroIcTesh) mikroIcEvrakKartaYaz(cardIr, mikroIcTesh);
        const gibBek =
          irTesh?.gibEvrakBeklenen != null &&
            typeof irTesh.gibEvrakBeklenen === "object" &&
            !Array.isArray(irTesh.gibEvrakBeklenen)
            ? /** @type {Record<string, unknown>} */ (irTesh.gibEvrakBeklenen)
            : null;
        const irUyarilar = Array.isArray(irTesh?.uyariSatirlari)
          ? /** @type {string[]} */ (irTesh.uyariSatirlari)
          : [];
        const stokMuhTesh = Array.isArray(irTesh?.stokMuhTeshis)
          ? /** @type {Record<string, unknown>[]} */ (irTesh.stokMuhTeshis)
          : [];
        if (stokMuhTesh.length) {
          for (const t of stokMuhTesh.slice(0, 12)) {
            kabulAdimlari.push(
              `[153 teşhis] ${String(t.sto_kod ?? "?")} grup=${String(t.sto_muhgrup_kodu ?? "")} muh=${String(t.sto_muh_kod ?? "")}`,
            );
          }
        }
        if (irTesh?.cozum153)
          kabulAdimlari.push(`[Teşhis] ${String(irTesh.cozum153)}`);
        if (irsaliyedenYanitEvrakOlustuMu(iz)) {
          evrakSonuc.set(uid, "ok");
          if (evOz && typeof evOz === "object" && !Array.isArray(evOz)) {
            const serM = String(
              /** @type {Record<string, unknown>} */(evOz).evrakno_seri ?? "",
            ).trim();
            const siraM = String(
              /** @type {Record<string, unknown>} */(evOz).evrakno_sira ?? "",
            ).trim();
            if (serM && siraM) {
              mikroFaturaVeEvrak = {
                belgeNo,
                evrakno_seri: serM,
                evrakno_sira: siraM,
                gosterim: `${belgeNo} → ${serM} - ${siraM}`,
              };
            }
          }
          kabulAdimlari.push(
            `${uid.slice(0, 8)}… İrsaliyedenFatura (Mikro): evrak OK · irsaliye: ${irliste.join("; ")}` +
            (mikroIcTesh
              ? ` · Mikro iç evrak: ${String(mikroIcTesh.gosterim ?? mikroIcTesh.siraMetin ?? mikroIcTesh.sira ?? "")}`
              : evOz && typeof evOz === "object"
                ? ` · SERİ=${String(/** @type {Record<string, unknown>} */(evOz).evrakno_seri ?? "")} SIRA=${String(/** @type {Record<string, unknown>} */(evOz).evrakno_sira ?? "")}`
                : gibBek
                  ? ` · GİB ${String(gibBek.gibFaturaNo ?? belgeNo)}`
                  : ""),
          );
          if (irTesh?.not)
            kabulAdimlari.push(`[Teşhis] ${String(irTesh.not)}`);
        } else {
          evrakSonuc.set(uid, "fail");
          irsaliyedenZorunluBasarisiz = true;
          const retMetin =
            mikroApiJsonHataMetni(iz) ||
            String(iz.hata ?? "").trim() ||
            "Mikro evrak oluşmadı";
          irsaliyedenHataOzet.push(retMetin);
          kabulAdimlari.push(
            `${uid.slice(0, 8)}… İrsaliyedenFatura (Mikro): RET — ${retMetin}`,
          );
          for (const u of irUyarilar) kabulAdimlari.push(`[Teşhis] ${u}`);
        }
      } catch (e) {
        evrakSonuc.set(uid, "fail");
        irsaliyedenZorunluBasarisiz = true;
        const bagHata = String((e instanceof Error && e.message) || e);
        irsaliyedenHataOzet.push(bagHata);
        kabulAdimlari.push(
          `${uid.slice(0, 8)}… İrsaliyedenFatura: bağlantı hatası — ${bagHata}`,
        );
      }
    }

    /** İrsaliyesiz belgelerde sunucu AlımSatım çağırmadıysa istemci tek belge AlımSatım dene (evrak seri/sıra). */
    for (const uid of liste) {
      const irliste = irsaliyeNoListesiXmlden(uid);
      if (irliste.length > 0) continue;
      const card = kartGuidIleBul(uid);
      const belgeNo = String(card?.dataset?.efaturaId ?? "").trim();
      const { satir, uyari } = alimSatimEvragiSatirKurgula(uid);
      if (!satir) {
        if (uyari) kabulAdimlari.push(`AlımSatım (irsaliyesiz): ${uyari}`);
        continue;
      }
      try {
        const rAs = await fetch(gelenFaturaKabulApiUrl(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kullaniciKodu: oturum.auth.kullaniciKodu,
            sifre: oturum.auth.sifre,
            calismaYili: oturum.auth.calismaYili,
            uuids: [uid],
            atlaGelenFaturalarKabul: true,
            sadeceEvrak: true,
            alimSatimEvraklari: [satir],
            alimSatimRootSubeNo: Number(satir.cha_subeno) || 0,
          }),
        });
        const jAs = await rAs.json().catch(() => ({}));
        const ae = jAs?.alimSatimEvragi;
        if (ae?.basarili) {
          evrakSonuc.set(uid, "ok");
          const ozAs = ae?.evrakOzeti;
          if (ozAs && typeof ozAs === "object" && !Array.isArray(ozAs)) {
            const serM = String(
              /** @type {Record<string, unknown>} */(ozAs).evrakno_seri ?? "",
            ).trim();
            const siraM = String(
              /** @type {Record<string, unknown>} */(ozAs).evrakno_sira ?? "",
            ).trim();
            if (serM && siraM) {
              mikroFaturaVeEvrak = {
                belgeNo,
                evrakno_seri: serM,
                evrakno_sira: siraM,
                gosterim: `${belgeNo} → ${serM} - ${siraM}`,
              };
            }
          }
          kabulAdimlari.push(
            `${uid.slice(0, 8)}… AlımSatım evrak (irsaliyesiz): OK · ${belgeNo.slice(0, 18)}`,
          );
        } else {
          evrakSonuc.set(uid, "fail");
          irsaliyedenZorunluBasarisiz = true;
          const h =
            mikroApiJsonHataMetni(ae || jAs) ||
            String(jAs.hata ?? "AlımSatım reddedildi.");
          irsaliyedenHataOzet.push(h);
          kabulAdimlari.push(
            `${uid.slice(0, 8)}… AlımSatım evrak (irsaliyesiz): RET — ${h}`,
          );
        }
      } catch (e) {
        evrakSonuc.set(uid, "fail");
        irsaliyedenZorunluBasarisiz = true;
        irsaliyedenHataOzet.push(String((e instanceof Error && e.message) || e));
      }
    }

    for (const uid of liste) {
      if (evrakSonuc.get(uid) === "pending") {
        irsaliyedenZorunluBasarisiz = true;
        kabulAdimlari.push(
          `${uid.slice(0, 8)}… Mikro evrak tamamlanmadı (İrsaliyeden/AlımSatım atlanmış veya başarısız).`,
        );
      }
    }

    if (irsaliyedenZorunluBasarisiz) {
      const ozet =
        irsaliyedenHataOzet.filter(Boolean).join(" · ") ||
        "Mikro evrak oluşturulamadı.";
      kabulAdimlari.push(
        "GİB GelenFaturalarKabul isteği gönderilmedi (önce Mikro evrak gerekli).",
      );
      const t153 = irsaliyedenHataOzet.some((x) => /153|hesaba\s+kayıt/i.test(x));
      const cozum153 =
        t153 && mikroMuhUyarilar.length
          ? `\n\nÇözüm:\n${mikroMuhUyarilar.join("\n")}`
          : t153
            ? "\n\nÇözüm: Fatura kabul öncesi stoklar KDV’ye göre 153.01.xxx ile güncellenmeli; Jump’ta aynı irsaliyeyi faturalaştırmayı deneyin."
            : "";
      alert(
        `Mikro evrak oluşmadı; GİB kabul isteği gönderilmedi.\n\n${ozet}${cozum153}\n\nTarayıcıda Ctrl+F5 ile sayfayı yenileyin.`,
      );
      if (secenekler.kabulOzeti && liste.length === 1) {
        const uid = liste[0];
        const c = kartGuidIleBul(uid);
        const oz = secenekler.kabulOzeti;
        kabulOzetiModalGoster({
          guid: uid,
          eFaturaID: String(c?.dataset?.efaturaId ?? ""),
          cariUnvan: String(c?.dataset?.cariUnvan ?? ""),
          faturaTipi: String(c?.dataset?.faturaTipMetin ?? ""),
          subeAdi: String(c?.dataset?.subeAdi ?? ""),
          irsaliyeGuncellenenSatir: oz.irsaliyeGuncellenenSatir ?? 0,
          mikroKabulZamanIso: null,
          mikroGelenKabulYapildi: true,
          mikroEvrakOlusmadi: true,
          islemAdimlari: kabulAdimlari,
          irsaliyeSatirOzeti: oz.irsaliyeSatirOzeti || [],
          stokKartlariEklenen: stokKartOzetiBirlestir(
            oz.stokKartlariEklenen || [],
            stokEkKabulSonrasi,
          ),
        });
      }
      kabulButonlariniSerbestBirak();
      return false;
    }

    if (!atlaGibKabul) {
      const kabulUuidleri = liste.filter((uid) => {
        const s = evrakSonuc.get(uid);
        return s === "ok" || s === "gib_only";
      });
      if (kabulUuidleri.length === 0) {
        alert("Mikro evrak oluşmadığı için GİB kabul isteği gönderilmedi.");
        kabulButonlariniSerbestBirak();
        return false;
      }
      const denemeUst = 2;
      for (let deneme = 1; deneme <= denemeUst; deneme++) {
        const r = await fetch(gelenFaturaKabulApiUrl(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kullaniciKodu: oturum.auth.kullaniciKodu,
            sifre: oturum.auth.sifre,
            calismaYili: oturum.auth.calismaYili,
            uuids: kabulUuidleri,
            atlaGelenFaturalarKabul: false,
          }),
        });
        try {
          jSon = await r.json();
        } catch {
          jSon = { basarili: false, hata: "Sunucu yanıtı okunamadı." };
        }
        const errTam = mikroApiJsonHataMetni(jSon);
        if (jSon.basarili) break;

        kabulAdimlari.push(
          `GelenFaturalarKabul (${deneme}/${denemeUst}): reddedildi — ${errTam || jSon.hata || `HTTP ${r.status}`}`,
        );

        if (
          deneme === 1 &&
          mikroHatasiStokKaynakliMi(errTam || jSon.hata || "")
        ) {
          kabulAdimlari.push(
            "Stok kaynaklı reddetme; UBL kalemleri için StokKaydet + DahiliStok deneniyor, ardından GİB kabul tekrarlanacak.",
          );
          stokEkKabulSonrasi = [];
          let herhangiBasarili = false;
          for (const uid of kabulUuidleri) {
            const dh = await dahiliStokTumKalemXmlIle(
              uid,
              kabulAdimlari,
              uid.slice(0, 8),
            );
            stokEkKabulSonrasi = stokKartOzetiBirlestir(
              stokEkKabulSonrasi,
              dh.stokKartlariEklenen || [],
            );
            if (dh.basarili) herhangiBasarili = true;
          }
          if (herhangiBasarili) {
            kabulAdimlari.push(
              "Dahili stok güncellendi; GİB kabul yeniden gönderiliyor.",
            );
            continue;
          }
          kabulAdimlari.push(
            "Dahili stok gönderimi başarısız — GİB kabul yeniden denenmeyecek.",
          );
        }

        alert(errTam || jSon.hata || "Mikro fatura kabul reddedildi.");
        kabulButonlariniSerbestBirak();
        return false;
      }

      if (!jSon?.basarili) {
        kabulButonlariniSerbestBirak();
        return false;
      }

      kabulAdimlari.push(
        `GelenFaturalarKabul (GİB): başarılı (${kabulUuidleri.length} belge).`,
      );

      if (
        typeof jSon === "object" &&
        jSon &&
        Object.prototype.hasOwnProperty.call(jSon, "kabulTeshis") &&
        jSon.kabulTeshis != null
      ) {
        /** @type {Record<string, unknown>} */
        const kt = /** @type {Record<string, unknown>} */ (jSon.kabulTeshis);
        try {
          globalThis.__IVMEGIDA_SON_KABUL_TESHIS = kt;
        } catch (_globErr) { }
        const kid = String(kt.korelasyonId ?? "").trim();
        if (kid)
          kabulAdimlari.push(
            `[Teşhis] GİB kabul korelasyon: ${kid}`,
          );
      }
    }

    const zaman = new Date().toISOString();
    if (GELEN_FATURA_MIKRO_KABUL_ATLA) {
      kabulAdimlari.push(
        `GEÇİCİ (${zaman}): Yerel arşive mikro_kabul_zaman yazılmadı; kartlar kilitsiz («Fatura kabul» yeniden kullanılabilir).`,
      );
    } else {
      kabulAdimlari.push(
        `Yerel arşiv güncellemesi: mikro_kabul_zaman (ISO) = ${zaman}.`,
      );
      for (const uid of liste) {
        const card = kartGuidIleBul(uid);
        void faturaArsivSunucuyaGonder({
          guid: uid,
          mikroKabulZaman: zaman,
          eFaturaID: card?.dataset?.efaturaId,
          cariUnvan: card?.dataset?.cariUnvan,
          faturaTipi: card?.dataset?.faturaTipMetin,
        });
        const btn = card?.querySelector('button[data-ac="fatura-kabul"]');
        if (btn) {
          btn.textContent = "Kabul gönderildi";
          btn.disabled = true;
        }
        if (card) {
          card.dataset.mikroKabulTamam = "1";
          const btnIr = card.querySelector('button[data-ac="irsaliye-sync"]');
          if (btnIr) {
            btnIr.disabled = true;
            btnIr.textContent = "İrsaliye tamam";
            btnIr.title =
              "Mikro kabulü tamamlandı; irsaliye yeniden gönderilmez.";
          }
          const cb = card.querySelector('input[data-ek="kabul-sec"]');
          if (cb) {
            cb.checked = false;
            cb.disabled = true;
          }
        }
      }

      const ozRapor = secenekler.kabulOzeti || {};
      for (const uid of liste) {
        const card = kartGuidIleBul(uid);
        const evDurum = String(evrakSonuc.get(uid) || "ok");
        void kabulRaporunuKaliciKaydet({
          basarili: true,
          guid: uid,
          eFaturaID: String(card?.dataset?.efaturaId ?? "").trim() || "—",
          cariUnvan: String(card?.dataset?.cariUnvan ?? "").trim() || "—",
          faturaTipi: String(card?.dataset?.faturaTipMetin ?? "").trim() || "—",
          subeAdi: String(card?.dataset?.subeAdi ?? "").trim() || "—",
          asamalar: {
            irsaliye: faturaKabulAsamaKaydi(
              kartIrsaliyesizMi(card) ? "atlandi" : "tamam",
              kartIrsaliyesizMi(card)
                ? "İrsaliyesiz belge — irsaliye düzeltmesi yok."
                : "İrsaliye kalemleri kontrol edildi / güncellendi.",
            ),
            evrak: faturaKabulAsamaKaydi(
              evDurum === "ok" || evDurum === "gib_only" ? "tamam" : "atlandi",
              evDurum === "gib_only"
                ? "Bu belge için ayrı alış faturası adımı gerekmedi."
                : "Alış faturası / evrak oluşturuldu.",
            ),
            gibKabul: faturaKabulAsamaKaydi(
              "tamam",
              "Gelen fatura kabulü tamamlandı.",
            ),
          },
          islemAdimlari: kabulAdimlari,
          irsaliyeGuncellenenSatir: ozRapor.irsaliyeGuncellenenSatir ?? 0,
          irsaliyeSatirOzeti: ozRapor.irsaliyeSatirOzeti || [],
          stokKartlariEklenen: stokKartOzetiBirlestir(
            /** @type {{ kod: string, ad: string, barkod?: string }[]} */(
              ozRapor.stokKartlariEklenen || []
            ),
            stokEkKabulSonrasi,
          ),
          ...(mikroFaturaVeEvrak ? { faturaVeEvrak: mikroFaturaVeEvrak } : {}),
          mikroIcEvrak:
            card?.dataset?.mikroEvrakSira
              ? {
                seri: String(card.dataset.mikroEvrakSeri ?? ""),
                sira: Number(card.dataset.mikroEvrakSira) || 0,
                siraMetin: String(card.dataset.mikroEvrakSira ?? ""),
                evrakTip: String(card.dataset.mikroEvrakTip ?? ""),
                gosterim: `${card.dataset.mikroEvrakSeri || "—"} / ${card.dataset.mikroEvrakSira}`,
              }
              : undefined,
        });
      }
    }

    if (secenekler.kabulOzeti && liste.length === 1) {
      const uid = liste[0];
      const c = kartGuidIleBul(uid);
      const oz = secenekler.kabulOzeti;
      kabulOzetiModalGoster({
        guid: uid,
        eFaturaID: String(c?.dataset?.efaturaId ?? ""),
        cariUnvan: String(c?.dataset?.cariUnvan ?? ""),
        faturaTipi: String(c?.dataset?.faturaTipMetin ?? ""),
        subeAdi: String(c?.dataset?.subeAdi ?? ""),
        ...(mikroFaturaVeEvrak
          ? { faturaVeEvrak: mikroFaturaVeEvrak }
          : {}),
        mikroIcEvrak:
          c?.dataset?.mikroEvrakSira
            ? {
              seri: String(c.dataset.mikroEvrakSeri ?? ""),
              sira: Number(c.dataset.mikroEvrakSira) || 0,
              siraMetin: String(c.dataset.mikroEvrakSira ?? ""),
              evrakTip: String(c.dataset.mikroEvrakTip ?? ""),
              gosterim: `${c.dataset.mikroEvrakSeri || "—"} / ${c.dataset.mikroEvrakSira}`,
            }
            : undefined,
        irsaliyeGuncellenenSatir:
          oz.irsaliyeGuncellenenSatir ?? 0,
        mikroKabulZamanIso: zaman,
        ...(GELEN_FATURA_MIKRO_KABUL_ATLA
          ? {
            mikroKabulZamanOzel:
              `Atlandı — GELEN_FATURA_MIKRO_KABUL_ATLA (${zaman})`,
            mikroGelenKabulYapildi: false,
          }
          : {}),
        islemAdimlari: kabulAdimlari,
        irsaliyeSatirOzeti: oz.irsaliyeSatirOzeti || [],
        stokKartlariEklenen: stokKartOzetiBirlestir(
          oz.stokKartlariEklenen || [],
          stokEkKabulSonrasi,
        ),
      });
    }

    if (GELEN_FATURA_MIKRO_KABUL_ATLA) kabulButonlariniSerbestBirak();

    void arsivKabulOzetYenile();
    return true;
  } catch (e) {
    alert(String(e?.message || e));
    if (tekBtn) {
      tekBtn.textContent = oncekiTek;
      tekBtn.disabled = false;
    }
    for (const { btn, onceki } of cokBtns) {
      if (onceki != null) btn.textContent = onceki;
      btn.disabled = false;
    }
    return false;
  }
}

/**
 * Mikro işlem butonları için onay penceresi.
 * @param {"irsaliye"|"fatura-kabul"|"evrak-olustur"|"secilenleri-kabul"|"tumunu-otomatik-kabul"} tur
 * @param {{ eFaturaID?: string, adet?: number, irsaliyesiz?: boolean, cokluIrsaliye?: boolean }} [baglam]
 */
function mikroIslemOnayiAl(tur, baglam = {}) {
  const belge = String(baglam.eFaturaID ?? "").trim() || "bu fatura";
  const adet = Math.max(0, Number(baglam.adet) || 0);
  const adetMetin = adet > 0 ? String(adet) : "—";

  /** @type {string} */
  let metin = "";
  switch (tur) {
    case "irsaliye":
      metin =
        `«${belge}» için Mikro irsaliye satırları güncellensin mi?\n\n` +
        "Her fatura kalemi sırayla İrsaliyeDuzeltV2 ile Mikro’ya gönderilir (sth_Guid eşlemesi gerekir).";
      break;
    case "fatura-kabul":
      if (baglam.irsaliyesiz) {
        metin =
          `«${belge}» için Mikro gelen fatura kabulü gönderilsin mi?\n\n` +
          "XML’de irsaliye yok; İrsaliye adımı atlanır, doğrudan kabul / AlımSatım evrak akışı uygulanır.";
      } else if (baglam.cokluIrsaliye) {
        metin =
          `«${belge}» için otomatik kabul başlatılsın mı?\n\n` +
          "1) Tüm irsaliyeler için İrsaliye güncellemesi\n" +
          "2) Mikro’da tek faturada birleştirme (İrsaliyedenFatura) ve gelen fatura kabulü\n" +
          "İşlem bitince özet penceresi açılır.";
      } else {
        metin =
          `«${belge}» için otomatik kabul başlatılsın mı?\n\n` +
          "1) İrsaliye (Mikro satır güncellemesi)\n" +
          "2) Mikro gelen fatura kabulü\n" +
          "İşlem bitince özet penceresi açılır.";
      }
      break;
    case "evrak-olustur":
      metin =
        `«${belge}» için yalnızca Mikro evrakı (İrsaliyedenFaturaOlusturmaV2) oluşturulsun mu?\n\n` +
        "İrsaliye satır güncellemesi, stok kartı açma ve GİB gelen fatura kabulü ADIMLARI ATLANIR.\n" +
        "Mikro’daki mevcut irsaliye(ler) doğrudan tek alış faturasına dönüştürülür.";
      break;
    case "secilenleri-kabul":
      metin =
        `${adetMetin} seçili fatura için işlem başlatılsın mı?\n\n` +
        "Her fatura sırayla tamamlanır (irsaliye → evrak → GİB kabul). Bir faturada hata olsa bile diğerlerine devam edilir. Bitince özet listesi açılır.\n\n" +
        "Yazdırma bu akışta yok; üstteki yazdır butonlarını kullanın.";
      break;
    case "tumunu-otomatik-kabul":
      metin =
        `Görünür listedeki ${adetMetin} fatura için işlem başlatılsın mı?\n\n` +
        "Her fatura sırayla tamamlanır (irsaliye → evrak → GİB kabul). Hata olan atlanmaz; diğer faturalara devam edilir. Bitince özet listesi açılır.\n\n" +
        "Yazdırma bu akışta yok; üstteki yazdır butonlarını kullanın.";
      break;
    default:
      return false;
  }
  return confirm(metin);
}

/**
 * Karttan «Fatura kabul»: önce İrsaliye senkronu, sonra Mikro gelen fatura kabulü; özet penceresi.
 * @param {string} guid
 */
async function tekFaturaOtomatikKabulAkisi(guid) {
  const uid = String(guid || "").trim();
  const card = kartGuidIleBul(uid);
  if (!uid || !oturum?.auth) {
    alert("Oturum bilgisi veya fatura GUID eksik.");
    return;
  }
  if (!card) {
    alert("Kart bulunamadı.");
    return;
  }
  if (cariArifogluMu(card.dataset.cariUnvan)) {
    alert(ARIFOGLU_YORE_AKISI_KAPALI_MESAJ);
    return;
  }
  if (kabulIslemAktifMi()) {
    alert("Devam eden bir fatura kabul işlemi var. Lütfen bitmesini bekleyin.");
    return;
  }

  const eFaturaID = String(card.dataset.efaturaId ?? "").trim();
  if (
    !mikroIslemOnayiAl("fatura-kabul", {
      eFaturaID,
      irsaliyesiz: kartIrsaliyesizMi(card),
      cokluIrsaliye: kartCokluIrsaliyeMi(card),
    })
  ) {
    return;
  }

  await topluFaturaKabulAkisi([uid]);
}

/**
 * Bir faturanın Mikro’daki mevcut irsaliye numaralarını döndürür; gerekirse
 * e-Belge XML’ini indirip İvme bağlam önbelleğini doldurur.
 * @param {string} uid
 * @returns {Promise<string[]>}
 */
async function faturaIrsaliyeNolariniHazirla(uid) {
  let irliste = irsaliyeNoListesiXmlden(uid);
  if (irliste.length > 0) return irliste;
  if (!oturum?.auth) return [];
  try {
    const r = await fetch(xmlApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuid: uid,
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
        eFaturaTipi: 1,
        eBelgeTipi: 1,
      }),
    });
    const j = await r.json();
    if (j?.basarili && typeof j.xml === "string") {
      const doc = new DOMParser().parseFromString(j.xml, "application/xml");
      if (!doc.querySelector("parsererror")) docAsistanBaglamKaydet(uid, doc);
    }
  } catch (e) {
    console.warn("[evrak-olustur] XML alınamadı:", e);
  }
  irliste = irsaliyeNoListesiXmlden(uid);
  return irliste;
}

/**
 * Karttaki «Sadece evrak oluştur»: irsaliye senkronu / stok kartı / GİB kabul
 * ADIMLARINI atlar; yalnızca İrsaliyedenFaturaOlusturmaV2 çağrısını yapar.
 * @param {string} guid
 */
async function tekFaturaSadeceEvrakOlustur(guid) {
  const uid = String(guid || "").trim();
  const card = kartGuidIleBul(uid);
  if (!uid || !oturum?.auth) {
    alert("Oturum bilgisi veya fatura GUID eksik.");
    return;
  }
  if (!card) {
    alert("Kart bulunamadı.");
    return;
  }
  if (kartIrsaliyesizMi(card)) {
    alert(
      "Bu belgede irsaliye yok; «Sadece evrak oluştur» yalnızca irsaliyeli faturalarda çalışır. «Fatura kabul»ü kullanın.",
    );
    return;
  }
  if (card.dataset.evrakBusy === "1") return;

  const eFaturaID = String(card.dataset.efaturaId ?? "").trim();
  if (!mikroIslemOnayiAl("evrak-olustur", { eFaturaID })) return;

  const btnEvrak = card.querySelector('button[data-ac="evrak-olustur"]');
  card.dataset.evrakBusy = "1";
  if (btnEvrak) {
    btnEvrak.disabled = true;
    btnEvrak.textContent = "Evrak oluşturuluyor…";
  }

  try {
    const irliste = await faturaIrsaliyeNolariniHazirla(uid);
    if (irliste.length === 0) {
      alert(
        "Bu fatura için Mikro irsaliye numarası bulunamadı (XML’de irsaliye referansı yok).",
      );
      return;
    }

    const meta = asistanXmlMetaCache.get(uid);
    const gibEvrakIr = gibFaturaNoEvrakKimligiCoz(eFaturaID);
    /** @type {string[]} */
    const kabulAdimlari = [];

    const iz = await irsaliyedenFaturaTekBelge(uid, irliste, {
      belgeNo: eFaturaID,
      gibEvrakIr,
      issueDateIso: meta?.issueDateIso,
      mikroIrsaliyeEvrakMap: {},
      kabulAdimlari,
      irsaliyeSatirOzeti: [],
      stokOnKontrolMuafKodlar: [],
      topluKabulAkisi: false,
    });

    const irTesh =
      iz.irsaliyedenTeshis != null &&
        typeof iz.irsaliyedenTeshis === "object" &&
        !Array.isArray(iz.irsaliyedenTeshis)
        ? /** @type {Record<string, unknown>} */ (iz.irsaliyedenTeshis)
        : null;
    const mikroIcTesh =
      irTesh?.mikroIcEvrak != null &&
        typeof irTesh.mikroIcEvrak === "object" &&
        !Array.isArray(irTesh.mikroIcEvrak)
        ? /** @type {{ gosterim?: string, seri?: string, sira?: number }} */ (
          irTesh.mikroIcEvrak
        )
        : null;
    if (mikroIcTesh) mikroIcEvrakKartaYaz(card, mikroIcTesh);

    const bulunamayanStoklar = Array.isArray(irTesh?.bulunamayanStoklar)
      ? /** @type {unknown[]} */ (irTesh.bulunamayanStoklar)
        .map((x) => String(x ?? "").trim())
        .filter(Boolean)
      : [];
    const mesajEksikKodlar = Array.isArray(irTesh?.mesajdakiEksikStokKodlari)
      ? /** @type {unknown[]} */ (irTesh.mesajdakiEksikStokKodlari)
        .map((x) => String(x ?? "").trim())
        .filter(Boolean)
      : [];
    const eksikKodlar = bulunamayanStoklar.length
      ? bulunamayanStoklar
      : mesajEksikKodlar;
    const eksikSatirlar = Array.isArray(irTesh?.faturalastirilamayanSatirlar)
      ? /** @type {{ siraNo?: number, stokKodu?: string, stokAdi?: string, miktar?: number, neden?: string }[]} */ (
        irTesh.faturalastirilamayanSatirlar
      )
      : Array.isArray(irTesh?.bulunamayanStokSatirlari)
        ? /** @type {{ siraNo?: number, stokKodu?: string, stokAdi?: string, miktar?: number, neden?: string }[]} */ (
          irTesh.bulunamayanStokSatirlari
        )
        : [];
    const toplamKayit = Number(irTesh?.toplamKayit) || 0;
    const stokNot = eksikSatirlar.length
      ? `\n\n⚠ Faturalaştırılamayan ${eksikSatirlar.length} satır${toplamKayit ? ` (${Number(irTesh?.satirKayit) || 0}/${toplamKayit} kaydedildi)` : ""}:\n` +
      eksikSatirlar
        .map((s) => {
          const kod = String(s.stokKodu ?? "").trim();
          const ad = String(s.stokAdi ?? "").trim();
          const neden =
            s.neden === "stok_karti_yok"
              ? " — stok kartı yok"
              : s.neden === "kismi_kayit"
                ? " — kısmi kayıt (kart var)"
                : "";
          return `  • satır #${s.siraNo ?? "?"} · ${kod}${ad ? ` · ${ad}` : ""} · miktar ${s.miktar ?? "?"}${neden}`;
        })
        .join("\n")
      : eksikKodlar.length
        ? `\n\n⚠ Stok kartı bulunamadığı için faturalaştırılamayan kod(lar):\n${eksikKodlar.join(", ")}`
        : "";

    if (irsaliyedenYanitEvrakOlustuMu(iz)) {
      const evOz = iz.evrakOzeti;
      const ser =
        evOz && typeof evOz === "object" && !Array.isArray(evOz)
          ? String(/** @type {Record<string, unknown>} */(evOz).evrakno_seri ?? "").trim()
          : "";
      const sira =
        evOz && typeof evOz === "object" && !Array.isArray(evOz)
          ? String(/** @type {Record<string, unknown>} */(evOz).evrakno_sira ?? "").trim()
          : "";
      const ek =
        ser && sira
          ? ` (${ser}-${sira})`
          : mikroIcTesh?.gosterim
            ? ` (${mikroIcTesh.gosterim})`
            : "";
      const satirKayit = Number(irTesh?.satirKayit) || 0;
      const kismiNot =
        irTesh?.kismiSatirKayit === true || eksikSatirlar.length
          ? `\n\n⚠ DİKKAT: Evrak KISMİ oluştu — bazı satırlar kaydedilmedi${satirKayit && toplamKayit ? ` (${satirKayit}/${toplamKayit})` : satirKayit ? ` (${satirKayit} satır kaydedildi)` : ""}.`
          : "";
      alert(
        `Mikro evrakı oluşturuldu${ek}.\n\nİrsaliye(ler): ${irliste.join(", ")}\n\nNot: GİB gelen fatura kabulü YAPILMADI.${kismiNot}${stokNot}`,
      );
    } else {
      const hata =
        mikroApiJsonHataMetni(iz) ||
        String(iz.hata ?? "").trim() ||
        "Mikro evrak oluşmadı.";
      alert(`Evrak oluşturulamadı.\n\n${hata}${stokNot}`);
    }
  } catch (e) {
    alert(`Evrak oluşturma hatası: ${String((e instanceof Error && e.message) || e)}`);
  } finally {
    delete card.dataset.evrakBusy;
    if (btnEvrak) {
      btnEvrak.disabled = false;
      btnEvrak.textContent = "Sadece evrak oluştur";
    }
  }
}

function stokListesiApiUrl() {
  return `${apiBaseUrl()}/api/stok-listesi`;
}

function stokKodAraApiUrl() {
  return `${apiBaseUrl()}/api/stok-kod-ara`;
}

/** Mikro StokListesiV2 — geniş tarih aralığı (eski kartlar kaçmasın). */
const STOK_LISTESI_BASLANGIC = "1900-01-01";
const STOK_LISTESI_BITIS = "2099-12-31";
const STOK_LISTESI_SAYFA_BOYUT = 500;
/** 0: oluşturma, 1/2: diğer tarih filtreleri */
const STOK_LISTESI_TARIH_TIPLERI = [0, 1, 2];

function stokTamponApiUrl() {
  return `${apiBaseUrl()}/api/stok-tampon`;
}

function stokDbYazApiUrl() {
  return `${apiBaseUrl()}/api/stok-db-yaz`;
}

function stokGunlukSenkronApiUrl() {
  return `${apiBaseUrl()}/api/stok-gunluk-senkron`;
}

/** GİB listesi dönem aralığı — Jump Gelen faturalar filtresi için */
function gibTarihAraligiGovdeden() {
  const ar = oturum?.tarihAraligi || {};
  const ilk = String(tarihIlk?.value || ar.ilk || "").trim();
  const son = String(tarihSon?.value || ar.son || "").trim();
  return {
    ...(ilk ? { gibIlkTarih: ilk } : {}),
    ...(son ? { gibSonTarih: son } : {}),
  };
}

/** @type {{ sonTamSenkron?: string | null, sonArtimSenkron?: string | null } | null} */
let stokTamponSonMeta = null;

function yoreListeApiUrl() {
  return `${apiBaseUrl()}/api/yore-faturalar`;
}

function cariListeApiUrl() {
  return `${apiBaseUrl()}/api/cari-listesi`;
}

function isoTarihTrNokta(iso) {
  const s = String(iso || "").trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return "";
  return `${m[3]}.${m[2]}.${m[1]}`;
}

/**
 * UBL kalemlerinden KDV dahil toplam — Jump yekün ile aynı:
 * Ara = Σ kuruş(satır tutar), KDV = Σ kuruş(satır KDV), Yekün = Ara + KDV.
 * (Satır satır “dahil yuvarla” yerine ara/KDV kolonlarını ayrı toplamak ±2 kuruş farkı giderir.)
 * @param {unknown} satirlar
 * @returns {number | null}
 */
function ublKalemlerdenKdvDahilToplam(satirlar) {
  if (!Array.isArray(satirlar) || satirlar.length === 0) return null;
  let ara = 0;
  let kdv = 0;
  let say = 0;
  for (const s of satirlar) {
    if (!s || typeof s !== "object") continue;
    const haricHam = parseTutarSayi(
      /** @type {{ tutar?: string }} */ (s).tutar,
    );
    if (haricHam == null || !Number.isFinite(haricHam)) continue;
    const para = String(
      /** @type {{ tutarPara?: string }} */ (s).tutarPara || "",
    )
      .trim()
      .toUpperCase();
    if (para && para !== "TRY" && para !== "TRL") continue;

    const haric = irsaliyeKurusYuvarla(haricHam);
    const oranlar = /** @type {{ kdvOranlari?: string[] }} */ (s).kdvOranlari;
    const oranHam =
      Array.isArray(oranlar) && oranlar.length ? oranlar[0] : null;
    const oran =
      oranHam != null ? Number(String(oranHam).replace(",", ".")) : NaN;

    let vergi;
    if (Number.isFinite(oran)) {
      vergi = mikroSatirKdvTutariTahmin(haric, oran);
    } else {
      const vergiHam = parseTutarSayi(
        /** @type {{ satirVergiTutari?: string }} */ (s).satirVergiTutari,
      );
      if (vergiHam == null || !Number.isFinite(vergiHam)) continue;
      vergi = irsaliyeKurusYuvarla(vergiHam);
    }
    ara += haric;
    kdv += vergi;
    say += 1;
  }
  if (say === 0) return null;
  return irsaliyeKurusYuvarla(
    irsaliyeKurusYuvarla(ara) + irsaliyeKurusYuvarla(kdv),
  );
}

/**
 * Kart / banner tutarı — Jump yekün ile hizalı:
 * - Üst Payable/TaxInclusive ile satır toplamı yakınsa (±TUTAR_KONTROL_ESIGI) üst tutar
 *   (ör. 184.123,76; satır TaxAmount toplamı bazen 2 kuruş eksik kalır).
 * - Üst tutar satırdan belirgin sapıyorsa satır toplamı (ör. şişirilmiş Payable).
 * irsaliyeFaturaKdvDahilHedef / senkron mantığına dokunmaz.
 * @param {string} guid
 * @param {{ payable?: number|null, taxInclusive?: number|null, currency?: string, satirKdvDahil?: number|null } | null | undefined} lm
 * @returns {number | null}
 */
function faturaKartGosterimTutari(guid, lm) {
  const g = String(guid || "").trim();
  const kalemler = g ? asistanKalemCache.get(g) : null;
  const satirDahil =
    ublKalemlerdenKdvDahilToplam(kalemler) ??
    (lm?.satirKdvDahil != null && Number.isFinite(Number(lm.satirKdvDahil))
      ? Number(lm.satirKdvDahil)
      : null);

  const ust =
    lm?.payable != null && Number.isFinite(Number(lm.payable))
      ? Number(lm.payable)
      : lm?.taxInclusive != null && Number.isFinite(Number(lm.taxInclusive))
        ? Number(lm.taxInclusive)
        : null;

  if (ust != null && ust > 0 && satirDahil != null && satirDahil > 0) {
    const fark = Math.abs(ust - satirDahil);
    if (fark > TUTAR_KONTROL_ESIGI) return satirDahil;
    return ust;
  }
  if (ust != null && ust > 0) return ust;
  if (satirDahil != null && satirDahil > 0) return satirDahil;
  return null;
}

function bannerOzetGuncelle() {
  let toplam = 0;
  let tutarToplam = 0;
  let tutarAdet = 0;
  let sonIso = "";

  for (const kont of tumFaturaGridKonteynerleri()) {
    for (const art of kont.querySelectorAll("article.fatura-kart")) {
      if (art.dataset.listeDisi === "1" || art.hidden) continue;
      toplam += 1;
      const guid = String(art.dataset.guid || "").trim();
      const meta = guid ? asistanXmlMetaCache.get(guid) : null;
      const lm = meta?.legalMonetary;
      const tut = faturaKartGosterimTutari(guid, lm);
      if (tut != null && paraTrySayilir(lm?.currency)) {
        tutarToplam += tut;
        tutarAdet += 1;
      }
      const iso = String(meta?.issueDateIso || "").trim().slice(0, 10);
      if (iso && (!sonIso || iso > sonIso)) sonIso = iso;

      const tarihEl = art.querySelector('[data-ek="fatura-tarih"]');
      if (tarihEl) tarihEl.textContent = iso ? isoTarihTrNokta(iso) : "";
      const tutarEl = art.querySelector('[data-ek="fatura-tutar"]');
      if (tutarEl) {
        tutarEl.textContent =
          tut != null && paraTrySayilir(lm?.currency)
            ? `₺ ${tut.toLocaleString("tr-TR", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}`
            : "—";
      }
    }
  }

  if (bannerToplamTutar) {
    bannerToplamTutar.textContent =
      tutarAdet > 0
        ? `₺ ${tutarToplam.toLocaleString("tr-TR", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`
        : toplam > 0
          ? "…"
          : "—";
  }
  if (bannerSonTarih) {
    bannerSonTarih.textContent = sonIso ? isoTarihTrNokta(sonIso) || "—" : "—";
  }
}

function sayacMetniAyarla(gorunur, toplam) {
  if (!sayacMetin) return;
  if (toplam > 0 && gorunur !== toplam) {
    sayacMetin.textContent = `${gorunur}`;
    sayacMetin.title = `${gorunur} / ${toplam} fatura (filtre)`;
  } else {
    sayacMetin.textContent = `${toplam}`;
    sayacMetin.title = `${toplam} fatura`;
  }
  bannerOzetGuncelle();
}

function tarihKontrolleriniAktif(aktif) {
  if (tarihIlk) tarihIlk.disabled = !aktif;
  if (tarihSon) tarihSon.disabled = !aktif;
  if (listeYenileBtn) listeYenileBtn.disabled = !aktif;
}

function tarihFormunuDogrula() {
  const ilk = tarihIlk?.value;
  const son = tarihSon?.value;
  if (!ilk || !son) {
    alert("Başlangıç ve bitiş tarihini seçin.");
    return false;
  }
  if (ilk > son) {
    alert("Bitiş tarihi başlangıçtan önce olamaz.");
    return false;
  }
  return true;
}

function cariListeButonunuAyarla() {
  const ok = !!(oturum?.auth && oturum?.v >= 2);
  if (gecmisFaturalarAcBtn) {
    gecmisFaturalarAcBtn.setAttribute("aria-disabled", ok ? "false" : "true");
    if (ok) gecmisFaturalarAcBtn.removeAttribute("tabindex");
    else gecmisFaturalarAcBtn.setAttribute("tabindex", "-1");
    gecmisFaturalarAcBtn.title = ok
      ? "Yerel arşivde işlenmiş faturalar (ayrı sayfa). Kırmızı rakam: Mikro kabulü bekleyen arşiv kaydı sayısı."
      : "Önce giriş yapıp listeyi bu sayfaya aktarın";
  }
  if (stokListeAcBtn) {
    stokListeAcBtn.disabled = !ok;
    stokListeAcBtn.title = ok
      ? "MariaDB stok kartları (Yenile ile Mikro’dan tam senkron)"
      : "Önce giriş yapıp listeyi bu sayfaya aktarın";
  }
  if (gridGorunurleriSecBtn) {
    gridGorunurleriSecBtn.disabled = !ok;
    gridGorunurleriSecBtn.title = ok
      ? "Şu anda görünen listedeki faturalarda «Toplu işlemde seç» kutularını işaretler"
      : "Önce giriş yapıp listeyi bu sayfaya aktarın";
  }
  if (gridTumunuIsaretleBtn) {
    gridTumunuIsaretleBtn.disabled = !ok;
    gridTumunuIsaretleBtn.title = ok
      ? "Listede görünen tüm faturalarda «Toplu listeye ekle» kutularını işaretler"
      : "Önce giriş yapıp listeyi bu sayfaya aktarın";
  }
  if (gridSecimTemizleBtn) {
    gridSecimTemizleBtn.disabled = !ok;
    gridSecimTemizleBtn.title = ok
      ? "Görünür kartlardaki toplu seçim kutularını kaldırır"
      : "Önce giriş yapıp listeyi bu sayfaya aktarın";
  }
  if (gridSecilenleriKabulBtn) {
    gridSecilenleriKabulBtn.disabled = !ok;
    gridSecilenleriKabulBtn.title = ok
      ? "İşaretli faturalarda önce İrsaliye (Mikro satır), sonra toplu gelen fatura kabulü"
      : "Önce giriş yapıp listeyi bu sayfaya aktarın";
  }
  if (gridTumunuOtomatikKabulBtn) {
    gridTumunuOtomatikKabulBtn.disabled = !ok;
    gridTumunuOtomatikKabulBtn.title = ok
      ? "Görünür listede henüz kabul gönderilmemiş tüm faturalar: sırayla İrsaliye + sonunda toplu kabul"
      : "Önce giriş yapıp listeyi bu sayfaya aktarın";
  }
  if (gridSecilenleriYazdirBtn) {
    gridSecilenleriYazdirBtn.disabled = !ok;
    gridSecilenleriYazdirBtn.title = ok
      ? "İşaretli faturaların PDF’lerini sırayla yazıcıya gönderir (kabul yok)"
      : "Önce giriş yapıp listeyi bu sayfaya aktarın";
  }
  if (gridTumunuYazdirBtn) {
    gridTumunuYazdirBtn.disabled = !ok;
    gridTumunuYazdirBtn.title = ok
      ? "Görünür listedeki tüm faturaların PDF’lerini sırayla yazıcıya gönderir (kabul yok)"
      : "Önce giriş yapıp listeyi bu sayfaya aktarın";
  }
  jumpBaglamaYenidenButonunuGuncelle();
  if (!ok) {
    if (gecmisKabulBekleyenRoz) {
      gecmisKabulBekleyenRoz.hidden = true;
      gecmisKabulBekleyenRoz.textContent = "";
    }
  } else {
    void arsivKabulOzetYenile();
  }
}

/** Mikro ham yanıtından cari satır dizisi */
function mikroCariListesiAyikla(apiJson) {
  const d = apiJson?.result?.[0]?.Data;
  if (d == null) return [];
  if (Array.isArray(d)) return d;
  const raw = d.list ?? d.List;
  return Array.isArray(raw) ? raw : [];
}

function cariAramaNormalize(s) {
  return String(s ?? "").trim().toLocaleLowerCase("tr");
}

function cariListeFiltrelenmis() {
  const q = cariAramaNormalize(cariArama?.value);
  if (!q) return cariListeTampon;
  return cariListeTampon.filter((row) => {
    const kod = cariAramaNormalize(row.cari_kod ?? row.CariKod ?? "");
    const u1 = cariAramaNormalize(row.cari_unvan1 ?? row.CariUnvan1 ?? "");
    const u2 = cariAramaNormalize(row.cari_unvan2 ?? row.CariUnvan2 ?? "");
    return kod.includes(q) || u1.includes(q) || u2.includes(q);
  });
}

function cariListeDurumOzeti() {
  if (!cariDurum) return;
  cariDurum.classList.remove("cari-modal-durum-uyari", "cari-modal-durum-tamam");
  if (cariListeTampon.length === 0) {
    cariDurum.textContent = "";
    return;
  }
  const filtreli = cariListeFiltrelenmis();
  const q = cariAramaNormalize(cariArama?.value);
  cariDurum.classList.add("cari-modal-durum-tamam");
  let msg = q
    ? `${filtreli.length} kayıt gösteriliyor (filtre), ${cariListeTampon.length} kayıt yüklü`
    : `${cariListeTampon.length} kayıt yüklü`;
  if (!q && cariListeSonSayfa) msg += " — son sayfa";
  cariDurum.textContent = msg;
}

function cariListeTablosunuCiz() {
  if (!cariTbody) return;
  cariTbody.replaceChildren();
  for (const row of cariListeFiltrelenmis()) {
    const tr = document.createElement("tr");
    const kod = row.cari_kod ?? row.CariKod ?? "";
    const u1 = row.cari_unvan1 ?? row.CariUnvan1 ?? "";
    const u2 = row.cari_unvan2 ?? row.CariUnvan2 ?? "";
    const tdK = document.createElement("td");
    tdK.className = "col-kod";
    tdK.textContent = String(kod);
    const td1 = document.createElement("td");
    td1.textContent = String(u1);
    const td2 = document.createElement("td");
    td2.textContent = String(u2);
    tr.append(tdK, td1, td2);
    cariTbody.appendChild(tr);
  }
  cariListeDurumOzeti();
}

async function cariListeYukle(append) {
  if (!oturum?.auth) return;
  if (!append) {
    cariListeTampon = [];
    cariListeSonrakiIndex = 0;
    cariListeSonSayfa = false;
    if (cariTbody) cariTbody.replaceChildren();
  }
  if (cariListeSonSayfa && append) return;

  if (cariYukleniyor) cariYukleniyor.hidden = false;
  if (cariYenile) cariYenile.disabled = true;
  if (cariDahaFazla) cariDahaFazla.disabled = true;
  if (cariDurum) {
    cariDurum.classList.remove("cari-modal-durum-tamam");
    cariDurum.classList.add("cari-modal-durum-uyari");
    cariDurum.textContent = append ? "Ek kayıtlar alınıyor…" : "Liste alınıyor…";
  }

  try {
    const r = await fetch(cariListeApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
        index: cariListeSonrakiIndex,
        size: String(CARI_LISTE_SAYFA_BOYUT),
      }),
    });
    const j = await r.json().catch(() => ({}));

    if (!r.ok || !j.basarili) {
      const msg =
        j.hata ||
        (typeof j.yanit?.result?.[0]?.ErrorMessage === "string"
          ? j.yanit.result[0].ErrorMessage
          : null) ||
        `Liste alınamadı (${r.status}).`;
      if (cariDurum) {
        cariDurum.classList.remove("cari-modal-durum-tamam");
        cariDurum.classList.add("cari-modal-durum-uyari");
        cariDurum.textContent = msg;
      }
      return;
    }

    const liste = mikroCariListesiAyikla(j.yanit);
    if (!Array.isArray(liste)) {
      if (cariDurum) {
        cariDurum.classList.remove("cari-modal-durum-tamam");
        cariDurum.classList.add("cari-modal-durum-uyari");
        cariDurum.textContent = "Beklenmeyen yanıt biçimi.";
      }
      return;
    }

    cariListeTampon = append ? cariListeTampon.concat(liste) : liste.slice();
    cariListeSonrakiIndex += liste.length;
    if (liste.length < CARI_LISTE_SAYFA_BOYUT) cariListeSonSayfa = true;

    if (cariListeTampon.length === 0 && !append) {
      if (cariDurum) {
        cariDurum.classList.remove("cari-modal-durum-tamam");
        cariDurum.classList.add("cari-modal-durum-uyari");
        cariDurum.textContent = "Kayıt bulunamadı.";
      }
    } else {
      cariListeTablosunuCiz();
    }
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    if (cariDurum) {
      cariDurum.classList.remove("cari-modal-durum-tamam");
      cariDurum.classList.add("cari-modal-durum-uyari");
      cariDurum.textContent = err || "Bağlantı hatası.";
    }
  } finally {
    if (cariYukleniyor) cariYukleniyor.hidden = true;
    if (cariYenile) cariYenile.disabled = false;
    if (cariDahaFazla)
      cariDahaFazla.disabled = cariListeSonSayfa || cariListeTampon.length === 0;
  }
}

function cariModalKapat() {
  if (!cariModal) return;
  cariModal.hidden = true;
}

/** Mikro stok modalı — tampondan sıralı satırlar */
/** @type {{ sto_kod: string, sto_Guid?: string, sto_isim: string, sto_kisa_ismi?: string, sto_birim1_ad?: string }[]} */
let stokModalSiraliTampon = [];
/** @type {{ sonTamSenkron?: string | null, sonArtimSenkron?: string | null } | null} */
let stokModalSonMeta = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let stokModalAramaZamanlayici = null;

function stokModalAramaNormalize(s) {
  return String(s ?? "").trim().toLocaleLowerCase("tr");
}

function stokModalFiltrelenmis() {
  const q = stokModalAramaNormalize(stokArama?.value);
  if (!q) return stokModalSiraliTampon;
  return stokModalSiraliTampon.filter((row) => {
    const ad = stokModalAramaNormalize(
      `${row.sto_isim || ""} ${row.sto_kisa_ismi || ""}`,
    );
    const kod = stokModalAramaNormalize(row.sto_kod || "");
    const birim = stokModalAramaNormalize(
      birimEtiket(String(row.sto_birim1_ad || "")),
    );
    const guid = stokModalAramaNormalize(row.sto_Guid || "");
    return ad.includes(q) || kod.includes(q) || birim.includes(q) || guid.includes(q);
  });
}

function stokModalDurumOzeti() {
  if (!stokDurum) return;
  stokDurum.classList.remove("cari-modal-durum-uyari", "cari-modal-durum-tamam");
  if (stokModalSiraliTampon.length === 0) {
    stokDurum.textContent = "";
    return;
  }
  const filtreli = stokModalFiltrelenmis();
  const q = stokModalAramaNormalize(stokArama?.value);
  let metin = q
    ? `${filtreli.length} kayıt gösteriliyor (filtre), ${stokModalSiraliTampon.length} yüklü`
    : `${stokModalSiraliTampon.length} stok kartı (MariaDB)`;
  const meta = stokModalSonMeta || stokTamponSonMeta;
  const son = meta?.sonArtimSenkron || meta?.sonTamSenkron || null;
  if (son) {
    try {
      const d = new Date(son);
      if (!Number.isNaN(d.getTime())) {
        metin += ` — son senkron: ${d.toLocaleString("tr-TR")}`;
      }
    } catch {
      /* */
    }
  }
  stokDurum.classList.add("cari-modal-durum-tamam");
  stokDurum.textContent = metin;
}

function stokModalTablosunuCiz() {
  if (!stokTbody) return;
  stokTbody.replaceChildren();
  for (const row of stokModalFiltrelenmis()) {
    const tr = document.createElement("tr");
    const adMetin =
      String(row.sto_isim || "").trim() ||
      String(row.sto_kisa_ismi || "").trim() ||
      "—";
    const tdAd = document.createElement("td");
    tdAd.textContent = adMetin;
    const tdKod = document.createElement("td");
    tdKod.className = "col-stok-kod";
    tdKod.textContent = String(row.sto_kod || "").trim() || "—";
    const tdBirim = document.createElement("td");
    tdBirim.className = "col-stok-birim";
    const birimHam = String(row.sto_birim1_ad || "").trim();
    tdBirim.textContent = birimHam ? birimEtiket(birimHam) : "—";
    tr.append(tdAd, tdKod, tdBirim);
    stokTbody.appendChild(tr);
  }
  stokModalDurumOzeti();
}

/**
 * @param {boolean} sifirla true ise tampon sıfırlanıp Mikro’dan tam senkron
 */
async function stokModalTamponuYukle(sifirla) {
  if (!oturum?.auth) return;
  if (sifirla) stokListeOzetiTamponunuSifirla();
  if (stokYukleniyor) stokYukleniyor.hidden = false;
  if (stokYenile) stokYenile.disabled = true;
  if (stokDurum) {
    stokDurum.classList.remove("cari-modal-durum-tamam");
    stokDurum.classList.add("cari-modal-durum-uyari");
    stokDurum.textContent = sifirla
      ? "Mikro tam senkron (sunucu: StokListesi + SqlVeri)"
      : "MariaDB önbelleğinden yükleniyor…";
  }
  try {
    if (sifirla) {
      if (stokDurum) {
        stokDurum.textContent =
          "Mikro tam senkron (StokListesi + SqlVeri STOKLAR)…";
      }
      const cy =
        Number.parseInt(String(oturum.auth.calismaYili ?? ""), 10) ||
        new Date().getFullYear();
      const r = await fetch(stokTamponApiUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kullaniciKodu: oturum.auth.kullaniciKodu,
          sifre: oturum.auth.sifre,
          calismaYili: cy,
          zorlaSenkron: true,
        }),
      });
      /** @type {{ basarili?: boolean, ozet?: Record<string, unknown>[], kayitSayisi?: number, hata?: string, meta?: { sonTamSenkron?: string | null, sonArtimSenkron?: string | null } }} */
      const j = await r.json().catch(() => ({}));
      if (!j.basarili) {
        throw new Error(
          String(j.hata || "Stok tam senkron başarısız.").slice(0, 280),
        );
      }
      const ozet = Array.isArray(j.ozet) ? j.ozet : [];
      if (j.meta && typeof j.meta === "object") {
        stokTamponSonMeta = j.meta;
        stokModalSonMeta = j.meta;
      }
      const anahtar = `${String(oturum.auth.kullaniciKodu ?? "").trim()}|${cy}|stok_ix_seq`;
      stokOzetDizisiniHaritalaraYaz(ozet, anahtar);
      stokModalSiraliTampon = [...ozet].sort((a, b) =>
        String(a.sto_isim || a.sto_kod || "").localeCompare(
          String(b.sto_isim || b.sto_kod || ""),
          "tr",
        ),
      );
      if (stokDurum) {
        stokDurum.textContent = `${stokModalSiraliTampon.length} stok kartı MariaDB'ye yazıldı.`;
      }
    } else {
      await stokListeOzetiTamponunuDoldur(oturum.auth, null, {
        zorlaSenkron: false,
      });
      stokModalSonMeta = stokTamponSonMeta;
      const tum = stokListeOzetiTumSatirlar;
      stokModalSiraliTampon = Array.isArray(tum)
        ? [...tum].sort((a, b) =>
          String(a.sto_isim || a.sto_kod || "").localeCompare(
            String(b.sto_isim || b.sto_kod || ""),
            "tr",
          ),
        )
        : [];
    }
    if (stokModalSiraliTampon.length === 0) {
      if (stokDurum) {
        stokDurum.classList.remove("cari-modal-durum-tamam");
        stokDurum.classList.add("cari-modal-durum-uyari");
        stokDurum.textContent =
          "Kayıt yok veya API reddetti; giriş bilgisini ve sunucu günlüğünü kontrol edin.";
      }
    }
    stokModalTablosunuCiz();
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    if (stokDurum) {
      stokDurum.classList.remove("cari-modal-durum-tamam");
      stokDurum.classList.add("cari-modal-durum-uyari");
      stokDurum.textContent = err || "Yükleme hatası.";
    }
  } finally {
    if (stokYukleniyor) stokYukleniyor.hidden = true;
    if (stokYenile) stokYenile.disabled = false;
  }
}

function stokModalAc() {
  if (!oturum?.auth || oturum?.v < 2) {
    alert("Önce giriş yapıp fatura listesini bu sayfaya aktarın.");
    return;
  }
  if (!stokModal) return;
  stokModal.hidden = false;
  if (stokArama) stokArama.value = "";
  void stokModalTamponuYukle(false);
}

function stokModalKapat() {
  if (!stokModal) return;
  stokModal.hidden = true;
}

function muhasebeAsistanApiUrl() {
  return `${apiBaseUrl()}/api/muhasebe-asistan`;
}

function asistanFaturaOzetiniTopla() {
  const listeIci = asistanListeIciGuidSirasi();
  let sirali =
    listeIci.length > 0
      ? listeIci
      : (oturum?.kalemler || [])
        .map((k) => String(k.guid || "").trim())
        .filter(Boolean);

  const gorduk = new Set();
  /** @type {string[]} */
  const uniq = [];
  for (const g of sirali) {
    if (gorduk.has(g)) continue;
    gorduk.add(g);
    uniq.push(g);
    if (uniq.length >= ASISTAN_BAGLAM_MAX_FATURA) break;
  }

  const tumHam = (oturum?.kalemler || []).length;
  const listeNotuHam =
    sirali.length > ASISTAN_BAGLAM_MAX_FATURA
      ? `Bağlam için yalnızca ilk ${ASISTAN_BAGLAM_MAX_FATURA} fatura gönderildi.`
      : "";

  /** @type {Map<string, object>} */
  const metaByGuid = new Map();
  for (const k of oturum?.kalemler || []) {
    const g = String(k.guid || "").trim();
    if (g) metaByGuid.set(g, k);
  }

  /** @type {object[]} */
  const faturalar = [];
  let kalemOlan = 0;
  for (const guid of uniq) {
    const k = metaByGuid.get(guid) || {};
    const ham = asistanKalemCache.get(guid);
    const xmlMeta = asistanXmlMetaCache.get(guid);
    const kartEl = kartGuidIleBul(guid);
    const kartSube = String(kartEl?.dataset?.subeAdi ?? "").trim();
    const subeAdi =
      kartSube ||
      String(xmlMeta?.tahminiSubeAdi ?? "").trim() ||
      "";
    let magazaNo =
      xmlMeta?.tahminiMagazaNo != null ? xmlMeta.tahminiMagazaNo : null;
    if (magazaNo == null && subeAdi) {
      const lu = subeAdi.toLocaleLowerCase("tr-TR");
      magazaNo = SUBE_MAGAZA_NO[lu] ?? null;
    }

    /** @type {ReturnType<typeof asistanKalemDarSatir>[] | null} */
    let kalemler = null;
    let kalemDurumu = "yuklenmedi";
    let kalemSatirSayisiBelgede = null;
    if (ham && ham.length) {
      kalemSatirSayisiBelgede = ham.length;
      const kirpik = ham.slice(0, ASISTAN_BAGLAM_MAX_KALEM_SATIR);
      kalemler = kirpik.map(asistanKalemDarSatir);
      kalemDurumu =
        ham.length > ASISTAN_BAGLAM_MAX_KALEM_SATIR
          ? `kisaltildi (${ham.length} satır, ilk ${ASISTAN_BAGLAM_MAX_KALEM_SATIR} gönderildi)`
          : "tam";
      kalemOlan++;
    }

    faturalar.push({
      eFaturaID: k.eFaturaID ?? "",
      faturaTipi: k.faturaTipi ?? "",
      cariUnvan: k.cariUnvan ?? "",
      guid,
      irsaliyeNumaralari: xmlMeta ? xmlMeta.irsaliyeler : null,
      siparisReferanslari: xmlMeta ? xmlMeta.siparisler : null,
      subeAdi: subeAdi || null,
      magazaNo,
      belgeXmlIslendi: !!xmlMeta,
      kalemler,
      kalemDurumu,
      kalemSatirSayisiBelgede,
    });
  }

  /** @type {Record<string, string[]>} */
  const indeksSubeyeGoreEFaturaId = {};
  /** @type {Record<string, string[]>} */
  const indeksIrsaliyeNoEFaturaId = {};
  for (const f of faturalar) {
    const id = String(f.eFaturaID || "").trim();
    if (!id) continue;
    const subKey =
      String(f.subeAdi || "").trim() || "şube_bilinmiyor_yada_xml_yok";
    if (!indeksSubeyeGoreEFaturaId[subKey])
      indeksSubeyeGoreEFaturaId[subKey] = [];
    if (!indeksSubeyeGoreEFaturaId[subKey].includes(id))
      indeksSubeyeGoreEFaturaId[subKey].push(id);

    const irs = f.irsaliyeNumaralari;
    if (Array.isArray(irs)) {
      for (const ir of irs) {
        const ik = String(ir || "").trim();
        if (!ik) continue;
        if (!indeksIrsaliyeNoEFaturaId[ik])
          indeksIrsaliyeNoEFaturaId[ik] = [];
        if (!indeksIrsaliyeNoEFaturaId[ik].includes(id))
          indeksIrsaliyeNoEFaturaId[ik].push(id);
      }
    }
  }

  return {
    filtreCariUnvan: oturum?.filtreCariUnvan ?? "",
    tarihAraligi: oturum?.tarihAraligi ?? {},
    oturumdakiFaturaSayisi: tumHam,
    baglamdakiFaturaSayisi: uniq.length,
    listeNotu: listeNotuHam,
    bilinenSubeAdlari: Object.keys(SUBE_MAGAZA_NO).sort((a, b) =>
      a.localeCompare(b, "tr"),
    ),
    indeksSubeyeGoreEFaturaId,
    indeksIrsaliyeNoEFaturaId,
    baglamAciklama:
      "Bu yapı İvme gelen faturalar sohbeti için gönderilir. Her fatura için irsaliyeNumaralari, siparisReferanslari ve şube (subeAdi) bilgisi UBL XML işlendiğinde dolar; kartın şube alanı da kullanılır. indeksIrsaliyeNoEFaturaId ile irsaliye→fatura numarası; indeksSubeyeGoreEFaturaId ile şube→fatura listesi eşlemesi yapılır. kalemDurumu «yuklenmedi» ise Kalemler veya listenin tamamlanmasını öner. stokBaglam: Mikro stok tamponu (liste/İrsaliye ile dolar), önceki tamponla karşılaştırma localStorage’da; kalemlerde kdvOranlariYuzde (UBL), birimFiyat, sto_* Mikro işaretleri için stokBaglam.ornekStokKartlari.",
    faturalar,
    stokBaglam: asistanStokBaglamiDerle(),
    kalemOzetIstatistik: {
      baglamdakiFatura: uniq.length,
      kalemiYuklenenFatura: kalemOlan,
    },
  };
}

/**
 * İvme bağlamına yerel arşiv özetini ekler (`ozet` sayımı + örnek liste satırları).
 */
async function asistanFaturaOzetiniToplaAsync() {
  const ozet = asistanFaturaOzetiniTopla();
  /** @type {{ yuklenemedi?: boolean, kayitSayisi: number, sonFaturalar: object[], not?: string, arsivMikroKabulSayim?: { bekleyen: number, tamamlanan: number } }} */
  const gecmisFaturaOzeti = {
    yuklenemedi: false,
    kayitSayisi: 0,
    sonFaturalar: [],
  };
  try {
    const kk = oturum?.auth?.kullaniciKodu;
    if (kk) {
      const base = apiFetchOrigin();
      const uOzet = new URL("/api/gecmis-faturalar", base);
      uOzet.searchParams.set("kullaniciKodu", kk);
      uOzet.searchParams.set("ozet", "1");
      const uListe = new URL("/api/gecmis-faturalar", base);
      uListe.searchParams.set("kullaniciKodu", kk);
      uListe.searchParams.set("limit", "80");
      uListe.searchParams.set("offset", "0");
      const [rOzet, rListe] = await Promise.all([
        fetch(uOzet.href),
        fetch(uListe.href),
      ]);
      const jOzet = await rOzet.json().catch(() => ({}));
      const jListe = await rListe.json().catch(() => ({}));
      if (jOzet.basarili && jOzet.ozet && typeof jOzet.ozet === "object") {
        gecmisFaturaOzeti.arsivMikroKabulSayim = {
          bekleyen: Number(jOzet.ozet.bekleyen) || 0,
          tamamlanan: Number(jOzet.ozet.tamamlanan) || 0,
        };
      }
      if (jListe.basarili && Array.isArray(jListe.faturalar)) {
        gecmisFaturaOzeti.kayitSayisi = jListe.faturalar.length;
        gecmisFaturaOzeti.sonFaturalar = jListe.faturalar.map((row) => ({
          guid: row.guid,
          eFaturaID: row.e_fatura_id ?? "",
          cariUnvan: row.cari_unvan ?? "",
          faturaTipi: row.fatura_tipi ?? "",
          issueDateIso: row.issue_date_iso ?? "",
          subeAdi: row.sube_adi ?? "",
          kalemSayisi: row.kalem_sayisi ?? 0,
          kaynak: row.kaynak ?? "",
          irsaliyeGuncellemeSayisi: row.irsaliye_guncelleme_sayisi ?? 0,
          mikroKabulZaman: row.mikro_kabul_zaman ?? "",
          mikroKabulDurumu: row.mikro_kabul_zaman
            ? "kabul_tamam"
            : "kabul_bekliyor",
          xmlArsivde:
            row.xml_kayitli === 1 ||
            row.xml_kayitli === true ||
            row.xml_kayitli === "1",
          sonGuncelleme: row.guncelleme_zaman ?? "",
        }));
      } else if (typeof jListe.hata === "string") {
        gecmisFaturaOzeti.not = jListe.hata;
      }
    }
  } catch {
    gecmisFaturaOzeti.yuklenemedi = true;
  }
  return { ...ozet, gecmisFaturaOzeti };
}

function asistanMesajlariCiz() {
  if (!asistanMesajAlani) return;
  asistanMesajAlani.replaceChildren();
  for (const m of asistanMesajlari) {
    const satir = document.createElement("div");
    satir.className =
      m.role === "user"
        ? "asistan-satir asistan-satir-kullanici"
        : m.role === "system"
          ? "asistan-satir asistan-satir-sistem"
          : "asistan-satir asistan-satir-asistan";

    const etiket = document.createElement("span");
    etiket.className = "asistan-etiket";
    etiket.textContent =
      m.role === "user" ? "Siz" : m.role === "system" ? "Bilgi" : "İvme";

    const div = document.createElement("div");
    div.className =
      m.role === "user"
        ? "asistan-baloncuk asistan-baloncuk-kullanici"
        : m.role === "system"
          ? "asistan-baloncuk asistan-baloncuk-sistem"
          : "asistan-baloncuk asistan-baloncuk-model";
    div.textContent = m.content;

    satir.appendChild(etiket);
    satir.appendChild(div);
    asistanMesajAlani.appendChild(satir);
  }
  asistanMesajAlani.scrollTop = asistanMesajAlani.scrollHeight;
}

function asistanPanelKapat() {
  if (!asistanPanel || !asistanFab) return;
  asistanPanel.hidden = true;
  asistanFab.setAttribute("aria-expanded", "false");
}

function asistanPanelAc() {
  if (!oturum?.auth || oturum?.v < 2) {
    alert("Önce giriş yapıp fatura listesini bu sayfaya aktarın.");
    return;
  }
  if (!asistanPanel || !asistanFab) return;
  asistanPanel.hidden = false;
  asistanFab.setAttribute("aria-expanded", "true");
  if (asistanMesajlari.length === 0) {
    asistanMesajlari.push({
      role: "system",
      content:
        "İvme’ye hoş geldiniz. Bu sohbet, ekrandaki Yöre faturaları bağlamında şube, irsaliye, sipariş, fatura kalemi (birim fiyat, satır tutarı, UBL KDV yüzdeleri), Mikro stok tamponu özeti ve sunucuda yerel saklanan işlenmiş fatura arşivini kullanır (gecmisFaturaOzeti: arsivMikroKabulSayim ile bekleyen/tamamlanan kayıt sayıları; sonFaturalar örnek satırlar; tam içerik için «Geçmiş faturalar»). Stok kartı KDV alanları Mikro’da çoğunlukla vergi tablosu işaretidir; satır bazlı gerçek KDV oranı kalemlerdeki kdvOranlariYuzde ile bakılır. Mikro tamponunda sto_satis_fiyat çoğu kurulumda gelmez; sto_standartmaliyet genelde maliyet göstergesidir — satış birim fiyatı için UBL kalemlere güvenin. Tampon her yenilendiğinde önceki yükleme ile farklar stokBaglam.sonIkiYuklemeKarsilastirmasi içinde olabilir.",
    });
    asistanMesajlariCiz();
  }
  asistanGirdi?.focus();
}

function asistanFabToggle() {
  if (!asistanPanel) return;
  if (asistanPanel.hidden) asistanPanelAc();
  else asistanPanelKapat();
}

async function asistanFormGonder(e) {
  e.preventDefault();
  if (!oturum?.auth || oturum?.v < 2) {
    alert("Önce giriş yapın.");
    return;
  }
  const txt = String(asistanGirdi?.value ?? "").trim();
  if (!txt) return;

  if (asistanGonder) asistanGonder.disabled = true;
  if (asistanDurum) {
    asistanDurum.textContent = "İvme yanıt hazırlıyor…";
    asistanDurum.classList.remove("asistan-durum-hata");
  }

  asistanMesajlari.push({ role: "user", content: txt });
  if (asistanGirdi) asistanGirdi.value = "";
  asistanMesajlariCiz();

  const apiMessages = asistanMesajlari
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({ role: m.role, content: m.content }));

  try {
    const faturaOzeti = await asistanFaturaOzetiniToplaAsync();
    const r = await fetch(muhasebeAsistanApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        messages: apiMessages,
        faturaOzeti,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.basarili || typeof j.yanit !== "string") {
      const msg =
        j.hata ||
        (typeof j.message === "string" ? j.message : null) ||
        `İstek başarısız (${r.status}).`;
      if (asistanDurum) {
        asistanDurum.textContent = msg;
        asistanDurum.classList.add("asistan-durum-hata");
      }
      asistanMesajlari.push({
        role: "assistant",
        content: `Yanıt alınamadı: ${msg}`,
      });
      asistanMesajlariCiz();
      return;
    }
    if (asistanDurum) {
      asistanDurum.textContent = "";
      asistanDurum.classList.remove("asistan-durum-hata");
    }
    asistanMesajlari.push({ role: "assistant", content: j.yanit });
    asistanMesajlariCiz();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (asistanDurum) {
      asistanDurum.textContent = msg;
      asistanDurum.classList.add("asistan-durum-hata");
    }
    asistanMesajlari.push({
      role: "assistant",
      content: `Bağlantı veya sunucu hatası: ${msg}`,
    });
    asistanMesajlariCiz();
  } finally {
    if (asistanGonder) asistanGonder.disabled = false;
  }
}

/** Sipariş numarası içindeki önek → şube adı */
const SIPARIS_SUBE_PREFIX = {
  SBE63: "uğur mumcu",
  SBE80: "soğanlık 2",
  SBE109: "maltepe 1",
  SBE118: "sancaktepe",
  SBE122: "yakacık",
  SBE140: "maltepe 3",
  MRKZ: "maltepe 3",
  SBE102: "esentepe",
  SBE198: "esentepe",
};

/** Şube adı → mağaza numarası */
const SUBE_MAGAZA_NO = {
  "uğur mumcu": 1,
  "soğanlık 2": 3,
  "maltepe 1": 5,
  "sancaktepe": 6,
  "yakacık": 7,
  "maltepe 3": 11,
  "esentepe": 13,
};

/**
 * @param {string} siparisHam
 * @returns {{ subeAdi: string, magazaNo: number | null, eslesenPrefix: string } | null}
 */
function subeSiparisten(siparisHam) {
  const up = String(siparisHam || "").trim().toUpperCase();
  if (!up) return null;
  const prefixes = Object.keys(SIPARIS_SUBE_PREFIX).sort(
    (a, b) => b.length - a.length,
  );
  for (const p of prefixes) {
    if (up.includes(p)) {
      const subeAdi = SIPARIS_SUBE_PREFIX[p];
      const magazaNo = SUBE_MAGAZA_NO[subeAdi];
      return {
        subeAdi,
        magazaNo: magazaNo != null ? magazaNo : null,
        eslesenPrefix: p,
      };
    }
  }
  return null;
}

/**
 * Fatura şubesinden irsaliye sth_giris_depo_no (1,3,5,6,7,11,13).
 * Öncelik: kart subeAdi → sipariş/irsaliye öneki → 1.
 * @param {{ card?: HTMLElement | null, siparisHam?: string, irsaliyeNos?: string[] }} p
 */
function irsaliyeGirisDepoFaturadan(p) {
  const subeAdi = String(p?.card?.dataset?.subeAdi ?? "")
    .trim()
    .toLocaleLowerCase("tr-TR");
  let girisDepo =
    subeAdi && SUBE_MAGAZA_NO[subeAdi] != null
      ? Number(SUBE_MAGAZA_NO[subeAdi])
      : NaN;
  if (!Number.isFinite(girisDepo)) {
    const adaylar = [
      p?.siparisHam,
      ...(Array.isArray(p?.irsaliyeNos) ? p.irsaliyeNos : []),
    ];
    for (const a of adaylar) {
      const s = subeSiparisten(a);
      if (s?.magazaNo != null) {
        girisDepo = Number(s.magazaNo);
        break;
      }
    }
  }
  if (
    !Number.isFinite(girisDepo) ||
    !IRSALIYE_GIRIS_DEPO_SECENEKLERI.some((x) => x.no === girisDepo)
  ) {
    return 1;
  }
  return girisDepo;
}

/**
 * Sipariş veya irsaliye referanslarından (örn. SBE140-…) ilk eşleşen şube adı ve mağaza no.
 * Yöre faturalarında şube çoğu zaman yalnızca irsaliye no önekinde (SBE140) görünür.
 * @param {string[]} siparisler
 * @param {string[]} [irsaliyeler]
 */
function siparislerdenSubeOzeti(siparisler, irsaliyeler = []) {
  /** @type {string} */
  let subeAdi = "";
  /** @type {number | null} */
  let magazaNo = null;
  const birlesik = [...(siparisler || []), ...(irsaliyeler || [])];
  for (const id of birlesik) {
    const s = subeSiparisten(id);
    if (s) {
      subeAdi = s.subeAdi;
      magazaNo = s.magazaNo;
      break;
    }
  }
  return { subeAdi, magazaNo };
}

/**
 * GİB e-fatura no → Mikro evrak seri (sunucu ile aynı).
 * Seri: 2 harf + rakam (`ES…`) veya 1 harf + rakam (`M0…`). Sıra: rakamların son 5 hanesi (gösterim).
 * @param {unknown} gibNo
 * @returns {{ gibNo: string, seri: string, sira: number, yontem: string } | null}
 */
function gibFaturaNoEvrakKimligiCoz(gibNo) {
  const ham = String(gibNo ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  if (!ham) return null;

  const seriM2 = ham.match(/^([A-Z]{2})(\d)/);
  const seriM1 = ham.match(/^([A-Z])(\d)/);
  const seri = seriM2 ? seriM2[1] : seriM1 ? seriM1[1] : "";
  const rakamlar = ham.replace(/\D/g, "");
  if (!seri || rakamlar.length < 5) return null;

  const sira = Number.parseInt(rakamlar.slice(-5), 10) || 0;
  if (sira <= 0) return null;

  return {
    gibNo: ham,
    seri,
    sira,
    yontem: seriM2 ? "gib_ilk2_harf_son5_rakam" : "gib_ilk_harf_son5_rakam",
  };
}

function baglantiliHareketFoyuApiUrl() {
  return `${apiBaseUrl()}/api/baglantili-hareket-foyu`;
}

/**
 * msp_BaglantiliHareketFoyu — «Alış faturası» satırından msg_s_0091 (Mikro iç sıra).
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: number }} auth
 * @param {string} evrakGuid sth_Guid (irsaliye hareket satırı)
 */
async function mikroBaglantiliHareketFoyuIste(auth, evrakGuid) {
  const g = String(evrakGuid ?? "").trim();
  if (!g || !auth?.kullaniciKodu) {
    return { basarili: false, hata: "GUID veya oturum eksik." };
  }
  /** Akıştan çıkarıldı — sunucuda msp_BaglantiliHareketFoyu SqlVeri çağrısı kapalı. */
  return { basarili: true, devreDisi: true, fatura: null, mikroIcEvrak: null };
  /*
  const r = await fetch(baglantiliHareketFoyuApiUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kullaniciKodu: auth.kullaniciKodu,
      sifre: auth.sifre,
      calismaYili: auth.calismaYili,
      evrakGuid: g,
    }),
  });
  try {
    return await r.json();
  } catch {
    return { basarili: false, hata: "BaglantiliHareketFoyu yanıtı JSON değil." };
  }
  */
}

/**
 * Kartta ve kabul özetinde Mikro iç evrak (GİB’den bağımsız takip no).
 * @param {HTMLElement | null | undefined} card
 * @param {{ gosterim?: string, seri?: string, sira?: number, siraMetin?: string, evrakTip?: string } | null | undefined} mikroIc
 */
function mikroIcEvrakKartaYaz(card, mikroIc) {
  if (!card || !mikroIc) return;
  const sira = Number(mikroIc.sira);
  if (!Number.isFinite(sira) || sira <= 0) return;
  card.dataset.mikroEvrakSeri = String(mikroIc.seri ?? "");
  card.dataset.mikroEvrakSira = String(mikroIc.siraMetin ?? mikroIc.sira ?? "");
  card.dataset.mikroEvrakTip = String(mikroIc.evrakTip ?? "");
  const el = card.querySelector('[data-ek="mikro-evrak-onizleme"]');
  if (!el) return;
  const gosterim =
    String(mikroIc.gosterim ?? "").trim() ||
    `${mikroIc.seri || "—"} / ${mikroIc.siraMetin ?? mikroIc.sira}`;
  const tip = String(mikroIc.evrakTip ?? "fatura").trim();
  el.textContent = `Mikro iç evrak (takip): ${gosterim}${tip ? ` · ${tip}` : ""}`;
  el.hidden = false;
}

/**
 * @param {string} guid
 * @returns {{ satir: Record<string, unknown> | null, uyari: string | null }}
 */
function alimSatimEvragiSatirKurgula(guid) {
  const g = String(guid || "").trim();
  const card = kartGuidIleBul(g);
  const eFaturaID = String(card?.dataset?.efaturaId ?? "").trim();
  if (!eFaturaID) {
    return { satir: null, uyari: `${g.slice(0, 8)}…: eFaturaID yok.` };
  }

  const xmlMeta = asistanXmlMetaCache.get(g);
  const kartSube = String(card?.dataset?.subeAdi ?? "").trim();
  const subeAdiRaw =
    kartSube || String(xmlMeta?.tahminiSubeAdi ?? "").trim();
  const lu = subeAdiRaw.toLocaleLowerCase("tr-TR");

  let magazaNo =
    xmlMeta?.tahminiMagazaNo != null ? xmlMeta.tahminiMagazaNo : null;
  if (magazaNo == null && lu) {
    magazaNo = SUBE_MAGAZA_NO[lu] ?? null;
  }
  const cha_subeno = Number.isFinite(Number(magazaNo))
    ? Number(magazaNo)
    : 0;

  /** Mikro: cha_subeno = mağaza; proje / SRMM metin kodları köprüde eşlenir */
  if (!cha_subeno) {
    return {
      satir: null,
      uyari: `«${eFaturaID.slice(0, 18)}…»: şube mağaza no çözülemiyor («${subeAdiRaw || "?"}»).`,
    };
  }

  let iso = String(xmlMeta?.issueDateIso ?? "").trim();
  if (!iso) {
    const d = new Date();
    iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  const cha_tarihi = isoTarihTrSlash(iso);
  if (!cha_tarihi) {
    return {
      satir: null,
      uyari: `«${eFaturaID.slice(0, 18)}…»: fatura tarihi yok.`,
    };
  }

  const gibEvrak = gibFaturaNoEvrakKimligiCoz(eFaturaID);
  if (!gibEvrak?.seri || !gibEvrak.sira) {
    return {
      satir: null,
      uyari: `«${eFaturaID.slice(0, 18)}…»: GİB numarasından evrak seri/sıra çıkarılamadı.`,
    };
  }

  return {
    satir: {
      cha_tarihi,
      cha_subeno,
      gibFaturaNo: gibEvrak.gibNo || mikroFaturaBelgeNoBuyukHarf(eFaturaID),
      cha_evrakno_seri: gibEvrak.seri,
      cha_evrakno_sira: gibEvrak.sira,
      /* cha_projekodu / cha_srmrkkodu: köprü sunucuda mağaza→Mikro listeleri ile doldurulur */
    },
    uyari: null,
  };
}

/** UN/ECE Rec 20 — e-Faturada sık kullanılan birim kodları → Türkçe kısa ad */
const BIRIM_ETIKET = {
  C62: "ADET",
  H87: "ADET",
  NAR: "ADET",
  SET: "takım",
  PK: "paket",
  PA: "paket",
  XPA: "paket",
  XPK: "paket",
  XBX: "kutu",
  BX: "kutu",
  BG: "torba",
  SA: "çuval",
  RO: "rulo",
  PR: "çift",
  DZN: "düzine",
  KGM: "kg",
  GRM: "g",
  G: "g",
  MGM: "mg",
  TNE: "ton",
  KTN: "ton",
  LTR: "lt",
  L: "lt",
  MLT: "ml",
  CLT: "cl",
  MTR: "m",
  CMT: "cm",
  MMT: "mm",
  KMT: "km",
  MTK: "m²",
  MTQ: "m³",
  CMK: "cm²",
  MMQ: "mm³",
  KWH: "kWh",
  KJO: "kj",
  DAY: "gün",
  HUR: "saat",
  MIN: "dk",
  MON: "ay",
  ANN: "yıl",
  NJ: "adet",
  AB: "koli",
  AM: "ampul",
  B44: "varil",
  BGK: "büyük torba",
  BO: "şişe",
  CLR: "ürün grubu",
  CMQ: "cm³",
  XKI: "tur",
  XAA: "palet",
};

/**
 * @param {string} kod
 */
function birimEtiket(kod) {
  const ham = String(kod || "").trim();
  if (!ham) return "—";
  const upper = ham.toUpperCase();
  return BIRIM_ETIKET[upper] || ham;
}

/**
 * Kalem tablosu için tutar + para birimi gösterimi (UBL metin değerleri).
 * @param {string} tutar
 * @param {string} paraKodu ISO 4217 (örn. TRY)
 */
function paraBirimGoster(tutar, paraKodu) {
  const ham = String(tutar || "").trim();
  if (!ham) return "—";
  const kod = String(paraKodu || "").trim().toUpperCase();
  const normalize = ham.replace(/\s/g, "").replace(",", ".");
  const n = Number(normalize);
  const sayi = Number.isFinite(n)
    ? n.toLocaleString("tr-TR", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    })
    : ham;
  if (!kod) return sayi;
  if (kod === "TRY" || kod === "TRL") return `${sayi} ₺`;
  return `${sayi} ${kod}`;
}

function tipSinifi(tip) {
  const t = String(tip || "").toLowerCase();
  if (t.includes("ticari")) return "tip-ticari";
  if (t.includes("temel")) return "tip-temel";
  return "tip-diger";
}

function kartAramaNormalizor(s) {
  return String(s || "")
    .toLocaleLowerCase("tr-TR")
    .replace(/\s+/g, " ")
    .trim();
}

function subeSecenekleriniDoldur() {
  if (!filtreSube) return;
  const secili = filtreSube.value;
  filtreSube.replaceChildren();
  const tumu = document.createElement("option");
  tumu.value = "";
  tumu.textContent = "Tüm şubeler";
  filtreSube.appendChild(tumu);
  const adlar = Object.keys(SUBE_MAGAZA_NO).sort((a, b) =>
    a.localeCompare(b, "tr-TR"),
  );
  for (const ad of adlar) {
    const o = document.createElement("option");
    o.value = ad;
    o.textContent = ad;
    filtreSube.appendChild(o);
  }
  if (adlar.includes(secili)) filtreSube.value = secili;
}

/** @param {HTMLElement} art */
function kartIrsaliyesizMi(art) {
  return art?.dataset?.listeBolumu === "irsaliyesiz";
}

/** @param {HTMLElement} art */
function kartCokluIrsaliyeMi(art) {
  return art?.dataset?.listeBolumu === "coklu-irsaliye";
}

/**
 * @param {HTMLElement} art
 * @param {string} q
 * @param {string} subeSecim
 * @returns {boolean}
 */
function faturaKartFiltreGosterilsinMi(art, q, subeSecim) {
  if (art.dataset.listeDisi === "1") return false;
  let goster = true;
  if (subeSecim && !kartIrsaliyesizMi(art)) {
    const xmlHazir = art.dataset.xmlHazir === "1";
    if (xmlHazir) {
      const sad = art.dataset.subeAdi ?? "";
      if (sad !== subeSecim) goster = false;
    }
  }
  if (goster && q) {
    const ir = art.querySelector('[data-ek="irsaliye"]')?.textContent ?? "";
    const sb = art.querySelector('[data-ek="sube"]')?.textContent ?? "";
    const balya = kartAramaNormalizor(
      `${art.dataset.efaturaId ?? ""} ${art.dataset.cariUnvan ?? ""} ${art.dataset.faturaTipMetin ?? ""} ${art.dataset.guid ?? ""} ${ir} ${sb} irsaliyesiz coklu irsaliye`,
    );
    if (!balya.includes(q)) goster = false;
  }
  return goster;
}

function faturaFiltreUygula() {
  const q = kartAramaNormalizor(filtreArama?.value ?? "");
  const subeSecim = String(filtreSube?.value ?? "");
  let gorunur = 0;
  let filtreyeTabi = 0;

  for (const kont of tumFaturaGridKonteynerleri()) {
    for (const art of kont.querySelectorAll("article.fatura-kart")) {
      if (art.dataset.listeDisi === "1") {
        art.hidden = true;
        continue;
      }
      filtreyeTabi++;
      const goster = faturaKartFiltreGosterilsinMi(art, q, subeSecim);
      art.hidden = !goster;
      if (goster) gorunur++;
    }
  }

  sayacMetniAyarla(gorunur, filtreyeTabi);
  if (filtreBos) {
    if (filtreyeTabi > 0 && gorunur === 0) {
      filtreBos.hidden = false;
      filtreBos.textContent =
        "Arama veya filtre kriterlerine uyan fatura yok. Kriterleri değiştirin veya Sıfırla ile temizleyin.";
    } else {
      filtreBos.hidden = true;
      filtreBos.textContent = "";
    }
  }
  yenileFaturaListeGorunurluk();
}

function filtrePanelGoster(goster) {
  if (filtrePanel) filtrePanel.hidden = !goster;
  if (!goster && filtreBos) {
    filtreBos.hidden = true;
    filtreBos.textContent = "";
  }
}

function filtreleriTemizle() {
  if (filtreArama) filtreArama.value = "";
  if (filtreSube) filtreSube.value = "";
  faturaFiltreUygula();
}

/** Cari ünvanı Arifoğlu mu? (sunucudaki marka eşleşmesiyle aynı mantık) */
function cariArifogluMu(cariUnvan) {
  const n = String(cariUnvan ?? "")
    .toLocaleLowerCase("tr-TR")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ı/g, "i");
  return n.includes("arif") && n.includes("oglu");
}

const ARIFOGLU_YORE_AKISI_KAPALI_MESAJ =
  "Arifoğlu faturası Yöre akışıyla işlenmez (kod eşleme / litre→adet / ARI irsaliyeleri farklı). Kartta «Arifoğlu planı»nı kullanın.";

/** @param {string} guid */
function faturaArifogluMu(guid) {
  const card = kartGuidIleBul(String(guid || "").trim());
  return !!card && cariArifogluMu(card.dataset.cariUnvan);
}

/** @param {unknown} v @param {number} [ondalik] */
function arifogluSayiTr(v, ondalik = 2) {
  const n = Number(v);
  return Number.isFinite(n)
    ? n.toLocaleString("tr-TR", { minimumFractionDigits: ondalik, maximumFractionDigits: ondalik })
    : "—";
}

/**
 * Arifoğlu planını (salt okunur) sunucudan alıp pencerede gösterir.
 * Uygula düğmesi yalnızca sunucuda ARIFOGLU_CANLI=1 ve plan hatasızsa görünür.
 * @param {string} guid
 */
async function arifogluPlanGoster(guid) {
  if (!oturum?.auth) {
    alert("Oturum bilgisi yok. Giriş sayfasından tekrar deneyin.");
    return;
  }
  const card = kartGuidIleBul(guid);
  const eFaturaID = String(card?.dataset?.efaturaId ?? "").trim();

  const modal = document.createElement("div");
  modal.className = "cari-modal";
  modal.innerHTML = `
    <div class="cari-modal-backdrop" data-arif-kapat></div>
    <div class="cari-modal-panel" role="dialog" aria-modal="true" style="max-width:1100px;width:96vw">
      <div class="cari-modal-bar">
        <h2>Arifoğlu planı — ${eFaturaID || guid.slice(0, 8)}</h2>
        <button type="button" class="pdf-modal-kapat" data-arif-kapat>Kapat</button>
      </div>
      <div class="cari-modal-body" data-arif-govde><p class="cari-modal-aciklama">Plan hazırlanıyor (Mikro’dan yalnızca okunuyor)…</p></div>
    </div>`;
  document.body.appendChild(modal);
  const kapat = () => modal.remove();
  modal.querySelectorAll("[data-arif-kapat]").forEach((el) => el.addEventListener("click", kapat));
  const govde = /** @type {HTMLElement} */ (modal.querySelector("[data-arif-govde]"));

  /** @type {any} */
  let j;
  try {
    const r = await fetch(`${apiBaseUrl()}/api/arifoglu-fatura-plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
        faturaGuid: guid,
      }),
    });
    j = await r.json().catch(() => ({ basarili: false, hata: "Yanıt okunamadı." }));
  } catch (e) {
    j = { basarili: false, hata: String(e?.message || e) };
  }
  if (!j?.basarili) {
    govde.innerHTML = "";
    const p = document.createElement("p");
    p.className = "cari-modal-aciklama";
    p.textContent = `Plan alınamadı: ${j?.hata || "bilinmeyen hata"}`;
    govde.appendChild(p);
    return;
  }

  const plan = j.plan;
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const durumMetni = plan.uygulanabilir
    ? (plan.toplamTutuyor ? "✔ Plan hatasız; Mikro toplamı faturayla tutacak." : "⚠ Plan hatasız ama toplam tutmuyor.")
    : `✘ Plan uygulanamaz (${plan.hatalar.length} sorun).`;

  let html = `<p class="cari-modal-aciklama"><strong>${esc(durumMetni)}</strong></p>
    <table class="kabul-ozet-mini-tablo"><tbody>
      <tr><th>Fatura</th><td>${esc(plan.fatura.no)} · ${esc(plan.fatura.tarih)} · ${plan.fatura.irsaliyeSayisi} irsaliye</td></tr>
      <tr><th>Fatura ödenecek</th><td>${arifogluSayiTr(plan.fatura.odenecek)} ₺ (matrah ${arifogluSayiTr(plan.fatura.matrah)}, KDV ${arifogluSayiTr(plan.fatura.kdv)})</td></tr>
      <tr><th>Plan sonrası Mikro</th><td>${arifogluSayiTr(plan.toplam.odenecek)} ₺ (matrah ${arifogluSayiTr(plan.toplam.matrah)}, KDV ${arifogluSayiTr(plan.toplam.kdv)})</td></tr>
      <tr><th>Litre fiyatları</th><td>${Object.entries(plan.fiyatTablosu).map(([k, v]) => `${esc(k)}: ${arifogluSayiTr(v, 4)}`).join(" · ")}</td></tr>
    </tbody></table>`;

  if (plan.hatalar.length || plan.uyarilar.length) {
    html += `<h3>Sorunlar</h3><ul>${plan.hatalar.map((h) => `<li>✘ ${esc(h)}</li>`).join("")}${plan.uyarilar.map((h) => `<li>⚠ ${esc(h)}</li>`).join("")}</ul>`;
  }

  html += `<h3>Kod kontrolü</h3><table class="kabul-ozet-mini-tablo"><thead><tr><th>Kod</th><th>Fatura lt</th><th>İrsaliye lt</th><th>Fatura tutar</th><th>Plan tutar</th><th>Fatura KDV</th><th>Plan KDV</th><th>Kuruş yedirme</th></tr></thead><tbody>${plan.kodKontrol
    .map((k) => `<tr><td>${esc(k.kod)}</td><td>${arifogluSayiTr(k.faturaLitre, 3)}</td><td>${arifogluSayiTr(k.irsaliyeLitre, 3)}</td><td>${arifogluSayiTr(k.faturaTutar)}</td><td>${arifogluSayiTr(k.irsaliyeTutar)}</td><td>${arifogluSayiTr(k.faturaKdv)}</td><td>${arifogluSayiTr(k.irsaliyeKdv)}</td><td>${k.tutarYedirme || k.kdvYedirme ? `tutar ${k.tutarYedirme}, KDV ${k.kdvYedirme}` : "—"}</td></tr>`)
    .join("")}</tbody></table>`;

  html += `<h3>İrsaliyeler</h3><table class="kabul-ozet-mini-tablo"><thead><tr><th>İrsaliye</th><th>Şube</th><th>Mikro evrak</th><th>Hedef evrak</th><th>Satır değişikliği (mevcut → hedef)</th></tr></thead><tbody>${plan.irsaliyeler
    .map((ip) => {
      const satirlar = ip.satirlar
        .map((s) => `${s.degisecek ? "✎" : "✔"} ${esc(s.mevcut.sth_stok_kod)} ${arifogluSayiTr(s.mevcut.sth_miktar, 3)} → ${esc(s.hedef.sth_stok_kod)} ${arifogluSayiTr(s.hedef.sth_miktar, 3)} × ${arifogluSayiTr(s.hedef.sth_birimfiyat)} = ${arifogluSayiTr(s.hedef.sth_tutar)} (KDV ${arifogluSayiTr(s.hedef.sth_vergi)})`)
        .join("<br>");
      const evrak = ip.mikroEvrak ? `${esc(ip.mikroEvrak.seri)} / ${ip.mikroEvrak.sira}` : "Mikro’da yok";
      const hedef = ip.hedefEvrak ? `${esc(ip.hedefEvrak.seri)} / ${ip.hedefEvrak.sira}${ip.evrakNoDegismeli ? " ✎" : ""}` : "—";
      const sube = ip.sube?.subeAdi ? esc(ip.sube.subeAdi) : "—";
      return `<tr><td>${esc(ip.irsaliyeNo)}</td><td>${sube}</td><td>${evrak}</td><td>${hedef}</td><td>${satirlar || esc(ip.hatalar.join("; ")) || "—"}</td></tr>`;
    })
    .join("")}</tbody></table>
    <p class="cari-modal-aciklama">✎ = değişecek. Evrak no düzeltmesi, GİB kabul ve Mikro Jump bağlama bu planın uygulamasına dahil değildir.</p>`;

  if (j.canliAcik && plan.uygulanabilir) {
    html += `<p><button type="button" class="fatura-btn fatura-btn-kabul" data-arif-uygula>Planı Mikro’da uygula (irsaliye düzelt + fatura oluştur)</button></p>`;
  } else if (!j.canliAcik) {
    html += `<p class="cari-modal-aciklama">Canlı uygulama kapalı (sunucu .env ARIFOGLU_CANLI). Bu ekran yalnızca plan gösterir; Mikro’ya bir şey yazılmadı.</p>`;
  }
  govde.innerHTML = html;

  const uygulaBtn = govde.querySelector("[data-arif-uygula]");
  uygulaBtn?.addEventListener("click", async () => {
    if (!confirm(`«${plan.fatura.no}» için ${plan.irsaliyeler.reduce((a, ip) => a + ip.satirlar.filter((s) => s.degisecek).length, 0)} irsaliye satırı düzeltilecek ve irsaliyelerden fatura oluşturulacak. Devam edilsin mi?`)) return;
    uygulaBtn.setAttribute("disabled", "true");
    uygulaBtn.textContent = "Uygulanıyor…";
    try {
      const r = await fetch(`${apiBaseUrl()}/api/arifoglu-fatura-uygula`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kullaniciKodu: oturum.auth.kullaniciKodu,
          sifre: oturum.auth.sifre,
          calismaYili: oturum.auth.calismaYili,
          faturaGuid: guid,
          onay: true,
        }),
      });
      const u = await r.json().catch(() => ({ basarili: false, hata: "Yanıt okunamadı." }));
      const duz = Array.isArray(u.duzeltmeler) ? u.duzeltmeler : [];
      alert(
        u.basarili
          ? `Tamam: ${duz.length} satır düzeltildi, fatura oluşturuldu.\n${u.not || ""}`
          : `Durdu: ${u.hata || u.faturaSonuc?.hata || "bilinmeyen hata"}\nDüzeltilen satır: ${duz.filter((d) => d.basarili).length}`,
      );
    } catch (e) {
      alert(`Uygulama isteği başarısız: ${String(e?.message || e)}`);
    }
    uygulaBtn.textContent = "Uygulandı / durdu — pencereyi kapatıp yeniden planlayın";
  });
}

function kartOlustur(k) {
  const art = document.createElement("article");
  art.className = "fatura-kart";
  const guid = String(k.guid || "").trim();
  art.dataset.guid = guid;
  const tipCss = tipSinifi(k.faturaTipi);
  art.dataset.efaturaId = String(k.eFaturaID ?? "");
  art.dataset.cariUnvan = String(k.cariUnvan ?? "");
  art.dataset.faturaTipMetin = String(k.faturaTipi ?? "");
  art.dataset.xmlHazir = guid ? "0" : "1";
  art.dataset.subeAdi = "";

  const inner = document.createElement("div");
  inner.className = "fatura-kart-inner";

  const ust = document.createElement("div");
  ust.className = "fatura-kart-ust";

  const tip = document.createElement("span");
  tip.className = `fatura-tip ${tipCss}`;
  tip.textContent = k.faturaTipi || "—";

  const tarihEl = document.createElement("span");
  tarihEl.className = "fatura-kart-tarih";
  tarihEl.dataset.ek = "fatura-tarih";
  tarihEl.textContent = "";

  ust.appendChild(tip);
  ust.appendChild(tarihEl);

  const govde = document.createElement("div");
  govde.className = "fatura-kart-govde";

  const govdeSol = document.createElement("div");
  const no = document.createElement("p");
  no.className = "fatura-no";
  no.textContent = k.eFaturaID || "—";

  const cari = document.createElement("p");
  cari.className = "fatura-cari";
  cari.textContent = k.cariUnvan || "";

  govdeSol.appendChild(no);
  govdeSol.appendChild(cari);

  const pdfRozet = document.createElement("div");
  pdfRozet.className = "fatura-kart-pdf-rozet";
  pdfRozet.setAttribute("aria-hidden", "true");
  pdfRozet.textContent = "PDF";

  govde.appendChild(govdeSol);
  govde.appendChild(pdfRozet);

  const hint = document.createElement("p");
  hint.className = "fatura-kart-hint";

  const tutarEl = document.createElement("p");
  tutarEl.className = "fatura-kart-tutar-satir-ana";
  tutarEl.dataset.ek = "fatura-tutar";
  tutarEl.textContent = "—";

  const aks = document.createElement("div");
  aks.className = "fatura-aksiyonlar";

  const btnPdf = document.createElement("button");
  btnPdf.type = "button";
  btnPdf.className = "fatura-btn fatura-btn-pdf";
  btnPdf.textContent = "PDF";
  btnPdf.dataset.ac = "pdf";

  const btnXml = document.createElement("button");
  btnXml.type = "button";
  btnXml.className = "fatura-btn fatura-btn-xml";
  btnXml.textContent = "Kalemler";
  btnXml.dataset.ac = "xml";

  const btnIrSync = document.createElement("button");
  btnIrSync.type = "button";
  btnIrSync.className = "fatura-btn fatura-btn-irsaliye";
  btnIrSync.textContent = "İrsaliye";
  btnIrSync.title =
    "XML ↔ Mikro irsaliye senkronu (kabul yok). Stok/miktar/fiyat/vergi karşılaştırılır; fark IrsaliyeDuzeltV2 ile güncellenir, eksik kalem eklenir.";
  btnIrSync.dataset.ac = "irsaliye-sync";

  const btnKabul = document.createElement("button");
  btnKabul.type = "button";
  btnKabul.className = "fatura-btn fatura-btn-kabul";
  btnKabul.dataset.ac = "fatura-kabul";
  btnKabul.textContent = "Fatura kabul";
  btnKabul.disabled = !guid;

  if (!guid) {
    hint.textContent = "GUID eksik — yeniden giriş yapın.";
    hint.style.color = "var(--muted)";
    btnPdf.disabled = true;
    btnXml.disabled = true;
    btnIrSync.disabled = true;
    kartiListeDisiYap(art);
  } else {
    hint.textContent =
      "İrsaliye = test senkronu (kabul yok): karşılaştır → Duzelt / ekle.";
    btnPdf.disabled = false;
    btnXml.disabled = false;
    btnIrSync.disabled = false;
  }

  aks.appendChild(btnPdf);
  aks.appendChild(btnXml);
  aks.appendChild(btnIrSync);
  aks.appendChild(btnKabul);

  if (guid && cariArifogluMu(k.cariUnvan)) {
    btnIrSync.disabled = true;
    btnIrSync.title = ARIFOGLU_YORE_AKISI_KAPALI_MESAJ;
    btnKabul.disabled = true;
    btnKabul.title = ARIFOGLU_YORE_AKISI_KAPALI_MESAJ;
    const btnArifPlan = document.createElement("button");
    btnArifPlan.type = "button";
    btnArifPlan.className = "fatura-btn fatura-btn-irsaliye";
    btnArifPlan.dataset.ac = "arifoglu-plan";
    btnArifPlan.textContent = "Arifoğlu planı";
    btnArifPlan.title =
      "Arifoğlu kurallarıyla (kod eşleme, litre→adet, fiyat, KDV %1) Mikro’da ne yapılacağını gösterir — yalnızca okur.";
    aks.appendChild(btnArifPlan);
  }

  inner.appendChild(ust);
  inner.appendChild(govde);

  if (guid) {
    const ir = document.createElement("p");
    ir.className = "fatura-kart-ek fatura-kart-ek-beklemede";
    ir.dataset.ek = "irsaliye";
    ir.textContent = "İrsaliye no: yükleniyor…";
    const sb = document.createElement("p");
    sb.className = "fatura-kart-ek fatura-kart-ek-beklemede";
    sb.dataset.ek = "sube";
    sb.textContent = "Şube / sipariş: yükleniyor…";
    inner.appendChild(ir);
    inner.appendChild(sb);

    const irDurum = document.createElement("p");
    irDurum.className = "fatura-kart-irsaliye-durum";
    irDurum.dataset.ek = "irsaliye-sync";
    irDurum.hidden = true;
    inner.appendChild(irDurum);

    const kabulWrap = document.createElement("div");
    kabulWrap.className = "fatura-kart-kabul";
    kabulWrap.dataset.ek = "fatura-kabul-wrap";
    kabulWrap.hidden = false;

    const secLbl = document.createElement("label");
    secLbl.className = "fatura-kart-kabul-sec-etiket";
    const secCb = document.createElement("input");
    secCb.type = "checkbox";
    secCb.dataset.ek = "kabul-sec";
    secCb.title =
      "Üstteki yeşil «Seçilenleri Mikro’da kabul et» düğmesiyle birlikte kullanın";
    secLbl.appendChild(secCb);
    secLbl.appendChild(document.createTextNode(" Toplu listeye ekle"));

    const mikroEvrOniz = document.createElement("p");
    mikroEvrOniz.className = "fatura-kart-ek fatura-kart-mikro-evrak";
    mikroEvrOniz.dataset.ek = "mikro-evrak-onizleme";
    mikroEvrOniz.hidden = true;

    const kabulTxt = document.createElement("p");
    kabulTxt.className = "fatura-kart-kabul-metin";
    kabulTxt.textContent =
      "«Fatura kabul» tıklanınca önce İrsaliye (Mikro satırları), ardından gelen fatura kabulü otomatik gider; işlem bitince özet penceresi açılır. Mikro’daki iç evrak sırası GİB numarasının son 5 hanesi değildir — kabul sonrası burada gösterilir.";

    kabulWrap.appendChild(secLbl);
    kabulWrap.appendChild(mikroEvrOniz);
    kabulWrap.appendChild(kabulTxt);
    inner.appendChild(kabulWrap);
  }

  inner.appendChild(tutarEl);
  inner.appendChild(hint);
  inner.appendChild(aks);
  art.appendChild(inner);
  return art;
}

function pdfModalKapat() {
  pdfModal.hidden = true;
  pdfCerceve.removeAttribute("src");
  if (sonPdfUrl) {
    URL.revokeObjectURL(sonPdfUrl);
    sonPdfUrl = null;
  }
  pdfYukleniyor.hidden = false;
}

function xmlModalKapat() {
  xmlModal.hidden = true;
  kalemTbody.replaceChildren();
  kalemPanel.hidden = true;
  kalemOzet.textContent = "";
  if (xmlEbelgeKimlikOzet) xmlEbelgeKimlikOzet.textContent = "";
  irsaliyeSatir.textContent = "";
  irsaliyeSatir.hidden = true;
  if (subeSatir) {
    subeSatir.textContent = "";
    subeSatir.hidden = true;
    subeSatir.classList.remove("sube-satir-uyari");
  }
  xmlYukleniyor.hidden = false;
}

/**
 * @param {Element} parent
 * @param {string} localName
 */
function cocukBulLocal(parent, localName) {
  for (const c of parent.children) {
    if (c.localName === localName) return c;
  }
  return null;
}

/**
 * @param {Element} parent
 * @param {string} localName
 */
function cocukMetinLocal(parent, localName) {
  const el = cocukBulLocal(parent, localName);
  return el ? (el.textContent || "").trim() : "";
}

/** @param {Element} itemEl cac:Item */
function itemStokKoduBul(itemEl) {
  if (!itemEl) return "";
  const sellers = cocukBulLocal(itemEl, "SellersItemIdentification");
  const std = cocukBulLocal(itemEl, "StandardItemIdentification");
  const buyers = cocukBulLocal(itemEl, "BuyersItemIdentification");
  const s1 = sellers ? cocukMetinLocal(sellers, "ID") : "";
  const s2 = std ? cocukMetinLocal(std, "ID") : "";
  const s3 = buyers ? cocukMetinLocal(buyers, "ID") : "";
  return String(s1 || s2 || s3 || "").trim();
}

/** YYYY-MM-DD → GG.AA.YYYY */
function isoTarihTrSlash(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || "").trim());
  if (!m) return "";
  return `${m[3]}.${m[2]}.${m[1]}`;
}

/** UBL fatura kökünden IssueDate (YYYY-MM-DD) */
function ublFaturaIssueDateIso(doc) {
  const root = doc?.documentElement;
  if (!root) return "";
  const raw = cocukMetinLocal(root, "IssueDate");
  const slice = raw.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(slice)) return slice;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(raw);
  return m ? m[1] : "";
}

function ebSatirSayiyaCevir(ham) {
  const normalize = String(ham ?? "")
    .trim()
    .replace(/\s/g, "")
    .replace(",", ".");
  const n = Number(normalize);
  return Number.isFinite(n) ? n : null;
}

/**
 * UBL satırından Mikro sth_tutar için tutar — önce satır tutarı, yoksa miktar × birim fiyat.
 * @param {ReturnType<typeof ublSatirOku>} k
 */
function ebSatirTutarHesapla(k) {
  const tut = ebSatirSayiyaCevir(k.tutar);
  if (tut != null && Number.isFinite(tut) && tut > 0) return tut;
  const q = ebSatirSayiyaCevir(k.qty);
  const p = ebSatirSayiyaCevir(k.bFiyat);
  if (
    q != null &&
    p != null &&
    Number.isFinite(q) &&
    Number.isFinite(p)
  )
    return Math.round(q * p * 1e6) / 1e6;
  return null;
}

/**
 * UBL satırından Mikro sth_tutar / sth_birimfiyat hedefi.
 * LineExtensionAmount öncelikli; birim fiyat satır tutarından türetilir.
 * @param {ReturnType<typeof ublSatirOku>} k
 * @param {number} miktar
 * @returns {{ tutarHaric: number, birimFiyat: number } | null}
 */
function irsaliyeFaturaSatirDegerleri(k, miktar) {
  if (!(miktar > 0)) return null;
  const tutarHam = ebSatirTutarHesapla(k);
  if (tutarHam != null && Number.isFinite(tutarHam) && tutarHam > 0) {
    const tutarHaric = irsaliyeKurusYuvarla(tutarHam);
    const birimFiyat = Math.round((tutarHaric / miktar) * 1e6) / 1e6;
    return { tutarHaric, birimFiyat };
  }
  const bf = ebSatirSayiyaCevir(k.bFiyat);
  if (bf != null && Number.isFinite(bf) && bf > 0) {
    return {
      birimFiyat: bf,
      tutarHaric: irsaliyeKurusYuvarla(miktar * bf),
    };
  }
  return null;
}

function urundenStokKoduYedek(urun) {
  const u = String(urun || "").trim();
  if (!u) return "SATIR";
  const k = u
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9ıİğĞüÜşŞöÖçÇ_]/g, "")
    .slice(0, 35);
  return k || "URUN";
}

/** @param {Document|Element} root */
function tumInvoiceLine(root) {
  /** @type {Element[]} */
  const out = [];
  const walk = (node) => {
    for (const c of node.children) {
      if (c.localName === "InvoiceLine") out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}

/**
 * UBL InvoiceLine içindeki TaxTotal: satır KDV oranı (cbc:Percent) ve vergi tutarı.
 * @param {Element} line
 */
function ublInvoiceLineVergiOku(line) {
  /** @type {Set<string>} */
  const oranlar = new Set();
  let satirVergiTutari = "";
  let satirVergiPara = "";
  if (!line)
    return {
      kdvOranlari: [],
      satirVergiTutari,
      satirVergiPara,
    };

  const taxTotals = [];
  const taxWalk = (node) => {
    if (!node) return;
    if (node.localName === "TaxTotal") taxTotals.push(node);
    for (const c of node.children) taxWalk(c);
  };
  taxWalk(line);

  for (const tt of taxTotals) {
    const ta = cocukBulLocal(tt, "TaxAmount");
    if (ta) {
      const tx = (ta.textContent || "").trim();
      if (tx) {
        satirVergiTutari = tx;
        satirVergiPara =
          ta.getAttribute("currencyID") ||
          ta.getAttribute("currencyId") ||
          "";
      }
    }
    const walk = (node) => {
      for (const x of node.children) {
        if (x.localName === "Percent") {
          const p = (x.textContent || "").trim();
          if (p) oranlar.add(p);
        }
        walk(x);
      }
    };
    walk(tt);
  }

  return {
    kdvOranlari: [...oranlar],
    satirVergiTutari,
    satirVergiPara,
  };
}

/**
 * @param {Element} line
 */
/**
 * UBL KDV oranı listesini «%1», «%1, %10» gibi gösterir.
 * @param {string[]} oranlar
 */
function kdvOranEtiketi(oranlar) {
  if (!Array.isArray(oranlar) || oranlar.length === 0) return "—";
  const temiz = oranlar
    .map((o) => {
      const n = Number(String(o).replace(",", "."));
      if (!Number.isFinite(n)) return String(o).trim();
      return `%${n.toLocaleString("tr-TR", { maximumFractionDigits: 2 })}`;
    })
    .filter(Boolean);
  return temiz.length ? temiz.join(", ") : "—";
}

function ublSatirOku(line) {
  let qty = "";
  let birim = "";
  let tutar = "";
  let tutarPara = "";
  let urun = "";
  let stokKodu = "";
  let bFiyat = "";
  let bPara = "";
  const id = cocukMetinLocal(line, "ID");

  for (const c of line.children) {
    const ln = c.localName;
    if (ln === "InvoicedQuantity") {
      qty = (c.textContent || "").trim();
      birim =
        c.getAttribute("unitCode") ||
        c.getAttribute("unitcode") ||
        "";
    }
    if (ln === "LineExtensionAmount") {
      tutar = (c.textContent || "").trim();
      tutarPara =
        c.getAttribute("currencyID") ||
        c.getAttribute("currencyId") ||
        "";
    }
    if (ln === "Item") {
      stokKodu = itemStokKoduBul(c);
      urun =
        cocukMetinLocal(c, "Name") ||
        cocukMetinLocal(c, "Description");
    }
    if (ln === "Price") {
      const pa = cocukBulLocal(c, "PriceAmount");
      if (pa) {
        bFiyat = (pa.textContent || "").trim();
        bPara =
          pa.getAttribute("currencyID") ||
          pa.getAttribute("currencyId") ||
          "";
      }
    }
  }

  const vergi = ublInvoiceLineVergiOku(line);

  return {
    id,
    urun,
    stokKodu,
    qty,
    birim,
    bFiyat,
    bPara,
    tutar,
    tutarPara,
    kdvOranlari: vergi.kdvOranlari,
    satirVergiTutari: vergi.satirVergiTutari,
    satirVergiPara: vergi.satirVergiPara,
  };
}

/**
 * Mikro / SQL Server GUID metni — RFC varyant bitlerine bakmadan kabul (EBelge XML ile uyumlu).
 * @param {unknown} t
 */
function mikroSatirGuidNormalize(t) {
  if (t == null) return "";
  let s = String(t)
    .trim()
    .replace(/^\uFEFF/, "")
    .replace(/\s+/g, "");
  const braced =
    /^\{([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}$/i.exec(
      s,
    );
  if (braced) s = braced[1];
  const tam =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.exec(s);
  if (tam) return tam[0];
  const ic = s.match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  );
  return ic ? ic[0] : "";
}

/** @param {string} t */
function mikroSatirGuidGecerli(t) {
  return mikroSatirGuidNormalize(t).length > 0;
}

/**
 * Stok listesi özet / Mikro satırından sto_Guid — alan adı varyantları ve sıkı RFC dışı GUID’ler.
 * @param {Record<string, unknown> | null | undefined} o
 */
function stokOzetKaydindanStoGuidAl(o) {
  if (!o || typeof o !== "object") return "";
  const rec = /** @type {Record<string, unknown>} */ (o);
  const anahtarlar = [
    "sto_Guid",
    "STO_GUID",
    "sto_guid",
    "Sto_Guid",
    "stoGuid",
    "StoGuid",
    "sto_kart_guid",
    "STO_KART_GUID",
    "sto_row_guid",
  ];
  for (const k of anahtarlar) {
    const g = mikroSatirGuidNormalize(rec[k]);
    if (g) return g;
  }
  for (const key of Object.keys(rec)) {
    const lk = key.toLowerCase().replace(/\s/g, "");
    if (
      !lk.includes("guid") &&
      !lk.includes("uuid") &&
      !lk.endsWith("_uuid")
    )
      continue;
    const g = mikroSatirGuidNormalize(rec[key]);
    if (g) return g;
  }
  try {
    const raw = JSON.stringify(rec);
    const m = raw.match(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
    );
    return m ? mikroSatirGuidNormalize(m[0]) : "";
  } catch {
    return "";
  }
}

/**
 * EBelge ham XML'de DOM'un göremediği veya namespace karmaşası nedeniyle kaçan sth_guidleri belge sırasıyla çıkarır.
 * Satır indeksi ile InvoiceLine eşlemesi için çoğaltılmaz (aynı GUID iki satırda ise iki kez yer alır).
 * @param {string} xmlHam
 * @returns {string[]}
 */
function eBelgeXmlHamindenSiraliGuidler(xmlHam) {
  const s = String(xmlHam ?? "")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
  if (!s) return [];

  /** @type {string[]} */
  const out = [];

  const denemeRegexleri = [
    /<[^/:>\s]*:?sth_guid\b[^>]*>([^<]+)<\/[^>]*>/gi,
    /sth_guid\s*=\s*["']([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["']/gi,
    /(?:sth_guid|STH_GUID)\s*(?:[:=>]|=\s*")\s*["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi,
  ];

  for (const re of denemeRegexleri) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s)) !== null) {
      const g = mikroSatirGuidNormalize(m[1]);
      if (g) out.push(g);
    }
    if (out.length > 0) return out;
  }

  return [];
}

/**
 * InvoiceLine içinde Mikro sth_Guid — EBelgeXML’de sık: özel öğe/öznitelik veya cbc:UUID.
 * @param {Element} line
 */
function ublSatirMikroGuidBul(line) {
  if (!line) return "";
  const norm = (x) => mikroSatirGuidNormalize(x);

  /** @param {Element} el */
  function ogeGuidOku(el) {
    const ln = (el.localName || "").toLowerCase();
    const tc = norm(el.textContent || "");
    const sth =
      (ln.includes("sth") && ln.includes("guid")) ||
      ln.includes("stokhareket") ||
      ln.includes("stok_hareket");
    const uuidEtiket = ln === "uuid";
    const genelGuid =
      ln.includes("guid") &&
      !ln.includes("scheme") &&
      !ln.includes("classification");
    if (sth || uuidEtiket || genelGuid) {
      if (tc) return tc;
    }
    return "";
  }

  /** @param {Element} node */
  function walkOncelik(node, sadeceSth) {
    if (node.nodeType !== 1) return "";
    const ln = (node.localName || "").toLowerCase();
    const sthAd =
      (ln.includes("sth") && ln.includes("guid")) ||
      ln.includes("stokhareket") ||
      ln.includes("stok_hareket");
    if (!sadeceSth || sthAd) {
      const d = ogeGuidOku(node);
      if (d) return d;
    }
    if (node.attributes && (!sadeceSth || sthAd)) {
      for (const a of node.attributes) {
        const an = (a.localName || "").toLowerCase();
        if (
          an.includes("sth_guid") ||
          an.includes("stkguid") ||
          (an.includes("guid") && !an.includes("scheme"))
        ) {
          const v = norm(a.value);
          if (v) return v;
        }
      }
    }
    for (const c of node.children) {
      const f = walkOncelik(c, sadeceSth);
      if (f) return f;
    }
    return "";
  }

  /** @param {Element} node */
  function walkGenel(node) {
    if (node.nodeType !== 1) return "";
    const d = ogeGuidOku(node);
    if (d) return d;
    if (node.attributes) {
      for (const a of node.attributes) {
        const an = (a.localName || "").toLowerCase();
        if (an.includes("guid") && !an.includes("scheme")) {
          const v = norm(a.value);
          if (v) return v;
        }
      }
    }
    for (const c of node.children) {
      const f = walkGenel(c);
      if (f) return f;
    }
    return "";
  }

  let ser = "";
  try {
    ser =
      typeof XMLSerializer !== "undefined"
        ? new XMLSerializer().serializeToString(line)
        : "";
  } catch {
    ser = "";
  }
  if (ser) {
    const attrKal =
      /(?:sth[\s_-]*guid|STH_GUID|StokHareketGuid)\s*=\s*["']([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["']/gi;
    let mx;
    while ((mx = attrKal.exec(ser)) !== null) {
      const g = norm(mx[1]);
      if (g) return g;
    }
  }

  const sthOnce = walkOncelik(line, true);
  if (sthOnce) return sthOnce;

  const genelAgac = walkGenel(line);
  if (genelAgac) return genelAgac;

  const raw = (line.textContent || "").replace(/\s+/g, " ");
  const tum = raw.match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
  );
  if (tum) {
    for (const cand of tum) {
      const g = norm(cand);
      if (g) return g;
    }
  }
  return "";
}

/**
 * UBL Invoice kökünde doğrudan çocuk cbc:UUID (belge düzeyi).
 * @param {Document} doc
 */
function ublBelgeUuidBul(doc) {
  const root = doc.documentElement;
  if (!root) return "";
  /** @type {Element | null} */
  let invoice = null;
  /** @param {Element} el */
  function bulInvoice(el) {
    if ((el.localName || "").toLowerCase() === "invoice") {
      invoice = el;
      return;
    }
    for (const c of el.children) {
      bulInvoice(c);
      if (invoice) return;
    }
  }
  bulInvoice(root);
  if (!invoice) return "";
  for (const c of invoice.children) {
    if ((c.localName || "").toLowerCase() === "uuid") {
      const g = mikroSatirGuidNormalize(c.textContent || "");
      if (g) return g;
    }
  }
  return "";
}

/**
 * InvoiceLine içinde doğrudan çocuk cbc:UUID.
 * @param {Element} line
 */
function ublInvoiceLineUuidBul(line) {
  if (!line) return "";
  for (const c of line.children) {
    if ((c.localName || "").toLowerCase() === "uuid") {
      const g = mikroSatirGuidNormalize(c.textContent || "");
      if (g) return g;
    }
  }
  return "";
}

/**
 * Kalemler tablosu — satır bazlı EBelge / XML kimlikleri (tekilleştirilmiş).
 * @param {Element} line
 * @param {number} index
 * @param {string[]} hamSiraliGuids
 */
function ublSatirEbXmlKimlikHucresi(line, index, hamSiraliGuids) {
  /** @type {string[]} */
  const satirlar = [];
  /** @type {Set<string>} */
  const seen = new Set();
  const ekle = (etiket, hamle) => {
    const v = mikroSatirGuidNormalize(hamle);
    if (!v || seen.has(v)) return;
    seen.add(v);
    satirlar.push(`${etiket}: ${v}`);
  };
  ekle("Satır UUID", ublInvoiceLineUuidBul(line));
  ekle("Uzantı / Mikro", ublSatirMikroGuidBul(line));
  ekle("Ham sth_guid sırası", hamSiraliGuids[index] || "");
  return satirlar.length > 0 ? satirlar.join("\n") : "—";
}

function stokKoduNormalizeEslestir(s) {
  return String(s || "").trim().toLocaleUpperCase("tr-TR");
}

/**
 * Sayısal stok kodlarında baştaki sıfır farkı (0050 ↔ 50).
 * @param {string} s
 * @returns {Set<string>}
 */
function stokKoduEslestirmeVaryantlari(s) {
  const base = stokKoduNormalizeEslestir(s);
  /** @type {Set<string>} */
  const v = new Set();
  if (!base) return v;
  v.add(base);
  if (/^\d+$/.test(base)) {
    const sifirsiz = base.replace(/^0+/, "") || "0";
    v.add(sifirsiz);
    for (const uz of [4, 5, 6, 8]) {
      if (sifirsiz.length < uz) v.add(sifirsiz.padStart(uz, "0"));
    }
  }
  return v;
}

/** TAHTA PALET (010101) / SUNTA (010102) — StokKaydetV2 ile yeni kart açılmaz */
const STOK_KART_ACMA_ENGELLI_KOD_SET = (() => {
  /** @type {Set<string>} */
  const s = new Set();
  for (const ham of ["010101", "010102"]) {
    for (const v of stokKoduEslestirmeVaryantlari(ham)) s.add(v);
  }
  return s;
})();

function stokKartAcmaEngelliMi(stoKod) {
  for (const v of stokKoduEslestirmeVaryantlari(String(stoKod ?? ""))) {
    if (STOK_KART_ACMA_ENGELLI_KOD_SET.has(v)) return true;
  }
  return false;
}

function stokKartAcmaEngelMesaji(stoKod) {
  const kod = stokKoduNormalizeEslestir(stoKod);
  const kodVars = stokKoduEslestirmeVaryantlari(kod);
  const set101 = stokKoduEslestirmeVaryantlari("010101");
  for (const v of kodVars) {
    if (set101.has(v)) {
      return `«${kod || "010101"}» TAHTA PALET — StokKaydetV2 ile yeni kart açılmaz.`;
    }
  }
  return `«${kod || "010102"}» SUNTA — StokKaydetV2 ile yeni kart açılmaz.`;
}

/**
 * Ürün adı eşleştirme için normalize: küçük harf (tr) + Türkçe karakterleri
 * ASCII'ye indirge (ı→i, ş→s …) + harf/rakam dışı her şeyi sil.
 * Not: tr-TR küçültmede «I» → «ı» olduğundan (örn. «TERAZI» → «terazı»),
 * desen «terazi» ile eşleşebilmesi için ı/i birleştirilir.
 */
function stokIsimNormalizeEslestir(s) {
  return String(s ?? "")
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .replace(/ş/g, "s")
    .replace(/ç/g, "c")
    .replace(/ğ/g, "g")
    .replace(/ö/g, "o")
    .replace(/ü/g, "u")
    .replace(/[^a-z0-9]+/g, "");
}

/** Ürün ADINDA geçtiğinde yeni stok kartı açılmayacak desenler (örn. «kasa rulosu», «terazi etiketi»). */
const STOK_KART_ACMA_ENGELLI_ISIM_DESENLERI = ["kasa rulosu", "terazi etiketi"]
  .map((d) => stokIsimNormalizeEslestir(d))
  .filter(Boolean);

function stokKartAcmaIsimEngelliMi(stoIsim) {
  const n = stokIsimNormalizeEslestir(stoIsim);
  if (!n) return false;
  return STOK_KART_ACMA_ENGELLI_ISIM_DESENLERI.some((d) => d && n.includes(d));
}

function stokKartAcmaIsimEngelMesaji(stoIsim) {
  const ad = String(stoIsim ?? "").trim();
  return `«${ad || "Kasa rulosu"}» kart açmaya kapalı bir kalem — StokKaydetV2 ile yeni kart açılmaz.`;
}

/**
 * Ön kontrol muaf setine stok kodu varyantlarını ekler (0133 / 000133 vb.).
 * @param {Set<string>} hedef
 * @param {...unknown} hamlar
 */
function stokOnKontrolMuafKodaEkle(hedef, ...hamlar) {
  for (const ham of hamlar) {
    const t = String(ham ?? "").trim();
    if (!t || t === "—") continue;
    for (const v of stokKoduEslestirmeVaryantlari(t)) {
      if (v) hedef.add(v);
    }
  }
}

/**
 * Kart açılmayan kalemlerin irsaliye stok kodları (ön kontrol muaf).
 * @param {string} [uid]
 * @param {{ urun?: string, stokKodu?: string }[]} [ozeti]
 * @returns {string[]}
 */
function stokOnKontrolMuafKodlariTopla(uid, ozeti) {
  /** @type {Set<string>} */
  const set = new Set();
  if (Array.isArray(ozeti)) {
    for (const r of ozeti) {
      const urun = String(r?.urun ?? "").trim();
      const kod = String(r?.stokKodu ?? "").trim();
      if (stokKartAcmaIsimEngelliMi(urun) || stokKartAcmaEngelliMi(kod)) {
        stokOnKontrolMuafKodaEkle(set, kod);
      }
    }
  }
  const g = String(uid || "").trim();
  const kalemler = g ? asistanKalemCache.get(g) : null;
  if (Array.isArray(kalemler)) {
    for (const k of kalemler) {
      if (!stokKartAcmaIsimEngelliMi(k?.urun)) continue;
      const xmlStok =
        String(k?.stokKodu || "").trim() ||
        urundenStokKoduYedek(k?.urun);
      stokOnKontrolMuafKodaEkle(set, xmlStok, k?.stokKodu);
    }
  }
  return [...set];
}

/**
 * @param {string} aHam
 * @param {string} bHam
 */
function stokKodlariEslesiyor(aHam, bHam) {
  const A = stokKoduEslestirmeVaryantlari(aHam);
  const B = stokKoduEslestirmeVaryantlari(bHam);
  if (!A.size || !B.size) return false;
  for (const x of A) {
    if (B.has(x)) return true;
  }
  return false;
}

/** @param {string} s */
function ebBarkodGibiMi(s) {
  const t = String(s ?? "").trim();
  return /^\d{8,14}$/.test(t);
}

/** Barkod → sto_kod (StokListesi tamponu). */
/** @type {Map<string, StokListeOzetiGirdi> | null} */
let stokListeOzetiBarkodHarita = null;

/**
 * @param {string} barkodHam
 */
function stokBarkoddanMikroKod(barkodHam) {
  const hit = tamponStokKartiniBul(barkodHam);
  return hit ? String(hit.sto_kod ?? "").trim() : "";
}

/**
 * Tamponda sto_kod veya barkod. Sayısal kodda baştaki sıfır farkını da dener.
 * @param {string} stokHam
 * @returns {StokListeOzetiGirdi | null}
 */
function tamponStokKartiniBul(stokHam) {
  const ham = String(stokHam ?? "").trim();
  if (!ham) return null;
  for (const v of stokKoduEslestirmeVaryantlari(ham)) {
    const byKod = stokListeOzetiHarita?.get(v);
    if (byKod?.sto_kod) return byKod;
    const byBar = stokListeOzetiBarkodHarita?.get(v);
    if (byBar?.sto_kod) return byBar;
  }
  return null;
}

/**
 * Mikro stok tamponunda (StokListesi önbelleği) sto_kod kaydı var mı?
 * @param {string} stoKodCanon
 */
function mikroStokKartiMevcutMu(stoKodCanon) {
  return !!tamponStokKartiniBul(stoKodCanon)?.sto_kod;
}

/**
 * Fatura satırındaki kod/barkod tamponda (sto_kod veya bar_kodu) var mı?
 * @param {string} stokHam
 */
function faturaStokKoduTampondaMi(stokHam) {
  return !!tamponStokKartiniBul(stokHam)?.sto_kod;
}

/**
 * Canlı bulunan özeti bellek tamponuna yazar (sto_kod + barkod haritası).
 * @param {Record<string, unknown>} ozet
 */
function stokOzetiniTamponaEkle(ozet) {
  if (!ozet || typeof ozet !== "object") return;
  const sto_kod = String(ozet.sto_kod ?? "").trim();
  if (!sto_kod) return;
  const key = stokKoduNormalizeEslestir(sto_kod);
  if (!key) return;

  const barKodu = String(
    /** @type {{ bar_kodu?: string }} */ (ozet).bar_kodu ?? "",
  ).trim();
  /** @type {StokListeOzetiGirdi} */
  const entry = {
    sto_kod,
    sto_Guid: stokOzetKaydindanStoGuidAl(
      /** @type {Record<string, unknown>} */ (ozet),
    ),
    sto_isim: String(ozet.sto_isim ?? "").trim(),
    sto_kisa_ismi: String(ozet.sto_kisa_ismi ?? "").trim(),
    sto_birim1_ad: String(ozet.sto_birim1_ad ?? "").trim(),
    ...(barKodu ? { bar_kodu: barKodu } : {}),
    sto_perakende_vergi:
      ozet.sto_perakende_vergi != null &&
      Number.isFinite(Number(ozet.sto_perakende_vergi))
        ? Number(ozet.sto_perakende_vergi)
        : null,
    sto_toptan_vergi:
      ozet.sto_toptan_vergi != null &&
      Number.isFinite(Number(ozet.sto_toptan_vergi))
        ? Number(ozet.sto_toptan_vergi)
        : null,
    sto_standartmaliyet:
      ozet.sto_standartmaliyet != null &&
      Number.isFinite(Number(ozet.sto_standartmaliyet))
        ? Number(ozet.sto_standartmaliyet)
        : null,
    sto_pasif_fl:
      typeof ozet.sto_pasif_fl === "boolean" ? ozet.sto_pasif_fl : null,
  };

  if (!stokListeOzetiHarita) stokListeOzetiHarita = new Map();
  if (!stokListeOzetiBarkodHarita) stokListeOzetiBarkodHarita = new Map();
  if (!stokListeOzetiIsimTamMap) stokListeOzetiIsimTamMap = new Map();
  if (!stokListeOzetiTumSatirlar) stokListeOzetiTumSatirlar = [];

  stokListeOzetiHarita.set(key, entry);
  if (barKodu) {
    const bk = stokKoduNormalizeEslestir(barKodu);
    if (bk) stokListeOzetiBarkodHarita.set(bk, entry);
  }
  const nk = urunIsmiNormalizeEslestir(entry.sto_isim);
  if (nk && !stokListeOzetiIsimTamMap.has(nk)) {
    stokListeOzetiIsimTamMap.set(nk, entry);
  }
  const idx = stokListeOzetiTumSatirlar.findIndex(
    (e) => stokKoduNormalizeEslestir(e.sto_kod) === key,
  );
  if (idx >= 0) stokListeOzetiTumSatirlar[idx] = entry;
  else stokListeOzetiTumSatirlar.push(entry);
}

/**
 * Tamponda yoksa Mikro/MariaDB’den sto_kod veya barkod ile canlı ara.
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: number }} auth
 * @param {string} kodVeyaBarkod
 * @returns {Promise<StokListeOzetiGirdi | null>}
 */
async function mikroStokCanliAraVeTamponaYaz(auth, kodVeyaBarkod) {
  const kod = String(kodVeyaBarkod ?? "").trim();
  if (!kod || !auth?.kullaniciKodu) return null;
  if (faturaStokKoduTampondaMi(kod)) {
    return tamponStokKartiniBul(kod);
  }
  try {
    const r = await fetch(stokKodAraApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: auth.kullaniciKodu,
        sifre: auth.sifre,
        calismaYili: auth.calismaYili,
        kod,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!j?.basarili || !j?.bulundu || !j?.ozet) return null;
    stokOzetiniTamponaEkle(/** @type {Record<string, unknown>} */ (j.ozet));
    console.log(
      `[ivmegida][stok-ara] «${kod}» bulundu → sto_kod=«${j.ozet.sto_kod}» (kaynak=${j.kaynak || "?"})`,
    );
    return /** @type {StokListeOzetiGirdi} */ ({
      sto_kod: String(j.ozet.sto_kod ?? "").trim(),
      sto_Guid: stokOzetKaydindanStoGuidAl(
        /** @type {Record<string, unknown>} */ (j.ozet),
      ),
      sto_isim: String(j.ozet.sto_isim ?? "").trim(),
      sto_kisa_ismi: String(j.ozet.sto_kisa_ismi ?? "").trim(),
      sto_birim1_ad: String(j.ozet.sto_birim1_ad ?? "").trim(),
      ...(String(j.ozet.bar_kodu ?? "").trim()
        ? { bar_kodu: String(j.ozet.bar_kodu).trim() }
        : {}),
    });
  } catch (e) {
    console.warn("[ivmegida][stok-ara] istek hatası:", e?.message || e);
    return null;
  }
}

/**
 * Tamponda ürün adı birebir uyan kartlar (en fazla 8).
 * @param {string} urun
 * @returns {StokListeOzetiGirdi[]}
 */
function stokTamponIsimAdaylari(urun) {
  const n = urunIsmiNormalizeEslestir(urun);
  if (!n || n.length < 3 || !stokListeOzetiTumSatirlar?.length) return [];
  /** @type {StokListeOzetiGirdi[]} */
  const out = [];
  const seen = new Set();
  for (const e of stokListeOzetiTumSatirlar) {
    const ad = urunIsmiNormalizeEslestir(e.sto_isim);
    const kisa = urunIsmiNormalizeEslestir(e.sto_kisa_ismi);
    if (ad !== n && kisa !== n) continue;
    const kod = String(e.sto_kod ?? "").trim();
    if (!kod || seen.has(stokKoduNormalizeEslestir(kod))) continue;
    seen.add(stokKoduNormalizeEslestir(kod));
    out.push(e);
    if (out.length >= 8) break;
  }
  return out;
}

/**
 * Kod bulunamadığında aynı adlı mevcut kartlar. Önce tampon, yoksa Mikro.
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: number }} auth
 * @param {string} urun
 * @returns {Promise<StokListeOzetiGirdi[]>}
 */
async function mikroStokIsimAdaylariGetir(auth, urun) {
  const yerel = stokTamponIsimAdaylari(urun);
  if (yerel.length || !auth?.kullaniciKodu) return yerel;
  const ad = String(urun ?? "").replace(/\s+/g, " ").trim();
  if (ad.length < 3) return [];
  try {
    const r = await fetch(stokKodAraApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: auth.kullaniciKodu,
        sifre: auth.sifre,
        calismaYili: auth.calismaYili,
        yalnizIsim: true,
        urunAdi: ad,
      }),
    });
    const j = await r.json().catch(() => ({}));
    const ham = Array.isArray(j?.adaylar) ? j.adaylar : [];
    /** @type {StokListeOzetiGirdi[]} */
    const out = [];
    for (const row of ham) {
      const o = /** @type {Record<string, unknown>} */ (row);
      const sto_kod = String(o.sto_kod ?? "").trim();
      if (!sto_kod) continue;
      out.push({
        sto_kod,
        sto_Guid: stokOzetKaydindanStoGuidAl(o),
        sto_isim: String(o.sto_isim ?? "").trim(),
        sto_kisa_ismi: String(o.sto_kisa_ismi ?? "").trim(),
        sto_birim1_ad: String(o.sto_birim1_ad ?? "").trim(),
        ...(String(o.bar_kodu ?? "").trim()
          ? { bar_kodu: String(o.bar_kodu).trim() }
          : {}),
      });
    }
    return out;
  } catch (e) {
    console.warn("[ivmegida][stok-isim] istek hatası:", e?.message || e);
    return [];
  }
}

/**
 * İrsaliye satırında StokKaydet gerekli mi? (UBL kodu öncelikli; isim eşlemesi yanıltmasın)
 * @param {ReturnType<typeof ublSatirOku>} k
 * @param {string} canonStok
 * @param {string} xmlStok
 */
function irsaliyeSatirStokKartiGerekliMi(k, canonStok, xmlStok) {
  const xml = String(xmlStok ?? "").trim();
  const canon = String(canonStok ?? "").trim();
  const xmlFromUbl = String(k?.stokKodu ?? "").trim();
  const acikUblKodu = Boolean(xmlFromUbl) || ebBarkodGibiMi(xml);

  /** @type {string[]} */
  const adaylar = [];
  if (xml) adaylar.push(xml);
  if (canon && canon !== xml) adaylar.push(canon);

  for (const kod of adaylar) {
    if (!kod || stokKartAcmaEngelliMi(kod)) continue;
    if (!faturaStokKoduTampondaMi(kod)) {
      return { gerekli: true, sto_kod: kod };
    }
  }

  if (
    acikUblKodu &&
    xml &&
    !stokKartAcmaEngelliMi(xml) &&
    !faturaStokKoduTampondaMi(xml)
  ) {
    return { gerekli: true, sto_kod: xml };
  }

  return { gerekli: false, sto_kod: xml || canon };
}

/**
 * Fatura/Sql stok kodu eşlemesi (barkod → Mikro sto_kod dahil).
 * @param {string} stokAra
 * @param {string} sqlKod
 */
function sqlStokKoduEslesir(stokAra, sqlKod) {
  if (stokKodlariEslesiyor(stokAra, sqlKod)) return true;
  if (ebBarkodGibiMi(stokAra)) {
    const mk = stokBarkoddanMikroKod(stokAra);
    if (mk && stokKodlariEslesiyor(mk, sqlKod)) return true;
  }
  if (ebBarkodGibiMi(sqlKod)) {
    const mk = stokBarkoddanMikroKod(sqlKod);
    if (mk && stokKodlariEslesiyor(stokAra, mk)) return true;
  }
  return false;
}

/** Fatura ürün adı / Mikro sto_isim karşılaştırması için */
function urunIsmiNormalizeEslestir(s) {
  return String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleUpperCase("tr-TR");
}

/**
 * Mikro SqlVeri ile gelen STOK_HAREKETLERI satırlarını XML InvoiceLine sırasına bağlar.
 * Önce stok kodu; stok kodu olmayan satırlar sırayla (sth_satirno) doldurulur.
 * Açık stok/barkod irsaliyede yoksa pozisyonel GUID atanmaz (yanlış kalem güncellenmesin).
 * Aynı stok birden fazla irsaliyede / satırda ise önce miktar (sth_miktar ↔ fatura qty) ile eşlenir.
 * @param {Element[]} xmlSatirElListesi
 * @param {Record<string, unknown>[]} mikroListeHam
 * @param {string[] | null} [canonStoklar] — fatura satırı Mikro sto_kod (varsa XML yerine)
 * @returns {{ guid: string }[]}
 */
function mikroIrsaliyeSatirListesiOlustur(mikroListeHam) {
  /** @type {{ guid: string, satirno: number, stok: string, miktar: number }[]} */
  const mikro = [];
  const ham = Array.isArray(mikroListeHam) ? mikroListeHam : [];
  for (let idx = 0; idx < ham.length; idx++) {
    const row = ham[idx];
    const guid = mikroSatirGuidNormalize(
      row.sth_Guid ?? row.STH_GUID ?? row.Stok_hareket_guid ?? "",
    );
    if (!guid) continue;
    const satirnoRaw = row.sth_satirno ?? row.STH_SATIRNO;
    const satirno = Number(satirnoRaw);
    const stok = stokKoduNormalizeEslestir(
      row.sth_stok_kod ?? row.STH_STOK_KOD ?? "",
    );
    const miktarHam = Number(row.sth_miktar ?? row.STH_MIKTAR);
    mikro.push({
      guid,
      satirno: Number.isFinite(satirno) ? satirno : idx,
      stok,
      miktar: Number.isFinite(miktarHam) ? miktarHam : 0,
    });
  }
  mikro.sort((a, b) => a.satirno - b.satirno);
  if (mikro.length === 0) {
    throw new Error(
      "Mikro satır listesinde geçerli sth_Guid yok (yanıt alan adları veya sorgu sonucu boş olabilir).",
    );
  }
  return mikro;
}

/**
 * @param {Element[]} xmlSatirElListesi
 * @param {string[] | null} [canonStoklar]
 * @returns {{ stok: string, miktar: number, satirId: string }[]}
 */
function ublIrsaliyeSatirMetaOlustur(xmlSatirElListesi, canonStoklar) {
  return xmlSatirElListesi.map((el, xi) => {
    const canonHam = Array.isArray(canonStoklar)
      ? String(canonStoklar[xi] ?? "").trim()
      : "";
    if (canonHam) {
      const k = ublSatirOku(el);
      const miktarF = ebSatirSayiyaCevir(k.qty);
      const miktar =
        miktarF != null && Number.isFinite(miktarF) ? miktarF : 0;
      return {
        stok: stokKoduNormalizeEslestir(canonHam),
        miktar,
        satirId: String(k.id ?? "").trim(),
      };
    }
    const k = ublSatirOku(el);
    const stok = stokKoduNormalizeEslestir(
      String(k.stokKodu || "").trim() || urundenStokKoduYedek(k.urun),
    );
    const miktarF = ebSatirSayiyaCevir(k.qty);
    const miktar =
      miktarF != null && Number.isFinite(miktarF) ? miktarF : 0;
    return { stok, miktar, satirId: String(k.id ?? "").trim() };
  });
}

/**
 * @param {number} faturaMiktar
 * @param {number} mikroMiktar
 */
function irsaliyeMiktarEslesir(faturaMiktar, mikroMiktar) {
  if (!(faturaMiktar > 0)) return false;
  if (!Number.isFinite(mikroMiktar) || mikroMiktar <= 0) return false;
  return Math.abs(mikroMiktar - faturaMiktar) < IRSALIYE_MIKTAR_TOLERANS;
}

/**
 * Fatura satırlarını Mikro hareket listesine bağlar (stok + miktar öncelikli).
 * @param {{ stok: string, miktar: number }[]} xmlMeta
 * @param {{ guid: string, satirno: number, stok: string, miktar: number }[]} mikro
 * @param {Set<number>} kullanilanMikro
 * @returns {number[]}
 */
function mikroXmlSatirGuidEslestirIndisleri(xmlMeta, mikro, kullanilanMikro) {
  /** @type {number[]} */
  const xmldenMikroya = new Array(xmlMeta.length).fill(-1);

  for (let xi = 0; xi < xmlMeta.length; xi++) {
    const want = xmlMeta[xi].stok;
    const miktar = xmlMeta[xi].miktar;
    if (!want || !(miktar > 0)) continue;
    for (let mi = 0; mi < mikro.length; mi++) {
      if (kullanilanMikro.has(mi)) continue;
      if (!sqlStokKoduEslesir(want, mikro[mi].stok)) continue;
      if (!irsaliyeMiktarEslesir(miktar, mikro[mi].miktar)) continue;
      xmldenMikroya[xi] = mi;
      kullanilanMikro.add(mi);
      break;
    }
  }

  for (let xi = 0; xi < xmlMeta.length; xi++) {
    if (xmldenMikroya[xi] >= 0) continue;
    const want = xmlMeta[xi].stok;
    if (!want) continue;
    /** @type {number[]} */
    const adaylar = [];
    for (let mi = 0; mi < mikro.length; mi++) {
      if (kullanilanMikro.has(mi)) continue;
      if (sqlStokKoduEslesir(want, mikro[mi].stok)) adaylar.push(mi);
    }
    if (adaylar.length !== 1) continue;
    const tek = adaylar[0];
    const miktar = xmlMeta[xi].miktar;
    if (
      miktar > 0 &&
      mikro[tek].miktar > 0 &&
      !irsaliyeMiktarEslesir(miktar, mikro[tek].miktar)
    ) {
      continue;
    }
    xmldenMikroya[xi] = tek;
    kullanilanMikro.add(tek);
  }

  let nextMi = 0;
  for (let xi = 0; xi < xmlMeta.length; xi++) {
    if (xmldenMikroya[xi] >= 0) continue;
    const want = xmlMeta[xi].stok;
    if (want) continue;
    while (nextMi < mikro.length && kullanilanMikro.has(nextMi)) nextMi++;
    if (nextMi >= mikro.length) break;
    xmldenMikroya[xi] = nextMi;
    kullanilanMikro.add(nextMi);
    nextMi++;
  }

  return xmldenMikroya;
}

function mikroXmlIrsaliyeSatirlariEslestir(
  xmlSatirElListesi,
  mikroListeHam,
  canonStoklar,
) {
  const mikro = mikroIrsaliyeSatirListesiOlustur(mikroListeHam);
  const xmlMeta = ublIrsaliyeSatirMetaOlustur(
    xmlSatirElListesi,
    canonStoklar ?? null,
  );
  const kullanilanMikro = new Set();
  const xmldenMikroya = mikroXmlSatirGuidEslestirIndisleri(
    xmlMeta,
    mikro,
    kullanilanMikro,
  );

  return xmlMeta.map((_, xi) => ({
    guid: xmldenMikroya[xi] >= 0 ? mikro[xmldenMikroya[xi]].guid : "",
  }));
}

/**
 * Birden fazla irsaliyede Sql satırlarını evrak bazında gruplayıp XML satırlarını eşler.
 * Her evrak için yalnızca o belgedeki hareketlerle stok+miktar eşlemesi yapılır (swap önlenir).
 * @param {Element[]} xmlSatirElListesi
 * @param {Record<string, unknown>[]} mikroListeHam
 * @param {string[]} irsaliyeListe
 * @param {string[] | null} [canonStoklar]
 * @returns {{ guid: string }[]}
 */
function mikroXmlCokluIrsaliyeEslestir(
  xmlSatirElListesi,
  mikroListeHam,
  irsaliyeListe,
  canonStoklar,
) {
  const rows = Array.isArray(mikroListeHam) ? mikroListeHam : [];
  const liste = Array.isArray(irsaliyeListe) ? irsaliyeListe : [];
  if (liste.length <= 1) {
    return mikroXmlIrsaliyeSatirlariEslestir(
      xmlSatirElListesi,
      rows,
      canonStoklar ?? null,
    );
  }

  const evrakMap = mikroIrsaliyeEvrakMapOlustur(liste, rows);
  const xmlMeta = ublIrsaliyeSatirMetaOlustur(
    xmlSatirElListesi,
    canonStoklar ?? null,
  );
  /** @type {{ guid: string }[]} */
  const out = xmlSatirElListesi.map(() => ({ guid: "" }));
  const kullanilanGuid = new Set();

  for (const ticari of liste) {
    const tic = String(ticari ?? "").trim();
    if (!tic) continue;
    const rec = evrakMap[tic];
    if (!rec) continue;
    const seri = String(rec.sth_evrakno_seri ?? "").trim();
    const sira = Number(rec.sth_evrakno_sira);
    if (!seri || !Number.isFinite(sira)) continue;
    const evKey = `${seri.toUpperCase()}|${Math.trunc(sira)}`;
    const slice = rows.filter(
      (row) =>
        mikroSqlSatirEvrakAnahtari(
          /** @type {Record<string, unknown>} */(row),
        ) === evKey,
    );
    if (!slice.length) continue;

    let mikro;
    try {
      mikro = mikroIrsaliyeSatirListesiOlustur(slice);
    } catch {
      continue;
    }

    const kullanilanMi = new Set();

    for (let xi = 0; xi < xmlMeta.length; xi++) {
      if (out[xi].guid) continue;
      const want = xmlMeta[xi].stok;
      const miktar = xmlMeta[xi].miktar;
      if (!want) continue;

      /** @type {number[]} */
      const adayMi = [];
      for (let mi = 0; mi < mikro.length; mi++) {
        if (kullanilanMi.has(mi) || kullanilanGuid.has(mikro[mi].guid)) continue;
        if (!sqlStokKoduEslesir(want, mikro[mi].stok)) continue;
        adayMi.push(mi);
      }
      if (!adayMi.length) continue;

      let pickMi = -1;
      if (miktar > 0) {
        for (const mi of adayMi) {
          if (irsaliyeMiktarEslesir(miktar, mikro[mi].miktar)) {
            pickMi = mi;
            break;
          }
        }
      } else if (adayMi.length === 1) {
        pickMi = adayMi[0];
      }

      if (pickMi < 0) continue;
      const g = mikro[pickMi].guid;
      out[xi] = { guid: g };
      kullanilanMi.add(pickMi);
      kullanilanGuid.add(g);
    }
  }

  /** @type {number[]} */
  const kalanIndices = [];
  for (let i = 0; i < out.length; i++) {
    if (!out[i].guid) kalanIndices.push(i);
  }

  if (kalanIndices.length > 0) {
    const kalanRows = rows.filter((row) => {
      const g = mikroSatirGuidNormalize(
        row.sth_Guid ?? row.STH_GUID ?? row.Stok_hareket_guid ?? "",
      );
      return g && !kullanilanGuid.has(g);
    });
    if (kalanRows.length > 0) {
      try {
        const kalanEl = kalanIndices.map((i) => xmlSatirElListesi[i]);
        const kalanCanon = Array.isArray(canonStoklar)
          ? kalanIndices.map((i) => String(canonStoklar[i] ?? ""))
          : null;
        const plan = mikroXmlIrsaliyeSatirlariEslestir(
          kalanEl,
          kalanRows,
          kalanCanon,
        );
        for (let j = 0; j < plan.length; j++) {
          const g = mikroSatirGuidNormalize(plan[j].guid ?? "");
          if (!g || kullanilanGuid.has(g)) continue;
          out[kalanIndices[j]] = { guid: g };
          kullanilanGuid.add(g);
        }
      } catch {
        /* kalan satırlar boşluk doldurma ile */
      }
    }
  }

  if (!out.some((o) => o.guid)) {
    return mikroXmlIrsaliyeSatirlariEslestir(
      xmlSatirElListesi,
      rows,
      canonStoklar ?? null,
    );
  }

  return out;
}

/** @typedef {{ sto_kod: string, sto_Guid: string, sto_isim: string, sto_kisa_ismi?: string, sto_birim1_ad?: string, bar_kodu?: string, sto_perakende_vergi?: number | null, sto_toptan_vergi?: number | null, sto_standartmaliyet?: number | null, sto_pasif_fl?: boolean | null }} StokListeOzetiGirdi */

/** @type {Map<string, StokListeOzetiGirdi> | null} */
let stokListeOzetiHarita = null;
/** Normalize sto_isim → kayıt */
/** @type {Map<string, StokListeOzetiGirdi> | null} */
let stokListeOzetiIsimTamMap = null;
/** Ürün adına göre içerme araması için tüm satırlar */
/** @type {StokListeOzetiGirdi[] | null} */
let stokListeOzetiTumSatirlar = null;
/** kullaniciKodu|calismaYili — kullanıcı/yıl değişince tampon sıfırlanır */
let stokListeOzetiTamponAnahtar = "";
/** @type {Promise<Map<string, StokListeOzetiGirdi>> | null} */
let stokListeOzetiYuklemesiPromise = null;

function stokListeOzetiTamponunuSifirla() {
  stokListeOzetiHarita = null;
  stokListeOzetiIsimTamMap = null;
  stokListeOzetiBarkodHarita = null;
  stokListeOzetiTumSatirlar = null;
  stokListeOzetiTamponAnahtar = "";
  stokListeOzetiYuklemesiPromise = null;
}

/**
 * İki tampon anlığında kart alanlarını karşılaştırır (localStorage zinciri için).
 * @param {{ zaman?: string, kayitlar?: Record<string, object> } | null} onceki
 * @param {{ zaman?: string, kayitSayisi?: number, kayitlar?: Record<string, object> } | null} simdiki
 */
function stokSnapshotKarsilastir(onceki, simdiki) {
  if (!simdiki?.kayitlar) return null;
  if (!onceki?.kayitlar) {
    return {
      ilkAnlik: true,
      simdikiZaman: simdiki.zaman ?? null,
      kayitSayisi:
        simdiki.kayitSayisi ?? Object.keys(simdiki.kayitlar).length,
    };
  }
  const a = onceki.kayitlar;
  const b = simdiki.kayitlar;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  /** @type {object[]} */
  const ornekler = [];
  let degisenKart = 0;

  const eq = (x, y) => {
    if (x === y) return true;
    if (x == null && y == null) return true;
    if (typeof x === "number" && typeof y === "number")
      return Math.abs(x - y) < 1e-9;
    return String(x) === String(y);
  };

  for (const k of keys) {
    const ra = a[k];
    const rb = b[k];
    if (!ra && rb) {
      if (ornekler.length < ASISTAN_STOK_DEGISIKLIK_ORNEK_MAX)
        ornekler.push({ sto_kod: k, tur: "yeni_kart", simdiki: rb });
      continue;
    }
    if (ra && !rb) {
      if (ornekler.length < ASISTAN_STOK_DEGISIKLIK_ORNEK_MAX)
        ornekler.push({
          sto_kod: k,
          tur: "onceki_tamponda_vardi_simdi_yok",
          onceki: ra,
        });
      continue;
    }
    if (!ra || !rb) continue;

    /** @type {{ alan: string, once: unknown, sonra: unknown }[]} */
    const alanlar = [];
    if (!eq(ra.sto_isim, rb.sto_isim))
      alanlar.push({ alan: "sto_isim", once: ra.sto_isim, sonra: rb.sto_isim });
    if (!eq(ra.sto_kisa_ismi, rb.sto_kisa_ismi))
      alanlar.push({
        alan: "sto_kisa_ismi",
        once: ra.sto_kisa_ismi,
        sonra: rb.sto_kisa_ismi,
      });
    if (!eq(ra.sto_perakende_vergi, rb.sto_perakende_vergi))
      alanlar.push({
        alan: "sto_perakende_vergi",
        once: ra.sto_perakende_vergi,
        sonra: rb.sto_perakende_vergi,
      });
    if (!eq(ra.sto_toptan_vergi, rb.sto_toptan_vergi))
      alanlar.push({
        alan: "sto_toptan_vergi",
        once: ra.sto_toptan_vergi,
        sonra: rb.sto_toptan_vergi,
      });
    if (!eq(ra.sto_standartmaliyet, rb.sto_standartmaliyet))
      alanlar.push({
        alan: "sto_standartmaliyet",
        once: ra.sto_standartmaliyet,
        sonra: rb.sto_standartmaliyet,
      });
    if (!eq(ra.sto_pasif_fl, rb.sto_pasif_fl))
      alanlar.push({
        alan: "sto_pasif_fl",
        once: ra.sto_pasif_fl,
        sonra: rb.sto_pasif_fl,
      });
    if (!eq(ra.sto_birim1_ad, rb.sto_birim1_ad))
      alanlar.push({
        alan: "sto_birim1_ad",
        once: ra.sto_birim1_ad,
        sonra: rb.sto_birim1_ad,
      });

    if (alanlar.length) {
      degisenKart++;
      if (ornekler.length < ASISTAN_STOK_DEGISIKLIK_ORNEK_MAX)
        ornekler.push({ sto_kod: k, tur: "alan_degisti", alanlar });
    }
  }

  return {
    oncekiZaman: onceki.zaman ?? null,
    simdikiZaman: simdiki.zaman ?? null,
    degisenKartSayisi: degisenKart,
    ornekDegisiklikler: ornekler,
  };
}

/**
 * @param {string} tamponAnahtar
 * @param {StokListeOzetiGirdi[]} tumSatirlar
 */
function ivmegidaStokSnapshotKaydet(tamponAnahtar, tumSatirlar) {
  if (
    !tamponAnahtar ||
    !Array.isArray(tumSatirlar) ||
    tumSatirlar.length === 0
  )
    return;

  /** @type {Record<string, object>} */
  const kayitlar = {};
  for (const r of tumSatirlar) {
    const k = stokKoduNormalizeEslestir(String(r.sto_kod ?? ""));
    if (!k) continue;
    kayitlar[k] = {
      sto_kod: r.sto_kod,
      sto_isim: r.sto_isim ?? "",
      sto_kisa_ismi: r.sto_kisa_ismi ?? "",
      sto_birim1_ad: r.sto_birim1_ad ?? "",
      sto_perakende_vergi:
        r.sto_perakende_vergi != null ? r.sto_perakende_vergi : null,
      sto_toptan_vergi: r.sto_toptan_vergi != null ? r.sto_toptan_vergi : null,
      sto_standartmaliyet:
        r.sto_standartmaliyet != null ? r.sto_standartmaliyet : null,
      sto_pasif_fl:
        typeof r.sto_pasif_fl === "boolean" ? r.sto_pasif_fl : null,
    };
  }

  /** @type {Record<string, unknown>} */
  let zincir = {
    onceki: null,
    simdiki: null,
    karsilastirma: null,
  };
  try {
    const raw = localStorage.getItem(STOK_SNAPSHOT_LS_ANAHTAR);
    if (raw) {
      const p = JSON.parse(raw);
      if (p && typeof p === "object") zincir = { ...zincir, ...p };
    }
  } catch {
    /* boş */
  }

  const simdiki = {
    zaman: new Date().toISOString(),
    tamponAnahtar,
    kayitSayisi: tumSatirlar.length,
    kayitlar,
  };
  const onceki = zincir.simdiki;
  zincir.onceki = onceki;
  zincir.simdiki = simdiki;
  zincir.karsilastirma = stokSnapshotKarsilastir(
    /** @type {{ zaman?: string, kayitlar?: Record<string, object> }} */(
      onceki
    ),
    simdiki,
  );
  try {
    localStorage.setItem(STOK_SNAPSHOT_LS_ANAHTAR, JSON.stringify(zincir));
  } catch {
    /* kota */
  }
}

/**
 * İvme bağlamı: Mikro stok tamponu özeti, KDV pointer dağılımı, önceki yükleme ile farklar.
 */
function asistanStokBaglamiDerle() {
  const tum = stokListeOzetiTumSatirlar;
  const tamponHazir = !!(
    stokListeOzetiHarita &&
    Array.isArray(tum) &&
    tum.length > 0
  );

  /** @type {Record<string, number>} */
  const kdvPerakendeDagilimOzeti = {};
  if (tamponHazir && tum) {
    for (const r of tum) {
      const key =
        r.sto_perakende_vergi == null ? "_bos" : String(r.sto_perakende_vergi);
      kdvPerakendeDagilimOzeti[key] =
        (kdvPerakendeDagilimOzeti[key] || 0) + 1;
    }
  }

  /** @type {Record<string, unknown> | null} */
  let zincirHam = null;
  try {
    zincirHam = JSON.parse(
      localStorage.getItem(STOK_SNAPSHOT_LS_ANAHTAR) || "null",
    );
  } catch {
    zincirHam = null;
  }

  /** @type {StokListeOzetiGirdi[]} */
  const ornekKartlar = [];
  if (tamponHazir && tum && tum.length) {
    const adim = Math.max(
      1,
      Math.ceil(tum.length / ASISTAN_STOK_ORNEK_KART),
    );
    for (
      let i = 0;
      i < tum.length && ornekKartlar.length < ASISTAN_STOK_ORNEK_KART;
      i += adim
    ) {
      ornekKartlar.push(tum[i]);
    }
  }

  return {
    mikroKdvAlanNotu:
      "sto_perakende_vergi ve sto_toptan_vergi Mikro stok kartında genelde vergi tablosu işaretidir (pointer); doğrudan KDV yüzdesi olmayabilir. Fatura kalemindeki kdvOranlariYuzde ise UBL’deki yüzde değeridir.",
    tamponHazir,
    tamponKayitSayisi: tamponHazir ? tum.length : 0,
    tamponAnahtar: stokListeOzetiTamponAnahtar || null,
    kdvPerakendeDagilimOzeti,
    sonIkiYuklemeKarsilastirmasi:
      zincirHam && typeof zincirHam === "object"
        ? zincirHam.karsilastirma ?? null
        : null,
    oncekiTamponZamani:
      zincirHam && typeof zincirHam === "object"
        ? /** @type {{ onceki?: { zaman?: string } }} */ (zincirHam).onceki
          ?.zaman ?? null
        : null,
    simdikiTamponZamani:
      zincirHam && typeof zincirHam === "object"
        ? /** @type {{ simdiki?: { zaman?: string } }} */ (zincirHam).simdiki
          ?.zaman ?? null
        : null,
    ornekStokKartlari: ornekKartlar.map((r) => ({
      sto_kod: r.sto_kod,
      sto_isim: r.sto_isim,
      sto_kisa_ismi: r.sto_kisa_ismi ?? "",
      sto_birim1_ad: r.sto_birim1_ad ?? "",
      sto_perakende_vergi: r.sto_perakende_vergi ?? null,
      sto_toptan_vergi: r.sto_toptan_vergi ?? null,
      sto_standartmaliyet: r.sto_standartmaliyet ?? null,
      sto_pasif_fl: r.sto_pasif_fl ?? null,
    })),
  };
}

/** @deprecated Stok tamponu her zaman Index 0→1→2 sırasını kullanır; bayrak yalnızca `ivmegidaStokListeIndexSayfaModu` dönüşü için saklıdır. */
function stokListesiIndexSayfaModuMu() {
  try {
    const v = localStorage.getItem(STOK_LISTESI_INDEX_LS_ANAHTAR);
    if (v === "0") return false;
    return true;
  } catch {
    return true;
  }
}

/**
 * Stok özet dizisini bellek haritalarına yazar (modal + irsaliye eşlemesi).
 * @param {Record<string, unknown>[]} ozet
 * @param {string} anahtar
 * @returns {{ map: Map<string, StokListeOzetiGirdi>, tum: StokListeOzetiGirdi[] }}
 */
function stokOzetDizisiniHaritalaraYaz(ozet, anahtar) {
  /** @type {Map<string, StokListeOzetiGirdi>} */
  const map = new Map();
  for (const o of ozet) {
    const mk = stokKoduNormalizeEslestir(String(o?.sto_kod ?? ""));
    if (!mk || map.has(mk)) continue;
    const perv = o?.sto_perakende_vergi;
    const topt = o?.sto_toptan_vergi;
    const mal = o?.sto_standartmaliyet;
    const pf = o?.sto_pasif_fl;
    const barKodu = String(
      /** @type {{ bar_kodu?: string }} */(o).bar_kodu ?? "",
    ).trim();
    map.set(mk, {
      sto_kod: String(o?.sto_kod ?? "").trim() || mk,
      sto_Guid: stokOzetKaydindanStoGuidAl(
        /** @type {Record<string, unknown>} */(/** @type {unknown} */ (o)),
      ),
      sto_isim: String(o?.sto_isim ?? "").trim(),
      sto_kisa_ismi: String(o?.sto_kisa_ismi ?? "").trim(),
      sto_birim1_ad: String(o?.sto_birim1_ad ?? "").trim(),
      ...(barKodu ? { bar_kodu: barKodu } : {}),
      sto_perakende_vergi:
        perv != null && Number.isFinite(Number(perv)) ? Number(perv) : null,
      sto_toptan_vergi:
        topt != null && Number.isFinite(Number(topt)) ? Number(topt) : null,
      sto_standartmaliyet:
        mal != null && Number.isFinite(Number(mal)) ? Number(mal) : null,
      sto_pasif_fl: typeof pf === "boolean" ? pf : null,
    });
  }

  /** @type {Map<string, StokListeOzetiGirdi>} */
  const isimTam = new Map();
  /** @type {Map<string, StokListeOzetiGirdi>} */
  const barkodMap = new Map();
  /** @type {StokListeOzetiGirdi[]} */
  const tum = [];
  for (const entry of map.values()) {
    tum.push(entry);
    const nk = urunIsmiNormalizeEslestir(entry.sto_isim);
    if (nk && !isimTam.has(nk)) isimTam.set(nk, entry);
    const ks = urunIsmiNormalizeEslestir(entry.sto_kisa_ismi ?? "");
    if (ks && !isimTam.has(ks)) isimTam.set(ks, entry);
    const bar = String(entry.bar_kodu ?? "").trim();
    if (bar) {
      const bk = stokKoduNormalizeEslestir(bar);
      if (bk && !barkodMap.has(bk)) barkodMap.set(bk, entry);
    }
  }

  stokListeOzetiHarita = map;
  stokListeOzetiIsimTamMap = isimTam;
  stokListeOzetiBarkodHarita = barkodMap;
  stokListeOzetiTumSatirlar = tum;
  stokListeOzetiTamponAnahtar = anahtar;
  ivmegidaStokSnapshotKaydet(anahtar, tum);
  return { map, tum };
}

/**
 * Mikro StokListesiV2 — Index 0,1,2… (sayfa numarası); ham satır 0 olana kadar.
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: number }} auth
 * @param {HTMLElement | null} [durumEl]
 */
async function stokSayfalariniMikrodanCek(auth, durumEl = null) {
  const cy =
    Number.parseInt(String(auth.calismaYili ?? ""), 10) ||
    new Date().getFullYear();
  const anahtar = `${String(auth.kullaniciKodu ?? "").trim()}|${cy}|stok_ix_seq`;
  /** @type {Record<string, unknown>[]} */
  const birlesik = [];
  /** @type {Map<string, Record<string, unknown>>} */
  const benzersiz = new Map();

  for (const tarihTipi of STOK_LISTESI_TARIH_TIPLERI) {
    let index = 0;
    let tur = 0;
    const maxTur = STOK_LISTESI_TAMPON_MAX_TUR;

    while (tur < maxTur) {
      if (durumEl) {
        durumEl.textContent = `Mikro stokları çekiliyor… Index ${index} (${birlesik.length} kayıt)`;
      }
      const r = await fetch(stokListesiApiUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          kullaniciKodu: auth.kullaniciKodu,
          sifre: auth.sifre,
          calismaYili: cy,
          index,
          size: String(STOK_LISTESI_SAYFA_BOYUT),
          ozet: true,
          ilkTarih: STOK_LISTESI_BASLANGIC,
          sonTarih: STOK_LISTESI_BITIS,
          sort: "-sto_kod",
          tarihTipi,
        }),
      });
      /** @type {{ basarili?: boolean, ozet?: Record<string, unknown>[], hamSatirSayisi?: number, hata?: string }} */
      const j = await r.json().catch(() => ({}));
      if (!j.basarili) {
        throw new Error(String(j.hata || "Stok listesi alınamadı.").slice(0, 280));
      }
      const ham =
        j.hamSatirSayisi != null
          ? Number(j.hamSatirSayisi)
          : Array.isArray(j.ozet)
            ? j.ozet.length
            : 0;
      if (!Number.isFinite(ham) || ham <= 0) break;

      for (const o of j.ozet || []) {
        const kod = String(o?.sto_kod ?? "").trim();
        if (!kod || benzersiz.has(kod)) continue;
        benzersiz.set(kod, o);
        birlesik.push(o);
      }

      index += 1;
      tur += 1;
      /* ham=0 olana kadar Index artır; ham<500 erken durma sebebi olmasın */
    }
  }

  const { tum } = stokOzetDizisiniHaritalaraYaz(birlesik, anahtar);
  return { tum, birlesikHam: birlesik };
}

/**
 * MariaDB / Mikro stok özetini sunucudan alır; bellek haritalarını kurar.
 * DB doluysa Mikro’ya gitmez (sunucu `/api/stok-tampon`). Yeni StokKaydet sonrası bellek sıfırlanır.
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: number }} auth
 * @param {HTMLElement | null} [durumEl]
 * @param {{ zorlaSenkron?: boolean }} [secenekler]
 */
async function stokListeOzetiTamponunuDoldur(auth, durumEl = null, secenekler = {}) {
  const anahtar = `${String(auth.kullaniciKodu ?? "").trim()}|${String(auth.calismaYili ?? "")}|stok_ix_seq`;
  if (
    stokListeOzetiHarita &&
    stokListeOzetiTamponAnahtar === anahtar &&
    !secenekler.zorlaSenkron
  ) {
    return stokListeOzetiHarita;
  }

  if (!stokListeOzetiYuklemesiPromise) {
    const hedefAnahtar = anahtar;
    const zorlaSenkron = secenekler.zorlaSenkron === true;
    stokListeOzetiYuklemesiPromise = (async () => {
      const cy =
        Number.parseInt(String(auth.calismaYili ?? ""), 10) ||
        new Date().getFullYear();
      if (durumEl) {
        durumEl.textContent = zorlaSenkron
          ? "Stok önbelleği: Mikro’dan yeniden senkron…"
          : "Stok önbelleği: yükleniyor…";
      }
      const r = await fetch(stokTamponApiUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kullaniciKodu: auth.kullaniciKodu,
          sifre: auth.sifre,
          calismaYili: cy,
          ...(zorlaSenkron ? { zorlaSenkron: true } : {}),
        }),
      });
      /** @type {{ basarili?: boolean, ozet?: Record<string, unknown>[], kaynak?: string, hata?: string, meta?: { sonTamSenkron?: string | null, sonArtimSenkron?: string | null } }} */
      const j = await r.json().catch(() => ({}));
      const ozet = Array.isArray(j.ozet) ? j.ozet : [];
      if (!j.basarili) {
        throw new Error(
          String(j.hata || "Stok tamponu alınamadı.").slice(0, 280),
        );
      }
      if (j.meta && typeof j.meta === "object") {
        stokTamponSonMeta = j.meta;
      }

      stokOzetDizisiniHaritalaraYaz(ozet, hedefAnahtar);
      const map = stokListeOzetiHarita;
      const kaynakEtiket =
        j.kaynak === "mariadb"
          ? "MariaDB önbellek"
          : j.kaynak === "mikro"
            ? "Mikro tam senkron"
            : String(j.kaynak || "sunucu");
      if (durumEl) {
        durumEl.textContent = `Stok önbelleği hazır (${map?.size ?? ozet.length} kayıt, ${kaynakEtiket}).`;
      }
      return map;
    })().finally(() => {
      stokListeOzetiYuklemesiPromise = null;
    });
  }

  return stokListeOzetiYuklemesiPromise;
}

/**
 * Giriş sonrası: önce MariaDB tamponu, ardından günlük eksik senkron (bugün yapılmadıysa).
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: number }} auth
 */
async function stokGunlukSenkronVeTamponYukle(auth) {
  try {
    await stokListeOzetiTamponunuDoldur(auth, null);
  } catch {
    /* DB boş olabilir */
  }

  const bugun = new Date().toISOString().slice(0, 10);
  try {
    if (sessionStorage.getItem(STOK_GUNLUK_DENENDI_KEY) === bugun) return;
  } catch {
    /* private mode */
  }

  try {
    const cy =
      Number.parseInt(String(auth.calismaYili ?? ""), 10) ||
      new Date().getFullYear();
    const r = await fetch(stokGunlukSenkronApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: auth.kullaniciKodu,
        sifre: auth.sifre,
        calismaYili: cy,
      }),
    });
    /** @type {{ basarili?: boolean, atlandi?: boolean, eklenen?: number, meta?: { sonTamSenkron?: string | null, sonArtimSenkron?: string | null }, hata?: string }} */
    const j = await r.json().catch(() => ({}));
    if (j.meta && typeof j.meta === "object") {
      stokTamponSonMeta = j.meta;
    }
    if (j.basarili && !j.atlandi && (Number(j.eklenen) > 0 || Number(j.guncellenen) > 0)) {
      stokListeOzetiTamponunuSifirla();
      await stokListeOzetiTamponunuDoldur(auth, null);
    }
    try {
      sessionStorage.setItem(STOK_GUNLUK_DENENDI_KEY, bugun);
    } catch {
      /* quota */
    }
  } catch {
    /* arka plan — sessiz */
  }
}

/**
 * Bellekteki çok sayfalı stok önbelleğinden okur (tampon dolana kadar istekler sunucuya gider).
 * @param {string} stokKodHam
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: number }} auth
 */
async function mikroStokOzetiAl(stokKodHam, auth) {
  const ham = String(stokKodHam ?? "").trim();
  if (!ham) return { sto_kod: "", sto_Guid: "" };
  const map = await stokListeOzetiTamponunuDoldur(auth);
  const key = stokKoduNormalizeEslestir(ham);
  const hit = map.get(key);
  if (hit)
    return {
      sto_kod: hit.sto_kod || ham,
      sto_Guid: hit.sto_Guid,
    };
  return { sto_kod: ham, sto_Guid: "" };
}

/**
 * Önbellekte önce fatura/XML stok kodu veya barkod aranır; UBL kodu açıkken ürün adı eşlemesi yapılmaz.
 * Kod yoksa ürün adı (tam / fuzzy); en son ham stok kodu döner.
 * @param {ReturnType<typeof ublSatirOku>} k
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: number }} auth
 * @returns {Promise<StokListeOzetiGirdi>}
 */
async function stokOzetiFaturaKaleminden(k, auth) {
  await stokListeOzetiTamponunuDoldur(auth);
  const xmlStokFromUbl = String(k.stokKodu || "").trim();
  const xmlStok = xmlStokFromUbl || urundenStokKoduYedek(k.urun);
  const kodKey = stokKoduNormalizeEslestir(xmlStok);
  const urunNorm = urunIsmiNormalizeEslestir(k.urun);
  const acikUblKodu = Boolean(xmlStokFromUbl) || ebBarkodGibiMi(xmlStok);

  if (xmlStok) {
    const byKod = tamponStokKartiniBul(xmlStok);
    if (byKod) return byKod;
  }

  /** UBL/barkod açıkken ürün adıyla başka stoğa eşleme yapma — eksik kart açılabilsin */
  if (acikUblKodu && xmlStok) {
    return {
      sto_kod: xmlStok,
      sto_Guid: "",
      sto_isim: String(k.urun || "").trim(),
    };
  }

  if (urunNorm && stokListeOzetiIsimTamMap) {
    const ex = stokListeOzetiIsimTamMap.get(urunNorm);
    if (ex) return ex;
  }

  const liste = stokListeOzetiTumSatirlar;
  if (urunNorm.length >= 3 && liste?.length) {
    let best = /** @type {StokListeOzetiGirdi | null} */ (null);
    let bestSkor = 0;
    for (const e of liste) {
      for (const alanHam of [e.sto_isim, e.sto_kisa_ismi]) {
        const en = urunIsmiNormalizeEslestir(alanHam);
        if (!en) continue;
        if (urunNorm === en) return e;
        let skor = 0;
        if (urunNorm.includes(en)) skor = Math.min(urunNorm.length, en.length);
        else if (en.includes(urunNorm))
          skor = Math.min(urunNorm.length, en.length);
        if (skor > bestSkor) {
          bestSkor = skor;
          best = e;
        }
      }
    }
    if (best && bestSkor >= 3) return best;
  }

  if (kodKey && stokListeOzetiHarita) {
    const byKod = stokListeOzetiHarita.get(kodKey);
    if (byKod) return byKod;
  }

  if (ebBarkodGibiMi(xmlStok) && stokListeOzetiBarkodHarita) {
    const byBar = stokListeOzetiBarkodHarita.get(kodKey);
    if (byBar) return byBar;
  }

  return {
    sto_kod: xmlStok || "",
    sto_Guid: "",
    sto_isim: "",
  };
}

/**
 * SqlVeri irsaliye satırları içinden, kullanılmamış sth_Guid eşlemesi (miktar öncelikli).
 * @param {unknown[]} sqlSatirlar
 * @param {string} stoKodCanon
 * @param {Set<string>} kullanilanSthGuid
 * @param {number} [miktar]
 */
function sthGuidSqlSatirlardanBul(
  sqlSatirlar,
  stoKodCanon,
  kullanilanSthGuid,
  miktar = 0,
) {
  if (!stokKoduNormalizeEslestir(stoKodCanon) || !Array.isArray(sqlSatirlar))
    return "";
  /** @type {string[]} */
  const adaylar = [];
  for (const row of sqlSatirlar) {
    const rec = /** @type {Record<string, unknown>} */ (row);
    const kod = String(rec.sth_stok_kod ?? rec.STH_STOK_KOD ?? "");
    if (!sqlStokKoduEslesir(stoKodCanon, kod)) continue;
    const g = mikroSatirGuidNormalize(rec.sth_Guid ?? rec.STH_GUID ?? "");
    if (!g || kullanilanSthGuid.has(g)) continue;
    if (miktar > 0) {
      const m = Number(rec.sth_miktar ?? rec.STH_MIKTAR);
      if (irsaliyeMiktarEslesir(miktar, m)) return g;
    }
    adaylar.push(g);
  }
  /* Miktar farklı olsa da aynı stok satırına bağla → IrsaliyeDuzelt günceller (yanlışlıkla «ekle» olmasın). */
  return adaylar[0] ?? "";
}

/* ========== IRSALIYE_GUID_BOSLUK_DOLDUR (geri al: false yapın veya bloğu silin) ========== */
/** @type {boolean} */
const IRSALIYE_GUID_BOSLUK_DOLDUR_AKTIF = true;

/**
 * Sql satırından irsaliye evrak anahtarı (SERI|SIRA).
 * @param {Record<string, unknown>} rec
 */
function mikroSqlSatirEvrakAnahtari(rec) {
  const seri = String(rec.sth_evrakno_seri ?? rec.STH_EVRAKNO_SERI ?? "").trim();
  const sira = Number(rec.sth_evrakno_sira ?? rec.STH_EVRAKNO_SIRA);
  if (!seri || !Number.isFinite(sira)) return "";
  return `${seri.toUpperCase()}|${Math.trunc(sira)}`;
}

/** @param {string} evrakKey */
function evrakAnahtariEtiket(evrakKey) {
  const p = String(evrakKey || "").split("|");
  return p.length === 2 && p[0] && p[1] ? `${p[0]}-${p[1]}` : evrakKey || "—";
}

/**
 * @param {string} guid
 * @param {unknown[]} sqlSatirlar
 */
function guidIleSqlEvrakAnahtari(guid, sqlSatirlar) {
  const g = mikroSatirGuidNormalize(guid);
  if (!g || !Array.isArray(sqlSatirlar)) return "";
  for (const row of sqlSatirlar) {
    const rec = /** @type {Record<string, unknown>} */ (row);
    const rg = mikroSatirGuidNormalize(rec.sth_Guid ?? rec.STH_GUID ?? "");
    if (rg === g) return mikroSqlSatirEvrakAnahtari(rec);
  }
  return "";
}

/**
 * Belirli irsaliye evrakında, kullanılmamış stok hareketi GUID (miktar öncelikli).
 * @param {unknown[]} sqlSatirlar
 * @param {string} stoKodCanon
 * @param {Set<string>} kullanilanSthGuid
 * @param {string} evrakKey
 * @param {number} [miktar]
 */
function sthGuidSqlSatirlardanBulEvrakta(
  sqlSatirlar,
  stoKodCanon,
  kullanilanSthGuid,
  evrakKey,
  miktar = 0,
) {
  const ev = String(evrakKey || "").trim();
  if (!stokKoduNormalizeEslestir(stoKodCanon) || !ev || !Array.isArray(sqlSatirlar))
    return "";
  /** @type {string[]} */
  const adaylar = [];
  for (const row of sqlSatirlar) {
    const rec = /** @type {Record<string, unknown>} */ (row);
    if (mikroSqlSatirEvrakAnahtari(rec) !== ev) continue;
    const kod = String(rec.sth_stok_kod ?? rec.STH_STOK_KOD ?? "");
    if (!sqlStokKoduEslesir(stoKodCanon, kod)) continue;
    const g = mikroSatirGuidNormalize(rec.sth_Guid ?? rec.STH_GUID ?? "");
    if (!g || kullanilanSthGuid.has(g)) continue;
    if (miktar > 0) {
      const m = Number(rec.sth_miktar ?? rec.STH_MIKTAR);
      if (irsaliyeMiktarEslesir(miktar, m)) return g;
    }
    adaylar.push(g);
  }
  /* Miktar farklı olsa da aynı stok+evrak satırına bağla → Duzelt günceller. */
  return adaylar[0] ?? "";
}

/**
 * @param {unknown[]} sqlSatirlar
 * @param {string} stoKodCanon
 * @param {Set<string>} kullanilanSthGuid
 * @param {string} evrakKey
 * @returns {string[]}
 */
function sthGuidAdaylariEvrakta(sqlSatirlar, stoKodCanon, kullanilanSthGuid, evrakKey) {
  const ev = String(evrakKey || "").trim();
  /** @type {string[]} */
  const out = [];
  if (!stokKoduNormalizeEslestir(stoKodCanon) || !ev || !Array.isArray(sqlSatirlar))
    return out;
  for (const row of sqlSatirlar) {
    const rec = /** @type {Record<string, unknown>} */ (row);
    if (mikroSqlSatirEvrakAnahtari(rec) !== ev) continue;
    const kod = String(rec.sth_stok_kod ?? rec.STH_STOK_KOD ?? "");
    if (!sqlStokKoduEslesir(stoKodCanon, kod)) continue;
    const g = mikroSatirGuidNormalize(rec.sth_Guid ?? rec.STH_GUID ?? "");
    if (!g || kullanilanSthGuid.has(g) || out.includes(g)) continue;
    out.push(g);
  }
  return out;
}

/**
 * @param {unknown[]} sqlSatirlar
 * @returns {Map<string, string>}
 */
function sqlGuidEvrakHaritasiOlustur(sqlSatirlar) {
  /** @type {Map<string, string>} */
  const m = new Map();
  if (!Array.isArray(sqlSatirlar)) return m;
  for (const row of sqlSatirlar) {
    const rec = /** @type {Record<string, unknown>} */ (row);
    const g = mikroSatirGuidNormalize(rec.sth_Guid ?? rec.STH_GUID ?? "");
    const ev = mikroSqlSatirEvrakAnahtari(rec);
    if (g && ev) m.set(g, ev);
  }
  return m;
}

/**
 * @param {string[]} irsaliyeListe
 * @param {unknown[]} sqlSatirlar
 * @param {string} ticariHam
 */
function ticariMaptenEvrakAnahtari(irsaliyeListe, sqlSatirlar, ticariHam) {
  const map = mikroIrsaliyeEvrakMapOlustur(irsaliyeListe, sqlSatirlar);
  const rec = map[String(ticariHam ?? "").trim()];
  if (!rec) return "";
  const seri = String(rec.sth_evrakno_seri ?? "").trim();
  const sira = Number(rec.sth_evrakno_sira);
  if (!seri || !Number.isFinite(sira)) return "";
  return `${seri.toUpperCase()}|${Math.trunc(sira)}`;
}

/**
 * @param {string} prevG
 * @param {string} nextG
 * @param {unknown[]} sqlSatirlar
 * @param {Map<string, string>} guidToEvrak
 * @param {string[]} irsaliyeListe
 */
/**
 * @param {{ canonStok?: string, xmlStok?: string, mikroGuid?: string }} p
 * @param {Map<string, string>} guidToEvrak
 * @param {unknown[]} sqlSatirlar
 */
function paketEvrakAl(p, guidToEvrak, sqlSatirlar) {
  const g = p.mikroGuid ? mikroSatirGuidNormalize(p.mikroGuid) : "";
  if (!g) return "";
  return guidToEvrak.get(g) || guidIleSqlEvrakAnahtari(g, sqlSatirlar);
}

/**
 * @param {{ canonStok?: string, xmlStok?: string }} p
 * @param {string} wantHam
 */
function paketStokEsit(p, wantHam) {
  const want = stokKoduNormalizeEslestir(wantHam);
  if (!want) return false;
  const a = stokKoduNormalizeEslestir(
    String(p.canonStok || p.xmlStok || "").trim(),
  );
  return a === want;
}

/**
 * @param {unknown[]} sqlSatirlar
 * @param {string} evrakKey
 * @param {string} stokAra
 * @returns {{ g: string, satirno: number }[]}
 */
function sqlEvrakStokSatirlari(sqlSatirlar, evrakKey, stokAra) {
  const ev = String(evrakKey || "").trim();
  /** @type {{ g: string, satirno: number }[]} */
  const out = [];
  if (!stokKoduNormalizeEslestir(stokAra) || !ev || !Array.isArray(sqlSatirlar))
    return out;
  for (let idx = 0; idx < sqlSatirlar.length; idx++) {
    const rec = /** @type {Record<string, unknown>} */ (sqlSatirlar[idx]);
    if (mikroSqlSatirEvrakAnahtari(rec) !== ev) continue;
    const kod = String(rec.sth_stok_kod ?? rec.STH_STOK_KOD ?? "");
    if (!sqlStokKoduEslesir(stokAra, kod)) continue;
    const g = mikroSatirGuidNormalize(rec.sth_Guid ?? rec.STH_GUID ?? "");
    if (!g) continue;
    const satirnoRaw = rec.sth_satirno ?? rec.STH_SATIRNO;
    const satirno = Number(satirnoRaw);
    out.push({
      g,
      satirno: Number.isFinite(satirno) ? satirno : idx,
    });
  }
  out.sort((a, b) => a.satirno - b.satirno);
  return out;
}

/**
 * @param {{ i: number, canonStok?: string, xmlStok?: string, mikroGuid?: string }[]} paketler
 * @param {number} pi
 * @param {string} evrakKey
 * @param {string} stokAra
 * @param {Map<string, string>} guidToEvrak
 * @param {unknown[]} sqlSatirlar
 * @param {"geri" | "ileri"} yon
 */
function ayniStokOrdinalSinirda(
  paketler,
  pi,
  evrakKey,
  stokAra,
  guidToEvrak,
  sqlSatirlar,
  yon,
) {
  let count = 0;
  if (yon === "geri") {
    for (let i = pi; i >= 0; i--) {
      if (i !== pi) {
        const ev = paketEvrakAl(paketler[i], guidToEvrak, sqlSatirlar);
        if (ev && ev !== evrakKey) break;
      }
      if (paketStokEsit(paketler[i], stokAra)) count++;
    }
  } else {
    for (let i = pi; i < paketler.length; i++) {
      if (i !== pi) {
        const ev = paketEvrakAl(paketler[i], guidToEvrak, sqlSatirlar);
        if (ev && ev !== evrakKey) break;
      }
      if (paketStokEsit(paketler[i], stokAra)) count++;
    }
  }
  return count > 0 ? count - 1 : -1;
}

/**
 * @param {{ i: number, canonStok?: string, xmlStok?: string, mikroGuid?: string }[]} paketler
 * @param {number} pi
 * @param {string} hedefG
 * @param {string} evrakKey
 * @param {string} stokAra
 * @param {unknown[]} sqlSatirlar
 * @param {Set<string>} kullanilanSthGuid
 */
function guidHirsizligiCoz(
  paketler,
  pi,
  hedefG,
  evrakKey,
  stokAra,
  sqlSatirlar,
  kullanilanSthGuid,
) {
  const hedef = mikroSatirGuidNormalize(hedefG);
  if (!hedef) return "";
  let hj = -1;
  for (let j = 0; j < paketler.length; j++) {
    if (j === pi) continue;
    if (mikroSatirGuidNormalize(paketler[j].mikroGuid ?? "") === hedef) {
      hj = j;
      break;
    }
  }
  if (hj < 0) return "";

  let sqlStok = "";
  for (const row of sqlSatirlar) {
    const rec = /** @type {Record<string, unknown>} */ (row);
    if (mikroSatirGuidNormalize(rec.sth_Guid ?? rec.STH_GUID ?? "") !== hedef)
      continue;
    sqlStok = stokKoduNormalizeEslestir(
      String(rec.sth_stok_kod ?? rec.STH_STOK_KOD ?? ""),
    );
    break;
  }
  const hStok = stokKoduNormalizeEslestir(
    String(paketler[hj].canonStok || paketler[hj].xmlStok || "").trim(),
  );
  const want = stokKoduNormalizeEslestir(stokAra);

  const adaylar = sthGuidAdaylariEvrakta(
    sqlSatirlar,
    stokAra,
    kullanilanSthGuid,
    evrakKey,
  ).filter((g) => g !== hedef);

  if (!adaylar.length) {
    if ((sqlStok && sqlStok === want && hStok !== want) || (sqlStok && sqlStok !== hStok)) {
      paketler[hj].mikroGuid = "";
      kullanilanSthGuid.delete(hedef);
      return hedef;
    }
    return "";
  }

  const alt = adaylar[0];
  paketler[hj].mikroGuid = alt;
  kullanilanSthGuid.delete(hedef);
  kullanilanSthGuid.add(alt);
  return hedef;
}

/**
 * @param {{ i: number, canonStok?: string, xmlStok?: string, mikroGuid?: string }[]} paketler
 * @param {number} pi
 * @param {string} evrakKey
 * @param {string} stokAra
 * @param {unknown[]} sqlSatirlar
 * @param {Set<string>} kullanilanSthGuid
 * @param {Map<string, string>} guidToEvrak
 * @param {"geri" | "ileri"} yon
 */
/**
 * @param {unknown[]} sqlSatirlar
 * @param {string} evrakKey
 * @param {string} stokAra
 * @returns {{ g: string, satirno: number, miktar: number }[]}
 */
function sqlEvrakStokSatirDetay(sqlSatirlar, evrakKey, stokAra) {
  const ev = String(evrakKey || "").trim();
  /** @type {{ g: string, satirno: number, miktar: number }[]} */
  const out = [];
  if (!stokKoduNormalizeEslestir(stokAra) || !ev || !Array.isArray(sqlSatirlar))
    return out;
  for (let idx = 0; idx < sqlSatirlar.length; idx++) {
    const rec = /** @type {Record<string, unknown>} */ (sqlSatirlar[idx]);
    if (mikroSqlSatirEvrakAnahtari(rec) !== ev) continue;
    const kod = String(rec.sth_stok_kod ?? rec.STH_STOK_KOD ?? "");
    if (!sqlStokKoduEslesir(stokAra, kod)) continue;
    const g = mikroSatirGuidNormalize(rec.sth_Guid ?? rec.STH_GUID ?? "");
    if (!g) continue;
    const satirnoRaw = rec.sth_satirno ?? rec.STH_SATIRNO;
    const satirno = Number(satirnoRaw);
    const miktar = Number(rec.sth_miktar ?? rec.STH_MIKTAR);
    out.push({
      g,
      satirno: Number.isFinite(satirno) ? satirno : idx,
      miktar: Number.isFinite(miktar) ? miktar : 0,
    });
  }
  out.sort((a, b) => a.satirno - b.satirno);
  return out;
}

/**
 * @param {unknown[]} sqlSatirlar
 * @param {string} guid
 * @returns {number | null}
 */
function sthGuidSqlMiktarOku(sqlSatirlar, guid) {
  const g = mikroSatirGuidNormalize(guid);
  if (!g || !Array.isArray(sqlSatirlar)) return null;
  for (const rec of sqlSatirlar) {
    const row = /** @type {Record<string, unknown>} */ (rec);
    if (mikroSatirGuidNormalize(row.sth_Guid ?? row.STH_GUID ?? "") !== g)
      continue;
    const m = Number(row.sth_miktar ?? row.STH_MIKTAR);
    return Number.isFinite(m) ? m : null;
  }
  return null;
}

/**
 * Mikro irsaliye satırının (sth_Guid) birim fiyatını okur (sth_birimfiyat).
 * @param {unknown[]} sqlSatirlar
 * @param {string} guid
 * @returns {number | null}
 */
function sthGuidSqlBirimFiyatOku(sqlSatirlar, guid) {
  const g = mikroSatirGuidNormalize(guid);
  if (!g || !Array.isArray(sqlSatirlar)) return null;
  for (const rec of sqlSatirlar) {
    const row = /** @type {Record<string, unknown>} */ (rec);
    if (mikroSatirGuidNormalize(row.sth_Guid ?? row.STH_GUID ?? "") !== g)
      continue;
    const f = Number(row.sth_birimfiyat ?? row.STH_BIRIMFIYAT);
    return Number.isFinite(f) ? f : null;
  }
  return null;
}

/**
 * Mikro irsaliye satırının (sth_Guid) KDV hariç tutarını okur (sth_tutar).
 * @param {unknown[]} sqlSatirlar
 * @param {string} guid
 * @returns {number | null}
 */
function sthGuidSqlTutarOku(sqlSatirlar, guid) {
  const g = mikroSatirGuidNormalize(guid);
  if (!g || !Array.isArray(sqlSatirlar)) return null;
  for (const rec of sqlSatirlar) {
    const row = /** @type {Record<string, unknown>} */ (rec);
    if (mikroSatirGuidNormalize(row.sth_Guid ?? row.STH_GUID ?? "") !== g)
      continue;
    const t = Number(row.sth_tutar ?? row.STH_TUTAR);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/**
 * Mikro irsaliye satırının (sth_Guid) KDV tutarını okur (sth_vergi).
 * @param {unknown[]} sqlSatirlar
 * @param {string} guid
 * @returns {number | null}
 */
function sthGuidSqlVergiOku(sqlSatirlar, guid) {
  const g = mikroSatirGuidNormalize(guid);
  if (!g || !Array.isArray(sqlSatirlar)) return null;
  for (const rec of sqlSatirlar) {
    const row = /** @type {Record<string, unknown>} */ (rec);
    if (mikroSatirGuidNormalize(row.sth_Guid ?? row.STH_GUID ?? "") !== g)
      continue;
    const v = Number(row.sth_vergi ?? row.STH_VERGI);
    return Number.isFinite(v) ? v : null;
  }
  return null;
}

/**
 * UBL satır vergi tutarı (KDV tutarı) — Mikro sth_vergi hedefi.
 * @param {ReturnType<typeof ublSatirOku>} k
 * @returns {number | null}
 */
function irsaliyeFaturaSatirVergiHedefi(k) {
  const v = ebSatirSayiyaCevir(k?.satirVergiTutari);
  if (v != null && Number.isFinite(v) && v >= 0) {
    return irsaliyeKurusYuvarla(v);
  }
  return null;
}

/**
 * Tedarikçi KDV’yi oran bazında toplam matrahtan hesaplayabiliyor; satır KDV’leri
 * tek tek yuvarlandığı için Σ satır KDV, fatura KDV toplamından birkaç kuruş
 * sapabilir. Mikro Σ sth_vergi ile topladığından fark, en büyük KDV’li tek satırın
 * sth_vergi hedefine yedirilir. Matrah (sth_tutar) ve birim fiyata dokunulmaz.
 * Fark yalnızca yuvarlama boyutundaysa (≤ 0,005 × satır sayısı) uygulanır.
 * @param {{ k: ReturnType<typeof ublSatirOku>, miktar: number }[]} paketler
 * @param {Document} doc
 * @returns {{ map: Map<number, number>, fark: number, indeks: number } | null}
 */
function irsaliyeSatirVergiHedefleriniFaturaKdvToplaminaDengele(paketler, doc) {
  if (!Array.isArray(paketler) || paketler.length === 0 || !doc) return null;
  const lm = legalMonetaryToplamlari(doc);
  const dahil = lm.taxInclusive ?? lm.payable;
  if (dahil == null || lm.lineExtension == null) return null;
  const hedefKdv = irsaliyeKurusYuvarla(Number(dahil) - Number(lm.lineExtension));
  if (!Number.isFinite(hedefKdv) || hedefKdv < 0) return null;

  /** @type {number[]} */
  const vergiler = [];
  for (const p of paketler) {
    const v = irsaliyeFaturaSatirVergiHedefi(p.k);
    if (v == null) return null;
    vergiler.push(v);
  }
  const toplam = irsaliyeKurusYuvarla(vergiler.reduce((a, b) => a + b, 0));
  const fark = irsaliyeKurusYuvarla(hedefKdv - toplam);
  if (fark === 0) return null;
  const sinir = Math.min(TUTAR_KONTROL_ESIGI, 0.005 * paketler.length + 0.0001);
  if (Math.abs(fark) > sinir) return null;

  let indeks = -1;
  for (let i = 0; i < paketler.length; i++) {
    if (!(paketler[i].miktar > 0)) continue;
    if (!(vergiler[i] > Math.abs(fark))) continue;
    if (indeks < 0 || vergiler[i] > vergiler[indeks]) indeks = i;
  }
  if (indeks < 0) return null;

  const map = new Map();
  map.set(indeks, irsaliyeKurusYuvarla(vergiler[indeks] + fark));
  return { map, fark, indeks };
}

/**
 * @param {number} faturaFiyat
 * @param {number | null | undefined} mikroFiyat
 */
function irsaliyeSatirFiyatZatenDogru(faturaFiyat, mikroFiyat) {
  if (!(faturaFiyat > 0)) return true;
  if (mikroFiyat == null || !Number.isFinite(mikroFiyat)) return true;
  return Math.abs(mikroFiyat - faturaFiyat) < IRSALIYE_FIYAT_TOLERANS;
}

/**
 * @param {number} faturaTutar
 * @param {number | null | undefined} mikroTutar
 */
function irsaliyeSatirTutarZatenDogru(faturaTutar, mikroTutar) {
  if (!(faturaTutar > 0)) return true;
  if (mikroTutar == null || !Number.isFinite(mikroTutar)) return false;
  return Math.abs(mikroTutar - faturaTutar) < IRSALIYE_TUTAR_TOLERANS;
}

/**
 * Fatura satır tutarı + miktar Mikro irsaliye satırıyla uyumlu mu?
 * @param {{ tutarHaric: number, birimFiyat: number } | null} hedef
 * @param {number} miktar
 * @param {number | null | undefined} mikroMiktar
 * @param {number | null | undefined} mikroTutar
 */
function irsaliyeSatirMikroZatenDogru(hedef, miktar, mikroMiktar, mikroTutar) {
  if (!irsaliyeSatirMiktarZatenDogru(miktar, mikroMiktar)) return false;
  if (!hedef || !(hedef.tutarHaric > 0)) return true;
  return irsaliyeSatirTutarZatenDogru(hedef.tutarHaric, mikroTutar);
}

/**
 * @param {unknown[]} sqlSatirlar
 * @param {string} guid
 */
function sthGuidIleSqlStokKoduOku(sqlSatirlar, guid) {
  const g = mikroSatirGuidNormalize(guid);
  if (!g || !Array.isArray(sqlSatirlar)) return "";
  for (const rec of sqlSatirlar) {
    const row = /** @type {Record<string, unknown>} */ (rec);
    if (mikroSatirGuidNormalize(row.sth_Guid ?? row.STH_GUID ?? "") !== g)
      continue;
    return String(row.sth_stok_kod ?? row.STH_STOK_KOD ?? "").trim();
  }
  return "";
}

/**
 * Fatura stoğu bu irsaliye Sql satırlarında var mı?
 * @param {unknown[]} sqlSatirlar
 * @param {string} canonStok
 * @param {string} xmlStok
 */
function irsaliyeSqlStokKoduVarMi(sqlSatirlar, canonStok, xmlStok) {
  if (!Array.isArray(sqlSatirlar) || sqlSatirlar.length === 0) return false;
  /** @type {string[]} */
  const adaylar = [];
  const xml = String(xmlStok ?? "").trim();
  const canon = String(canonStok ?? "").trim();
  if (xml) adaylar.push(xml);
  if (canon && canon !== xml) adaylar.push(canon);
  if (!adaylar.length) return false;
  for (const rec of sqlSatirlar) {
    const row = /** @type {Record<string, unknown>} */ (rec);
    const kod = String(row.sth_stok_kod ?? row.STH_STOK_KOD ?? "").trim();
    if (!kod) continue;
    for (const a of adaylar) {
      if (sqlStokKoduEslesir(a, kod)) return true;
    }
  }
  return false;
}

/**
 * @param {string} canonStok
 * @param {string} xmlStok
 * @param {string} sqlStokKod
 */
function faturaIrsaliyeSqlStokUyumluMu(canonStok, xmlStok, sqlStokKod) {
  const sql = String(sqlStokKod ?? "").trim();
  if (!sql) return false;
  const xml = String(xmlStok ?? "").trim();
  const canon = String(canonStok ?? "").trim();
  if (xml && sqlStokKoduEslesir(xml, sql)) return true;
  if (canon && sqlStokKoduEslesir(canon, sql)) return true;
  return false;
}

/**
 * IrsaliyeDuzelt için: sth_stok_kod metni birebir (normalize) aynı mı?
 * Barkod→sto_kod eşlemesi KULLANILMAZ — aksi halde eski/yeni barkod
 * aynı ürüne map olunca kod hiç güncellenmez (örn. 0898 → 4445).
 * @param {string} hedefStokKod
 * @param {string} sqlStokKod
 */
function irsaliyeStokKodLiteralAyniMi(hedefStokKod, sqlStokKod) {
  const a = String(hedefStokKod ?? "").trim();
  const b = String(sqlStokKod ?? "").trim();
  if (!a || !b) return false;
  return stokKodlariEslesiyor(a, b);
}

/**
 * İrsaliye satır ekleme / Sql eşlemesi için tercih edilen stok kodu (UBL barkod öncelikli).
 * @param {string} canonStok
 * @param {string} xmlStok
 */
function irsaliyeEklemeStokKodu(canonStok, xmlStok) {
  const xml = String(xmlStok ?? "").trim();
  const canon = String(canonStok ?? "").trim();
  if (xml && (ebBarkodGibiMi(xml) || xml === canon)) return xml;
  return canon || xml;
}

/**
 * @param {{ i: number, canonStok: string, xmlStok: string, mikroGuid: string }[]} paketler
 * @param {unknown[]} sqlSatirlar
 * @param {Set<string>} kullanilanSthGuid
 * @param {string[]} islemAdimlari
 */
/**
 * Yanlış stok kodlu Mikro satırını fatura kalemine bağlamak için
 * miktar + (birim fiyat veya tutar) yakınlığı.
 * @param {number} faturaMiktar
 * @param {{ tutarHaric: number, birimFiyat: number } | null} faturaHedef
 * @param {number | null | undefined} mikroMiktar
 * @param {number | null | undefined} mikroFiyat
 * @param {number | null | undefined} mikroTutar
 */
function irsaliyeMiktarVeFiyatYakinMi(
  faturaMiktar,
  faturaHedef,
  mikroMiktar,
  mikroFiyat,
  mikroTutar,
) {
  if (!irsaliyeSatirMiktarZatenDogru(faturaMiktar, mikroMiktar)) return false;
  if (!faturaHedef) return false;
  const bfOk =
    faturaHedef.birimFiyat > 0 &&
    irsaliyeSatirFiyatZatenDogru(faturaHedef.birimFiyat, mikroFiyat);
  const tutarOk =
    faturaHedef.tutarHaric > 0 &&
    irsaliyeSatirTutarZatenDogru(faturaHedef.tutarHaric, mikroTutar);
  return bfOk || tutarOk;
}

/**
 * Kullanılmamış Sql satırında aynı stok + miktar var mı? (doğru eşleşme hâlâ mümkün)
 * @param {unknown[]} sqlSatirlar
 * @param {string} canonStok
 * @param {string} xmlStok
 * @param {number} miktar
 * @param {Set<string>} kullanilanSthGuid
 */
function irsaliyeSqlBosStokMiktarSatiriVarMi(
  sqlSatirlar,
  canonStok,
  xmlStok,
  miktar,
  kullanilanSthGuid,
) {
  if (!Array.isArray(sqlSatirlar) || !(miktar > 0)) return false;
  for (const recRaw of sqlSatirlar) {
    const rec = /** @type {Record<string, unknown>} */ (recRaw);
    const g = mikroSatirGuidNormalize(rec.sth_Guid ?? rec.STH_GUID ?? "");
    if (!g || kullanilanSthGuid.has(g)) continue;
    const kod = String(rec.sth_stok_kod ?? rec.STH_STOK_KOD ?? "").trim();
    if (!faturaIrsaliyeSqlStokUyumluMu(canonStok, xmlStok, kod)) continue;
    const mik = Number(rec.sth_miktar ?? rec.STH_MIKTAR);
    if (irsaliyeSatirMiktarZatenDogru(miktar, mik)) return true;
  }
  return false;
}

/**
 * Stok kodu farklı ama miktar (+fiyat / satır no / orphan) ile aynı satır
 * → GUID ata; sonraki adım IrsaliyeDuzeltV2 sth_stok_kod yazar (yeni satır eklenmez).
 *
 * Not: Fatura stoğu Sql’de başka satırda (farklı miktarla) olsa bile,
 * bu satır için boş + miktar uyan aday yoksa yanlış kodlu satıra bağlanır
 * (örn. 8692971430898 → 8692971434445 barkod değişimi).
 *
 * @param {{ i: number, k?: ReturnType<typeof ublSatirOku>, canonStok?: string, xmlStok?: string, miktar?: number, mikroGuid?: string }[]} paketler
 * @param {unknown[]} sqlSatirlar
 * @param {Set<string>} kullanilanSthGuid
 * @param {string[]} islemAdimlari
 * @returns {number} eşlenen adet
 */
function irsaliyeGuidYanlisStokMiktarFiyatEsle(
  paketler,
  sqlSatirlar,
  kullanilanSthGuid,
  islemAdimlari,
) {
  if (!Array.isArray(paketler) || !Array.isArray(sqlSatirlar) || !sqlSatirlar.length)
    return 0;
  let eslenen = 0;

  for (const p of paketler) {
    if (p.mikroGuid) continue;
    const miktar = Number(p.miktar) || 0;
    if (!(miktar > 0)) continue;
    const faturaStok = String(p.canonStok || p.xmlStok || "").trim();
    if (!faturaStok) continue;
    // Doğru stok + miktar hâlâ boşta duruyorsa normal eşleşme kalsın; yanlış koda gitme.
    if (
      irsaliyeSqlBosStokMiktarSatiriVarMi(
        sqlSatirlar,
        p.canonStok || "",
        p.xmlStok || "",
        miktar,
        kullanilanSthGuid,
      )
    ) {
      continue;
    }

    const faturaHedef = p.k
      ? irsaliyeFaturaSatirDegerleri(p.k, miktar)
      : null;
    const faturaSatirNo = Number(p.i) + 1;

    /** @type {{ g: string, sqlStok: string, skor: number, fiyatYakin: boolean, orphan: boolean, satirNoYakin: boolean, sqlSatirNo: number }[]} */
    const adaylar = [];
    for (const recRaw of sqlSatirlar) {
      const rec = /** @type {Record<string, unknown>} */ (recRaw);
      const g = mikroSatirGuidNormalize(rec.sth_Guid ?? rec.STH_GUID ?? "");
      if (!g || kullanilanSthGuid.has(g)) continue;
      const sqlStok = String(rec.sth_stok_kod ?? rec.STH_STOK_KOD ?? "").trim();
      if (!sqlStok) continue;
      if (faturaIrsaliyeSqlStokUyumluMu(p.canonStok || "", p.xmlStok || "", sqlStok))
        continue;
      const mikroMik = Number(rec.sth_miktar ?? rec.STH_MIKTAR);
      if (!irsaliyeSatirMiktarZatenDogru(miktar, mikroMik)) continue;
      const mikroBf = Number(rec.sth_birimfiyat ?? rec.STH_BIRIMFIYAT);
      const mikroTutar = Number(rec.sth_tutar ?? rec.STH_TUTAR);
      const fiyatYakin = irsaliyeMiktarVeFiyatYakinMi(
        miktar,
        faturaHedef,
        mikroMik,
        Number.isFinite(mikroBf) ? mikroBf : null,
        Number.isFinite(mikroTutar) ? mikroTutar : null,
      );
      // Aynı Sql stok+miktarı isteyen başka GUID’siz fatura satırı varsa çalma.
      const rakipVar = paketler.some(
        (q) =>
          q !== p &&
          !q.mikroGuid &&
          faturaIrsaliyeSqlStokUyumluMu(
            q.canonStok || "",
            q.xmlStok || "",
            sqlStok,
          ) &&
          irsaliyeSatirMiktarZatenDogru(Number(q.miktar) || 0, mikroMik),
      );
      if (rakipVar) continue;
      // Sql stok hiçbir fatura kaleminde yoksa orphan (barkod/kod değişimi adayı).
      const orphan = !paketler.some((q) =>
        faturaIrsaliyeSqlStokUyumluMu(
          q.canonStok || "",
          q.xmlStok || "",
          sqlStok,
        ),
      );
      // Orphan veya fiyat yakın: aday. Orphan + miktar yeterli (fiyat şart değil).
      if (!fiyatYakin && !orphan) continue;
      const sqlSatirNo = Number(
        rec.sth_satirno ?? rec.STH_SATIRNO ?? rec.sth_satir_no ?? NaN,
      );
      const satirNoYakin =
        Number.isFinite(sqlSatirNo) &&
        Math.abs(sqlSatirNo - faturaSatirNo) <= 1;
      const bfFark =
        faturaHedef &&
          faturaHedef.birimFiyat > 0 &&
          Number.isFinite(mikroBf)
          ? Math.abs(mikroBf - faturaHedef.birimFiyat)
          : 999;
      const satirNoCeza = Number.isFinite(sqlSatirNo)
        ? Math.min(Math.abs(sqlSatirNo - faturaSatirNo), 50) * 0.01
        : 0.5;
      // Düşük skor = daha iyi. Fiyat yakın > orphan; satır no yakınlığı tie-break.
      let skor = fiyatYakin
        ? bfFark + satirNoCeza
        : orphan
          ? 1000 + bfFark + satirNoCeza
          : 5000 + bfFark + satirNoCeza;
      if (satirNoYakin) skor -= 0.5;
      adaylar.push({
        g,
        sqlStok,
        skor,
        fiyatYakin,
        orphan,
        satirNoYakin,
        sqlSatirNo: Number.isFinite(sqlSatirNo) ? sqlSatirNo : -1,
      });
    }

    if (adaylar.length === 0) continue;
    adaylar.sort((a, b) => a.skor - b.skor);
    const enIyi = adaylar[0];
    // Fiyat yakın birden fazla aday varsa tek belirgin değilse dokunma.
    if (
      adaylar.filter((a) => a.fiyatYakin).length > 1 &&
      Math.abs(adaylar[0].skor - adaylar[1].skor) < IRSALIYE_FIYAT_TOLERANS
    ) {
      islemAdimlari.push(
        `Satır ${p.i + 1}: yanlış stok eşlemesi belirsiz (miktar+fiyat birden fazla aday) — atlandı.`,
      );
      continue;
    }
    // Fiyat uzak orphan: tek orphan veya satır no ile net ayrışan en iyi orphan.
    if (!enIyi.fiyatYakin) {
      const orphanAd = adaylar.filter((a) => a.orphan);
      if (orphanAd.length === 0) continue;
      if (orphanAd.length > 1) {
        orphanAd.sort((a, b) => a.skor - b.skor);
        const a0 = orphanAd[0];
        const a1 = orphanAd[1];
        const net =
          a0.satirNoYakin && !a1.satirNoYakin
            ? true
            : Math.abs(a0.skor - a1.skor) >= 0.4;
        if (!net) {
          islemAdimlari.push(
            `Satır ${p.i + 1}: stok kodu değişimi belirsiz (${orphanAd.length} orphan, miktar aynı) — atlandı.`,
          );
          continue;
        }
        if (enIyi.g !== a0.g) continue;
      } else if (enIyi.g !== orphanAd[0].g) {
        continue;
      }
    }

    p.mikroGuid = enIyi.g;
    kullanilanSthGuid.add(enIyi.g);
    eslenen++;
    const satirNotu =
      enIyi.sqlSatirNo >= 0 ? `, Sql satirno=${enIyi.sqlSatirNo}` : "";
    islemAdimlari.push(
      enIyi.fiyatYakin
        ? `[Kod değişimi] Satır ${p.i + 1}: miktar+fiyat («${enIyi.sqlStok}» → «${faturaStok}») GUID ${enIyi.g.slice(0, 8)}…${satirNotu} — IrsaliyeDuzeltV2 sth_stok_kod güncelleyecek.`
        : `[Kod değişimi] Satır ${p.i + 1}: orphan+miktar («${enIyi.sqlStok}» → «${faturaStok}») GUID ${enIyi.g.slice(0, 8)}…${satirNotu} — IrsaliyeDuzeltV2 sth_stok_kod güncelleyecek (yeni satır eklenmez).`,
    );
  }
  return eslenen;
}

function irsaliyePaketGuidStokUyumlulukDenetle(
  paketler,
  sqlSatirlar,
  kullanilanSthGuid,
  islemAdimlari,
) {
  if (!Array.isArray(sqlSatirlar) || sqlSatirlar.length === 0) return;
  for (const p of paketler) {
    const g = mikroSatirGuidNormalize(p.mikroGuid);
    if (!g) continue;
    const sqlStok = sthGuidIleSqlStokKoduOku(sqlSatirlar, g);
    if (faturaIrsaliyeSqlStokUyumluMu(p.canonStok, p.xmlStok, sqlStok)) {
      // Soft eşleşme (barkod→sto_kod) OK; literal farklıysa Duzelt sth_stok_kod yazar.
      const hedef = irsaliyeEklemeStokKodu(p.canonStok || "", p.xmlStok || "");
      if (hedef && !irsaliyeStokKodLiteralAyniMi(hedef, sqlStok)) {
        islemAdimlari.push(
          `[Kod değişimi] Satır ${p.i + 1}: Sql «${sqlStok}» ↔ fatura «${hedef}» — GUID korunur, IrsaliyeDuzeltV2 sth_stok_kod yazacak.`,
        );
      }
      continue;
    }
    // Soft eşleşme yok: miktar uyuyorsa satırı koru, kodu XML’den yaz.
    const mik = Number(p.miktar) || 0;
    const mikroMik = sthGuidSqlMiktarOku(sqlSatirlar, g);
    if (mik > 0 && irsaliyeSatirMiktarZatenDogru(mik, mikroMik)) {
      islemAdimlari.push(
        `Satır ${p.i + 1}: sth_Guid stok uyumsuz (Sql «${sqlStok || "—"}» ≠ fatura «${p.xmlStok || p.canonStok || "—"}») ama miktar uyuyor — GUID korunur, sth_stok_kod güncellenecek.`,
      );
      continue;
    }
    kullanilanSthGuid.delete(g);
    p.mikroGuid = "";
    islemAdimlari.push(
      `Satır ${p.i + 1}: sth_Guid stok uyumsuz (Sql «${sqlStok || "—"}» ≠ fatura «${p.xmlStok || p.canonStok || "—"}») — eşleme sıfırlandı.`,
    );
  }
}

/**
 * @param {number} faturaMiktar
 * @param {number | null | undefined} mikroMiktar
 */
function irsaliyeSatirMiktarZatenDogru(faturaMiktar, mikroMiktar) {
  if (!(faturaMiktar > 0)) return false;
  if (mikroMiktar == null || !Number.isFinite(mikroMiktar) || mikroMiktar <= 0)
    return false;
  return Math.abs(mikroMiktar - faturaMiktar) < IRSALIYE_MIKTAR_TOLERANS;
}

/**
 * @param {unknown[]} sqlSatirlar
 * @param {string} evrakKey
 * @param {string} stokAra
 * @param {number} miktar
 * @param {string} faturaSatirId
 * @param {Set<string>} kullanilanSthGuid
 */
function sthGuidMiktarSatirIleBul(
  sqlSatirlar,
  evrakKey,
  stokAra,
  miktar,
  faturaSatirId,
  kullanilanSthGuid,
) {
  const rows = sqlEvrakStokSatirDetay(sqlSatirlar, evrakKey, stokAra);
  if (!rows.length) return "";
  const sn = Number(String(faturaSatirId ?? "").trim());
  const snIdx = Number.isFinite(sn) ? sn : NaN;

  /** @param {{ g: string, satirno: number, miktar: number }} row */
  const uygun = (row) => {
    if (kullanilanSthGuid.has(row.g)) return false;
    const miktarOk =
      miktar <= 0 ||
      row.miktar <= 0 ||
      Math.abs(row.miktar - miktar) < IRSALIYE_MIKTAR_TOLERANS;
    const snOk = !Number.isFinite(snIdx) || row.satirno === snIdx;
    return miktarOk && snOk;
  };

  const tam = rows.find(uygun);
  if (tam) return tam.g;

  for (const row of rows) {
    if (kullanilanSthGuid.has(row.g)) continue;
    if (miktar <= 0 || row.miktar <= 0) return row.g;
    if (Math.abs(row.miktar - miktar) < IRSALIYE_MIKTAR_TOLERANS) return row.g;
  }
  return "";
}

/**
 * Sql’de bu sth_Guid başka stok kodlu fatura satırına bağlıysa serbest bırakır.
 * @param {{ i: number, canonStok?: string, xmlStok?: string, mikroGuid?: string }[]} paketler
 * @param {number} pi
 * @param {string} stokAra
 * @param {string[]} evrakKeys
 * @param {unknown[]} sqlSatirlar
 * @param {Set<string>} kullanilanSthGuid
 * @param {Map<string, string>} guidToEvrak
 */
function guidYanlisStoktanKurtar(
  paketler,
  pi,
  stokAra,
  evrakKeys,
  sqlSatirlar,
  kullanilanSthGuid,
  guidToEvrak,
) {
  const want = stokKoduNormalizeEslestir(stokAra);
  if (!want) return "";

  for (const ev of evrakKeys) {
    if (!ev) continue;
    for (const { g } of sqlEvrakStokSatirDetay(sqlSatirlar, ev, stokAra)) {
      let hj = -1;
      for (let j = 0; j < paketler.length; j++) {
        if (j === pi) continue;
        if (mikroSatirGuidNormalize(paketler[j].mikroGuid ?? "") === g) {
          hj = j;
          break;
        }
      }

      if (hj < 0) {
        if (!kullanilanSthGuid.has(g)) return g;
        continue;
      }

      const hStok = stokKoduNormalizeEslestir(
        String(paketler[hj].canonStok || paketler[hj].xmlStok || "").trim(),
      );
      if (hStok !== want) {
        paketler[hj].mikroGuid = "";
        kullanilanSthGuid.delete(g);
        return g;
      }

      const hEv = paketEvrakAl(paketler[hj], guidToEvrak, sqlSatirlar);
      if (hEv && hEv !== ev) {
        const hStokHam = String(
          paketler[hj].canonStok || paketler[hj].xmlStok || "",
        ).trim();
        const alt = sthGuidSqlSatirlardanBulEvrakta(
          sqlSatirlar,
          hStokHam,
          kullanilanSthGuid,
          hEv,
        );
        if (!alt) continue;
        paketler[hj].mikroGuid = alt;
        kullanilanSthGuid.delete(g);
        kullanilanSthGuid.add(alt);
        return g;
      }
    }
  }
  return "";
}

/**
 * Çoklu irsaliyede GUID’leri yalnızca evrak-bölümlü plan + Mikro sto_kod ile yeniden dağıtır.
 * @param {{ canonStok: string, xmlStok: string, mikroGuid: string }[]} paketler
 * @param {Element[]} satirEl
 * @param {unknown[]} sqlSatirlar
 * @param {string[]} irsaliyeListe
 * @returns {Set<string>}
 */
/**
 * @param {{ i: number, canonStok?: string, xmlStok?: string, mikroGuid?: string, miktar?: number, k?: ReturnType<typeof ublSatirOku> }[]} paketler
 * @param {number} pi
 * @param {string} evrakKey
 * @param {string} stokAra
 * @param {unknown[]} sqlSatirlar
 * @param {Set<string>} kullanilanSthGuid
 * @param {Map<string, string>} guidToEvrak
 * @param {number} miktar
 * @param {string} faturaSatirId
 */
/**
 * @param {unknown[]} sqlSatirlar
 * @param {string} stokAra
 * @returns {Map<string, number>}
 */
function sqlStokEvrakSayimlari(sqlSatirlar, stokAra) {
  /** @type {Map<string, number>} */
  const m = new Map();
  if (!stokKoduNormalizeEslestir(stokAra) || !Array.isArray(sqlSatirlar)) return m;
  for (const row of sqlSatirlar) {
    const rec = /** @type {Record<string, unknown>} */ (row);
    const kod = String(rec.sth_stok_kod ?? rec.STH_STOK_KOD ?? "");
    if (!sqlStokKoduEslesir(stokAra, kod)) continue;
    const ev = mikroSqlSatirEvrakAnahtari(rec);
    if (!ev) continue;
    m.set(ev, (m.get(ev) || 0) + 1);
  }
  return m;
}

/**
 * Komşu evrakta satır yoksa Sql’de stok hangi irsaliye evraklarında var — oradan GUID dener.
 * @returns {{ g: string, evrakKey: string } | null}
 */
function sthGuidSqlEvrakTaramasi(
  paketler,
  pi,
  stokAra,
  sqlSatirlar,
  kullanilanSthGuid,
  guidToEvrak,
  irsaliyeListe,
  miktar,
  faturaSatirId,
) {
  const sayim = sqlStokEvrakSayimlari(sqlSatirlar, stokAra);
  if (sayim.size === 0) return null;

  /** @type {string[]} */
  const evrakSira = [];
  const liste = Array.isArray(irsaliyeListe) ? irsaliyeListe : [];
  for (const ticari of liste) {
    const ev = ticariMaptenEvrakAnahtari(liste, sqlSatirlar, ticari);
    if (ev && sayim.has(ev) && !evrakSira.includes(ev)) evrakSira.push(ev);
  }
  for (const ev of sayim.keys()) {
    if (!evrakSira.includes(ev)) evrakSira.push(ev);
  }

  for (const ev of evrakSira) {
    const g = sthGuidEvraktaZorlaBul(
      paketler,
      pi,
      ev,
      stokAra,
      sqlSatirlar,
      kullanilanSthGuid,
      guidToEvrak,
      miktar,
      faturaSatirId,
    );
    if (g) return { g, evrakKey: ev };
  }
  return null;
}

function sthGuidEvraktaZorlaBul(
  paketler,
  pi,
  evrakKey,
  stokAra,
  sqlSatirlar,
  kullanilanSthGuid,
  guidToEvrak,
  miktar,
  faturaSatirId,
) {
  let g = sthGuidMiktarSatirIleBul(
    sqlSatirlar,
    evrakKey,
    stokAra,
    miktar,
    faturaSatirId,
    kullanilanSthGuid,
  );
  if (g) return g;

  g = guidYanlisStoktanKurtar(
    paketler,
    pi,
    stokAra,
    [evrakKey],
    sqlSatirlar,
    kullanilanSthGuid,
    guidToEvrak,
  );
  if (g) return g;

  g = sthGuidOrdinalSinirda(
    paketler,
    pi,
    evrakKey,
    stokAra,
    sqlSatirlar,
    kullanilanSthGuid,
    guidToEvrak,
    "geri",
  );
  if (g) return g;

  for (const row of sqlEvrakStokSatirDetay(sqlSatirlar, evrakKey, stokAra)) {
    if (!kullanilanSthGuid.has(row.g)) return row.g;
    const kurt = guidHirsizligiCoz(
      paketler,
      pi,
      row.g,
      evrakKey,
      stokAra,
      sqlSatirlar,
      kullanilanSthGuid,
    );
    if (kurt) return kurt;
  }
  return "";
}

function irsaliyeCokluGuidPlandanYenile(
  paketler,
  satirEl,
  sqlSatirlar,
  irsaliyeListe,
) {
  const canonList = paketler.map((p) =>
    String(p.canonStok || p.xmlStok || "").trim(),
  );
  const plan = mikroXmlCokluIrsaliyeEslestir(
    satirEl,
    /** @type {Record<string, unknown>[]} */(sqlSatirlar),
    irsaliyeListe,
    canonList,
  );
  /** @type {Set<string>} */
  const kullanilan = new Set();
  for (let i = 0; i < paketler.length; i++) {
    paketler[i].mikroGuid = "";
    const g = mikroSatirGuidNormalize(plan[i]?.guid ?? "");
    if (g && !kullanilan.has(g)) {
      paketler[i].mikroGuid = g;
      kullanilan.add(g);
    }
  }
  return kullanilan;
}

function sthGuidOrdinalSinirda(
  paketler,
  pi,
  evrakKey,
  stokAra,
  sqlSatirlar,
  kullanilanSthGuid,
  guidToEvrak,
  yon,
) {
  const ord = ayniStokOrdinalSinirda(
    paketler,
    pi,
    evrakKey,
    stokAra,
    guidToEvrak,
    sqlSatirlar,
    yon,
  );
  if (ord < 0) return "";
  const rows = sqlEvrakStokSatirlari(sqlSatirlar, evrakKey, stokAra);
  if (ord >= rows.length) return "";
  const g = rows[ord].g;
  if (!g) return "";
  if (!kullanilanSthGuid.has(g)) return g;
  return guidHirsizligiCoz(
    paketler,
    pi,
    g,
    evrakKey,
    stokAra,
    sqlSatirlar,
    kullanilanSthGuid,
  );
}

function komşuEvrakAnahtarlariCoz(
  prevG,
  nextG,
  sqlSatirlar,
  guidToEvrak,
  irsaliyeListe,
) {
  let prevEv = prevG
    ? guidToEvrak.get(prevG) || guidIleSqlEvrakAnahtari(prevG, sqlSatirlar)
    : "";
  let nextEv = nextG
    ? guidToEvrak.get(nextG) || guidIleSqlEvrakAnahtari(nextG, sqlSatirlar)
    : "";
  const liste = Array.isArray(irsaliyeListe) ? irsaliyeListe : [];
  if (liste.length === 1) {
    const tek = ticariMaptenEvrakAnahtari(liste, sqlSatirlar, liste[0]);
    if (tek) {
      if (!prevEv && prevG) prevEv = tek;
      if (!nextEv && nextG) nextEv = tek;
    }
  }
  return { prevEv, nextEv };
}

/**
 * GUID’siz fatura satırları: komşu aynı irsaliye → o evrak; komşu farklı → stok hangi irsaliyede.
 * @param {{ i: number, canonStok: string, xmlStok?: string, mikroGuid: string, miktar?: number, k?: ReturnType<typeof ublSatirOku> }[]} paketler
 * @param {unknown[]} sqlSatirlar
 * @param {Set<string>} kullanilanSthGuid
 * @param {string[]} islemAdimlari
 * @param {string[]} irsaliyeListe
 * @returns {{ satirNo: number, stok: string, neden: string }[]}
 */
function irsaliyeGuidBoslukDoldur(
  paketler,
  sqlSatirlar,
  kullanilanSthGuid,
  islemAdimlari,
  irsaliyeListe,
) {
  /** @type {{ satirNo: number, stok: string, neden: string }[]} */
  const atlandi = [];
  if (!IRSALIYE_GUID_BOSLUK_DOLDUR_AKTIF) return atlandi;
  if (!Array.isArray(sqlSatirlar) || sqlSatirlar.length === 0) return atlandi;

  const guidToEvrak = sqlGuidEvrakHaritasiOlustur(sqlSatirlar);

  for (let pi = 0; pi < paketler.length; pi++) {
    const p = paketler[pi];
    if (p.mikroGuid) continue;

    const stokAra = String(p.canonStok || p.xmlStok || "").trim();
    if (!stokAra) {
      atlandi.push({
        satirNo: p.i + 1,
        stok: "—",
        neden: "stok kodu çözülemedi",
      });
      continue;
    }

    const prev = paketler[pi - 1];
    const next = paketler[pi + 1];
    const prevG = prev?.mikroGuid ? mikroSatirGuidNormalize(prev.mikroGuid) : "";
    const nextG = next?.mikroGuid ? mikroSatirGuidNormalize(next.mikroGuid) : "";
    const { prevEv, nextEv } = komşuEvrakAnahtarlariCoz(
      prevG,
      nextG,
      sqlSatirlar,
      guidToEvrak,
      irsaliyeListe,
    );
    const sn = p.i + 1;
    const miktarPaket = Number(p.miktar) || 0;
    let atandi = false;

    /** @param {string} g */
    const ata = (g, mesaj) => {
      const gn = mikroSatirGuidNormalize(g);
      if (!gn) return false;
      p.mikroGuid = gn;
      kullanilanSthGuid.add(gn);
      islemAdimlari.push(`[GUID boşluk] Satır ${sn}: ${mesaj}`);
      atandi = true;
      return true;
    };

    if (prevEv && prevEv === nextEv) {
      const g = sthGuidSqlSatirlardanBulEvrakta(
        sqlSatirlar,
        stokAra,
        kullanilanSthGuid,
        prevEv,
        miktarPaket,
      );
      if (
        g &&
        ata(
          g,
          `komşular aynı irsaliye (${evrakAnahtariEtiket(prevEv)}); stok «${stokAra}» → ${g.slice(0, 8)}…`,
        )
      )
        continue;
    }

    if (prevEv && nextEv && prevEv !== nextEv) {
      const prevN = sqlEvrakStokSatirDetay(sqlSatirlar, prevEv, stokAra).length;
      const nextN = sqlEvrakStokSatirDetay(sqlSatirlar, nextEv, stokAra).length;
      const faturaSatirIdOrtak = String(p.k?.id ?? "").trim();
      const miktarOrtak = Number(p.miktar) || 0;

      if (prevN > 0 && nextN === 0) {
        const gTek = sthGuidEvraktaZorlaBul(
          paketler,
          pi,
          prevEv,
          stokAra,
          sqlSatirlar,
          kullanilanSthGuid,
          guidToEvrak,
          miktarOrtak,
          faturaSatirIdOrtak,
        );
        if (
          gTek &&
          ata(
            gTek,
            `stok yalnız ${evrakAnahtariEtiket(prevEv)} irsaliyesinde (Sql ${prevN} hareket)`,
          )
        )
          continue;
      }
      if (nextN > 0 && prevN === 0) {
        const gTek = sthGuidEvraktaZorlaBul(
          paketler,
          pi,
          nextEv,
          stokAra,
          sqlSatirlar,
          kullanilanSthGuid,
          guidToEvrak,
          miktarOrtak,
          faturaSatirIdOrtak,
        );
        if (
          gTek &&
          ata(
            gTek,
            `stok yalnız ${evrakAnahtariEtiket(nextEv)} irsaliyesinde (Sql ${nextN} hareket)`,
          )
        )
          continue;
      }

      const adPrev = sthGuidAdaylariEvrakta(
        sqlSatirlar,
        stokAra,
        kullanilanSthGuid,
        prevEv,
      );
      const adNext = sthGuidAdaylariEvrakta(
        sqlSatirlar,
        stokAra,
        kullanilanSthGuid,
        nextEv,
      );
      if (adPrev.length === 1 && adNext.length === 0) {
        if (ata(adPrev[0], `stok yalnızca önceki irsaliyede (${evrakAnahtariEtiket(prevEv)})`))
          continue;
      } else if (adNext.length === 1 && adPrev.length === 0) {
        if (ata(adNext[0], `stok yalnızca sonraki irsaliyede (${evrakAnahtariEtiket(nextEv)})`))
          continue;
      } else if (adPrev.length === 1 && adNext.length === 1 && adPrev[0] === adNext[0]) {
        if (ata(adPrev[0], "komşu irsaliyeler farklı etiket; tek ortak hareket GUID")) continue;
      } else if (adPrev.length >= 1 && adNext.length >= 1) {
        const faturaSatirId = String(p.k?.id ?? "").trim();
        const miktar = Number(p.miktar) || 0;
        const gMikPrev = sthGuidMiktarSatirIleBul(
          sqlSatirlar,
          prevEv,
          stokAra,
          miktar,
          faturaSatirId,
          kullanilanSthGuid,
        );
        if (
          gMikPrev &&
          ata(gMikPrev, `miktar/satır no ile ${evrakAnahtariEtiket(prevEv)}`)
        )
          continue;
        const gMikNext = sthGuidMiktarSatirIleBul(
          sqlSatirlar,
          nextEv,
          stokAra,
          miktar,
          faturaSatirId,
          kullanilanSthGuid,
        );
        if (
          gMikNext &&
          ata(gMikNext, `miktar/satır no ile ${evrakAnahtariEtiket(nextEv)}`)
        )
          continue;
        atlandi.push({
          satirNo: sn,
          stok: stokAra,
          neden: `belirsiz (${evrakAnahtariEtiket(prevEv)} ve ${evrakAnahtariEtiket(nextEv)}’de birden fazla aday)`,
        });
        continue;
      }

      const gKurt = guidYanlisStoktanKurtar(
        paketler,
        pi,
        stokAra,
        [prevEv, nextEv],
        sqlSatirlar,
        kullanilanSthGuid,
        guidToEvrak,
      );
      if (gKurt && ata(gKurt, "yanlış stok/evrak eşlemesinden GUID kurtarıldı")) continue;

      const faturaSatirIdSinir = String(p.k?.id ?? "").trim();
      const miktarSinir = Number(p.miktar) || 0;
      const gMikPrevSinir = sthGuidMiktarSatirIleBul(
        sqlSatirlar,
        prevEv,
        stokAra,
        miktarSinir,
        faturaSatirIdSinir,
        kullanilanSthGuid,
      );
      if (
        gMikPrevSinir &&
        ata(gMikPrevSinir, `sınır: miktar/satır no ${evrakAnahtariEtiket(prevEv)}`)
      )
        continue;
      const gMikNextSinir = sthGuidMiktarSatirIleBul(
        sqlSatirlar,
        nextEv,
        stokAra,
        miktarSinir,
        faturaSatirIdSinir,
        kullanilanSthGuid,
      );
      if (
        gMikNextSinir &&
        ata(gMikNextSinir, `sınır: miktar/satır no ${evrakAnahtariEtiket(nextEv)}`)
      )
        continue;

      const gSinirPrev = sthGuidOrdinalSinirda(
        paketler,
        pi,
        prevEv,
        stokAra,
        sqlSatirlar,
        kullanilanSthGuid,
        guidToEvrak,
        "geri",
      );
      if (
        gSinirPrev &&
        ata(
          gSinirPrev,
          `iki irsaliye sınırı — önceki blok (${evrakAnahtariEtiket(prevEv)}), aynı stok sıra eşlemesi`,
        )
      )
        continue;

      const gSinirNext = sthGuidOrdinalSinirda(
        paketler,
        pi,
        nextEv,
        stokAra,
        sqlSatirlar,
        kullanilanSthGuid,
        guidToEvrak,
        "ileri",
      );
      if (
        gSinirNext &&
        ata(
          gSinirNext,
          `iki irsaliye sınırı — sonraki blok (${evrakAnahtariEtiket(nextEv)}), aynı stok sıra eşlemesi`,
        )
      )
        continue;
    }

    if (prevEv && !nextEv) {
      const g = sthGuidSqlSatirlardanBulEvrakta(
        sqlSatirlar,
        stokAra,
        kullanilanSthGuid,
        prevEv,
        miktarPaket,
      );
      if (g && ata(g, `yalnız önceki komşu irsaliye (${evrakAnahtariEtiket(prevEv)})`))
        continue;
    }
    if (!prevEv && nextEv) {
      const g = sthGuidSqlSatirlardanBulEvrakta(
        sqlSatirlar,
        stokAra,
        kullanilanSthGuid,
        nextEv,
        miktarPaket,
      );
      if (g && ata(g, `yalnız sonraki komşu irsaliye (${evrakAnahtariEtiket(nextEv)})`))
        continue;
    }

    const miktarTara = Number(p.miktar) || 0;
    const faturaIdTara = String(p.k?.id ?? "").trim();
    const tarama = sthGuidSqlEvrakTaramasi(
      paketler,
      pi,
      stokAra,
      sqlSatirlar,
      kullanilanSthGuid,
      guidToEvrak,
      irsaliyeListe,
      miktarTara,
      faturaIdTara,
    );
    if (
      tarama &&
      ata(
        tarama.g,
        `stok ${evrakAnahtariEtiket(tarama.evrakKey)} evrakında (komşu evrakta Sql satırı yoktu)`,
      )
    )
      continue;

    const gHavuz = sthGuidSqlSatirlardanBul(
      sqlSatirlar,
      stokAra,
      kullanilanSthGuid,
      miktarPaket,
    );
    if (gHavuz && ata(gHavuz, "Sql havuzunda kalan kullanılmamış stok hareketi (komşu kuralı yetmedi)"))
      continue;

    let neden = "Sql’de bu stok için kullanılmamış sth_Guid yok";
    if (!prevG && !nextG) neden = "komşu satırda da GUID yok";
    else if (prevEv || nextEv) {
      if (prevEv && nextEv && prevEv !== nextEv) {
        const pN = sqlEvrakStokSatirDetay(sqlSatirlar, prevEv, stokAra).length;
        const nN = sqlEvrakStokSatirDetay(sqlSatirlar, nextEv, stokAra).length;
        neden = `komşular farklı irsaliye (${evrakAnahtariEtiket(prevEv)} / ${evrakAnahtariEtiket(nextEv)}); kullanılabilir GUID yok (Sql «${stokAra}»: ${pN} + ${nN} hareket)`;
      } else if (prevEv || nextEv) {
        const evEt = evrakAnahtariEtiket(prevEv || nextEv);
        const evKey = prevEv || nextEv;
        const sqlN = evKey
          ? sqlEvrakStokSatirDetay(sqlSatirlar, evKey, stokAra).length
          : 0;
        const mkBar = ebBarkodGibiMi(stokAra)
          ? stokBarkoddanMikroKod(stokAra)
          : "";
        const tumSayim = sqlStokEvrakSayimlari(sqlSatirlar, stokAra);
        const diger = [...tumSayim.entries()]
          .filter(([e, n]) => n > 0 && e !== evKey)
          .map(([e, n]) => `${evrakAnahtariEtiket(e)}:${n}`)
          .join(", ");
        if (tumSayim.size === 0) {
          neden = `komşu irsaliye ${evEt}; Sql yanıtında hiçbir evrakta «${stokAra}» yok${mkBar && mkBar !== stokAra ? ` (Mikro: ${mkBar})` : ""}`;
        } else if (diger) {
          neden = `komşu ${evEt} Sql’de ${sqlN} satır; stok şurada: ${diger} — kullanılabilir GUID kalmadı`;
        } else {
          neden = `komşu irsaliye ${evEt}; Sql’de ${sqlN} «${stokAra}» hareketi${mkBar && mkBar !== stokAra ? ` (Mikro: ${mkBar})` : ""} — boş GUID yok`;
        }
      }
    } else if (prevG || nextG) {
      neden =
        "komşu GUID var ama irsaliye seri/sıra Sql’den çözülemedi (çoklu irsaliye; evrak eşlemesi eksik)";
    }
    atlandi.push({ satirNo: sn, stok: stokAra, neden });
    islemAdimlari.push(`[GUID boşluk] Satır ${sn} atlandı: «${stokAra}» — ${neden}.`);
  }
  return atlandi;
}
/* ========== IRSALIYE_GUID_BOSLUK_DOLDUR sonu ========== */

/**
 * Faturada eşleşmeyen Sql irsaliye satırlarını sil.
 * Birincil: IrsaliyeSatirSilV2 — yedek: DahiliStokHareketGuidSilV2.
 */
const IRSALIYE_FAZLA_SATIR_SIL_AKTIF = true;

/**
 * @param {{
 *   auth: { kullaniciKodu: string, sifre: string, calismaYili: number },
 *   sth_Guids: string[],
 *   apiUrl: string,
 *   apiEtiket: string,
 * }} p
 * @returns {Promise<{ basarili: boolean, silinenAdet: number, hata?: string, yanit?: unknown }>}
 */
async function irsaliyeGuidListesiSilApiCagir(p) {
  const { auth, sth_Guids, apiUrl, apiEtiket } = p;
  try {
    const resp = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: auth.kullaniciKodu,
        sifre: auth.sifre,
        calismaYili: auth.calismaYili,
        sth_Guids,
      }),
    });
    const son = await resp.json().catch(() => ({}));
    if (!son?.basarili) {
      const hata =
        mikroApiJsonHataMetni(son) ||
        String(son.hata || `${apiEtiket} başarısız.`).slice(0, 320);
      return { basarili: false, silinenAdet: 0, hata, yanit: son };
    }
    return {
      basarili: true,
      silinenAdet: Number(son.silinenAdet) || sth_Guids.length,
      yanit: son,
    };
  } catch (e) {
    return {
      basarili: false,
      silinenAdet: 0,
      hata: String(e?.message || e),
    };
  }
}

/**
 * @param {{
 *   auth: { kullaniciKodu: string, sifre: string, calismaYili: number },
 *   sqlSatirlar: unknown[],
 *   kullanilanSthGuid: Set<string>,
 *   irsaliyeListe: string[],
 *   irsaliyeSatirPaketleri: { miktar: number, canonStok?: string, xmlStok?: string }[],
 *   islemAdimlari: string[],
 * }} ctx
 * @returns {Promise<{ silinen: number, guidler: string[], hata?: string, api?: string }>}
 */
async function irsaliyeFazlaSqlSatirlariSil(ctx) {
  const {
    auth,
    sqlSatirlar,
    kullanilanSthGuid,
    irsaliyeListe,
    islemAdimlari,
  } = ctx;
  if (!IRSALIYE_FAZLA_SATIR_SIL_AKTIF) {
    return { silinen: 0, guidler: [] };
  }
  if (!auth?.kullaniciKodu || !Array.isArray(sqlSatirlar) || !sqlSatirlar.length) {
    return { silinen: 0, guidler: [] };
  }

  /** @type {Set<string>} */
  const izinliEvrak = new Set();
  for (const no of irsaliyeListe || []) {
    const p = irsaliyeSeriSiraParse(no);
    if (p) izinliEvrak.add(`${String(p.seri).toUpperCase()}|${Math.trunc(p.sira)}`);
  }
  if (!izinliEvrak.size) return { silinen: 0, guidler: [] };

  // Eşleşmemiş = fazla: stok faturada olsa bile kullanılmayan GUID silinir
  // (aynı stokla eklenmiş çift satır / kod değişimi sonrası orphan).
  /** @type {{ guid: string, stok: string, evrakEtiket: string }[]} */
  const adaylar = [];
  for (const row of sqlSatirlar) {
    const rec = /** @type {Record<string, unknown>} */ (row);
    const guid = mikroSatirGuidNormalize(rec.sth_Guid ?? rec.STH_GUID ?? "");
    if (!guid || kullanilanSthGuid.has(guid)) continue;
    const ev = mikroSqlSatirEvrakAnahtari(rec);
    if (!ev || !izinliEvrak.has(ev)) continue;
    const stok = String(rec.sth_stok_kod ?? rec.sth_Stok_Kod ?? "").trim() || "—";
    adaylar.push({
      guid,
      stok,
      evrakEtiket: evrakAnahtariEtiket(ev),
    });
  }

  if (!adaylar.length) return { silinen: 0, guidler: [] };

  const ozet = adaylar
    .slice(0, 6)
    .map((a) => `«${a.stok}» (${a.evrakEtiket}, ${a.guid.slice(0, 8)}…)`)
    .join("; ");
  islemAdimlari.push(
    `[Fazla Sql satır] ${adaylar.length} kalem faturaya atanmadı — IrsaliyeSatirSilV2 denenecek: ${ozet}${adaylar.length > 6 ? "…" : ""}.`,
  );

  /** @type {string[]} */
  const guidler = adaylar.map((a) => a.guid);

  const birincil = await irsaliyeGuidListesiSilApiCagir({
    auth,
    sth_Guids: guidler,
    apiUrl: irsaliyeSatirSilApiUrl(),
    apiEtiket: "IrsaliyeSatirSilV2",
  });
  /** @param {string} apiAd */
  function silinenAdimlariYaz(apiAd) {
    for (const a of adaylar) {
      islemAdimlari.push(
        `[Fazla Sql satır] silindi — stok=${a.stok}, evrak=${a.evrakEtiket}, sth_Guid=${a.guid}, api=${apiAd}`,
      );
    }
    islemAdimlari.push(
      `  ${apiAd} OK: ${adaylar.length} satır silindi (Mikro SqlVeri yenilenmeli).`,
    );
  }

  if (birincil.basarili) {
    silinenAdimlariYaz("IrsaliyeSatirSilV2");
    return {
      silinen: birincil.silinenAdet,
      guidler,
      api: "IrsaliyeSatirSilV2",
    };
  }

  islemAdimlari.push(
    `  IrsaliyeSatirSilV2 reddi: ${birincil.hata || "bilinmeyen"} — DahiliStokHareketGuidSilV2 yedek deneniyor…`,
  );

  const yedek = await irsaliyeGuidListesiSilApiCagir({
    auth,
    sth_Guids: guidler,
    apiUrl: dahiliStokHareketGuidSilApiUrl(),
    apiEtiket: "DahiliStokHareketGuidSilV2",
  });
  if (yedek.basarili) {
    silinenAdimlariYaz("DahiliStokHareketGuidSilV2");
    return {
      silinen: yedek.silinenAdet,
      guidler,
      api: "DahiliStokHareketGuidSilV2",
    };
  }

  const hata = yedek.hata || birincil.hata || "satır silinemedi";
  islemAdimlari.push(`  GuidSil reddi: ${hata}`);
  if (/faturas[ıi]\s*kesilmi[sş]/i.test(hata)) {
    islemAdimlari.push(
      "  Not: İrsaliye faturaya bağlandıysa Mikro satır silemez; fazla kalemi Jump’tan irsaliye faturası kesilmeden önce kaldırın veya Mikro’da evrak kilidini çözün.",
    );
  }
  return { silinen: 0, guidler, hata };
}

/**
 * @param {string} guid
 * @param {ReturnType<typeof ublSatirOku>[]} satirlar
 */
function asistanKalemCacheKaydet(guid, satirlar) {
  const g = String(guid || "").trim();
  if (!g || !Array.isArray(satirlar) || satirlar.length === 0) return;
  asistanKalemCache.set(g, satirlar);
}

/** API bağlamında tek satırı küçültür (token sınırı). */
function asistanKalemDarSatir(s) {
  const kdv = Array.isArray(s.kdvOranlari) ? s.kdvOranlari.join(", ") : "";
  return {
    sira: String(s.id || "").trim(),
    urun: String(s.urun || "").trim().slice(0, 160),
    stokKodu: String(s.stokKodu || "").trim().slice(0, 48),
    miktar: String(s.qty || "").trim(),
    birim: String(s.birim || "").trim(),
    birimFiyat: String(s.bFiyat || "").trim(),
    birimPara: String(s.bPara || "").trim(),
    satirTutari: String(s.tutar || "").trim(),
    satirPara: String(s.tutarPara || "").trim(),
    kdvOranlariYuzde: kdv,
    satirVergiTutari: String(s.satirVergiTutari || "").trim(),
    satirVergiPara: String(s.satirVergiPara || "").trim(),
  };
}

/**
 * Listede görünen (liste dışı olmayan) kartların GUID sırası.
 * @returns {string[]}
 */
function asistanListeIciGuidSirasi() {
  /** @type {string[]} */
  const out = [];
  for (const kont of tumFaturaGridKonteynerleri()) {
    for (const art of kont.querySelectorAll("article.fatura-kart")) {
      if (art.dataset.listeDisi === "1" || art.hidden) continue;
      const guid = String(art.dataset.guid || "").trim();
      if (guid && !out.includes(guid)) out.push(guid);
    }
  }
  return out;
}

/**
 * e-Faturada sık görülen irsaliye no biçimi (örn. CBC-101302)
 * @param {string} id
 */
function irsaliyeNoFormu(id) {
  return /^[A-Za-z]{2,8}-\d{2,}$/.test(String(id || "").trim());
}

/** XML matbu irsaliye no → seri/sıra (örn. SBE63-1140699). */
function irsaliyeSeriSiraParse(irsaliyeNo) {
  const t = String(irsaliyeNo ?? "").trim();
  const m = /^([A-Za-z0-9]{1,24})-(\d{1,9})$/.exec(t);
  if (!m) return null;
  const sira = Number.parseInt(m[2], 10);
  if (!Number.isFinite(sira) || sira < 0) return null;
  return { seri: m[1], sira };
}

/** @param {string} s */
function irsaliyeNoNormalizeEsle(s) {
  return String(s || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
}

/**
 * Liste içindeki matbu irsaliye no ile eşleşen kanonik değeri döner.
 * @param {string} ham
 * @param {string[]} irsaliyeListe
 */
function irsaliyeNoListedeEsles(ham, irsaliyeListe) {
  const n = irsaliyeNoNormalizeEsle(ham);
  if (!n || !Array.isArray(irsaliyeListe)) return "";
  const nTire = n.replace(/-/g, "");
  for (const x of irsaliyeListe) {
    const xn = irsaliyeNoNormalizeEsle(x);
    if (!xn) continue;
    if (xn === n || xn.replace(/-/g, "") === nTire) return String(x).trim();
  }
  return "";
}

/**
 * InvoiceLine içindeki Despatch/Receipt / irsaliye AdditionalDocumentReference ID’leri.
 * @param {Element} line
 * @returns {string[]}
 */
function ublSatirIrsaliyeNolari(line) {
  /** @type {string[]} */
  const out = [];
  if (!line) return out;
  const walk = (node) => {
    for (const c of node.children || []) {
      const ln = c.localName;
      if (
        ln === "DespatchDocumentReference" ||
        ln === "ReceiptDocumentReference"
      ) {
        const id = cocukMetinLocal(c, "ID");
        if (id && String(id).trim()) out.push(String(id).trim());
      } else if (ln === "AdditionalDocumentReference") {
        const idVal = cocukMetinLocal(c, "ID");
        if (
          idVal &&
          (irsaliyeOlarakIsaretlendi(c) || irsaliyeNoFormu(idVal))
        ) {
          out.push(String(idVal).trim());
        }
      }
      walk(c);
    }
  };
  walk(line);
  return out;
}

/**
 * Sql 0 (irsaliye bulunamadı) + çoklu matbu: satır→irsaliye eşlemesi.
 * Her pozitif miktarlı satırda Despatch ref olmalı ve belge listesinde olmalı.
 * @param {Element[]} satirEl
 * @param {string[]} irsaliyeListe
 * @returns {{ ok: true, gruplar: Map<string, Element[]> } | { ok: false, hata: string }}
 */
function irsaliyeKaydetCokluSatirGrupla(satirEl, irsaliyeListe) {
  /** @type {Map<string, Element[]>} */
  const gruplar = new Map();
  /** @type {number[]} */
  const eslesmeyen = [];
  const lines = Array.isArray(satirEl) ? satirEl : [];
  for (let i = 0; i < lines.length; i++) {
    const el = lines[i];
    const k = ublSatirOku(el);
    const miktarF = ebSatirSayiyaCevir(k.qty);
    const miktar =
      miktarF != null && Number.isFinite(miktarF) ? miktarF : 0;
    if (!(miktar > 0)) continue;
    const refs = ublSatirIrsaliyeNolari(el);
    let hedef = "";
    for (const r of refs) {
      hedef = irsaliyeNoListedeEsles(r, irsaliyeListe);
      if (hedef) break;
    }
    if (!hedef) {
      eslesmeyen.push(i + 1);
      continue;
    }
    if (!gruplar.has(hedef)) gruplar.set(hedef, []);
    gruplar.get(hedef)?.push(el);
  }
  if (eslesmeyen.length > 0) {
    const ornek = eslesmeyen.slice(0, 8).join(", ");
    return {
      ok: false,
      hata:
        `Çoklu irsaliye + Mikro’da kayıt yok (irsaliye bulunamadı): ${eslesmeyen.length} kalemde satır bazlı DespatchDocumentReference eşleşmedi` +
        ` (ör. satır ${ornek}${eslesmeyen.length > 8 ? "…" : ""}). ` +
        `Kalem→irsaliye bağı yoksa otomatik IrsaliyeKaydet yapılamaz.`,
    };
  }
  if (gruplar.size === 0) {
    return {
      ok: false,
      hata: "Çoklu irsaliye Kaydet: pozitif miktarlı kalem yok.",
    };
  }
  return { ok: true, gruplar };
}

/**
 * Yalnızca Mikro’da eksik olan irsaliye nolarına ait fatura satırlarını gruplar.
 * Var olan irsaliyedeki kalemlere dokunulmaz; yanlış belgeye ekleme olmaz.
 * @param {Element[]} satirEl
 * @param {string[]} eksikIrsaliyeListe
 * @returns {Map<string, Element[]>}
 */
function irsaliyeEksikBelgelerIcinSatirGrupla(satirEl, eksikIrsaliyeListe) {
  /** @type {Map<string, Element[]>} */
  const gruplar = new Map();
  const eksik = Array.isArray(eksikIrsaliyeListe) ? eksikIrsaliyeListe : [];
  if (!eksik.length) return gruplar;
  const lines = Array.isArray(satirEl) ? satirEl : [];
  for (let i = 0; i < lines.length; i++) {
    const el = lines[i];
    const k = ublSatirOku(el);
    const miktarF = ebSatirSayiyaCevir(k.qty);
    const miktar =
      miktarF != null && Number.isFinite(miktarF) ? miktarF : 0;
    if (!(miktar > 0)) continue;
    const refs = ublSatirIrsaliyeNolari(el);
    let hedef = "";
    for (const r of refs) {
      hedef = irsaliyeNoListedeEsles(r, eksik);
      if (hedef) break;
    }
    if (!hedef) continue;
    if (!gruplar.has(hedef)) gruplar.set(hedef, []);
    gruplar.get(hedef)?.push(el);
  }
  return gruplar;
}

/**
 * Fatura irsaliye listesinde Mikro Sql’de karşılığı olmayan belgeler.
 * @param {string[]} irsaliyeListe
 * @param {unknown[]} sqlSatirlar
 * @returns {string[]}
 */
/**
 * Çoklu irsaliyeli faturada Mikro’da KESİN olmayan irsaliyeler.
 * Seri/sıra sunucudaki `irsaliyeSeriSiraParse` ile aynı çözülür (SBE198-201 → SBE198 / 201).
 * Sunucu satırları sth_belge_no ile de bulabildiği (ve belge no alanını döndürmediği) için,
 * listedeki hiçbir irsaliyeye ait olmayan Mikro evrakları «belge no ile bulunmuş olabilir» sayılır;
 * eksik sayısı bu evrak sayısını aşmıyorsa belirsizdir → boş döner (akış durdurulmaz).
 * @param {string[]} irsaliyeListe
 * @param {unknown[]} sqlSatirlar
 * @returns {string[]}
 */
function cokluIrsaliyeKesinEksikleriBul(irsaliyeListe, sqlSatirlar) {
  const liste = (Array.isArray(irsaliyeListe) ? irsaliyeListe : [])
    .map((x) => String(x ?? "").trim())
    .filter(Boolean);
  const rows = Array.isArray(sqlSatirlar) ? sqlSatirlar : [];
  /** @type {Set<string>} */
  const mikroEvraklar = new Set();
  for (const ham of rows) {
    const k = mikroSqlSatirEvrakAnahtari(/** @type {Record<string, unknown>} */ (ham));
    if (k) mikroEvraklar.add(k);
  }
  /** @type {Set<string>} */
  const listeAnahtarlari = new Set();
  /** @type {string[]} */
  const eslesmeyen = [];
  for (const ir of liste) {
    const p = irsaliyeSeriSiraParse(ir);
    const k = p ? `${p.seri.toUpperCase()}|${p.sira}` : "";
    if (k) listeAnahtarlari.add(k);
    if (!k || !mikroEvraklar.has(k)) eslesmeyen.push(ir);
  }
  if (eslesmeyen.length === 0) return [];
  const sahipsizEvrak = [...mikroEvraklar].filter((k) => !listeAnahtarlari.has(k)).length;
  return eslesmeyen.length > sahipsizEvrak ? eslesmeyen : [];
}

/**
 * Çoklu irsaliyede TEK eksik belge için kalem ayırma.
 * Fatura satırları Mikro’da duran irsaliye satırlarıyla stok + miktar üzerinden birebir eşlenir;
 * eşlenmeyen fatura satırları eksik irsaliyenin kalemleridir.
 * Mikro’daki satırlardan biri bile eşlenemezse (miktar/stok farkı, fazla satır) ayırma kesin
 * değildir → ok:false (tahmin yapılmaz).
 * @param {Element[]} satirEl
 * @param {unknown[]} sqlSatirlar
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: number }} auth
 * @returns {Promise<{ ok: true, kalanSatirEl: Element[], eslesen: number } | { ok: false, neden: string }>}
 */
async function cokluEksikIrsaliyeKalemleriniAyir(satirEl, sqlSatirlar, auth) {
  const rows = (Array.isArray(sqlSatirlar) ? sqlSatirlar : []).map(
    (r) => /** @type {Record<string, unknown>} */ (r),
  );
  /** @type {Set<number>} */
  const kullanildi = new Set();
  /** @type {Element[]} */
  const kalanSatirEl = [];
  for (const el of satirEl) {
    const k = ublSatirOku(el);
    const miktarF = ebSatirSayiyaCevir(k.qty);
    const miktar = miktarF != null && Number.isFinite(miktarF) ? miktarF : 0;
    if (!(miktar > 0)) continue;
    const xmlStok = String(k.stokKodu || "").trim() || urundenStokKoduYedek(k.urun);
    const stokOz = await stokOzetiFaturaKaleminden(k, auth);
    let canonStok = String(stokOz.sto_kod || xmlStok || "").trim();
    if (ebBarkodGibiMi(canonStok)) {
      const mkBar = stokBarkoddanMikroKod(canonStok);
      if (mkBar) canonStok = mkBar;
    }
    let bulunan = -1;
    for (let i = 0; i < rows.length; i++) {
      if (kullanildi.has(i)) continue;
      const kod = String(rows[i].sth_stok_kod ?? rows[i].STH_STOK_KOD ?? "");
      const m = Number(rows[i].sth_miktar ?? rows[i].STH_MIKTAR);
      if (!Number.isFinite(m) || Math.abs(m - miktar) > 0.0005) continue;
      if (sqlStokKoduEslesir(canonStok, kod) || sqlStokKoduEslesir(xmlStok, kod)) {
        bulunan = i;
        break;
      }
    }
    if (bulunan >= 0) kullanildi.add(bulunan);
    else kalanSatirEl.push(el);
  }
  const eslesmeyenMikro = rows.length - kullanildi.size;
  if (eslesmeyenMikro > 0) {
    return {
      ok: false,
      neden: `Mikro’daki mevcut irsaliyelerde faturayla birebir eşleşmeyen ${eslesmeyenMikro} satır var; eksik irsaliyenin kalemleri kesin ayrılamadı.`,
    };
  }
  if (kalanSatirEl.length === 0) {
    return { ok: false, neden: "Eksik irsaliyeye ait kalem bulunamadı." };
  }
  return { ok: true, kalanSatirEl, eslesen: kullanildi.size };
}

function irsaliyeMikrodaOlmayanlariListele(irsaliyeListe, sqlSatirlar) {
  const map = mikroIrsaliyeEvrakMapOlustur(irsaliyeListe, sqlSatirlar);
  return (Array.isArray(irsaliyeListe) ? irsaliyeListe : [])
    .map((x) => String(x ?? "").trim())
    .filter((ir) => ir && !map[ir]);
}

/**
 * Mikro'da irsaliye belgesi yokken / GUID eşleşmezken IrsaliyeKaydetV2 ile oluşturur.
 * StokKaydet gibi kullanıcı onay modalı zorunlu; toplu kabulde önce sona ertelenir.
 * @param {{
 *   auth: { kullaniciKodu: string, sifre: string, calismaYili: number },
 *   irsaliyeNo: string,
 *   siparisHam: string,
 *   issueDateIso: string,
 *   satirEl: Element[],
 *   durum: HTMLElement | null,
 *   islemAdimlari: string[],
 *   card?: HTMLElement | null,
 *   baglam?: string,
 * }} p
 * @returns {Promise<{ basarili: boolean, hata?: string, satirAdet?: number, iptal?: boolean }>}
 */
async function irsaliyeMikrodaYoksaKaydet(p) {
  const irsaliyeNo = String(p.irsaliyeNo || "").trim();
  const parsed = irsaliyeSeriSiraParse(irsaliyeNo);
  if (!parsed) {
    return {
      basarili: false,
      hata: `İrsaliyeKaydet: «${irsaliyeNo}» SERI-SIRA biçiminde değil.`,
    };
  }

  /** @type {Record<string, unknown>[]} */
  const satirlar = [];
  for (let i = 0; i < p.satirEl.length; i++) {
    const k = ublSatirOku(p.satirEl[i]);
    const miktarF = ebSatirSayiyaCevir(k.qty);
    const miktar =
      miktarF != null && Number.isFinite(miktarF) ? miktarF : 0;
    if (!(miktar > 0)) continue;

    const xmlStok =
      String(k.stokKodu || "").trim() || urundenStokKoduYedek(k.urun);
    const stokOz = await stokOzetiFaturaKaleminden(k, p.auth);
    let canonStok = String(stokOz.sto_kod || xmlStok || "").trim();
    if (ebBarkodGibiMi(canonStok)) {
      const mkBar = stokBarkoddanMikroKod(canonStok);
      if (mkBar) canonStok = mkBar;
    }
    const stokKod = irsaliyeEklemeStokKodu(canonStok, xmlStok);
    if (!stokKod) continue;

    const hedef = irsaliyeFaturaSatirDegerleri(k, miktar);
    const vergi = irsaliyeFaturaSatirVergiHedefi(k);
    const kdvYuzde = satirKdvYuzdeCoz(k, 1);
    const vergiPntr = mikroKdvVergiPntrHaritasi[kdvYuzde];

    /** @type {Record<string, unknown>} */
    const satir = {
      sth_stok_kod: stokKod,
      sth_miktar: miktar,
      sth_tutar: hedef?.tutarHaric ?? miktar,
      ...(hedef?.birimFiyat != null
        ? { sth_birimfiyat: hedef.birimFiyat }
        : {}),
      ...(vergi != null ? { sth_vergi: vergi } : {}),
      ...(Number.isFinite(vergiPntr) && vergiPntr > 0
        ? { sth_vergi_pntr: vergiPntr }
        : {}),
      ...(p.issueDateIso
        ? { sth_tarih: isoTarihTrSlash(p.issueDateIso) }
        : {}),
    };
    satirlar.push(satir);

    if (p.durum) {
      p.durum.textContent = `İrsaliyeKaydet taslak: satır ${satirlar.length} / ${p.satirEl.length}…`;
    }
  }

  if (satirlar.length === 0) {
    return {
      basarili: false,
      hata: "İrsaliyeKaydet: gönderilecek pozitif miktarlı kalem yok.",
    };
  }

  const girisDepo = irsaliyeGirisDepoFaturadan({
    card: p.card,
    siparisHam: p.siparisHam,
    irsaliyeNos: [irsaliyeNo],
  });

  /** @type {Record<string, unknown>} */
  const taslak = {
    irsaliyeNo,
    siparisHam: p.siparisHam || "",
    sth_cari_kodu: MIKRO_KAPAYAN_CARI_KOD || "",
    /** p.depoSecimZorunlu: şube bilinmiyor → boş; onay ekranında kullanıcı seçer. */
    sth_giris_depo_no: p.depoSecimZorunlu ? "" : girisDepo,
    sth_cikis_depo_no: 1,
    sth_evraktip: "13",
    sth_tip: "0",
    sth_normal_iade: "0",
    sth_cins: "0",
    satirlar,
  };

  p.islemAdimlari.push(
    `[İrsaliyeKaydet] «${irsaliyeNo}» → onay bekleniyor (${parsed.seri}-${parsed.sira}, ${satirlar.length} kalem, depo=${girisDepo}).`,
  );
  if (p.durum) {
    p.durum.textContent = `İrsaliyeKaydet onay bekleniyor (${irsaliyeNo})…`;
    p.durum.classList.remove("fatura-kart-irsaliye-durum-hata");
  }

  /** p.otomatikOnay: onay penceresi açılmaz, taslak olduğu gibi gönderilir (çoklu irsaliyede tek eksik belge). */
  const onaySon = p.otomatikOnay
    ? { onaylandi: true, govde: taslak }
    : await irsaliyeKaydetOnayModalBekle(taslak, {
      baglam:
        p.baglam ||
        `Mikro irsaliye kaydı gerekli («${irsaliyeNo}»). Alanları kontrol edip onaylayın; sth_evraktip=13, sth_tip/cins/iade=0, giriş depo şubeye göre.`,
      depoSecimZorunlu: p.depoSecimZorunlu === true,
    });
  if (!onaySon.onaylandi) {
    const iptalMesaj =
      onaySon.iptalMesaj ||
      "İrsaliyeKaydet iptal edildi; fatura oluşturma/kabul durduruldu.";
    p.islemAdimlari.push(`[İrsaliyeKaydet] ${iptalMesaj}`);
    return { basarili: false, iptal: true, hata: iptalMesaj };
  }

  const govde = /** @type {Record<string, unknown>} */ (onaySon.govde || {});
  const satirlarOnay = Array.isArray(govde.satirlar) ? govde.satirlar : satirlar;
  if (p.durum) {
    p.durum.textContent = `IrsaliyeKaydetV2 gönderiliyor (${govde.irsaliyeNo || irsaliyeNo})…`;
  }

  try {
    const r = await fetch(irsaliyeKaydetApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: p.auth.kullaniciKodu,
        sifre: p.auth.sifre,
        calismaYili: p.auth.calismaYili,
        irsaliyeNo: String(govde.irsaliyeNo || irsaliyeNo).trim(),
        siparisHam: String(govde.siparisHam || p.siparisHam || "").trim(),
        issueDateIso: p.issueDateIso,
        sth_cari_kodu: String(govde.sth_cari_kodu || "").trim(),
        sth_giris_depo_no: Number(govde.sth_giris_depo_no) || girisDepo,
        sth_cikis_depo_no: Number(govde.sth_cikis_depo_no) || 1,
        sth_evraktip: String(govde.sth_evraktip ?? "13"),
        sth_tip: String(govde.sth_tip ?? "0"),
        sth_normal_iade: String(govde.sth_normal_iade ?? "0"),
        sth_cins: String(govde.sth_cins ?? "0"),
        satirlar: satirlarOnay,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!j?.basarili) {
      const h =
        typeof j?.hata === "string" && j.hata.trim()
          ? j.hata.trim()
          : "İrsaliyeKaydet reddedildi.";
      p.islemAdimlari.push(`[İrsaliyeKaydet] Red: ${h}`);
      return { basarili: false, hata: h };
    }
    p.islemAdimlari.push(
      `[İrsaliyeKaydet] Tamam — ${j.satirAdet ?? satirlarOnay.length} satır yazıldı (cari ${j.cariKodu || govde.sth_cari_kodu || "—"}, depo ${govde.sth_giris_depo_no ?? girisDepo}).`,
    );
    return {
      basarili: true,
      satirAdet: Number(j.satirAdet) || satirlarOnay.length,
    };
  } catch (e) {
    const h = String(e?.message || e);
    p.islemAdimlari.push(`[İrsaliyeKaydet] İstek hatası: ${h}`);
    return { basarili: false, hata: h };
  }
}

/**
 * SqlVeri irsaliye satırlarından ticari no → Mikro iç evrak (sth_evrakno_*).
 * @param {string[]} irsaliyeListe
 * @param {unknown[]} sqlSatirlar
 * @returns {Record<string, { sth_evrakno_seri: string, sth_evrakno_sira: number, sth_evraktip?: number }>}
 */
function mikroIrsaliyeEvrakMapOlustur(irsaliyeListe, sqlSatirlar) {
  /** @type {Record<string, { sth_evrakno_seri: string, sth_evrakno_sira: number, sth_evraktip?: number }>} */
  const map = {};
  if (!Array.isArray(irsaliyeListe) || !irsaliyeListe.length) return map;
  const rows = Array.isArray(sqlSatirlar) ? sqlSatirlar : [];

  for (const ham of irsaliyeListe) {
    const ticari = String(ham ?? "").trim();
    if (!ticari) continue;
    const ticU = ticari.toUpperCase();
    const ticCompact = ticU.replace(/-/g, "");
    const parsed = ticU.match(/^([A-Z]{2,10})-(\d+)$/);

    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const o = /** @type {Record<string, unknown>} */ (row);
      const belge = String(o.sth_belge_no ?? o.sth_belgeNo ?? "")
        .trim()
        .toUpperCase()
        .replace(/\s+/g, "");
      const rSer = String(o.sth_evrakno_seri ?? "").trim();
      const rSir = Number(o.sth_evrakno_sira);
      const belgeEslesme =
        !!belge &&
        (belge === ticCompact ||
          belge.includes(ticCompact) ||
          ticCompact.includes(belge));
      const seriEslesme =
        !!parsed &&
        rSer.toUpperCase() === String(parsed[1]).toUpperCase() &&
        rSir === Number(parsed[2]);
      if (!belgeEslesme && !seriEslesme) continue;
      if (!rSer || !Number.isFinite(rSir) || rSir < 0) continue;
      const et = Number(o.sth_evraktip);
      map[ticari] = {
        sth_evrakno_seri: rSer,
        sth_evrakno_sira: Math.trunc(rSir),
        ...(Number.isFinite(et) ? { sth_evraktip: Math.trunc(et) } : {}),
      };
      break;
    }
  }
  return map;
}

/**
 * Kabul öncesi Ivme stoklarına eski kart muhasebe şablonunu uygular (#HVO# için vergi alanları da gider).
 * @param {{ stokKodu?: string, urun?: string, miktar?: number }[]} satirOzeti
 * @param {string[]} kabulAdimlari
 */
async function kabulOncesiStokMuhSablonuUygula(satirOzeti, kabulAdimlari) {
  if (!oturum?.auth || !Array.isArray(satirOzeti)) return;
  const seen = new Set();
  for (const s of satirOzeti) {
    const kod = String(s?.stokKodu ?? "").trim();
    if (!kod || kod === "—" || seen.has(kod)) continue;
    seen.add(kod);
    const kdvYuzde = satirKdvYuzdeCoz(s, 1);
    const sk = await mikroStokKaydetSatirdan(
      oturum.auth,
      {
        urun: String(s?.urun ?? ""),
        qty: Number(s?.miktar) || 1,
        kdvOranlari: [kdvYuzde],
        kdvYuzde,
      },
      {
        sto_kod: kod,
        sto_isim: String(s?.urun ?? "").trim() || `Stok ${kod}`,
        kdvYuzde,
      },
    );
    kabulAdimlari.push(
      sk.basarili
        ? `Stok muhasebe (KDV %${kdvYuzde} → 153.01.xxx): «${kod}» güncellendi.`
        : `Stok muhasebe şablonu «${kod}»: ${String(sk.hata || "?").slice(0, 160)}`,
    );
  }
}

/**
 * @param {string} uid
 * @param {string[]} irliste
 * @param {Record<string, unknown>} ctx
 */
async function irsaliyedenFaturaTekBelge(uid, irliste, ctx) {
  const {
    belgeNo,
    gibEvrakIr,
    issueDateIso,
    mikroIrsaliyeEvrakMap,
    kabulAdimlari,
    irsaliyeSatirOzeti,
    stokOnKontrolMuafKodlar: muafCtx = [],
    topluKabulAkisi = false,
  } = ctx;

  if (faturaArifogluMu(uid)) {
    return { basarili: false, hata: ARIFOGLU_YORE_AKISI_KAPALI_MESAJ };
  }

  await kabulOncesiStokMuhSablonuUygula(irsaliyeSatirOzeti, kabulAdimlari);

  const cokluIrsaliye = irliste.length > 1;
  if (cokluIrsaliye) {
    kabulAdimlari.push(
      `${uid.slice(0, 8)}… İrsaliyeden: ${irliste.length} irsaliye tek faturada birleştirilecek (Mikro V17.07A+).`,
    );
  }

  /** @type {Set<string>} */
  const muafSet = new Set();
  stokOnKontrolMuafKodaEkle(muafSet, ...(Array.isArray(muafCtx) ? muafCtx : []));
  stokOnKontrolMuafKodaEkle(
    muafSet,
    ...stokOnKontrolMuafKodlariTopla(uid, /** @type {{ urun?: string, stokKodu?: string }[]} */(irsaliyeSatirOzeti || [])),
  );
  const stokOnKontrolMuafKodlar = [...muafSet];
  if (stokOnKontrolMuafKodlar.length) {
    kabulAdimlari.push(
      `${uid.slice(0, 8)}… Ön kontrol muaf stok(lar) (kart açılmaz): ${stokOnKontrolMuafKodlar.join(", ")}`,
    );
  }

  /** @type {Record<string, unknown>} */
  const govde = {
    kullaniciKodu: oturum.auth.kullaniciKodu,
    sifre: oturum.auth.sifre,
    calismaYili: oturum.auth.calismaYili,
    irsaliyeNos: irliste,
    kapayanHesapKodu: MIKRO_KAPAYAN_CARI_KOD,
    issueDateIso,
    faturaBelgeNo: mikroFaturaBelgeNoBuyukHarf(belgeNo),
    topluKabulAkisi: !!topluKabulAkisi,
    ...(stokOnKontrolMuafKodlar.length
      ? { stokOnKontrolMuafKodlar }
      : {}),
    ...gibTarihAraligiGovdeden(),
    ...(cokluIrsaliye ? { cariIrsaliyeleriBirlestir: true } : {}),
    ...(gibEvrakIr?.seri ? { faturaEvraknoSeri: gibEvrakIr.seri } : {}),
    ...(mikroIrsaliyeEvrakMap && Object.keys(mikroIrsaliyeEvrakMap).length
      ? { mikroIrsaliyeEvrakMap }
      : {}),
  };

  async function birDeneme() {
    const rIr = await fetch(irsaliyedenFaturaOlusturApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(govde),
    });
    let jIr;
    try {
      jIr = await rIr.json();
    } catch {
      jIr = { basarili: false, hata: "İrsaliyeden fatura yanıtı JSON değil." };
    }
    return /** @type {Record<string, unknown>} */ (jIr);
  }

  let iz = await birDeneme();
  const irTesh0 =
    iz.irsaliyedenTeshis != null &&
      typeof iz.irsaliyedenTeshis === "object" &&
      !Array.isArray(iz.irsaliyedenTeshis)
      ? /** @type {Record<string, unknown>} */ (iz.irsaliyedenTeshis)
      : null;
  const hesapHata0 = irTesh0?.hesapKayitYapilamaz === true;
  const ret0 = !iz.basarili
    ? mikroApiJsonHataMetni(iz) || String(iz.hata ?? "").trim()
    : "";

  if (
    !iz.basarili &&
    (hesapHata0 ||
      /153\s+kodlu/i.test(ret0) ||
      /hesaba\s+kayıt\s+yapılamaz/i.test(ret0) ||
      /faturalaştırılamadı/i.test(ret0))
  ) {
    kabulAdimlari.push(
      `${uid.slice(0, 8)}… İrsaliyeden RET — stok muhasebe şablonu yenilenip tekrar deneniyor.`,
    );
    await kabulOncesiStokMuhSablonuUygula(irsaliyeSatirOzeti, kabulAdimlari);
    iz = await birDeneme();
  }

  return iz;
}

/**
 * @param {Element} adr AdditionalDocumentReference
 */
function irsaliyeOlarakIsaretlendi(adr) {
  const tip = cocukMetinLocal(adr, "DocumentType");
  const kod = cocukMetinLocal(adr, "DocumentTypeCode");
  const desc = cocukMetinLocal(adr, "DocumentDescription");
  const birlestir = `${tip} ${kod} ${desc}`.toLocaleLowerCase("tr-TR");
  return (
    birlestir.includes("irsaliye") ||
    birlestir.includes("sevk") ||
    kod.toUpperCase() === "DESPATCH" ||
    kod.toUpperCase() === "IHR"
  );
}

/**
 * UBL Fatura XML'inde irsaliye referanslarını toplar.
 * — DespatchDocumentReference / ReceiptDocumentReference → cbc:ID
 * — AdditionalDocumentReference: tür alanında irsaliye/sevk veya CBC-123 tipi ID
 * @param {Document} doc
 */
function irsaliyeNumaralariniTopla(doc) {
  const seen = new Set();
  const /** @type {string[]} */ out = [];

  function ekle(id) {
    const t = String(id || "").trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    out.push(t);
  }

  const walk = (node) => {
    for (const c of node.children) {
      const ln = c.localName;
      if (
        ln === "DespatchDocumentReference" ||
        ln === "ReceiptDocumentReference"
      ) {
        ekle(cocukMetinLocal(c, "ID"));
      }
      if (ln === "AdditionalDocumentReference") {
        const idVal = cocukMetinLocal(c, "ID");
        if (
          irsaliyeOlarakIsaretlendi(c) ||
          (idVal && irsaliyeNoFormu(idVal))
        ) {
          ekle(idVal);
        }
      }
      walk(c);
    }
  };

  walk(doc.documentElement);
  return out;
}

function irsaliyeGoster(liste) {
  if (!liste.length) {
    irsaliyeSatir.hidden = true;
    irsaliyeSatir.textContent = "";
    return;
  }
  irsaliyeSatir.hidden = false;
  irsaliyeSatir.textContent = `İrsaliye no: ${liste.join(" · ")}`;
}

/**
 * UBL Fatura XML'inde sipariş numaralarını toplar (şube önek eşlemesi için).
 * — OrderReference: ID, SalesOrderID
 * — BuyerReference
 * — AdditionalDocumentReference: sipariş / order / PO türünde
 * @param {Document} doc
 */
function siparisNumaralariniTopla(doc) {
  const seen = new Set();
  const /** @type {string[]} */ out = [];

  function ekle(id) {
    const t = String(id || "").trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    out.push(t);
  }

  const walk = (node) => {
    for (const c of node.children) {
      const ln = c.localName;
      if (ln === "OrderReference") {
        ekle(cocukMetinLocal(c, "ID"));
        ekle(cocukMetinLocal(c, "SalesOrderID"));
      }
      if (ln === "BuyerReference") {
        const tx = (c.textContent || "").trim();
        if (tx) ekle(tx);
      }
      if (ln === "AdditionalDocumentReference") {
        const idVal = cocukMetinLocal(c, "ID");
        const tip = cocukMetinLocal(c, "DocumentType");
        const kod = cocukMetinLocal(c, "DocumentTypeCode");
        const bir = `${tip} ${kod}`.toLocaleLowerCase("tr-TR");
        if (
          idVal &&
          (bir.includes("sipariş") ||
            bir.includes("siparis") ||
            bir.includes("order") ||
            kod.toUpperCase() === "PO")
        ) {
          ekle(idVal);
        }
      }
      walk(c);
    }
  };

  walk(doc.documentElement);
  return out;
}

/**
 * UBL Fatura XML’indeki tüm Note (cbc:Note) metinlerini toplar.
 * PDF’te «Not:» kısmında görünen şube ipuçları (U.Mumcu, E.tepe…) burada gelir.
 * @param {Document} doc
 * @returns {string[]}
 */
function ublNotMetniniTopla(doc) {
  /** @type {string[]} */
  const notlar = [];
  const walk = (node) => {
    for (const c of node.children) {
      if (c.localName === "Note") {
        const t = (c.textContent || "").trim();
        if (t) notlar.push(t);
      }
      walk(c);
    }
  };
  if (doc?.documentElement) walk(doc.documentElement);
  return notlar;
}

/** Türkçe sayı sözcükleri → değer (ASCII normalize edilmiş anahtarlar). */
const TR_SAYI_SOZCUK = {
  sifir: 0, bir: 1, iki: 2, uc: 3, dort: 4, bes: 5, alti: 6, yedi: 7,
  sekiz: 8, dokuz: 9, on: 10, yirmi: 20, otuz: 30, kirk: 40, elli: 50,
  altmis: 60, yetmis: 70, seksen: 80, doksan: 90, yuz: 100, bin: 1000,
  milyon: 1000000, milyar: 1000000000,
};
const TR_SAYI_ANAHTARLAR = Object.keys(TR_SAYI_SOZCUK).sort(
  (a, b) => b.length - a.length,
);

/** Türkçe karakterleri ASCII'ye indirger (yüz→yuz, kırk→kirk). */
function trAsciiIndirgeSayi(s) {
  return String(s ?? "")
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .replace(/İ/g, "i")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c");
}

/**
 * Bitişik yazılmış Türkçe sayı sözcük öbeğini (örn. «yuzyedibindortyuzdoksanyedi»)
 * tam sayıya çevirir. Bilinmeyen harf çıkarsa null döner (güvenli geri düşüş).
 * @param {string} harfler yalnızca a–z
 * @returns {number | null}
 */
function trSayiObekCoz(harfler) {
  const h = String(harfler ?? "");
  if (!h) return 0;
  let i = 0;
  let total = 0;
  let current = 0;
  while (i < h.length) {
    /** @type {string | null} */
    let eslesen = null;
    for (const key of TR_SAYI_ANAHTARLAR) {
      if (h.startsWith(key, i)) {
        eslesen = key;
        break;
      }
    }
    if (!eslesen) return null;
    const v = TR_SAYI_SOZCUK[eslesen];
    if (v === 100) current = (current === 0 ? 1 : current) * 100;
    else if (v >= 1000) {
      total += (current === 0 ? 1 : current) * v;
      current = 0;
    } else current += v;
    i += eslesen.length;
  }
  return total + current;
}

/**
 * Fatura Not metnindeki yazıyla tutarı sayıya çevirir.
 * Örn. «YÜZYEDİBİNDÖRTYÜZDOKSANYEDİ TürkLirası KIRKALTI Kuruştur.» → 107497.46
 * @param {string} metin
 * @returns {number | null}
 */
function notYaziToplamTutar(metin) {
  let t = trAsciiIndirgeSayi(metin);
  if (!/lira/.test(t)) return null; // para yazısı değilse deneme.
  // Sınır sözcüklerini ayraçla değiştir: lira → «@», kuruş → «#».
  t = t
    .replace(/turk\s*lirasi/g, "@")
    .replace(/lirasi/g, "@")
    .replace(/lira/g, "@")
    .replace(/kurustur/g, "#")
    .replace(/kurus/g, "#");
  const atIdx = t.indexOf("@");
  const hashIdx = t.indexOf("#");
  const liraHam = (atIdx >= 0 ? t.slice(0, atIdx) : t).replace(/[^a-z]/g, "");
  const kurusHam = (
    hashIdx >= 0
      ? t.slice(atIdx >= 0 ? atIdx + 1 : 0, hashIdx)
      : ""
  ).replace(/[^a-z]/g, "");
  const lira = trSayiObekCoz(liraHam);
  if (lira == null || !Number.isFinite(lira)) return null;
  let kurus = 0;
  if (kurusHam) {
    const kv = trSayiObekCoz(kurusHam);
    if (kv == null || !Number.isFinite(kv) || kv < 0 || kv > 99) return null;
    kurus = kv;
  }
  if (lira < 0 || lira > 1e10) return null;
  return Math.round((lira + kurus / 100) * 100) / 100;
}

/**
 * Fatura XML'indeki tüm Not metinlerinden yazıyla tutarı çözer.
 * @param {Document} doc
 * @returns {number | null}
 */
function ublNotToplamTutar(doc) {
  for (const not of ublNotMetniniTopla(doc)) {
    const t = notYaziToplamTutar(not);
    if (t != null) return t;
  }
  return null;
}

/** Şube eşleştirme için sadeleştirir: küçük harf + Türkçe karakter ASCII + harf/rakam dışı sil. */
function subeNotNormalize(s) {
  return String(s ?? "")
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/[^a-z0-9]/g, "");
}

/** Not metnindeki şube kısaltması → şube adı eşlemeleri (normalize anahtar). */
const NOT_SUBE_DESENLERI = [
  /* Daha uzun / spesifik anahtarlar önce (maltepe ⊂ maltepe3) */
  { anahtar: "maltepe3", sube: "maltepe 3" },
  { anahtar: "mtepe3", sube: "maltepe 3" },
  { anahtar: "mlt3", sube: "maltepe 3" },
  { anahtar: "maltepe1", sube: "maltepe 1" },
  { anahtar: "mtepe1", sube: "maltepe 1" },
  { anahtar: "mlt1", sube: "maltepe 1" },
  { anahtar: "maltepe", sube: "maltepe 1" },
  { anahtar: "ugurmumcu", sube: "uğur mumcu" },
  { anahtar: "umumcu", sube: "uğur mumcu" },
  { anahtar: "mumcu", sube: "uğur mumcu" },
  { anahtar: "esentepe", sube: "esentepe" },
  { anahtar: "etepe", sube: "esentepe" },
  { anahtar: "soganlik", sube: "soğanlık 2" },
  { anahtar: "sancaktepe", sube: "sancaktepe" },
  { anahtar: "yakacik", sube: "yakacık" },
];

/**
 * Not metninden şube adını çözer (kısaltma → tam ad).
 * @param {string} metin
 * @returns {{ subeAdi: string, eslesen: string, magazaNo: number | null }}
 */
function notMetnindenSubeCoz(metin) {
  const n = subeNotNormalize(metin);
  if (!n) return { subeAdi: "", eslesen: "", magazaNo: null };
  const sirali = [...NOT_SUBE_DESENLERI].sort(
    (a, b) => b.anahtar.length - a.anahtar.length,
  );
  for (const d of sirali) {
    if (n.includes(d.anahtar)) {
      return {
        subeAdi: d.sube,
        eslesen: d.anahtar,
        magazaNo: SUBE_MAGAZA_NO[d.sube] ?? null,
      };
    }
  }
  return { subeAdi: "", eslesen: "", magazaNo: null };
}

/**
 * Şube çözümü: önce SBE öneki (sipariş/irsaliye no), eşleşmezse UBL Not metni.
 * @param {Document} doc
 * @param {string[]} siparisler
 * @param {string[]} irsaliyeler
 * @returns {{ subeAdi: string, magazaNo: number | null, kaynak: "sbe"|"not"|"" }}
 */
function docSubeCozFallback(doc, siparisler, irsaliyeler) {
  const sub = siparislerdenSubeOzeti(siparisler, irsaliyeler);
  if (sub.subeAdi) {
    return { subeAdi: sub.subeAdi, magazaNo: sub.magazaNo, kaynak: "sbe" };
  }
  const notCoz = notMetnindenSubeCoz(ublNotMetniniTopla(doc).join(" | "));
  if (notCoz.subeAdi) {
    return { subeAdi: notCoz.subeAdi, magazaNo: notCoz.magazaNo, kaynak: "not" };
  }
  return { subeAdi: "", magazaNo: null, kaynak: "" };
}

/**
 * Not metnini yapay zekâya gönderip izinli şubelerden birine eşler.
 * SBE öneki ve sabit Not desenleri başarısız olduğunda son çare.
 * @param {string} notMetni
 * @returns {Promise<{ subeAdi: string, magazaNo: number | null } | null>}
 */
async function notSubeAiCoz(notMetni) {
  const metin = String(notMetni || "").trim();
  if (!metin) return null;
  try {
    const r = await fetch(notSubeAiApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        notMetni: metin,
        subeler: Object.keys(SUBE_MAGAZA_NO),
      }),
    });
    const j = await r.json();
    if (!j?.basarili) return null;
    const ad = String(j.subeAdi || "").trim().toLocaleLowerCase("tr-TR");
    if (!ad || !(ad in SUBE_MAGAZA_NO)) return null;
    return { subeAdi: ad, magazaNo: SUBE_MAGAZA_NO[ad] ?? null };
  } catch {
    return null;
  }
}

/**
 * Son çare AI fallback: Not metninden şubeyi çözer, çözülürse kartı ve
 * önbelleği günceller; çözülemezse sunucu terminaline kayıt düşer.
 * @param {string} guid
 * @param {{ irsaliyeler: string[], siparisler: string[], notSube?: { subeAdi: string, magazaNo: number | null } }} ozet
 * @param {string} notMetni
 * @param {HTMLElement | null} art
 */
async function notSubeAiFallbackUygula(guid, ozet, notMetni, art) {
  const ai = await notSubeAiCoz(notMetni);
  if (ai && ai.subeAdi) {
    ozet.notSube = { subeAdi: ai.subeAdi, magazaNo: ai.magazaNo };
    const meta = asistanXmlMetaCache.get(guid);
    if (meta) {
      meta.tahminiSubeAdi = ai.subeAdi;
      meta.tahminiMagazaNo = ai.magazaNo;
    }
    const hedef = art && art.isConnected ? art : kartGuidIleBul(guid);
    if (hedef) kartXmlOzetYaz(hedef, ozet, "tamam");
    void fetch(notSubeLogApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        guid,
        eFaturaID: String(art?.dataset?.efaturaId ?? ""),
        notMetni,
        notSube: ai.subeAdi,
        notAnahtar: "ai",
        sbeSube: "",
      }),
    }).catch(() => { });
    return;
  }
  void fetch(notSubeLogApiUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      guid,
      eFaturaID: String(art?.dataset?.efaturaId ?? ""),
      notMetni,
      notSube: "",
      notAnahtar: "",
      sbeSube: "",
      cozulemedi: true,
      siparisler: ozet.siparisler,
      irsaliyeler: ozet.irsaliyeler,
    }),
  }).catch(() => { });
}

/**
 * Çözümlenmiş UBL’den İvme bağlam önbelleğini doldurur
 * @param {string} guid
 * @param {Document} doc
 */
function docAsistanBaglamKaydet(guid, doc) {
  const g = String(guid || "").trim();
  if (!g || doc.querySelector("parsererror")) return;
  const irsaliyeler = irsaliyeNumaralariniTopla(doc);
  const siparisler = siparisNumaralariniTopla(doc);
  const sub = docSubeCozFallback(doc, siparisler, irsaliyeler);
  const satirlar = tumInvoiceLine(doc.documentElement).map(ublSatirOku);
  const lm = legalMonetaryToplamlari(doc);
  const satirKdvDahil = ublKalemlerdenKdvDahilToplam(satirlar);
  asistanXmlMetaCache.set(g, {
    irsaliyeler,
    siparisler,
    tahminiSubeAdi: sub.subeAdi,
    tahminiMagazaNo: sub.magazaNo,
    issueDateIso: ublFaturaIssueDateIso(doc),
    legalMonetary: {
      ...lm,
      satirKdvDahil,
    },
  });
  if (satirlar.length > 0) asistanKalemCacheKaydet(g, satirlar);
}

/**
 * @param {string} tutarStr
 */
function parseTutarSayi(tutarStr) {
  const normalize = String(tutarStr ?? "")
    .trim()
    .replace(/\s/g, "")
    .replace(",", ".");
  const n = Number(normalize);
  return Number.isFinite(n) ? n : null;
}

/** TRY veya para kodu yok kabul */
function paraTrySayilir(kod) {
  const k = String(kod ?? "")
    .trim()
    .toUpperCase();
  return !k || k === "TRY" || k === "TRL";
}

/**
 * @param {Document} doc
 */
function legalMonetaryToplamlari(doc) {
  let payable = null;
  let taxInclusive = null;
  let lineExtension = null;
  let currency = "";

  const walk = (node) => {
    for (const c of node.children) {
      if (c.localName === "LegalMonetaryTotal") {
        for (const x of c.children) {
          const ln = x.localName;
          const cur =
            x.getAttribute("currencyID") ||
            x.getAttribute("currencyId") ||
            "";
          if (ln === "PayableAmount") {
            const v = parseTutarSayi(x.textContent);
            if (v != null) payable = v;
            if (cur) currency = cur;
          }
          if (ln === "TaxInclusiveAmount") {
            const v = parseTutarSayi(x.textContent);
            if (v != null) taxInclusive = v;
            if (cur) currency = cur;
          }
          if (ln === "LineExtensionAmount") {
            const v = parseTutarSayi(x.textContent);
            if (v != null) lineExtension = v;
            if (cur) currency = cur;
          }
        }
      }
      walk(c);
    }
  };
  walk(doc.documentElement);
  return { payable, taxInclusive, lineExtension, currency };
}

function urunAnahtar(urun) {
  return String(urun ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("tr-TR");
}

function analizFormatTRY(sayi) {
  const n = Number(sayi);
  if (!Number.isFinite(n)) return "—";
  return `${n.toLocaleString("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ₺`;
}

function analizFormatTRYTam(sayi) {
  const n = Number(sayi);
  if (!Number.isFinite(n)) return "—";
  return `${n.toLocaleString("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  })} ₺`;
}

function analizFormatSayi(sayi, Kesilen = 2) {
  const n = Number(sayi);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("tr-TR", {
    minimumFractionDigits: 0,
    maximumFractionDigits: Kesilen,
  });
}

/** innerHTML içinde kullanılacak düz metni kaçışlar */
function analizGuvenliHtml(str) {
  const x = document.createElement("span");
  x.textContent = String(str ?? "");
  return x.innerHTML;
}

function analizDurumRotasyonuBaslat() {
  if (analizDurumZamanlayici) clearInterval(analizDurumZamanlayici);
  if (!analizDurumSoz) return;
  let i = 0;
  analizDurumSoz.textContent = ANALIZ_DURUM_SOZLERI[0];
  analizDurumZamanlayici = setInterval(() => {
    i = (i + 1) % ANALIZ_DURUM_SOZLERI.length;
    if (analizDurumSoz) analizDurumSoz.textContent = ANALIZ_DURUM_SOZLERI[i];
  }, 2600);
}

function analizDurumRotasyonuDurdur() {
  if (analizDurumZamanlayici) {
    clearInterval(analizDurumZamanlayici);
    analizDurumZamanlayici = null;
  }
}

function analizPaneliGizle() {
  analizDurumRotasyonuDurdur();
  if (analizPanel) analizPanel.hidden = true;
  if (analizDurum) analizDurum.hidden = true;
  if (analizIcerik) {
    analizIcerik.hidden = true;
    analizIcerik.replaceChildren();
  }
  if (analizIlerleme) analizIlerleme.textContent = "";
}

/**
 * @param {typeof aktifAnaliz} ref
 */
function analizKayitTamamlandi(ref) {
  if (!ref || aktifAnaliz !== ref) return;
  ref.islenen++;
  if (analizIlerleme) {
    analizIlerleme.textContent = `${ref.islenen} / ${ref.toplamFatura} fatura`;
  }
  // XML/kalem geldikçe kart tutarını Payable’dan satır+KDV’ye güncelle.
  bannerOzetGuncelle();
  if (ref.islenen >= ref.toplamFatura && aktifAnaliz === ref) {
    analizSonucunuEkranaBas(ref);
  }
}

/**
 * @param {NonNullable<typeof aktifAnaliz>["basariliParcalar"]} parceler
 */
function birlestirAnalizOzet(parceler) {
  let odenecekToplamTRY = 0;
  let odenecekRaporSayisi = 0;
  let satirTutarTRYToplam = 0;
  let satirTutarSayisi = 0;
  let tumSatir = 0;

  /** @type {Map<string, { ad: string, toplamTRY: number, satirSayisi: number, faturaSayisi: number }>} */
  const urunTutar = new Map();
  /** @type {Map<string, { ad: string, birim: string, toplamQty: number, satirSayisi: number }>} */
  const urunMiktar = new Map();
  /** @type {Map<string, number>} */
  const faturaTipSay = new Map();

  /** @type {{ tutar: number, urun: string, birim: string, qty: number, eFaturaID: string } | null} */
  let tekSatirEnBuyukTutar = null;
  /** @type {{ qty: number, urun: string, birim: string, tutar: number, eFaturaID: string } | null} */
  let tekSatirEnBuyukMiktar = null;

  for (const p of parceler) {
    const belgePara = (p.lm.currency || "").toUpperCase();
    const belgeTry = paraTrySayilir(belgePara);

    const od =
      p.lm.payable != null ? p.lm.payable : p.lm.taxInclusive;
    if (od != null && belgeTry) {
      odenecekToplamTRY += od;
      odenecekRaporSayisi++;
    }

    const ft = String(p.meta.faturaTipi || "").trim() || "Belirtilmemiş";
    faturaTipSay.set(ft, (faturaTipSay.get(ft) || 0) + 1);

    for (const s of p.satirlar) {
      tumSatir++;
      const tutar = parseTutarSayi(s.tutar);
      const satirPara = String(s.tutarPara ?? "")
        .trim()
        .toUpperCase();
      const tutarTry =
        tutar != null &&
        (paraTrySayilir(satirPara) ||
          (!satirPara && belgeTry));

      if (tutarTry && tutar != null) {
        satirTutarTRYToplam += tutar;
        satirTutarSayisi++;
      }

      const uk = urunAnahtar(s.urun) || "(adsız kalem)";
      const gorunenAd =
        String(s.urun ?? "")
          .trim() || "(Adsız kalem)";
      const ut =
        urunTutar.get(uk) || {
          ad: gorunenAd,
          toplamTRY: 0,
          satirSayisi: 0,
          faturaSayisi: 0,
        };
      if (tutarTry && tutar != null) ut.toplamTRY += tutar;
      ut.satirSayisi++;
      if (gorunenAd !== "(Adsız kalem)") ut.ad = gorunenAd;
      urunTutar.set(uk, ut);

      const qty = parseTutarSayi(s.qty);
      const bEt = birimEtiket(s.birim);
      if (qty != null && qty > 0) {
        const mk = `${uk}|||${bEt}`;
        const um =
          urunMiktar.get(mk) || {
            ad: gorunenAd,
            birim: bEt,
            toplamQty: 0,
            satirSayisi: 0,
          };
        um.toplamQty += qty;
        um.satirSayisi++;
        urunMiktar.set(mk, um);
      }

      if (tutarTry && tutar != null) {
        if (!tekSatirEnBuyukTutar || tutar > tekSatirEnBuyukTutar.tutar) {
          tekSatirEnBuyukTutar = {
            tutar,
            urun: gorunenAd,
            birim: bEt,
            qty: qty ?? 0,
            eFaturaID: p.meta.eFaturaID || "—",
          };
        }
      }
      if (qty != null && qty > 0) {
        if (
          !tekSatirEnBuyukMiktar ||
          qty > tekSatirEnBuyukMiktar.qty
        ) {
          tekSatirEnBuyukMiktar = {
            qty,
            urun: gorunenAd,
            birim: bEt,
            tutar: tutar ?? 0,
            eFaturaID: p.meta.eFaturaID || "—",
          };
        }
      }
    }
  }

  for (const [uk, row] of urunTutar) {
    const fatSet = new Set();
    for (const p of parceler) {
      for (const s of p.satirlar) {
        if ((urunAnahtar(s.urun) || "(adsız kalem)") === uk) {
          fatSet.add(p.meta.eFaturaID || p.meta.guid);
        }
      }
    }
    row.faturaSayisi = fatSet.size;
  }

  const tutarSirali = [...urunTutar.values()].sort(
    (a, b) => b.toplamTRY - a.toplamTRY,
  );
  const miktarSirali = [...urunMiktar.values()].sort(
    (a, b) => b.toplamQty - a.toplamQty,
  );

  return {
    odenecekToplamTRY,
    odenecekRaporSayisi,
    satirTutarTRYToplam,
    satirTutarSayisi,
    faturaSayisiAnaliz: parceler.length,
    tumSatir,
    tutarSirali,
    miktarSirali,
    tekSatirEnBuyukTutar,
    tekSatirEnBuyukMiktar,
    faturaTipSay,
  };
}

function analizKpiOlustur(etiket, deger, not = "", degerEkSinif = "") {
  const k = document.createElement("div");
  k.className = "analiz-kpi";
  const lb = document.createElement("span");
  lb.className = "analiz-kpi-etiket";
  lb.textContent = etiket;
  const dv = document.createElement("span");
  dv.className = `analiz-kpi-deger${degerEkSinif ? ` ${degerEkSinif}` : ""}`;
  dv.textContent = deger;
  k.appendChild(lb);
  k.appendChild(dv);
  if (not) {
    const nt = document.createElement("span");
    nt.className = "analiz-kpi-not";
    nt.textContent = not;
    k.appendChild(nt);
  }
  return k;
}

/**
 * @param {typeof aktifAnaliz} ref
 */
function analizSonucunuEkranaBas(ref) {
  analizDurumRotasyonuDurdur();
  if (!analizIcerik || !analizDurum || !analizPanel) return;

  analizDurum.hidden = true;
  analizIcerik.hidden = false;
  analizIcerik.replaceChildren();

  const parceler = ref.basariliParcalar;
  const listedekiFatura = ref.toplamFatura;
  const listeDisiKriter = ref.listeDisiXmlTamam ?? 0;
  const dosyaOkunan = parceler.length;
  const dosyaOkunamayan = Math.max(
    0,
    listedekiFatura - dosyaOkunan - listeDisiKriter,
  );

  let griddeListelenen = 0;
  for (const kont of tumFaturaGridKonteynerleri()) {
    for (const art of kont.querySelectorAll("article.fatura-kart")) {
      if (art.dataset.listeDisi !== "1") griddeListelenen++;
    }
  }

  if (dosyaOkunan === 0) {
    const kutu = document.createElement("div");
    kutu.className = "analiz-net-aciklama";
    kutu.innerHTML = `<strong>Özet çıkmadı.</strong> İşlenen ${listedekiFatura} belgede ürün özetine dahil edilecek kayıt yok (irsaliye ve tanımlı şube öneki birlikte olmayanlar veya okuma hatası). İnternet / sunucuyu kontrol edin; sorun sürerse <strong>Kalemler</strong> ile tek tek deneyin.`;
    analizIcerik.appendChild(kutu);
    return;
  }

  const oz = birlestirAnalizOzet(parceler);

  const tipListesi = [...oz.faturaTipSay.entries()].sort(
    (a, b) => b[1] - a[1],
  );
  const tipMetin = tipListesi.length
    ? tipListesi.map(([tipAd, adet]) => `${tipAd}: ${adet}`).join(" · ")
    : "—";

  const anaOdenecek =
    oz.odenecekRaporSayisi > 0 ? oz.odenecekToplamTRY : null;
  const yedekSatirToplam =
    oz.satirTutarSayisi > 0 ? oz.satirTutarTRYToplam : null;

  let tutarSatir = "";
  let tutarAltNot = "";
  if (anaOdenecek != null && anaOdenecek > 0) {
    tutarSatir = analizFormatTRY(anaOdenecek);
    tutarAltNot = `${oz.odenecekRaporSayisi} faturanın üst kısmındaki “ödenecek” benzeri tutarlardan`;
    if (
      yedekSatirToplam != null &&
      Math.abs(yedekSatirToplam - anaOdenecek) >
      Math.max(500, anaOdenecek * 0.02)
    ) {
      tutarAltNot += `. Ürün satırlarından toplanan tutar ${analizFormatTRY(yedekSatirToplam)} — aradaki fark genelde KDV, stopaj veya yuvarlamadan olur; kesin rakam için fatura PDF veya muhasebe kaydı esas alınır`;
    } else if (yedekSatirToplam != null) {
      tutarAltNot += `. Ürün satırı toplamı da ${analizFormatTRY(yedekSatirToplam)} ile uyumlu görünüyor`;
    }
  } else if (yedekSatirToplam != null && yedekSatirToplam > 0) {
    tutarSatir = analizFormatTRY(yedekSatirToplam);
    tutarAltNot = `Üst toplam okunamadı; yalnızca ${oz.satirTutarSayisi} satırın tutarı toplanabildi`;
  } else {
    tutarSatir = "—";
    tutarAltNot =
      "TRY tutarı otomatik okunamadı (döviz veya eksik alan olabilir). Aşağıdaki sıralar yine göreceli harcamayı gösterir";
  }

  const net = document.createElement("div");
  net.className = "analiz-net-aciklama";
  net.innerHTML =
    "<strong>Bu kutu ne işe yarıyor?</strong> Yukarıdaki tarihlerde listelenen faturaların dijital ürün listesi otomatik okunur. Çıkan rakamlar hızlı bakış içindir; resmi kayıt ve ödeme için PDF ile mutabakat şarttır.";
  analizIcerik.appendChild(net);

  const kpiGrid = document.createElement("div");
  kpiGrid.className = "analiz-kpi-grid";
  kpiGrid.appendChild(
    analizKpiOlustur(
      "Listede görünen fatura",
      String(griddeListelenen),
      "İrsaliye + şube öneki olanlar",
    ),
  );
  kpiGrid.appendChild(
    analizKpiOlustur(
      "Özete dahil edilen",
      String(dosyaOkunan),
      "Ürün satırları çıkarıldı",
    ),
  );
  kpiGrid.appendChild(
    analizKpiOlustur(
      "Dosyası okunamayan",
      String(dosyaOkunamayan),
      dosyaOkunamayan > 0 ? "Bağlantı / XML hatası" : "Hepsi işlendi",
    ),
  );
  kpiGrid.appendChild(
    analizKpiOlustur(
      "Toplam ürün satırı",
      String(oz.tumSatir),
      "Tüm faturalardaki satır adedi",
    ),
  );
  kpiGrid.appendChild(
    analizKpiOlustur(
      "Tahmini hacim (TL)",
      tutarSatir,
      tutarAltNot,
      "analiz-kpi-deger-tutar",
    ),
  );
  analizIcerik.appendChild(kpiGrid);

  const secPatron = document.createElement("section");
  secPatron.className = "analiz-bolum";
  const topAd =
    oz.tutarSirali.find((x) => x.toplamTRY > 0)?.ad ?? null;
  const patronMetin =
    anaOdenecek != null && anaOdenecek > 0
      ? `Bu dönemde sistem yaklaşık ${analizFormatTRY(anaOdenecek)} tutarında bir alım hacmi okudu (${dosyaOkunan} fatura üzerinden).`
      : yedekSatirToplam != null && yedekSatirToplam > 0
        ? `Üst toplam net çıkmadı; ürün satırlarından yaklaşık ${analizFormatTRY(yedekSatirToplam)} toplandı (${dosyaOkunan} fatura).`
        : `Tutar toplamı otomatik hesaplanamadı; detay için tablolara ve PDF’lere bakın (${dosyaOkunan} fatura işlendi).`;
  const patronEk =
    topAd != null
      ? ` En çok tutar biriken ürün grubu: <strong>${analizGuvenliHtml(topAd)}</strong>.`
      : "";
  const patron = document.createElement("div");
  patron.className = "analiz-paragraf-kutu";
  patron.innerHTML = `<strong>Yönetim özeti (tek bakış):</strong> ${analizGuvenliHtml(patronMetin)}${patronEk}`;
  secPatron.appendChild(patron);
  analizIcerik.appendChild(secPatron);

  const secGenel = document.createElement("section");
  secGenel.className = "analiz-bolum";
  const gh = document.createElement("h4");
  gh.className = "analiz-bolum-baslik";
  gh.textContent = "Sayılar nasıl üretildi?";
  secGenel.appendChild(gh);
  const gp = document.createElement("p");
  gp.className = "analiz-bolum-alt";
  gp.textContent = `Listedeki ${listedekiFatura} faturanın ${dosyaOkunan} tanesinin tam içeriği okundu.${dosyaOkunamayan > 0 ? ` ${dosyaOkunamayan} fatura teknik nedenle dışarıda kaldı.` : ""} Toplam ${oz.tumSatir} ürün satırı işlendi. Fatura çeşidi dağılımı: ${tipMetin}.`;
  secGenel.appendChild(gp);

  let tutarAciklamaParagraf = "";
  if (anaOdenecek != null && anaOdenecek > 0) {
    tutarAciklamaParagraf = `Üst bilgilerden okunan tutarların toplamı yaklaşık ${analizFormatTRY(anaOdenecek)} (${oz.odenecekRaporSayisi} fatura).`;
    if (
      yedekSatirToplam != null &&
      Math.abs(yedekSatirToplam - anaOdenecek) >
      Math.max(500, anaOdenecek * 0.02)
    ) {
      tutarAciklamaParagraf += ` Ürün satırlarının toplamı ${analizFormatTRY(yedekSatirToplam)}; farkı kontrol edin.`;
    }
  } else if (yedekSatirToplam != null && yedekSatirToplam > 0) {
    tutarAciklamaParagraf = `Üst bilgi eksik olduğundan yalnızca satır toplamı kullanıldı: ${analizFormatTRY(yedekSatirToplam)} (${oz.satirTutarSayisi} satır).`;
  } else {
    tutarAciklamaParagraf =
      "Türk Lirası tutarı otomatik çıkarılamadı; dövizli veya eksik belge olabilir.";
  }
  const gp2 = document.createElement("p");
  gp2.className = "analiz-bolum-alt";
  gp2.textContent = tutarAciklamaParagraf;
  secGenel.appendChild(gp2);
  analizIcerik.appendChild(secGenel);

  const topTutar = oz.tutarSirali.filter((x) => x.toplamTRY > 0).slice(0, 8);
  if (topTutar.length) {
    const sec = document.createElement("section");
    sec.className = "analiz-bolum";
    const h = document.createElement("h4");
    h.className = "analiz-bolum-baslik";
    h.textContent = "En çok para hangi ürünlerde toplanmış?";
    sec.appendChild(h);
    const alt = document.createElement("p");
    alt.className = "analiz-bolum-alt";
    alt.textContent =
      "Aynı ürün adı farklı faturalarda geçtiyse tek satırda birleştirilir. Tutarlar Türk Lirası olarak okunabilen satırlardan gelir.";
    sec.appendChild(alt);

    const wrap = document.createElement("div");
    wrap.className = "analiz-tablo-wrap";
    const table = document.createElement("table");
    table.className = "analiz-tablo";
    const thead = document.createElement("thead");
    const thr = document.createElement("tr");
    ["Sıra", "Ürün veya hizmet adı", "Toplam tutar (₺)", "Kaç satır", "Kaç fatura"].forEach((txt) => {
      const th = document.createElement("th");
      th.textContent = txt;
      if (
        txt.startsWith("Toplam tutar") ||
        txt === "Kaç satır" ||
        txt === "Kaç fatura"
      )
        th.className = "num";
      thr.appendChild(th);
    });
    thead.appendChild(thr);
    const tbody = document.createElement("tbody");
    for (let i = 0; i < topTutar.length; i++) {
      const r = topTutar[i];
      const tr = document.createElement("tr");
      const td1 = document.createElement("td");
      td1.textContent = String(i + 1);
      const td2 = document.createElement("td");
      td2.className = "col-urun";
      td2.textContent = r.ad;
      const td3 = document.createElement("td");
      td3.className = "num";
      td3.textContent = analizFormatTRY(r.toplamTRY);
      const td4 = document.createElement("td");
      td4.className = "num";
      td4.textContent = String(r.satirSayisi);
      const td5 = document.createElement("td");
      td5.className = "num";
      td5.textContent = String(r.faturaSayisi);
      tr.appendChild(td1);
      tr.appendChild(td2);
      tr.appendChild(td3);
      tr.appendChild(td4);
      tr.appendChild(td5);
      tbody.appendChild(tr);
    }
    table.appendChild(thead);
    table.appendChild(tbody);
    wrap.appendChild(table);
    sec.appendChild(wrap);
    analizIcerik.appendChild(sec);
  }

  const topMik = oz.miktarSirali.slice(0, 8);
  if (topMik.length) {
    const sec = document.createElement("section");
    sec.className = "analiz-bolum";
    const h = document.createElement("h4");
    h.className = "analiz-bolum-baslik";
    h.textContent = "En çok miktar hangi üründe? (birim bazında)";
    sec.appendChild(h);
    const alt = document.createElement("p");
    alt.className = "analiz-bolum-alt";
    alt.textContent =
      "Kg ile adet karşılaştırılmaz; tablo her ürünü kendi birimiyle listeler (ör. kg ayrı, adet ayrı).";
    sec.appendChild(alt);

    const wrap = document.createElement("div");
    wrap.className = "analiz-tablo-wrap";
    const table = document.createElement("table");
    table.className = "analiz-tablo";
    const thead = document.createElement("thead");
    const thr = document.createElement("tr");
    ["Sıra", "Ürün", "Toplam miktar", "Birim", "Satır sayısı"].forEach((txt) => {
      const th = document.createElement("th");
      th.textContent = txt;
      if (txt === "Toplam miktar" || txt === "Satır sayısı") th.className = "num";
      thr.appendChild(th);
    });
    thead.appendChild(thr);
    const tbody = document.createElement("tbody");
    for (let i = 0; i < topMik.length; i++) {
      const r = topMik[i];
      const tr = document.createElement("tr");
      const td1 = document.createElement("td");
      td1.textContent = String(i + 1);
      const td2 = document.createElement("td");
      td2.className = "col-urun";
      td2.textContent = r.ad;
      const td3 = document.createElement("td");
      td3.className = "num";
      td3.textContent = analizFormatSayi(r.toplamQty, 3);
      const td4 = document.createElement("td");
      td4.textContent = r.birim;
      const td5 = document.createElement("td");
      td5.className = "num";
      td5.textContent = String(r.satirSayisi);
      tr.appendChild(td1);
      tr.appendChild(td2);
      tr.appendChild(td3);
      tr.appendChild(td4);
      tr.appendChild(td5);
      tbody.appendChild(tr);
    }
    table.appendChild(thead);
    table.appendChild(tbody);
    wrap.appendChild(table);
    sec.appendChild(wrap);
    analizIcerik.appendChild(sec);
  }

  if (oz.tekSatirEnBuyukTutar || oz.tekSatirEnBuyukMiktar) {
    const sec = document.createElement("section");
    sec.className = "analiz-bolum";
    const h = document.createElement("h4");
    h.className = "analiz-bolum-baslik";
    h.textContent = "Tek satırda en büyük kayıtlar";
    sec.appendChild(h);
    const alt = document.createElement("p");
    alt.className = "analiz-bolum-alt";
    alt.textContent =
      "Tek bir ürün satırına düşen en yüksek tutar veya miktar — hangi fatura olduğu numara ile yazılıdır.";
    sec.appendChild(alt);
    const liste = document.createElement("ul");
    liste.className = "analiz-liste";
    if (oz.tekSatirEnBuyukTutar) {
      const t = oz.tekSatirEnBuyukTutar;
      const li = document.createElement("li");
      li.innerHTML = `<strong>En yüksek satır tutarı:</strong> ${analizGuvenliHtml(t.urun)} — ${analizFormatTRY(t.tutar)} (fatura no veya ID: ${analizGuvenliHtml(t.eFaturaID)}${t.qty ? `, miktar ${analizFormatSayi(t.qty, 3)} ${analizGuvenliHtml(t.birim)}` : ""}).`;
      liste.appendChild(li);
    }
    if (oz.tekSatirEnBuyukMiktar && oz.tekSatirEnBuyukMiktar.birim !== "—") {
      const m = oz.tekSatirEnBuyukMiktar;
      const li = document.createElement("li");
      li.innerHTML = `<strong>En yüksek tek satır miktarı:</strong> ${analizFormatSayi(m.qty, 3)} ${analizGuvenliHtml(m.birim)} — ${analizGuvenliHtml(m.urun)} (fatura: ${analizGuvenliHtml(m.eFaturaID)}${m.tutar ? `, satır tutarı ${analizFormatTRY(m.tutar)}` : ""}).`;
      liste.appendChild(li);
    }
    sec.appendChild(liste);
    analizIcerik.appendChild(sec);
  }

  const yenile = document.createElement("section");
  yenile.className = "analiz-bolum";
  const yp = document.createElement("p");
  yp.className = "analiz-bolum-alt";
  yp.innerHTML =
    "Tarihi değiştirip <strong>Listeyi güncelle</strong> derseniz bu özet baştan hesaplanır.";
  yenile.appendChild(yp);
  analizIcerik.appendChild(yenile);
}

/**
 * @param {number} faturaSayisi
 */
function analizPaneliAcVeBeklemede(faturaSayisi) {
  if (!analizPanel || !analizDurum || !analizIcerik) return;
  analizPanel.hidden = false;
  analizDurum.hidden = false;
  analizIcerik.hidden = true;
  analizIcerik.replaceChildren();
  if (analizIlerleme) analizIlerleme.textContent = `0 / ${faturaSayisi} fatura`;
  analizDurumRotasyonuBaslat();
}

/**
 * @param {string[]} siparisListesi
 * @returns {{ bos: boolean, text: string, uyari: boolean }}
 */
function subeOzetiModel(siparisListesi) {
  if (!siparisListesi.length) {
    return { bos: true, text: "", uyari: false };
  }
  let sube = null;
  for (const id of siparisListesi) {
    sube = subeSiparisten(id);
    if (sube) break;
  }
  const siparisTxt = siparisListesi.join(" · ");
  if (sube) {
    const m = sube.magazaNo != null ? ` · mağaza ${sube.magazaNo}` : "";
    return {
      bos: false,
      uyari: false,
      text: `Sipariş no: ${siparisTxt} — Şube: ${sube.subeAdi}${m}`,
    };
  }
  return {
    bos: false,
    uyari: true,
    text: `Sipariş no: ${siparisTxt} — Şube: önek eşleşmedi`,
  };
}

/**
 * Faturalar grid’inde göstermek için XML’de irsaliye olmalı ve tanımlı şube öneki
 * sipariş veya irsaliye numarasında geçmeli (örn. SBE140-2720 → maltepe 3).
 * @param {{ irsaliyeler: string[], siparisler: string[] }} ozet
 */
function ozetListeyeUygunMu(ozet) {
  if (!ozet?.irsaliyeler?.length) return false;
  const birlesik = [...(ozet.siparisler || []), ...(ozet.irsaliyeler || [])];
  for (const id of birlesik) {
    if (subeSiparisten(id)) return true;
  }
  return false;
}

/** @param {HTMLElement} art */
function kartiListeDisiYap(art) {
  art.dataset.listeDisi = "1";
  art.hidden = true;
}

/** @param {HTMLElement} art */
function kartiListeIcineAl(art) {
  delete art.dataset.listeDisi;
  delete art.dataset.irsaliyeAdet;
  art.classList.remove("fatura-kart-coklu-irsaliye", "fatura-kart-irsaliyesiz");
  const roz = art.querySelector('[data-ek="coklu-irsaliye-rozet"]');
  if (roz) roz.remove();
  if (
    grid &&
    art.parentElement !== grid &&
    !kartIrsaliyesizMi(art) &&
    !kartCokluIrsaliyeMi(art)
  ) {
    grid.appendChild(art);
  }
}

/** XML’de 2+ irsaliye olan kartları ayrı bölüme taşır (tüm aksiyonlar açık). */
function kartCokluIrsaliyeBolumuneTasi(art, irsaliyeAdet) {
  if (!gridCokluIrsaliye || !art) return;
  const adet = Math.max(2, Number(irsaliyeAdet) || 0);
  art.dataset.listeBolumu = "coklu-irsaliye";
  art.dataset.irsaliyeAdet = String(adet);
  delete art.dataset.listeDisi;
  art.classList.remove("fatura-kart-irsaliyesiz");
  art.classList.add("fatura-kart-coklu-irsaliye");
  art.hidden = false;

  const inner = art.querySelector(".fatura-kart-inner");
  let roz = art.querySelector('[data-ek="coklu-irsaliye-rozet"]');
  if (!roz && inner) {
    roz = document.createElement("span");
    roz.className = "fatura-kart-coklu-rozet";
    roz.dataset.ek = "coklu-irsaliye-rozet";
    inner.insertBefore(roz, inner.firstChild);
  }
  if (roz) roz.textContent = `${adet} irsaliye`;

  const hint = art.querySelector(".fatura-kart-hint");
  if (hint) {
    hint.hidden = false;
    hint.textContent =
      "Birden fazla irsaliye: «Fatura kabul» Mikro’da tek faturada birleştirir; önce İrsaliye adımı tüm belgeler için çalışır.";
  }

  const ir = art.querySelector('[data-ek="irsaliye"]');
  const sb = art.querySelector('[data-ek="sube"]');
  if (ir) ir.hidden = false;
  if (sb) sb.hidden = false;

  gridCokluIrsaliye.appendChild(art);
}

/** İrsaliyesiz belgeleri alt bölüme taşır; yalnızca Fatura kabul görünür. */
function kartIrsaliyesizBolumuneTasi(art) {
  if (!gridIrsaliyesiz || !art) return;
  art.dataset.listeBolumu = "irsaliyesiz";
  delete art.dataset.listeDisi;
  art.classList.add("fatura-kart-irsaliyesiz");
  art.hidden = false;

  const btnPdf = art.querySelector('button[data-ac="pdf"]');
  const btnXml = art.querySelector('button[data-ac="xml"]');
  const btnIr = art.querySelector('button[data-ac="irsaliye-sync"]');
  if (btnPdf) btnPdf.hidden = true;
  if (btnXml) btnXml.hidden = true;
  if (btnIr) {
    btnIr.hidden = true;
    btnIr.disabled = true;
  }

  const irDurum = art.querySelector('[data-ek="irsaliye-sync"]');
  if (irDurum) irDurum.hidden = true;

  const ir = art.querySelector('[data-ek="irsaliye"]');
  const sb = art.querySelector('[data-ek="sube"]');
  if (ir) ir.hidden = true;
  if (sb) sb.hidden = true;

  const hint = art.querySelector(".fatura-kart-hint");
  if (hint) hint.hidden = true;

  const kabulTxt = art.querySelector(".fatura-kart-kabul-metin");
  if (kabulTxt) {
    kabulTxt.textContent =
      "XML’de irsaliye numarası yok. «Fatura kabul» ile doğrudan Mikro gelen fatura kabulü ve AlımSatım evrak kaydı uygulanır (İrsaliye adımı yok).";
  }

  gridIrsaliyesiz.appendChild(art);
}

/**
 * @param {NodeListOf<HTMLElement> | HTMLElement[]} kartlar
 */
function gridKartSayimlari(kartlar) {
  let listeIcinde = 0;
  let gorunur = 0;
  for (const art of kartlar) {
    if (art.dataset.listeDisi === "1") continue;
    listeIcinde++;
    if (!art.hidden) gorunur++;
  }
  return { listeIcinde, gorunur, toplam: kartlar.length };
}

/** Liste dışı kartlardan sonra boş ekran ile grid görünümünü günceller */
function yenileFaturaListeGorunurluk() {
  if (!grid || !emptyState) return;

  const mainKartlar = grid.querySelectorAll("article.fatura-kart");
  const cokluKartlar = gridCokluIrsaliye
    ? gridCokluIrsaliye.querySelectorAll("article.fatura-kart")
    : [];
  const irsKartlar = gridIrsaliyesiz
    ? gridIrsaliyesiz.querySelectorAll("article.fatura-kart")
    : [];

  if (
    mainKartlar.length === 0 &&
    cokluKartlar.length === 0 &&
    irsKartlar.length === 0
  ) {
    if (gridCokluIrsaliyeWrap) gridCokluIrsaliyeWrap.hidden = true;
    if (gridIrsaliyesizWrap) gridIrsaliyesizWrap.hidden = true;
    emptyState.hidden = false;
    grid.hidden = true;
    if (emptyMsg) {
      emptyMsg.textContent =
        Array.isArray(oturum?.kalemler) && oturum.kalemler.length === 0
          ? "Listede fatura kalmadı. Yeni kayıt için tarih aralığını yenileyin."
          : "Bu tarih aralığında gösterilecek fatura yok.";
    }
    sayacMetniAyarla(0, 0);
    return;
  }

  const main = gridKartSayimlari(mainKartlar);
  const coklu = gridKartSayimlari(cokluKartlar);
  const irs = gridKartSayimlari(irsKartlar);

  if (gridCokluIrsaliyeWrap) {
    gridCokluIrsaliyeWrap.hidden = coklu.toplam === 0;
  }
  if (gridCokluIrsaliyeSayac) {
    gridCokluIrsaliyeSayac.textContent =
      coklu.gorunur > 0 && coklu.gorunur !== coklu.toplam
        ? `${coklu.gorunur} / ${coklu.toplam} fatura`
        : `${coklu.toplam} fatura`;
  }

  if (gridIrsaliyesizWrap) {
    gridIrsaliyesizWrap.hidden = irs.toplam === 0;
  }
  if (gridIrsaliyesizSayac) {
    gridIrsaliyesizSayac.textContent =
      irs.gorunur > 0 && irs.gorunur !== irs.toplam
        ? `${irs.gorunur} / ${irs.toplam} fatura`
        : `${irs.toplam} fatura`;
  }

  const toplamListe = main.listeIcinde + coklu.toplam + irs.toplam;
  const toplamGorunur = main.gorunur + coklu.gorunur + irs.gorunur;

  if (toplamListe === 0) {
    emptyState.hidden = false;
    grid.hidden = true;
    if (emptyMsg) {
      emptyMsg.textContent =
        "Bu tarih aralığında gösterilecek fatura yok: şube öneki eşleşmeyen irsaliyeli kayıtlar gizlenir; çoklu irsaliye ve irsaliyesiz belgeler alt bölümlerde listelenir.";
    }
  } else if (toplamGorunur === 0) {
    emptyState.hidden = false;
    grid.hidden = main.listeIcinde === 0;
    if (emptyMsg) {
      emptyMsg.textContent =
        "Filtreye uyan fatura yok. Arama veya şube seçimini değiştirin.";
    }
  } else {
    emptyState.hidden = true;
    grid.hidden = main.listeIcinde === 0;
  }
}

/**
 * @param {string[]} siparisListesi
 */
function subeXmldenGoster(siparisListesi) {
  if (!subeSatir) return;
  subeSatir.classList.remove("sube-satir-uyari");
  const m = subeOzetiModel(siparisListesi);
  if (m.bos) {
    subeSatir.hidden = true;
    subeSatir.textContent = "";
    return;
  }
  subeSatir.hidden = false;
  subeSatir.textContent = m.text;
  if (m.uyari) subeSatir.classList.add("sube-satir-uyari");
}

/**
 * Arifoğlu: şube e-irsaliye Not’tan gelir; her irsaliye ayrı çözülür.
 */
function arifogluModuMu() {
  return String(oturum?.markaId || "").trim() === "arifoglu";
}

/** @type {Map<string, { subeAdi: string, magazaNo: number | null, notHam: string, guid: string, xmlHata: string, cozuldu?: boolean, irsaliyeDurumKodu?: string, irsaliyeDurumAciklamasi?: string }>} */
const arifogluIrsaliyeSubeHarita = new Map();
/** @type {Set<string>} */
const arifogluSubeBekleyen = new Set();
let arifogluSubeTimer = 0;
let arifogluSubeBusy = false;

/** @param {string} s */
function arifogluEidNorm(s) {
  return String(s || "")
    .trim()
    .toLocaleUpperCase("tr-TR");
}

function arifogluIrsaliyeSubeApiUrl() {
  return `${apiBaseUrl()}/api/arifoglu-irsaliye-sube-by-eid`;
}

/**
 * @param {string[]} irsaliyeler
 * @returns {{ text: string, hepsiHazir: boolean, uyari: boolean, subeAdiDataset: string }}
 */
function arifogluKartSubeMetni(irsaliyeler) {
  const satirlar = [];
  /** @type {string[]} */
  const subeler = [];
  let hepsiHazir = true;
  let uyari = false;
  for (const ir of irsaliyeler || []) {
    const eid = arifogluEidNorm(ir);
    const hit = arifogluIrsaliyeSubeHarita.get(eid);
    if (hit?.subeAdi) {
      const depo = hit.magazaNo != null ? ` · depo ${hit.magazaNo}` : "";
      satirlar.push(`${ir} → ${hit.subeAdi}${depo}`);
      subeler.push(hit.subeAdi);
    } else if (hit?.cozuldu) {
      const durum = String(hit.irsaliyeDurumAciklamasi || "").trim();
      const durumEtiket = durum
        ? ` · ${durum}${hit.irsaliyeDurumKodu ? ` (${hit.irsaliyeDurumKodu})` : ""}`
        : "";
      satirlar.push(
        hit.xmlHata
          ? `${ir} → şube alınamadı${durumEtiket}`
          : hit.notHam
            ? `${ir} → şube eşleşmedi (${hit.notHam})${durumEtiket}`
            : `${ir} → şube bulunamadı${durumEtiket}`,
      );
      uyari = true;
    } else {
      hepsiHazir = false;
      satirlar.push(`${ir} → şube yükleniyor…`);
    }
  }
  const uniq = [...new Set(subeler)];
  return {
    text: satirlar.length
      ? `İrsaliye şube:\n${satirlar.join("\n")}`
      : "İrsaliye şube: yok",
    hepsiHazir,
    uyari,
    subeAdiDataset: uniq.length === 1 ? uniq[0] : uniq.join(" · "),
  };
}

/** @param {string[]} irsaliyeler */
function arifogluIrsaliyeSubeKuyruga(irsaliyeler) {
  if (!arifogluModuMu() || !oturum?.auth) return;
  let eklendi = false;
  for (const ir of irsaliyeler || []) {
    const eid = arifogluEidNorm(ir);
    if (!eid) continue;
    const hit = arifogluIrsaliyeSubeHarita.get(eid);
    if (hit?.subeAdi) continue;
    if (hit?.cozuldu) continue;
    arifogluSubeBekleyen.add(eid);
    eklendi = true;
  }
  if (eklendi) arifogluSubeFlushPlanla();
}

function arifogluSubeFlushPlanla() {
  if (arifogluSubeTimer) clearTimeout(arifogluSubeTimer);
  arifogluSubeTimer = setTimeout(() => {
    arifogluSubeTimer = 0;
    void arifogluSubeFlush();
  }, 280);
}

async function arifogluSubeFlush() {
  if (arifogluSubeBusy || !oturum?.auth || !arifogluModuMu()) return;
  const ids = [...arifogluSubeBekleyen];
  if (!ids.length) return;
  arifogluSubeBusy = true;
  arifogluSubeBekleyen.clear();
  try {
    const ar = oturum.tarihAraligi || {};
    for (let i = 0; i < ids.length; i += 80) {
      const dilim = ids.slice(i, i + 80);
      const r = await fetch(arifogluIrsaliyeSubeApiUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kullaniciKodu: oturum.auth.kullaniciKodu,
          sifre: oturum.auth.sifre,
          calismaYili: oturum.auth.calismaYili,
          eIrsaliyeIDs: dilim,
          ilkTarih: ar.ilk || tarihIlk?.value || "",
          sonTarih: ar.son || tarihSon?.value || "",
          filtreCariUnvan: String(oturum.filtreCariUnvan || "").trim(),
        }),
      });
      const j = await r.json();
      if (!j.basarili || !Array.isArray(j.sonuclar)) continue;
      for (const s of j.sonuclar) {
        const eid = arifogluEidNorm(s?.eIrsaliyeID);
        if (!eid) continue;
        arifogluIrsaliyeSubeHarita.set(eid, {
          subeAdi: String(s.subeAdi || ""),
          magazaNo: s.magazaNo != null ? Number(s.magazaNo) : null,
          notHam: String(s.notHam || ""),
          guid: String(s.guid || ""),
          xmlHata: String(s.xmlHata || ""),
          irsaliyeDurumKodu: String(s.irsaliyeDurumKodu || ""),
          irsaliyeDurumAciklamasi: String(s.irsaliyeDurumAciklamasi || ""),
          cozuldu: true,
        });
      }
      arifogluKartlariSubeYenile();
    }
  } catch (e) {
    console.warn("[ivmegida] arifoglu irsaliye şube:", e);
  } finally {
    arifogluSubeBusy = false;
    if (arifogluSubeBekleyen.size) arifogluSubeFlushPlanla();
  }
}

function arifogluKartlariSubeYenile() {
  if (!arifogluModuMu()) return;
  for (const kont of tumFaturaGridKonteynerleri()) {
    for (const art of kont.querySelectorAll(
      'article.fatura-kart[data-xml-hazir="1"]',
    )) {
      const guid = String(art.dataset.guid || "").trim();
      const meta = guid ? asistanXmlMetaCache.get(guid) : null;
      const irs = meta?.irsaliyeler;
      if (!Array.isArray(irs) || !irs.length) continue;
      const sb = art.querySelector('[data-ek="sube"]');
      if (!sb) continue;
      const m = arifogluKartSubeMetni(irs);
      sb.style.whiteSpace = "pre-line";
      sb.classList.remove(
        "fatura-kart-ek-beklemede",
        "fatura-kart-ek-bos",
        "fatura-kart-ek-uyari",
      );
      if (m.uyari) sb.classList.add("fatura-kart-ek-uyari");
      sb.textContent = m.text;
      art.dataset.subeAdi = m.subeAdiDataset;
    }
  }
  subeSecenekleriniDoldur();
  faturaFiltreUygula();
}

/**
 * @param {HTMLElement} art
 * @param {{ irsaliyeler: string[], siparisler: string[], notSube?: { subeAdi: string, magazaNo: number | null } } | null} ozet
 * @param {"bekleme"|"hata"|"tamam"} durum
 */
function kartXmlOzetYaz(art, ozet, durum) {
  const ir = art.querySelector('[data-ek="irsaliye"]');
  const sb = art.querySelector('[data-ek="sube"]');
  if (!ir || !sb) return;

  const filtreKapat = () => {
    faturaFiltreUygula();
  };

  if (durum === "bekleme") {
    art.dataset.xmlHazir = "0";
    art.dataset.subeAdi = "";
    ir.classList.remove(
      "fatura-kart-ek-beklemede",
      "fatura-kart-ek-bos",
      "fatura-kart-ek-uyari",
    );
    sb.classList.remove(
      "fatura-kart-ek-beklemede",
      "fatura-kart-ek-bos",
      "fatura-kart-ek-uyari",
    );
    ir.classList.add("fatura-kart-ek-beklemede");
    sb.classList.add("fatura-kart-ek-beklemede");
    ir.textContent = "İrsaliye no: yükleniyor…";
    sb.textContent = arifogluModuMu()
      ? "İrsaliye şube: yükleniyor…"
      : "Şube / sipariş: yükleniyor…";
    sb.style.whiteSpace = "";
    return;
  }

  art.dataset.xmlHazir = "1";
  art.dataset.subeAdi = "";

  ir.classList.remove(
    "fatura-kart-ek-beklemede",
    "fatura-kart-ek-bos",
    "fatura-kart-ek-uyari",
  );
  sb.classList.remove(
    "fatura-kart-ek-beklemede",
    "fatura-kart-ek-bos",
    "fatura-kart-ek-uyari",
  );

  if (durum === "hata") {
    ir.classList.add("fatura-kart-ek-uyari");
    sb.classList.add("fatura-kart-ek-uyari");
    ir.textContent = "İrsaliye no: yüklenemedi";
    sb.textContent = arifogluModuMu()
      ? "İrsaliye şube: yüklenemedi"
      : "Şube / sipariş: yüklenemedi";
    sb.style.whiteSpace = "";
    kartiListeDisiYap(art);
    filtreKapat();
    yenileFaturaListeGorunurluk();
    return;
  }
  if (!ozet) {
    kartiListeDisiYap(art);
    filtreKapat();
    yenileFaturaListeGorunurluk();
    return;
  }
  if (ozet.irsaliyeler.length) {
    ir.textContent = `İrsaliye no (${ozet.irsaliyeler.length}): ${ozet.irsaliyeler.join(" · ")}`;
  } else {
    ir.classList.add("fatura-kart-ek-bos");
    ir.textContent = "İrsaliye no: yok";
  }

  if (arifogluModuMu()) {
    if (ozet.irsaliyeler.length) {
      const m = arifogluKartSubeMetni(ozet.irsaliyeler);
      sb.style.whiteSpace = "pre-line";
      sb.textContent = m.text;
      if (m.uyari) sb.classList.add("fatura-kart-ek-uyari");
      art.dataset.subeAdi = m.subeAdiDataset;
      arifogluIrsaliyeSubeKuyruga(ozet.irsaliyeler);
    } else {
      sb.classList.add("fatura-kart-ek-bos");
      sb.style.whiteSpace = "";
      sb.textContent = "İrsaliye şube: yok";
    }
  } else {
    sb.style.whiteSpace = "";
    let subOz = siparislerdenSubeOzeti(ozet.siparisler, ozet.irsaliyeler);
    if (!subOz.subeAdi && ozet.notSube && ozet.notSube.subeAdi) {
      subOz = {
        subeAdi: ozet.notSube.subeAdi,
        magazaNo: ozet.notSube.magazaNo ?? null,
      };
    }
    const sm = subOz.subeAdi
      ? {
          bos: false,
          uyari: false,
          text: `Şube: ${subOz.subeAdi}${subOz.magazaNo != null ? ` · mağaza ${subOz.magazaNo}` : ""}`,
        }
      : subeOzetiModel(ozet.siparisler);
    if (sm.bos) {
      sb.classList.add("fatura-kart-ek-bos");
      sb.textContent = "Şube / sipariş: yok";
    } else {
      sb.textContent = sm.text;
      if (sm.uyari) sb.classList.add("fatura-kart-ek-uyari");
    }
    art.dataset.subeAdi = subOz.subeAdi || "";
  }

  if (!ozet.irsaliyeler.length) {
    kartIrsaliyesizBolumuneTasi(art);
  } else if (ozet.irsaliyeler.length > 1) {
    // Şube öneki eşleşmese bile çoklu irsaliyeli kartı gizleme; bölümünde göster.
    kartCokluIrsaliyeBolumuneTasi(art, ozet.irsaliyeler.length);
  } else {
    // İrsaliyesi olan tek belgeler şube öneki eşleşmese de listede kalır.
    delete art.dataset.listeBolumu;
    kartiListeIcineAl(art);
  }
  filtreKapat();
  yenileFaturaListeGorunurluk();
}

function kartGuidIleBul(guid) {
  const g = String(guid || "").trim();
  if (!g) return null;
  for (const kont of tumFaturaGridKonteynerleri()) {
    try {
      const hit = kont.querySelector(
        `article.fatura-kart[data-guid="${CSS.escape(g)}"]`,
      );
      if (hit) return hit;
    } catch {
      for (const el of kont.querySelectorAll("article.fatura-kart")) {
        if (el.dataset.guid === g) return el;
      }
    }
  }
  return null;
}

/** @returns {Record<string, any>} */
function xmlKartOzetSessionOku() {
  try {
    const raw = sessionStorage.getItem(YORE_XML_OZET_SESSION_KEY);
    if (!raw) return {};
    const j = JSON.parse(raw);
    return j && typeof j === "object" && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

/** @param {Record<string, any>} map */
function xmlKartOzetSessionYaz(map) {
  try {
    sessionStorage.setItem(YORE_XML_OZET_SESSION_KEY, JSON.stringify(map));
  } catch {
    /* quota — satırları düşürüp dene */
    try {
      /** @type {Record<string, any>} */
      const dar = {};
      for (const [g, v] of Object.entries(map || {})) {
        if (!v || typeof v !== "object") continue;
        dar[g] = {
          irsaliyeler: v.irsaliyeler || [],
          siparisler: v.siparisler || [],
          notSube: v.notSube || null,
          tahminiSubeAdi: v.tahminiSubeAdi || "",
          tahminiMagazaNo: v.tahminiMagazaNo ?? null,
          issueDateIso: v.issueDateIso || "",
          legalMonetary: v.legalMonetary || null,
        };
      }
      sessionStorage.setItem(YORE_XML_OZET_SESSION_KEY, JSON.stringify(dar));
    } catch {
      /* ignore */
    }
  }
}

/**
 * @param {string} guid
 * @param {Record<string, unknown>} kayit
 */
function xmlKartOzetSessionKaydet(guid, kayit) {
  const g = String(guid || "").trim();
  if (!g || !kayit) return;
  const all = xmlKartOzetSessionOku();
  all[g] = kayit;
  xmlKartOzetSessionYaz(all);
}

/** @param {string[]} guidler */
function xmlKartOzetSessionSil(guidler) {
  const all = xmlKartOzetSessionOku();
  let degisti = false;
  for (const g0 of guidler || []) {
    const g = String(g0 || "").trim();
    if (g && g in all) {
      delete all[g];
      degisti = true;
    }
  }
  if (degisti) xmlKartOzetSessionYaz(all);
}

/** Güncel liste GUID’leri dışındaki önbellek kayıtlarını atar. */
function xmlKartOzetSessionListeyeKirp(kalemler) {
  const keep = new Set(
    (Array.isArray(kalemler) ? kalemler : [])
      .map((k) => String(k?.guid || "").trim())
      .filter(Boolean),
  );
  const all = xmlKartOzetSessionOku();
  let degisti = false;
  for (const g of Object.keys(all)) {
    if (!keep.has(g)) {
      delete all[g];
      degisti = true;
    }
  }
  if (degisti) xmlKartOzetSessionYaz(all);
}

/**
 * Session XML özetini karta uygular (ağ yok).
 * @param {Record<string, any>} onbellekHarita
 * @returns {boolean}
 */
function kartXmlOzetiniOnbellektenUygula(guid, art, k, analizRef, onbellekHarita) {
  const onb = onbellekHarita?.[guid];
  if (!onb || typeof onb !== "object") return false;
  if (!Array.isArray(onb.irsaliyeler) || !Array.isArray(onb.siparisler))
    return false;

  const ozet = {
    irsaliyeler: onb.irsaliyeler,
    siparisler: onb.siparisler,
    notSube: onb.notSube || null,
  };
  const onbLm = onb.legalMonetary || null;
  const onbSatirlar = Array.isArray(onb.satirlar) ? onb.satirlar : [];
  const satirKdvDahil =
    onbLm?.satirKdvDahil != null && Number.isFinite(Number(onbLm.satirKdvDahil))
      ? Number(onbLm.satirKdvDahil)
      : ublKalemlerdenKdvDahilToplam(onbSatirlar);
  asistanXmlMetaCache.set(guid, {
    irsaliyeler: ozet.irsaliyeler,
    siparisler: ozet.siparisler,
    tahminiSubeAdi: String(onb.tahminiSubeAdi || ""),
    tahminiMagazaNo:
      onb.tahminiMagazaNo == null ? null : Number(onb.tahminiMagazaNo),
    issueDateIso: String(onb.issueDateIso || ""),
    legalMonetary: onbLm
      ? { ...onbLm, satirKdvDahil }
      : satirKdvDahil != null
        ? { payable: null, taxInclusive: null, lineExtension: null, currency: "", satirKdvDahil }
        : null,
  });
  if (onbSatirlar.length > 0) {
    asistanKalemCacheKaydet(guid, onbSatirlar);
  }
  kartXmlOzetYaz(art, ozet, "tamam");
  if (ozetListeyeUygunMu(ozet)) {
    analizRef.basariliParcalar.push({
      meta: {
        guid,
        eFaturaID: String(k.eFaturaID ?? ""),
        faturaTipi: String(k.faturaTipi ?? ""),
      },
      lm: onb.legalMonetary || {},
      satirlar: Array.isArray(onb.satirlar) ? onb.satirlar : [],
    });
  } else {
    analizRef.listeDisiXmlTamam++;
  }
  return true;
}

/**
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili: string }} auth
 */
async function kartlaraXmlOzetleriBas(auth, kalemler) {
  const list = kalemler.filter((k) => String(k.guid || "").trim());
  const n = list.length;
  if (!n || !auth) return;

  xmlKartOzetSessionListeyeKirp(list);
  const onbellekHarita = xmlKartOzetSessionOku();

  const analizRef = {
    toplamFatura: n,
    islenen: 0,
    basariliParcalar: [],
    listeDisiXmlTamam: 0,
  };
  aktifAnaliz = analizRef;
  analizPaneliAcVeBeklemede(n);

  let siradaki = 0;

  async function iscisi() {
    for (; ;) {
      if (aktifAnaliz !== analizRef) break;
      const i = siradaki++;
      if (i >= n) break;
      const k = list[i];
      const guid = String(k.guid).trim();
      const art = kartGuidIleBul(guid);
      if (!art) {
        analizKayitTamamlandi(analizRef);
        continue;
      }
      if (
        kartXmlOzetiniOnbellektenUygula(
          guid,
          art,
          k,
          analizRef,
          onbellekHarita,
        )
      ) {
        analizKayitTamamlandi(analizRef);
        continue;
      }
      try {
        const r = await fetch(xmlApiUrl(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            uuid: guid,
            kullaniciKodu: auth.kullaniciKodu,
            sifre: auth.sifre,
            calismaYili: auth.calismaYili,
            eFaturaTipi: 1,
            eBelgeTipi: 1,
          }),
        });
        const j = await r.json();
        if (aktifAnaliz !== analizRef) break;
        const artGuncel = kartGuidIleBul(guid);
        if (!artGuncel) {
          analizKayitTamamlandi(analizRef);
          continue;
        }
        if (!j.basarili || typeof j.xml !== "string") {
          kartXmlOzetYaz(artGuncel, null, "hata");
          analizKayitTamamlandi(analizRef);
          continue;
        }
        const parser = new DOMParser();
        const doc = parser.parseFromString(j.xml, "application/xml");
        if (doc.querySelector("parsererror")) {
          kartXmlOzetYaz(artGuncel, null, "hata");
          analizKayitTamamlandi(analizRef);
          continue;
        }
        const ozetIrs = irsaliyeNumaralariniTopla(doc);
        const ozetSip = siparisNumaralariniTopla(doc);
        const ozetNotMetni = ublNotMetniniTopla(doc).join(" | ");
        const ozet = {
          irsaliyeler: ozetIrs,
          siparisler: ozetSip,
          notSube: notMetnindenSubeCoz(ozetNotMetni),
        };
        docAsistanBaglamKaydet(guid, doc);
        const meta = asistanXmlMetaCache.get(guid);
        const satirlar = tumInvoiceLine(doc.documentElement).map(ublSatirOku);
        const lm = meta?.legalMonetary || {
          ...legalMonetaryToplamlari(doc),
          satirKdvDahil: ublKalemlerdenKdvDahilToplam(satirlar),
        };
        xmlKartOzetSessionKaydet(guid, {
          irsaliyeler: ozetIrs,
          siparisler: ozetSip,
          notSube: ozet.notSube,
          tahminiSubeAdi: meta?.tahminiSubeAdi || "",
          tahminiMagazaNo: meta?.tahminiMagazaNo ?? null,
          issueDateIso: meta?.issueDateIso || ublFaturaIssueDateIso(doc),
          legalMonetary: lm,
          satirlar,
        });
        kartXmlOzetYaz(artGuncel, ozet, "tamam");
        // Ne SBE öneki ne de sabit Not deseni eşleşmediyse, son çare olarak
        // Not metnini yapay zekâya gönderip izinli şubelerden birine eşle.
        if (
          !arifogluModuMu() &&
          !siparislerdenSubeOzeti(ozetSip, ozetIrs).subeAdi &&
          !ozet.notSube.subeAdi
        ) {
          void notSubeAiFallbackUygula(guid, ozet, ozetNotMetni, artGuncel);
        }
        void faturaArsivSunucuyaGonder(
          docIleArsivPayload(
            guid,
            doc,
            "kart_xml_onyukleme",
            {
              eFaturaID: String(k.eFaturaID ?? ""),
              cariUnvan: String(k.cariUnvan ?? ""),
              faturaTipi: String(k.faturaTipi ?? ""),
              subeAdiFromDataset: String(artGuncel.dataset.subeAdi ?? ""),
            },
            {
              xmlMetin: j.xml,
              genisDetay: {
                stokTamponNotu:
                  "Stok tamponu her yenilemede Mikro StokListesiV2 ile güncellenir; kartlar sürüme göre değişebilir. Liste özetinde sto_satis_fiyat çoğu kurulumda gelmez; sto_standartmaliyet maliyet göstergesi olabilir. Satış birim fiyatı UBL fatura kaleminde (birimFiyat) bulunur.",
              },
            },
          ),
        );
        if (ozetListeyeUygunMu(ozet)) {
          analizRef.basariliParcalar.push({
            meta: {
              guid,
              eFaturaID: String(k.eFaturaID ?? ""),
              faturaTipi: String(k.faturaTipi ?? ""),
            },
            lm,
            satirlar,
          });
        } else {
          analizRef.listeDisiXmlTamam++;
        }
      } catch {
        const artGuncel = kartGuidIleBul(guid);
        if (artGuncel) kartXmlOzetYaz(artGuncel, null, "hata");
      }
      analizKayitTamamlandi(analizRef);
    }
  }

  const paralel = Math.min(XML_KART_ONYUKLEME_PARALEL, n);
  await Promise.all(Array.from({ length: paralel }, () => iscisi()));

  gridleriFaturaNoyaGoreSirala();
}

/** Bir grid içindeki kartları fatura numarasına (data-efatura-id) göre sıralar. */
function gridiFaturaNoyaGoreSirala(gridEl) {
  if (!gridEl) return;
  const kartlar = Array.from(
    gridEl.querySelectorAll(":scope > article.fatura-kart"),
  );
  if (kartlar.length < 2) return;
  kartlar.sort((a, b) =>
    String(a.dataset.efaturaId ?? "").localeCompare(
      String(b.dataset.efaturaId ?? ""),
      "tr",
      { numeric: true, sensitivity: "base" },
    ),
  );
  for (const k of kartlar) gridEl.appendChild(k);
}

/** Tüm bölümleri (tek irsaliyeli / çoklu irsaliye / irsaliyesiz) kendi içinde fatura no'ya göre sıralar. */
function gridleriFaturaNoyaGoreSirala() {
  for (const g of tumFaturaGridKonteynerleri()) {
    gridiFaturaNoyaGoreSirala(g);
  }
}

/**
 * @param {unknown} v
 * @returns {number | null}
 */
function kalemSayiya(v) {
  if (v == null || v === "") return null;
  const n =
    typeof v === "number"
      ? v
      : Number(
        String(v)
          .trim()
          .replace(/\s/g, "")
          .replace(",", "."),
      );
  return Number.isFinite(n) ? n : null;
}

/**
 * @param {number | null | undefined} n
 * @param {number} [ondalik]
 */
function kalemSayiGoster(n, ondalik = 2) {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("tr-TR", {
    minimumFractionDigits: ondalik,
    maximumFractionDigits: ondalik,
  });
}

/**
 * XML ↔ Mikro karşılaştırma hücresi (üstte XML, ortada Mikro, altta Δ).
 * @param {number | null} xmlDeger
 * @param {number | null} mikroDeger
 * @param {number} esik
 * @param {number} [ondalik]
 * @returns {{ td: HTMLTableCellElement, farkli: boolean }}
 */
function kalemKarsilastirHucre(xmlDeger, mikroDeger, esik, ondalik = 2) {
  const td = document.createElement("td");
  td.className = "num kalem-karsilastir-hucre";

  const xmlSpan = document.createElement("div");
  xmlSpan.className = "kk-xml";
  xmlSpan.textContent = `XML ${kalemSayiGoster(xmlDeger, ondalik)}`;

  const mikroSpan = document.createElement("div");
  mikroSpan.className = "kk-mikro";
  mikroSpan.textContent = `Mikro ${kalemSayiGoster(mikroDeger, ondalik)}`;

  const deltaSpan = document.createElement("div");
  deltaSpan.className = "kk-delta";

  let farkli = false;
  if (xmlDeger != null && mikroDeger != null) {
    const delta = irsaliyeKurusYuvarla(mikroDeger - xmlDeger);
    farkli = Math.abs(delta) >= esik;
    deltaSpan.textContent =
      delta === 0
        ? "Δ 0"
        : `Δ ${delta > 0 ? "+" : ""}${kalemSayiGoster(delta, ondalik)}`;
    deltaSpan.classList.add(farkli ? "farkli" : "uyumlu");
  } else if (mikroDeger == null) {
    deltaSpan.textContent = "Δ —";
    farkli = xmlDeger != null;
    if (farkli) deltaSpan.classList.add("farkli");
  } else {
    deltaSpan.textContent = "Δ —";
  }

  td.appendChild(xmlSpan);
  td.appendChild(mikroSpan);
  td.appendChild(deltaSpan);
  return { td, farkli };
}

/**
 * Kalemler ekranı için Mikro irsaliye satırı eşlemesi (stok + miktar öncelikli).
 * @param {unknown[]} sqlSatirlar
 * @param {string} stokKod
 * @param {number} miktar
 * @param {Set<string>} kullanilanSthGuid
 * @returns {Record<string, unknown> | null}
 */
function kalemMikroSatirEsle(sqlSatirlar, stokKod, miktar, kullanilanSthGuid) {
  if (!Array.isArray(sqlSatirlar) || !stokKod) return null;
  /** @type {Record<string, unknown>[]} */
  const adaylar = [];
  for (const row of sqlSatirlar) {
    const rec = /** @type {Record<string, unknown>} */ (row);
    const kod = String(rec.sth_stok_kod ?? rec.STH_STOK_KOD ?? "").trim();
    if (!sqlStokKoduEslesir(stokKod, kod)) continue;
    const g = mikroSatirGuidNormalize(rec.sth_Guid ?? rec.STH_GUID ?? "");
    if (!g || kullanilanSthGuid.has(g)) continue;
    if (miktar > 0) {
      const m = Number(rec.sth_miktar ?? rec.STH_MIKTAR);
      if (irsaliyeMiktarEslesir(miktar, m)) {
        kullanilanSthGuid.add(g);
        return rec;
      }
    }
    adaylar.push(rec);
  }
  // Karşılaştırma ekranı: miktar farklı olsa bile stok eşleşmesini göster.
  if (adaylar.length === 0) return null;
  const sec = adaylar[0];
  const g = mikroSatirGuidNormalize(sec.sth_Guid ?? sec.STH_GUID ?? "");
  if (g) kullanilanSthGuid.add(g);
  return sec;
}

/**
 * @param {string} xmlStr
 * @param {{ sqlSatirlar?: unknown[], mikroUyari?: string }} [secenekler]
 */
function ublKalemTabloDoldur(xmlStr, secenekler = {}) {
  kalemTbody.replaceChildren();
  irsaliyeSatir.textContent = "";
  irsaliyeSatir.hidden = true;
  if (subeSatir) {
    subeSatir.textContent = "";
    subeSatir.hidden = true;
    subeSatir.classList.remove("sube-satir-uyari");
  }
  if (xmlEbelgeKimlikOzet) xmlEbelgeKimlikOzet.textContent = "";

  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlStr, "application/xml");
  const perr = doc.querySelector("parsererror");
  if (perr) {
    kalemOzet.textContent =
      "Fatura kalemleri okunamadı. Belge yapısı beklenenden farklı olabilir.";
    return 0;
  }

  const root = doc.documentElement;
  const irsaliyeler = irsaliyeNumaralariniTopla(doc);
  irsaliyeGoster(irsaliyeler);
  const siparisler = siparisNumaralariniTopla(doc);
  subeXmldenGoster(siparisler);

  const hamSiraliGuids = eBelgeXmlHamindenSiraliGuidler(xmlStr);
  const belgeUuid = ublBelgeUuidBul(doc);
  if (xmlEbelgeKimlikOzet) {
    /** @type {string[]} */
    const parcalar = [];
    if (belgeUuid) parcalar.push(`Belge UUID: ${belgeUuid}`);
    parcalar.push(
      `Ham metinde sıralı sth_guid benzeri: ${hamSiraliGuids.length} adet`,
    );
    if (hamSiraliGuids.length) {
      const lim = 12;
      parcalar.push(
        hamSiraliGuids.length <= lim
          ? hamSiraliGuids.join(", ")
          : `${hamSiraliGuids.slice(0, lim).join(", ")} … (+${hamSiraliGuids.length - lim})`,
      );
    }
    xmlEbelgeKimlikOzet.textContent = parcalar.join(" · ");
  }

  const satirlar = tumInvoiceLine(root);
  if (satirlar.length === 0) {
    kalemOzet.textContent =
      "Bu belgede fatura satırı (InvoiceLine) bulunamadı.";
    return 0;
  }

  const sqlSatirlar = Array.isArray(secenekler.sqlSatirlar)
    ? secenekler.sqlSatirlar
    : [];
  const kullanilanSthGuid = new Set();
  let eslesen = 0;
  let farkliSatir = 0;
  let eslesmeyen = 0;

  let toplamXmlTutar = 0;
  let toplamMikroTutar = 0;
  let toplamXmlVergi = 0;
  let toplamMikroVergi = 0;
  let mikroTutarVar = false;
  let mikroVergiVar = false;

  for (let si = 0; si < satirlar.length; si++) {
    const line = satirlar[si];
    const k = ublSatirOku(line);
    const tr = document.createElement("tr");

    const miktarXml = kalemSayiya(k.qty);
    const hedef = irsaliyeFaturaSatirDegerleri(
      k,
      miktarXml != null && miktarXml > 0 ? miktarXml : 0,
    );
    const tutarXml =
      hedef?.tutarHaric ??
      kalemSayiya(k.tutar) ??
      kalemSayiya(ebSatirTutarHesapla(k));
    const bfXml =
      hedef?.birimFiyat ??
      kalemSayiya(k.bFiyat) ??
      (tutarXml != null && miktarXml != null && miktarXml > 0
        ? Math.round((tutarXml / miktarXml) * 1e6) / 1e6
        : null);
    const vergiXml = kalemSayiya(k.satirVergiTutari);

    const xmlStok =
      String(k.stokKodu || "").trim() || urundenStokKoduYedek(k.urun);
    let canonStok = xmlStok;
    if (ebBarkodGibiMi(canonStok)) {
      const mkBar = stokBarkoddanMikroKod(canonStok);
      if (mkBar) canonStok = mkBar;
    }

    let mikroRec = null;
    if (sqlSatirlar.length > 0) {
      if (canonStok) {
        mikroRec = kalemMikroSatirEsle(
          sqlSatirlar,
          canonStok,
          miktarXml || 0,
          kullanilanSthGuid,
        );
      }
      if (!mikroRec && xmlStok && xmlStok !== canonStok) {
        mikroRec = kalemMikroSatirEsle(
          sqlSatirlar,
          xmlStok,
          miktarXml || 0,
          kullanilanSthGuid,
        );
      }
    }

    const miktarMikro = mikroRec
      ? kalemSayiya(mikroRec.sth_miktar ?? mikroRec.STH_MIKTAR)
      : null;
    const bfMikro = mikroRec
      ? kalemSayiya(mikroRec.sth_birimfiyat ?? mikroRec.STH_BIRIMFIYAT)
      : null;
    const tutarMikro = mikroRec
      ? kalemSayiya(mikroRec.sth_tutar ?? mikroRec.STH_TUTAR)
      : null;
    const vergiMikro = mikroRec
      ? kalemSayiya(mikroRec.sth_vergi ?? mikroRec.STH_VERGI)
      : null;
    const mikroStok = mikroRec
      ? String(mikroRec.sth_stok_kod ?? mikroRec.STH_STOK_KOD ?? "").trim()
      : "";

    if (tutarXml != null) toplamXmlTutar += tutarXml;
    if (vergiXml != null) toplamXmlVergi += vergiXml;
    if (tutarMikro != null) {
      toplamMikroTutar += tutarMikro;
      mikroTutarVar = true;
    }
    if (vergiMikro != null) {
      toplamMikroVergi += vergiMikro;
      mikroVergiVar = true;
    }

    const mikK = kalemKarsilastirHucre(
      miktarXml,
      miktarMikro,
      IRSALIYE_MIKTAR_TOLERANS,
      3,
    );
    const bfK = kalemKarsilastirHucre(
      bfXml,
      bfMikro,
      IRSALIYE_FIYAT_TOLERANS,
      6,
    );
    const tutK = kalemKarsilastirHucre(
      tutarXml,
      tutarMikro,
      IRSALIYE_TUTAR_TOLERANS,
      2,
    );
    const vergiK = kalemKarsilastirHucre(vergiXml, vergiMikro, 0.01, 4);

    const satirFarkli =
      !!mikroRec &&
      (mikK.farkli || bfK.farkli || tutK.farkli || vergiK.farkli);
    if (mikroRec) {
      eslesen++;
      if (satirFarkli) {
        farkliSatir++;
        tr.classList.add("kalem-satir-farkli");
      }
    } else {
      eslesmeyen++;
      tr.classList.add("kalem-satir-eslesmedi");
    }

    const tdSira = document.createElement("td");
    tdSira.textContent = k.id || String(si + 1);

    const tdUrun = document.createElement("td");
    tdUrun.className = "col-urun";
    tdUrun.textContent = k.urun || "—";
    if (k.birim) {
      const birimNot = document.createElement("div");
      birimNot.style.color = "#64748b";
      birimNot.style.fontSize = "0.9em";
      birimNot.textContent = `Birim: ${birimEtiket(k.birim)} · KDV ${kdvOranEtiketi(k.kdvOranlari)}`;
      tdUrun.appendChild(birimNot);
    }

    const tdStok = document.createElement("td");
    const stokXmlDiv = document.createElement("div");
    stokXmlDiv.textContent = `XML ${xmlStok || "—"}`;
    const stokMikroDiv = document.createElement("div");
    stokMikroDiv.style.color = "#475569";
    stokMikroDiv.style.fontSize = "0.92em";
    stokMikroDiv.textContent = `Mikro ${mikroStok || "—"}`;
    tdStok.appendChild(stokXmlDiv);
    tdStok.appendChild(stokMikroDiv);

    const tdDurum = document.createElement("td");
    const durumSpan = document.createElement("span");
    durumSpan.className = "kalem-durum-etiket";
    if (!mikroRec) {
      durumSpan.classList.add("eslesmedi");
      durumSpan.textContent = "Mikro satır yok";
    } else if (satirFarkli) {
      durumSpan.classList.add("farkli");
      /** @type {string[]} */
      const farklar = [];
      if (mikK.farkli) farklar.push("miktar");
      if (bfK.farkli) farklar.push("bf");
      if (tutK.farkli) farklar.push("tutar");
      if (vergiK.farkli) farklar.push("vergi");
      durumSpan.textContent = `Farklı (${farklar.join(", ")})`;
    } else {
      durumSpan.classList.add("uyumlu");
      durumSpan.textContent = "Uyumlu";
    }
    tdDurum.appendChild(durumSpan);

    tr.appendChild(tdSira);
    tr.appendChild(tdUrun);
    tr.appendChild(tdStok);
    tr.appendChild(mikK.td);
    tr.appendChild(bfK.td);
    tr.appendChild(tutK.td);
    tr.appendChild(vergiK.td);
    tr.appendChild(tdDurum);
    kalemTbody.appendChild(tr);
  }

  const trToplam = document.createElement("tr");
  trToplam.className = "kalem-toplam-satir";

  const tdtSira = document.createElement("td");
  tdtSira.textContent = "Toplam";
  tdtSira.style.fontWeight = "700";

  const tdtUrun = document.createElement("td");
  tdtUrun.colSpan = 2;
  tdtUrun.textContent = `${satirlar.length} XML kalem · ${eslesen} Mikro eşleşti`;

  const tdtMik = document.createElement("td");
  tdtMik.textContent = "";

  const tdtBf = document.createElement("td");
  tdtBf.textContent = "";

  const tutToplam = kalemKarsilastirHucre(
    toplamXmlTutar,
    mikroTutarVar ? toplamMikroTutar : null,
    IRSALIYE_TUTAR_TOLERANS,
    2,
  );
  const vergiToplam = kalemKarsilastirHucre(
    toplamXmlVergi,
    mikroVergiVar ? toplamMikroVergi : null,
    0.01,
    2,
  );

  const tdtDurum = document.createElement("td");
  tdtDurum.textContent = "";

  trToplam.appendChild(tdtSira);
  trToplam.appendChild(tdtUrun);
  trToplam.appendChild(tdtMik);
  trToplam.appendChild(tdtBf);
  trToplam.appendChild(tutToplam.td);
  trToplam.appendChild(vergiToplam.td);
  trToplam.appendChild(tdtDurum);
  kalemTbody.appendChild(trToplam);

  /** @type {string[]} */
  const ozetParca = [
    `${satirlar.length} XML kalem`,
    sqlSatirlar.length
      ? `${sqlSatirlar.length} Mikro irsaliye satırı`
      : "Mikro irsaliye satırı yok",
    `${eslesen} eşleşti`,
  ];
  if (farkliSatir > 0) ozetParca.push(`${farkliSatir} farklı (kırmızı)`);
  if (eslesmeyen > 0) ozetParca.push(`${eslesmeyen} eşleşmedi (turuncu)`);
  if (secenekler.mikroUyari) ozetParca.push(secenekler.mikroUyari);
  kalemOzet.textContent = ozetParca.join(" · ");

  return satirlar.length;
}

async function pdfAc(guid) {
  if (!oturum?.auth) {
    alert("Oturum bilgisi yok. Giriş sayfasından tekrar deneyin.");
    return;
  }
  const uid = String(guid || "").trim();
  if (!uid) {
    alert("Bu fatura için GUID bulunamadı.");
    return;
  }

  xmlModalKapat();
  pdfModal.hidden = false;
  pdfYukleniyor.hidden = false;
  pdfCerceve.removeAttribute("src");
  if (sonPdfUrl) {
    URL.revokeObjectURL(sonPdfUrl);
    sonPdfUrl = null;
  }

  try {
    const r = await fetch(pdfApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuid: uid,
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
      }),
    });

    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("application/pdf")) {
      const blob = await r.blob();
      sonPdfUrl = URL.createObjectURL(blob);
      pdfCerceve.src = sonPdfUrl;
      pdfYukleniyor.hidden = true;
      void pdfNotSubeLogla(uid);
      return;
    }

    let msg = "PDF alınamadı.";
    try {
      const j = await r.json();
      msg = j.hata || j.message || msg;
    } catch {
      /* */
    }
    alert(msg);
    pdfModalKapat();
  } catch (e) {
    alert(String(e.message || e));
    pdfModalKapat();
  }
}

/**
 * PDF açılınca: UBL Note alanındaki şube ipucunu (U.Mumcu, E.tepe…) çözüp
 * konsola loglar. Yalnızca tanılama/loglama amaçlıdır; listeyi değiştirmez.
 * @param {string} uid
 */
async function pdfNotSubeLogla(uid) {
  try {
    const r = await fetch(xmlApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuid: uid,
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
        eFaturaTipi: 1,
        eBelgeTipi: 1,
      }),
    });
    const j = await r.json();
    if (!j?.basarili || typeof j.xml !== "string") return;
    const doc = new DOMParser().parseFromString(j.xml, "application/xml");
    if (doc.querySelector("parsererror")) return;

    const notlar = ublNotMetniniTopla(doc);
    const notMetni = notlar.join(" | ");
    const subeCoz = notMetnindenSubeCoz(notMetni);
    const card = kartGuidIleBul(uid);

    // Sunucu terminaline logla.
    void fetch(notSubeLogApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        guid: uid,
        eFaturaID: String(card?.dataset?.efaturaId ?? ""),
        notMetni,
        notSube: subeCoz.subeAdi,
        notAnahtar: subeCoz.eslesen,
        sbeSube: String(card?.dataset?.subeAdi ?? ""),
      }),
    }).catch(() => { });
  } catch (e) {
    console.warn("[ivmegida][not-sube] okunamadı:", e?.message || e);
  }
}

async function xmlAc(guid) {
  if (!oturum?.auth) {
    alert("Oturum bilgisi yok. Giriş sayfasından tekrar deneyin.");
    return;
  }
  const uid = String(guid || "").trim();
  if (!uid) {
    alert("Bu fatura için GUID bulunamadı.");
    return;
  }

  pdfModalKapat();
  xmlModal.hidden = false;
  xmlYukleniyor.hidden = false;
  kalemPanel.hidden = true;
  kalemTbody.replaceChildren();
  kalemOzet.textContent = "";
  if (xmlEbelgeKimlikOzet) xmlEbelgeKimlikOzet.textContent = "";

  try {
    const r = await fetch(xmlApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuid: uid,
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
        eFaturaTipi: 1,
        eBelgeTipi: 1,
      }),
    });

    const j = await r.json();
    if (!j.basarili || typeof j.xml !== "string") {
      alert(j.hata || "XML alınamadı.");
      xmlModalKapat();
      return;
    }

    const parser = new DOMParser();
    const doc = parser.parseFromString(j.xml, "application/xml");
    if (doc.querySelector("parsererror")) {
      alert("XML çözümlenemedi.");
      xmlModalKapat();
      return;
    }
    docAsistanBaglamKaydet(uid, doc);

    const card = kartGuidIleBul(uid);
    void faturaArsivSunucuyaGonder(
      docIleArsivPayload(
        uid,
        doc,
        "modal_kalemler",
        {
          eFaturaID: String(card?.dataset?.efaturaId ?? ""),
          cariUnvan: String(card?.dataset?.cariUnvan ?? ""),
          faturaTipi: String(card?.dataset?.faturaTipMetin ?? ""),
          subeAdiFromDataset: String(card?.dataset?.subeAdi ?? ""),
        },
        { xmlMetin: j.xml },
      ),
    );

    xmlYukleniyor.textContent = 'XML okundu — Mikro irsaliye satırları çekiliyor…';

    /** @type {unknown[]} */
    let sqlSatirlar = [];
    /** @type {string} */
    let mikroUyari = '';
    const irsaliyeNos = irsaliyeNumaralariniTopla(doc);
    if (irsaliyeNos.length > 0) {
      try {
        const rSat = await fetch(irsaliyeSatirlariApiUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kullaniciKodu: oturum.auth.kullaniciKodu,
            sifre: oturum.auth.sifre,
            calismaYili: oturum.auth.calismaYili,
            irsaliyeNos,
          }),
        });
        const jSat = await rSat.json().catch(() => ({}));
        if (jSat?.basarili && Array.isArray(jSat.satirlar)) {
          sqlSatirlar = jSat.satirlar;
        } else {
          mikroUyari =
            'Mikro Sql: ' + String(jSat?.hata || 'irsaliye satırı alınamadı');
        }
      } catch (eSat) {
        mikroUyari =
          'Mikro Sql hatası: ' + String(eSat?.message || eSat);
      }
    } else {
      mikroUyari = 'XML\'de irsaliye no yok — Mikro karşılaştırması yapılamadı';
    }

    ublKalemTabloDoldur(j.xml, { sqlSatirlar, mikroUyari });
    kalemPanel.hidden = false;
    xmlYukleniyor.hidden = true;
    xmlYukleniyor.textContent = 'XML yükleniyor…';
  } catch (e) {
    alert(String(e.message || e));
    xmlModalKapat();
  }
}

/**
 * İrsaliye satırı için StokKaydetV2 (onay modalı) — tampon tespiti veya İrsaliyeDuzelt hatası sonrası.
 * @param {{
 *   auth: { kullaniciKodu: string, sifre: string, calismaYili: number },
 *   k: ReturnType<typeof ublSatirOku>,
 *   dahiliStokKod: string,
 *   xmlStok: string,
 *   satirIndex: number,
 *   toplamSatir: number,
 *   hataMetni?: string,
 *   durum?: HTMLElement | null,
 *   islemAdimlari: string[],
 *   stokKartlariEklenen: { kod: string, ad: string, barkod?: string }[],
 *   mikroDedigiStok?: string,
 * }} ctx
 * @returns {Promise<{ basarili: boolean, iptal?: boolean, hata?: string }>}
 */
async function irsaliyeSatirStokKartiAcVeKaydet(ctx) {
  const {
    auth,
    k,
    dahiliStokKod,
    xmlStok,
    satirIndex,
    toplamSatir,
    hataMetni = "",
    durum = null,
    islemAdimlari,
    stokKartlariEklenen,
    mikroDedigiStok = "",
  } = ctx;
  const i = satirIndex;
  if (stokKartAcmaEngelliMi(dahiliStokKod)) {
    islemAdimlari.push(`  ${stokKartAcmaEngelMesaji(dahiliStokKod)}`);
    return { basarili: true, atlandi: true };
  }
  if (stokKartAcmaIsimEngelliMi(k?.urun)) {
    islemAdimlari.push(`  ${stokKartAcmaIsimEngelMesaji(k?.urun)}`);
    return { basarili: true, atlandi: true };
  }

  /** Tampon eksik barkod/kod — canlı Mikro araması */
  const canliAdaylar = [
    dahiliStokKod,
    xmlStok,
    mikroDedigiStok,
  ]
    .map((x) => String(x ?? "").trim())
    .filter(Boolean);
  for (const aday of [...new Set(canliAdaylar)]) {
    if (faturaStokKoduTampondaMi(aday)) {
      const mk = stokBarkoddanMikroKod(aday) || aday;
      islemAdimlari.push(
        `  Tamponda bulundu: «${aday}» → sto_kod=«${mk}» — StokKaydet atlandı.`,
      );
      return { basarili: true, sto_kod: mk, zatenMevcut: true };
    }
    const canli = await mikroStokCanliAraVeTamponaYaz(auth, aday);
    if (canli?.sto_kod) {
      islemAdimlari.push(
        `  Canlı Mikro araması: «${aday}» → sto_kod=«${canli.sto_kod}» — StokKaydet atlandı.`,
      );
      return {
        basarili: true,
        sto_kod: String(canli.sto_kod).trim(),
        zatenMevcut: true,
      };
    }
  }

  const barUygun = /^\d{8,14}$/.test(String(mikroDedigiStok || "").trim())
    ? String(mikroDedigiStok).trim()
    : /^\d{8,14}$/.test(String(xmlStok || "").trim())
      ? String(xmlStok).trim()
      : "";
  if (mikroDedigiStok && mikroDedigiStok !== dahiliStokKod) {
    islemAdimlari.push(
      `  Mikro hata metnindeki kod kullanılıyor: «${mikroDedigiStok}» (UBL «${dahiliStokKod || xmlStok || "—"}» yerine).`,
    );
  }
  if (hataMetni.trim()) {
    islemAdimlari.push(`  Stok kartı gerekçesi: «${hataMetni.slice(0, 320)}»`);
  }
  islemAdimlari.push(
    `  StokKaydetV2: sto_kod=${dahiliStokKod}, barkod=${barUygun || "sto_kod"}, «${String(k.urun || "").slice(0, 72)}»`,
  );

  const taslakSon = await stokKaydetTaslakHazirla(auth, k, {
    sto_kod: dahiliStokKod,
    sto_isim: String(k.urun || "").trim() || `Stok ${dahiliStokKod}`,
    ...(barUygun ? { bar_kodu: barUygun } : {}),
  });
  if (!taslakSon.basarili) {
    const h = String(taslakSon.hata || "Stok taslak hazırlanamadı.").slice(0, 280);
    islemAdimlari.push(`  Stok taslak hazırlanamadı: ${h}`);
    return { basarili: false, hata: h };
  }

  if (durum) {
    durum.textContent = `Satır ${i + 1}: yeni stok kartı — onay bekleniyor (${dahiliStokKod})…`;
    durum.classList.remove("fatura-kart-irsaliye-durum-hata");
  }
  const onaySon = await stokKaydetOnayModalBekle(
    /** @type {Record<string, unknown>} */(taslakSon.taslak),
    {
      satirIndex: i + 1,
      toplamSatir,
      hataMetni:
        hataMetni.trim() ||
        `Stok kodu «${dahiliStokKod}» Mikro stok listesinde bulunamadı.`,
      urun: String(k.urun || ""),
      adaylar: await mikroStokIsimAdaylariGetir(auth, String(k.urun || "")),
    },
  );
  if (!onaySon.onaylandi) {
    const iptalMesaj =
      onaySon.iptalMesaj ||
      "Yeni stok kartı kaydı iptal edildi; irsaliye güncellemesi durduruldu.";
    islemAdimlari.push(`  ${iptalMesaj}`);
    return { basarili: false, iptal: true, hata: iptalMesaj };
  }
  const secilen = onaySon.mevcutKart;
  if (secilen && String(secilen.sto_kod ?? "").trim()) {
    const gercekKod = String(secilen.sto_kod).trim();
    stokOzetiniTamponaEkle(
      /** @type {Record<string, unknown>} */ ({
        sto_kod: gercekKod,
        sto_isim: secilen.sto_isim,
        sto_birim1_ad: secilen.sto_birim1_ad,
        sto_Guid: secilen.sto_Guid,
        bar_kodu: secilen.bar_kodu,
      }),
    );
    islemAdimlari.push(
      `  Mevcut kart seçildi: «${gercekKod}» — StokKaydet atlandı.`,
    );
    return { basarili: true, sto_kod: gercekKod, zatenMevcut: true };
  }

  if (durum) {
    durum.textContent = `Satır ${i + 1}: StokKaydetV2 (${dahiliStokKod})…`;
  }
  const skSon = await mikroStokKaydetSatirdan(auth, k, {
    sto_kod: dahiliStokKod,
    onayliGovde: onaySon.govde,
  });

  if (skSon.basarili) {
    if (skSon.zatenMevcut && skSon.ozet) {
      stokOzetiniTamponaEkle(
        /** @type {Record<string, unknown>} */ (skSon.ozet),
      );
    }
    const gercekKod = String(
      skSon.ozet?.sto_kod ?? skSon.gonderilenStok?.sto_kod ?? dahiliStokKod,
    ).trim();
    const bark =
      barUygun ||
      String(skSon.ozet?.bar_kodu ?? "").trim() ||
      (/^\d{8,14}$/.test(String(dahiliStokKod || "").trim())
        ? String(dahiliStokKod).trim()
        : "");
    stokKartOzetiEkleBenzersiz(
      stokKartlariEklenen,
      gercekKod || dahiliStokKod,
      String(k.urun || "").trim(),
      bark || undefined,
    );
    islemAdimlari.push(
      skSon.zatenMevcut
        ? `  StokKaydetV2: kart zaten mevcut («${gercekKod || dahiliStokKod}») — mevcut kart kullanıldı.`
        : "  StokKaydetV2 başarılı.",
    );
    try {
      await stokListeOzetiTamponunuDoldur(auth, durum);
    } catch {
      /* tampon yenilenemese de kart oluştu */
    }
    return {
      basarili: true,
      sto_kod: gercekKod || dahiliStokKod,
      zatenMevcut: !!skSon.zatenMevcut,
    };
  }

  const hata = String(skSon.hata || "StokKaydetV2 reddedildi.").slice(0, 280);
  islemAdimlari.push(`  StokKaydetV2 reddi: ${hata}`);
  return { basarili: false, hata };
}

/**
 * @param {string} guid Fatura GUID
 * @param {{ sessizUyarilar?: boolean }} [secenekler]
 * @returns {Promise<{ basarili: boolean, hata?: string, irsaliyeGuncellenenSatir?: number, islemAdimlari?: string[], irsaliyeSatirOzeti?: { satirNo: number, stokKodu: string, miktar: number, urun: string }[], stokKartlariEklenen?: { kod: string, ad: string, barkod?: string }[] }>}
 */
async function irsaliyeKalemleriArkaPlanda(guid, secenekler = {}) {
  const sessiz = !!secenekler.sessizUyarilar;
  if (!oturum?.auth) {
    const h = "Oturum bilgisi yok. Giriş sayfasından tekrar deneyin.";
    if (!sessiz) alert(h);
    return { basarili: false, hata: h, irsaliyeGuncellenenSatir: 0 };
  }
  const uid = String(guid || "").trim();
  if (!uid) {
    const h = "Bu fatura için GUID bulunamadı.";
    if (!sessiz) alert(h);
    return { basarili: false, hata: h, irsaliyeGuncellenenSatir: 0 };
  }
  if (faturaArifogluMu(uid)) {
    if (!sessiz) alert(ARIFOGLU_YORE_AKISI_KAPALI_MESAJ);
    return { basarili: false, hata: ARIFOGLU_YORE_AKISI_KAPALI_MESAJ, irsaliyeGuncellenenSatir: 0 };
  }

  const card = kartGuidIleBul(uid);
  if (!card) {
    const h = "Fatura kartı bulunamadı.";
    if (!sessiz) alert(h);
    return { basarili: false, hata: h, irsaliyeGuncellenenSatir: 0 };
  }

  if (card.dataset.mikroKabulTamam === "1") {
    const h = "Bu fatura Mikro’da kabul edilmiş; irsaliye yeniden gönderilmez.";
    if (!sessiz) alert(h);
    return { basarili: false, hata: h, irsaliyeGuncellenenSatir: 0 };
  }

  const btnIr = card.querySelector('button[data-ac="irsaliye-sync"]');
  const durum = card.querySelector('[data-ek="irsaliye-sync"]');
  const cbKabul = card.querySelector('input[data-ek="kabul-sec"]');
  const btnKabul = card.querySelector('button[data-ac="fatura-kabul"]');
  if (card.dataset.irsaliyeBusy === "1") {
    const h = "Bu kart için İrsaliye işlemi zaten sürüyor.";
    if (!sessiz) alert(h);
    return { basarili: false, hata: h, irsaliyeGuncellenenSatir: 0 };
  }

  /** @type {{ basarili: boolean, hata?: string, irsaliyeGuncellenenSatir?: number, islemAdimlari?: string[], irsaliyeSatirOzeti?: { satirNo: number, stokKodu: string, miktar: number, urun: string }[], stokKartlariEklenen?: { kod: string, ad: string, barkod?: string }[] }} */
  let irsaliyeDonus = {
    basarili: false,
    hata: "İrsaliye tamamlanamadı.",
    irsaliyeGuncellenenSatir: 0,
  };

  card.dataset.irsaliyeBusy = "1";
  if (btnIr) btnIr.disabled = true;
  if (cbKabul) cbKabul.disabled = true;
  if (btnKabul) {
    btnKabul.disabled = true;
    btnKabul.textContent = "Fatura kabul";
  }
  if (durum) {
    durum.hidden = false;
    durum.textContent = "XML okunuyor…";
    durum.classList.remove("fatura-kart-irsaliye-durum-hata");
  }

  /** @type {string[]} */
  const islemAdimlari = [];
  /** @type {{ satirNo: number, stokKodu: string, miktar: number, urun: string }[]} */
  const irsaliyeSatirOzeti = [];
  /** @type {{ kod: string, ad: string, barkod?: string }[]} */
  const stokKartlariEklenen = [];
  /** Kart açılmayan kalemlerin Mikro sth_stok_kod’ları (ön kontrol muaf). */
  /** @type {Set<string>} */
  const stokOnKontrolMuafKodlar = new Set();
  try {
    const r = await fetch(xmlApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuid: uid,
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
        eFaturaTipi: 1,
        eBelgeTipi: 1,
      }),
    });
    const j = await r.json();
    if (!j.basarili || typeof j.xml !== "string") {
      throw new Error(j.hata || "XML alınamadı.");
    }

    const xmlHam = j.xml;

    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlHam, "application/xml");
    if (doc.querySelector("parsererror")) {
      throw new Error("Fatura XML çözümlenemedi.");
    }

    docAsistanBaglamKaydet(uid, doc);

    const satirEl = tumInvoiceLine(doc.documentElement);
    if (satirEl.length === 0) {
      throw new Error("Bu belgede fatura satırı (InvoiceLine) yok.");
    }

    islemAdimlari.push(
      `e-Belge XML alındı — ${satirEl.length} InvoiceLine; fatura UUID ${uid.slice(0, 8)}…`,
    );

    const irsaliyeListe = irsaliyeNumaralariniTopla(doc);
    const siparisListe = siparisNumaralariniTopla(doc);
    const siparisHam = String(siparisListe[0] || "").trim();
    const IRSALIYE_EKSIK_SATIR_CARI_KOD_YEDEK = "320.01.001";
    /** @type {{ guid: string }[] | null} */
    let guidPlan = null;
    /** @type {string} */
    let sqlUyari = "";
    /** @type {unknown[]} */
    let sqlSatirlar = [];

    if (durum) {
      durum.textContent =
        irsaliyeListe.length > 0
          ? "Paralel: SqlVeri irsaliye satırları + Mikro stok listesi…"
          : "Mikro stok listesi önbelleği yükleniyor…";
    }
    const stokTamponPromise = stokListeOzetiTamponunuDoldur(
      oturum.auth,
      null,
    );

    /** @type {{ basarili?: boolean, satirlar?: unknown[], hata?: string, sqlOzeti?: unknown }} */
    let jSat = { basarili: true, satirlar: [] };

    if (irsaliyeListe.length > 0) {
      if (durum) {
        durum.textContent =
          irsaliyeListe.length > 1
            ? `Mikro irsaliye satırları (${irsaliyeListe.length} belge); stok tamponu paralel…`
            : "Mikro irsaliye satırları + stok tamponu paralel…";
      }
      const irsaliyeSatirIstekGovde = {
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
        irsaliyeNos: irsaliyeListe,
      };
      const irsaliyeSatirIstekUrl = irsaliyeSatirlariApiUrl();
      console.log("[ivmegida][sth_Guid] İvme isteği", {
        url: irsaliyeSatirIstekUrl,
        method: "POST",
        body: {
          ...irsaliyeSatirIstekGovde,
          sifre: "(gizli)",
        },
      });
      islemAdimlari.push(
        `[sth_Guid] POST ${irsaliyeSatirIstekUrl} — irsaliyeNos: «${irsaliyeListe.join("», «")}»`,
      );
      try {
        const rSat = await fetch(irsaliyeSatirIstekUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(irsaliyeSatirIstekGovde),
        });
        jSat = await rSat.json().catch(() => ({}));
        if (typeof jSat.sqlSorgu === "string" && jSat.sqlSorgu.trim()) {
          console.log("[ivmegida][sth_Guid] Mikro SqlVeri SQLSorgu", jSat.sqlSorgu);
          islemAdimlari.push(
            `[sth_Guid] Mikro SqlVeriOku SQLSorgu:\n${jSat.sqlSorgu}`,
          );
        }
        const evrakOz = jSat.sqlOzeti?.evrakStokOzeti;
        if (evrakOz && typeof evrakOz === "object") {
          const ozMetin = Object.entries(
            /** @type {Record<string, { satir?: number, stoklar?: string[] }>} */(
              evrakOz
            ),
          )
            .map(
              ([ev, o]) =>
                `${ev}: ${o.satir ?? "?"} satır [${(o.stoklar || []).slice(0, 12).join(", ")}${(o.stoklar || []).length > 12 ? "…" : ""}]`,
            )
            .join("; ");
          islemAdimlari.push(`[sth_Guid] Sql evrak özeti: ${ozMetin}`);
          console.log("[ivmegida][sth_Guid] Sql evrak özeti", evrakOz);
        }
      } catch {
        jSat = { basarili: false, hata: "İrsaliye satır listesi isteği başarısız." };
      }

      if (jSat.basarili === false) {
        sqlUyari =
          (typeof jSat.hata === "string" && jSat.hata.trim()) ||
          "SqlVeri ile irsaliye satırları alınamadı; sunucuda SqlVeri adresi, firma ve kullanıcı SqlVeri yetkisini kontrol edin.";
      } else if (Array.isArray(jSat.satirlar)) {
        sqlSatirlar = jSat.satirlar;
        if (jSat.satirlar.length === 0) {
          sqlUyari =
            "Mikro'da bu irsaliye için STOK_HAREKETLERI kaydı yok veya eşleşmedi. Sunucuda IRSALIYE_SQL_BELGE_NO_ESLE / sth_evraktip süzgeci (server.js) ve Sql çıktısı kolonlarını kontrol edin.";
        } else {
          try {
            guidPlan =
              irsaliyeListe.length > 1
                ? mikroXmlCokluIrsaliyeEslestir(
                  satirEl,
                    /** @type {Record<string, unknown>[]} */(jSat.satirlar),
                  irsaliyeListe,
                )
                : mikroXmlIrsaliyeSatirlariEslestir(
                  satirEl,
                    /** @type {Record<string, unknown>[]} */(jSat.satirlar),
                );
          } catch (e) {
            sqlUyari = String(e?.message || e);
          }
        }
      } else {
        sqlUyari =
          "İrsaliye satır yanıtı beklenen biçimde değil (satirlar dizisi yok).";
      }
    }

    await stokTamponPromise;

    const issueIsoBelgeErken = ublFaturaIssueDateIso(doc);

    // Çoklu irsaliye (satırda irsaliye ref’i yok; eskiden eksik belgenin kalemleri diğer
    // irsaliyelere yazılıyordu):
    //  - Tek irsaliye eksik ve kalemler kesin ayrılıyorsa → eksik irsaliye kalan kalemlerden
    //    onaysız IrsaliyeKaydetV2 ile oluşturulur, satırlar yeniden okunur, akış sürer.
    //  - Birden fazla eksik ya da ayırma kesin değilse → hiçbir irsaliyeye dokunulmaz, durulur.
    // Tek irsaliyeli faturada eksik belge aşağıdaki mevcut IrsaliyeKaydet akışıyla oluşur.
    if (irsaliyeListe.length > 1 && jSat.basarili !== false) {
      let eksikIrlar = cokluIrsaliyeKesinEksikleriBul(irsaliyeListe, sqlSatirlar);
      /** @type {string} */
      let ayirmaNedeni = "";
      if (eksikIrlar.length === 1 && sqlSatirlar.length > 0) {
        const eksikIr = eksikIrlar[0];
        if (durum) {
          durum.textContent = `Eksik irsaliye «${eksikIr}» için kalemler ayrılıyor…`;
          durum.classList.remove("fatura-kart-irsaliye-durum-hata");
        }
        const ayir = await cokluEksikIrsaliyeKalemleriniAyir(satirEl, sqlSatirlar, oturum.auth);
        if (!ayir.ok) {
          ayirmaNedeni = ayir.neden;
          islemAdimlari.push(`[Çoklu irsaliye] «${eksikIr}» kalemleri ayrılamadı: ${ayir.neden}`);
        } else {
          islemAdimlari.push(
            `[Çoklu irsaliye] «${eksikIr}» Mikro’da yok — ${ayir.eslesen} kalem mevcut irsaliyelerle eşleşti, kalan ${ayir.kalanSatirEl.length} kalemle otomatik IrsaliyeKaydetV2.`,
          );
          const kaydetSon = await irsaliyeMikrodaYoksaKaydet({
            auth: oturum.auth,
            irsaliyeNo: eksikIr,
            siparisHam,
            issueDateIso: issueIsoBelgeErken,
            satirEl: ayir.kalanSatirEl,
            durum,
            islemAdimlari,
            card,
            otomatikOnay: true,
          });
          if (!kaydetSon.basarili) {
            ayirmaNedeni = `«${eksikIr}» otomatik oluşturulamadı: ${kaydetSon.hata || "IrsaliyeKaydet başarısız."}`;
            islemAdimlari.push(`[Çoklu irsaliye] ${ayirmaNedeni}`);
          } else {
            for (let deneme = 0; deneme < 3; deneme++) {
              if (deneme > 0) await new Promise((r) => setTimeout(r, 400 * deneme));
              try {
                const rYenile = await fetch(irsaliyeSatirlariApiUrl(), {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    kullaniciKodu: oturum.auth.kullaniciKodu,
                    sifre: oturum.auth.sifre,
                    calismaYili: oturum.auth.calismaYili,
                    irsaliyeNos: irsaliyeListe,
                  }),
                });
                const jYenile = await rYenile.json().catch(() => ({}));
                if (
                  Array.isArray(jYenile?.satirlar) &&
                  cokluIrsaliyeKesinEksikleriBul(irsaliyeListe, jYenile.satirlar).length === 0
                ) {
                  sqlSatirlar = jYenile.satirlar;
                  jSat = jYenile;
                  sqlUyari = "";
                  try {
                    guidPlan = mikroXmlCokluIrsaliyeEslestir(
                      satirEl,
                      /** @type {Record<string, unknown>[]} */ (sqlSatirlar),
                      irsaliyeListe,
                    );
                  } catch (e) {
                    sqlUyari = String(e?.message || e);
                  }
                  islemAdimlari.push(
                    `[Çoklu irsaliye] «${eksikIr}» oluşturuldu; Sql yenileme: ${sqlSatirlar.length} satır.`,
                  );
                  break;
                }
              } catch (_) {
                /* sonraki deneme */
              }
            }
            eksikIrlar = cokluIrsaliyeKesinEksikleriBul(irsaliyeListe, sqlSatirlar);
            if (eksikIrlar.length > 0) {
              ayirmaNedeni = `«${eksikIr}» oluşturuldu görünüyor ancak Mikro’da henüz okunamadı — Mikro’da kontrol edin, sonra tekrar deneyin.`;
              islemAdimlari.push(`[Çoklu irsaliye] ${ayirmaNedeni}`);
            }
          }
        }
      }
      if (eksikIrlar.length > 0) {
        const h =
          `Bu faturanın irsaliyesi Mikro’da bulunamadığından işlem yapılamadı: «${eksikIrlar.join("», «")}» ` +
          `(faturada ${irsaliyeListe.length} irsaliye var).` +
          (ayirmaNedeni ? ` ${ayirmaNedeni}` : "") +
          " Eksik irsaliye Mikro’ya girildikten sonra tekrar deneyin.";
        islemAdimlari.push(`[Çoklu irsaliye] Akış durdu: ${h}`);
        if (durum) {
          durum.textContent = h;
          durum.classList.add("fatura-kart-irsaliye-durum-hata");
        }
        return {
          basarili: false,
          hata: h,
          irsaliyeGuncellenenSatir: 0,
          islemAdimlari,
          irsaliyeSatirOzeti,
          stokKartlariEklenen,
        };
      }
    }

    // Mikro’da irsaliye belgesi hiç yoksa (0 Sql satır) → IrsaliyeKaydetV2 (onay + toplu erteleme).
    if (
      irsaliyeListe.length === 1 &&
      sqlSatirlar.length === 0 &&
      jSat.basarili !== false
    ) {
      if (secenekler.stokKartiGerekirseErtele) {
        islemAdimlari.push(
          `Mikro’da «${irsaliyeListe[0]}» yok (0 Sql satır) — IrsaliyeKaydet onayı gerekiyor; toplu kabulde bu fatura SONA ERTELENDİ.`,
        );
        return {
          basarili: false,
          ertelendi: true,
          irsaliyeKaydetGerekli: true,
          hata: "İrsaliyeKaydet onayı gerekiyor; fatura sona bırakıldı.",
          irsaliyeGuncellenenSatir: 0,
          islemAdimlari,
          irsaliyeSatirOzeti,
          stokKartlariEklenen,
        };
      }

      const kaydetSon = await irsaliyeMikrodaYoksaKaydet({
        auth: oturum.auth,
        irsaliyeNo: irsaliyeListe[0],
        siparisHam,
        issueDateIso: issueIsoBelgeErken,
        satirEl,
        durum,
        islemAdimlari,
        card,
        baglam: `Mikro’da irsaliye «${irsaliyeListe[0]}» yok (0 Sql satır). Kaydı onaylayın.`,
      });
      if (!kaydetSon.basarili) {
        sqlUyari =
          kaydetSon.hata ||
          "Mikro’da irsaliye yoktu; IrsaliyeKaydet başarısız.";
        islemAdimlari.push(`[İrsaliyeKaydet] Akış durdu: ${sqlUyari}`);
        if (durum) {
          durum.textContent = sqlUyari;
          durum.classList.add("fatura-kart-irsaliye-durum-hata");
        }
        return {
          basarili: false,
          hata: sqlUyari,
          irsaliyeGuncellenenSatir: 0,
          islemAdimlari,
          irsaliyeSatirOzeti,
          stokKartlariEklenen,
        };
      }

      // Idempotent yenileme: Kaydet sonrası satırlar gelmeli.
      for (let deneme = 0; deneme < 3; deneme++) {
        if (deneme > 0) {
          await new Promise((r) => setTimeout(r, 400 * deneme));
        }
        try {
          const rYenile = await fetch(irsaliyeSatirlariApiUrl(), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              kullaniciKodu: oturum.auth.kullaniciKodu,
              sifre: oturum.auth.sifre,
              calismaYili: oturum.auth.calismaYili,
              irsaliyeNos: irsaliyeListe,
            }),
          });
          const jYenile = await rYenile.json().catch(() => ({}));
          if (Array.isArray(jYenile?.satirlar) && jYenile.satirlar.length > 0) {
            sqlSatirlar = jYenile.satirlar;
            jSat = jYenile;
            sqlUyari = "";
            try {
              guidPlan = mikroXmlIrsaliyeSatirlariEslestir(
                satirEl,
                /** @type {Record<string, unknown>[]} */(sqlSatirlar),
              );
            } catch (e) {
              sqlUyari = String(e?.message || e);
            }
            islemAdimlari.push(
              `[İrsaliyeKaydet] Sql yenileme: ${sqlSatirlar.length} satır görüldü.`,
            );
            break;
          }
        } catch (_) {
          /* sonraki deneme */
        }
      }
      if (sqlSatirlar.length === 0) {
        const h =
          "İrsaliyeKaydet başarılı göründü ancak SqlVeri hâlâ 0 satır döndü — Mikro’da belgeyi kontrol edin.";
        islemAdimlari.push(`[İrsaliyeKaydet] ${h}`);
        if (durum) {
          durum.textContent = h;
          durum.classList.add("fatura-kart-irsaliye-durum-hata");
        }
        return {
          basarili: false,
          hata: h,
          irsaliyeGuncellenenSatir: 0,
          islemAdimlari,
          irsaliyeSatirOzeti,
          stokKartlariEklenen,
        };
      }
    } else if (
      irsaliyeListe.length > 1 &&
      sqlSatirlar.length === 0 &&
      jSat.basarili !== false
    ) {
      // Yalnızca «irsaliye bulunamadı» (Sql 0): satır→Despatch ref varsa her belgeye Kaydet.
      const grupSon = irsaliyeKaydetCokluSatirGrupla(satirEl, irsaliyeListe);
      if (!grupSon.ok) {
        sqlUyari = grupSon.hata;
        islemAdimlari.push(`[İrsaliyeKaydet] ${sqlUyari}`);
        if (durum) {
          durum.textContent = sqlUyari;
          durum.classList.add("fatura-kart-irsaliye-durum-hata");
        }
        return {
          basarili: false,
          hata: sqlUyari,
          irsaliyeGuncellenenSatir: 0,
          islemAdimlari,
          irsaliyeSatirOzeti,
          stokKartlariEklenen,
        };
      }

      islemAdimlari.push(
        `[İrsaliyeKaydet] Çoklu irsaliye bulunamadı (0 Sql) — satır Despatch eşlemesi ile ${grupSon.gruplar.size} belge Kaydet denenecek.`,
      );

      let cokluKaydetHata = "";
      for (const [irNo, irSatirlar] of grupSon.gruplar) {
        const kaydetSon = await irsaliyeMikrodaYoksaKaydet({
          auth: oturum.auth,
          irsaliyeNo: irNo,
          siparisHam,
          issueDateIso: issueIsoBelgeErken,
          satirEl: irSatirlar,
          durum,
          islemAdimlari,
        });
        if (!kaydetSon.basarili) {
          cokluKaydetHata =
            kaydetSon.hata ||
            `«${irNo}» için IrsaliyeKaydet başarısız.`;
          break;
        }
      }

      if (cokluKaydetHata) {
        sqlUyari = cokluKaydetHata;
        islemAdimlari.push(`[İrsaliyeKaydet] Akış durdu: ${sqlUyari}`);
        if (durum) {
          durum.textContent = sqlUyari;
          durum.classList.add("fatura-kart-irsaliye-durum-hata");
        }
        return {
          basarili: false,
          hata: sqlUyari,
          irsaliyeGuncellenenSatir: 0,
          islemAdimlari,
          irsaliyeSatirOzeti,
          stokKartlariEklenen,
        };
      }

      for (let deneme = 0; deneme < 3; deneme++) {
        if (deneme > 0) {
          await new Promise((r) => setTimeout(r, 400 * deneme));
        }
        try {
          const rYenile = await fetch(irsaliyeSatirlariApiUrl(), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              kullaniciKodu: oturum.auth.kullaniciKodu,
              sifre: oturum.auth.sifre,
              calismaYili: oturum.auth.calismaYili,
              irsaliyeNos: irsaliyeListe,
            }),
          });
          const jYenile = await rYenile.json().catch(() => ({}));
          if (Array.isArray(jYenile?.satirlar) && jYenile.satirlar.length > 0) {
            sqlSatirlar = jYenile.satirlar;
            jSat = jYenile;
            sqlUyari = "";
            try {
              guidPlan =
                irsaliyeListe.length > 1
                  ? mikroXmlCokluIrsaliyeEslestir(
                    satirEl,
                      /** @type {Record<string, unknown>[]} */(sqlSatirlar),
                    irsaliyeListe,
                  )
                  : mikroXmlIrsaliyeSatirlariEslestir(
                    satirEl,
                      /** @type {Record<string, unknown>[]} */(sqlSatirlar),
                  );
            } catch (e) {
              sqlUyari = String(e?.message || e);
            }
            islemAdimlari.push(
              `[İrsaliyeKaydet] Sql yenileme (çoklu): ${sqlSatirlar.length} satır görüldü.`,
            );
            break;
          }
        } catch (_) {
          /* sonraki deneme */
        }
      }
      if (sqlSatirlar.length === 0) {
        const h =
          "Çoklu IrsaliyeKaydet başarılı göründü ancak SqlVeri hâlâ 0 satır döndü — Mikro’da belgeleri kontrol edin.";
        islemAdimlari.push(`[İrsaliyeKaydet] ${h}`);
        if (durum) {
          durum.textContent = h;
          durum.classList.add("fatura-kart-irsaliye-durum-hata");
        }
        return {
          basarili: false,
          hata: h,
          irsaliyeGuncellenenSatir: 0,
          islemAdimlari,
          irsaliyeSatirOzeti,
          stokKartlariEklenen,
        };
      }
    }

    // Kısmi eksik: faturada birden fazla irsaliye var, bazısı Mikro’da duruyor bazısı yok.
    // Yok olanları kendi Despatch satırlarıyla IrsaliyeKaydet; var olana kalem yapıştırma.
    if (
      irsaliyeListe.length > 0 &&
      sqlSatirlar.length > 0 &&
      jSat.basarili !== false
    ) {
      const eksikIrlar = irsaliyeMikrodaOlmayanlariListele(
        irsaliyeListe,
        sqlSatirlar,
      );
      if (eksikIrlar.length > 0) {
        const eksikGruplar = irsaliyeEksikBelgelerIcinSatirGrupla(
          satirEl,
          eksikIrlar,
        );
        if (eksikGruplar.size > 0) {
          if (secenekler.stokKartiGerekirseErtele) {
            islemAdimlari.push(
              `Mikro’da eksik ${eksikIrlar.length} irsaliye («${eksikIrlar.join("», «")}») — IrsaliyeKaydet onayı gerekiyor; toplu kabulde SONA ERTELENDİ.`,
            );
            return {
              basarili: false,
              ertelendi: true,
              irsaliyeKaydetGerekli: true,
              hata: "Eksik irsaliye(ler) için IrsaliyeKaydet onayı gerekiyor; fatura sona bırakıldı.",
              irsaliyeGuncellenenSatir: 0,
              islemAdimlari,
              irsaliyeSatirOzeti,
              stokKartlariEklenen,
            };
          }

          islemAdimlari.push(
            `[İrsaliyeKaydet] Kısmi eksik: Mikro’da yok «${[...eksikGruplar.keys()].join("», «")}» — satır Despatch eşlemesi ile Kaydet (var olan irsaliyelere eklenmez).`,
          );

          let kismiKaydetHata = "";
          for (const [irNo, irSatirlar] of eksikGruplar) {
            const kaydetSon = await irsaliyeMikrodaYoksaKaydet({
              auth: oturum.auth,
              irsaliyeNo: irNo,
              siparisHam,
              issueDateIso: issueIsoBelgeErken,
              satirEl: irSatirlar,
              durum,
              islemAdimlari,
              card,
              baglam: `Mikro’da irsaliye «${irNo}» yok; faturadaki diğer irsaliye(ler) duruyor. Bu belgeyi Kaydet ile oluşturun — kalemler var olan irsaliyeye eklenmez.`,
            });
            if (!kaydetSon.basarili) {
              kismiKaydetHata =
                kaydetSon.hata ||
                `«${irNo}» için IrsaliyeKaydet başarısız.`;
              break;
            }
          }

          if (kismiKaydetHata) {
            sqlUyari = kismiKaydetHata;
            islemAdimlari.push(`[İrsaliyeKaydet] Akış durdu: ${sqlUyari}`);
            if (durum) {
              durum.textContent = sqlUyari;
              durum.classList.add("fatura-kart-irsaliye-durum-hata");
            }
            return {
              basarili: false,
              hata: sqlUyari,
              irsaliyeGuncellenenSatir: 0,
              islemAdimlari,
              irsaliyeSatirOzeti,
              stokKartlariEklenen,
            };
          }

          for (let deneme = 0; deneme < 3; deneme++) {
            if (deneme > 0) {
              await new Promise((r) => setTimeout(r, 400 * deneme));
            }
            try {
              const rYenile = await fetch(irsaliyeSatirlariApiUrl(), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  kullaniciKodu: oturum.auth.kullaniciKodu,
                  sifre: oturum.auth.sifre,
                  calismaYili: oturum.auth.calismaYili,
                  irsaliyeNos: irsaliyeListe,
                }),
              });
              const jYenile = await rYenile.json().catch(() => ({}));
              if (
                Array.isArray(jYenile?.satirlar) &&
                jYenile.satirlar.length > 0
              ) {
                sqlSatirlar = jYenile.satirlar;
                jSat = jYenile;
                sqlUyari = "";
                try {
                  guidPlan =
                    irsaliyeListe.length > 1
                      ? mikroXmlCokluIrsaliyeEslestir(
                        satirEl,
                          /** @type {Record<string, unknown>[]} */(sqlSatirlar),
                        irsaliyeListe,
                      )
                      : mikroXmlIrsaliyeSatirlariEslestir(
                        satirEl,
                          /** @type {Record<string, unknown>[]} */(sqlSatirlar),
                      );
                } catch (e) {
                  sqlUyari = String(e?.message || e);
                }
                islemAdimlari.push(
                  `[İrsaliyeKaydet] Sql yenileme (kısmi): ${sqlSatirlar.length} satır görüldü.`,
                );
                break;
              }
            } catch (_) {
              /* sonraki deneme */
            }
          }

          const hâlâEksik = irsaliyeMikrodaOlmayanlariListele(
            irsaliyeListe,
            sqlSatirlar,
          );
          if (hâlâEksik.length > 0) {
            const h =
              `Eksik irsaliye Kaydet sonrası hâlâ Mikro’da yok: «${hâlâEksik.join("», «")}». ` +
              `Kalemler var olan irsaliyeye eklenmeyecek.`;
            islemAdimlari.push(`[İrsaliyeKaydet] ${h}`);
            if (durum) {
              durum.textContent = h;
              durum.classList.add("fatura-kart-irsaliye-durum-hata");
            }
            return {
              basarili: false,
              hata: h,
              irsaliyeGuncellenenSatir: 0,
              islemAdimlari,
              irsaliyeSatirOzeti,
              stokKartlariEklenen,
            };
          }
        } else {
          islemAdimlari.push(
            `Uyarı: Mikro’da eksik irsaliye(ler) «${eksikIrlar.join("», «")}» ama satır Despatch eşlemesi yok — bu belgelere otomatik Kaydet/ekleme yapılmaz (yanlış irsaliyeye yapıştırılmaz).`,
          );
        }
      }
    }

    if (irsaliyeListe.length > 0) {
      islemAdimlari.push(
        sqlSatirlar.length > 0
          ? `SqlVeriOkuV2: «${irsaliyeListe.join("», «")}» → ${sqlSatirlar.length} irsaliye satırı (sth_Guid eşlemesi için).`
          : `SqlVeriOkuV2: kayıt yok veya hata — ${sqlUyari || (typeof jSat.hata === "string" ? jSat.hata : "bilinmiyor")}.`,
      );
    } else {
      islemAdimlari.push(
        "UBL ek dokümanlarında irsaliye numarası yok; sth_Guid XML uzantısı / sıra planından.",
      );
    }

    const issueIsoBelge = issueIsoBelgeErken;

    let basari = 0;
    let atlananSthGuid = 0;
    let atlananMiktar = 0;
    let atlananZatenDogru = 0;
    let stokKodGuncellenen = 0;
    /** @type {{ satirNo: number, stok: string, neden: string }[]} */
    let atlananGuidDetay = [];
    /** @type {string | null} */
    let hataMesaj = null;
    const kullanilanSthGuid = new Set();
    let irsaliyeEvrakMap = mikroIrsaliyeEvrakMapOlustur(
      irsaliyeListe,
      sqlSatirlar,
    );

    /**
     * Mikro yeni satıra sth_satirno verilmezse 0 atayabiliyor. Aynı evrakta
     * yinelenen satır numaraları IrsaliyedenFatura'da bir kalemin düşmesine
     * neden olur; ilk kaydı koruyup yinelenenlere evrak sonundan benzersiz no ver.
     * @returns {Map<string, number>}
     */
    function irsaliyeYinelenenSatirNoDuzeltmePlani() {
      /** @type {Map<string, Record<string, unknown>[]>} */
      const evrakSatirlari = new Map();
      for (const ham of sqlSatirlar) {
        const rec = /** @type {Record<string, unknown>} */ (ham);
        const evrakKey = mikroSqlSatirEvrakAnahtari(rec);
        if (!evrakKey) continue;
        if (!evrakSatirlari.has(evrakKey)) evrakSatirlari.set(evrakKey, []);
        evrakSatirlari.get(evrakKey)?.push(rec);
      }

      /** @type {Map<string, number>} */
      const plan = new Map();
      for (const liste of evrakSatirlari.values()) {
        let maxSatirNo = -1;
        for (const rec of liste) {
          const n = Number(rec.sth_satirno ?? rec.STH_SATIRNO);
          if (Number.isFinite(n)) maxSatirNo = Math.max(maxSatirNo, Math.trunc(n));
        }
        const gorulen = new Set();
        for (const rec of liste) {
          const guid = mikroSatirGuidNormalize(
            rec.sth_Guid ?? rec.STH_GUID ?? "",
          );
          const n = Number(rec.sth_satirno ?? rec.STH_SATIRNO);
          if (!guid || !Number.isFinite(n)) continue;
          const satirNo = Math.trunc(n);
          if (!gorulen.has(satirNo)) {
            gorulen.add(satirNo);
            continue;
          }
          maxSatirNo++;
          plan.set(guid, maxSatirNo);
        }
      }
      return plan;
    }

    /** @param {string} evrakKey */
    function irsaliyeEvrakSonrakiSatirNo(evrakKey) {
      let maxSatirNo = -1;
      for (const ham of sqlSatirlar) {
        const rec = /** @type {Record<string, unknown>} */ (ham);
        if (mikroSqlSatirEvrakAnahtari(rec) !== evrakKey) continue;
        const n = Number(rec.sth_satirno ?? rec.STH_SATIRNO);
        if (Number.isFinite(n)) maxSatirNo = Math.max(maxSatirNo, Math.trunc(n));
      }
      return maxSatirNo + 1;
    }

    let satirNoDuzeltmePlani = irsaliyeYinelenenSatirNoDuzeltmePlani();

    /**
     * @param {string} evrakKey
     * @returns {{ seri: string, sira: number } | null}
     */
    function evrakAnahtarindanSeriSira(evrakKey) {
      const p = String(evrakKey || "").split("|");
      if (p.length !== 2) return null;
      const seri = String(p[0] || "").trim();
      const sira = Number(p[1]);
      if (!seri || !Number.isFinite(sira)) return null;
      return { seri, sira: Math.trunc(sira) };
    }

    /**
     * Eksik satır hangi irsaliye evrakına yazılacak?
     * Öncelik: satırın kendi DespatchDocumentReference’ı.
     * Satırda irsaliye ref varsa başka belgeye (komşu / listedeki ilk) yapıştırılmaz.
     * @param {number} pi
     * @returns {{ seri: string, sira: number, evrakKey: string, irsaliyeNo?: string } | null}
     */
    function eksikSatirIcinHedefEvrakBul(pi) {
      const pak = irsaliyeSatirPaketleri[pi];
      const el = pak?.el;
      const satirRefs = el ? ublSatirIrsaliyeNolari(el) : [];

      for (const r of satirRefs) {
        const irNo =
          irsaliyeNoListedeEsles(r, irsaliyeListe) || String(r || "").trim();
        if (!irNo) continue;
        const mapHit = irsaliyeEvrakMap[irNo];
        if (mapHit?.sth_evrakno_seri != null && mapHit?.sth_evrakno_sira != null) {
          const ev = `${String(mapHit.sth_evrakno_seri).trim().toUpperCase()}|${Math.trunc(Number(mapHit.sth_evrakno_sira))}`;
          const ss = evrakAnahtarindanSeriSira(ev);
          if (ss) return { ...ss, evrakKey: ev, irsaliyeNo: irNo };
        }
        const parsed = irsaliyeSeriSiraParse(irNo);
        if (parsed) {
          const ev = `${parsed.seri.toUpperCase()}|${parsed.sira}`;
          const sqlVar = (Array.isArray(sqlSatirlar) ? sqlSatirlar : []).some(
            (row) =>
              mikroSqlSatirEvrakAnahtari(
                /** @type {Record<string, unknown>} */ (row),
              ) === ev,
          );
          if (sqlVar) {
            return {
              seri: parsed.seri,
              sira: parsed.sira,
              evrakKey: ev,
              irsaliyeNo: irNo,
            };
          }
          /* Bu irsaliye Mikro’da yok — var olana yapıştırma; Kaydet kaçırıldıysa dur. */
          return null;
        }
      }

      /* Satırda açık irsaliye ref var ama çözülemedi → yanlış belgeye düşme. */
      if (satirRefs.length > 0) return null;

      const prev = irsaliyeSatirPaketleri[pi - 1];
      const next = irsaliyeSatirPaketleri[pi + 1];
      const prevG = prev?.mikroGuid ? mikroSatirGuidNormalize(prev.mikroGuid) : "";
      const nextG = next?.mikroGuid ? mikroSatirGuidNormalize(next.mikroGuid) : "";
      const prevEv = prevG ? guidIleSqlEvrakAnahtari(prevG, sqlSatirlar) : "";
      const nextEv = nextG ? guidIleSqlEvrakAnahtari(nextG, sqlSatirlar) : "";
      for (const ev of [
        nextEv,
        prevEv,
        ...Object.keys(irsaliyeEvrakMap).map((k) =>
          ticariMaptenEvrakAnahtari(irsaliyeListe, sqlSatirlar, k),
        ),
      ]) {
        const ss = evrakAnahtarindanSeriSira(ev);
        if (ss) return { ...ss, evrakKey: ev };
      }
      /* Tek irsaliyeli faturalarda matbu no; çokluda ref yoksa tahmin etme. */
      if (irsaliyeListe.length === 1) {
        const p = irsaliyeSeriSiraParse(irsaliyeListe[0]);
        if (p) {
          return {
            seri: p.seri,
            sira: p.sira,
            evrakKey: `${p.seri.toUpperCase()}|${p.sira}`,
            irsaliyeNo: irsaliyeListe[0],
          };
        }
      }
      return null;
    }

    /**
     * Ekleme sonrası yeni satır GUID’ini stok kodu varyantlarıyla ara.
     * @param {string} stokAna
     * @param {string} stokYedek
     * @param {string} evrakKey
     * @param {number} miktarAra
     */
    function eksikSatirGuidYenileBul(stokAna, stokYedek, evrakKey, miktarAra) {
      const adaylar = [
        String(stokAna || "").trim(),
        String(stokYedek || "").trim(),
      ].filter((x, i, a) => x && a.indexOf(x) === i);
      for (const kod of adaylar) {
        let g = sthGuidSqlSatirlardanBulEvrakta(
          sqlSatirlar,
          kod,
          kullanilanSthGuid,
          evrakKey,
          miktarAra,
        );
        if (!g) {
          g = sthGuidSqlSatirlardanBul(
            sqlSatirlar,
            kod,
            kullanilanSthGuid,
            miktarAra,
          );
        }
        if (g) return g;
      }
      return "";
    }

    /** @type {{ i: number, k: ReturnType<typeof ublSatirOku>, canonStok: string, xmlStok: string, miktar: number, mikroGuid: string, el: Element }[]} */
    const irsaliyeSatirPaketleri = [];

    for (let i = 0; i < satirEl.length; i++) {
      const k = ublSatirOku(satirEl[i]);
      const miktarF = ebSatirSayiyaCevir(k.qty);
      const miktar =
        miktarF != null && Number.isFinite(miktarF) ? miktarF : 0;
      const xmlStok =
        String(k.stokKodu || "").trim() || urundenStokKoduYedek(k.urun);

      if (durum) {
        durum.textContent = `Ürün eşlemesi (stok önbelleği): satır ${i + 1} / ${satirEl.length}`;
      }

      const stokOz = await stokOzetiFaturaKaleminden(k, oturum.auth);
      let canonStok = String(stokOz.sto_kod || xmlStok || "").trim();
      if (ebBarkodGibiMi(canonStok)) {
        const mkBar = stokBarkoddanMikroKod(canonStok);
        if (mkBar) canonStok = mkBar;
      }

      let mikroGuid = "";
      const planGuid = mikroSatirGuidNormalize(guidPlan?.[i]?.guid ?? "");
      if (planGuid && !kullanilanSthGuid.has(planGuid)) {
        mikroGuid = planGuid;
      }
      if (!mikroGuid && sqlSatirlar.length > 0 && canonStok) {
        mikroGuid = sthGuidSqlSatirlardanBul(
          sqlSatirlar,
          canonStok,
          kullanilanSthGuid,
          miktar,
        );
      }
      if (!mikroGuid) {
        const ublG = mikroSatirGuidNormalize(ublSatirMikroGuidBul(satirEl[i]));
        if (ublG && !kullanilanSthGuid.has(ublG)) mikroGuid = ublG;
      }
      if (mikroGuid) {
        mikroGuid = mikroSatirGuidNormalize(mikroGuid);
        if (kullanilanSthGuid.has(mikroGuid)) mikroGuid = "";
        else kullanilanSthGuid.add(mikroGuid);
      }

      irsaliyeSatirPaketleri.push({
        i,
        k,
        canonStok,
        xmlStok,
        miktar,
        mikroGuid,
        el: satirEl[i],
      });
    }

    if (irsaliyeListe.length > 1 && sqlSatirlar.length > 0) {
      kullanilanSthGuid.clear();
      const yeniden = irsaliyeCokluGuidPlandanYenile(
        irsaliyeSatirPaketleri,
        satirEl,
        sqlSatirlar,
        irsaliyeListe,
      );
      for (const g of yeniden) kullanilanSthGuid.add(g);
      const eksik = irsaliyeSatirPaketleri.filter((x) => !x.mikroGuid).length;
      islemAdimlari.push(
        `Çoklu irsaliye GUID planı (Mikro sto_kod + evrak blok): ${yeniden.size} / ${irsaliyeSatirPaketleri.length} satır eşlendi${eksik > 0 ? `; ${eksik} satır boş kaldı` : ""}.`,
      );
    }

    // Stok kodu Sql’de yok/değişmiş: miktar+fiyat/orphan/satırno ile mevcut GUID’e bağla (yeni satır ekleme).
    if (sqlSatirlar.length > 0) {
      const yanlisStokEs = irsaliyeGuidYanlisStokMiktarFiyatEsle(
        irsaliyeSatirPaketleri,
        sqlSatirlar,
        kullanilanSthGuid,
        islemAdimlari,
      );
      if (yanlisStokEs > 0) {
        islemAdimlari.push(
          `[Kod değişimi özet] ${yanlisStokEs} satır mevcut Mikro GUID’e bağlandı — IrsaliyeDuzeltV2 sth_stok_kod yazacak (eksik satır eklenmez).`,
        );
      }
    }

    // === IRSALIYE_GUID_BOSLUK_DOLDUR: çağrı (geri al: üstteki bloğu silin veya AKTIF=false) ===
    if (IRSALIYE_GUID_BOSLUK_DOLDUR_AKTIF && sqlSatirlar.length > 0) {
      atlananGuidDetay = irsaliyeGuidBoslukDoldur(
        irsaliyeSatirPaketleri,
        sqlSatirlar,
        kullanilanSthGuid,
        islemAdimlari,
        irsaliyeListe,
      );
    }

    if (sqlSatirlar.length > 0) {
      irsaliyePaketGuidStokUyumlulukDenetle(
        irsaliyeSatirPaketleri,
        sqlSatirlar,
        kullanilanSthGuid,
        islemAdimlari,
      );
      // Uyumluluk GUID sıfırladıysa yeniden yanlış-stok eşlemesi dene.
      const yanlisStokEs2 = irsaliyeGuidYanlisStokMiktarFiyatEsle(
        irsaliyeSatirPaketleri,
        sqlSatirlar,
        kullanilanSthGuid,
        islemAdimlari,
      );
      if (yanlisStokEs2 > 0) {
        islemAdimlari.push(
          `[Kod değişimi özet] 2. tur: ${yanlisStokEs2} satır GUID’e bağlandı (IrsaliyeDuzeltV2 sth_stok_kod).`,
        );
      }
      const irsaliyedeOlmayan = irsaliyeSatirPaketleri.filter(
        (p) =>
          p.miktar > 0 &&
          !irsaliyeSqlStokKoduVarMi(sqlSatirlar, p.canonStok, p.xmlStok),
      );
      if (irsaliyedeOlmayan.length > 0) {
        const ornek = irsaliyedeOlmayan
          .slice(0, 8)
          .map((p) => `satır ${p.i + 1}: «${p.xmlStok || p.canonStok || "—"}»`)
          .join("; ");
        islemAdimlari.push(
          `İrsaliye Sql’de stok yok (${irsaliyedeOlmayan.length} kalem): ${ornek}${irsaliyedeOlmayan.length > 8 ? "…" : ""} — StokKaydet / eksik satır ekleme denenecek.`,
        );
      }

      if (oturum?.auth) {
        const fazlaSil = await irsaliyeFazlaSqlSatirlariSil({
          auth: oturum.auth,
          sqlSatirlar,
          kullanilanSthGuid,
          irsaliyeListe,
          irsaliyeSatirPaketleri,
          islemAdimlari,
        });
        if (fazlaSil.silinen > 0) {
          islemAdimlari.push(
            `[Fazla Sql satır] özet: ${fazlaSil.silinen} satır silindi (API=${fazlaSil.api || "—"}).`,
          );
          await new Promise((resolve) =>
            setTimeout(resolve, IRSALIYE_SYNC_SATIR_BEKLEME_MS),
          );
          try {
            const rYenile = await fetch(irsaliyeSatirlariApiUrl(), {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                kullaniciKodu: oturum.auth.kullaniciKodu,
                sifre: oturum.auth.sifre,
                calismaYili: oturum.auth.calismaYili,
                irsaliyeNos: irsaliyeListe,
              }),
            });
            const jYenile = await rYenile.json().catch(() => ({}));
            if (jYenile?.basarili && Array.isArray(jYenile.satirlar)) {
              sqlSatirlar.length = 0;
              sqlSatirlar.push(...jYenile.satirlar);
              islemAdimlari.push(
                `[Fazla Sql satır] SqlVeri yenilendi: ${jYenile.satirlar.length} satır.`,
              );
            }
          } catch (eYenile) {
            islemAdimlari.push(
              `[Fazla Sql satır] SqlVeri yenileme hatası: ${String(eYenile?.message || eYenile)}`,
            );
          }
        } else if (fazlaSil.hata) {
          islemAdimlari.push(
            `[Fazla Sql satır] özet: silinemedi — ${String(fazlaSil.hata).slice(0, 200)}`,
          );
        }
      }
    }

    if (secenekler.stokKartiGerekirseErtele) {
      /** @type {typeof irsaliyeSatirPaketleri} */
      const stokKartiGerekenler = [];
      for (const p of irsaliyeSatirPaketleri) {
        if (!(p.miktar > 0)) continue;
        let ih = irsaliyeSatirStokKartiGerekliMi(p.k, p.canonStok, p.xmlStok);
        if (!ih.gerekli) continue;
        const araKod = String(ih.sto_kod || p.xmlStok || p.canonStok || "").trim();
        if (araKod && !stokKartAcmaEngelliMi(araKod)) {
          const canli = await mikroStokCanliAraVeTamponaYaz(oturum.auth, araKod);
          if (canli?.sto_kod) {
            p.canonStok = String(canli.sto_kod).trim();
            islemAdimlari.push(
              `Satır ${p.i + 1}: «${araKod}» canlı bulundu → «${p.canonStok}» (erteleme gerekmedi).`,
            );
            continue;
          }
        }
        stokKartiGerekenler.push(p);
      }
      if (stokKartiGerekenler.length > 0) {
        const ornek = stokKartiGerekenler
          .slice(0, 6)
          .map((p) => {
            const ih = irsaliyeSatirStokKartiGerekliMi(
              p.k,
              p.canonStok,
              p.xmlStok,
            );
            return `satır ${p.i + 1}: «${ih.sto_kod || p.xmlStok || p.canonStok || "—"}»`;
          })
          .join("; ");
        islemAdimlari.push(
          `Stok kartı açılması gereken ${stokKartiGerekenler.length} kalem var (${ornek}${stokKartiGerekenler.length > 6 ? "…" : ""}) — toplu kabulde bu fatura SONA ERTELENDİ (henüz Mikro’ya hiçbir satır yazılmadı).`,
        );
        return {
          basarili: false,
          ertelendi: true,
          stokKartiGerekli: true,
          hata: "Stok kartı açılması gerekiyor; fatura sona bırakıldı.",
          irsaliyeGuncellenenSatir: 0,
          islemAdimlari,
          irsaliyeSatirOzeti,
          stokKartlariEklenen,
        };
      }

      // Hiç GUID eşleşmeyen tek irsaliye → Kaydet onayı; yazmadan sona at.
      if (
        !secenekler._irsaliyeKaydetSonrasi &&
        irsaliyeListe.length === 1
      ) {
        const guidEksik = irsaliyeSatirPaketleri.filter(
          (p) => p.miktar > 0 && !p.mikroGuid,
        );
        const guidVar = irsaliyeSatirPaketleri.filter(
          (p) => p.miktar > 0 && p.mikroGuid,
        );
        if (guidEksik.length > 0 && guidVar.length === 0) {
          islemAdimlari.push(
            `${guidEksik.length} kalemde sth_Guid yok — IrsaliyeKaydet onayı gerekiyor; toplu kabulde SONA ERTELENDİ.`,
          );
          return {
            basarili: false,
            ertelendi: true,
            irsaliyeKaydetGerekli: true,
            hata: "İrsaliyeKaydet onayı gerekiyor; fatura sona bırakıldı.",
            irsaliyeGuncellenenSatir: 0,
            islemAdimlari,
            irsaliyeSatirOzeti,
            stokKartlariEklenen,
          };
        }
      }
    }

    // Tek irsaliye + hiç GUID yok → önce Kaydet (onay), sonra yeniden eşle.
    // Toplu kabulün 1. turunda onay penceresi açılmaz; fatura sona ertelenir (2. turda sorulur).
    if (
      !secenekler._irsaliyeKaydetSonrasi &&
      irsaliyeListe.length === 1 &&
      oturum?.auth
    ) {
      const guidEksik = irsaliyeSatirPaketleri.filter(
        (p) => p.miktar > 0 && !p.mikroGuid,
      );
      const guidVar = irsaliyeSatirPaketleri.filter(
        (p) => p.miktar > 0 && p.mikroGuid,
      );
      if (guidEksik.length > 0 && guidVar.length === 0 && jSat.basarili === false) {
        // Mikro okunamadı: irsaliye aslında var olabilir → oluşturmak çift kayıt riski.
        const h =
          `Mikro irsaliye satırları okunamadı («${irsaliyeListe[0]}»): ${sqlUyari || "SqlVeri hatası"}. ` +
          "Çift kayıt olmasın diye irsaliye oluşturulmadı; biraz sonra tekrar deneyin.";
        islemAdimlari.push(`[İrsaliyeKaydet] ${h}`);
        if (durum) {
          durum.textContent = h;
          durum.classList.add("fatura-kart-irsaliye-durum-hata");
        }
        return {
          basarili: false,
          hata: h,
          irsaliyeGuncellenenSatir: 0,
          islemAdimlari,
          irsaliyeSatirOzeti,
          stokKartlariEklenen,
        };
      }
      if (guidEksik.length > 0 && guidVar.length === 0 && secenekler.stokKartiGerekirseErtele) {
        islemAdimlari.push(
          `«${irsaliyeListe[0]}»: hiçbir kalem Mikro irsaliye satırına bağlanamadı — IrsaliyeKaydet onayı gerekiyor; toplu kabulde SONA ERTELENDİ.`,
        );
        return {
          basarili: false,
          ertelendi: true,
          irsaliyeKaydetGerekli: true,
          hata: "İrsaliyeKaydet onayı gerekiyor; fatura sona bırakıldı.",
          irsaliyeGuncellenenSatir: 0,
          islemAdimlari,
          irsaliyeSatirOzeti,
          stokKartlariEklenen,
        };
      }
      if (guidEksik.length > 0 && guidVar.length === 0) {
        islemAdimlari.push(
          `${guidEksik.length} kalemde sth_Guid yok — IrsaliyeKaydetV2 ile belge oluşturulacak.`,
        );
        const kaydetSon = await irsaliyeMikrodaYoksaKaydet({
          auth: oturum.auth,
          irsaliyeNo: irsaliyeListe[0],
          siparisHam,
          issueDateIso: issueIsoBelge || issueIsoBelgeErken,
          satirEl,
          durum,
          islemAdimlari,
          card,
          baglam: `Hiçbir fatura kalemi Mikro irsaliye satırına bağlanamadı («${irsaliyeListe[0]}»). IrsaliyeKaydetV2 kaydını onaylayın.`,
        });
        if (!kaydetSon.basarili) {
          return {
            basarili: false,
            hata: kaydetSon.hata || "İrsaliyeKaydet başarısız.",
            irsaliyeGuncellenenSatir: 0,
            islemAdimlari,
            irsaliyeSatirOzeti,
            stokKartlariEklenen,
          };
        }
        return await irsaliyeKalemleriArkaPlanda(uid, {
          ...secenekler,
          stokKartiGerekirseErtele: false,
          _irsaliyeKaydetSonrasi: true,
          sessizUyarilar: true,
        });
      }
    }

    /**
     * Satır tutarlarını birebir koru: XML satır tutarı neyse onu gönder.
     * Toplam fark oluşursa sadece raporla; hiçbir satıra otomatik kuruş yedirme yapma.
     */
    /** @type {Map<number, { tutarHaric: number, birimFiyat: number }>} */
    const faturaSatirHedefMap = new Map();
    /** @type {{ tutarHaric: number, birimFiyat: number, miktar: number, kdvYuzde: number, pi: number }[]} */
    const kurusYedirAdaylari = [];
    for (let pi = 0; pi < irsaliyeSatirPaketleri.length; pi++) {
      const pak = irsaliyeSatirPaketleri[pi];
      const hedef = irsaliyeFaturaSatirDegerleri(pak.k, pak.miktar);
      if (!hedef || !(hedef.tutarHaric > 0)) continue;
      const kdvYuzde = satirKdvYuzdeCoz(pak.k, 1);
      faturaSatirHedefMap.set(pi, {
        tutarHaric: hedef.tutarHaric,
        birimFiyat: hedef.birimFiyat,
      });
      kurusYedirAdaylari.push({
        tutarHaric: hedef.tutarHaric,
        birimFiyat: hedef.birimFiyat,
        miktar: pak.miktar,
        kdvYuzde,
        pi,
      });
    }
    const faturaDahilHedefOn = irsaliyeFaturaKdvDahilHedef(doc);
    if (faturaDahilHedefOn != null && kurusYedirAdaylari.length > 0) {
      let tahminiDahil = 0;
      for (const r of kurusYedirAdaylari) {
        tahminiDahil += mikroSatirKdvDahilTahmin(r.tutarHaric, r.kdvYuzde);
      }
      tahminiDahil = irsaliyeKurusYuvarla(tahminiDahil);
      const farkOn = irsaliyeKurusYuvarla(tahminiDahil - faturaDahilHedefOn);
      if (farkOn !== 0 && Math.abs(farkOn) > RAPOR_KURUS_GIZLE_ESIGI) {
        islemAdimlari.push(
          `Bilgi: satır toplamı KDV dahil ${tahminiDahil.toFixed(2)} ₺, fatura hedefi ${irsaliyeKurusYuvarla(faturaDahilHedefOn).toFixed(2)} ₺ (fark ${farkOn.toFixed(2)} ₺). Satır tutarlarına dokunulmadı.`,
        );
      }
    }

    const kdvDengele = irsaliyeSatirVergiHedefleriniFaturaKdvToplaminaDengele(
      irsaliyeSatirPaketleri,
      doc,
    );
    /** @type {Map<number, number>} */
    const faturaSatirVergiHedefMap = kdvDengele?.map ?? new Map();
    if (kdvDengele) {
      const pk = irsaliyeSatirPaketleri[kdvDengele.indeks];
      islemAdimlari.push(
        `KDV dengeleme: satır ${pk.i + 1} sth_vergi ${irsaliyeFaturaSatirVergiHedefi(pk.k)} → ${faturaSatirVergiHedefMap.get(kdvDengele.indeks)} (fark ${kdvDengele.fark.toFixed(2)} ₺, fatura KDV toplamı).`,
      );
    }
    /** @param {number} pi @param {ReturnType<typeof ublSatirOku>} k */
    const satirVergiHedefi = (pi, k) =>
      faturaSatirVergiHedefMap.has(pi)
        ? faturaSatirVergiHedefMap.get(pi)
        : irsaliyeFaturaSatirVergiHedefi(k);

    for (let pi = 0; pi < irsaliyeSatirPaketleri.length; pi++) {
      const pak = irsaliyeSatirPaketleri[pi];
      const i = pak.i;
      const k = pak.k;
      let canonStok = pak.canonStok;
      const xmlStok = pak.xmlStok;
      const miktar = pak.miktar;
      let mikroGuid = pak.mikroGuid;

      if (sqlSatirlar.length > 0 && mikroGuid) {
        const sqlStok = sthGuidIleSqlStokKoduOku(sqlSatirlar, mikroGuid);
        const hedefStokSimdiden = irsaliyeEklemeStokKodu(canonStok, xmlStok);
        const literalAyni =
          !hedefStokSimdiden ||
          irsaliyeStokKodLiteralAyniMi(hedefStokSimdiden, sqlStok);
        if (!literalAyni) {
          const mikroMik = sthGuidSqlMiktarOku(sqlSatirlar, mikroGuid);
          // Miktar uyuyorsa aynı satır; IrsaliyeDuzeltV2 ile sth_stok_kod yazılacak.
          if (miktar > 0 && irsaliyeSatirMiktarZatenDogru(miktar, mikroMik)) {
            islemAdimlari.push(
              `[Kod değişimi] Satır ${i + 1}/${satirEl.length}: Sql «${sqlStok || "—"}» → fatura «${hedefStokSimdiden}» (miktar uyuyor) — GUID ${String(mikroGuid).slice(0, 8)}… korunur, IrsaliyeDuzeltV2 sth_stok_kod yazacak.`,
            );
          } else {
            kullanilanSthGuid.delete(mikroSatirGuidNormalize(mikroGuid));
            mikroGuid = "";
            pak.mikroGuid = "";
            islemAdimlari.push(
              `Satır ${i + 1}/${satirEl.length}: stok+miktar uyumsuz Sql «${sqlStok || "—"}» ≠ «${hedefStokSimdiden}» — GUID bırakıldı; yeniden eşleme / eksik satır ekleme denenecek.`,
            );
          }
        }
      }

      let stokKartIhtiyac = irsaliyeSatirStokKartiGerekliMi(k, canonStok, xmlStok);
      if (miktar > 0 && stokKartIhtiyac.gerekli) {
        const araKod = String(stokKartIhtiyac.sto_kod || xmlStok || canonStok || "").trim();
        if (araKod && !stokKartAcmaEngelliMi(araKod)) {
          if (durum) {
            durum.textContent = `Satır ${i + 1}: stok canlı aranıyor (${araKod})…`;
          }
          const canli = await mikroStokCanliAraVeTamponaYaz(oturum.auth, araKod);
          if (canli?.sto_kod) {
            islemAdimlari.push(
              `Satır ${i + 1}/${satirEl.length}: «${araKod}» canlı bulundu → Mikro sto_kod=«${canli.sto_kod}» (StokKaydet gerekmedi).`,
            );
            canonStok = String(canli.sto_kod).trim();
            pak.canonStok = canonStok;
            stokKartIhtiyac = { gerekli: false, sto_kod: canonStok };
          }
        }
      }
      if (miktar > 0 && stokKartIhtiyac.gerekli) {
        const acilacakKod = stokKartIhtiyac.sto_kod;
        const isimEngelliBu = stokKartAcmaIsimEngelliMi(k?.urun);
        if (stokKartAcmaEngelliMi(acilacakKod) || isimEngelliBu) {
          islemAdimlari.push(
            `Satır ${i + 1}/${satirEl.length}: ${isimEngelliBu
              ? stokKartAcmaIsimEngelMesaji(k?.urun)
              : stokKartAcmaEngelMesaji(acilacakKod)
            }`,
          );
          stokOnKontrolMuafKodaEkle(
            stokOnKontrolMuafKodlar,
            acilacakKod,
            canonStok,
            xmlStok,
          );
        } else {
          if (acilacakKod !== canonStok) {
            islemAdimlari.push(
              `Satır ${i + 1}: UBL kodu «${xmlStok || acilacakKod}» tamponda yok` +
              (canonStok && canonStok !== acilacakKod
                ? ` (isim eşlemesi «${canonStok}» yok sayıldı)`
                : "") +
              ` — StokKaydetV2: «${acilacakKod}».`,
            );
          } else {
            islemAdimlari.push(
              `Satır ${i + 1}/${satirEl.length}: «${acilacakKod}» Mikro stok kartı yok — StokKaydetV2 akışı.`,
            );
          }
          if (durum) {
            durum.textContent = `Satır ${i + 1}: stok kartı yok (${acilacakKod})…`;
          }
          const skPro = await irsaliyeSatirStokKartiAcVeKaydet({
            auth: oturum.auth,
            k,
            dahiliStokKod: acilacakKod,
            xmlStok,
            satirIndex: i,
            toplamSatir: satirEl.length,
            hataMetni: `Stok kodu «${acilacakKod}» Mikro stok listesinde bulunamadı.`,
            durum,
            islemAdimlari,
            stokKartlariEklenen,
          });
          if (skPro.atlandi) {
            /* TAHTA PALET / SUNTA — kart açılmaz, irsaliye akışı sürer */
          } else if (skPro.iptal || !skPro.basarili) {
            hataMesaj =
              skPro.hata ||
              `Satır ${i + 1}: stok kartı oluşturulamadı («${acilacakKod}»).`;
            if (durum) {
              durum.textContent = hataMesaj;
              durum.classList.add("fatura-kart-irsaliye-durum-hata");
            }
            break;
          } else {
            const kullanKod = String(skPro.sto_kod || acilacakKod).trim();
            canonStok = kullanKod;
            pak.canonStok = kullanKod;
          }
        }
      }

      if (!mikroGuid) {
        let hedef = eksikSatirIcinHedefEvrakBul(pi);
        let eklemeBasarili = false;
        const eklemeStokKod = irsaliyeEklemeStokKodu(canonStok, xmlStok);
        if (!hedef) {
          islemAdimlari.push(
            `[Eksik satır] Satır ${i + 1}: hedef irsaliye (seri/sıra) seçilemedi — XML irsaliye no ve Mikro evrak eşlemesi boş.`,
          );
        } else if (!eklemeStokKod) {
          islemAdimlari.push(
            `[Eksik satır] Satır ${i + 1}: stok kodu yok; satır eklenemedi.`,
          );
        } else if (!(miktar > 0)) {
          islemAdimlari.push(
            `[Eksik satır] Satır ${i + 1}: miktar geçersiz; satır eklenemedi.`,
          );
        } else {
          const faturaHedefEk = irsaliyeFaturaSatirDegerleri(k, miktar);
          const vergiEk = satirVergiHedefi(pi, k);
          const sthTutar =
            faturaHedefEk?.tutarHaric ?? ebSatirTutarHesapla(k) ?? miktar;
          const girisDepoNo = irsaliyeGirisDepoFaturadan({
            card,
            siparisHam,
            irsaliyeNos: irsaliyeListe,
          });
          const satirGovde = {
            sth_evrakno_seri: hedef.seri,
            sth_evrakno_sira: hedef.sira,
            sth_satirno: irsaliyeEvrakSonrakiSatirNo(hedef.evrakKey),
            sth_stok_kod: eklemeStokKod,
            sth_miktar: miktar,
            sth_tutar: sthTutar,
            sth_giris_depo_no: girisDepoNo,
            sth_cikis_depo_no: 1,
            ...(faturaHedefEk?.birimFiyat != null
              ? { sth_birimfiyat: faturaHedefEk.birimFiyat }
              : {}),
            ...(vergiEk != null ? { sth_vergi: vergiEk } : {}),
            ...(issueIsoBelge
              ? { sth_tarih: isoTarihTrSlash(issueIsoBelge) }
              : {}),
          };
          islemAdimlari.push(
            `[Eksik satır] Satır ${i + 1}: ${hedef.seri}-${hedef.sira} evrağına satır ekleme denemesi (` +
            `sth_satirno=${satirGovde.sth_satirno}, sth_stok_kod=${eklemeStokKod}, sth_miktar=${miktar}, ` +
            `sth_tutar=${satirGovde.sth_tutar}, sth_birimfiyat=${satirGovde.sth_birimfiyat ?? "—"}, ` +
            `sth_vergi=${satirGovde.sth_vergi ?? "—"}, sth_giris_depo_no=${girisDepoNo}, sth_tarih=${satirGovde.sth_tarih ?? "—"}).`,
          );
          try {
            const rEk = await fetch(irsaliyeApiUrl(), {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                kullaniciKodu: oturum.auth.kullaniciKodu,
                sifre: oturum.auth.sifre,
                calismaYili: oturum.auth.calismaYili,
                issueDateIso: issueIsoBelge,
                siparisHam,
                satir: satirGovde,
              }),
            });
            let jEk = await rEk.json().catch(() => ({}));
            const eklemeHataMetni = String(jEk?.hata || "").trim();
            if (
              !jEk?.basarili &&
              /cari kodu bulunamadı/i.test(eklemeHataMetni) &&
              IRSALIYE_EKSIK_SATIR_CARI_KOD_YEDEK
            ) {
              satirGovde.sth_cari_kodu = IRSALIYE_EKSIK_SATIR_CARI_KOD_YEDEK;
              islemAdimlari.push(
                `[Eksik satır] Satır ${i + 1}: cari bulunamadı; yedek cari kodu ile tekrar deneniyor (${IRSALIYE_EKSIK_SATIR_CARI_KOD_YEDEK}).`,
              );
              const rEk2 = await fetch(irsaliyeApiUrl(), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  kullaniciKodu: oturum.auth.kullaniciKodu,
                  sifre: oturum.auth.sifre,
                  calismaYili: oturum.auth.calismaYili,
                  issueDateIso: issueIsoBelge,
                  siparisHam,
                  satir: satirGovde,
                }),
              });
              jEk = await rEk2.json().catch(() => ({}));
            }
            if (jEk?.basarili) {
              for (let deneme = 0; deneme < 3 && !mikroGuid; deneme++) {
                if (deneme > 0) {
                  await new Promise((r) => setTimeout(r, 350 * deneme));
                }
                const rSatYenile = await fetch(irsaliyeSatirlariApiUrl(), {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    kullaniciKodu: oturum.auth.kullaniciKodu,
                    sifre: oturum.auth.sifre,
                    calismaYili: oturum.auth.calismaYili,
                    irsaliyeNos: irsaliyeListe,
                  }),
                });
                const jSatYenile = await rSatYenile.json().catch(() => ({}));
                if (
                  !Array.isArray(jSatYenile?.satirlar) ||
                  !jSatYenile.satirlar.length
                ) {
                  continue;
                }
                sqlSatirlar = jSatYenile.satirlar;
                irsaliyeEvrakMap = mikroIrsaliyeEvrakMapOlustur(
                  irsaliyeListe,
                  sqlSatirlar,
                );
                satirNoDuzeltmePlani =
                  irsaliyeYinelenenSatirNoDuzeltmePlani();
                mikroGuid = eksikSatirGuidYenileBul(
                  eklemeStokKod,
                  canonStok !== eklemeStokKod ? canonStok : xmlStok,
                  hedef.evrakKey,
                  miktar,
                );
              }
              if (mikroGuid) {
                pak.mikroGuid = mikroGuid;
                eklemeBasarili = true;
                islemAdimlari.push(
                  `[Eksik satır] Satır ${i + 1}: eklendi — evrak=${hedef.seri}-${hedef.sira}, ` +
                  `sth_satirno=${satirGovde.sth_satirno}, sth_stok_kod=${eklemeStokKod}, sth_miktar=${miktar}, ` +
                  `sth_tutar=${satirGovde.sth_tutar}, sth_birimfiyat=${satirGovde.sth_birimfiyat ?? "—"}, ` +
                  `sth_vergi=${satirGovde.sth_vergi ?? "—"}, sth_tarih=${satirGovde.sth_tarih ?? "—"}, ` +
                  `yeni sth_Guid=${mikroGuid.slice(0, 8)}….`,
                );
              } else {
                islemAdimlari.push(
                  `[Eksik satır] Satır ${i + 1}: Mikro eklemeyi kabul etti ama yeni satır GUID’i bulunamadı (stok «${eklemeStokKod}» / «${canonStok || xmlStok || "—"}»).`,
                );
              }
            } else {
              islemAdimlari.push(
                `[Eksik satır] Satır ${i + 1}: ekleme reddi — ${String(jEk?.hata || "bilinmiyor")}.`,
              );
            }
          } catch (e) {
            islemAdimlari.push(
              `[Eksik satır] Satır ${i + 1}: ekleme isteği başarısız — ${String(e?.message || e)}.`,
            );
          }
        }

        if (!mikroGuid || !eklemeBasarili) {
          atlananSthGuid++;
          const sonEksikDetay = [...islemAdimlari]
            .reverse()
            .find((x) => x.includes(`[Eksik satır] Satır ${i + 1}:`));
          const nedenMetin = sonEksikDetay
            ? sonEksikDetay.replace(/^\[Eksik satır\]\s*Satır\s*\d+:\s*/i, "")
            : "GUID bulunamadı (boşluk doldurma + satır ekleme sonrası)";
          const mevcutIdx = atlananGuidDetay.findIndex(
            (x) => x.satirNo === i + 1,
          );
          const detay = {
            satirNo: i + 1,
            stok: canonStok || xmlStok || "—",
            neden: nedenMetin,
          };
          if (mevcutIdx >= 0) atlananGuidDetay[mevcutIdx] = detay;
          else atlananGuidDetay.push(detay);
          continue;
        }
      }

      if (miktar <= 0) {
        atlananMiktar++;
        continue;
      }

      kullanilanSthGuid.add(mikroGuid);

      const mikroMevcutMiktar = sthGuidSqlMiktarOku(sqlSatirlar, mikroGuid);
      const mikroMevcutFiyat = sthGuidSqlBirimFiyatOku(sqlSatirlar, mikroGuid);
      const mikroMevcutTutar = sthGuidSqlTutarOku(sqlSatirlar, mikroGuid);
      const mikroMevcutVergi = sthGuidSqlVergiOku(sqlSatirlar, mikroGuid);
      const mikroMevcutStok = sthGuidIleSqlStokKoduOku(sqlSatirlar, mikroGuid);
      if (
        stokKartAcmaIsimEngelliMi(k?.urun) ||
        stokKartAcmaEngelliMi(canonStok) ||
        stokKartAcmaEngelliMi(xmlStok) ||
        stokKartAcmaEngelliMi(mikroMevcutStok)
      ) {
        stokOnKontrolMuafKodaEkle(
          stokOnKontrolMuafKodlar,
          canonStok,
          xmlStok,
          mikroMevcutStok,
        );
      }
      const hedefSatirNo = satirNoDuzeltmePlani.get(
        mikroSatirGuidNormalize(mikroGuid),
      );
      const satirNoDogru = hedefSatirNo == null;
      const hedefStokKod = irsaliyeEklemeStokKodu(canonStok, xmlStok);
      const faturaHedef =
        faturaSatirHedefMap.get(pi) ??
        irsaliyeFaturaSatirDegerleri(k, miktar);
      const vergiHedef = satirVergiHedefi(pi, k);
      const miktarDogru = irsaliyeSatirMiktarZatenDogru(
        miktar,
        mikroMevcutMiktar,
      );
      const tutarDogru =
        !faturaHedef ||
        !(faturaHedef.tutarHaric > 0) ||
        irsaliyeSatirTutarZatenDogru(
          faturaHedef.tutarHaric,
          mikroMevcutTutar,
        );
      const fiyatDogru =
        !faturaHedef ||
        !(faturaHedef.birimFiyat > 0) ||
        irsaliyeSatirFiyatZatenDogru(
          faturaHedef.birimFiyat,
          mikroMevcutFiyat,
        );
      const vergiDogru =
        vergiHedef == null ||
        (mikroMevcutVergi != null &&
          Math.abs(mikroMevcutVergi - vergiHedef) < 0.01);
      // Literal kod metni — barkod map ile «aynı ürün» olsa bile XML barkodu yazılır.
      const stokDogru =
        !hedefStokKod ||
        irsaliyeStokKodLiteralAyniMi(hedefStokKod, mikroMevcutStok);
      // Kaynak: e-Fatura XML. Stok+miktar+fiyat+vergi karşılaştırılır.
      islemAdimlari.push(
        `Satır ${i + 1} karşılaştırma: stok Xml«${hedefStokKod || "—"}»/Mikro«${mikroMevcutStok || "—"}»=${stokDogru ? "OK" : "FARK"}; ` +
        `miktar ${miktar}/${mikroMevcutMiktar ?? "—"}=${miktarDogru ? "OK" : "FARK"}; ` +
        `tutar ${faturaHedef?.tutarHaric ?? "—"}/${mikroMevcutTutar ?? "—"}=${tutarDogru ? "OK" : "FARK"}; ` +
        `bf ${faturaHedef?.birimFiyat ?? "—"}/${mikroMevcutFiyat ?? "—"}=${fiyatDogru ? "OK" : "FARK"}; ` +
        `vergi ${vergiHedef ?? "—"}/${mikroMevcutVergi ?? "—"}=${vergiDogru ? "OK" : "FARK"}.`,
      );
      // Kaynak: e-Fatura XML. Farklıysa tutar/bf/vergi ve sth_stok_kod yazılır.
      const fiyatAlanGuncelle =
        faturaHedef != null &&
        faturaHedef.tutarHaric > 0 &&
        (!tutarDogru || !fiyatDogru || !vergiDogru);
      const stokGuncellenecek = Boolean(hedefStokKod) && !stokDogru;
      const xmlDegerGuncellenecek = fiyatAlanGuncelle || stokGuncellenecek;
      const kurusRaporGizle =
        !stokGuncellenecek &&
        stokDogru &&
        miktarDogru &&
        xmlDegerGuncellenecek &&
        raporKurusGuncellemesiGizlensinMi({
          stokEski: mikroMevcutStok,
          stokYeni: hedefStokKod,
          miktarEski: mikroMevcutMiktar,
          miktarYeni: miktar,
          tutarEski: mikroMevcutTutar,
          tutarYeni: faturaHedef?.tutarHaric,
          birimFiyatEski: mikroMevcutFiyat,
          birimFiyatYeni: faturaHedef?.birimFiyat,
          vergiEski: mikroMevcutVergi,
          vergiYeni: vergiHedef,
        });

      if (
        miktarDogru &&
        tutarDogru &&
        fiyatDogru &&
        vergiDogru &&
        stokDogru &&
        satirNoDogru
      ) {
        atlananZatenDogru++;
        islemAdimlari.push(
          `Satır ${i + 1}/${satirEl.length}: «${canonStok || "—"}» miktar=${miktar}, sth_stok_kod=${mikroMevcutStok || "—"}, sth_tutar=${mikroMevcutTutar ?? "—"}, sth_birimfiyat=${mikroMevcutFiyat ?? "—"}, sth_vergi=${mikroMevcutVergi ?? "—"} — XML ile uyumlu; IrsaliyeDuzeltV2 atlandı.`,
        );
        irsaliyeSatirOzeti.push({
          satirNo: i + 1,
          stokKodu: canonStok || xmlStok || "—",
          miktar,
          urun: String(k.urun || "").trim() || "—",
          kdvYuzde: satirKdvYuzdeCoz(k, 1),
          irsaliyeDurum: "zaten_dogru",
          mikroBirimFiyat: mikroMevcutFiyat ?? null,
          faturaBirimFiyat: faturaHedef?.birimFiyat ?? null,
          faturaTutarHaric: faturaHedef?.tutarHaric ?? null,
          mikroStokKodu: mikroMevcutStok || "",
          mikroMiktar: mikroMevcutMiktar ?? null,
          mikroTutar: mikroMevcutTutar ?? null,
          mikroVergi: mikroMevcutVergi ?? null,
          faturaVergi: vergiHedef ?? null,
          ...(mikroGuid ? { sth_Guid: mikroGuid } : {}),
        });
        basari++;
        continue;
      }

      if (xmlDegerGuncellenecek && !kurusRaporGizle) {
        /** @type {string[]} */
        const parcalar = [];
        if (stokGuncellenecek) {
          parcalar.push(
            `stok «${mikroMevcutStok || "—"}» → «${hedefStokKod}»`,
          );
        }
        if (fiyatAlanGuncelle && faturaHedef) {
          parcalar.push(
            `tutar ${mikroMevcutTutar ?? "—"}→${faturaHedef.tutarHaric}`,
            `bf ${mikroMevcutFiyat ?? "—"}→${faturaHedef.birimFiyat}`,
            `vergi ${mikroMevcutVergi ?? "—"}→${vergiHedef ?? "—"}`,
          );
        }
        islemAdimlari.push(
          stokGuncellenecek
            ? `[Kod değişimi] Satır ${i + 1}/${satirEl.length}: IrsaliyeDuzeltV2 — ${parcalar.join("; ")}.`
            : `Satır ${i + 1}/${satirEl.length}: «${canonStok || "—"}» XML kaynak düzeltme — ${parcalar.join("; ")}.`,
        );
      }

      if (durum)
        durum.textContent = `İrsaliye güncelleme: satır ${i + 1} / ${satirEl.length}`;

      const satirGuncelle = {
        sth_Guid: mikroGuid,
        sth_miktar: miktar,
        ...(hedefSatirNo != null ? { sth_satirno: hedefSatirNo } : {}),
        ...(stokGuncellenecek ? { sth_stok_kod: hedefStokKod } : {}),
        ...(fiyatAlanGuncelle && faturaHedef
          ? {
            sth_tutar: faturaHedef.tutarHaric,
            sth_birimfiyat: faturaHedef.birimFiyat,
            ...(vergiHedef != null ? { sth_vergi: vergiHedef } : {}),
          }
          : {}),
      };

      async function irsaliyeDuzeltTek() {
        const resp = await fetch(irsaliyeApiUrl(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kullaniciKodu: oturum.auth.kullaniciKodu,
            sifre: oturum.auth.sifre,
            calismaYili: oturum.auth.calismaYili,
            satirGuncelle,
          }),
        });
        let son = /** @type {{ basarili?: boolean, hata?: string, message?: string }} */ ({
          basarili: false,
        });
        try {
          son = await resp.json();
        } catch {
          son = { basarili: false, hata: "Sunucu yanıtı okunamadı." };
        }
        return { resp, son };
      }

      islemAdimlari.push(
        `Satır ${i + 1}/${satirEl.length}: «${canonStok || "—"}» miktar=${miktar}` +
        `${hedefSatirNo != null ? `, sth_satirno=${hedefSatirNo} (yinelenen satır no düzeltmesi)` : ""}` +
        `${stokGuncellenecek ? `, sth_stok_kod=${hedefStokKod}` : ""}` +
        `${fiyatAlanGuncelle && faturaHedef ? `, sth_tutar=${faturaHedef.tutarHaric}, sth_birimfiyat=${faturaHedef.birimFiyat}${vergiHedef != null ? `, sth_vergi=${vergiHedef}` : ""}` : ""}` +
        `, sth_Guid=${mikroGuid.slice(0, 8)}… → İrsaliyeDuzeltV2.`,
      );

      let { resp, son } = await irsaliyeDuzeltTek();
      const irsaliyeErrTam =
        mikroApiJsonHataMetni(son) ||
        String(son.hata || son.message || "").trim();
      const hataStokMu = mikroHatasiStokKaynakliMi(irsaliyeErrTam);
      const mikroDedigiStok = mikroIrsaliyeHatasindanStokKodu(irsaliyeErrTam);
      const dahiliStokKod = String(
        mikroDedigiStok || canonStok || xmlStok || "",
      ).trim();

      if (
        !son.basarili &&
        hataStokMu &&
        dahiliStokKod &&
        miktar > 0
      ) {
        if (durum) {
          durum.textContent = `Satır ${i + 1}: stok eksik — StokKaydetV2 (${dahiliStokKod})…`;
          durum.classList.remove("fatura-kart-irsaliye-durum-hata");
        }
        islemAdimlari.push(
          `  Stok kaynaklı İrsaliye reddi: «${irsaliyeErrTam.slice(0, 320)}»`,
        );

        const skRe = await irsaliyeSatirStokKartiAcVeKaydet({
          auth: oturum.auth,
          k,
          dahiliStokKod,
          xmlStok,
          satirIndex: i,
          toplamSatir: satirEl.length,
          hataMetni: irsaliyeErrTam,
          durum,
          islemAdimlari,
          stokKartlariEklenen,
          mikroDedigiStok: mikroDedigiStok || "",
        });
        if (skRe.iptal) {
          hataMesaj =
            skRe.hata ||
            "Yeni stok kartı kaydı iptal edildi; irsaliye güncellemesi durduruldu.";
          break;
        }
        if (skRe.atlandi) {
          // Engel mesajı (kod veya isim) irsaliyeSatirStokKartiAcVeKaydet içinde eklendi.
        } else if (skRe.basarili) {
          islemAdimlari.push(
            "  StokKaydetV2 başarılı — İrsaliyeDuzeltV2 aynı satır için tekrar.",
          );
        } else {
          islemAdimlari.push(
            `  StokKaydetV2 başarısız (DahiliStok ile denenecek): ${String(skRe.hata || "?").slice(0, 280)}`,
          );
        }

        ({ resp, son } = await irsaliyeDuzeltTek());

        let irsaliyeErr2 =
          mikroApiJsonHataMetni(son) ||
          String(son.hata || son.message || "").trim();
        const hataStokMu2 = mikroHatasiStokKaynakliMi(irsaliyeErr2);

        if (
          !son.basarili &&
          hataStokMu2 &&
          dahiliStokKod &&
          miktar > 0
        ) {
          if (durum) {
            durum.textContent = `Satır ${i + 1}: stok hareketi — DahiliStokHareketDuzeltV2 (${dahiliStokKod})…`;
            durum.classList.remove("fatura-kart-irsaliye-durum-hata");
          }
          let sthTutar = ebSatirTutarHesapla(k);
          if (sthTutar == null || !Number.isFinite(sthTutar) || sthTutar <= 0) {
            sthTutar = miktar;
            islemAdimlari.push(
              `  UBL satır tutarı yok veya 0; DahiliStok için sth_tutar=miktar (${miktar}) kullanıldı (.env DAHILI_STOK_* ile doğrulayın).`,
            );
          }
          islemAdimlari.push(
            `  Stok kaynaklı İrsaliye (2): «${irsaliyeErr2.slice(0, 320)}»`,
          );
          islemAdimlari.push(
            `  DahiliStokHareketDuzeltV2: stok=${dahiliStokKod}, miktar=${miktar}, tutar=${sthTutar}, tarih=${issueIsoBelge || "bugün"}.`,
          );
          /** @type {{ basarili?: boolean, hata?: string }} */
          let dhSon = { basarili: false };
          try {
            const dhResp = await fetch(dahiliStokHareketApiUrl(), {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                kullaniciKodu: oturum.auth.kullaniciKodu,
                sifre: oturum.auth.sifre,
                calismaYili: oturum.auth.calismaYili,
                issueDateIso: issueIsoBelge,
                sth_stok_kod: dahiliStokKod,
                sth_miktar: miktar,
                sth_tutar: sthTutar,
              }),
            });
            dhSon = await dhResp.json().catch(() => ({
              basarili: false,
              hata: "Dahili stok yanıtı okunamadı.",
            }));
          } catch (de) {
            dhSon = {
              basarili: false,
              hata: String(de?.message || de),
            };
          }
          if (!dhSon.basarili) {
            hataMesaj =
              dhSon.hata || "DahiliStokHareketDuzeltV2 başarısız.";
            islemAdimlari.push(`  Dahili stok reddi: ${hataMesaj}`);
            if (durum) {
              durum.textContent = String(hataMesaj);
              durum.classList.add("fatura-kart-irsaliye-durum-hata");
            }
            break;
          }
          islemAdimlari.push(
            "  Dahili stok başarılı — İrsaliyeDuzeltV2 aynı satır için tekrar.",
          );
          ({ resp, son } = await irsaliyeDuzeltTek());
        }
      }

      if (!son.basarili) {
        hataMesaj =
          mikroApiJsonHataMetni(son) ||
          son.hata ||
          son.message ||
          `Satır ${i + 1}: HTTP ${resp.status}`;
        islemAdimlari.push(`  İrsaliyeDuzeltV2 reddi: ${hataMesaj}`);
        if (durum) {
          durum.textContent = String(hataMesaj);
          durum.classList.add("fatura-kart-irsaliye-durum-hata");
        }
        break;
      }

      islemAdimlari.push(
        stokGuncellenecek
          ? `  İrsaliyeDuzeltV2 tamam — sth_stok_kod «${mikroMevcutStok || "—"}» → «${hedefStokKod}» yazıldı.`
          : kurusRaporGizle
            ? "  İrsaliyeDuzeltV2 tamam — kuruş düzeltmesi (raporda yok)."
            : "  İrsaliyeDuzeltV2 tamam — Mikro irsaliye satırı güncellendi.",
      );

      if (stokGuncellenecek) stokKodGuncellenen++;

      irsaliyeSatirOzeti.push({
        satirNo: i + 1,
        stokKodu: hedefStokKod || canonStok || xmlStok || "—",
        miktar,
        urun: String(k.urun || "").trim() || "—",
        kdvYuzde: satirKdvYuzdeCoz(k, 1),
        irsaliyeDurum: kurusRaporGizle
          ? "zaten_dogru"
          : stokGuncellenecek
            ? "stok_guncellendi"
            : "guncellendi",
        kurusDuzeltme: kurusRaporGizle || undefined,
        mikroBirimFiyat: mikroMevcutFiyat ?? null,
        faturaBirimFiyat: faturaHedef?.birimFiyat ?? null,
        faturaTutarHaric: faturaHedef?.tutarHaric ?? null,
        mikroStokKodu: mikroMevcutStok || "",
        mikroMiktar: mikroMevcutMiktar ?? null,
        mikroTutar: mikroMevcutTutar ?? null,
        mikroVergi: mikroMevcutVergi ?? null,
        faturaVergi: vergiHedef ?? null,
        ...(mikroGuid ? { sth_Guid: mikroGuid } : {}),
      });

      basari++;
      if (pi < irsaliyeSatirPaketleri.length - 1) {
        await new Promise((resolve) =>
          setTimeout(resolve, IRSALIYE_SYNC_SATIR_BEKLEME_MS),
        );
      }
    }

    if (!hataMesaj && atlananSthGuid > 0) {
      const d0 = atlananGuidDetay[0];
      const eksikOzet =
        `İrsaliye eksik kaldı: ${atlananSthGuid} fatura kalemi Mikro irsaliyesine eklenemedi.` +
        (d0 ? ` Satır ${d0.satirNo} «${d0.stok}»: ${d0.neden}.` : "");

      // GUID bulunamadı → IrsaliyeKaydetV2 (onay) sonra akışı yeniden dene.
      if (
        !secenekler._irsaliyeKaydetSonrasi &&
        irsaliyeListe.length === 1 &&
        oturum?.auth
      ) {
        if (secenekler.stokKartiGerekirseErtele) {
          islemAdimlari.push(
            `${eksikOzet} IrsaliyeKaydet onayı gerekiyor — toplu kabulde fatura SONA ERTELENDİ.`,
          );
          return {
            basarili: false,
            ertelendi: true,
            irsaliyeKaydetGerekli: true,
            hata: "İrsaliyeKaydet onayı gerekiyor; fatura sona bırakıldı.",
            irsaliyeGuncellenenSatir: basari,
            islemAdimlari,
            irsaliyeSatirOzeti,
            stokKartlariEklenen,
            stokOnKontrolMuafKodlar: [...stokOnKontrolMuafKodlar],
          };
        }

        islemAdimlari.push(
          `${eksikOzet} → IrsaliyeKaydetV2 ile belge oluşturulacak.`,
        );
        const kaydetSon = await irsaliyeMikrodaYoksaKaydet({
          auth: oturum.auth,
          irsaliyeNo: irsaliyeListe[0],
          siparisHam,
          issueDateIso: issueIsoBelge || issueIsoBelgeErken,
          satirEl,
          durum,
          islemAdimlari,
          card,
          baglam:
            `${eksikOzet} Eksik kalemler için IrsaliyeKaydetV2 kaydını onaylayın; ardından normal akışa devam edilecek.`,
        });
        if (kaydetSon.basarili) {
          islemAdimlari.push(
            "[İrsaliyeKaydet] Başarılı — irsaliye senkronu yeniden deneniyor.",
          );
          return await irsaliyeKalemleriArkaPlanda(uid, {
            ...secenekler,
            stokKartiGerekirseErtele: false,
            _irsaliyeKaydetSonrasi: true,
            sessizUyarilar: true,
          });
        }
        hataMesaj =
          kaydetSon.hata ||
          `${eksikOzet} Fatura oluşturma/kabul akışı durduruldu.`;
      } else {
        hataMesaj =
          `${eksikOzet} Fatura oluşturma/kabul akışı durduruldu.`;
      }
      islemAdimlari.push(`HATA: ${hataMesaj}`);
      if (durum) {
        durum.textContent = hataMesaj;
        durum.classList.add("fatura-kart-irsaliye-durum-hata");
      }
    }

    if (!hataMesaj && basari > 0) {
      try {
        const faturaDahilHedef = irsaliyeFaturaKdvDahilHedef(doc);
        if (faturaDahilHedef != null) {
          let mToplamDahil = 0;
          for (const r of irsaliyeSatirOzeti) {
            const haric =
              r.faturaTutarHaric != null && Number.isFinite(Number(r.faturaTutarHaric))
                ? Number(r.faturaTutarHaric)
                : r.mikroBirimFiyat != null &&
                  Number.isFinite(Number(r.mikroBirimFiyat))
                  ? irsaliyeKurusYuvarla(
                    Number(r.miktar) * Number(r.mikroBirimFiyat),
                  )
                  : null;
            if (haric != null && haric > 0) {
              mToplamDahil += mikroSatirKdvDahilTahmin(
                haric,
                Number(r.kdvYuzde) || 0,
              );
            }
          }
          mToplamDahil = irsaliyeKurusYuvarla(mToplamDahil);
          const farkDahil = irsaliyeKurusYuvarla(
            mToplamDahil - faturaDahilHedef,
          );
          if (Math.abs(farkDahil) < 0.01) {
            islemAdimlari.push(
              `İrsaliye toplam kontrolü: KDV dahil ${mToplamDahil.toFixed(2)} ₺ = fatura ${faturaDahilHedef.toFixed(2)} ₺.`,
            );
          } else {
            islemAdimlari.push(
              `UYARI: Satır düzeltmelerinden sonra KDV dahil fark ${farkDahil.toFixed(2)} ₺ (tahmin ${mToplamDahil.toFixed(2)} ₺, fatura ${faturaDahilHedef.toFixed(2)} ₺) — kalemleri kontrol edin.`,
            );
          }
        }
      } catch (tErr) {
        islemAdimlari.push(
          `İrsaliye toplam kontrolü hatası: ${String(tErr?.message || tErr)}`,
        );
      }
    }

    if (!hataMesaj && basari === 0 && satirEl.length > 0) {
      const ek =
        sqlUyari.trim() ||
        (!irsaliyeListe.length
          ? " XML'de irsaliye numarası da yok."
          : "");
      hataMesaj = `Hiçbir kalem Mikro’ya gönderilemedi (${atlananSthGuid} satırda sth_Guid yok${atlananMiktar ? `, ${atlananMiktar} satırda miktar ≤0` : ""}${atlananZatenDogru ? `; ${atlananZatenDogru} satır zaten doğruydu` : ""}). SqlVeriOkuV2 ile STOK_HAREKETLERI / sth_Guid döndüğünü kontrol edin.${ek ? ` ${ek}` : ""}`;
      if (durum) {
        durum.textContent = hataMesaj;
        durum.classList.add("fatura-kart-irsaliye-durum-hata");
      }
    }

    if (!hataMesaj && durum) {
      /** Her kalem için ayrı POST /api/irsaliye-duzelt (satır arası bekleme: IRSALIYE_SYNC_SATIR_BEKLEME_MS) */
      let oz = `İrsaliye: ${basari} kalem işlendi.`;
      if (stokKodGuncellenen > 0) {
        oz += ` ${stokKodGuncellenen} satırda sth_stok_kod güncellendi.`;
      }
      if (atlananZatenDogru > 0) {
        oz += ` ${atlananZatenDogru} kalem zaten doğru (IrsaliyeDuzelt atlandı).`;
      }
      if (atlananSthGuid > 0) {
        oz += ` ${atlananSthGuid} satırda sth_Guid yok (atlandı).`;
        const d0 = atlananGuidDetay[0];
        if (d0) {
          oz += ` Satır ${d0.satirNo} «${d0.stok}»: ${d0.neden}.`;
        }
      }
      if (atlananMiktar > 0)
        oz += ` ${atlananMiktar} satırda miktar geçersiz (atlandı).`;
      durum.textContent = oz;
      if (basari > 0)
        durum.classList.remove("fatura-kart-irsaliye-durum-hata");
    }
    if (!hataMesaj && basari > 0) {
      const cardNow = kartGuidIleBul(uid);
      const irsIso = new Date().toISOString();
      void faturaArsivSunucuyaGonder(
        docIleArsivPayload(
          uid,
          doc,
          "irsaliye_mikro_satir",
          {
            eFaturaID: String(cardNow?.dataset?.efaturaId ?? ""),
            cariUnvan: String(cardNow?.dataset?.cariUnvan ?? ""),
            faturaTipi: String(cardNow?.dataset?.faturaTipMetin ?? ""),
            subeAdiFromDataset: String(cardNow?.dataset?.subeAdi ?? ""),
          },
          {
            xmlMetin: xmlHam,
            irsaliyeGuncellemeSayisi: basari,
            irsaliyeGuncellemeZaman: irsIso,
            genisDetay: {
              mikroIrsaliyeSatirlari: sqlSatirlar.slice(0, 160),
              sqlOzeti: jSat.sqlOzeti ?? null,
              sqlUyariMetni: sqlUyari || "",
            },
          },
        ),
      );
      const bagGuidIrs =
        irsaliyeSatirOzeti.find((s) => s.sth_Guid)?.sth_Guid ||
        (sqlSatirlar[0] &&
          typeof sqlSatirlar[0] === "object" &&
          !Array.isArray(sqlSatirlar[0])
          ? String(
              /** @type {Record<string, unknown>} */(sqlSatirlar[0])
              .sth_Guid ??
                /** @type {Record<string, unknown>} */ (sqlSatirlar[0])
              .STH_GUID ??
            "",
          ).trim()
          : "");
      // if (bagGuidIrs && oturum?.auth) {
      //   const bf = await mikroBaglantiliHareketFoyuIste(oturum.auth, bagGuidIrs);
      //   ...
      // }
      faturaKabulAlaniniGoster(card);
      islemAdimlari.push(
        `İrsaliye özeti: ${basari} kalem işlendi${stokKodGuncellenen ? `; ${stokKodGuncellenen} sth_stok_kod güncellendi` : ""}${atlananZatenDogru ? ` (${atlananZatenDogru} zaten doğru, düzeltme atlandı)` : ""} (${atlananSthGuid} kalemde sth_Guid yok atlandı${atlananMiktar ? `; ${atlananMiktar} kalemde miktar ≤0` : ""}).`,
      );
      irsaliyeDonus = {
        basarili: true,
        irsaliyeGuncellenenSatir: basari,
        islemAdimlari,
        irsaliyeSatirOzeti,
        stokKartlariEklenen,
        stokOnKontrolMuafKodlar: [...stokOnKontrolMuafKodlar],
        irsaliyeNos: irsaliyeListe,
        issueDateIso: issueIsoBelge || undefined,
        mikroIrsaliyeEvrakMap: mikroIrsaliyeEvrakMapOlustur(
          irsaliyeListe,
          sqlSatirlar,
        ),
      };
    } else if (hataMesaj) {
      irsaliyeDonus = {
        basarili: false,
        hata: hataMesaj,
        irsaliyeGuncellenenSatir: basari,
        islemAdimlari,
        irsaliyeSatirOzeti,
        stokKartlariEklenen,
        stokOnKontrolMuafKodlar: [...stokOnKontrolMuafKodlar],
      };
    } else {
      irsaliyeDonus = {
        basarili: false,
        hata: "Hiçbir irsaliye satırı Mikro'da güncellenemedi.",
        irsaliyeGuncellenenSatir: basari,
        islemAdimlari,
        irsaliyeSatirOzeti,
        stokKartlariEklenen,
        stokOnKontrolMuafKodlar: [...stokOnKontrolMuafKodlar],
      };
    }
  } catch (err) {
    const msg = String(err?.message || err);
    islemAdimlari.push(`Akış kesildi: ${msg}`);
    if (durum) {
      durum.hidden = false;
      durum.textContent = msg;
      durum.classList.add("fatura-kart-irsaliye-durum-hata");
    } else if (!sessiz) alert(msg);
    irsaliyeDonus = {
      basarili: false,
      hata: msg,
      irsaliyeGuncellenenSatir: 0,
      islemAdimlari,
      irsaliyeSatirOzeti,
      stokKartlariEklenen,
    };
  } finally {
    card.dataset.irsaliyeBusy = "0";
    if (btnIr && card.dataset.mikroKabulTamam !== "1") btnIr.disabled = false;
    if (btnKabul) {
      if (
        card.dataset.otomatikKabul === "1" &&
        irsaliyeDonus.basarili &&
        (btnKabul.textContent || "").trim() !== "Kabul gönderildi"
      ) {
        btnKabul.disabled = true;
        btnKabul.textContent = "Mikro kabul gönderiliyor…";
      } else if ((btnKabul.textContent || "").trim() !== "Kabul gönderildi") {
        btnKabul.disabled = false;
      }
    }
    if (cbKabul && card.dataset.mikroKabulTamam !== "1") {
      cbKabul.disabled = false;
    }
  }
  return irsaliyeDonus;
}

function gridTikla(e) {
  if (kabulIslemAktifMi()) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  const btn = e.target.closest("button[data-ac]");
  if (!btn) return;
  const inGrid = tumFaturaGridKonteynerleri().some((k) => k?.contains(btn));
  if (!inGrid) return;
  e.preventDefault();
  e.stopPropagation();
  const card = btn.closest(".fatura-kart");
  if (!card) return;
  const guid = card.dataset.guid;
  if (!guid) return;
  if (btn.dataset.ac === "pdf") pdfAc(guid);
  if (btn.dataset.ac === "xml") xmlAc(guid);
  if (btn.dataset.ac === "irsaliye-sync") {
    if (kartIrsaliyesizMi(card)) return;
    if (card.dataset.mikroKabulTamam === "1") {
      alert("Bu fatura Mikro’da kabul edildi; irsaliye yeniden gönderilmez.");
      return;
    }
    const eFaturaID = String(card.dataset.efaturaId ?? "").trim();
    if (!mikroIslemOnayiAl("irsaliye", { eFaturaID })) return;
    void irsaliyeKalemleriArkaPlanda(guid).then((sonuc) => {
      if (!sonuc) return;
      if (Array.isArray(sonuc.irsaliyeSatirOzeti)) {
        irsaliyeFiyatListesiModalGoster({
          eFaturaID,
          cariUnvan: String(card.dataset.cariUnvan ?? ""),
          irsaliyeGuncellenenSatir: sonuc.irsaliyeGuncellenenSatir,
          irsaliyeSatirOzeti: sonuc.irsaliyeSatirOzeti,
          islemAdimlari: sonuc.islemAdimlari,
        });
      }
      // İrsaliye senkronunda silme/güncelleme/ekleme rapora yazılsın.
      void kabulRaporunuKaliciKaydet({
        guid,
        eFaturaID,
        cariUnvan: String(card.dataset.cariUnvan ?? ""),
        faturaTipi: String(card.dataset.faturaTipMetin ?? ""),
        subeAdi: String(card.dataset.subeAdi ?? ""),
        islemAdimlari: Array.isArray(sonuc.islemAdimlari)
          ? sonuc.islemAdimlari
          : [],
        irsaliyeSatirOzeti: Array.isArray(sonuc.irsaliyeSatirOzeti)
          ? sonuc.irsaliyeSatirOzeti
          : [],
        irsaliyeGuncellenenSatir: sonuc.irsaliyeGuncellenenSatir,
        stokKartlariEklenen: Array.isArray(sonuc.stokKartlariEklenen)
          ? sonuc.stokKartlariEklenen
          : [],
        asamalar: {
          irsaliye: {
            durum: sonuc.basarili === false ? "hata" : "tamam",
            mesaj:
              sonuc.basarili === false
                ? String(sonuc.hata || "İrsaliye senkronu başarısız")
                : "İrsaliye senkronu (manuel buton)",
          },
        },
      });
    });
  }
  if (btn.dataset.ac === "fatura-kabul") void tekFaturaOtomatikKabulAkisi(guid);
  if (btn.dataset.ac === "arifoglu-plan") void arifogluPlanGoster(guid);
}

function gecmisIsoTr(iso) {
  const s = String(iso || "").trim();
  if (!s) return "—";
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 19).replace("T", " ");
  return d.toLocaleString("tr-TR");
}

function gecmisDetayPdfTemizle() {
  if (sonGecmisPdfUrl) {
    URL.revokeObjectURL(sonGecmisPdfUrl);
    sonGecmisPdfUrl = null;
  }
}

function gecmisDetayPanelSifirla() {
  gecmisDetayPdfTemizle();
  if (gecmisModal) {
    gecmisModal.classList.remove(
      "gecmis-detay-acik",
      "gecmis-detay-pdf",
      "gecmis-detay-kalemler",
    );
  }
  const baslikMetin = document.getElementById("gecmis-detay-baslik-metin");
  if (baslikMetin) baslikMetin.textContent = "Fatura özeti";
  const pdfBolum = document.getElementById("gecmis-detay-pdf-bolum");
  const kalemBolum = document.getElementById("gecmis-detay-kalem-bolum");
  if (pdfBolum) pdfBolum.hidden = false;
  if (kalemBolum) kalemBolum.hidden = false;
  const iframe = /** @type {HTMLIFrameElement | null} */ (
    document.getElementById("gecmis-detay-pdf-cerceve")
  );
  if (iframe) {
    iframe.removeAttribute("src");
    iframe.hidden = false;
  }
  const oz = document.getElementById("gecmis-detay-ozet");
  if (oz) oz.replaceChildren();
  const tbody = document.getElementById("gecmis-detay-kalem-tbody");
  if (tbody) tbody.replaceChildren();
  const pdfDurum = document.getElementById("gecmis-detay-pdf-durum");
  if (pdfDurum) {
    pdfDurum.textContent = "";
    pdfDurum.classList.remove("gecmis-detay-hata");
  }
}

/**
 * Arşiv kaydı özeti — kullanıcıya okunaklı alanlar (JSON yok).
 * @param {HTMLElement | null} ozEl
 * @param {Record<string, unknown>} fat
 */
function gecmisDetayOzetDlDoldur(ozEl, fat) {
  if (!ozEl || !fat) return;
  const dl = document.createElement("dl");
  dl.className = "gecmis-detay-dl";

  function sat(dt, dd) {
    const dtt = document.createElement("dt");
    dtt.textContent = dt;
    const ddt = document.createElement("dd");
    ddt.textContent = dd;
    dl.appendChild(dtt);
    dl.appendChild(ddt);
  }

  sat("e-Fatura numarası", String(fat.e_fatura_id || "—"));
  sat("Fatura tarihi", String(fat.issue_date_iso || "—"));
  sat("Cari ünvan", String(fat.cari_unvan || "—"));
  sat("Şube", String(fat.sube_adi || "—"));
  sat("Fatura tipi", String(fat.fatura_tipi || "—"));
  sat(
    "Kayıtlı kalem sayısı",
    String(fat.kalem_sayisi ?? (Array.isArray(fat.kalemler) ? fat.kalemler.length : "—")),
  );
  sat(
    "İrsaliye güncelleme (Mikro satır)",
    String(fat.irsaliye_guncelleme_sayisi ?? "0"),
  );
  const kb = String(fat.mikro_kabul_zaman || "").trim();
  sat("Mikro kabul zamanı", kb ? gecmisIsoTr(kb) : "Henüz yazılmamış");
  sat(
    "Durum",
    kb ? "Kabul tamamlandı (yerel arşiv)" : "Kabul bekliyor veya süreç tamamlanmadı",
  );
  sat(
    "XML yerelde",
    fat.xml_metin && String(fat.xml_metin).trim()
      ? "Evet"
      : "Hayır veya boş",
  );

  ozEl.appendChild(dl);
}

/**
 * @param {HTMLTableSectionElement | null} tbody
 * @param {unknown[]} kalemler
 */
function arsivKalemTbodyDoldur(tbody, kalemler) {
  if (!tbody) return;
  tbody.replaceChildren();
  const arr = Array.isArray(kalemler) ? kalemler : [];
  if (arr.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 6;
    td.className = "gecmis-detay-bos-huc";
    td.textContent =
      "Bu kayıtta kalem listesi yok. Ana ekrandan «Kalemler» ile XML işlenmiş faturalarda tablo dolabilir; gerekirse ilgili faturayı yeniden açıp kalemleri yükleyin.";
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }
  let si = 0;
  for (const raw of arr) {
    const k = /** @type {ReturnType<typeof ublSatirOku>} */ (raw);
    si++;
    const tr = document.createElement("tr");
    const tdS = document.createElement("td");
    tdS.textContent = k.id || String(si);
    const tdU = document.createElement("td");
    tdU.textContent = k.urun || "—";
    const tdQ = document.createElement("td");
    tdQ.className = "num";
    tdQ.textContent = k.qty || "—";
    const tdBir = document.createElement("td");
    tdBir.textContent = birimEtiket(k.birim);
    const tdBf = document.createElement("td");
    tdBf.className = "num";
    tdBf.textContent = paraBirimGoster(k.bFiyat, k.bPara);
    const tdTut = document.createElement("td");
    tdTut.className = "num";
    tdTut.textContent = paraBirimGoster(k.tutar, k.tutarPara);
    tr.appendChild(tdS);
    tr.appendChild(tdU);
    tr.appendChild(tdQ);
    tr.appendChild(tdBir);
    tr.appendChild(tdBf);
    tr.appendChild(tdTut);
    tbody.appendChild(tr);
  }
}

/**
 * @param {string} guid
 * @returns {Promise<{ fat: Record<string, unknown> | null, hata?: string }>}
 */
async function gecmisArsivFaturaKaydiAl(guid) {
  const g = String(guid || "").trim();
  if (!g || !oturum?.auth?.kullaniciKodu)
    return { fat: null, hata: "Oturum veya GUID eksik." };
  try {
    const u = new URL(
      `/api/gecmis-faturalar/${encodeURIComponent(g)}`,
      apiFetchOrigin(),
    );
    u.searchParams.set("kullaniciKodu", oturum.auth.kullaniciKodu);
    const r = await fetch(u.href);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.basarili || !j.fatura) {
      return {
        fat: null,
        hata:
          typeof j.hata === "string"
            ? j.hata
            : "Arşiv kaydı okunamadı.",
      };
    }
    return { fat: /** @type {Record<string, unknown>} */ (j.fatura) };
  } catch (e) {
    return {
      fat: null,
      hata: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * @param {string} guid
 */
async function gecmisDetayPdfParcasiniYukle(guid) {
  const g = String(guid || "").trim();
  const pdfDurum = document.getElementById("gecmis-detay-pdf-durum");
  const iframe = /** @type {HTMLIFrameElement | null} */ (
    document.getElementById("gecmis-detay-pdf-cerceve")
  );
  if (pdfDurum) {
    pdfDurum.textContent = "PDF indiriliyor…";
    pdfDurum.classList.remove("gecmis-detay-hata");
  }
  if (iframe) {
    iframe.hidden = false;
    iframe.removeAttribute("src");
  }
  try {
    const r = await fetch(pdfApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuid: g,
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
      }),
    });
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("application/pdf")) {
      const blob = await r.blob();
      sonGecmisPdfUrl = URL.createObjectURL(blob);
      if (iframe) iframe.src = sonGecmisPdfUrl;
      if (pdfDurum) {
        pdfDurum.textContent = "";
        pdfDurum.classList.remove("gecmis-detay-hata");
      }
      return;
    }
    let msg = "PDF alınamadı.";
    try {
      const jj = await r.json();
      msg = jj.hata || jj.message || msg;
    } catch {
      /* */
    }
    if (pdfDurum) {
      pdfDurum.textContent = msg;
      pdfDurum.classList.add("gecmis-detay-hata");
    }
    if (iframe) iframe.hidden = true;
  } catch (e) {
    if (pdfDurum) {
      pdfDurum.textContent = String(e?.message || e);
      pdfDurum.classList.add("gecmis-detay-hata");
    }
    if (iframe) iframe.hidden = true;
  }
}

/**
 * @param {string} guid
 * @param {Record<string, unknown>} fat
 */
async function gecmisDetayKalemParcasiniYukle(guid, fat) {
  const g = String(guid || "").trim();
  const tbody = document.getElementById("gecmis-detay-kalem-tbody");
  /** @type {unknown[]} */
  let kalemler = Array.isArray(fat?.kalemler) ? fat.kalemler : [];
  if (kalemler.length === 0 && oturum?.auth) {
    try {
      const r = await fetch(xmlApiUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          uuid: g,
          kullaniciKodu: oturum.auth.kullaniciKodu,
          sifre: oturum.auth.sifre,
          calismaYili: oturum.auth.calismaYili,
          eFaturaTipi: 1,
          eBelgeTipi: 1,
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (j.basarili && typeof j.xml === "string") {
        const parser = new DOMParser();
        const doc = parser.parseFromString(j.xml, "application/xml");
        if (!doc.querySelector("parsererror")) {
          kalemler = tumInvoiceLine(doc.documentElement).map(ublSatirOku);
        }
      }
    } catch {
      /* */
    }
  }
  arsivKalemTbodyDoldur(tbody, kalemler);
}

/**
 * Geçmiş satırından özet + yalnız PDF veya yalnız kalemler (JSON gösterilmez).
 * @param {string} guid
 * @param {"pdf"|"kalemler"} mod
 */
async function gecmisDetayAc(guid, mod) {
  const g = String(guid || "").trim();
  if (!oturum?.auth) {
    alert("Önce giriş yapıp listeyi bu sayfaya aktarın.");
    return;
  }
  if (!gecmisDetayOn) {
    alert("Geçmiş detay paneli bulunamadı. Sayfayı yenileyip tekrar deneyin.");
    return;
  }
  if (!g) {
    alert("Bu kayıtta GUID yok; PDF/kalemler açılamaz.");
    return;
  }

  const oz = document.getElementById("gecmis-detay-ozet");
  const pdfBolum = document.getElementById("gecmis-detay-pdf-bolum");
  const kalemBolum = document.getElementById("gecmis-detay-kalem-bolum");
  const baslikMetin = document.getElementById("gecmis-detay-baslik-metin");

  gecmisDetayPanelSifirla();

  if (baslikMetin)
    baslikMetin.textContent =
      mod === "pdf" ? "Fatura özeti — PDF" : "Fatura özeti — Kalemler";

  if (pdfBolum) pdfBolum.hidden = mod !== "pdf";
  if (kalemBolum) kalemBolum.hidden = mod !== "kalemler";

  gecmisDetayOn.hidden = false;
  if (gecmisModal) {
    gecmisModal.classList.add("gecmis-detay-acik");
    gecmisModal.classList.toggle("gecmis-detay-pdf", mod === "pdf");
    gecmisModal.classList.toggle("gecmis-detay-kalemler", mod === "kalemler");
  }
  try {
    gecmisDetayOn.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch {
    /* */
  }
  if (gecmisDurum) {
    gecmisDurum.textContent =
      mod === "pdf" ? "PDF detayı açılıyor…" : "Kalemler detayı açılıyor…";
    gecmisDurum.classList.remove("cari-modal-durum-uyari");
  }

  const { fat, hata } = await gecmisArsivFaturaKaydiAl(g);
  if (!fat) {
    if (oz) {
      const p = document.createElement("p");
      p.className = "gecmis-detay-hata";
      p.textContent = hata || "Kayıt okunamadı.";
      oz.appendChild(p);
    }
    const pdfDurum = document.getElementById("gecmis-detay-pdf-durum");
    if (pdfDurum && mod === "pdf") pdfDurum.textContent = "";
    if (mod === "kalemler") {
      const tbody = document.getElementById("gecmis-detay-kalem-tbody");
      arsivKalemTbodyDoldur(tbody, []);
    }
    if (gecmisDurum) {
      gecmisDurum.textContent = hata || "Arşiv kaydı okunamadı.";
      gecmisDurum.classList.add("cari-modal-durum-uyari");
    }
    return;
  }

  gecmisDetayOzetDlDoldur(oz, fat);

  if (mod === "pdf") {
    await gecmisDetayPdfParcasiniYukle(g);
  } else {
    await gecmisDetayKalemParcasiniYukle(g, fat);
  }
  if (gecmisDurum) {
    const no = String(fat.e_fatura_id || g).trim() || g;
    gecmisDurum.textContent =
      mod === "pdf"
        ? `PDF gösteriliyor: ${no}`
        : `Kalemler gösteriliyor: ${no}`;
    gecmisDurum.classList.remove("cari-modal-durum-uyari");
  }
}

function gridSecilenKabulGuidleri() {
  /** @type {string[]} */
  const out = [];
  for (const kont of tumFaturaGridKonteynerleri()) {
    for (const art of kont.querySelectorAll("article.fatura-kart")) {
      if (art.hidden || art.dataset.listeDisi === "1") continue;
      const cb = art.querySelector('input[data-ek="kabul-sec"]');
      if (!cb?.checked || cb.disabled) continue;
      const g = String(art.dataset.guid || "").trim();
      if (g && !out.includes(g)) out.push(g);
    }
  }
  return out;
}

function gridGorunurCheckboxlariAyarla(secili) {
  for (const kont of tumFaturaGridKonteynerleri()) {
    for (const art of kont.querySelectorAll("article.fatura-kart")) {
      if (art.hidden || art.dataset.listeDisi === "1") continue;
      const cb = art.querySelector('input[data-ek="kabul-sec"]');
      if (cb && !cb.disabled) cb.checked = !!secili;
    }
  }
}

async function gridSecilenleriMikroKabul() {
  const liste = gridSecilenKabulGuidleri();
  if (!liste.length) {
    alert(
      "Önce ekrandaki fatura kartlarında «Toplu işlemde seç» kutularını işaretleyin.",
    );
    return;
  }
  if (!mikroIslemOnayiAl("secilenleri-kabul", { adet: liste.length })) return;

  await topluFaturaKabulAkisi(liste);
}

/** Görünür gridde henüz Mikro kabulü gönderilmemiş fatura GUID'leri */
function gridOtomatikKabulUygunGuidleri() {
  /** @type {string[]} */
  const out = [];
  for (const kont of tumFaturaGridKonteynerleri()) {
    for (const art of kont.querySelectorAll("article.fatura-kart")) {
      if (art.hidden || art.dataset.listeDisi === "1") continue;
      if (art.dataset.mikroKabulTamam === "1") continue;
      const g = String(art.dataset.guid || "").trim();
      if (!g || out.includes(g)) continue;
      out.push(g);
    }
  }
  return out;
}

/** Liste görünümündeki uygun tüm faturalar için sırayla İrsaliye, ardından tek istekte toplu kabul */
async function gridTumunuOtomatikKabulAkisi() {
  const guids = gridOtomatikKabulUygunGuidleri();
  if (!guids.length) {
    alert(
      "Uygun fatura yok (kabul zaten gönderilmiş veya liste dışı gizli kartlar).",
    );
    return;
  }
  if (!mikroIslemOnayiAl("tumunu-otomatik-kabul", { adet: guids.length })) return;

  await topluFaturaKabulAkisi(guids);
}

/** Görünür listedeki tüm fatura GUID’leri (yazdırma için). */
function gridGorunurYazdirGuidleri() {
  /** @type {string[]} */
  const out = [];
  for (const kont of tumFaturaGridKonteynerleri()) {
    for (const art of kont.querySelectorAll("article.fatura-kart")) {
      if (art.hidden || art.dataset.listeDisi === "1") continue;
      const g = String(art.dataset.guid || "").trim();
      if (g && !out.includes(g)) out.push(g);
    }
  }
  return out;
}

/**
 * @param {string[]} liste
 * @param {string} baslik
 */
/**
 * Faturaların PDF’lerini sunucuda tek PDF’te birleştirip tek diyalogla yazdırır.
 * (Eskiden her fatura için ayrı PDF isteği + ayrı yazdırma penceresi açılıyordu.)
 * @param {string[]} guidListe
 * @returns {Promise<{ basarili: boolean, yazdirilan: number, hatalar: { guid: string, hata: string }[] }>}
 */
async function faturalariTekPdfYazdir(guidListe) {
  const liste = (Array.isArray(guidListe) ? guidListe : []).map((g) => String(g || "").trim()).filter(Boolean);
  const yazBtns = [gridSecilenleriYazdirBtn, gridTumunuYazdirBtn].filter(Boolean);
  const btnOnceki = yazBtns.map((btn) => ({ btn, onceki: String(btn.textContent || "").trim() }));
  for (const { btn } of btnOnceki) {
    btn.disabled = true;
    btn.textContent = `PDF hazırlanıyor (${liste.length})…`;
  }
  try {
    const r = await fetch(`${apiBaseUrl()}/api/fatura-pdf-toplu`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuids: liste,
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
      }),
    });
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (!ct.includes("application/pdf")) {
      const j = await r.json().catch(() => ({}));
      const hatalar = Array.isArray(j?.hatalar)
        ? j.hatalar.map((h) => ({ guid: String(h.uuid || ""), hata: String(h.hata || "") }))
        : [];
      return {
        basarili: false,
        yazdirilan: 0,
        hatalar: hatalar.length ? hatalar : [{ guid: "", hata: String(j?.hata || "Birleşik PDF alınamadı.") }],
      };
    }
    /** @type {{ guid: string, hata: string }[]} */
    let hatalar = [];
    try {
      hatalar = JSON.parse(decodeURIComponent(r.headers.get("X-Pdf-Hatalari") || "%5B%5D")).map(
        (h) => ({ guid: String(h.uuid || ""), hata: String(h.hata || "") }),
      );
    } catch {
      /* başlık okunamazsa hata listesi boş */
    }
    const eklenen = Number(r.headers.get("X-Pdf-Eklenen")) || liste.length - hatalar.length;
    for (const { btn } of btnOnceki) btn.textContent = "Yazdırılıyor…";
    const yaz = await faturaPdfBlobYazdir(await r.blob());
    if (!yaz.basarili) {
      return { basarili: false, yazdirilan: 0, hatalar: [{ guid: "", hata: String(yaz.hata || "Yazdırma başarısız.") }, ...hatalar] };
    }
    return { basarili: hatalar.length === 0, yazdirilan: eklenen, hatalar };
  } catch (e) {
    return { basarili: false, yazdirilan: 0, hatalar: [{ guid: "", hata: String(e?.message || e) }] };
  } finally {
    for (const { btn, onceki } of btnOnceki) {
      btn.textContent = onceki;
      btn.disabled = !oturum?.auth;
    }
  }
}

async function gridFaturalariYazdirAkisi(liste, baslik) {
  if (!liste.length) return;
  if (!oturum?.auth) {
    alert("Oturum bilgisi yok. Giriş sayfasından tekrar deneyin.");
    return;
  }
  if (
    !confirm(
      `${baslik}\n\n${liste.length} fatura tek PDF’te birleştirilip tek yazdırma penceresiyle yazdırılacak.`,
    )
  ) {
    return;
  }
  const son = await faturalariTekPdfYazdir(topluKabulSirasinaGoreDiz(liste));
  if (son.hatalar.length === 0) {
    alert(`${son.yazdirilan} fatura yazdırma diyaloguna gönderildi.`);
    return;
  }
  const ornek = son.hatalar
    .slice(0, 8)
    .map((h) => {
      const card = kartGuidIleBul(h.guid);
      const no = h.guid ? String(card?.dataset?.efaturaId || h.guid.slice(0, 8)).trim() : "Genel";
      return `• ${no}: ${h.hata}`;
    })
    .join("\n");
  alert(
    `${son.yazdirilan}/${liste.length} yazdırıldı.\n${son.hatalar.length} hata:\n\n${ornek}${
      son.hatalar.length > 8 ? "\n…" : ""
    }`,
  );
}

async function gridSecilenleriYazdir() {
  const liste = gridSecilenKabulGuidleri();
  if (!liste.length) {
    alert(
      "Önce ekrandaki fatura kartlarında «Toplu işlemde seç» kutularını işaretleyin.",
    );
    return;
  }
  await gridFaturalariYazdirAkisi(liste, "Seçilenlerin faturasını yazdır");
}

async function gridTumunuYazdir() {
  const liste = gridGorunurYazdirGuidleri();
  if (!liste.length) {
    alert("Yazdırılacak görünür fatura yok.");
    return;
  }
  await gridFaturalariYazdirAkisi(liste, "Tümünün faturasını yazdır");
}

/**
 * Üst çubukta kabul bekleyen yerel arşiv kaydı sayısını günceller (`GET ...?ozet=1`).
 */
async function arsivKabulOzetYenile() {
  const el = gecmisKabulBekleyenRoz;
  const kk = oturum?.auth?.kullaniciKodu;
  if (!el || !kk) {
    if (el) {
      el.hidden = true;
      el.textContent = "";
    }
    return;
  }
  try {
    const u = new URL("/api/gecmis-faturalar", apiFetchOrigin());
    u.searchParams.set("kullaniciKodu", kk);
    u.searchParams.set("ozet", "1");
    const r = await fetch(u.href);
    const j = await r.json().catch(() => ({}));
    const raw = j?.ozet?.bekleyen;
    const num = typeof raw === "number" ? raw : Number(raw);
    if (!j.basarili || !Number.isFinite(num) || num <= 0) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.textContent = num > 99 ? "99+" : String(num);
    el.hidden = false;
  } catch {
    el.hidden = true;
    el.textContent = "";
  }
}

function gecmisModalKapat() {
  if (gecmisModal) gecmisModal.hidden = true;
  if (gecmisDetayOn) {
    gecmisDetayOn.hidden = true;
    gecmisDetayPanelSifirla();
  }
}

function gecmisModalAc() {
  window.location.href = "./gecmis-faturalar.html";
}

async function gecmisListeYukle() {
  if (!gecmisTbody || !oturum?.auth?.kullaniciKodu) return;
  if (gecmisDurum) {
    gecmisDurum.textContent = "Yükleniyor…";
    gecmisDurum.classList.remove("cari-modal-durum-uyari");
  }
  gecmisTbody.replaceChildren();
  try {
    const u = new URL("/api/gecmis-faturalar", apiFetchOrigin());
    u.searchParams.set("kullaniciKodu", oturum.auth.kullaniciKodu);
    u.searchParams.set("limit", "200");
    u.searchParams.set("offset", "0");
    const filtre = String(gecmisFiltreKabul?.value ?? "kabul").trim();
    if (filtre === "kabul") u.searchParams.set("kabulEdilen", "1");
    else if (filtre === "bekliyor") u.searchParams.set("kabulEdilen", "0");
    const r = await fetch(u.href);
    const j = await r.json().catch(() => ({}));
    if (!j.basarili || !Array.isArray(j.faturalar)) {
      if (gecmisDurum) {
        gecmisDurum.textContent =
          typeof j.hata === "string" ? j.hata : "Liste alınamadı.";
        gecmisDurum.classList.add("cari-modal-durum-uyari");
      }
      void arsivKabulOzetYenile();
      return;
    }
    if (gecmisDurum) {
      const mf =
        filtre === "kabul"
          ? "Yalnızca Mikro kabulü tamamlananlar."
          : filtre === "bekliyor"
            ? "Yerel arşivde işlenmiş; Mikro kabul zamanı henüz yazılmamış kayıtlar."
            : "Tüm yerelde işlenen kayıtlar (XML/kalem arşivi).";
      gecmisDurum.textContent = `${j.faturalar.length} kayıt. ${mf}`;
      gecmisDurum.classList.remove("cari-modal-durum-uyari");
    }
    for (const row of j.faturalar) {
      const tr = document.createElement("tr");
      const kb = String(row.mikro_kabul_zaman || "").trim();

      const tdNo = document.createElement("td");
      tdNo.textContent = row.e_fatura_id || "—";

      const tdTarih = document.createElement("td");
      tdTarih.textContent = row.issue_date_iso || "—";

      const tdSube = document.createElement("td");
      tdSube.textContent = row.sube_adi || "—";

      const tdKal = document.createElement("td");
      tdKal.textContent = String(row.kalem_sayisi ?? "0");

      const tdIr = document.createElement("td");
      tdIr.textContent = String(row.irsaliye_guncelleme_sayisi ?? "0");

      const tdDurum = document.createElement("td");
      tdDurum.textContent = kb ? "Kabul" : "Bekliyor";

      const tdXml = document.createElement("td");
      tdXml.textContent =
        row.xml_kayitli === 1 ||
          row.xml_kayitli === true ||
          row.xml_kayitli === "1"
          ? "Kayıtlı"
          : "—";

      const tdKb = document.createElement("td");
      tdKb.textContent = kb ? gecmisIsoTr(kb) : "—";

      const tdPdf = document.createElement("td");
      const btnPdf = document.createElement("button");
      btnPdf.type = "button";
      btnPdf.className = "btn-cari-modal-ikincil";
      btnPdf.textContent = "PDF";
      btnPdf.title = "Özet bilgi ve e-Fatura PDF önizleme.";
      btnPdf.addEventListener("click", () =>
        void gecmisDetayAc(String(row.guid || ""), "pdf"),
      );
      tdPdf.appendChild(btnPdf);

      const tdKalemBtn = document.createElement("td");
      const btnKal = document.createElement("button");
      btnKal.type = "button";
      btnKal.className = "btn-cari-modal-ikincil";
      btnKal.textContent = "Kalemler";
      btnKal.title = "Özet bilgi ve fatura kalemleri tablosu.";
      btnKal.addEventListener("click", () =>
        void gecmisDetayAc(String(row.guid || ""), "kalemler"),
      );
      tdKalemBtn.appendChild(btnKal);

      tr.appendChild(tdNo);
      tr.appendChild(tdTarih);
      tr.appendChild(tdSube);
      tr.appendChild(tdKal);
      tr.appendChild(tdIr);
      tr.appendChild(tdDurum);
      tr.appendChild(tdXml);
      tr.appendChild(tdKb);
      tr.appendChild(tdPdf);
      tr.appendChild(tdKalemBtn);
      gecmisTbody.appendChild(tr);
    }
    void arsivKabulOzetYenile();
  } catch (e) {
    if (gecmisDurum) {
      gecmisDurum.textContent =
        e instanceof Error ? e.message : String(e);
      gecmisDurum.classList.add("cari-modal-durum-uyari");
    }
    void arsivKabulOzetYenile();
  }
}

async function listeyiTarihleYenile() {
  if (!oturum?.auth) {
    alert("Oturum yok. Giriş sayfasından tekrar deneyin.");
    return;
  }
  if (!tarihFormunuDogrula()) return;
  const btn = listeYenileBtn;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = "Yükleniyor…";
  }
  try {
    const r = await fetch(yoreListeApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
        ilkTarih: tarihIlk.value,
        sonTarih: tarihSon.value,
        filtreCariUnvan: String(oturum.filtreCariUnvan || "").trim(),
      }),
    });
    const j = await r.json();
    if (!j.basarili) {
      alert(j.hata || "Liste güncellenemedi.");
      return;
    }
    const apiFat = j.yoreFaturalari || [];
    const yeni = {
      v: 2,
      markaId: String(oturum.markaId || "").trim() || undefined,
      filtreCariUnvan: j.filtreCariUnvan ?? oturum.filtreCariUnvan,
      tarihAraligi: j.tarihAraligi ?? {
        ilk: tarihIlk.value,
        son: tarihSon.value,
      },
      yoreAdet: apiFat.length,
      auth: oturum.auth,
      kalemler: apiFat.map((x) => ({
        guid: x.guid ?? "",
        faturaTipi: x.faturaTipi ?? "",
        eFaturaID: x.eFaturaID ?? "",
        cariUnvan: x.cariUnvan ?? "",
      })),
    };
    try {
      sessionStorage.removeItem(YORE_XML_OZET_SESSION_KEY);
    } catch {
      /* ignore */
    }
    sessionStorage.setItem(YORE_SESSION_KEY, JSON.stringify(yeni));
    listeyiEkranaUygula(yeni);
  } catch (e) {
    alert(
      e instanceof TypeError && String(e.message).includes("fetch")
        ? "Sunucuya ulaşılamadı. Sayfayı uygulama adresinden açtığınızdan emin olun."
        : String(e.message || e),
    );
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = LISTE_YENILE_BTN_HTML;
    }
  }
}

function listeyiEkranaUygula(data) {
  aktifAnaliz = null;
  analizDurumRotasyonuDurdur();
  const kalemler = data.kalemler || [];
  oturum = { ...data, kalemler, yoreAdet: kalemler.length };
  if (heroUnvan) {
    heroUnvan.textContent =
      data.filtreCariUnvan ||
      "Yöre Süt Ürünleri Gıda ve İnşaat Pazarlama Sanayi Ticaret A.Ş.";
  }
  try {
    document.title = arifogluModuMu()
      ? "Arifoğlu faturaları — İvmegida"
      : "Yöre Süt faturaları — İvmegida";
  } catch {
    /* ignore */
  }
  if (metaFiltre) metaFiltre.textContent = data.filtreCariUnvan || "—";
  const ar = data.tarihAraligi || {};
  if (tarihIlk && ar.ilk) tarihIlk.value = ar.ilk;
  if (tarihSon && ar.son) tarihSon.value = ar.son;
  tarihKontrolleriniAktif(true);

  filtrePanelGoster(true);
  emptyState.hidden = kalemler.length > 0;
  grid.hidden = kalemler.length === 0;
  grid.replaceChildren();
  if (gridCokluIrsaliye) gridCokluIrsaliye.replaceChildren();
  if (gridCokluIrsaliyeWrap) gridCokluIrsaliyeWrap.hidden = true;
  if (gridIrsaliyesiz) gridIrsaliyesiz.replaceChildren();
  if (gridIrsaliyesizWrap) gridIrsaliyesizWrap.hidden = true;

  if (kalemler.length === 0) {
    const bilgi = String(data.listeBilgiMesaji || "").trim();
    emptyMsg.textContent = bilgi
      ? `Fatura yok: ${bilgi}`
      : "Bu tarih aralığında bu tedarikçiye ait fatura bulunamadı.";
    analizPaneliGizle();
  } else {
    emptyMsg.textContent = "";
  }

  for (const k of kalemler) grid.appendChild(kartOlustur(k));
  kartlariKabulSirasinaGoreGoster();
  yenileFaturaListeGorunurluk();
  subeSecenekleriniDoldur();
  filtreleriTemizle();
  void kartlaraXmlOzetleriBas(data.auth, kalemler);
  cariListeButonunuAyarla();
  if (data.auth?.kullaniciKodu) {
    void stokGunlukSenkronVeTamponYukle(data.auth);
  }
}

function yukle() {
  oturum = null;
  let raw;
  try {
    raw = sessionStorage.getItem(YORE_SESSION_KEY);
  } catch {
    raw = null;
  }

  if (!raw) {
    let authVar = false;
    try {
      const a = sessionStorage.getItem("ivmegida_auth");
      authVar = !!(a && JSON.parse(a)?.auth?.kullaniciKodu);
    } catch {
      authVar = false;
    }
    if (authVar) {
      // Giriş var, fatura oturumu yok → son markanın fatura sayfasına doğrudan dön.
      const u = new URL("markalar.html", window.location.href);
      u.searchParams.set("otomatik", "1");
      window.location.assign(u.href);
      return;
    }
    // Oturum (giriş) bitmiş → giriş sayfasına; giriş sonrası doğrudan fatura sayfasına dönülür.
    window.location.assign(new URL("index.html", window.location.href).href);
    return;
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    stokListeOzetiTamponunuSifirla();
    sessionStorage.removeItem(YORE_SESSION_KEY);
    grid.hidden = true;
    emptyState.hidden = false;
    analizPaneliGizle();
    filtrePanelGoster(false);
    tarihKontrolleriniAktif(false);
    emptyMsg.textContent =
      "Oturum verisi okunamadı. Lütfen yeniden giriş yapın.";
    sayacMetniAyarla(0, 0);
    if (metaFiltre) metaFiltre.textContent = "—";
    cariListeButonunuAyarla();
    return;
  }

  oturum = data;
  if (!data.auth || data.v < 2) {
    stokListeOzetiTamponunuSifirla();
    grid.replaceChildren();
    grid.hidden = true;
    emptyState.hidden = false;
    analizPaneliGizle();
    filtrePanelGoster(false);
    tarihKontrolleriniAktif(false);
    emptyMsg.textContent =
      "Bu oturum güncel değil. Lütfen giriş yaparak yenileyin.";
    sayacMetniAyarla(0, 0);
    if (metaFiltre) metaFiltre.textContent = data.filtreCariUnvan || "—";
    if (heroUnvan) {
      heroUnvan.textContent =
        data.filtreCariUnvan ||
        "Yöre Süt Ürünleri Gıda ve İnşaat Pazarlama Sanayi Ticaret A.Ş.";
    }
    cariListeButonunuAyarla();
    return;
  }

  listeyiEkranaUygula(data);
}

/** Konsol: ivmegidaStokListeIndexSayfaModu — stok tamponu Index’i her zaman 0,1,2… sırayla kullanır (bayrak artık tamponu etkilemez; geriye uyumluluk). */
try {
  globalThis.ivmegidaStokListeIndexSayfaModu = (aktif) => {
    try {
      if (aktif) localStorage.setItem(STOK_LISTESI_INDEX_LS_ANAHTAR, "1");
      else localStorage.removeItem(STOK_LISTESI_INDEX_LS_ANAHTAR);
      stokListeOzetiTamponunuSifirla();
    } catch (_) { }
    return stokListesiIndexSayfaModuMu();
  };
} catch (_) { }

/** Konsol: ivmegidaStokSnapshotSifirla() — İvme için saklanan önceki/şimdiki stok tamponu karşılaştırmasını temizler */
try {
  globalThis.ivmegidaStokSnapshotSifirla = () => {
    try {
      localStorage.removeItem(STOK_SNAPSHOT_LS_ANAHTAR);
    } catch (_) { }
    return true;
  };
} catch (_) { }

grid.addEventListener("click", gridTikla);
if (gridCokluIrsaliye)
  gridCokluIrsaliye.addEventListener("click", gridTikla);
if (gridIrsaliyesiz) gridIrsaliyesiz.addEventListener("click", gridTikla);

pdfKapat.addEventListener("click", pdfModalKapat);
pdfBackdrop.addEventListener("click", pdfModalKapat);

xmlKapat.addEventListener("click", xmlModalKapat);
xmlBackdrop.addEventListener("click", xmlModalKapat);

if (kabulOzetKapat)
  kabulOzetKapat.addEventListener("click", () => kabulOzetiModalKapat());
if (kabulOzetBackdrop)
  kabulOzetBackdrop.addEventListener("click", () => kabulOzetiModalKapat());
if (kabulOzetRaporIndirBtn)
  kabulOzetRaporIndirBtn.addEventListener("click", () =>
    void kabulOzetRaporunuIndir(),
  );

if (stokListeAcBtn) stokListeAcBtn.addEventListener("click", () => stokModalAc());
if (stokKapat) stokKapat.addEventListener("click", stokModalKapat);
if (stokBackdrop) stokBackdrop.addEventListener("click", stokModalKapat);

if (stokKaydetOnayKapat)
  stokKaydetOnayKapat.addEventListener("click", () =>
    stokKaydetOnayModalIptal("Stok kartı kaydı iptal edildi."),
  );
if (stokKaydetOnayBackdrop)
  stokKaydetOnayBackdrop.addEventListener("click", () =>
    stokKaydetOnayModalIptal("Stok kartı kaydı iptal edildi."),
  );
if (stokKaydetOnayIptal)
  stokKaydetOnayIptal.addEventListener("click", () =>
    stokKaydetOnayModalIptal("Stok kartı kaydı iptal edildi."),
  );
if (stokKaydetOnayOnayla)
  stokKaydetOnayOnayla.addEventListener("click", () =>
    stokKaydetOnayModalOnaylaTikla(),
  );

if (irsaliyeKaydetOnayKapat)
  irsaliyeKaydetOnayKapat.addEventListener("click", () =>
    irsaliyeKaydetOnayModalIptal("İrsaliye kaydı iptal edildi."),
  );
if (irsaliyeKaydetOnayBackdrop)
  irsaliyeKaydetOnayBackdrop.addEventListener("click", () =>
    irsaliyeKaydetOnayModalIptal("İrsaliye kaydı iptal edildi."),
  );
if (irsaliyeKaydetOnayIptal)
  irsaliyeKaydetOnayIptal.addEventListener("click", () =>
    irsaliyeKaydetOnayModalIptal("İrsaliye kaydı iptal edildi."),
  );
if (irsaliyeKaydetOnayOnayla)
  irsaliyeKaydetOnayOnayla.addEventListener("click", () =>
    irsaliyeKaydetOnayModalOnaylaTikla(),
  );

if (stokYenile)
  stokYenile.addEventListener("click", () => void stokModalTamponuYukle(true));
if (stokArama) {
  stokArama.addEventListener("input", () => {
    if (stokModalAramaZamanlayici) clearTimeout(stokModalAramaZamanlayici);
    stokModalAramaZamanlayici = setTimeout(() => {
      stokModalAramaZamanlayici = null;
      stokModalTablosunuCiz();
    }, 180);
  });
}
if (gecmisFaturalarAcBtn)
  gecmisFaturalarAcBtn.addEventListener("click", (e) => {
    if (gecmisFaturalarAcBtn.getAttribute("aria-disabled") === "true") {
      e.preventDefault();
      alert("Önce giriş yapıp listeyi bu sayfaya aktarın.");
    }
  });
if (gridGorunurleriSecBtn)
  gridGorunurleriSecBtn.addEventListener("click", () =>
    gridGorunurCheckboxlariAyarla(true),
  );
if (gridSecimTemizleBtn)
  gridSecimTemizleBtn.addEventListener("click", () =>
    gridGorunurCheckboxlariAyarla(false),
  );
if (gridTumunuIsaretleBtn)
  gridTumunuIsaretleBtn.addEventListener("click", () =>
    gridGorunurCheckboxlariAyarla(true),
  );
if (gridSecilenleriKabulBtn)
  gridSecilenleriKabulBtn.addEventListener("click", () =>
    void gridSecilenleriMikroKabul(),
  );
if (gridTumunuOtomatikKabulBtn)
  gridTumunuOtomatikKabulBtn.addEventListener("click", () =>
    void gridTumunuOtomatikKabulAkisi(),
  );
if (gridSecilenleriYazdirBtn)
  gridSecilenleriYazdirBtn.addEventListener("click", () =>
    void gridSecilenleriYazdir(),
  );
if (gridTumunuYazdirBtn)
  gridTumunuYazdirBtn.addEventListener("click", () => void gridTumunuYazdir());
if (gridJumpBaglamaYenidenBtn)
  gridJumpBaglamaYenidenBtn.addEventListener("click", () =>
    jumpBaglamaYenidenModalAc(),
  );
if (jumpBaglamaYenidenKapat)
  jumpBaglamaYenidenKapat.addEventListener("click", () =>
    jumpBaglamaYenidenModalKapat(),
  );
if (jumpBaglamaYenidenIptal)
  jumpBaglamaYenidenIptal.addEventListener("click", () =>
    jumpBaglamaYenidenModalKapat(),
  );
if (jumpBaglamaYenidenBackdrop)
  jumpBaglamaYenidenBackdrop.addEventListener("click", () =>
    jumpBaglamaYenidenModalKapat(),
  );
if (jumpBaglamaYenidenOnayla)
  jumpBaglamaYenidenOnayla.addEventListener("click", () =>
    void jumpBaglamaYenidenBaslat(),
  );
if (cariKapat) cariKapat.addEventListener("click", cariModalKapat);
if (cariBackdrop) cariBackdrop.addEventListener("click", cariModalKapat);
if (cariYenile)
  cariYenile.addEventListener("click", () => void cariListeYukle(false));
if (cariDahaFazla)
  cariDahaFazla.addEventListener("click", () => void cariListeYukle(true));
if (cariArama) {
  cariArama.addEventListener("input", () => {
    if (cariAramaZamanlayici) clearTimeout(cariAramaZamanlayici);
    cariAramaZamanlayici = setTimeout(() => {
      cariAramaZamanlayici = null;
      cariListeTablosunuCiz();
    }, 180);
  });
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (kabulOzetModal && !kabulOzetModal.hidden) kabulOzetiModalKapat();
  else if (gecmisModal && !gecmisModal.hidden) gecmisModalKapat();
  else if (stokModal && !stokModal.hidden) stokModalKapat();
  else if (cariModal && !cariModal.hidden) cariModalKapat();
  else if (!xmlModal.hidden) xmlModalKapat();
  else if (!pdfModal.hidden) pdfModalKapat();
  else if (asistanPanel && !asistanPanel.hidden) asistanPanelKapat();
});

if (filtreArama) {
  filtreArama.addEventListener("input", () => {
    if (filtreAramaZamanlayici) clearTimeout(filtreAramaZamanlayici);
    filtreAramaZamanlayici = setTimeout(() => {
      filtreAramaZamanlayici = null;
      faturaFiltreUygula();
    }, 220);
  });
}
if (filtreSube) filtreSube.addEventListener("change", faturaFiltreUygula);
if (filtreTemizle) filtreTemizle.addEventListener("click", filtreleriTemizle);
if (listeYenileBtn)
  listeYenileBtn.addEventListener("click", () => void listeyiTarihleYenile());

if (asistanFab) asistanFab.addEventListener("click", () => asistanFabToggle());
if (asistanKapat) asistanKapat.addEventListener("click", () => asistanPanelKapat());
if (asistanForm) asistanForm.addEventListener("submit", (e) => void asistanFormGonder(e));
if (gecmisBackdrop)
  gecmisBackdrop.addEventListener("click", () => gecmisModalKapat());
if (gecmisKapat)
  gecmisKapat.addEventListener("click", () => gecmisModalKapat());
if (gecmisYenile)
  gecmisYenile.addEventListener("click", () => void gecmisListeYukle());
if (gecmisFiltreKabul)
  gecmisFiltreKabul.addEventListener("change", () => void gecmisListeYukle());
if (gecmisDetayKapat)
  gecmisDetayKapat.addEventListener("click", () => {
    if (gecmisDetayOn) {
      gecmisDetayOn.hidden = true;
      gecmisDetayPanelSifirla();
    }
  });
if (asistanGirdi) {
  asistanGirdi.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (asistanGonder?.disabled) return;
    asistanForm?.requestSubmit();
  });
}

void yoreMikroAyarSunucudanYukle().finally(() => yukle());
