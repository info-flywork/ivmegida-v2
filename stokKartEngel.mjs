/**
 * StokKaydetV2 ile yeni kart açılmayacak sto_kod listesi.
 * 010101 = TAHTA PALET, 010102 = SUNTA
 */
export const STOK_KART_ACMA_ENGELLI_HAM = Object.freeze(["010101", "010102"]);

/**
 * Ürün ADINDA geçtiğinde StokKaydetV2 ile yeni kart AÇILMAYACAK desenler.
 * (Stok kodu henüz olmayan kalemler isimle eşlenir; örn. «kasa rulosu».)
 */
export const STOK_KART_ACMA_ENGELLI_ISIM_HAM = Object.freeze([
  "kasa rulosu",
  "terazi etiketi",
]);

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

/** @type {string[] | null} */
let engelliIsimDesenleri = null;
function engelliIsimDesenSeti() {
  if (engelliIsimDesenleri) return engelliIsimDesenleri;
  engelliIsimDesenleri = STOK_KART_ACMA_ENGELLI_ISIM_HAM.map((x) =>
    stokIsimNormalizeEslestir(x),
  ).filter(Boolean);
  return engelliIsimDesenleri;
}

/**
 * Ürün ADI, kart açmaya kapalı bir desen içeriyor mu? (örn. «kasa rulosu»)
 * @param {unknown} stoIsim
 * @returns {boolean}
 */
export function stokKartAcmaIsimEngelliMi(stoIsim) {
  const n = stokIsimNormalizeEslestir(stoIsim);
  if (!n) return false;
  return engelliIsimDesenSeti().some((d) => d && n.includes(d));
}

/**
 * @param {unknown} stoIsim
 */
export function stokKartAcmaIsimEngelMesaji(stoIsim) {
  const ad = String(stoIsim ?? "").trim();
  return `«${ad || "Kasa rulosu"}» kart açmaya kapalı bir kalem — StokKaydetV2 ile yeni kart açılmaz.`;
}
