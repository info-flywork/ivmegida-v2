/** Şube adı → mağaza / depo no (Mikro) */
export const SUBE_MAGAZA_NO = Object.freeze({
  "uğur mumcu": 1,
  "soğanlık 2": 3,
  "maltepe 1": 5,
  "sancaktepe": 6,
  "yakacık": 7,
  "maltepe 3": 11,
  "esentepe": 13,
});

/** Not metnindeki şube kısaltması → şube adı (normalize anahtar). */
export const NOT_SUBE_DESENLERI = [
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

/** @param {string} s */
export function subeNotNormalize(s) {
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

/**
 * @param {string} metin
 * @returns {{ subeAdi: string, eslesen: string, magazaNo: number | null }}
 */
export function notMetnindenSubeCoz(metin) {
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
 * UBL XML içindeki tüm `cbc:Note` metinlerini döner.
 * @param {string} xmlHam
 * @returns {string[]}
 */
export function ublNotlariXmlDen(xmlHam) {
  const xml = String(xmlHam || "");
  if (!xml) return [];
  const out = [];
  const re = /<(?:[\w-]+:)?Note[^>]*>([^<]*)<\/(?:[\w-]+:)?Note>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const t = String(m[1] ?? "").trim();
    if (t) out.push(t);
  }
  return out;
}

/**
 * E-irsaliye Not alanından şube çözer (üst Not: «Yakacık ŞUBESİ» vb.).
 * @param {string} xmlHam
 * @returns {{ subeAdi: string, magazaNo: number | null, notHam: string, eslesen: string, kaynak: "not"|"" }}
 */
export function irsaliyeSubeXmlDen(xmlHam) {
  const notlar = ublNotlariXmlDen(xmlHam);
  /** Birim satır notlarını atla; şube genelde üst Not'ta. */
  const adaylar = notlar.filter(
    (n) =>
      !/^birim\d/i.test(n) &&
      !/^birim\d_miktar/i.test(n) &&
      !/^#/.test(n),
  );
  for (const not of adaylar) {
    const coz = notMetnindenSubeCoz(not);
    if (coz.subeAdi) {
      return {
        subeAdi: coz.subeAdi,
        magazaNo: coz.magazaNo,
        notHam: not,
        eslesen: coz.eslesen,
        kaynak: "not",
      };
    }
    if (/sube|şube/i.test(not)) {
      return {
        subeAdi: "",
        magazaNo: null,
        notHam: not,
        eslesen: "",
        kaynak: "not",
      };
    }
  }
  const ilk = adaylar[0] || notlar[0] || "";
  return {
    subeAdi: "",
    magazaNo: null,
    notHam: ilk,
    eslesen: "",
    kaynak: ilk ? "not" : "",
  };
}

/** Mikro «Kayıt seçimi» proje KODU — şube adı → KODU sütunu (1. ekran). */
export const SUBE_PROJE_KODU = Object.freeze(
  /** @type {Record<string, string>} */ ({
    "uğur mumcu": "MERKEZ",
    "soğanlık 1": "SOGANLIK1",
    "soğanlık 2": "SOGANLIK2",
    "soğanlık 3": "SOGANLIK3",
    "maltepe 1": "MALTEPE",
    "maltepe 3": "MALTEPE*3*",
    "sancaktepe": "SANCAKTEPE",
    "yakacık": "YAKACIK",
    "esentepe": "ESENTEPE",
  }),
);

/** Mikro «Kayıt seçimi» sorumluluk merkezi KODU — şube adı → KODU sütunu (2. ekran). */
export const SUBE_SRMM_KODU = Object.freeze(
  /** @type {Record<string, string>} */ ({
    "uğur mumcu": "MERKEZ",
    "soğanlık 1": "SOGANLIK1",
    "soğanlık 2": "SOGANLIK2",
    "soğanlık 3": "SOGANLIK3",
    "maltepe 1": "MALTEPE",
    "maltepe 3": "MALTEPE *3*",
    "sancaktepe": "SANCAKTEPE",
    "yakacık": "YAKACIK",
    "esentepe": "ESENTEPE",
  }),
);

/**
 * @param {Record<string, string>} subeKodMap
 * @returns {Record<string, string>}
 */
function magazaNoKodHaritasi(subeKodMap) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [subeAdi, magazaNo] of Object.entries(SUBE_MAGAZA_NO)) {
    const kod = subeKodMap[subeAdi];
    if (kod) out[String(magazaNo)] = kod;
  }
  return Object.freeze(out);
}

