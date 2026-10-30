/**
 * Mikro’ya YAZMADAN — çoklu irsaliye / eksik kalem hedef seçimi kuru testi.
 * Gerçek Kabul/Kaydet/Duzelt çağrılmaz.
 */
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import { arsivListe, arsivGet } from "../faturaArsivDb.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

function ok(m) {
  console.log(`  ✓ ${m}`);
}
function fail(m) {
  console.log(`  ✗ ${m}`);
  process.exitCode = 1;
}
function info(m) {
  console.log(`  · ${m}`);
}

function irsaliyeNoNormalizeEsle(s) {
  return String(s || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
}

function irsaliyeNoListedeEsles(ham, irsaliyeListe) {
  const n = irsaliyeNoNormalizeEsle(ham);
  if (!n || !Array.isArray(irsaliyeListe)) return "";
  const nTire = n.replace(/-/g, "");
  for (const x of irsaliyeListe) {
    const xn = irsaliyeNoNormalizeEsle(x);
    if (!xn) continue;
    if (xn === n || xn.replace(/-/g, "") === nTire) return String(x).trim();
  }
  return "";
}

function irsaliyeSeriSiraParse(irsaliyeNo) {
  const t = String(irsaliyeNo ?? "").trim();
  const m = /^([A-Za-z0-9]{1,24})-(\d{1,9})$/.exec(t);
  if (!m) return null;
  const sira = Number.parseInt(m[2], 10);
  if (!Number.isFinite(sira) || sira < 0) return null;
  return { seri: m[1], sira };
}

function mikroSqlSatirEvrakAnahtari(rec) {
  const seri = String(rec.sth_evrakno_seri ?? "").trim();
  const sira = Number(rec.sth_evrakno_sira);
  if (!seri || !Number.isFinite(sira)) return "";
  return `${seri.toUpperCase()}|${Math.trunc(sira)}`;
}

function mikroIrsaliyeEvrakMapOlustur(irsaliyeListe, sqlSatirlar) {
  const map = {};
  const rows = Array.isArray(sqlSatirlar) ? sqlSatirlar : [];
  for (const ham of irsaliyeListe || []) {
    const ticari = String(ham ?? "").trim();
    if (!ticari) continue;
    const ticU = ticari.toUpperCase();
    const ticCompact = ticU.replace(/-/g, "");
    const parsed = ticU.match(/^([A-Z0-9]{1,24})-(\d+)$/);
    for (const row of rows) {
      const o = row || {};
      const belge = String(o.sth_belge_no ?? "")
        .trim()
        .toUpperCase()
        .replace(/\s+/g, "");
      const rSer = String(o.sth_evrakno_seri ?? "").trim();
      const rSir = Number(o.sth_evrakno_sira);
      const belgeEslesme =
        !!belge &&
        (belge === ticCompact ||
          belge.includes(ticCompact) ||
          ticCompact.includes(belge));
      const seriEslesme =
        !!parsed &&
        rSer.toUpperCase() === String(parsed[1]).toUpperCase() &&
        rSir === Number(parsed[2]);
      if (!belgeEslesme && !seriEslesme) continue;
      if (!rSer || !Number.isFinite(rSir) || rSir < 0) continue;
      map[ticari] = {
        sth_evrakno_seri: rSer,
        sth_evrakno_sira: Math.trunc(rSir),
      };
      break;
    }
  }
  return map;
}

function irsaliyeMikrodaOlmayanlariListele(irsaliyeListe, sqlSatirlar) {
  const map = mikroIrsaliyeEvrakMapOlustur(irsaliyeListe, sqlSatirlar);
  return (irsaliyeListe || [])
    .map((x) => String(x ?? "").trim())
    .filter((ir) => ir && !map[ir]);
}

function irsaliyeMiktarEslesir(a, b) {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  return Math.abs(x - y) < 0.0001;
}

/** Eski davranış: miktar uymazsa GUID yok. Yeni: stok adayı döner. */
function guidBulEski(sql, sto, miktar) {
  const adaylar = [];
  for (const row of sql) {
    if (String(row.sth_stok_kod) !== sto) continue;
    const g = row.sth_Guid;
    if (miktar > 0 && irsaliyeMiktarEslesir(miktar, row.sth_miktar)) return g;
    adaylar.push(g);
  }
  if (miktar > 0) return "";
  return adaylar[0] ?? "";
}

function guidBulYeni(sql, sto, miktar) {
  const adaylar = [];
  for (const row of sql) {
    if (String(row.sth_stok_kod) !== sto) continue;
    const g = row.sth_Guid;
    if (miktar > 0 && irsaliyeMiktarEslesir(miktar, row.sth_miktar)) return g;
    adaylar.push(g);
  }
  return adaylar[0] ?? "";
}

/**
 * Satır hedefi (yeni kuralın özeti).
 * @returns {{ hedef: string|null, neden: string }}
 */
function hedefSec(satirRefs, irsaliyeListe, sqlSatirlar) {
  const map = mikroIrsaliyeEvrakMapOlustur(irsaliyeListe, sqlSatirlar);
  for (const r of satirRefs) {
    const irNo = irsaliyeNoListedeEsles(r, irsaliyeListe) || String(r).trim();
    if (!irNo) continue;
    if (map[irNo]) return { hedef: irNo, neden: "satır Despatch → Mikro’da var" };
    const p = irsaliyeSeriSiraParse(irNo);
    if (p) {
      const ev = `${p.seri.toUpperCase()}|${p.sira}`;
      const sqlVar = sqlSatirlar.some((row) => mikroSqlSatirEvrakAnahtari(row) === ev);
      if (sqlVar) return { hedef: irNo, neden: "satır Despatch → Sql evrak" };
      return { hedef: null, neden: "satır Despatch var ama Mikro’da yok → ekleme YOK (Kaydet gerekir)" };
    }
  }
  if (satirRefs.length > 0) {
    return { hedef: null, neden: "satır ref çözülemedi → yanlış belgeye düşme YOK" };
  }
  if (irsaliyeListe.length === 1) {
    return { hedef: irsaliyeListe[0], neden: "tek irsaliye fallback" };
  }
  return { hedef: null, neden: "çoklu + satır ref yok → tahmin yok" };
}

function xmlHeaderIrsaliyeNolari(xml) {
  const out = [];
  const re =
    /<(?:[\w-]+:)?DespatchDocumentReference>[\s\S]*?<(?:[\w-]+:)?ID[^>]*>([^<]+)<\/(?:[\w-]+:)?ID>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const id = String(m[1] || "").trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

function xmlLineDespatchGruplari(xml) {
  /** @type {Map<string, number>} */
  const grup = new Map();
  const lineRe =
    /<(?:[\w-]+:)?InvoiceLine\b[\s\S]*?<\/(?:[\w-]+:)?InvoiceLine>/gi;
  let lm;
  while ((lm = lineRe.exec(xml))) {
    const block = lm[0];
    const refs = [];
    const re =
      /<(?:[\w-]+:)?DespatchDocumentReference>[\s\S]*?<(?:[\w-]+:)?ID[^>]*>([^<]+)<\/(?:[\w-]+:)?ID>/gi;
    let m;
    while ((m = re.exec(block))) {
      const id = String(m[1] || "").trim();
      if (id) refs.push(id);
    }
    if (!refs.length) continue;
    const key = refs[0];
    grup.set(key, (grup.get(key) || 0) + 1);
  }
  return grup;
}

console.log("\n=== A) Miktar farkı → güncelle vs ekle ===");
{
  const sql = [
    { sth_Guid: "G-1", sth_stok_kod: "0001", sth_miktar: 8 },
  ];
  const eski = guidBulEski(sql, "0001", 10);
  const yeni = guidBulYeni(sql, "0001", 10);
  info(`fatura miktar 10, irsaliye 8 → eski GUID=«${eski || "yok"}», yeni GUID=«${yeni || "yok"}»`);
  if (!eski && yeni === "G-1") ok("yeni mantık güncelle için GUID bağlıyor; eski ekle yoluna düşerdi");
  else fail("miktar fallback beklenen gibi değil");
}

console.log("\n=== B) Kısmi eksik irsaliye tespiti ===");
{
  const liste = ["ABC-100", "ABC-200", "ABC-300"];
  const sqlSadeceIlk = [
    {
      sth_belge_no: "ABC-100",
      sth_evrakno_seri: "ABC",
      sth_evrakno_sira: 100,
      sth_Guid: "g1",
      sth_stok_kod: "X",
    },
  ];
  const eksik = irsaliyeMikrodaOlmayanlariListele(liste, sqlSadeceIlk);
  info(`Mikro’da sadece ABC-100 var → eksik: ${eksik.join(", ")}`);
  if (eksik.length === 2 && eksik.includes("ABC-200") && eksik.includes("ABC-300")) {
    ok("eksik belgeler doğru ayrıldı (Kaydet adayları); var olana yapıştırılmaz");
  } else fail("eksik liste beklenen gibi değil");
}

console.log("\n=== C) Satır hedef seçimi (eski vs yeni davranış) ===");
{
  const liste = ["ABC-100", "ABC-200"];
  const sql = [
    {
      sth_belge_no: "ABC-100",
      sth_evrakno_seri: "ABC",
      sth_evrakno_sira: 100,
    },
  ];
  /* Eski: listedeki ilk → ABC-100. Yeni: satır ABC-200 diyorsa null (Kaydet). */
  const eskiHedef = liste[0];
  const yeni = hedefSec(["ABC-200"], liste, sql);
  info(`satır Despatch=ABC-200, Mikro’da yalnızca ABC-100`);
  info(`eski davranış yapıştırırdı → ${eskiHedef}`);
  info(`yeni → hedef=${yeni.hedef ?? "null"} (${yeni.neden})`);
  if (yeni.hedef === null) ok("yanlış irsaliyeye ekleme engellendi");
  else fail("ABC-200 satırı var olana gitmemeliydi");

  const varOlan = hedefSec(["ABC-100"], liste, sql);
  if (varOlan.hedef === "ABC-100") ok("var olan irsaliyeye doğru hedef");
  else fail("ABC-100 hedefi bulunamadı");
}

console.log("\n=== D) Arşiv XML — çoklu irsaliye örnekleri (salt okuma) ===");
{
  const liste = arsivListe("SRV", 80, 0);
  const rows = Array.isArray(liste) ? liste : [];
  let coklu = 0;
  let ornek = 0;
  for (const ozet of rows) {
    const g = String(ozet.guid || "").trim();
    if (!g) continue;
    const fat = arsivGet("SRV", g);
    const xml = String(fat?.xml_metin || "").trim();
    if (!xml) continue;
    const irler = xmlHeaderIrsaliyeNolari(xml);
    if (irler.length < 2) continue;
    coklu++;
    if (ornek >= 3) continue;
    ornek++;
    const grup = xmlLineDespatchGruplari(xml);
    const no = fat.e_fatura_id || g.slice(0, 8);
    info(`fatura ${no}: header irsaliye [${irler.join(", ")}]`);
    info(
      `  satır Despatch grupları: ${[...grup.entries()].map(([k, n]) => `${k}×${n}`).join(" | ") || "(satır ref yok)"}`,
    );
    /* Simülasyon: yalnızca ilk irsaliye Mikro’da var */
    const sqlFake = [
      {
        sth_belge_no: irler[0],
        sth_evrakno_seri: irsaliyeSeriSiraParse(irler[0])?.seri || "X",
        sth_evrakno_sira: irsaliyeSeriSiraParse(irler[0])?.sira || 1,
      },
    ];
    const eksik = irsaliyeMikrodaOlmayanlariListele(irler, sqlFake);
    info(`  simülasyon (sadece «${irler[0]}» var) → Kaydet adayı: [${eksik.join(", ")}]`);
    let yanlisYapistirmaEngeli = 0;
    for (const [ref] of grup) {
      const h = hedefSec([ref], irler, sqlFake);
      if (ref !== irler[0] && h.hedef === null) yanlisYapistirmaEngeli++;
    }
    if (eksik.length) {
      ok(`  ${no}: ${eksik.length} eksik belge için Kaydet yolu; yanlış yapıştırma engeli örnekleri=${yanlisYapistirmaEngeli}`);
    }
  }
  info(`çoklu irsaliyeli XML’li arşiv kaydı: ${coklu}`);
  if (coklu === 0) info("bu örnekte çoklu irsaliye XML yok — mantık testleri A–C yeterli");
}

console.log("\n=== Özet ===");
console.log(
  "Mikro’ya hiçbir yazma yapılmadı. Mantık kuru koşuda doğrulandı; canlı Kabul hâlâ gerçek fatura ister.\n",
);
