/**
 * Arifoğlu kurallarının kuru simülasyonu — yalnızca yerel arşivleri OKUR, Mikro’ya istek atmaz.
 *
 *   node scripts/arifoglu-simulasyon.mjs
 *
 * 1) Dokümandaki gerçek örnek (ARI2026000006215 → 012210 ekranı) birebir karşılaştırılır.
 * 2) Arşivdeki her Arifoğlu faturası: satırlar dönüştürülür, tutar korunuyor mu / bölünme tam mı.
 * 3) «En güncel fatura fiyatı» kuralı: önceki faturanın fiyatı ile bu faturanın fiyatı farkı.
 * 4) Önbellekteki tüm ARI irsaliyeleri: evrak no + şube → depo / proje / sorumluluk çözümü.
 */
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  ARIFOGLU_KDV_YUZDE,
  arifogluEvrakNoCoz,
  arifogluFiyatTablosu,
  arifogluIrsaliyeSatirlariniHazirla,
  arifogluSatirDonustur,
} from "../arifogluKurallar.mjs";
import { projeKoduCoz, srmmKoduCoz } from "../arifogluSubeCoz.mjs";

const kok = join(dirname(fileURLToPath(import.meta.url)), "..");
const arsiv = new DatabaseSync(join(kok, "data", "fatura-arsiv.db"), { readOnly: true });
const irsDb = new DatabaseSync(join(kok, "data", "arifoglu-irsaliye.db"), { readOnly: true });

/** @param {string} xml @param {string} ad */
function etiket(xml, ad) {
  const m = xml.match(new RegExp(String.raw`<(?:\w+:)?${ad}[^>]*>([^<]*)</(?:\w+:)?${ad}>`));
  return m ? m[1] : null;
}

/** @param {string} xml */
function faturaSatirlari(xml) {
  const satirlar = xml.match(/<(?:\w+:)?InvoiceLine>[\s\S]*?<\/(?:\w+:)?InvoiceLine>/g) || [];
  return satirlar.map((l) => {
    const sat = (l.match(/<(?:\w+:)?SellersItemIdentification>[\s\S]*?<\/(?:\w+:)?SellersItemIdentification>/) || [""])[0];
    const vergi = (l.match(/<(?:\w+:)?TaxSubtotal>[\s\S]*?<\/(?:\w+:)?TaxSubtotal>/) || [""])[0];
    return {
      kod: etiket(sat, "ID"),
      litre: Number(etiket(l, "InvoicedQuantity")),
      litreFiyat: Number(etiket(l, "PriceAmount")),
      tutar: Number(etiket(l, "LineExtensionAmount")),
      kdv: Number(etiket(vergi, "Percent")),
    };
  });
}

let hataSayisi = 0;
/** @param {boolean} kosul @param {string} mesaj */
function kontrol(kosul, mesaj) {
  if (!kosul) hataSayisi++;
  console.log(`  ${kosul ? "✔" : "✘"} ${mesaj}`);
}

const faturalar = arsiv
  .prepare(
    "SELECT e_fatura_id, issue_date_iso, irsaliye_json, xml_metin FROM fatura_arsiv WHERE cari_unvan LIKE 'ARİF OĞLU%' AND xml_metin IS NOT NULL ORDER BY issue_date_iso",
  )
  .all()
  .map((r) => ({
    id: r.e_fatura_id,
    tarih: r.issue_date_iso,
    irsaliyeler: JSON.parse(r.irsaliye_json || "[]"),
    satirlar: faturaSatirlari(r.xml_metin),
  }));

// ── 1) Dokümandaki örnek ──────────────────────────────────────────────
console.log("\n1) Doküman örneği — ARI2026000006215 (Yakacık, 50 / 10 / 12 lt)");
const ornekFatura = faturalar.find((f) => f.irsaliyeler.includes("ARI2026000006215"));
const fiyat = arifogluFiyatTablosu(ornekFatura?.satirlar ?? []);
console.log(`  fiyat kaynağı: ${ornekFatura?.id ?? "—"} → ${JSON.stringify(fiyat)}`);
const ornek = arifogluIrsaliyeSatirlariniHazirla(
  [
    { kod: "001", litre: 50 },
    { kod: "005", litre: 10 },
    { kod: "006", litre: 12 },
  ],
  fiyat,
);
const beklenen = [
  { mikroKod: "0087", miktar: 50, fiyat: 42.57, tutar: 2128.72 },
  { mikroKod: "8697911386143", miktar: 2, fiyat: 242.57, tutar: 485.15 },
  { mikroKod: "8697911386136", miktar: 4, fiyat: 145.54, tutar: 582.18 },
];
for (const b of beklenen) {
  const s = ornek.satirlar.find((x) => x.mikroKod === b.mikroKod);
  kontrol(
    !!s && s.miktar === b.miktar && s.birimFiyatGosterim === b.fiyat && s.tutar === b.tutar,
    `${b.mikroKod}: ${s?.miktar} ${s?.birim} × ${s?.birimFiyatGosterim} = ${s?.tutar}  (dokümanda ${b.miktar} × ${b.fiyat} = ${b.tutar})`,
  );
}
const evrak = arifogluEvrakNoCoz("ARI2026000006215");
kontrol(evrak?.seri === "ARI" && evrak?.sira === 6215, `Evrak no: ${evrak?.seri} / ${evrak?.sira}  (dokümanda ARI / 6215)`);

