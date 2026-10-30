/**
 * Arifoğlu iş kuralları (dokümandaki 012210 / 360025 / 062205 adımları).
 * Saf fonksiyonlar — Mikro’ya istek atmaz; irsaliye/fatura gövdesi hazırlamak için kullanılır.
 *
 * - Arifoğlu stok kodu → Mikro stok kodu (001 → 0087, 005 → …143, 006 → …136)
 * - 005 / 006 litre ile fiyatlanır, bizde şişe (adet): miktar ÷ çarpan, birim fiyat × çarpan
 * - E-irsaliyede fiyat 0 TL gelir; litre fiyatı en güncel Arifoğlu faturasından alınır
 * - Evrak no: ARI2026000006215 → seri ARI, sıra 6215
 * - Faturada tüm satırlarda KDV %1
 */

/** Arifoğlu VKN (e-irsaliye / e-fatura göndericisi). */
export const ARIFOGLU_VKN = "0790278023";

/** Faturada tüm satırlar için KDV oranı (%). */
export const ARIFOGLU_KDV_YUZDE = 1;

/**
 * Arifoğlu stok kodu → Mikro stok kodu ve şişe çarpanı (litre / adet).
 * @type {Readonly<Record<string, { mikroKod: string, carpan: number, aciklama: string }>>}
 */
export const ARIFOGLU_KOD_ESLEME = Object.freeze({
  "001": { mikroKod: "0087", carpan: 1, aciklama: "Çiğ inek sütü (litre)" },
  "005": { mikroKod: "8697911386143", carpan: 5, aciklama: "Çiğ inek sütü 5 LT şişe" },
  "006": { mikroKod: "8697911386136", carpan: 3, aciklama: "Çiğ inek sütü 3 LT şişe" },
});

/** @param {number} x */
function kurus(x) {
  return Math.round(Number((x * 100).toFixed(8))) / 100;
}

/** @param {unknown} v */
function sayi(v) {
  const n = Number(String(v ?? "").trim().replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
}

/** @param {unknown} kod */
export function arifogluKodNormalize(kod) {
  const t = String(kod ?? "").trim();
  if (/^\d{1,3}$/.test(t)) return t.padStart(3, "0");
  return t;
}

/**
 * Arifoğlu satırını (litre) Mikro satırına (litre / adet) çevirir.
 * Tutar her zaman litre × litre fiyatı üzerinden hesaplanır (kuruş kaybı olmasın diye
 * yuvarlanmış adet fiyatı × adet kullanılmaz).
 * @param {{ kod: unknown, litre: unknown, litreFiyat: unknown }} satir
 * @returns {{ ok: true, mikroKod: string, arifogluKod: string, carpan: number, miktar: number, birim: "LİTRE"|"ADET", birimFiyat: number, birimFiyatGosterim: number, tutar: number }
 *   | { ok: false, hata: string, arifogluKod: string }}
 */
export function arifogluSatirDonustur(satir) {
  const arifogluKod = arifogluKodNormalize(satir?.kod);
  const esleme = ARIFOGLU_KOD_ESLEME[arifogluKod];
  if (!esleme) {
    return { ok: false, arifogluKod, hata: `Tanımsız Arifoğlu stok kodu: «${arifogluKod || "—"}».` };
  }
  const litre = sayi(satir?.litre);
  if (!(litre > 0)) {
    return { ok: false, arifogluKod, hata: `Geçersiz litre miktarı: «${String(satir?.litre ?? "")}».` };
  }
  const litreFiyat = sayi(satir?.litreFiyat);
  if (!(litreFiyat > 0)) {
    return { ok: false, arifogluKod, hata: `«${arifogluKod}» için litre fiyatı yok (en güncel faturadan alınamadı).` };
  }

  const { carpan, mikroKod } = esleme;
  const miktarHam = litre / carpan;
  const miktar = Math.round(miktarHam * 1e6) / 1e6;
  if (carpan > 1 && Math.abs(miktar - Math.round(miktar)) > 1e-6) {
    return {
      ok: false,
      arifogluKod,
      hata: `«${arifogluKod}» ${litre} lt, ${carpan} LT şişeye tam bölünmüyor (${miktar} adet).`,
    };
  }

  const birimFiyat = Math.round(litreFiyat * carpan * 1e6) / 1e6;
  return {
    ok: true,
    mikroKod,
    arifogluKod,
    carpan,
    miktar: carpan > 1 ? Math.round(miktar) : miktar,
    birim: carpan > 1 ? "ADET" : "LİTRE",
    birimFiyat,
    birimFiyatGosterim: kurus(birimFiyat),
    tutar: kurus(litre * litreFiyat),
  };
}

/**
 * E-irsaliye no → Mikro evrak seri / sıra (ARI2026000006215 → ARI / 6215).
 * Seri: baştaki harfler; sıra: yıldan (4 hane) sonraki sayı.
 * @param {unknown} irsaliyeNo
 * @returns {{ seri: string, sira: number } | null}
 */
export function arifogluEvrakNoCoz(irsaliyeNo) {
  const t = String(irsaliyeNo ?? "").trim().toLocaleUpperCase("tr-TR");
  const m = /^([A-Z]+)(\d{4})(\d+)$/.exec(t);
  if (!m) return null;
  const sira = Number.parseInt(m[3], 10);
  if (!(sira > 0)) return null;
  return { seri: m[1], sira };
}

/**
 * Arifoğlu fatura satırlarından litre fiyatları (kod → fiyat).
 * @param {{ kod: unknown, litreFiyat: unknown }[]} faturaSatirlari
 * @returns {Record<string, number>}
 */
export function arifogluFiyatTablosu(faturaSatirlari) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const s of Array.isArray(faturaSatirlari) ? faturaSatirlari : []) {
    const kod = arifogluKodNormalize(s?.kod);
    const f = sayi(s?.litreFiyat);
    if (ARIFOGLU_KOD_ESLEME[kod] && f > 0) out[kod] = f;
  }
  return out;
}

/**
 * Tüm irsaliye satırlarını en güncel fiyat tablosuyla Mikro satırlarına çevirir.
 * @param {{ kod: unknown, litre: unknown }[]} irsaliyeSatirlari
 * @param {Record<string, number>} fiyatTablosu
 */
export function arifogluIrsaliyeSatirlariniHazirla(irsaliyeSatirlari, fiyatTablosu) {
  const satirlar = [];
  const hatalar = [];
  for (const s of Array.isArray(irsaliyeSatirlari) ? irsaliyeSatirlari : []) {
    const kod = arifogluKodNormalize(s?.kod);
    const r = arifogluSatirDonustur({ kod, litre: s?.litre, litreFiyat: fiyatTablosu?.[kod] });
    if (r.ok) satirlar.push(r);
    else hatalar.push(r.hata);
  }
  return { satirlar, hatalar, tutar: kurus(satirlar.reduce((a, r) => a + r.tutar, 0)) };
}
