import "dotenv/config";
import mysql from "mysql2/promise";

function parseTutarSayi(tutarStr) {
  const normalize = String(tutarStr ?? "")
    .trim()
    .replace(/\s/g, "")
    .replace(",", ".");
  const n = Number(normalize);
  return Number.isFinite(n) ? n : null;
}
function kurus(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return n;
  return Math.round(Number((n * 100).toFixed(8))) / 100;
}
function tagVal(xml, tag) {
  const re = new RegExp(
    `<(?:[A-Za-z0-9_]+:)?${tag}[^>]*>([^<]*)</(?:[A-Za-z0-9_]+:)?${tag}>`,
    "i",
  );
  const m = xml.match(re);
  return m ? m[1] : null;
}
function tagValAttr(xml, tag) {
  const re = new RegExp(
    `<(?:[A-Za-z0-9_]+:)?${tag}([^>]*)>([^<]*)</(?:[A-Za-z0-9_]+:)?${tag}>`,
    "i",
  );
  const m = xml.match(re);
  return m ? { attrs: m[1], val: m[2] } : null;
}

const c = await mysql.createConnection({
  host: process.env.MARIADB_HOST,
  port: Number(process.env.MARIADB_PORT || 3306),
  user: process.env.MARIADB_USER,
  password: process.env.MARIADB_PASSWORD,
  database: process.env.MARIADB_DATABASE,
});
const [rows] = await c.query(
  `SELECT xml_metin FROM fatura_arsiv
   WHERE e_fatura_id LIKE '%29501%'
   ORDER BY LENGTH(xml_metin) DESC LIMIT 1`,
);
const xml = String(rows[0].xml_metin);
const lineBlocks = xml.split(/<(?:[A-Za-z0-9_]+:)?InvoiceLine\b/i).slice(1);

/** @type {{ id: string, urun: string, qty: number|null, tutar: number, kdv: number|null }[]} */
const satirlar = [];
for (const block of lineBlocks) {
  const lea = parseTutarSayi(tagVal(block, "LineExtensionAmount"));
  if (lea == null) continue;
  const id = String(tagVal(block, "ID") || "").trim();
  const name = String(tagVal(block, "Name") || "").trim().slice(0, 50);
  const qtyN = tagValAttr(block, "InvoicedQuantity");
  const qty = parseTutarSayi(qtyN?.val);
  const kdv = parseTutarSayi(tagVal(block, "TaxAmount"));
  satirlar.push({
    id,
    urun: name,
    qty,
    tutar: kurus(lea),
    kdv: kdv == null ? null : kurus(kdv),
  });
}

const araFatura = kurus(satirlar.reduce((s, r) => s + r.tutar, 0));
const araJump = 314626.17;
const farkAra = kurus(araFatura - araJump);
console.log({
  satirAdet: satirlar.length,
  araFatura,
  araJump,
  farkAra,
  kdvFatura: kurus(satirlar.reduce((s, r) => s + (r.kdv || 0), 0)),
  kdvJump: 3272.93,
});

// Tek satır tam eşleşme
const tek = satirlar.filter((r) => Math.abs(r.tutar - farkAra) < 0.02);
console.log(
  "tek satir = farkAra",
  tek.map((r) => `${r.id} ${r.tutar} ${r.urun}`),
);

// İki satır toplamı
/** @type {string[]} */
const iki = [];
for (let i = 0; i < satirlar.length; i++) {
  for (let j = i + 1; j < satirlar.length; j++) {
    if (Math.abs(satirlar[i].tutar + satirlar[j].tutar - farkAra) < 0.02) {
      iki.push(
        `${satirlar[i].id}+${satirlar[j].id}=${kurus(satirlar[i].tutar + satirlar[j].tutar)} (${satirlar[i].urun} / ${satirlar[j].urun})`,
      );
    }
  }
}
console.log("iki satir", iki.slice(0, 10));

// En büyük 8 satır
const buyuk = [...satirlar].sort((a, b) => b.tutar - a.tutar).slice(0, 8);
console.log(
  "en buyuk",
  buyuk.map((r) => `${r.id} qty=${r.qty} tutar=${r.tutar} ${r.urun}`),
);

// Jump ekranından örnek satırlar (kullanıcı görüntüsü)
const jumpOrnek = [
  { kod: "1002", qty: 10, bf: 393.8, tutar: 3938.02 },
  { kod: "1003", qty: 12, bf: 404.25, tutar: 4850.97 },
  { kod: "1004", qty: 20, bf: 307.08, tutar: 6141.58 },
  { kod: "1007", qty: 54.15, bf: 425.6, tutar: 23046.45 },
  { kod: "1010", qty: 19, bf: 382.75, tutar: 7272.3 },
  { kod: "1012", qty: 185, bf: 354.66, tutar: 65612.72 },
  { kod: "1014", qty: 19, bf: 466.66, tutar: 8866.6 },
  { kod: "1028", qty: 19, bf: 618.95, tutar: 11760.06 },
  { kod: "1029", qty: 25.7, bf: 581.95, tutar: 14956.13 },
  { kod: "1033", qty: 30, bf: 205.34, tutar: 6160.1 },
];

console.log("\n--- Jump ornek vs fatura (stok kodu Name/SellersItemIdentification icinde ara) ---");
for (const j of jumpOrnek) {
  const adaylar = satirlar.filter((r) => {
    const tFark = Math.abs(r.tutar - j.tutar);
    const qFark = r.qty != null ? Math.abs(r.qty - j.qty) : 999;
    return tFark < 1 || (qFark < 0.02 && tFark < 50);
  });
  const yakin = satirlar
    .map((r) => ({ r, d: Math.abs(r.tutar - j.tutar) }))
    .sort((a, b) => a.d - b.d)[0];
  console.log(
    `Jump ${j.kod} qty=${j.qty} tutar=${j.tutar} | en yakin fatura: id=${yakin.r.id} qty=${yakin.r.qty} tutar=${yakin.r.tutar} d=${kurus(yakin.d)} ${yakin.r.urun}`,
  );
}

await c.end();
