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
function kdvTahmin(haric, oran) {
  return kurus((haric * oran) / 100);
}
function tagVal(xml, tag) {
  const re = new RegExp(
    `<(?:[A-Za-z0-9_]+:)?${tag}[^>]*>([^<]*)</(?:[A-Za-z0-9_]+:)?${tag}>`,
    "i",
  );
  const m = xml.match(re);
  return m ? m[1] : null;
}

const c = await mysql.createConnection({
  host: process.env.MARIADB_HOST,
  port: Number(process.env.MARIADB_PORT || 3306),
  user: process.env.MARIADB_USER,
  password: process.env.MARIADB_PASSWORD,
  database: process.env.MARIADB_DATABASE,
});
const [rows] = await c.query(
  `SELECT e_fatura_id, guid, xml_metin FROM fatura_arsiv
   WHERE e_fatura_id LIKE '%29501%'
   ORDER BY LENGTH(xml_metin) DESC LIMIT 1`,
);
if (!rows.length) {
  console.log("yok");
  process.exit(1);
}
const xml = String(rows[0].xml_metin);
const payable = parseTutarSayi(tagVal(xml, "PayableAmount"));
const taxInclusive = parseTutarSayi(tagVal(xml, "TaxInclusiveAmount"));
const lineExtension = parseTutarSayi(tagVal(xml, "LineExtensionAmount"));
const lineBlocks = xml.split(/<(?:[A-Za-z0-9_]+:)?InvoiceLine\b/i).slice(1);
let ara = 0;
let kdvUbl = 0;
let kdvMikro = 0;
let say = 0;
for (const block of lineBlocks) {
  const haricHam = parseTutarSayi(tagVal(block, "LineExtensionAmount"));
  if (haricHam == null) continue;
  const haric = kurus(haricHam);
  const tax = parseTutarSayi(tagVal(block, "TaxAmount"));
  const percent = parseTutarSayi(tagVal(block, "Percent"));
  ara += haric;
  kdvUbl += kurus(tax ?? 0);
  kdvMikro += kdvTahmin(haric, percent ?? 0);
  say++;
}
const ublYekun = kurus(kurus(ara) + kurus(kdvUbl));
const mikroYekun = kurus(kurus(ara) + kurus(kdvMikro));
const jump = 317899.1;
const ivme = 317955.12;
console.log({
  id: rows[0].e_fatura_id,
  payable,
  taxInclusive,
  lineExtension,
  say,
  ara: kurus(ara),
  kdvUbl: kurus(kdvUbl),
  kdvMikro: kurus(kdvMikro),
  ublYekun,
  mikroOranYekun: mikroYekun,
  ivmeKart: ivme,
  jumpYekun: jump,
  farkIvmeJump: kurus(ivme - jump),
  farkPayableJump: kurus((payable ?? 0) - jump),
  farkUblJump: kurus(ublYekun - jump),
  docTaxFirst: parseTutarSayi(tagVal(xml, "TaxAmount")),
});
await c.end();
