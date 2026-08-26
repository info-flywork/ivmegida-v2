import fs from "fs";
import path from "path";
import crypto from "crypto";
import dotenv from "dotenv";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const envPath = path.join(root, ".env");
if (fs.existsSync(envPath)) {
  const buf = fs.readFileSync(envPath);
  let text =
    buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe
      ? buf.subarray(2).toString("utf16le")
      : buf.toString("utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  Object.assign(process.env, dotenv.parse(text));
}

const API_KEY =
  process.env.API_KEY ||
  "hGnzEfw8rgFMPc2SULEQiv91kbyyjIrUq5G0fJNsAkZ9C2DdkV9nm2+C/pd9RUwSpecmIffmbhor7yDMba19nwiSNU2FEN8A6UGcI1SWHb8=";
const FIRMA_KODU = process.env.FIRMA_KODU || "IG25";
const GIRIS_URL =
  process.env.API_LOGIN_URL ||
  "http://192.168.1.100:8094/Api/APIMethods/APILogin";
const LISTE_URL =
  process.env.API_EIRSALIYE_LISTESI_URL ||
  "http://192.168.1.100:8094/Api/APIMethods/EIrsaliyeListesiV2";

const kullaniciKodu = process.env.MIKRO_JUMP_KULLANICI || "SRV";
const sifre = process.env.MIKRO_JUMP_SIFRE || "";
const calismaYili = 2026;

const hedefler = new Set(
  [
    "ARI2026000007121",
    "ARI2026000007122",
    "ARI2026000007124",
    "ARI2026000007127",
    "ARI2026000007128",
    "ARI2026000007129",
  ].map((x) => x.toUpperCase()),
);

function todayYmd() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function buildPasswordHash(sifreHam) {
  const plain = String(sifreHam ?? "");
  return crypto
    .createHash("md5")
    .update(`${todayYmd()} ${plain}`, "utf8")
    .digest("hex");
}

function ayikla(data) {
  const list = data?.result?.[0]?.Data?.list;
  return Array.isArray(list) ? list : [];
}

function girisOkMu(gj) {
  const r = gj?.result?.[0];
  if (!r) return true;
  if (r.IsError === true) return false;
  if (r.StatusCode != null && Number(r.StatusCode) !== 200) return false;
  return true;
}

async function main() {
  if (!API_KEY) {
    console.error("API_KEY yok");
    process.exit(1);
  }
  const sifreHash = buildPasswordHash(sifre);
  const girisBody = {
    FirmaKodu: FIRMA_KODU,
    CalismaYili: String(calismaYili),
    ApiKey: API_KEY,
    KullaniciKodu: kullaniciKodu,
    Sifre: sifreHash,
    FirmaNo: 0,
    SubeNo: 0,
  };
  const gr = await fetch(GIRIS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(girisBody),
  });
  const gj = await gr.json();
  if (!girisOkMu(gj)) {
    console.error("Giriş başarısız", gj?.result?.[0]?.ErrorMessage || gj);
    process.exit(1);
  }
  console.log("giriş ok", todayYmd());

  const ilk = process.argv[2] || "2026-01-02";
  const son = process.argv[3] || "2026-08-26";
  /** @type {Record<string, unknown>[]} */
  let tum = [];
  for (let index = 0; index < 40; index++) {
    const mikro = {
      ApiKey: API_KEY,
      CalismaYili: calismaYili,
      FirmaKodu: FIRMA_KODU,
      KullaniciKodu: kullaniciKodu,
      Sifre: sifreHash,
      IlkTarih: ilk,
      SonTarih: son,
      Index: index,
      Size: 250,
      EIrsaliyeTipi: 1,
    };
    const ur = await fetch(LISTE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ Mikro: mikro }),
    });
    const uj = await ur.json();
    const parca = ayikla(uj);
    tum = tum.concat(parca);
    if (parca.length < 250) break;
  }

  console.log("toplam gelen", tum.length);
  const hitler = tum.filter((x) =>
    hedefler.has(String(x.eIrsaliyeID ?? x.EIrsaliyeID ?? "").trim().toUpperCase()),
  );
  console.log("hedef eşleşen", hitler.length);
  for (const x of hitler) {
    console.log(
      JSON.stringify(
        {
          eIrsaliyeID: x.eIrsaliyeID ?? x.EIrsaliyeID,
          guid: x.guid ?? x.Guid,
          cariUnvan: x.cariUnvan,
          irsaliyeDurumKodu: x.irsaliyeDurumKodu ?? x.IrsaliyeDurumKodu,
          irsaliyeDurumAciklamasi: x.irsaliyeDurumAciklamasi,
          gIBDurumKodu: x.gIBDurumKodu,
          gIBDurumAciklamasi: x.gIBDurumAciklamasi,
        },
        null,
        2,
      ),
    );
  }

  /** Durum dağılımı (Arifoğlu içeren) */
  const ari = tum.filter((x) =>
    String(x.cariUnvan || "")
      .toLocaleLowerCase("tr-TR")
      .includes("arifo"),
  );
  /** @type {Map<string, number>} */
  const say = new Map();
  for (const x of ari) {
    const k = `${x.irsaliyeDurumKodu || "?"} | ${x.irsaliyeDurumAciklamasi || "?"}`;
    say.set(k, (say.get(k) || 0) + 1);
  }
  console.log("--- Arifoğlu durum dağılımı ---");
  for (const [k, n] of [...say.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(n, k);
  }

  if (!hitler.length) {
    const yaklasik = tum.filter((x) =>
      String(x.eIrsaliyeID ?? "")
        .toUpperCase()
        .includes("ARI202600000712"),
    );
    console.log("yaklaşık 712x adet", yaklasik.length);
    for (const x of yaklasik.slice(0, 20)) {
      console.log(
        x.eIrsaliyeID,
        "|",
        x.irsaliyeDurumKodu,
        "|",
        x.irsaliyeDurumAciklamasi,
        "|",
        String(x.cariUnvan || "").slice(0, 40),
      );
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
