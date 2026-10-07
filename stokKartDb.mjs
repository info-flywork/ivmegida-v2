/**
 * MariaDB — Mikro stok kartı önbelleği (tampon).
 * .env: MARIADB_HOST, MARIADB_PORT, MARIADB_USER, MARIADB_PASSWORD, MARIADB_DATABASE
 */
import mysql from "mysql2/promise";
import { stokKoduEslestirmeVaryantlari } from "./stokKartEngel.mjs";

/** @type {import("mysql2/promise").Pool | null} */
let pool = null;
let semaHazir = false;

/** @returns {boolean} */
export function stokKartDbYapilandirildiMi() {
  const host = String(process.env.MARIADB_HOST ?? "").trim();
  const user = String(process.env.MARIADB_USER ?? "").trim();
  const pass = String(process.env.MARIADB_PASSWORD ?? "");
  const db = String(process.env.MARIADB_DATABASE ?? "").trim();
  return Boolean(host && user && pass && db);
}

function poolAl() {
  if (!stokKartDbYapilandirildiMi()) return null;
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
export async function stokKartDbAktifMi() {
  if (!stokKartDbYapilandirildiMi()) return false;
  try {
    await stokKartDbSemasiniOlustur();
    return true;
  } catch (e) {
    console.warn("[ivmegida][stok-db] MariaDB bağlantısı yok:", e?.message || e);
    return false;
  }
}

/** @returns {Promise<void>} */
export async function stokKartDbSemasiniOlustur() {
  const p = poolAl();
  if (!p) throw new Error("MariaDB yapılandırması eksik.");
  if (semaHazir) return;

  await p.query(`
    CREATE TABLE IF NOT EXISTS stok_kartlari (
      firma_kodu VARCHAR(32) NOT NULL,
      calisma_yili SMALLINT NOT NULL,
      sto_kod VARCHAR(64) NOT NULL,
      sto_guid VARCHAR(36) DEFAULT NULL,
      sto_isim VARCHAR(512) DEFAULT NULL,
      sto_kisa_ismi VARCHAR(256) DEFAULT NULL,
      sto_birim1_ad VARCHAR(32) DEFAULT NULL,
      bar_kodu VARCHAR(64) DEFAULT NULL,
      sto_perakende_vergi SMALLINT DEFAULT NULL,
      sto_toptan_vergi SMALLINT DEFAULT NULL,
      sto_standartmaliyet DECIMAL(18, 6) DEFAULT NULL,
      sto_pasif_fl TINYINT(1) DEFAULT NULL,
      sto_anagrup_kod VARCHAR(8) DEFAULT NULL,
      ozet_json JSON DEFAULT NULL,
      olusturma_zaman DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      guncelleme_zaman DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (firma_kodu, calisma_yili, sto_kod),
      KEY idx_stok_bar (firma_kodu, calisma_yili, bar_kodu),
      KEY idx_stok_guid (sto_guid),
      KEY idx_stok_guncelleme (firma_kodu, calisma_yili, guncelleme_zaman)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS stok_kart_meta (
      firma_kodu VARCHAR(32) NOT NULL,
      calisma_yili SMALLINT NOT NULL,
      kayit_sayisi INT NOT NULL DEFAULT 0,
      son_tam_senkron DATETIME DEFAULT NULL,
      son_artim_senkron DATETIME DEFAULT NULL,
      PRIMARY KEY (firma_kodu, calisma_yili)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  semaHazir = true;
}

/**
 * @param {unknown} o
 * @returns {Record<string, unknown>}
 */
function ozetSatirDbKaydina(o) {
  const r = o && typeof o === "object" ? /** @type {Record<string, unknown>} */ (o) : {};
  const sto_kod = String(r.sto_kod ?? "").trim();
  if (!sto_kod) return null;

  const perv = r.sto_perakende_vergi;
  const topt = r.sto_toptan_vergi;
  const mal = r.sto_standartmaliyet;
  const pf = r.sto_pasif_fl;

  /** @type {Record<string, unknown>} */
  const ozet = {
    sto_kod,
    sto_Guid: String(r.sto_Guid ?? r.sto_guid ?? "").trim() || null,
    sto_isim: String(r.sto_isim ?? "").trim() || null,
    sto_kisa_ismi: String(r.sto_kisa_ismi ?? "").trim() || null,
    sto_birim1_ad: String(r.sto_birim1_ad ?? "").trim() || null,
    bar_kodu: String(r.bar_kodu ?? "").trim() || null,
    sto_perakende_vergi:
      perv != null && Number.isFinite(Number(perv)) ? Math.round(Number(perv)) : null,
    sto_toptan_vergi:
      topt != null && Number.isFinite(Number(topt)) ? Math.round(Number(topt)) : null,
    sto_standartmaliyet:
      mal != null && Number.isFinite(Number(mal)) ? Number(mal) : null,
    sto_pasif_fl:
      typeof pf === "boolean" ? (pf ? 1 : 0) : pf === 1 || pf === 0 ? Number(pf) : null,
    sto_anagrup_kod: String(r.sto_anagrup_kod ?? "").trim() || null,
  };

  return ozet;
}

/**
 * @param {string} firmaKodu
 * @param {number} calismaYili
 */
export async function stokKartlariSay(firmaKodu, calismaYili) {
  const p = poolAl();
  if (!p) return 0;
  await stokKartDbSemasiniOlustur();
  const fk = String(firmaKodu ?? "").trim();
  const cy = Number(calismaYili) || new Date().getFullYear();
  const [rows] = await p.query(
    `SELECT COUNT(*) AS c FROM stok_kartlari WHERE firma_kodu = ? AND calisma_yili = ?`,
    [fk, cy],
  );
  const row = /** @type {{ c?: unknown }[]} */ (rows)[0];
  return Number(row?.c ?? 0) || 0;
}

/**
 * @param {string} firmaKodu
 * @param {number} calismaYili
 * @returns {Promise<Record<string, unknown>[]>}
 */
/**
 * @param {Record<string, unknown>} row
 */
function stokKartSatirOzetMap(row) {
  const pf = row.sto_pasif_fl;
  return {
    sto_kod: String(row.sto_kod ?? "").trim(),
    sto_Guid: String(row.sto_guid ?? row.sto_Guid ?? "").trim() || undefined,
    sto_isim: String(row.sto_isim ?? "").trim() || undefined,
    sto_kisa_ismi: String(row.sto_kisa_ismi ?? "").trim() || undefined,
    sto_birim1_ad: String(row.sto_birim1_ad ?? "").trim() || undefined,
    bar_kodu: String(row.bar_kodu ?? "").trim() || undefined,
    sto_perakende_vergi:
      row.sto_perakende_vergi != null ? Number(row.sto_perakende_vergi) : null,
    sto_toptan_vergi:
      row.sto_toptan_vergi != null ? Number(row.sto_toptan_vergi) : null,
    sto_standartmaliyet:
      row.sto_standartmaliyet != null ? Number(row.sto_standartmaliyet) : null,
    sto_pasif_fl: pf === 1 || pf === true ? true : pf === 0 || pf === false ? false : null,
    sto_anagrup_kod: String(row.sto_anagrup_kod ?? "").trim() || undefined,
  };
}

export async function stokKartlariListeOzet(firmaKodu, calismaYili) {
  const p = poolAl();
  if (!p) return [];
  await stokKartDbSemasiniOlustur();
  const fk = String(firmaKodu ?? "").trim();
  const cy = Number(calismaYili) || new Date().getFullYear();
  const [rows] = await p.query(
    `SELECT sto_kod, sto_guid, sto_isim, sto_kisa_ismi, sto_birim1_ad, bar_kodu,
            sto_perakende_vergi, sto_toptan_vergi, sto_standartmaliyet, sto_pasif_fl, sto_anagrup_kod
     FROM stok_kartlari
     WHERE firma_kodu = ? AND calisma_yili = ?
     ORDER BY sto_kod`,
    [fk, cy],
  );
  return /** @type {Record<string, unknown>[]} */ (rows).map((row) =>
    stokKartSatirOzetMap(row),
  );
}

/**
 * Yerel tamponda sto_kod veya bar_kodu ile tek kart bul.
 * @param {string} firmaKodu
 * @param {number} calismaYili
 * @param {string} kodVeyaBarkod
 * @returns {Promise<Record<string, unknown> | null>}
 */
export async function stokKartKodVeyaBarkodBul(
  firmaKodu,
  calismaYili,
  kodVeyaBarkod,
) {
  const ham = String(kodVeyaBarkod ?? "").trim();
  if (!ham) return null;
  const varyantlar = [...stokKoduEslestirmeVaryantlari(ham)];
  if (!varyantlar.length) return null;
  const p = poolAl();
  if (!p) return null;
  await stokKartDbSemasiniOlustur();
  const fk = String(firmaKodu ?? "").trim();
  const cy = Number(calismaYili) || new Date().getFullYear();
  const ph = varyantlar.map(() => "?").join(", ");
  const [rows] = await p.query(
    `SELECT sto_kod, sto_guid, sto_isim, sto_kisa_ismi, sto_birim1_ad, bar_kodu,
            sto_perakende_vergi, sto_toptan_vergi, sto_standartmaliyet, sto_pasif_fl, sto_anagrup_kod
     FROM stok_kartlari
     WHERE firma_kodu = ? AND calisma_yili = ?
       AND (
         UPPER(sto_kod) IN (${ph})
         OR UPPER(IFNULL(bar_kodu, '')) IN (${ph})
       )
     LIMIT 8`,
    [fk, cy, ...varyantlar, ...varyantlar],
  );
  const liste = /** @type {Record<string, unknown>[]} */ (rows);
  if (!liste.length) return null;
  const istenen = new Set(varyantlar);
  const exactKod = liste.find((r) =>
    istenen.has(String(r.sto_kod ?? "").trim().toLocaleUpperCase("tr-TR")),
  );
  const exactHam = liste.find(
    (r) => String(r.sto_kod ?? "").trim().toLocaleUpperCase("tr-TR") ===
      ham.toLocaleUpperCase("tr-TR"),
  );
  return stokKartSatirOzetMap(exactHam || exactKod || liste[0]);
}

/**
 * Ürün adı birebir (boşluklar sade) uyan kartlar. Yeni kart açmadan önce seçim listesi.
 * @param {string} firmaKodu
 * @param {number} calismaYili
 * @param {string} urunAdi
 * @returns {Promise<Record<string, unknown>[]>}
 */
export async function stokKartIsimleBul(firmaKodu, calismaYili, urunAdi) {
  const ad = String(urunAdi ?? "").replace(/\s+/g, " ").trim();
  if (ad.length < 3) return [];
  const p = poolAl();
  if (!p) return [];
  await stokKartDbSemasiniOlustur();
  const fk = String(firmaKodu ?? "").trim();
  const cy = Number(calismaYili) || new Date().getFullYear();
  const [rows] = await p.query(
    `SELECT sto_kod, sto_guid, sto_isim, sto_kisa_ismi, sto_birim1_ad, bar_kodu,
            sto_perakende_vergi, sto_toptan_vergi, sto_standartmaliyet, sto_pasif_fl, sto_anagrup_kod
     FROM stok_kartlari
     WHERE firma_kodu = ? AND calisma_yili = ?
       AND (
         UPPER(TRIM(sto_isim)) = UPPER(?)
         OR UPPER(TRIM(IFNULL(sto_kisa_ismi, ''))) = UPPER(?)
       )
     LIMIT 8`,
    [fk, cy, ad, ad],
  );
  return /** @type {Record<string, unknown>[]} */ (rows).map((row) =>
    stokKartSatirOzetMap(row),
  );
}

/**
 * @param {string} firmaKodu
 * @param {number} calismaYili
 */
export async function stokKartMetaGet(firmaKodu, calismaYili) {
  const p = poolAl();
  if (!p) return null;
  await stokKartDbSemasiniOlustur();
  const fk = String(firmaKodu ?? "").trim();
  const cy = Number(calismaYili) || new Date().getFullYear();
  const [rows] = await p.query(
    `SELECT kayit_sayisi, son_tam_senkron, son_artim_senkron
     FROM stok_kart_meta WHERE firma_kodu = ? AND calisma_yili = ?`,
    [fk, cy],
  );
  return /** @type {Record<string, unknown> | undefined} */ (rows)[0] ?? null;
}

/**
 * @param {Date | string | null | undefined} dt
 */
export function tarihBugunMu(dt) {
  if (dt == null) return false;
  const d = dt instanceof Date ? dt : new Date(dt);
  if (Number.isNaN(d.getTime())) return false;
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

/**
 * Bugün (sunucu takvimi) artımlı veya tam stok senkronu yapıldı mı?
 * @param {string} firmaKodu
 * @param {number} calismaYili
 */
export async function stokKartBugunSenkronMu(firmaKodu, calismaYili) {
  const meta = await stokKartMetaGet(firmaKodu, calismaYili);
  if (!meta) return false;
  return (
    tarihBugunMu(meta.son_artim_senkron) || tarihBugunMu(meta.son_tam_senkron)
  );
}

/**
 * @param {string} firmaKodu
 * @param {number} calismaYili
 */
export async function stokKartlariDbKodSeti(firmaKodu, calismaYili) {
  const liste = await stokKartlariListeOzet(firmaKodu, calismaYili);
  const set = new Set();
  for (const r of liste) {
    const k = String(r.sto_kod ?? "")
      .trim()
      .toLocaleUpperCase("tr-TR");
    if (k) set.add(k);
  }
  return set;
}

/**
 * Günlük senkron tamamlandı işareti (eksik eklenmese bile).
 * @param {string} firmaKodu
 * @param {number} calismaYili
 */
export async function stokKartGunlukSenkronIsaretle(firmaKodu, calismaYili) {
  await stokKartMetaGuncelle(firmaKodu, calismaYili, {
    sonArtimSenkron: new Date(),
  });
}

/**
 * @param {string} firmaKodu
 * @param {number} calismaYili
 * @param {{ kayitSayisi?: number, sonTamSenkron?: Date | string | null, sonArtimSenkron?: Date | string | null }} patch
 */
export async function stokKartMetaGuncelle(firmaKodu, calismaYili, patch = {}) {
  const p = poolAl();
  if (!p) return;
  await stokKartDbSemasiniOlustur();
  const fk = String(firmaKodu ?? "").trim();
  const cy = Number(calismaYili) || new Date().getFullYear();
  const say =
    patch.kayitSayisi != null
      ? Number(patch.kayitSayisi)
      : await stokKartlariSay(fk, cy);
  const tam =
    patch.sonTamSenkron === undefined
      ? null
      : patch.sonTamSenkron
        ? new Date(patch.sonTamSenkron)
        : null;
  const artim =
    patch.sonArtimSenkron === undefined
      ? null
      : patch.sonArtimSenkron
        ? new Date(patch.sonArtimSenkron)
        : null;

  const mevcut = await stokKartMetaGet(fk, cy);
  await p.query(
    `INSERT INTO stok_kart_meta (firma_kodu, calisma_yili, kayit_sayisi, son_tam_senkron, son_artim_senkron)
     VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       kayit_sayisi = VALUES(kayit_sayisi),
       son_tam_senkron = COALESCE(VALUES(son_tam_senkron), son_tam_senkron),
       son_artim_senkron = COALESCE(VALUES(son_artim_senkron), son_artim_senkron)`,
    [
      fk,
      cy,
      Number.isFinite(say) ? say : 0,
      tam ?? mevcut?.son_tam_senkron ?? null,
      artim ?? mevcut?.son_artim_senkron ?? null,
    ],
  );
}

/**
 * @param {string} firmaKodu
 * @param {number} calismaYili
 * @param {unknown} ozetHam
 */
export async function stokKartOzetUpsert(firmaKodu, calismaYili, ozetHam) {
  const ozet = ozetSatirDbKaydina(ozetHam);
  if (!ozet) return false;
  await stokKartlariTopluUpsert(firmaKodu, calismaYili, [ozet], {
    artimSenkron: true,
  });
  return true;
}

/**
 * @param {string} firmaKodu
 * @param {number} calismaYili
 * @param {unknown[]} ozetListe
 * @param {{ artimSenkron?: boolean, tamSenkron?: boolean }} [sec]
 */
export async function stokKartlariTopluUpsert(
  firmaKodu,
  calismaYili,
  ozetListe,
  sec = {},
) {
  const p = poolAl();
  if (!p || !Array.isArray(ozetListe) || ozetListe.length === 0) return 0;
  await stokKartDbSemasiniOlustur();

  const fk = String(firmaKodu ?? "").trim();
  const cy = Number(calismaYili) || new Date().getFullYear();
  /** @type {Map<string, Record<string, unknown>>} */
  const benzersiz = new Map();
  for (const ham of ozetListe) {
    const o = ozetSatirDbKaydina(ham);
    if (!o) continue;
    benzersiz.set(String(o.sto_kod).trim(), o);
  }
  if (benzersiz.size === 0) return 0;

  const sql = `
    INSERT INTO stok_kartlari (
      firma_kodu, calisma_yili, sto_kod, sto_guid, sto_isim, sto_kisa_ismi,
      sto_birim1_ad, bar_kodu, sto_perakende_vergi, sto_toptan_vergi,
      sto_standartmaliyet, sto_pasif_fl, sto_anagrup_kod, ozet_json
    ) VALUES ?
    ON DUPLICATE KEY UPDATE
      sto_guid = VALUES(sto_guid),
      sto_isim = VALUES(sto_isim),
      sto_kisa_ismi = VALUES(sto_kisa_ismi),
      sto_birim1_ad = VALUES(sto_birim1_ad),
      bar_kodu = VALUES(bar_kodu),
      sto_perakende_vergi = VALUES(sto_perakende_vergi),
      sto_toptan_vergi = VALUES(sto_toptan_vergi),
      sto_standartmaliyet = VALUES(sto_standartmaliyet),
      sto_pasif_fl = VALUES(sto_pasif_fl),
      sto_anagrup_kod = VALUES(sto_anagrup_kod),
      ozet_json = VALUES(ozet_json),
      guncelleme_zaman = CURRENT_TIMESTAMP
  `;

  /** @type {unknown[][]} */
  const values = [];
  for (const o of benzersiz.values()) {
    let ozetJson = null;
    try {
      ozetJson = JSON.stringify(o);
    } catch {
      ozetJson = null;
    }
    values.push([
      fk,
      cy,
      o.sto_kod,
      o.sto_Guid,
      o.sto_isim,
      o.sto_kisa_ismi,
      o.sto_birim1_ad,
      o.bar_kodu,
      o.sto_perakende_vergi,
      o.sto_toptan_vergi,
      o.sto_standartmaliyet,
      o.sto_pasif_fl,
      o.sto_anagrup_kod,
      ozetJson,
    ]);
  }

  const chunk = 200;
  for (let i = 0; i < values.length; i += chunk) {
    await p.query(sql, [values.slice(i, i + chunk)]);
  }

  const say = await stokKartlariSay(fk, cy);
  await stokKartMetaGuncelle(fk, cy, {
    kayitSayisi: say,
    ...(sec.tamSenkron ? { sonTamSenkron: new Date() } : {}),
    ...(sec.artimSenkron ? { sonArtimSenkron: new Date() } : {}),
  });

  return benzersiz.size;
}

/**
 * Firma/yıl için tüm stok kartlarını siler (tam yeniden yazım öncesi).
 * @param {string} firmaKodu
 * @param {number} calismaYili
 */
export async function stokKartlariTemizle(firmaKodu, calismaYili) {
  const p = poolAl();
  if (!p) return;
  await stokKartDbSemasiniOlustur();
  const fk = String(firmaKodu ?? "").trim();
  const cy = Number(calismaYili) || new Date().getFullYear();
  await p.query(
    `DELETE FROM stok_kartlari WHERE firma_kodu = ? AND calisma_yili = ?`,
    [fk, cy],
  );
  await stokKartMetaGuncelle(fk, cy, {
    kayitSayisi: 0,
    sonTamSenkron: null,
    sonArtimSenkron: null,
  });
}
