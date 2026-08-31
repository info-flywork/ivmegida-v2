import { DatabaseSync } from "node:sqlite";
import path from "path";
import { fileURLToPath } from "url";
import { arsivListeKabulEdilenTarih } from "../faturaArsivDb.mjs";
import { istanbulTarihAralikUtc } from "../gunlukKabulRaporu.mjs";

const dbPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "fatura-arsiv.db");
const db = new DatabaseSync(dbPath);

function parseDetay(json) {
  try { return JSON.parse(json || "{}"); } catch { return {}; }
}

const hedefler = ["M012026000022559", "M012026000024689", "M012026000024692"];
console.log("=== HEDEF DETAY ===");
for (const no of hedefler) {
  const row = db.prepare("SELECT genis_detay_json FROM fatura_arsiv WHERE e_fatura_id=?").get(no);
  const d = parseDetay(row?.genis_detay_json);
  console.log("\n", no);
  console.log("sqlUyariMetni:", d.sqlUyariMetni || "(yok)");
  console.log("sqlOzeti type:", typeof d.sqlOzeti, Array.isArray(d.sqlOzeti) ? "array" : "");
  if (typeof d.sqlOzeti === "string") console.log("sqlOzeti:", d.sqlOzeti.slice(0, 400));
  else if (d.sqlOzeti) console.log("sqlOzeti:", JSON.stringify(d.sqlOzeti).slice(0, 500));
  const rap = d.kabulRaporu?.metin || "";
  const uyarilar = rap.split("\n").filter(l => /uyarı|hata|fark|muhasebe|fiş|153|bağlan/i.test(l));
  console.log("rapor uyarilar:", uyarilar);
}

const { startIso, endIso } = istanbulTarihAralikUtc("2026-08-01", "2026-08-31");
const agustos = arsivListeKabulEdilenTarih("SRV", startIso, endIso);

let fiyatFark = 0, baglanamadi = 0, sqlUyari = 0, temiz = 0;
const fiyatFarkList = [];

for (const f of agustos) {
  const d = parseDetay(f.genis_detay_json);
  const rap = d.kabulRaporu?.metin || "";
  const sql = String(d.sqlUyariMetni || "");
  let sorun = false;
  if (/KDV dahil fark|tutar.*fark/i.test(rap)) {
    fiyatFark++;
    fiyatFarkList.push(f.e_fatura_id);
    sorun = true;
  }
  if (/bağlanamadı/i.test(rap)) { baglanamadi++; sorun = true; }
  if (sql.trim()) { sqlUyari++; sorun = true; }
  if (!sorun) temiz++;
}

console.log("\n=== AĞUSTOS KABUL KALİTE ===");
console.log({ toplam: agustos.length, uyariYok: temiz, fiyatFarkUyari: fiyatFark, baglanamadiUyari: baglanamadi, sqlUyari });
console.log("fiyat fark faturalar (" + fiyatFarkList.length + "):", fiyatFarkList.join(", "));

const genel = db.prepare(`
  SELECT COUNT(*) toplam,
    SUM(CASE WHEN mikro_kabul_zaman IS NOT NULL AND TRIM(CAST(mikro_kabul_zaman AS TEXT)) != '' THEN 1 ELSE 0 END) kabul
  FROM fatura_arsiv WHERE kullanici_kodu='SRV'
`).get();
console.log("\n=== GENEL ARŞIV (SRV) ===");
console.log("toplam islenen:", genel.toplam);
console.log("mikro kabul tamamlanan:", genel.kabul);
console.log("kabul orani:", ((genel.kabul/genel.toplam)*100).toFixed(1) + "%");
console.log("henuz kabul edilmemis:", genel.toplam - genel.kabul);

const aylik = db.prepare(`
  SELECT substr(mikro_kabul_zaman,1,7) ay, COUNT(*) c
  FROM fatura_arsiv
  WHERE kullanici_kodu='SRV' AND mikro_kabul_zaman IS NOT NULL AND TRIM(CAST(mikro_kabul_zaman AS TEXT)) != ''
  GROUP BY ay ORDER BY ay
`).all();
console.log("aylik kabul dagilimi:", aylik);

// Asama bazli - kabul raporunda evrak/gib basarili mi
let evrakOk = 0, gibOk = 0;
for (const f of agustos) {
  const rap = parseDetay(f.genis_detay_json).kabulRaporu?.metin || "";
  if (/evrak.*oluşturuldu|fatura evrakı/i.test(rap)) evrakOk++;
  if (/GİB.*tamamlandı|kabulü.*tamamlandı/i.test(rap)) gibOk++;
}
console.log("\n=== AĞUSTOS ASAMA BASARI ===");
console.log({ irsaliyeEvrakTamam: evrakOk, gibKabulTamam: gibOk, toplam: agustos.length });
