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

function allTagVals(xml, tag) {
  const re = new RegExp(
    `<(?:[A-Za-z0-9_]+:)?${tag}[^>]*>([^<]*)</(?:[A-Za-z0-9_]+:)?${tag}>`,
    "gi",
  );
  /** @type {string[]} */
  const out = [];
  let m;
  while ((m = re.exec(xml))) out.push(m[1]);
  return out;
}

const c = await mysql.createConnection({
  host: process.env.MARIADB_HOST,
  port: Number(process.env.MARIADB_PORT || 3306),
  user: process.env.MARIADB_USER,
  password: process.env.MARIADB_PASSWORD,
  database: process.env.MARIADB_DATABASE,
});

const [rows] = await c.query(
  `SELECT e_fatura_id, guid, LENGTH(xml_metin) AS len, xml_metin
   FROM fatura_arsiv
   WHERE e_fatura_id LIKE '%29500%'
   ORDER BY LENGTH(xml_metin) DESC
   LIMIT 3`,
);
console.log(
  "hits",
  rows.map((r) => ({ id: r.e_fatura_id, guid: r.guid, len: r.len })),
);

if (!rows.length || !rows[0].xml_metin) {
  console.log("XML yok");
  await c.end();
  process.exit(1);
}

const xml = String(rows[0].xml_metin);
const payable = parseTutarSayi(tagVal(xml, "PayableAmount"));
const taxInclusive = parseTutarSayi(tagVal(xml, "TaxInclusiveAmount"));
const lineExtension = parseTutarSayi(tagVal(xml, "LineExtensionAmount"));
console.log("LegalMonetary", { payable, taxInclusive, lineExtension });

const lineBlocks = xml.split(/<(?:[A-Za-z0-9_]+:)?InvoiceLine\b/i).slice(1);
let araUbl = 0;
let kdvUbl = 0;
let araMikro = 0;
let kdvMikro = 0;
let say = 0;
let oranYok = 0;
for (const block of lineBlocks) {
  const lea = tagVal(block, "LineExtensionAmount");
  const haricHam = parseTutarSayi(lea);
  if (haricHam == null) continue;
  const haric = kurus(haricHam);
  const tax = parseTutarSayi(tagVal(block, "TaxAmount"));
  const percent = parseTutarSayi(tagVal(block, "Percent"));
  araUbl += haric;
  kdvUbl += kurus(tax ?? 0);
  if (percent == null) oranYok++;
  const oran = percent != null ? percent : 0;
  araMikro += haric;
  kdvMikro += kdvTahmin(haric, oran);
  say++;
}

console.log({
  say,
  oranYok,
  ublTaxYekun: kurus(kurus(araUbl) + kurus(kdvUbl)),
  mikroOranYekun: kurus(kurus(araMikro) + kurus(kdvMikro)),
  ara: kurus(araUbl),
  kdvUbl: kurus(kdvUbl),
  kdvMikro: kurus(kdvMikro),
  jumpHedef: 184123.76,
  farkUbl: kurus(184123.76 - kurus(kurus(araUbl) + kurus(kdvUbl))),
  farkMikro: kurus(184123.76 - kurus(kurus(araMikro) + kurus(kdvMikro))),
});

// document TaxTotal (first big one often invoice level)
const taxAmounts = allTagVals(xml, "TaxAmount").map(parseTutarSayi).filter((n) => n != null);
console.log(
  "TaxAmount samples",
  taxAmounts.slice(0, 5),
  "sum",
  kurus(taxAmounts.reduce((a, b) => a + b, 0)),
);

await c.end();
