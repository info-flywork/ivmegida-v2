/**
 * Arifoğlu e-irsaliye önbelleği — şube/Not çözümü SQLite (data/arifoglu-irsaliye.db).
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { DatabaseSync } from "node:sqlite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, "data");
const dbPath = path.join(dataDir, "arifoglu-irsaliye.db");

if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const db = new DatabaseSync(dbPath);

db.exec(`
CREATE TABLE IF NOT EXISTS arifoglu_irsaliye (
  kullanici_kodu TEXT NOT NULL,
  guid TEXT NOT NULL,
  e_irsaliye_id TEXT,
  cari_unvan TEXT,
  irsaliye_durum_kodu TEXT,
  irsaliye_durum_aciklamasi TEXT,
  irsaliye_tipi TEXT,
  irsaliye_turu TEXT,
  gib_durum_kodu TEXT,
  gib_durum_aciklamasi TEXT,
  vergi_kimlik_no TEXT,
  zarf_id TEXT,
  sube_adi TEXT,
  magaza_no INTEGER,
  not_ham TEXT,
  sube_eslesen TEXT,
  sube_kaynak TEXT,
  xml_hata TEXT,
  olusturma_zaman TEXT NOT NULL,
  guncelleme_zaman TEXT NOT NULL,
  PRIMARY KEY (kullanici_kodu, guid)
);
CREATE INDEX IF NOT EXISTS idx_arif_irsaliye_eid
ON arifoglu_irsaliye(kullanici_kodu, e_irsaliye_id);
CREATE INDEX IF NOT EXISTS idx_arif_irsaliye_guncelleme
ON arifoglu_irsaliye(kullanici_kodu, guncelleme_zaman DESC);
`);

const upsertStmt = db.prepare(`
INSERT INTO arifoglu_irsaliye (
  kullanici_kodu, guid, e_irsaliye_id, cari_unvan,
  irsaliye_durum_kodu, irsaliye_durum_aciklamasi,
  irsaliye_tipi, irsaliye_turu,
  gib_durum_kodu, gib_durum_aciklamasi,
  vergi_kimlik_no, zarf_id,
  sube_adi, magaza_no, not_ham, sube_eslesen, sube_kaynak, xml_hata,
  olusturma_zaman, guncelleme_zaman
) VALUES (
  @kullanici_kodu, @guid, @e_irsaliye_id, @cari_unvan,
  @irsaliye_durum_kodu, @irsaliye_durum_aciklamasi,
  @irsaliye_tipi, @irsaliye_turu,
  @gib_durum_kodu, @gib_durum_aciklamasi,
  @vergi_kimlik_no, @zarf_id,
  @sube_adi, @magaza_no, @not_ham, @sube_eslesen, @sube_kaynak, @xml_hata,
  @olusturma_zaman, @guncelleme_zaman
)
ON CONFLICT(kullanici_kodu, guid) DO UPDATE SET
  e_irsaliye_id = excluded.e_irsaliye_id,
  cari_unvan = excluded.cari_unvan,
  irsaliye_durum_kodu = excluded.irsaliye_durum_kodu,
  irsaliye_durum_aciklamasi = excluded.irsaliye_durum_aciklamasi,
  irsaliye_tipi = excluded.irsaliye_tipi,
  irsaliye_turu = excluded.irsaliye_turu,
  gib_durum_kodu = excluded.gib_durum_kodu,
  gib_durum_aciklamasi = excluded.gib_durum_aciklamasi,
  vergi_kimlik_no = excluded.vergi_kimlik_no,
  zarf_id = excluded.zarf_id,
  sube_adi = CASE
    WHEN excluded.sube_adi != '' THEN excluded.sube_adi
    ELSE arifoglu_irsaliye.sube_adi
  END,
  magaza_no = CASE
    WHEN excluded.magaza_no IS NOT NULL THEN excluded.magaza_no
    ELSE arifoglu_irsaliye.magaza_no
  END,
  not_ham = CASE
    WHEN excluded.not_ham != '' THEN excluded.not_ham
    ELSE arifoglu_irsaliye.not_ham
  END,
  sube_eslesen = CASE
    WHEN excluded.sube_eslesen != '' THEN excluded.sube_eslesen
    ELSE arifoglu_irsaliye.sube_eslesen
  END,
  sube_kaynak = CASE
    WHEN excluded.sube_kaynak != '' THEN excluded.sube_kaynak
    ELSE arifoglu_irsaliye.sube_kaynak
  END,
  xml_hata = CASE
    WHEN excluded.xml_hata != '' THEN excluded.xml_hata
    WHEN excluded.not_ham != '' OR excluded.sube_adi != '' THEN ''
    ELSE arifoglu_irsaliye.xml_hata
  END,
  guncelleme_zaman = excluded.guncelleme_zaman
`);

const getOneStmt = db.prepare(`
SELECT * FROM arifoglu_irsaliye WHERE kullanici_kodu = ? AND guid = ?
`);

/**
 * @param {Record<string, unknown>} row
 */
