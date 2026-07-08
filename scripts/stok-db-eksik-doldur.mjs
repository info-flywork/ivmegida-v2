/**
 * Tek seferlik: Mikro StokListesiV2 → MariaDB stok_kartlari (yalnızca eksik sto_kod).
 *
 * Kullanım (proje kökünden):
 *   node scripts/stok-db-eksik-doldur.mjs
 *   node scripts/stok-db-eksik-doldur.mjs --dry-run
 *   node scripts/stok-db-eksik-doldur.mjs --kullanici SRV --sifre 145306 --yil 2026 --firma IG25
 *
 * .env: MARIADB_*, API_KEY, API_STOK_LISTESI_URL (isteğe bağlı), MIKRO_JUMP_* varsayılan oturum.
 */
import crypto from "crypto";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  stokKartAcmaEngelliMi,
} from "../stokKartEngel.mjs";
import {
  stokKartDbAktifMi,
  stokKartlariListeOzet,
  stokKartlariSay,
  stokKartlariTopluUpsert,
} from "../stokKartDb.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) dotenv.config({ path: envPath });

const FIRMA_KODU = process.env.FIRMA_KODU || process.env.MIKRO_JUMP_VERITABANI || "IG25";
const API_KEY =
  process.env.API_KEY ||
  "hGnzEfw8rgFMPc2SULEQiv91kbyyjIrUq5G0fJNsAkZ9C2DdkV9nm2+C/pd9RUwSpecmIffmbhor7yDMba19nwiSNU2FEN8A6UGcI1SWHb8=";

function stokListesiUrlCoz() {
  const explicit = String(process.env.API_STOK_LISTESI_URL ?? "").trim();
  if (explicit) return explicit;
  const base = String(process.env.API_IRSALIYE_DUZELT_URL ?? "").trim();
  if (base) {
    try {
      const u = new URL(base);
      u.pathname = "/Api/APIMethods/StokListesiV2";
      return u.href.replace(/\/$/, "");
    } catch {
      /* fallthrough */
    }
  }
  return "http://192.168.1.100:8094/Api/APIMethods/StokListesiV2";
}

const API_STOK_LISTESI_URL = stokListesiUrlCoz();

function argFlag(name) {
  return process.argv.includes(`--${name}`);
}

function argVal(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")) {
    return String(process.argv[i + 1]).trim();
  }
  return fallback;
}

function md5Hex(text) {
  return crypto.createHash("md5").update(text, "utf8").digest("hex");
}

function todayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function buildPasswordHash(plainSifre) {
  const plain = String(plainSifre ?? "").trim() || "145306";
  return md5Hex(`${todayYmd()} ${plain}`);
}

function stoKodNorm(kod) {
  return String(kod ?? "")
    .trim()
    .toLocaleUpperCase("tr-TR");
}

function mikroSatirBasarili(apiJson) {
  const r = apiJson?.result?.[0];
  if (!r) return true;
  if (r.IsError === true) return false;
  if (r.StatusCode != null && Number(r.StatusCode) !== 200) return false;
  return true;
}

function mikroStokListesiSatirlariAyikla(apiJson) {
  const r0 = apiJson?.result?.[0];
  const d = r0?.Data ?? r0?.data;
  if (!d || typeof d !== "object") return [];
  const o = /** @type {Record<string, unknown>} */ (d);
  const sl =
    o.StokListesi ??
    o.stokListesi ??
    o.list ??
    o.Liste ??
    o.Stoklar ??
    o.stoklar ??
    o.rows ??
    o.Rows;
  if (Array.isArray(sl)) return sl;
  if (sl && typeof sl === "object" && !Array.isArray(sl)) return [sl];
  return [];
}

