import { arsivListeKabulEdilenTarih } from "../faturaArsivDb.mjs";
import { istanbulTarihAralikUtc } from "../gunlukKabulRaporu.mjs";

const { startIso, endIso } = istanbulTarihAralikUtc("2026-08-01", "2026-08-31");
const agustos = arsivListeKabulEdilenTarih("SRV", startIso, endIso);

let temiz = 0, fiyatFark = 0, baglanamadi = 0, sqlUyari = 0;
const fiyatFarkList = [], baglanamadiList = [];

for (const f of agustos) {
  const d = f.genisDetay || {};
  const rap = d.kabulRaporu?.metin || "";
  const sql = String(d.sqlUyariMetni || "");
  let sorun = false;
  if (/KDV dahil fark/i.test(rap)) {
    fiyatFark++;
    fiyatFarkList.push(f.e_fatura_id);
    sorun = true;
  }
  if (/bağlanamadı/i.test(rap)) {
    baglanamadi++;
    baglanamadiList.push(f.e_fatura_id);
    sorun = true;
  }
  if (sql.trim()) { sqlUyari++; sorun = true; }
  if (!sorun) temiz++;
}

console.log(JSON.stringify({
  toplam: agustos.length,
  tamTemiz: temiz,
  fiyatFarkUyari: fiyatFark,
  baglanamadiUyari: baglanamadi,
  sqlUyari,
  fiyatFarkList,
  baglanamadiList,
  temizOran: ((temiz/agustos.length)*100).toFixed(1)+"%",
  uyariOran: (((agustos.length-temiz)/agustos.length)*100).toFixed(1)+"%",
}, null, 2));
