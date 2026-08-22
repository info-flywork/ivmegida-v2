/**
 * Yerel SQLite arşivi — işlenen e-fatura XML özetleri (sunucu data/ klasörü).
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { DatabaseSync } from "node:sqlite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, "data");
const dbPath = path.join(dataDir, "fatura-arsiv.db");

if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

/** Yerleşik SQLite (Node 22.5+); Windows’ta Visual Studio / node-gyp gerekmez */
const db = new DatabaseSync(dbPath);

db.exec(`
CREATE TABLE IF NOT EXISTS fatura_arsiv (
  kullanici_kodu TEXT NOT NULL,
  guid TEXT NOT NULL,
  e_fatura_id TEXT,
  cari_unvan TEXT,
  fatura_tipi TEXT,
  issue_date_iso TEXT,
  sube_adi TEXT,
  kalem_sayisi INTEGER DEFAULT 0,
  kalemler_json TEXT NOT NULL,
  irsaliye_json TEXT,
  siparis_json TEXT,
  legal_monetary_json TEXT,
  kaynak TEXT,
  irsaliye_guncelleme_sayisi INTEGER DEFAULT 0,
  irsaliye_guncelleme_zaman TEXT,
  mikro_kabul_zaman TEXT,
  olusturma_zaman TEXT NOT NULL,
  guncelleme_zaman TEXT NOT NULL,
  PRIMARY KEY (kullanici_kodu, guid)
);
CREATE INDEX IF NOT EXISTS idx_arsiv_k_guncelleme ON fatura_arsiv(kullanici_kodu, guncelleme_zaman DESC);
CREATE INDEX IF NOT EXISTS idx_arsiv_efatura ON fatura_arsiv(kullanici_kodu, e_fatura_id);
CREATE INDEX IF NOT EXISTS idx_arsiv_k_kabul ON fatura_arsiv(kullanici_kodu, mikro_kabul_zaman DESC);

CREATE TABLE IF NOT EXISTS kabul_evraklari (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kullanici_kodu TEXT NOT NULL,
  kaynak_endpoint TEXT NOT NULL,
  evrak_guid TEXT NOT NULL,
  evrakno_seri TEXT,
  evrakno_sira TEXT,
  fatura_belge_no TEXT,
  irsaliye_json TEXT,
  olusturma_zaman TEXT NOT NULL,
  guncelleme_zaman TEXT NOT NULL,
  UNIQUE(kullanici_kodu, kaynak_endpoint, evrak_guid)
);
CREATE INDEX IF NOT EXISTS idx_kabul_evrak_k_kaynak
ON kabul_evraklari(kullanici_kodu, kaynak_endpoint, guncelleme_zaman DESC);
`);

/** Eski kurulumlara tam XML ve genişletilmiş meta kolonları */
function arsivKolonlariMigrateEt() {
  const infos = db.prepare(`PRAGMA table_info(fatura_arsiv)`).all();
  const names = new Set(infos.map((r) => String(r.name)));
  if (!names.has("xml_metin")) {
    db.exec(`ALTER TABLE fatura_arsiv ADD COLUMN xml_metin TEXT`);
  }
  if (!names.has("genis_detay_json")) {
    db.exec(`ALTER TABLE fatura_arsiv ADD COLUMN genis_detay_json TEXT`);
  }
}
arsivKolonlariMigrateEt();