/** Mağaza / depo no → Mikro proje KODU. */
export const MAGAZA_PROJE_KODU = magazaNoKodHaritasi(SUBE_PROJE_KODU);

/** Mağaza / depo no → Mikro sorumluluk merkezi KODU. */
export const MAGAZA_SRMM_KODU = magazaNoKodHaritasi(SUBE_SRMM_KODU);

/**
 * @param {string} subeAdi
 * @param {Record<string, string>} harita
 */
function subeAdindanKodCoz(subeAdi, harita) {
  const ham = String(subeAdi ?? "").trim();
  if (!ham) return "";
  const dogrudan = harita[ham.toLocaleLowerCase("tr-TR")];
  if (dogrudan) return dogrudan;
  const coz = notMetnindenSubeCoz(ham);
  if (coz.subeAdi) {
    return harita[coz.subeAdi] ?? "";
  }
  return "";
}

/** @param {string} subeAdi */
export function subeAdindanProjeKodu(subeAdi) {
  return subeAdindanKodCoz(subeAdi, SUBE_PROJE_KODU);
}

/** @param {string} subeAdi */
export function subeAdindanSrmmKodu(subeAdi) {
  return subeAdindanKodCoz(subeAdi, SUBE_SRMM_KODU);
}

/**
 * @param {{ projeKodu?: string, subeAdi?: string, magazaNo?: number | string, depoNo?: number | string }} opts
 */
export function projeKoduCoz(opts = {}) {
  const acik = String(opts.projeKodu ?? "").trim();
  if (acik) return acik;
  const sube = subeAdindanProjeKodu(String(opts.subeAdi ?? ""));
  if (sube) return sube;
  return magazaProjeKodu(opts.magazaNo ?? opts.depoNo);
}

/**
 * @param {{ sorumlulukKodu?: string, subeAdi?: string, magazaNo?: number | string, depoNo?: number | string }} opts
 */
export function srmmKoduCoz(opts = {}) {
  const acik = String(opts.sorumlulukKodu ?? "").trim();
  if (acik) return acik;
  const sube = subeAdindanSrmmKodu(String(opts.subeAdi ?? ""));
  if (sube) return sube;
  return magazaSrmmKodu(opts.magazaNo ?? opts.depoNo);
}

/**
 * @param {string} envAdi
 * @returns {Record<string, string>}
 */
function envMagazaJsonHaritasi(envAdi) {
  const ham = String(process.env[envAdi] ?? "").trim();
  if (!ham) return {};
  try {
    const o = JSON.parse(ham);
    if (!o || typeof o !== "object" || Array.isArray(o)) return {};
    /** @type {Record<string, string>} */
    const out = {};
    for (const [k, v] of Object.entries(o)) {
      const key = String(k).trim();
      const val = String(v ?? "").trim();
      if (key && val) out[key] = val;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * @param {number | string | null | undefined} magazaNo
 * @returns {string}
 */
export function magazaProjeKodu(magazaNo) {
  const k = String(magazaNo ?? "").trim();
  if (!k) return "";
  const env = envMagazaJsonHaritasi("ALIM_SATIM_PROJE_BY_MAGAZA_JSON");
  return env[k] ?? MAGAZA_PROJE_KODU[k] ?? k;
}

/**
 * @param {number | string | null | undefined} magazaNo
 * @returns {string}
 */
export function magazaSrmmKodu(magazaNo) {
  const k = String(magazaNo ?? "").trim();
  if (!k) return "";
  const env = envMagazaJsonHaritasi("ALIM_SATIM_SRMM_BY_MAGAZA_JSON");
  return env[k] ?? MAGAZA_SRMM_KODU[k] ?? "";
}

/**
 * E-irsaliye / fatura no başındaki harf serisi (ARI2026000007543 → ARI).
 * @param {string} irsaliyeNo
 */
export function irsaliyeSeriHarfiCikar(irsaliyeNo) {
  const t = String(irsaliyeNo ?? "")
    .trim()
    .toLocaleUpperCase("tr-TR");
  const m = /^([A-Z]+)/.exec(t);
  return m ? m[1] : "";
}
