/**
 * Arifoğlu — Mikro Jump e-irsaliye kabul (360231).
 *
 * Akış: aç → giriş → ana ekran → 360231 → tarih filtresi → grid kopyala →
 * GİB Id eşleştir → İrsaliyeye bağlı kontrol → satıra git → Alt+K →
 * kabul formu (2×Tab, depo, seri, proje, sorumluluk, 4×Tab).
 *
 * Kullanım:
 *   node scripts/mikro-jump-arifoglu.mjs --ilk-tarih 2026-01-02 --son-tarih 2026-08-31 --irsaliye-no ARI2026000005486
 *   node scripts/mikro-jump-arifoglu.mjs --mock --ilk-tarih 2026-01-02 --son-tarih 2026-08-31 --irsaliye-no EIR2026000035679
 */
import dotenv from "dotenv";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  yapilandirmaOku,
  mikroJumpAcDeneme,
  mikroJumpTamAkis,
  mikroJumpTarihTusDizisi,
  mikroJumpHedefEkrandaMi,
  mikroJumpSadeceSayilarGonder,
  mikroJumpSadeceTusGonder,
  mikroJumpMetinVeTusGonder,
  mikroJumpMockModunuAyarla,
  mikroJumpMockAktifMi,
  mikroJumpMockPanosuAyarla,
  MIKRO_JUMP_GELEN_IRSALIYELER_BASLIK,
  mikroJumpGelenIrsaliyelerBasligiDogrula,
  mikroJumpGelenIrsaliyeGridBekleVeKopyala,
  mikroJumpHedefGridIndeksIleSatiraGit,
  mikroJumpIrsaliyeKabulFormuBekle,
  mikroJumpTamamenKapat,
} from "./mikro-jump-ac.mjs";
import {
  irsaliyeSeriHarfiCikar,
  projeKoduCoz,
  srmmKoduCoz,
} from "../arifogluSubeCoz.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, "..", ".env") });

const ARIFOLU_HEDEF_KOD = "360231";

/** 360231 ekranında son tarihten sonraki vergi kimlik no filtresi. */
const ARIFOLU_VERGI_KIMLIK_NO =
  String(process.env.MIKRO_JUMP_ARIFOLU_VKN || "0790278023").trim();

/** Mock grid TSV — İrsaliyeye bağlı / GİB Id sütunları gerçek ekranla uyumlu. */
const MOCK_GRID_TSV = [
  "İrsaliyeye bağlı\tID\tGİB Id\tİrsaliye No",
  "Yanlış\txxx1\tEIR2026000035679\tEIR001",
  "Doğru\txxx2\tARI2026000005050\tARI001",
  "Yanlış\txxx3\tARI2026000005486\tARI002",
].join("\n");

/**
 * @param {string} s
 */
function hucreNorm(s) {
  return String(s ?? "")
    .trim()
    .toLocaleLowerCase("tr-TR")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ı/g, "i");
}

/**
 * @param {string} tsv
 */
export function arifogluGelenIrsaliyeTsvParse(tsv) {
  const satirlar = String(tsv || "")
    .split(/\r?\n/)
    .filter((l) => l.trim());
  if (satirlar.length < 2) {
    return { ok: false, mesaj: "TSV boş veya yalnızca başlık satırı içeriyor." };
  }

  const baslikHucre = satirlar[0].split("\t");
  const idxBagli = baslikHucre.findIndex((h) => {
    const n = hucreNorm(h);
    return n.includes("irsaliyeye") && n.includes("bagli");
  });
  const idxGib = baslikHucre.findIndex((h) => {
    const n = hucreNorm(h);
    return n === "gib id" || n.endsWith("gib id");
  });

  if (idxBagli < 0 || idxGib < 0) {
    return {
      ok: false,
      mesaj: "TSV başlığında GİB Id veya İrsaliyeye bağlı sütunu bulunamadı.",
    };
  }

  /** @type {Array<{ index: number, irsaliyeyeBagli: string, gibId: string, hucreler: string[] }>} */
  const kayitlar = [];
  for (let i = 1; i < satirlar.length; i++) {
    const hucreler = satirlar[i].split("\t");
    const gibId = String(hucreler[idxGib] ?? "").trim();
    if (!gibId) continue;
    kayitlar.push({
      index: kayitlar.length,
      irsaliyeyeBagli: String(hucreler[idxBagli] ?? "").trim(),
      gibId,
      hucreler,
    });
  }

  return { ok: true, satirlar: kayitlar, idxBagli, idxGib };
}