const upsertStmt = db.prepare(`
INSERT INTO fatura_arsiv (
  kullanici_kodu, guid, e_fatura_id, cari_unvan, fatura_tipi, issue_date_iso, sube_adi,
  kalem_sayisi, kalemler_json, irsaliye_json, siparis_json, legal_monetary_json,
  kaynak, irsaliye_guncelleme_sayisi, irsaliye_guncelleme_zaman, mikro_kabul_zaman,
  xml_metin, genis_detay_json,
  olusturma_zaman, guncelleme_zaman
) VALUES (
  @kullanici_kodu, @guid, @e_fatura_id, @cari_unvan, @fatura_tipi, @issue_date_iso, @sube_adi,
  @kalem_sayisi, @kalemler_json, @irsaliye_json, @siparis_json, @legal_monetary_json,
  @kaynak, @irsaliye_guncelleme_sayisi, @irsaliye_guncelleme_zaman, @mikro_kabul_zaman,
  @xml_metin, @genis_detay_json,
  @olusturma_zaman, @guncelleme_zaman
)
ON CONFLICT(kullanici_kodu, guid) DO UPDATE SET
  e_fatura_id = excluded.e_fatura_id,
  cari_unvan = excluded.cari_unvan,
  fatura_tipi = excluded.fatura_tipi,
  issue_date_iso = excluded.issue_date_iso,
  sube_adi = excluded.sube_adi,
  kalem_sayisi = excluded.kalem_sayisi,
  kalemler_json = excluded.kalemler_json,
  irsaliye_json = excluded.irsaliye_json,
  siparis_json = excluded.siparis_json,
  legal_monetary_json = excluded.legal_monetary_json,
  kaynak = excluded.kaynak,
  irsaliye_guncelleme_sayisi = excluded.irsaliye_guncelleme_sayisi,
  irsaliye_guncelleme_zaman = excluded.irsaliye_guncelleme_zaman,
  mikro_kabul_zaman = excluded.mikro_kabul_zaman,
  xml_metin = excluded.xml_metin,
  genis_detay_json = excluded.genis_detay_json,
  guncelleme_zaman = excluded.guncelleme_zaman
`);

const listeStmt = db.prepare(`
SELECT guid, e_fatura_id, cari_unvan, fatura_tipi, issue_date_iso, sube_adi, kalem_sayisi,
       kaynak, irsaliye_guncelleme_sayisi, irsaliye_guncelleme_zaman, mikro_kabul_zaman,
       guncelleme_zaman,
       CASE WHEN COALESCE(LENGTH(TRIM(CAST(xml_metin AS TEXT))), 0) > 0 THEN 1 ELSE 0 END AS xml_kayitli
FROM fatura_arsiv
WHERE kullanici_kodu = ?
ORDER BY guncelleme_zaman DESC
LIMIT ? OFFSET ?
`);

const listeKabulEdilenStmt = db.prepare(`
SELECT guid, e_fatura_id, cari_unvan, fatura_tipi, issue_date_iso, sube_adi, kalem_sayisi,
       kaynak, irsaliye_guncelleme_sayisi, irsaliye_guncelleme_zaman, mikro_kabul_zaman,
       guncelleme_zaman,
       CASE WHEN COALESCE(LENGTH(TRIM(CAST(xml_metin AS TEXT))), 0) > 0 THEN 1 ELSE 0 END AS xml_kayitli
FROM fatura_arsiv
WHERE kullanici_kodu = ?
  AND mikro_kabul_zaman IS NOT NULL
  AND TRIM(CAST(mikro_kabul_zaman AS TEXT)) != ''
ORDER BY mikro_kabul_zaman DESC
LIMIT ? OFFSET ?
`);

const listeKabulBekleyenStmt = db.prepare(`
SELECT guid, e_fatura_id, cari_unvan, fatura_tipi, issue_date_iso, sube_adi, kalem_sayisi,
       kaynak, irsaliye_guncelleme_sayisi, irsaliye_guncelleme_zaman, mikro_kabul_zaman,
       guncelleme_zaman,
       CASE WHEN COALESCE(LENGTH(TRIM(CAST(xml_metin AS TEXT))), 0) > 0 THEN 1 ELSE 0 END AS xml_kayitli
FROM fatura_arsiv
WHERE kullanici_kodu = ?
  AND (mikro_kabul_zaman IS NULL OR TRIM(CAST(mikro_kabul_zaman AS TEXT)) = '')
ORDER BY guncelleme_zaman DESC
LIMIT ? OFFSET ?
`);

const sayimMikroKabulStmt = db.prepare(`
SELECT
  SUM(CASE
        WHEN mikro_kabul_zaman IS NULL OR TRIM(CAST(mikro_kabul_zaman AS TEXT)) = ''
        THEN 1 ELSE 0
      END) AS bekleyen,
  SUM(CASE
        WHEN mikro_kabul_zaman IS NOT NULL AND TRIM(CAST(mikro_kabul_zaman AS TEXT)) != ''
        THEN 1 ELSE 0
      END) AS tamamlanan
FROM fatura_arsiv
WHERE kullanici_kodu = ?
`);

const getStmt = db.prepare(`
SELECT * FROM fatura_arsiv WHERE kullanici_kodu = ? AND guid = ?
`);

