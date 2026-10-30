/**
 * Mikro’ya yazmadan stok eşleme testi:
 * - baştaki sıfır varyantları
 * - MariaDB kod/barkod bulma
 * - adı birebir uyan adaylar
 * - arşiv XML satır kodlarının tamponda varlığı
 */
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { stokKoduEslestirmeVaryantlari } from "../stokKartEngel.mjs";
import {
  stokKartDbAktifMi,
  stokKartKodVeyaBarkodBul,
  stokKartIsimleBul,
  stokKartlariSay,
} from "../stokKartDb.mjs";
import {
  arsivListe,
  arsivGet,
} from "../faturaArsivDb.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
dotenv.config({ path: path.join(root, ".env") });

const FIRMA = String(process.env.FIRMA_KODU || "IG25").trim() || "IG25";
const CY = Number(process.env.CALISMA_YILI || new Date().getFullYear()) || 2026;

function ok(m) {
  console.log(`  ✓ ${m}`);
}
function fail(m) {
  console.log(`  ✗ ${m}`);
}
function info(m) {
  console.log(`  · ${m}`);
}

function ublSatirStokKodlari(xml) {
  const out = [];
  const re =
    /<(?:[\w-]+:)?SellersItemIdentification>[\s\S]*?<(?:[\w-]+:)?ID[^>]*>([^<]+)<\/(?:[\w-]+:)?ID>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const kod = String(m[1] || "").trim();
    if (kod) out.push(kod);
  }
  if (!out.length) {
    const re2 =
      /<(?:[\w-]+:)?StandardItemIdentification>[\s\S]*?<(?:[\w-]+:)?ID[^>]*>([^<]+)<\/(?:[\w-]+:)?ID>/gi;
    while ((m = re2.exec(xml))) {
      const kod = String(m[1] || "").trim();
      if (kod) out.push(kod);
    }
  }
  return [...new Set(out)];
}

function ublUrunAdlari(xml) {
  const out = [];
  const re = /<(?:[\w-]+:)?Name>([^<]{3,120})<\/(?:[\w-]+:)?Name>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const ad = String(m[1] || "").replace(/\s+/g, " ").trim();
    if (ad && !/Invoice|Despatch|Tax/i.test(ad)) out.push(ad);
  }
  return [...new Set(out)].slice(0, 12);
}

console.log("\n=== 1) Varyant üretimi ===");
const v50 = [...stokKoduEslestirmeVaryantlari("50")];
const v0050 = [...stokKoduEslestirmeVaryantlari("0050")];
info(`50 → ${v50.join(", ")}`);
info(`0050 → ${v0050.join(", ")}`);
const ortak = v50.some((x) => v0050.includes(x));
if (ortak) ok("50 ile 0050 ortak varyant paylaşıyor");
else fail("50 ile 0050 ortak varyant yok");