/**
 * Tek satır TSV / panodan GİB Id çıkar (Ctrl+C yalnızca seçili satır).
 * @param {string} metin
 * @param {number} idxGib
 */
export function arifogluGibIdTekSatirdanAl(metin, idxGib) {
  const satirlar = String(metin || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const satir of satirlar) {
    const norm = hucreNorm(satir);
    if (norm.includes("gib id") && norm.includes("\t")) continue;
    const hucreler = satir.split("\t");
    if (idxGib >= 0 && idxGib < hucreler.length) {
      const gib = String(hucreler[idxGib] ?? "").trim();
      if (gib) return gib;
    }
    for (const h of hucreler) {
      const t = String(h ?? "").trim();
      if (/^(ARI|EIR)\d/i.test(t)) return t;
    }
  }
  return "";
}

/**
 * @param {Array<{ gibId: string }>} satirlar
 * @param {string} gibId
 */
export function arifogluGibIdIndeksBul(satirlar, gibId) {
  const hedef = String(gibId ?? "")
    .trim()
    .toLocaleUpperCase("tr-TR");
  if (!hedef) return -1;
  return satirlar.findIndex(
    (s) => s.gibId.toLocaleUpperCase("tr-TR") === hedef,
  );
}

/**
 * @param {string} deger
 * @returns {"dogru"|"yanlis"|"bilinmiyor"}
 */
function bagliDurumuDegerlendir(deger) {
  const n = hucreNorm(deger);
  if (n === "dogru") return "dogru";
  if (n === "yanlis") return "yanlis";
  return "bilinmiyor";
}

/**
 * Alt+K sonrası kabul formu: 2× Tab → depo → seri → proje → sorumluluk → 4× Tab.
 * @param {ReturnType<typeof arifogluJumpYapilandirmaOku>} cfg
 * @param {{ depoNo?: number | string, seriHarfi?: string, projeKodu?: string, sorumlulukKodu?: string }} alanlar
 */
