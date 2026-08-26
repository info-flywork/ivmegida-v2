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
