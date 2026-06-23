/**
 * StokKaydetV2 ile yeni kart açılmayacak sto_kod listesi.
 * 010101 = TAHTA PALET, 010102 = SUNTA
 */
export const STOK_KART_ACMA_ENGELLI_HAM = Object.freeze(["010101", "010102"]);

/** @type {Set<string> | null} */
let engelliSet = null;

function stokKoduNormalize(s) {
  return String(s ?? "").trim().toLocaleUpperCase("tr-TR");
}

/**
 * @param {string} s
 * @returns {Set<string>}
 */
export function stokKoduEslestirmeVaryantlari(s) {
  const base = stokKoduNormalize(s);
  /** @type {Set<string>} */
  const v = new Set();
  if (!base) return v;
  v.add(base);
  if (/^\d+$/.test(base)) {
    const sifirsiz = base.replace(/^0+/, "") || "0";
    v.add(sifirsiz);
    const uz = Math.max(base.length, sifirsiz.length, 6);
    v.add(sifirsiz.padStart(uz, "0"));
    v.add(base.padStart(uz, "0"));
  }
  return v;
}

function engelliKodSeti() {
  if (engelliSet) return engelliSet;
  engelliSet = new Set();
  for (const ham of STOK_KART_ACMA_ENGELLI_HAM) {
    for (const v of stokKoduEslestirmeVaryantlari(ham)) engelliSet.add(v);
  }
  return engelliSet;
}

/**
 * @param {unknown} stoKod
 */
export function stokKartAcmaEngelliMi(stoKod) {
  const set = engelliKodSeti();
  for (const v of stokKoduEslestirmeVaryantlari(String(stoKod ?? ""))) {
    if (set.has(v)) return true;
  }
  return false;
}

/**
 * @param {unknown} stoKod
 */
export function stokKartAcmaEngelMesaji(stoKod) {
  const kod = stokKoduNormalize(stoKod);
  const kodVars = stokKoduEslestirmeVaryantlari(kod);
  const set101 = stokKoduEslestirmeVaryantlari("010101");
  for (const v of kodVars) {
    if (set101.has(v)) {
      return `«${kod || "010101"}» TAHTA PALET — StokKaydetV2 ile yeni kart açılmaz.`;
    }
  }
  return `«${kod || "010102"}» SUNTA — StokKaydetV2 ile yeni kart açılmaz.`;
}