const listeKabulEdilenTarihStmt = db.prepare(`
SELECT guid, e_fatura_id, cari_unvan, fatura_tipi, issue_date_iso, sube_adi,
       kalem_sayisi, kalemler_json, irsaliye_json, siparis_json, legal_monetary_json,
       kaynak, irsaliye_guncelleme_sayisi, irsaliye_guncelleme_zaman, mikro_kabul_zaman,
       olusturma_zaman, guncelleme_zaman, genis_detay_json
FROM fatura_arsiv
WHERE kullanici_kodu = ?
  AND mikro_kabul_zaman IS NOT NULL
  AND TRIM(CAST(mikro_kabul_zaman AS TEXT)) != ''
  AND mikro_kabul_zaman >= ?
  AND mikro_kabul_zaman < ?
ORDER BY mikro_kabul_zaman ASC, e_fatura_id ASC
`);

const patchMetaStmt = db.prepare(`
UPDATE fatura_arsiv SET irsaliye_guncelleme_sayisi = ?, irsaliye_guncelleme_zaman = ?, mikro_kabul_zaman = ?, guncelleme_zaman = ?
WHERE kullanici_kodu = ? AND guid = ?
`);

const kabulEvrakUpsertStmt = db.prepare(`
INSERT INTO kabul_evraklari (
  kullanici_kodu, kaynak_endpoint, evrak_guid, evrakno_seri, evrakno_sira,
  fatura_belge_no, irsaliye_json, olusturma_zaman, guncelleme_zaman
) VALUES (
  @kullanici_kodu, @kaynak_endpoint, @evrak_guid, @evrakno_seri, @evrakno_sira,
  @fatura_belge_no, @irsaliye_json, @olusturma_zaman, @guncelleme_zaman
)
ON CONFLICT(kullanici_kodu, kaynak_endpoint, evrak_guid) DO UPDATE SET
  evrakno_seri = excluded.evrakno_seri,
  evrakno_sira = excluded.evrakno_sira,
  fatura_belge_no = excluded.fatura_belge_no,
  irsaliye_json = excluded.irsaliye_json,
  guncelleme_zaman = excluded.guncelleme_zaman
`);

/**
 * @param {Record<string, unknown>} row
 */
