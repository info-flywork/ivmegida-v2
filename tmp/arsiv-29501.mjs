import "dotenv/config";
import mysql from "mysql2/promise";

const c = await mysql.createConnection({
  host: process.env.MARIADB_HOST,
  port: Number(process.env.MARIADB_PORT || 3306),
  user: process.env.MARIADB_USER,
  password: process.env.MARIADB_PASSWORD,
  database: process.env.MARIADB_DATABASE,
});
const [cols] = await c.query("SHOW COLUMNS FROM fatura_arsiv");
console.log(
  "cols",
  cols.map((x) => x.Field).join(", "),
);
const [r] = await c.query(
  `SELECT * FROM fatura_arsiv WHERE e_fatura_id LIKE ? LIMIT 1`,
  ["%29501%"],
);
if (!r.length) {
  console.log("yok");
  process.exit(0);
}
const row = r[0];
const skip = new Set(["xml_metin"]);
const out = {};
for (const [k, v] of Object.entries(row)) {
  if (skip.has(k)) {
    out[k] = v ? `len=${String(v).length}` : null;
    continue;
  }
  if (typeof v === "string" && v.length > 400) out[k] = v.slice(0, 400) + "…";
  else out[k] = v;
}
console.log(JSON.stringify(out, null, 2));
await c.end();