console.log("\n=== 2) MariaDB stok tamponu ===");
const dbOk = await stokKartDbAktifMi();
if (!dbOk) {
  fail("MariaDB stok tamponu yok / bağlantı yok — canlı arama testi atlandı");
} else {
  const say = await stokKartlariSay(FIRMA, CY);
  ok(`bağlantı var · firma=${FIRMA} yıl=${CY} · kayıt≈${say}`);

  // Bilinen bir kart çek (ilk birkaç kayıttan kod al)
  const mysql = (await import("mysql2/promise")).default;
  const pool = mysql.createPool({
    host: process.env.MARIADB_HOST,
    port: Number(process.env.MARIADB_PORT || 3306),
    user: process.env.MARIADB_USER,
    password: process.env.MARIADB_PASSWORD,
    database: process.env.MARIADB_DATABASE,
    connectionLimit: 2,
  });
  const [ornek] = await pool.query(
    `SELECT sto_kod, sto_isim, bar_kodu FROM stok_kartlari
     WHERE firma_kodu = ? AND calisma_yili = ?
       AND sto_kod REGEXP '^[0-9]+$'
       AND LENGTH(sto_kod) >= 3
     LIMIT 5`,
    [FIRMA, CY],
  );
  if (!ornek.length) {
    info("sayısal sto_kod örneği bulunamadı; genel örnek deneniyor");
    const [genel] = await pool.query(
      `SELECT sto_kod, sto_isim, bar_kodu FROM stok_kartlari
       WHERE firma_kodu = ? AND calisma_yili = ? LIMIT 5`,
      [FIRMA, CY],
    );
    ornek.push(...genel);
  }

  for (const row of ornek.slice(0, 3)) {
    const kod = String(row.sto_kod || "").trim();
    const isim = String(row.sto_isim || "").trim();
    const bar = String(row.bar_kodu || "").trim();
    info(`örnek kart: ${kod} · ${isim.slice(0, 50)}`);

    const hitExact = await stokKartKodVeyaBarkodBul(FIRMA, CY, kod);
    if (hitExact?.sto_kod) ok(`birebir kod bulundu → ${hitExact.sto_kod}`);
    else fail(`birebir kod bulunamadı: ${kod}`);

    if (/^\d+$/.test(kod)) {
      const sifirsiz = kod.replace(/^0+/, "") || "0";
      if (sifirsiz !== kod) {
        const hitVar = await stokKartKodVeyaBarkodBul(FIRMA, CY, sifirsiz);
        if (hitVar?.sto_kod) {
          ok(`sıfırsuz «${sifirsiz}» → «${hitVar.sto_kod}» (varyant çalışıyor)`);
        } else {
          fail(`sıfırsuz «${sifirsiz}» bulunamadı (varyant beklenirdi)`);
        }
      } else {
        const padded = kod.padStart(Math.max(kod.length + 1, 4), "0");
        const hitPad = await stokKartKodVeyaBarkodBul(FIRMA, CY, padded);
        if (hitPad?.sto_kod) {
          ok(`pad «${padded}» → «${hitPad.sto_kod}» (varyant çalışıyor)`);
        } else {
          fail(`pad «${padded}» bulunamadı`);
        }
      }
    }

    if (isim.length >= 3) {
      const aday = await stokKartIsimleBul(FIRMA, CY, isim);
      if (aday.some((a) => String(a.sto_kod).trim() === kod)) {
        ok(`isim birebir «${isim.slice(0, 40)}» → ${aday.length} aday (hedef var)`);
      } else if (aday.length) {
        info(`isim araması ${aday.length} aday döndü ama hedef kod yok`);
      } else {
        fail(`isim birebir bulunamadı: ${isim.slice(0, 40)}`);
      }
    }

    if (bar && /^\d{8,14}$/.test(bar)) {
      const hitBar = await stokKartKodVeyaBarkodBul(FIRMA, CY, bar);
      if (hitBar?.sto_kod) ok(`barkod «${bar}» → «${hitBar.sto_kod}»`);
      else fail(`barkod bulunamadı: ${bar}`);
    }
  }
  await pool.end();
}

console.log("\n=== 3) Arşiv XML → stok tampon eşlemesi (salt okuma) ===");
let kk = "SRV";
try {
  const liste = arsivListe(kk, { limit: 30, offset: 0 });
  const kayitlar = Array.isArray(liste?.faturalar)
    ? liste.faturalar
    : Array.isArray(liste)
      ? liste
      : [];
  info(`kullanıcı ${kk} · arşiv örnek ${kayitlar.length}`);
  let xmlSay = 0;
  let kodToplam = 0;
  let kodBulunan = 0;
  let kodYok = 0;
  /** @type {string[]} */
  const yokOrnek = [];

  for (const ozet of kayitlar.slice(0, 20)) {
    const g = String(ozet.guid || "").trim();
    if (!g) continue;
    const fat = arsivGet(kk, g);
    const xml = String(fat?.xml_metin || "").trim();
    if (!xml) continue;
    xmlSay++;
    const kodlar = ublSatirStokKodlari(xml);
    for (const kod of kodlar.slice(0, 40)) {
      kodToplam++;
      if (!(await stokKartDbAktifMi())) continue;
      const hit = await stokKartKodVeyaBarkodBul(FIRMA, CY, kod);
      if (hit?.sto_kod) kodBulunan++;
      else {
        kodYok++;
        if (yokOrnek.length < 8) yokOrnek.push(`${kod} (${fat.e_fatura_id || g.slice(0, 8)})`);
      }
    }
  }
  info(`XML’li fatura: ${xmlSay}`);
  info(`satır stok kodu: ${kodToplam} · tamponda var: ${kodBulunan} · yok: ${kodYok}`);
  if (yokOrnek.length) {
    info("tamponda yok örnekleri (izin penceresi adayı):");
    for (const x of yokOrnek) info(`  - ${x}`);
  }
  if (xmlSay === 0) info("bu kullanıcıda XML’li arşiv yok — geçmiş fatura XML’si gelince tekrar dene");
  else if (kodYok === 0 && kodToplam > 0) ok("örnek arşiv kodlarının hepsi tamponda bulundu");
  else if (kodBulunan > 0) ok(`eşleme kısmen çalışıyor (${kodBulunan}/${kodToplam})`);
} catch (e) {
  fail(`arsiv okuma: ${e instanceof Error ? e.message : e}`);
}

console.log("\n=== Özet ===");
console.log(
  "Mikro’ya yazılmadı. Varyant + MariaDB + (varsa) arşiv XML eşlemesi kontrol edildi.",
);
console.log("Canlı Kabul/Jump için gerçek fatura gerekir.\n");