export function arsivUpsert(row) {
  const now = new Date().toISOString();
  const kk = String(row.kullanici_kodu ?? "").trim();
  const guid = String(row.guid ?? "").trim();
  if (!kk || !guid) throw new Error("kullanici_kodu ve guid zorunlu");

  /** @type {Record<string, unknown> | undefined} */
  const existingFull = getStmt.get(kk, guid);

  let kalemler = Array.isArray(row.kalemler) ? row.kalemler : [];
  if (kalemler.length === 0 && existingFull?.kalemler_json) {
    try {
      const prev = JSON.parse(String(existingFull.kalemler_json));
      if (Array.isArray(prev) && prev.length) kalemler = prev;
    } catch {
      /* */
    }
  }

  let irsaliyeler = Array.isArray(row.irsaliyeler) ? row.irsaliyeler : [];
  if (irsaliyeler.length === 0 && existingFull?.irsaliye_json) {
    try {
      const prev = JSON.parse(String(existingFull.irsaliye_json));
      if (Array.isArray(prev) && prev.length) irsaliyeler = prev;
    } catch {
      /* */
    }
  }

  let siparisler = Array.isArray(row.siparisler) ? row.siparisler : [];
  if (siparisler.length === 0 && existingFull?.siparis_json) {
    try {
      const prev = JSON.parse(String(existingFull.siparis_json));
      if (Array.isArray(prev) && prev.length) siparisler = prev;
    } catch {
      /* */
    }
  }

  /** @type {Record<string, unknown>} */
  let legalMonetary =
    row.legalMonetary && typeof row.legalMonetary === "object"
      ? /** @type {Record<string, unknown>} */ (row.legalMonetary)
      : {};
  if (
    (!legalMonetary || Object.keys(legalMonetary).length === 0) &&
    existingFull?.legal_monetary_json
  ) {
    try {
      const prev = JSON.parse(String(existingFull.legal_monetary_json));
      if (prev && typeof prev === "object" && Object.keys(prev).length)
        legalMonetary = /** @type {Record<string, unknown>} */ (prev);
    } catch {
      /* */
    }
  }

  let kalemlerJson = "[]";
  try {
    kalemlerJson = JSON.stringify(kalemler);
  } catch {
    kalemlerJson = "[]";
  }

  /** @type {string | null} */
  let irsaliyeJson = null;
  try {
    irsaliyeJson = JSON.stringify(irsaliyeler);
  } catch {
    irsaliyeJson = "[]";
  }
  /** @type {string | null} */
  let siparisJson = null;
  try {
    siparisJson = JSON.stringify(siparisler);
  } catch {
    siparisJson = "[]";
  }
  /** @type {string | null} */
  let lmJson = null;
  try {
    lmJson = JSON.stringify(legalMonetary);
  } catch {
    lmJson = "{}";
  }

  const olusturma = existingFull?.olusturma_zaman
    ? String(existingFull.olusturma_zaman)
    : now;

  const irSay =
    row.irsaliye_guncelleme_sayisi != null
      ? Number(row.irsaliye_guncelleme_sayisi)
      : existingFull?.irsaliye_guncelleme_sayisi != null
        ? Number(existingFull.irsaliye_guncelleme_sayisi)
        : 0;

  const irZaman =
    row.irsaliye_guncelleme_zaman != null
      ? String(row.irsaliye_guncelleme_zaman)
      : existingFull?.irsaliye_guncelleme_zaman != null
        ? String(existingFull.irsaliye_guncelleme_zaman)
        : "";

  const kbZaman =
    row.mikro_kabul_zaman != null
      ? String(row.mikro_kabul_zaman)
      : existingFull?.mikro_kabul_zaman != null
        ? String(existingFull.mikro_kabul_zaman)
        : "";

  const eFatura =
    String(row.e_fatura_id ?? "").trim() ||
    String(existingFull?.e_fatura_id ?? "").trim();
  const cariUnvan =
    String(row.cari_unvan ?? "").trim() ||
    String(existingFull?.cari_unvan ?? "").trim();
  const faturaTipi =
    String(row.fatura_tipi ?? "").trim() ||
    String(existingFull?.fatura_tipi ?? "").trim();
  const issueIso =
    String(row.issue_date_iso ?? "").trim() ||
    String(existingFull?.issue_date_iso ?? "").trim();
  const subeAdi =
    String(row.sube_adi ?? "").trim() ||
    String(existingFull?.sube_adi ?? "").trim();
  const kaynak =
    String(row.kaynak ?? "").trim() ||
    String(existingFull?.kaynak ?? "").trim();

  const xmlGelen =
    row.xml_metin ??
    row.xmlMetin ??
    (row.xml != null ? row.xml : undefined);
  let xmlMetin = "";
  if (typeof xmlGelen === "string" && xmlGelen.trim()) {
    xmlMetin = xmlGelen;
  } else if (
    existingFull?.xml_metin != null &&
    String(existingFull.xml_metin).trim()
  ) {
    xmlMetin = String(existingFull.xml_metin);
  }

  /** @type {Record<string, unknown>} */
  let prevGenis = {};
  if (existingFull?.genis_detay_json) {
    try {
      prevGenis = JSON.parse(String(existingFull.genis_detay_json));
      if (!prevGenis || typeof prevGenis !== "object" || Array.isArray(prevGenis))
        prevGenis = {};
    } catch {
      prevGenis = {};
    }
  }
  let patchGenis = row.genis_detay ?? row.genisDetay ?? row.genis_detay_patch;
  if (typeof patchGenis === "string" && patchGenis.trim()) {
    try {
      patchGenis = JSON.parse(patchGenis);
    } catch {
      patchGenis = null;
    }
  }
  /** @type {Record<string, unknown>} */
  let genisBirlesik = { ...prevGenis };
  if (patchGenis && typeof patchGenis === "object" && !Array.isArray(patchGenis)) {
    genisBirlesik = { ...genisBirlesik, ...patchGenis };
  }
  genisBirlesik._arsivGuncelleme = now;
  let genisDetayJson = "{}";
  try {
    genisDetayJson = JSON.stringify(genisBirlesik);
  } catch {
    genisDetayJson = "{}";
  }

  upsertStmt.run({
    kullanici_kodu: kk,
    guid,
    e_fatura_id: eFatura,
    cari_unvan: cariUnvan,
    fatura_tipi: faturaTipi,
    issue_date_iso: issueIso,
    sube_adi: subeAdi,
    kalem_sayisi: kalemler.length,
    kalemler_json: kalemlerJson,
    irsaliye_json: irsaliyeJson,
    siparis_json: siparisJson,
    legal_monetary_json: lmJson,
    kaynak,
    irsaliye_guncelleme_sayisi: Number.isFinite(irSay) ? irSay : 0,
    irsaliye_guncelleme_zaman: irZaman,
    mikro_kabul_zaman: kbZaman,
    xml_metin: xmlMetin || "",
    genis_detay_json: genisDetayJson,
    olusturma_zaman: olusturma,
    guncelleme_zaman: now,
  });
}

