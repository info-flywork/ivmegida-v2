import { DatabaseSync } from "node:sqlite";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.join(__dirname, "..", "data", "fatura-arsiv.db");
const db = new DatabaseSync(dbPath);

const ids = ["ES12026000001672", "ES12026000001671"];
for (const id of ids) {
  const row = db
    .prepare(
      `SELECT e_fatura_id, guid, sube_adi, kalem_sayisi, irsaliye_guncelleme_sayisi,
              mikro_kabul_zaman, kalemler_json, legal_monetary_json, genis_detay_json, irsaliye_json
       FROM fatura_arsiv WHERE e_fatura_id = ? LIMIT 1`,
    )
    .get(id);
  console.log("\n===", id, "===");
  if (!row) {
    console.log("Arşivde yok");
    continue;
  }
  const kalemler = JSON.parse(String(row.kalemler_json || "[]"));
  const lm = JSON.parse(String(row.legal_monetary_json || "{}"));
  const genis = JSON.parse(String(row.genis_detay_json || "{}"));
  const sqlSatirlar = genis.mikroIrsaliyeSatirlari || [];
  console.log("Şube:", row.sube_adi);
  console.log("Kabul:", row.mikro_kabul_zaman);
  console.log("İrsaliye güncelleme:", row.irsaliye_guncelleme_sayisi);
  console.log("PayableAmount:", lm.payable ?? lm.taxInclusive);
  console.log("Kalem sayısı XML:", kalemler.length, "Sql:", sqlSatirlar.length);

  /** @type {Map<string, {miktar:number,tutar:number,bf:number}[]>} */
  const mikroByStok = new Map();
  for (const s of sqlSatirlar) {
    const kod = String(s.sth_stok_kod ?? s.STH_STOK_KOD ?? "").trim();
    if (!kod) continue;
    const arr = mikroByStok.get(kod) || [];
    arr.push({
      miktar: Number(s.sth_miktar ?? s.STH_MIKTAR),
      tutar: Number(s.sth_tutar ?? s.STH_TUTAR),
      bf: Number(s.sth_birimfiyat ?? s.STH_BIRIMFIYAT),
    });
    mikroByStok.set(kod, arr);
  }

  const farklar = [];
  for (const k of kalemler) {
    const stok = String(k.stokKodu || k.stok || "").trim();
    const miktar = Number(String(k.qty || k.miktar || "").replace(",", "."));
    const fTutar = Number(String(k.tutar || k.lineExtension || "").replace(",", "."));
    const fBf = Number(String(k.bFiyat || k.birimFiyat || "").replace(",", "."));
    if (!stok) continue;
    const mikroList = mikroByStok.get(stok) || [];
    const m = mikroList.find((x) => Math.abs(x.miktar - miktar) < 0.02) || mikroList[0];
    if (!m) {
      farklar.push({ stok, urun: k.urun, tip: "mikro_satir_yok", fatura: { miktar, tutar: fTutar, bf: fBf } });
      continue;
    }
    const tutarFark = Number.isFinite(fTutar) && fTutar > 0 ? Math.round((m.tutar - fTutar) * 100) / 100 : null;
    const bfFark = Number.isFinite(fBf) && fBf > 0 ? Math.round((m.bf - fBf) * 10000) / 10000 : null;
    if ((tutarFark != null && Math.abs(tutarFark) >= 0.01) || (bfFark != null && Math.abs(bfFark) >= 0.005)) {
      farklar.push({
        stok,
        urun: String(k.urun || "").slice(0, 40),
        miktar,
        fatura: { tutar: fTutar, bf: fBf },
        mikro: { tutar: m.tutar, bf: m.bf },
        fark: { tutar: tutarFark, bf: bfFark },
      });
    }
  }
  console.log("Farklı satır:", farklar.length);
  for (const f of farklar) console.log(JSON.stringify(f));
}