function dbRowToApi(row) {
  if (!row) return null;
  return {
    guid: String(row.guid ?? ""),
    eIrsaliyeID: String(row.e_irsaliye_id ?? ""),
    cariUnvan: String(row.cari_unvan ?? ""),
    irsaliyeDurumKodu: String(row.irsaliye_durum_kodu ?? ""),
    irsaliyeDurumAciklamasi: String(row.irsaliye_durum_aciklamasi ?? ""),
    irsaliyeTipi: String(row.irsaliye_tipi ?? ""),
    irsaliyeTuru: String(row.irsaliye_turu ?? ""),
    gIBDurumKodu: String(row.gib_durum_kodu ?? ""),
    gIBDurumAciklamasi: String(row.gib_durum_aciklamasi ?? ""),
    vergiKimlikNo: String(row.vergi_kimlik_no ?? ""),
    zarfID: String(row.zarf_id ?? ""),
    subeAdi: String(row.sube_adi ?? ""),
    magazaNo:
      row.magaza_no != null && row.magaza_no !== ""
        ? Number(row.magaza_no)
        : null,
    notHam: String(row.not_ham ?? ""),
    subeEslesen: String(row.sube_eslesen ?? ""),
    subeKaynak: String(row.sube_kaynak ?? ""),
    xmlHata: String(row.xml_hata ?? ""),
    onbellekten: true,
  };
}

/**
 * @param {string} kullaniciKodu
 * @param {string[]} guids
 * @returns {Map<string, ReturnType<typeof dbRowToApi>>}
 */
export function arifogluIrsaliyeDbGetMap(kullaniciKodu, guids) {
  const kk = String(kullaniciKodu ?? "").trim();
  const liste = (guids || [])
    .map((g) => String(g ?? "").trim())
    .filter(Boolean);
  /** @type {Map<string, ReturnType<typeof dbRowToApi>>} */
  const out = new Map();
  if (!kk || !liste.length) return out;

  const placeholders = liste.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT * FROM arifoglu_irsaliye WHERE kullanici_kodu = ? AND guid IN (${placeholders})`,
    )
    .all(kk, ...liste);

  for (const row of rows) {
    const api = dbRowToApi(row);
    if (api?.guid) out.set(api.guid, api);
  }
  return out;
}

/**
 * e-irsaliye no (e_irsaliye_id) ile önbellekten getir.
 * Aynı no birden fazla satırda varsa en güncelini alır.
 * @param {string} kullaniciKodu
 * @param {string[]} eIds
 * @returns {Map<string, ReturnType<typeof dbRowToApi>>}
 */
export function arifogluIrsaliyeDbGetByEIds(kullaniciKodu, eIds) {
  const kk = String(kullaniciKodu ?? "").trim();
  const liste = [
    ...new Set(
      (eIds || [])
        .map((g) => String(g ?? "").trim().toLocaleUpperCase("tr-TR"))
        .filter(Boolean),
    ),
  ];
  /** @type {Map<string, ReturnType<typeof dbRowToApi>>} */
  const out = new Map();
  if (!kk || !liste.length) return out;

  const placeholders = liste.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT * FROM arifoglu_irsaliye
       WHERE kullanici_kodu = ?
         AND UPPER(TRIM(COALESCE(e_irsaliye_id,''))) IN (${placeholders})
       ORDER BY guncelleme_zaman DESC`,
    )
    .all(kk, ...liste);

  for (const row of rows) {
    const api = dbRowToApi(row);
    const eid = String(api?.eIrsaliyeID || "")
      .trim()
      .toLocaleUpperCase("tr-TR");
    if (!eid || out.has(eid)) continue;
    out.set(eid, api);
  }
  return out;
}

/**
 * @param {string} kullaniciKodu
 * @param {Record<string, unknown>} satir
 * @param {{ subeGuncelle?: boolean }} [opts]
 */
