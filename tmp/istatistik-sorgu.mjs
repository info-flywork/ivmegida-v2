import { DatabaseSync } from "node:sqlite";
import path from "path";
import { fileURLToPath } from "url";
import { arsivListeKabulEdilenTarih } from "../faturaArsivDb.mjs";
import { istanbulTarihAralikUtc } from "../gunlukKabulRaporu.mjs";

const dbPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "fatura-arsiv.db");
const db = new DatabaseSync(dbPath);

const hedefler = ["M012026000022559", "M012026000024689", "M012026000024692"];

console.log("=== HEDEF FATURALAR ===");
for (const no of hedefler) {
  const row = db.prepare(`
    SELECT guid, e_fatura_id, cari_unvan, issue_date_iso, sube_adi,
           mikro_kabul_zaman, irsaliye_guncelleme_sayisi, genis_detay_json
    FROM fatura_arsiv WHERE e_fatura_id = ?
  `).get(no);
  console.log("\n---", no, "---");
  if (!row) { console.log("BULUNAMADI"); continue; }
  console.log({
    guid: row.guid,
    sube: row.sube_adi,
    issue: row.issue_date_iso,
    kabul: row.mikro_kabul_zaman,
    irsGunc: row.irsaliye_guncelleme_sayisi,
  });
  try {
    const det = JSON.parse(row.genis_detay_json || "{}");
    console.log("genisDetay keys:", Object.keys(det));
    if (det.kabulRaporu) console.log("kabulRaporu:", JSON.stringify(det.kabulRaporu).slice(0, 800));
    if (det.kabulSonuc) console.log("kabulSonuc:", JSON.stringify(det.kabulSonuc).slice(0, 800));
    if (det.jumpBaglama) console.log("jumpBaglama:", JSON.stringify(det.jumpBaglama).slice(0, 800));
    if (det.hata) console.log("hata:", det.hata);
    if (det.kabulHata) console.log("kabulHata:", det.kabulHata);
  } catch (e) { console.log("json parse err", e.message); }
}

console.log("\n=== AĞUSTOS 2026 İSTATİSTİK ===");
const { startIso, endIso } = istanbulTarihAralikUtc("2026-08-01", "2026-08-31");
const agustos = arsivListeKabulEdilenTarih("SRV", startIso, endIso);

let jumpOk = 0, jumpFail = 0, jumpYok = 0, jumpBilinmiyor = 0;
let hataTipleri = {};
const hataliFaturalar = [];

for (const f of agustos) {
  let det = {};
  try { det = JSON.parse(String(f.genis_detay_json || "{}")); } catch {}
  const jb = det.jumpBaglama || det.kabulSonuc?.jumpBaglama || det.kabulRaporu?.jumpBaglama;
  const durum = jb?.durum || jb?.sonuc || det.jumpDurum;
  if (durum === "basarili" || durum === "ok" || jb?.basarili === true) jumpOk++;
  else if (durum === "hata" || durum === "basarisiz" || jb?.basarili === false) {
    jumpFail++;
    const h = jb?.hata || jb?.mesaj || det.hataOzeti || "bilinmeyen";
    hataTipleri[h] = (hataTipleri[h] || 0) + 1;
    hataliFaturalar.push({ no: f.e_fatura_id, hata: String(h).slice(0, 120) });
  } else if (!jb) jumpYok++;
  else jumpBilinmiyor++;
}

console.log("kabul edilen toplam:", agustos.length);
console.log("jump basarili:", jumpOk, "jump hata:", jumpFail, "jump kayit yok:", jumpYok, "bilinmiyor:", jumpBilinmiyor);
console.log("hata tipleri:", hataTipleri);
console.log("hatali ornekler:", hataliFaturalar.slice(0, 15));

console.log("\n=== GENEL ARŞIV ===");
const genel = db.prepare(`
  SELECT
    COUNT(*) toplam,
    SUM(CASE WHEN mikro_kabul_zaman IS NOT NULL AND TRIM(CAST(mikro_kabul_zaman AS TEXT)) != '' THEN 1 ELSE 0 END) kabul,
    SUM(CASE WHEN mikro_kabul_zaman IS NULL OR TRIM(CAST(mikro_kabul_zaman AS TEXT)) = '' THEN 1 ELSE 0 END) kabulsuz
  FROM fatura_arsiv WHERE kullanici_kodu = 'SRV'
`).get();
console.log(genel);

console.log("\n=== genis_detay örnek yapı ===");
const ornek = db.prepare(`
  SELECT e_fatura_id, genis_detay_json FROM fatura_arsiv
  WHERE genis_detay_json IS NOT NULL AND LENGTH(genis_detay_json) > 10
  ORDER BY guncelleme_zaman DESC LIMIT 3
`).all();
for (const o of ornek) {
  try {
    const d = JSON.parse(o.genis_detay_json);
    console.log(o.e_fatura_id, Object.keys(d));
  } catch {}
}

console.log("\n=== kabul_evraklari ===");
const evrak = db.prepare("SELECT COUNT(*) c FROM kabul_evraklari WHERE kullanici_kodu='SRV'").get();
console.log("evrak sayisi", evrak);
