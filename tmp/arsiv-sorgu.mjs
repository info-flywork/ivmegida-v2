import { DatabaseSync } from "node:sqlite";
import path from "path";
import { fileURLToPath } from "url";

const dbPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "fatura-arsiv.db");
const db = new DatabaseSync(dbPath);

const total = db.prepare("SELECT COUNT(*) AS c FROM fatura_arsiv").get();
console.log("toplam kayit", total);

const users = db.prepare("SELECT kullanici_kodu, COUNT(*) c FROM fatura_arsiv GROUP BY kullanici_kodu").all();
console.log("kullanicilar", users);

const kabul = db.prepare(`
  SELECT COUNT(*) c FROM fatura_arsiv
  WHERE mikro_kabul_zaman IS NOT NULL AND TRIM(CAST(mikro_kabul_zaman AS TEXT)) != ''
`).get();
console.log("kabul toplam", kabul);

const aug = db.prepare(`
  SELECT COUNT(*) c FROM fatura_arsiv
  WHERE mikro_kabul_zaman IS NOT NULL AND TRIM(CAST(mikro_kabul_zaman AS TEXT)) != ''
    AND mikro_kabul_zaman >= '2026-08-01T00:00:00+03:00'
    AND mikro_kabul_zaman < '2026-09-01T00:00:00+03:00'
`).get();
console.log("agustos kabul (iso)", aug);

const sampleKabul = db.prepare(`
  SELECT mikro_kabul_zaman, e_fatura_id, cari_unvan, kullanici_kodu
  FROM fatura_arsiv
  WHERE mikro_kabul_zaman IS NOT NULL AND TRIM(CAST(mikro_kabul_zaman AS TEXT)) != ''
  ORDER BY mikro_kabul_zaman DESC
  LIMIT 10
`).all();
console.log("son kabul ornekleri", sampleKabul);

const yore = db.prepare(`
  SELECT COUNT(*) c FROM fatura_arsiv
  WHERE mikro_kabul_zaman IS NOT NULL AND TRIM(CAST(mikro_kabul_zaman AS TEXT)) != ''
    AND (LOWER(cari_unvan) LIKE '%yöre%' OR LOWER(cari_unvan) LIKE '%yore%')
`).get();
console.log("yore kabul toplam", yore);