function mikroStokListesiSatirOzet(row) {
  if (!row || typeof row !== "object") return {};
  const R = /** @type {Record<string, unknown>} */ (row);
  /** @type {Record<string, unknown>} */
  const normKey = {};
  for (const [k, v] of Object.entries(R)) {
    normKey[String(k).toLowerCase().replace(/\s/g, "")] = v;
  }
  const pickStr = (keys) => {
    for (const key of keys) {
      const kl = key.toLowerCase().replace(/\s/g, "");
      const v = normKey[kl];
      if (v == null) continue;
      const s = String(v).trim();
      if (s) return s;
    }
    return "";
  };
  const pickNum = (keys) => {
    for (const key of keys) {
      const kl = key.toLowerCase().replace(/\s/g, "");
      const v = normKey[kl];
      if (v == null || v === "") continue;
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
    return null;
  };
  const pickBool = (keys) => {
    for (const key of keys) {
      const kl = key.toLowerCase().replace(/\s/g, "");
      const v = normKey[kl];
      if (typeof v === "boolean") return v;
      if (v === 1 || v === 0) return Boolean(v);
    }
    return null;
  };

  const sto_kod = pickStr(["sto_kod", "stokkodu", "stokkod", "stok_kod"]);
  const sto_Guid = pickStr(["sto_guid", "stoguid", "sto_kart_guid"]);
  const sto_isim = pickStr(["sto_isim", "stoisim"]) || pickStr(["sto_kisa_ismi"]);
  const sto_kisa_ismi = pickStr(["sto_kisa_ismi"]);
  const sto_birim1_ad = pickStr(["sto_birim1_ad"]);
  const bar_kodu = pickStr(["bar_kodu", "barkodu", "sto_barkod", "barkod"]);
  const sto_anagrup_kod = pickStr(["sto_anagrup_kod", "stoanagrupkod"]);

  /** @type {Record<string, unknown>} */
  const out = {};
  if (sto_kod) out.sto_kod = sto_kod;
  if (sto_Guid) out.sto_Guid = sto_Guid;
  if (sto_isim) out.sto_isim = sto_isim;
  if (sto_kisa_ismi) out.sto_kisa_ismi = sto_kisa_ismi;
  if (sto_birim1_ad) out.sto_birim1_ad = sto_birim1_ad;
  if (bar_kodu) out.bar_kodu = bar_kodu;
  if (sto_anagrup_kod) out.sto_anagrup_kod = sto_anagrup_kod;
  const perv = pickNum(["sto_perakende_vergi"]);
  const topt = pickNum(["sto_toptan_vergi"]);
  const mal = pickNum(["sto_standartmaliyet"]);
  const pk = pickBool(["sto_pasif_fl"]);
  if (perv != null) out.sto_perakende_vergi = perv;
  if (topt != null) out.sto_toptan_vergi = topt;
  if (mal != null) out.sto_standartmaliyet = mal;
  if (pk != null) out.sto_pasif_fl = pk;
  return out;
}

async function mikroStokTamListeCek(auth, firmaKodu) {
  const sayfaBoyutu = Math.max(
    1,
    Number.parseInt(String(process.env.STOK_TAMPON_SAYFA_BOYUTU ?? "500"), 10) || 500,
  );
  const maxTur = Math.max(
    1,
    Number.parseInt(String(process.env.STOK_TAMPON_MAX_TUR ?? "500"), 10) || 500,
  );
  const cy = auth.calismaYili;
  /** @type {Map<string, Record<string, unknown>>} */
  const benzersiz = new Map();

  for (let tur = 0, index = 0; tur < maxTur; tur++) {
    const mikro = {
      ApiKey: API_KEY,
      CalismaYili: cy,
      FirmaKodu: firmaKodu,
      KullaniciKodu: auth.kullaniciKodu,
      Sifre: buildPasswordHash(auth.sifre),
    };
    const payload = {
      IlkTarih: "1900-01-01",
      Index: index,
      Mikro: mikro,
      Size: String(sayfaBoyutu),
      SonTarih: "2099-12-31",
      Sort: "-sto_kod",
      StokKod: "",
      TarihTipi: 2,
    };

    process.stdout.write(
      `\rMikro sayfa ${tur + 1} çekiliyor (Index=${index}, Size=${sayfaBoyutu})…`,
    );

    const upstream = await fetch(API_STOK_LISTESI_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
    });
    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Mikro yanıtı JSON değil (HTTP ${upstream.status}).`);
    }
    if (!upstream.ok || !mikroSatirBasarili(data)) {
      const msg =
        data?.result?.[0]?.ErrorMessage ||
        `StokListesiV2 başarısız (HTTP ${upstream.status}).`;
      throw new Error(String(msg));
    }

    const list = mikroStokListesiSatirlariAyikla(data);
    const ozet = list
      .map((row) => mikroStokListesiSatirOzet(row))
      .filter((o) => String(o.sto_kod ?? "").trim());

    const ham = list.length;
    if (!ham) break;

    for (const o of ozet) {
      const kod = String(o.sto_kod ?? "").trim();
      if (!kod || benzersiz.has(kod)) continue;
      benzersiz.set(kod, o);
    }

    if (ham < sayfaBoyutu) break;
    index += 1;
  }

  process.stdout.write("\n");
  return [...benzersiz.values()];
}

async function main() {
  const dryRun = argFlag("dry-run");
  const kullaniciKodu =
    argVal("kullanici", process.env.MIKRO_JUMP_KULLANICI || "SRV");
  const sifre = argVal("sifre", process.env.MIKRO_JUMP_SIFRE || "145306");
  const firmaKodu = argVal("firma", FIRMA_KODU);
  const calismaYili =
    Number.parseInt(
      argVal("yil", String(process.env.MIKRO_CALISMA_YILI || new Date().getFullYear())),
      10,
    ) || new Date().getFullYear();

  if (!kullaniciKodu) {
    console.error("Kullanıcı kodu gerekli (--kullanici veya MIKRO_JUMP_KULLANICI).");
    process.exit(1);
  }

  if (!(await stokKartDbAktifMi())) {
    console.error(
      "MariaDB bağlantısı yok. .env içinde MARIADB_HOST, MARIADB_USER, MARIADB_PASSWORD, MARIADB_DATABASE kontrol edin.",
    );
    process.exit(1);
  }

  console.log("=== Stok DB eksik doldurma (tek seferlik) ===");
  console.log(`Firma: ${firmaKodu}  Yıl: ${calismaYili}  Kullanıcı: ${kullaniciKodu}`);
  console.log(`Mikro URL: ${API_STOK_LISTESI_URL}`);
  if (dryRun) console.log("Mod: DRY-RUN (DB yazılmayacak)\n");

  const dbOnceki = await stokKartlariSay(firmaKodu, calismaYili);
  const dbOzet = await stokKartlariListeOzet(firmaKodu, calismaYili);
  const dbKodSet = new Set(dbOzet.map((r) => stoKodNorm(r.sto_kod)).filter(Boolean));
  console.log(`DB mevcut kayıt: ${dbOnceki} (benzersiz sto_kod: ${dbKodSet.size})`);

  console.log("\nMikro stok listesi çekiliyor…");
  const mikroListe = await mikroStokTamListeCek(
    { kullaniciKodu, sifre, calismaYili },
    firmaKodu,
  );
  console.log(`Mikro toplam kart: ${mikroListe.length}`);

  const eksik = mikroListe.filter(
    (o) =>
      !dbKodSet.has(stoKodNorm(o.sto_kod)) &&
      !stokKartAcmaEngelliMi(o.sto_kod),
  );
  const engelliAtlanan = mikroListe.filter(
    (o) =>
      !dbKodSet.has(stoKodNorm(o.sto_kod)) &&
      stokKartAcmaEngelliMi(o.sto_kod),
  ).length;
  console.log(`DB'de eksik (eklenecek): ${eksik.length}`);
  if (engelliAtlanan > 0) {
    console.log(
      `StokKaydet engelli (010101 TAHTA PALET / 010102 SUNTA): ${engelliAtlanan} atlandı`,
    );
  }

  if (eksik.length === 0) {
    console.log("\nTamam — eklenecek eksik stok yok.");
    return;
  }

  const ornek = eksik.slice(0, 15).map((o) => String(o.sto_kod ?? ""));
  console.log(`Örnek eksik kodlar: ${ornek.join(", ")}${eksik.length > 15 ? " …" : ""}`);

  if (dryRun) {
    console.log("\nDry-run bitti. Gerçek yazım için --dry-run olmadan çalıştırın.");
    return;
  }

  console.log("\nMariaDB'ye yazılıyor…");
  const yazilan = await stokKartlariTopluUpsert(firmaKodu, calismaYili, eksik, {
    artimSenkron: true,
  });
  const dbSonra = await stokKartlariSay(firmaKodu, calismaYili);
  console.log(`Yazılan (upsert denemesi): ${yazilan}`);
  console.log(`DB kayıt sayısı: ${dbOnceki} → ${dbSonra} (+${dbSonra - dbOnceki})`);
  console.log("\nBitti.");
}

main().catch((e) => {
  console.error("\nHATA:", e instanceof Error ? e.message : e);
  process.exit(1);
});
