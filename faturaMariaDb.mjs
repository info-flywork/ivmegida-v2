/**
 * MariaDB — işlenen fatura arşivi (SQLite arşive ek; istemci akışı aynı).
 * .env: MARIADB_HOST, MARIADB_PORT, MARIADB_USER, MARIADB_PASSWORD, MARIADB_DATABASE
 */
import mysql from "mysql2/promise";

/** @type {import("mysql2/promise").Pool | null} */
let pool = null;
let semaHazir = false;

/** @returns {boolean} */
export function faturaMariaDbYapilandirildiMi() {
  const host = String(process.env.MARIADB_HOST ?? "").trim();
  const user = String(process.env.MARIADB_USER ?? "").trim();
  const pass = String(process.env.MARIADB_PASSWORD ?? "");
  const db = String(process.env.MARIADB_DATABASE ?? "").trim();
  return Boolean(host && user && pass && db);
}

function poolAl() {
  if (!faturaMariaDbYapilandirildiMi()) return null;
  if (!pool) {
    pool = mysql.createPool({
      host: String(process.env.MARIADB_HOST ?? "").trim(),
      port: Number(process.env.MARIADB_PORT ?? 3306) || 3306,
      user: String(process.env.MARIADB_USER ?? "").trim(),
      password: String(process.env.MARIADB_PASSWORD ?? ""),
      database: String(process.env.MARIADB_DATABASE ?? "").trim(),
      waitForConnections: true,
      connectionLimit: 6,
      charset: "utf8mb4",
      connectTimeout: 15000,
    });
  }
  return pool;
}

/** @returns {Promise<boolean>} */
export async function faturaMariaDbAktifMi() {
  if (!faturaMariaDbYapilandirildiMi()) return false;
  try {
    await faturaMariaDbSemasiniOlustur();
    return true;
  } catch (e) {
    console.warn("[ivmegida][fatura-db] MariaDB bağlantısı yok:", e?.message || e);
    return false;
  }
}