/**
 * @param {string} kullaniciKodu
 * @param {number} limit
 * @param {number} offset
 */
export function arsivListe(kullaniciKodu, limit = 150, offset = 0) {
  const kk = String(kullaniciKodu ?? "").trim();
  const lim = Math.min(Math.max(1, Number(limit) || 150), 500);
  const off = Math.max(0, Number(offset) || 0);
  return listeStmt.all(kk, lim, off);
}

/**
 * Yalnızca Mikro kabul zamanı yazılmış kayıtlar (en son kabul önce).
 * @param {string} kullaniciKodu
 * @param {number} limit
 * @param {number} offset
 */
export function arsivListeKabulEdilen(kullaniciKodu, limit = 150, offset = 0) {
  const kk = String(kullaniciKodu ?? "").trim();
  const lim = Math.min(Math.max(1, Number(limit) || 150), 500);
  const off = Math.max(0, Number(offset) || 0);
  return listeKabulEdilenStmt.all(kk, lim, off);
}

/**
 * Mikro kabul zamanı boş arşiv kayıtları (işlem görmüş, kabul bekliyor).
 * @param {string} kullaniciKodu
 * @param {number} limit
 * @param {number} offset
 */
export function arsivListeKabulBekleyen(kullaniciKodu, limit = 150, offset = 0) {
  const kk = String(kullaniciKodu ?? "").trim();
  const lim = Math.min(Math.max(1, Number(limit) || 150), 500);
  const off = Math.max(0, Number(offset) || 0);
  return listeKabulBekleyenStmt.all(kk, lim, off);
}

/**
 * @param {string} kullaniciKodu
 * @returns {{ bekleyen: number, tamamlanan: number }}
 */
export function arsivSayimMikroKabul(kullaniciKodu) {
  const kk = String(kullaniciKodu ?? "").trim();
  const row = /** @type {{ bekleyen?: unknown, tamamlanan?: unknown }} */ (
    sayimMikroKabulStmt.get(kk)
  );
  return {
    bekleyen: Number(row?.bekleyen ?? 0) || 0,
    tamamlanan: Number(row?.tamamlanan ?? 0) || 0,
  };
}

/**
 * @param {string} kullaniciKodu
 * @param {string} guid
 */
/**
 * @param {Record<string, unknown>} row
 */
function arsivSatiriNesneye(row) {
  if (!row) return null;
  /** @type {Record<string, unknown>} */
  const o = { ...row };
  try {
    o.kalemler = JSON.parse(String(row.kalemler_json || "[]"));
  } catch {
    o.kalemler = [];
  }
  try {
    o.irsaliyeler = JSON.parse(String(row.irsaliye_json || "[]"));
  } catch {
    o.irsaliyeler = [];
  }
  try {
    o.siparisler = JSON.parse(String(row.siparis_json || "[]"));
  } catch {
    o.siparisler = [];
  }
  try {
    o.legalMonetary = JSON.parse(String(row.legal_monetary_json || "{}"));
  } catch {
    o.legalMonetary = {};
  }
  try {
    o.genisDetay = JSON.parse(String(row.genis_detay_json || "{}"));
  } catch {
    o.genisDetay = {};
  }
  delete o.kalemler_json;
  delete o.irsaliye_json;
  delete o.siparis_json;
  delete o.legal_monetary_json;
  delete o.genis_detay_json;
  return o;
}

/**
 * @param {string} kullaniciKodu
 * @param {string} guid
 */
export function arsivGet(kullaniciKodu, guid) {
  const row = getStmt.get(String(kullaniciKodu ?? "").trim(), String(guid ?? "").trim());
  if (!row) return null;
  return arsivSatiriNesneye(row);
}