export function arifogluIrsaliyeDbUpsert(kullaniciKodu, satir, opts = {}) {
  const kk = String(kullaniciKodu ?? "").trim();
  const guid = String(satir.guid ?? "").trim();
  if (!kk || !guid) return false;

  const now = new Date().toISOString();
  const mevcut = getOneStmt.get(kk, guid);
  const subeGuncelle = opts.subeGuncelle === true;

  const magazaRaw = satir.magazaNo ?? satir.magaza_no;
  const magazaNo =
    magazaRaw != null && magazaRaw !== "" && Number.isFinite(Number(magazaRaw))
      ? Number(magazaRaw)
      : null;

  upsertStmt.run({
    kullanici_kodu: kk,
    guid,
    e_irsaliye_id: String(satir.eIrsaliyeID ?? satir.e_irsaliye_id ?? ""),
    cari_unvan: String(satir.cariUnvan ?? satir.cari_unvan ?? ""),
    irsaliye_durum_kodu: String(
      satir.irsaliyeDurumKodu ?? satir.irsaliye_durum_kodu ?? "",
    ),
    irsaliye_durum_aciklamasi: String(
      satir.irsaliyeDurumAciklamasi ?? satir.irsaliye_durum_aciklamasi ?? "",
    ),
    irsaliye_tipi: String(satir.irsaliyeTipi ?? satir.irsaliye_tipi ?? ""),
    irsaliye_turu: String(satir.irsaliyeTuru ?? satir.irsaliye_turu ?? ""),
    gib_durum_kodu: String(satir.gIBDurumKodu ?? satir.gib_durum_kodu ?? ""),
    gib_durum_aciklamasi: String(
      satir.gIBDurumAciklamasi ?? satir.gib_durum_aciklamasi ?? "",
    ),
    vergi_kimlik_no: String(satir.vergiKimlikNo ?? satir.vergi_kimlik_no ?? ""),
    zarf_id: String(satir.zarfID ?? satir.zarf_id ?? ""),
    sube_adi: subeGuncelle
      ? String(satir.subeAdi ?? satir.sube_adi ?? "")
      : String(
          satir.subeAdi ??
            satir.sube_adi ??
            mevcut?.sube_adi ??
            "",
        ),
    magaza_no: subeGuncelle
      ? magazaNo
      : magazaNo ?? mevcut?.magaza_no ?? null,
    not_ham: subeGuncelle
      ? String(satir.notHam ?? satir.not_ham ?? "")
      : String(satir.notHam ?? satir.not_ham ?? mevcut?.not_ham ?? ""),
    sube_eslesen: subeGuncelle
      ? String(satir.subeEslesen ?? satir.sube_eslesen ?? "")
      : String(
          satir.subeEslesen ??
            satir.sube_eslesen ??
            mevcut?.sube_eslesen ??
            "",
        ),
    sube_kaynak: subeGuncelle
      ? String(satir.subeKaynak ?? satir.sube_kaynak ?? "")
      : String(
          satir.subeKaynak ??
            satir.sube_kaynak ??
            mevcut?.sube_kaynak ??
            "",
        ),
    xml_hata: subeGuncelle
      ? String(satir.xmlHata ?? satir.xml_hata ?? "")
      : String(satir.xmlHata ?? satir.xml_hata ?? mevcut?.xml_hata ?? ""),
    olusturma_zaman: mevcut?.olusturma_zaman || now,
    guncelleme_zaman: now,
  });
  return true;
}

/**
 * @param {string} kullaniciKodu
 * @param {Record<string, unknown>[]} satirlar
 * @param {{ subeGuncelle?: boolean }} [opts]
 */
export function arifogluIrsaliyeDbUpsertBatch(kullaniciKodu, satirlar, opts = {}) {
  for (const row of satirlar || []) {
    arifogluIrsaliyeDbUpsert(kullaniciKodu, row, opts);
  }
}

/** @param {string} kullaniciKodu */
export function arifogluIrsaliyeDbSayim(kullaniciKodu) {
  const kk = String(kullaniciKodu ?? "").trim();
  if (!kk) return { toplam: 0, subeli: 0 };
  const row = db
    .prepare(
      `SELECT COUNT(*) AS toplam,
              SUM(CASE WHEN TRIM(COALESCE(sube_adi,'')) != '' THEN 1 ELSE 0 END) AS subeli
       FROM arifoglu_irsaliye WHERE kullanici_kodu = ?`,
    )
    .get(kk);
  return {
    toplam: Number(row?.toplam) || 0,
    subeli: Number(row?.subeli) || 0,
  };
}

export function arifogluIrsaliyeDbYolu() {
  return dbPath;
}