/** @returns {Promise<void>} */
export async function faturaMariaDbSemasiniOlustur() {
  const p = poolAl();
  if (!p) throw new Error("MariaDB yapılandırması eksik.");
  if (semaHazir) return;

  await p.query(`
    CREATE TABLE IF NOT EXISTS fatura_arsiv (
      kullanici_kodu VARCHAR(64) NOT NULL,
      guid VARCHAR(64) NOT NULL,
      e_fatura_id VARCHAR(64) DEFAULT NULL,
      cari_unvan VARCHAR(512) DEFAULT NULL,
      fatura_tipi VARCHAR(128) DEFAULT NULL,
      issue_date_iso VARCHAR(16) DEFAULT NULL,
      sube_adi VARCHAR(256) DEFAULT NULL,
      kalem_sayisi INT NOT NULL DEFAULT 0,
      irsaliye_var TINYINT(1) NOT NULL DEFAULT 0,
      irsaliye_sayisi INT NOT NULL DEFAULT 0,
      irsaliye_durumu VARCHAR(24) NOT NULL DEFAULT 'irsaliyesiz',
      kalemler_json LONGTEXT,
      irsaliyeler_json LONGTEXT,
      siparisler_json LONGTEXT,
      legal_monetary_json LONGTEXT,
      kaynak VARCHAR(64) DEFAULT NULL,
      xml_metin LONGTEXT,
      genis_detay_json LONGTEXT,
      irsaliye_guncelleme_sayisi INT NOT NULL DEFAULT 0,
      irsaliye_guncelleme_zaman VARCHAR(40) DEFAULT NULL,
      mikro_kabul_zaman VARCHAR(40) DEFAULT NULL,
      olusturma_zaman DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      guncelleme_zaman DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (kullanici_kodu, guid),
      KEY idx_fatura_kullanici_guncelleme (kullanici_kodu, guncelleme_zaman DESC),
      KEY idx_fatura_irsaliye_durumu (kullanici_kodu, irsaliye_durumu),
      KEY idx_fatura_efatura (kullanici_kodu, e_fatura_id),
      KEY idx_fatura_kabul (kullanici_kodu, mikro_kabul_zaman)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  semaHazir = true;
}

/**
 * @param {unknown} v
 * @returns {unknown[]}
 */
function diziGuvenli(v) {
  return Array.isArray(v) ? v : [];
}

/**
 * @param {unknown} v
 */
function jsonStringGuvenli(v, bos = "[]") {
  try {
    return JSON.stringify(v ?? (bos === "[]" ? [] : {}));
  } catch {
    return bos;
  }
}

/**
 * @param {Record<string, unknown>} row
 */
export async function faturaMariaUpsert(row) {
  const p = poolAl();
  if (!p) return false;
  await faturaMariaDbSemasiniOlustur();

  const kk = String(row.kullanici_kodu ?? row.kullaniciKodu ?? "").trim();
  const guid = String(row.guid ?? "").trim();
  if (!kk || !guid) throw new Error("kullanici_kodu ve guid zorunlu");

  const [mevcutRows] = await p.query(
    `SELECT * FROM fatura_arsiv WHERE kullanici_kodu = ? AND guid = ? LIMIT 1`,
    [kk, guid],
  );
  const mevcut = /** @type {Record<string, unknown> | undefined} */ (
    /** @type {unknown[]} */ (mevcutRows)[0]
  );

  let kalemler = diziGuvenli(row.kalemler);
  if (!kalemler.length && mevcut?.kalemler_json) {
    try {
      const prev = JSON.parse(String(mevcut.kalemler_json));
      if (Array.isArray(prev) && prev.length) kalemler = prev;
    } catch {
      /* */
    }
  }

  let irsaliyeler = diziGuvenli(row.irsaliyeler);
  if (!irsaliyeler.length && mevcut?.irsaliyeler_json) {
    try {
      const prev = JSON.parse(String(mevcut.irsaliyeler_json));
      if (Array.isArray(prev) && prev.length) irsaliyeler = prev;
    } catch {
      /* */
    }
  }

  let siparisler = diziGuvenli(row.siparisler);
  if (!siparisler.length && mevcut?.siparisler_json) {
    try {
      const prev = JSON.parse(String(mevcut.siparisler_json));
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
    mevcut?.legal_monetary_json
  ) {
    try {
      const prev = JSON.parse(String(mevcut.legal_monetary_json));
      if (prev && typeof prev === "object" && Object.keys(prev).length)
        legalMonetary = /** @type {Record<string, unknown>} */ (prev);
    } catch {
      /* */
    }
  }

  const irsaliyeSayisi = irsaliyeler.length;
  const irsaliyeVar = irsaliyeSayisi > 0 ? 1 : 0;
  const irsaliyeDurumu = irsaliyeVar ? "irsaliyeli" : "irsaliyesiz";

  const eFatura =
    String(row.e_fatura_id ?? row.eFaturaID ?? "").trim() ||
    String(mevcut?.e_fatura_id ?? "").trim();
  const cariUnvan =
    String(row.cari_unvan ?? row.cariUnvan ?? "").trim() ||
    String(mevcut?.cari_unvan ?? "").trim();
  const faturaTipi =
    String(row.fatura_tipi ?? row.faturaTipi ?? "").trim() ||
    String(mevcut?.fatura_tipi ?? "").trim();
  const issueIso =
    String(row.issue_date_iso ?? row.issueDateIso ?? "").trim() ||
    String(mevcut?.issue_date_iso ?? "").trim();
  const subeAdi =
    String(row.sube_adi ?? row.subeAdi ?? "").trim() ||
    String(mevcut?.sube_adi ?? "").trim();
  const kaynak =
    String(row.kaynak ?? "").trim() || String(mevcut?.kaynak ?? "").trim();

  const xmlGelen =
    row.xml_metin ?? row.xmlMetin ?? (row.xml != null ? row.xml : undefined);
  let xmlMetin = "";
  if (typeof xmlGelen === "string" && xmlGelen.trim()) {
    xmlMetin = xmlGelen;
  } else if (
    mevcut?.xml_metin != null &&
    String(mevcut.xml_metin).trim()
  ) {
    xmlMetin = String(mevcut.xml_metin);
  }

  /** @type {Record<string, unknown>} */
  let prevGenis = {};
  if (mevcut?.genis_detay_json) {
    try {
      prevGenis = JSON.parse(String(mevcut.genis_detay_json));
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
  genisBirlesik._mariaGuncelleme = new Date().toISOString();

  const irSay =
    row.irsaliye_guncelleme_sayisi != null
      ? Number(row.irsaliye_guncelleme_sayisi)
      : row.irsaliyeGuncellemeSayisi != null
        ? Number(row.irsaliyeGuncellemeSayisi)
        : mevcut?.irsaliye_guncelleme_sayisi != null
          ? Number(mevcut.irsaliye_guncelleme_sayisi)
          : 0;

  const irZaman =
    row.irsaliye_guncelleme_zaman != null
      ? String(row.irsaliye_guncelleme_zaman)
      : row.irsaliyeGuncellemeZaman != null
        ? String(row.irsaliyeGuncellemeZaman)
        : mevcut?.irsaliye_guncelleme_zaman != null
          ? String(mevcut.irsaliye_guncelleme_zaman)
          : "";

  const kbZaman =
    row.mikro_kabul_zaman != null
      ? String(row.mikro_kabul_zaman)
      : row.mikroKabulZaman != null
        ? String(row.mikroKabulZaman)
        : mevcut?.mikro_kabul_zaman != null
          ? String(mevcut.mikro_kabul_zaman)
          : "";

  await p.query(
    `INSERT INTO fatura_arsiv (
      kullanici_kodu, guid, e_fatura_id, cari_unvan, fatura_tipi, issue_date_iso, sube_adi,
      kalem_sayisi, irsaliye_var, irsaliye_sayisi, irsaliye_durumu,
      kalemler_json, irsaliyeler_json, siparisler_json, legal_monetary_json,
      kaynak, xml_metin, genis_detay_json,
      irsaliye_guncelleme_sayisi, irsaliye_guncelleme_zaman, mikro_kabul_zaman
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      e_fatura_id = VALUES(e_fatura_id),
      cari_unvan = VALUES(cari_unvan),
      fatura_tipi = VALUES(fatura_tipi),
      issue_date_iso = VALUES(issue_date_iso),
      sube_adi = VALUES(sube_adi),
      kalem_sayisi = VALUES(kalem_sayisi),
      irsaliye_var = VALUES(irsaliye_var),
      irsaliye_sayisi = VALUES(irsaliye_sayisi),
      irsaliye_durumu = VALUES(irsaliye_durumu),
      kalemler_json = VALUES(kalemler_json),
      irsaliyeler_json = VALUES(irsaliyeler_json),
      siparisler_json = VALUES(siparisler_json),
      legal_monetary_json = VALUES(legal_monetary_json),
      kaynak = COALESCE(VALUES(kaynak), kaynak),
      xml_metin = IF(CHAR_LENGTH(VALUES(xml_metin)) > 0, VALUES(xml_metin), xml_metin),
      genis_detay_json = VALUES(genis_detay_json),
      irsaliye_guncelleme_sayisi = VALUES(irsaliye_guncelleme_sayisi),
      irsaliye_guncelleme_zaman = VALUES(irsaliye_guncelleme_zaman),
      mikro_kabul_zaman = VALUES(mikro_kabul_zaman),
      guncelleme_zaman = CURRENT_TIMESTAMP`,
    [
      kk,
      guid,
      eFatura || null,
      cariUnvan || null,
      faturaTipi || null,
      issueIso || null,
      subeAdi || null,
      kalemler.length,
      irsaliyeVar,
      irsaliyeSayisi,
      irsaliyeDurumu,
      jsonStringGuvenli(kalemler),
      jsonStringGuvenli(irsaliyeler),
      jsonStringGuvenli(siparisler),
      jsonStringGuvenli(legalMonetary, "{}"),
      kaynak || null,
      xmlMetin || null,
      jsonStringGuvenli(genisBirlesik, "{}"),
      Number.isFinite(irSay) ? irSay : 0,
      irZaman || null,
      kbZaman || null,
    ],
  );

  return true;
}
