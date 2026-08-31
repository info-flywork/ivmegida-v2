import { arsivListeKabulEdilenTarih } from "../faturaArsivDb.mjs";
import { istanbulTarihAralikUtc } from "../gunlukKabulRaporu.mjs";

const { startIso, endIso } = istanbulTarihAralikUtc("2026-08-01", "2026-08-31");
const agustos = arsivListeKabulEdilenTarih("SRV", startIso, endIso);

const sqlList = [];
const farkTutarlari = [];

for (const f of agustos) {
  const d = f.genisDetay || {};
  const rap = d.kabulRaporu?.metin || "";
  const sql = String(d.sqlUyariMetni || "").trim();
  if (sql) sqlList.push({ no: f.e_fatura_id, sql: sql.slice(0, 150) });
  const m = rap.match(/KDV dahil fark ([-+]?\d+[.,]\d+) ₺/);
  if (m) farkTutarlari.push({ no: f.e_fatura_id, fark: parseFloat(m[1].replace(",", ".")) });
}

farkTutarlari.sort((a,b) => Math.abs(b.fark) - Math.abs(a.fark));
console.log("sql uyari faturalar:", sqlList);
console.log("en buyuk 5 fark:", farkTutarlari.slice(0,5));
console.log("fark istatistik:", {
  adet: farkTutarlari.length,
  ortMutlak: (farkTutarlari.reduce((s,x)=>s+Math.abs(x.fark),0)/farkTutarlari.length).toFixed(3),
  maxMutlak: Math.max(...farkTutarlari.map(x=>Math.abs(x.fark))).toFixed(2),
  sifiraYakin05Alt: farkTutarlari.filter(x => Math.abs(x.fark) <= 0.05).length,
});