// ── 2) + 3) Arşivdeki faturalar ───────────────────────────────────────
console.log(`\n2) Arşivdeki ${faturalar.length} Arifoğlu faturası — dönüşüm ve tutar kontrolü`);
/** @type {Record<string, number> | null} */
let oncekiFiyat = null;
const fiyatDegisimleri = [];
for (const f of faturalar) {
  const parcalar = f.satirlar.map((s) => {
    const r = arifogluSatirDonustur(s);
    return r.ok
      ? `${r.arifogluKod}→${r.mikroKod} ${r.miktar} ${r.birim === "ADET" ? "ad" : "lt"} × ${r.birimFiyatGosterim}`
      : `HATA ${r.hata}`;
  });
  const donusen = f.satirlar.map((s) => ({ s, r: arifogluSatirDonustur(s) }));
  const tumOk = donusen.every((x) => x.r.ok);
  const tutarTutuyor = donusen.every((x) => x.r.ok && Math.abs(x.r.tutar - x.s.tutar) < 0.005);
  const kdvTutuyor = f.satirlar.every((s) => s.kdv === ARIFOGLU_KDV_YUZDE);
  kontrol(
    tumOk && tutarTutuyor && kdvTutuyor,
    `${f.id} (${f.tarih}, ${f.irsaliyeler.length} irsaliye): ${parcalar.join(" | ")}` +
      `${tutarTutuyor ? "" : " — TUTAR FARKI"}${kdvTutuyor ? "" : " — KDV %1 DEĞİL"}`,
  );

  const buFiyat = arifogluFiyatTablosu(f.satirlar);
  if (oncekiFiyat) {
    for (const [kod, p] of Object.entries(buFiyat)) {
      const o = oncekiFiyat[kod];
      if (o != null && Math.abs(o - p) > 1e-9) {
        fiyatDegisimleri.push(`${f.id} (${f.tarih}) kod ${kod}: ${o} → ${p}`);
      }
    }
  }
  oncekiFiyat = buFiyat;
}

console.log("\n3) «En güncel fatura fiyatı» kuralı — faturalar arası litre fiyatı değişimi");
if (fiyatDegisimleri.length === 0) {
  console.log("  Tüm dönemde fiyat değişmemiş.");
} else {
  for (const d of fiyatDegisimleri) console.log(`  • ${d}`);
  console.log(
    "  Not: Fiyat değiştiğinde, o faturaya giren irsaliyeler önceki fiyatla girilmiş olur;\n" +
      "  fatura aşamasında irsaliye satırları fatura fiyatına eşitlenmeli (Yöre’deki IrsaliyeDuzelt adımı).",
  );
}

// ── 4) Önbellekteki irsaliyeler ───────────────────────────────────────
const irsaliyeler = irsDb
  .prepare("SELECT e_irsaliye_id, sube_adi, magaza_no, irsaliye_durum_aciklamasi FROM arifoglu_irsaliye")
  .all();
console.log(`\n4) Önbellekteki ${irsaliyeler.length} ARI irsaliyesi — evrak no ve şube kodları`);
let evrakOk = 0;
let subeOk = 0;
const sorunlu = [];
for (const r of irsaliyeler) {
  const e = arifogluEvrakNoCoz(r.e_irsaliye_id);
  if (e?.seri === "ARI") evrakOk++;
  const depo = Number(r.magaza_no);
  const proje = projeKoduCoz({ subeAdi: r.sube_adi, magazaNo: depo });
  const srmm = srmmKoduCoz({ subeAdi: r.sube_adi, magazaNo: depo });
  if (depo > 0 && proje && srmm) subeOk++;
  else sorunlu.push(`${r.e_irsaliye_id} (şube «${r.sube_adi || "—"}», durum: ${r.irsaliye_durum_aciklamasi})`);
}
kontrol(evrakOk === irsaliyeler.length, `Evrak no çözülen: ${evrakOk}/${irsaliyeler.length}`);
kontrol(subeOk === irsaliyeler.length, `Depo + proje + sorumluluk çözülen: ${subeOk}/${irsaliyeler.length}`);
for (const s of sorunlu.slice(0, 10)) console.log(`    – ${s}`);

console.log(`\nSONUÇ: ${hataSayisi === 0 ? "tüm kontroller geçti" : `${hataSayisi} kontrol başarısız`}.`);
process.exitCode = hataSayisi === 0 ? 0 : 1;
