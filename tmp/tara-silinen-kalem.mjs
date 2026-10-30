import { DatabaseSync } from "node:sqlite";
import path from "path";
import { fileURLToPath } from "url";

const dbPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "data",
  "fatura-arsiv.db",
);
const db = new DatabaseSync(dbPath, { readOnly: true });

const rows = db
  .prepare(
    `SELECT e_fatura_id, mikro_kabul_zaman, genis_detay_json, kalem_sayisi
     FROM fatura_arsiv
     WHERE mikro_kabul_zaman IS NOT NULL
       AND TRIM(CAST(mikro_kabul_zaman AS TEXT)) != ''
     ORDER BY mikro_kabul_zaman DESC`,
  )
  .all();

// Gerçek silme / fazla kalem ifadeleri (sth_iptal=0 SQL gürültüsü hariç)
const re =
  /(?:fazla\s*kalem|fazla\s*sat[ıi]r|\[Fazla\s*sat|silinen\s*sat|sat[ıi]r\s*silindi|irsaliyeden\s*sil|Sql\s*fazla|kullan[ıi]lmayan\s*sat|eşleşmeyen\s*sat[ıi]r\s*sil|sth_Guid[^\n]{0,40}silindi|miktar\s*[:=]\s*0\s*[—\-].*sil)/i;

/** Sql satır > fatura kalem dolaylı işaretler */
const reDolayli =
  /Sql[^\n]{0,80}(?:fazla|art[ıi]k|kullan[ıi]lma[dğ][ıi]|eşleşmedi|dokunulmad[ıi]|b[ıi]rak[ıi]ld[ıi])|(?:kalem|sat[ıi]r)\s*say[ıi]s[ıi][^\n]{0,40}(?:>|fazla)|irsaliye[^\n]{0,40}(?:fazla|çok)\s*kalem/i;

/** @type {any[]} */
const kesin = [];
/** @type {any[]} */
const dolayli = [];
/** @type {Set<string>} */
const adimOrnek = new Set();

for (const r of rows) {
  let j;
  try {
    j = JSON.parse(String(r.genis_detay_json || "{}"));
  } catch {
    continue;
  }
  const kr = j?.kabulRaporu;
  if (!kr) continue;
  const y = kr.yapi && typeof kr.yapi === "object" ? kr.yapi : {};
  const adimlar = Array.isArray(y.islemAdimlari)
    ? y.islemAdimlari.map(String)
    : [];
  const metin = String(kr.metin || "");
  const silinen = y.silinenSatirlar;

  if (Array.isArray(silinen) && silinen.length) {
    kesin.push({
      faturaNo: r.e_fatura_id,
      zaman: r.mikro_kabul_zaman,
      tip: "silinenSatirlar",
      detay: silinen,
    });
  }

  const hits = [];
  for (const a of adimlar) {
    if (/sth_iptal\s*=\s*0/i.test(a) && !re.test(a.replace(/sth_iptal\s*=\s*0/gi, ""))) {
      continue;
    }
    if (re.test(a)) hits.push(a.slice(0, 260));
  }
  if (re.test(metin.replace(/sth_iptal\s*=\s*0/gi, " "))) {
    const m = metin.match(re);
    if (m) hits.push(`metin: ${m[0]}`);
  }
  if (hits.length) {
    kesin.push({
      faturaNo: r.e_fatura_id,
      zaman: r.mikro_kabul_zaman,
      tip: "adim/metin",
      hits,
    });
  }

  const dHits = [];
  for (const a of adimlar) {
    if (reDolayli.test(a)) dHits.push(a.slice(0, 260));
  }
  if (dHits.length) {
    dolayli.push({
      faturaNo: r.e_fatura_id,
      zaman: r.mikro_kabul_zaman,
      hits: dHits,
    });
  }

  // örnek adım başlıkları topla (ilk 3 kelime benzeri)
  for (const a of adimlar) {
    if (/sil|fazla|çıkar|kaldır|orphan|dokunul|bırak/i.test(a)) {
      adimOrnek.add(a.slice(0, 140));
    }
  }
}

console.log("=== KESİN silme/fazla kalem ===");
console.log("adet:", kesin.length);
for (const x of kesin) console.log(JSON.stringify(x, null, 2));

console.log("\n=== DOLAYLI (dokunulmadı/fazla vb.) ===");
console.log("adet:", dolayli.length);
for (const x of dolayli.slice(0, 40)) {
  console.log(`- ${x.zaman} | ${x.faturaNo}`);
  for (const h of x.hits.slice(0, 4)) console.log(`    ${h}`);
}

console.log("\n=== sil/fazla/orphan içeren adım örnekleri (max 80) ===");
[...adimOrnek].slice(0, 80).forEach((a) => console.log("·", a));