export async function arifogluIrsaliyeKabulFormuDoldur(cfg, alanlar = {}) {
  const depoNo = Number(alanlar.depoNo);
  const seriHarfi = String(alanlar.seriHarfi ?? "").trim().toLocaleUpperCase("tr-TR");
  const projeKodu = String(alanlar.projeKodu ?? "").trim();
  const sorumlulukKodu = String(alanlar.sorumlulukKodu ?? "").trim();

  if (!Number.isFinite(depoNo) || depoNo <= 0) {
    return { ok: false, mesaj: "Depo no geçersiz veya eksik." };
  }
  if (!seriHarfi) {
    return { ok: false, mesaj: "İrsaliye seri harfi çıkarılamadı." };
  }
  if (!projeKodu) {
    return { ok: false, mesaj: "Proje kodu eksik." };
  }
  if (!sorumlulukKodu) {
    return { ok: false, mesaj: "Sorumluluk kodu eksik." };
  }

  if (mikroJumpMockAktifMi()) {
    console.log("[mikro-jump-arifoglu][MOCK] kabul formu dolduruldu.");
    return {
      ok: true,
      mesaj: "Mock: kabul formu dolduruldu.",
      depoNo,
      seriHarfi,
      projeKodu,
      sorumlulukKodu,
    };
  }

  const formBekle = await mikroJumpIrsaliyeKabulFormuBekle(cfg, {
    fallbackMs: 1500,
  });

  console.log(
    `[mikro-jump-arifoglu] Kabul formu${formBekle.algilandi ? "" : " (UI algısız fallback)"}; 2×Tab → depo=${depoNo} → seri=${seriHarfi} → proje=${projeKodu} → srm=${sorumlulukKodu} → 4×Tab`,
  );

  await bekle(Math.max(cfg.adimArasiMs, 300));

  for (let i = 0; i < 2; i++) {
    let tus = mikroJumpSadeceTusGonder("{TAB}");
    if (tus !== "OK") {
      return { ok: false, mesaj: `Tab ${i + 1}/2 başarısız (${tus}).` };
    }
    if (i < 1) await bekle(Math.max(cfg.adimArasiMs, 180));
  }
  await bekle(cfg.adimArasiMs);

  console.log(`[mikro-jump-arifoglu] Kabul formu: depo ${depoNo}`);
  let tus = mikroJumpSadeceSayilarGonder(String(Math.trunc(depoNo)));
  if (tus !== "OK") {
    return { ok: false, mesaj: `Depo no gönderilemedi (${tus}).` };
  }
  await bekle(160);
  tus = mikroJumpSadeceTusGonder("{TAB}");
  if (tus !== "OK") {
    return { ok: false, mesaj: `Depo sonrası Tab başarısız (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log(`[mikro-jump-arifoglu] Kabul formu: seri ${seriHarfi}`);
  tus = mikroJumpMetinVeTusGonder(seriHarfi, "{TAB}");
  if (tus !== "OK") {
    return { ok: false, mesaj: `Seri harfi gönderilemedi (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log(`[mikro-jump-arifoglu] Kabul formu: proje ${projeKodu}`);
  tus = mikroJumpMetinVeTusGonder(projeKodu, "{TAB}");
  if (tus !== "OK") {
    return { ok: false, mesaj: `Proje kodu gönderilemedi (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log(`[mikro-jump-arifoglu] Kabul formu: sorumluluk ${sorumlulukKodu}`);
  tus = mikroJumpMetinVeTusGonder(sorumlulukKodu, "");
  if (tus !== "OK") {
    return { ok: false, mesaj: `Sorumluluk kodu gönderilemedi (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log("[mikro-jump-arifoglu] Kabul formu: sorumluluk sonrası 4× Tab…");
  for (let i = 0; i < 4; i++) {
    tus = mikroJumpSadeceTusGonder("{TAB}");
    if (tus !== "OK") {
      return { ok: false, mesaj: `Sorumluluk sonrası Tab ${i + 1}/4 başarısız (${tus}).` };
    }
    if (i < 3) await bekle(Math.max(cfg.adimArasiMs, 180));
  }
  await bekle(cfg.adimArasiMs);

  /**
   * «İleri» düğmesine basma (kabulü tamamlar). Canlı test edilene kadar varsayılan KAPALI:
   * .env MIKRO_JUMP_ARIFOLU_ILERI_BAS=1 ile açılır. Kapalıyken eski davranış (yalnızca form doldurma).
   */
  const ileriBas = String(process.env.MIKRO_JUMP_ARIFOLU_ILERI_BAS ?? "").trim() === "1";
  if (ileriBas) {
    console.log("[mikro-jump-arifoglu] Kabul formu: «İleri» (Enter)…");
    tus = mikroJumpSadeceTusGonder("{ENTER}");
    if (tus !== "OK") {
      return { ok: false, mesaj: `«İleri» gönderilemedi (${tus}).` };
    }
    const bekleMs = Number(process.env.MIKRO_JUMP_ARIFOLU_ILERI_BEKLE_MS) || 4000;
    await bekle(bekleMs);
  }

  console.log(`[mikro-jump-arifoglu] Kabul formu tamamlandı${ileriBas ? " («İleri» basıldı)" : " («İleri» basılmadı — MIKRO_JUMP_ARIFOLU_ILERI_BAS kapalı)"}.`);
  return {
    ok: true,
    ileriBasildi: ileriBas,
    mesaj: ileriBas ? "Kabul formu dolduruldu ve «İleri» basıldı." : "Kabul formu dolduruldu.",
    depoNo,
    seriHarfi,
    projeKodu,
    sorumlulukKodu,
  };
}

/**
 * Görev alanlarından kabul formu parametrelerini üret.
 * @param {{ eIrsaliyeID?: string, magazaNo?: number | string, depoNo?: number | string, subeAdi?: string, projeKodu?: string, sorumlulukKodu?: string, seriHarfi?: string }} gorev
 */
export function arifogluKabulFormuParametreleri(gorev = {}) {
  const eIrsaliyeID = String(gorev.eIrsaliyeID ?? "").trim();
  const magazaNoRaw = gorev.depoNo ?? gorev.magazaNo;
  const depoNo = Number(magazaNoRaw);
  const seriHarfi =
    String(gorev.seriHarfi ?? "").trim() || irsaliyeSeriHarfiCikar(eIrsaliyeID);
  const projeKodu = projeKoduCoz({
    projeKodu: gorev.projeKodu,
    subeAdi: gorev.subeAdi,
    magazaNo: depoNo,
    depoNo,
  });
  const sorumlulukKodu = srmmKoduCoz({
    sorumlulukKodu: gorev.sorumlulukKodu,
    subeAdi: gorev.subeAdi,
    magazaNo: depoNo,
    depoNo,
  });
  return { depoNo, seriHarfi, projeKodu, sorumlulukKodu };
}

/**
 * 360231 grid: başlık doğrula → kopyala → parse → GİB Id eşleştir → bağlılık.
 * @param {ReturnType<typeof arifogluJumpYapilandirmaOku>} cfg
 * @param {{ eIrsaliyeID?: string, mockTsv?: string, magazaNo?: number, depoNo?: number, subeAdi?: string, projeKodu?: string, sorumlulukKodu?: string, seriHarfi?: string }} gorev
 */
export async function arifogluGelenIrsaliyeGridIsle(cfg, gorev = {}) {
  const eIrsaliyeID = String(gorev.eIrsaliyeID ?? "").trim();
  if (!eIrsaliyeID) {
    return { durum: "hata", mesaj: "eIrsaliyeID (GİB Id) belirtilmedi." };
  }

  console.log("[mikro-jump-arifoglu] Grid: pencere başlığı doğrulanıyor…");
  const baslik = mikroJumpGelenIrsaliyelerBasligiDogrula(cfg);
  if (!baslik.ok) {
    return {
      durum: "hata",
      mesaj: `Beklenen pencere başlığı bulunamadı: "${MIKRO_JUMP_GELEN_IRSALIYELER_BASLIK}". Mevcut: ${baslik.baslik || "—"}`,
      baslik: baslik.baslik,
    };
  }
  console.log(
    `[mikro-jump-arifoglu] Grid: başlık OK (${baslik.baslik}${baslik.kaynak ? `, kaynak=${baslik.kaynak}` : ""}).`,
  );

  console.log("[mikro-jump-arifoglu] Grid: veri yükleniyor ve kopyalanıyor…");
  const grid = await mikroJumpGelenIrsaliyeGridBekleVeKopyala(cfg, {
    mockTsv: gorev.mockTsv,
  });
  if (!grid.ok) {
    return { durum: "hata", mesaj: grid.mesaj || "Grid verisi alınamadı." };
  }

  const parse = arifogluGelenIrsaliyeTsvParse(grid.tsv);
  if (!parse.ok) {
    return { durum: "hata", mesaj: parse.mesaj || "TSV ayrıştırılamadı." };
  }

  const hedefNorm = eIrsaliyeID.toLocaleUpperCase("tr-TR");
  const hedefIndex = parse.satirlar.findIndex(
    (s) => s.gibId.toLocaleUpperCase("tr-TR") === hedefNorm,
  );
  const satir = hedefIndex >= 0 ? parse.satirlar[hedefIndex] : null;
  if (!satir) {
    return {
      durum: "bulunamadi",
      mesaj: `GİB Id grid'de bulunamadı: ${eIrsaliyeID} (${grid.satirSayisi} kayıt tarandı).`,
      eIrsaliyeID,
      satirSayisi: grid.satirSayisi,
    };
  }

  console.log(
    `[mikro-jump-arifoglu] Grid: eşleşme — index=${hedefIndex}, İrsaliyeye bağlı=${satir.irsaliyeyeBagli}`,
  );

  const bagli = bagliDurumuDegerlendir(satir.irsaliyeyeBagli);
  if (bagli === "dogru") {
    return {
      durum: "zaten_bagli",
      mesaj: `İrsaliye zaten bağlı (GİB Id: ${eIrsaliyeID}).`,
      eIrsaliyeID,
      irsaliyeyeBagli: satir.irsaliyeyeBagli,
      satir,
      satirSayisi: grid.satirSayisi,
    };
  }

  if (bagli !== "yanlis") {
    return {
      durum: "hata",
      mesaj: `İrsaliyeye bağlı değeri beklenmiyor: "${satir.irsaliyeyeBagli}"`,
      eIrsaliyeID,
      satir,
    };
  }

  console.log(
    `[mikro-jump-arifoglu] Grid: satıra gidiliyor (index ${hedefIndex})…`,
  );
  const git = await mikroJumpHedefGridIndeksIleSatiraGit(cfg, {
    hedefIndex,
    idxGib: parse.idxGib,
    satirlar: parse.satirlar,
    hedefGibId: eIrsaliyeID,
  });
  if (!git.ok) {
    return {
      durum: "hata",
      mesaj: git.mesaj || "Satıra gidilemedi.",
      eIrsaliyeID,
      satir,
    };
  }

  const formParam = arifogluKabulFormuParametreleri(gorev);
  console.log(
    `[mikro-jump-arifoglu] Grid: Alt+K sonrası kabul formu (depo=${formParam.depoNo}, seri=${formParam.seriHarfi})…`,
  );
  const form = await arifogluIrsaliyeKabulFormuDoldur(cfg, formParam);
  if (!form.ok) {
    return {
      durum: "hata",
      mesaj: form.mesaj || "Kabul formu doldurulamadı.",
      eIrsaliyeID,
      satir,
      formParam,
    };
  }

  return {
    durum: "devam_edilebilir",
    mesaj: `İrsaliye kabul formu dolduruldu (GİB Id: ${eIrsaliyeID}).`,
    eIrsaliyeID,
    irsaliyeyeBagli: satir.irsaliyeyeBagli,
    satir,
    satirSayisi: grid.satirSayisi,
    kabulFormu: form,
  };
}

/** @param {number} ms */
function bekle(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** @param {string} gorevId */
function arifogluJumpSonucDosyasi(gorevId) {
  return join(__dirname, "..", "tmp", "mikro-jump", `arifoglu-${String(gorevId ?? "").trim()}.json`);
}

/**
 * UI durum sorgusu için ilerleme dosyası (görev id yoksa yazılmaz).
 * @param {string} gorevId
 * @param {Record<string, unknown>} veri
 */
function arifogluJumpDurumYaz(gorevId, veri) {
  const id = String(gorevId ?? "").trim();
  if (!id) return;
  const dir = join(__dirname, "..", "tmp", "mikro-jump");
  mkdirSync(dir, { recursive: true });
  const dosya = arifogluJumpSonucDosyasi(id);
  /** @type {Record<string, unknown>} */
  let mevcut = {};
  try {
    mevcut = JSON.parse(readFileSync(dosya, "utf8"));
  } catch {
    /* ilk yazım */
  }
  writeFileSync(
    dosya,
    JSON.stringify({
      ...mevcut,
      ...veri,
      guncelleme: new Date().toISOString(),
    }),
    "utf8",
  );
}

/**
 * Başarılı kabul sonrası Mikro Jump'ı kapat.
 * @param {ReturnType<typeof arifogluJumpYapilandirmaOku>} cfg
 * @param {Record<string, unknown>} grid
 * @param {string} temelMesaj
 */
async function arifogluMikroKapatVeDon(cfg, grid, temelMesaj) {
  if (mikroJumpMockAktifMi()) {
    return { ...grid, mikroKapatildi: false };
  }
  console.log("[mikro-jump-arifoglu] Kabul tamamlandı — Mikro Jump kapatılıyor…");
  const kapatildi = await mikroJumpTamamenKapat(cfg);
  return {
    ...grid,
    mikroKapatildi: kapatildi,
    mesaj: kapatildi
      ? `${temelMesaj} Mikro Jump kapatıldı.`
      : `${temelMesaj} Mikro Jump kapatılamadı.`,
  };
}

/** @param {string} name @param {string} [fallback] */
function argVal(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")) {
    return String(process.argv[i + 1]).trim();
  }
  return fallback;
}

/** Arifoğlu e-irsaliye kabul ekranı (360231) yapılandırması. */
export function arifogluJumpYapilandirmaOku() {
  const base = yapilandirmaOku();
  const ekIpuclari = String(
    process.env.MIKRO_JUMP_ARIFOLU_HEDEF_IPUCU ||
      "Gelen irsaliyeler,e-İrsaliye,e-irsaliye,irsaliye kabul,360231",
  )
    .split(/[,;|]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    ...base,
    hedefProgramKodu: ARIFOLU_HEDEF_KOD,
    hedefEkranIpuclari: [...new Set([ARIFOLU_HEDEF_KOD, ...ekIpuclari])],
  };
}

/**
 * 360231 ekranında tarih aralığı: ilk tarih → Tab → son tarih → 2× Tab →
 * VKN → 2× Tab.
 * @param {ReturnType<typeof arifogluJumpYapilandirmaOku>} cfg
 * @param {{ ilkTarih?: string, sonTarih?: string }} gorev
 */
export async function arifogluIrsaliyeTarihFiltresi(cfg, gorev) {
  const ilkTus = mikroJumpTarihTusDizisi(gorev?.ilkTarih ?? "");
  const sonTus = mikroJumpTarihTusDizisi(gorev?.sonTarih ?? "");
  if (!ilkTus || !sonTus) {
    return {
      durum: "hata",
      mesaj: "Tarih aralığı eksik veya geçersiz (ilkTarih / sonTarih).",
    };
  }

  console.log(
    `[mikro-jump-arifoglu] Tarih filtresi: ilk=${gorev.ilkTarih} (${ilkTus}), son=${gorev.sonTarih} (${sonTus})`,
  );

  if (!mikroJumpMockAktifMi() && !mikroJumpHedefEkrandaMi(cfg)) {
    const deadline = Date.now() + cfg.hedefEkranTimeoutSn * 1000;
    while (Date.now() < deadline && !mikroJumpHedefEkrandaMi(cfg)) {
      await bekle(400);
    }
  }
  if (!mikroJumpMockAktifMi() && !mikroJumpHedefEkrandaMi(cfg)) {
    return {
      durum: "hata",
      mesaj: "360231 e-irsaliye ekranı henüz hazır değil; tarih tuşlanmadı.",
    };
  }

  await bekle(Math.max(cfg.adimArasiMs, 800));

  console.log(`[mikro-jump-arifoglu] ilk tarih: ${ilkTus}`);
  let tus = mikroJumpSadeceSayilarGonder(ilkTus);
  if (tus !== "OK") {
    return { durum: "hata", mesaj: `İlk tarih gönderilemedi (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log("[mikro-jump-arifoglu] ilk tarih sonrası Tab…");
  tus = mikroJumpSadeceTusGonder("{TAB}");
  if (tus !== "OK") {
    return { durum: "hata", mesaj: `Tab gönderilemedi (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log(`[mikro-jump-arifoglu] son tarih: ${sonTus}`);
  tus = mikroJumpSadeceSayilarGonder(sonTus);
  if (tus !== "OK") {
    return { durum: "hata", mesaj: `Son tarih gönderilemedi (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log("[mikro-jump-arifoglu] son tarih sonrası 2× Tab…");
  for (let i = 0; i < 2; i++) {
    tus = mikroJumpSadeceTusGonder("{TAB}");
    if (tus !== "OK") {
      return {
        durum: "hata",
        mesaj: `Tab ${i + 1}/2 gönderilemedi (${tus}).`,
      };
    }
    await bekle(220);
  }

  console.log(`[mikro-jump-arifoglu] vergi kimlik no: ${ARIFOLU_VERGI_KIMLIK_NO}`);
  tus = mikroJumpSadeceSayilarGonder(ARIFOLU_VERGI_KIMLIK_NO);
  if (tus !== "OK") {
    return {
      durum: "hata",
      mesaj: `Vergi kimlik no gönderilemedi (${tus}).`,
    };
  }
  await bekle(cfg.adimArasiMs);

  console.log("[mikro-jump-arifoglu] VKN sonrası 2× Tab…");
  for (let i = 0; i < 2; i++) {
    tus = mikroJumpSadeceTusGonder("{TAB}");
    if (tus !== "OK") {
      return {
        durum: "hata",
        mesaj: `Tab ${i + 1}/2 gönderilemedi (${tus}).`,
      };
    }
    await bekle(220);
  }

  console.log("[mikro-jump-arifoglu] Tarih filtresi tamamlandı (360231).");
  return {
    durum: "giris_tamam",
    mesaj: "360231 ekranı açıldı; tarih aralığı girildi.",
    jumpFiltre: { ilkTus, sonTus, vergiKimlikNo: ARIFOLU_VERGI_KIMLIK_NO },
  };
}

/**
 * Tam akış: Mikro aç → giriş → ana ekran → 360231 → tarih filtresi.
 * @param {{ ilkTarih?: string, sonTarih?: string, eIrsaliyeID?: string, magazaNo?: number, depoNo?: number, subeAdi?: string, projeKodu?: string, sorumlulukKodu?: string }} gorev
 */
export async function arifogluIrsaliyeKabulJumpAkisi(gorev = {}) {
  const cfg = arifogluJumpYapilandirmaOku();
  const gorevId = String(gorev.gorevId ?? "").trim();
  /** @param {Record<string, unknown>} v */
  const durumYaz = (v) => arifogluJumpDurumYaz(gorevId, v);

  if (!cfg.kullanici || !cfg.veritabani || !cfg.sifre) {
    const sonuc = {
      durum: "hata",
      mesaj:
        "Mikro Jump giriş bilgileri (.env) eksik: MIKRO_JUMP_KULLANICI, MIKRO_JUMP_SIFRE, MIKRO_JUMP_VERITABANI.",
    };
    durumYaz({ ...sonuc, bitti: true, basarili: false, asama: "hata" });
    return sonuc;
  }

  if (mikroJumpMockAktifMi()) {
    console.warn(
      "[mikro-jump-arifoglu] MOCK modu — gerçek tuş/giriş yapılmaz; akış sırasını test etmek içindir.",
    );
  } else {
    console.log(
      `[mikro-jump-arifoglu] Giriş: kullanıcı=${cfg.kullanici}, veritabanı=${cfg.veritabani}, şifre=(.env tanımlı)`,
    );
    console.log(
      `[mikro-jump-arifoglu] Hedef program: ${cfg.hedefProgramKodu} (e-irsaliye kabul)`,
    );
  }

  durumYaz({
    durum: "calisiyor",
    asama: "mikro",
    mesaj: "Mikro Jump açılıyor…",
    bitti: false,
    eIrsaliyeID: gorev.eIrsaliyeID,
  });
  console.log("[mikro-jump-arifoglu] 1/4 Mikro Jump açılıyor…");
  const ac = await mikroJumpAcDeneme();
  if (ac.durum === "hata") {
    const sonuc = { durum: "hata", mesaj: ac.mesaj || "Mikro Jump açılamadı." };
    durumYaz({ ...sonuc, bitti: true, basarili: false, asama: "hata" });
    return sonuc;
  }
  console.log(`[mikro-jump-arifoglu] 1/4 ${ac.mesaj || ac.durum}`);

  durumYaz({
    durum: "calisiyor",
    asama: "giris",
    mesaj: "Giriş ve 360231 ekranı hazırlanıyor…",
    bitti: false,
  });
  console.log(
    "[mikro-jump-arifoglu] 2/4 Giriş + ana ekran + 360231 (mikro-jump-ac logları aşağıda)…",
  );
  const giris = await mikroJumpTamAkis(cfg, null, { hedefEkrandaDur: true });
  if (giris.durum !== "giris_tamam") {
    durumYaz({ ...giris, bitti: true, basarili: false, asama: "hata" });
    return giris;
  }
  console.log(`[mikro-jump-arifoglu] 2/4 ${giris.mesaj || "Hedef ekran hazır."}`);

  durumYaz({
    durum: "calisiyor",
    asama: "filtre",
    mesaj: "Tarih aralığı giriliyor…",
    bitti: false,
  });
  console.log("[mikro-jump-arifoglu] 3/4 Tarih aralığı giriliyor…");
  const filtre = await arifogluIrsaliyeTarihFiltresi(cfg, gorev);
  if (filtre.durum !== "giris_tamam") {
    durumYaz({ ...filtre, bitti: true, basarili: false, asama: "hata" });
    return filtre;
  }
  console.log(`[mikro-jump-arifoglu] 3/4 ${filtre.mesaj || "Tarih filtresi tamam."}`);

  durumYaz({
    durum: "calisiyor",
    asama: "grid",
    mesaj: "İrsaliye seçiliyor ve kabul formu dolduruluyor…",
    bitti: false,
  });
  console.log("[mikro-jump-arifoglu] 4/4 Grid kontrolü ve satır seçimi…");
  const grid = await arifogluGelenIrsaliyeGridIsle(cfg, gorev);
  console.log(`[mikro-jump-arifoglu] 4/4 ${grid.mesaj || grid.durum}`);

  const basarili = grid.durum === "devam_edilebilir" || grid.durum === "zaten_bagli";
  if (basarili && !mikroJumpMockAktifMi()) {
    const temelMesaj =
      grid.mesaj ||
      (grid.durum === "zaten_bagli"
        ? `İrsaliye zaten bağlı (GİB Id: ${gorev.eIrsaliyeID || "—"}).`
        : `İrsaliye kabul formu dolduruldu (GİB Id: ${gorev.eIrsaliyeID || "—"}).`);
    const sonuc = await arifogluMikroKapatVeDon(cfg, grid, temelMesaj);
    durumYaz({
      ...sonuc,
      bitti: true,
      basarili: true,
      asama: "tamam",
    });
    return sonuc;
  }

  durumYaz({
    ...grid,
    bitti: true,
    basarili,
    asama: basarili ? "tamam" : "hata",
  });
  return grid;
}

async function main() {
  const mock = process.argv.includes("--mock");
  if (mock) {
    mikroJumpMockModunuAyarla(true);
    mikroJumpMockPanosuAyarla(MOCK_GRID_TSV);
  }

  const gorev = {
    ilkTarih: argVal("ilk-tarih"),
    sonTarih: argVal("son-tarih"),
    eIrsaliyeID: argVal("irsaliye-no"),
    magazaNo: Number(argVal("magaza-no")) || undefined,
    depoNo: Number(argVal("depo-no")) || undefined,
    subeAdi: argVal("sube-adi"),
    projeKodu: argVal("proje-kodu"),
    sorumlulukKodu: argVal("sorumluluk-kodu"),
    gorevId: argVal("gorev-id"),
    mockTsv: mock ? MOCK_GRID_TSV : undefined,
  };

  console.log("[mikro-jump-arifoglu] Arifoğlu e-irsaliye kabul akışı başlıyor…");
  try {
    const sonuc = await arifogluIrsaliyeKabulJumpAkisi(gorev);
    console.log(`[mikro-jump-arifoglu] ${sonuc.durum}: ${sonuc.mesaj || ""}`);
    const basarili =
      sonuc.durum === "devam_edilebilir" || sonuc.durum === "zaten_bagli";
    if (!basarili) {
      process.exitCode = 1;
    }
  } catch (err) {
    const mesaj = err instanceof Error ? err.message : String(err ?? "");
    arifogluJumpDurumYaz(gorev.gorevId, {
      durum: "hata",
      mesaj,
      bitti: true,
      basarili: false,
      asama: "hata",
    });
    throw err;
  }
}

const calistir = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (calistir) {
  main().catch((err) => {
    console.error("[mikro-jump-arifoglu] hata:", err?.message || err);
    process.exitCode = 1;
  });
}