/**
 * Mikro kabul zamanı verilen UTC aralığındaki faturalar (XML gövdesi hariç).
 * @param {string} kullaniciKodu
 * @param {string} baslangicIso
 * @param {string} bitisIso
 */
export function arsivListeKabulEdilenTarih(kullaniciKodu, baslangicIso, bitisIso) {
  const kk = String(kullaniciKodu ?? "").trim();
  const bas = String(baslangicIso ?? "").trim();
  const bit = String(bitisIso ?? "").trim();
  if (!kk || !bas || !bit) return [];
  const rows = listeKabulEdilenTarihStmt.all(kk, bas, bit);
  return rows.map((r) => arsivSatiriNesneye(r)).filter(Boolean);
}

/**
 * Verilen GUID listesindeki arşiv kayıtları (sıra korunur, bulunamayanlar atlanır).
 * @param {string} kullaniciKodu
 * @param {string[]} guidler
 */
export function arsivListeGuidler(kullaniciKodu, guidler) {
  const kk = String(kullaniciKodu ?? "").trim();
  if (!kk) return [];
  const liste = Array.isArray(guidler) ? guidler : [];
  /** @type {ReturnType<typeof arsivSatiriNesneye>[]} */
  const out = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const g of liste) {
    const guid = String(g ?? "").trim();
    if (!guid || seen.has(guid)) continue;
    seen.add(guid);
    const fat = arsivGet(kk, guid);
    if (fat) out.push(fat);
  }
  return out;
}

/**
 * @param {string} kullaniciKodu
 * @param {string} guid
 * @param {{ irsaliye_guncelleme_sayisi?: number, irsaliye_guncelleme_zaman?: string, mikro_kabul_zaman?: string }} patch
 */
export function arsivPatchMeta(kullaniciKodu, guid, patch) {
  const kk = String(kullaniciKodu ?? "").trim();
  const g = String(guid ?? "").trim();
  const now = new Date().toISOString();
  const row = getStmt.get(kk, g);
  if (!row) return false;

  const irs =
    patch.irsaliye_guncelleme_sayisi != null
      ? Number(patch.irsaliye_guncelleme_sayisi)
      : row.irsaliye_guncelleme_sayisi;
  const irz =
    patch.irsaliye_guncelleme_zaman != null
      ? String(patch.irsaliye_guncelleme_zaman)
      : row.irsaliye_guncelleme_zaman;
  const kb =
    patch.mikro_kabul_zaman != null
      ? String(patch.mikro_kabul_zaman)
      : row.mikro_kabul_zaman;

  patchMetaStmt.run(
    Number.isFinite(irs) ? irs : 0,
    irz || "",
    kb || "",
    now,
    kk,
    g,
  );
  return true;
}

/**
 * İrsaliyeden/AlımSatım sonrası oluşan evrak özetini kalıcı sakla.
 * @param {{
 *   kullanici_kodu: string,
 *   kaynak_endpoint: string,
 *   evrak_guid: string,
 *   evrakno_seri?: string,
 *   evrakno_sira?: string | number,
 *   fatura_belge_no?: string,
 *   irsaliyeNos?: string[],
 * }} row
 */
export function kabulEvrakKaydet(row) {
  const now = new Date().toISOString();
  const kullaniciKodu = String(row?.kullanici_kodu ?? "").trim();
  const kaynak = String(row?.kaynak_endpoint ?? "").trim();
  const guid = String(row?.evrak_guid ?? "").trim();
  if (!kullaniciKodu || !kaynak || !guid) {
    throw new Error("kabulEvrakKaydet: kullanici_kodu, kaynak_endpoint, evrak_guid zorunlu");
  }
  const irsaliyeNos = Array.isArray(row?.irsaliyeNos)
    ? row.irsaliyeNos.map((x) => String(x ?? "").trim()).filter(Boolean)
    : [];
  kabulEvrakUpsertStmt.run({
    kullanici_kodu: kullaniciKodu,
    kaynak_endpoint: kaynak,
    evrak_guid: guid,
    evrakno_seri: String(row?.evrakno_seri ?? "").trim(),
    evrakno_sira: String(row?.evrakno_sira ?? "").trim(),
    fatura_belge_no: String(row?.fatura_belge_no ?? "").trim(),
    irsaliye_json: JSON.stringify(irsaliyeNos),
    olusturma_zaman: now,
    guncelleme_zaman: now,
  });
}
