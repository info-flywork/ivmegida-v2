import dotenv from "dotenv";
import express from "express";
import cors from "cors";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import os from "os";
import { spawn, execSync } from "node:child_process";
import { fileURLToPath } from "url";
import {
  arsivGet,
  arsivListe,
  arsivListeKabulBekleyen,
  arsivListeKabulEdilen,
  arsivSayimMikroKabul,
  arsivUpsert,
  kabulEvrakKaydet,
  arsivListeKabulEdilenTarih,
  arsivListeGuidler,
} from "./faturaArsivDb.mjs";
import {
  gunlukExcelBunnyYolu,
  gunlukExcelDosyaAdi,
  gunlukKabulExcelBuffer,
  istanbulGunUtcAralik,
  istanbulTarihAralikUtc,
  kabulRaporTarihEtiketi,
  istanbulYmd,
} from "./gunlukKabulRaporu.mjs";
import {
  irsaliyeSubeXmlDen,
  notMetnindenSubeCoz,
  MAGAZA_PROJE_KODU,
  MAGAZA_SRMM_KODU,
} from "./arifogluSubeCoz.mjs";
import {
  arifogluIrsaliyeDbGetMap,
  arifogluIrsaliyeDbGetByEIds,
  arifogluIrsaliyeDbUpsert,
  arifogluIrsaliyeDbUpsertBatch,
  arifogluIrsaliyeDbSayim,
} from "./arifogluIrsaliyeDb.mjs";
import {
  projeKoduCoz as arifogluProjeKoduCoz,
  srmmKoduCoz as arifogluSrmmKoduCoz,
} from "./arifogluSubeCoz.mjs";
import { arifogluFaturaPlaniOlustur, arifogluFaturaXmlOku } from "./arifogluAkis.mjs";
import { raporOzetiOlustur } from "./raporEkleri.mjs";
import {
  stokKartDbAktifMi,
  stokKartDbYapilandirildiMi,
  stokKartlariListeOzet,
  stokKartlariSay,
  stokKartlariTopluUpsert,
  stokKartlariDbKodSeti,
  stokKartlariTemizle,
  stokKartBugunSenkronMu,
  stokKartGunlukSenkronIsaretle,
  stokKartMetaGet,
  stokKartOzetUpsert,
  stokKartKodVeyaBarkodBul,
  stokKartIsimleBul,
} from "./stokKartDb.mjs";
import {
  faturaMariaDbAktifMi,
  faturaMariaUpsert,
} from "./faturaMariaDb.mjs";
import {
  stokKartAcmaEngelMesaji,
  stokKartAcmaEngelliMi,
  stokKartAcmaIsimEngelMesaji,
  stokKartAcmaIsimEngelliMi,
  stokKoduEslestirmeVaryantlari,
} from "./stokKartEngel.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPrimary = path.join(__dirname, ".env");
const envCwd = path.join(process.cwd(), ".env");

/**
 * .env — UTF-8, UTF-8 BOM veya UTF-16 LE (Windows Notepad "Unicode").
 * dotenv.config bazı ortamlarda anahtarı kaçırabildiği için parse sonrası process.env güncellenir.
 */
function envDosyasiniOkuVeUygula(absPath) {
  if (!fs.existsSync(absPath)) return;
  const buf = fs.readFileSync(absPath);
  let text;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    text = buf.subarray(2).toString("utf16le");
  } else {
    text = buf.toString("utf8");
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  }
  let parsed;
  try {
    parsed = dotenv.parse(text);
  } catch (e) {
    console.warn("[ivmegida] .env ayrıştırılamadı:", e.message);
    return;
  }
  for (const [key, val] of Object.entries(parsed)) {
    let v = String(val ?? "").trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1).trim();
    }
    process.env[key] = v;
  }
}

envDosyasiniOkuVeUygula(envPrimary);
if (
  !String(process.env.OPENAI_API_KEY ?? "").trim() &&
  fs.existsSync(envCwd) &&
  path.resolve(envCwd) !== path.resolve(envPrimary)
) {
  envDosyasiniOkuVeUygula(envCwd);
}

const app = express();
app.use(cors());
/** Büyük XML / arşiv JSON gövdeleri (varsayılan ~100kb PayloadTooLargeError verir) */
app.use(express.json({ limit: "50mb" }));
app.use(
  express.static(path.join(__dirname, "public"), {
    setHeaders(res, absPath) {
      if (/\.(?:js|html)$/i.test(absPath)) {
        res.setHeader(
          "Cache-Control",
          "no-store, no-cache, must-revalidate, proxy-revalidate",
        );
        res.setHeader("Pragma", "no-cache");
        res.setHeader("Expires", "0");
      }
    },
  }),
);

const API_LOGIN_URL =
  process.env.API_LOGIN_URL ||
  "http://192.168.1.100:8094/Api/APIMethods/APILogin";

const API_GELEN_FATURALAR_URL =
  process.env.API_GELEN_FATURALAR_URL ||
  "http://192.168.1.100:8094/Api/APIMethods/GelenFaturalarV2";

const BUNNY_STORAGE_ZONE = String(
  process.env.BUNNY_STORAGE_ZONE || "ivme",
).trim();
const BUNNY_STORAGE_PASSWORD = String(
  process.env.BUNNY_STORAGE_PASSWORD ||
    "0c887754-c82a-4c38-8ba0ffa5b127-a696-4500",
).trim();
const BUNNY_STORAGE_REGION = String(
  process.env.BUNNY_STORAGE_REGION || "",
).trim();
const BUNNY_PULL_BASE_URL = String(
  process.env.BUNNY_PULL_BASE_URL || "https://ivme.b-cdn.net",
)
  .trim()
  .replace(/\/+$/, "");

// Telegram — fatura kabul raporu bildirimi
const TELEGRAM_BOT_TOKEN = String(process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
const TELEGRAM_CHAT_ID = String(process.env.TELEGRAM_CHAT_ID ?? "").trim();

/**
 * Telegram üzerinden metin mesajı gönderir (HTML biçimli).
 * Ayar (token/chat) yoksa sessizce atlar; hata fırlatmaz ki asıl akışı bozmasın.
 * @param {string} metin HTML biçimli mesaj gövdesi
 * @param {string} [chatId] Hedef chat; verilmezse TELEGRAM_CHAT_ID kullanılır
 * @returns {Promise<boolean>} gönderim başarılıysa true
 */
/** Telegram HTML parse_mode için metni kaçışlar. */
function telegramHtmlKacis(deger) {
  return String(deger ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Fatura kabul raporu için göze hitap eden Telegram mesajı üretir.
 * Kabul edilen belge numaralarını (fatura + irsaliye) liste halinde yazar.
 * @param {object} p
 * @param {object|null} p.raporYapi Frontend'in gönderdiği yapı (faturaNo, cari, sube, irsaliyeNolar…)
 * @param {string} p.eFaturaID raporYapi yoksa yedek fatura numarası
 * @param {string} p.htmlUrl Raporun tam HTML linki
 */
// Yöre carisi Telegram'da bu tam ünvanla gösterilir (Mikro/GİB büyük harf/kısaltma gönderse de).
const YORE_TELEGRAM_UNVAN = "Yöre Süt Ürünleri Gıda ve İnş. Paz. Tic. A.Ş.";

function telegramKabulRaporMesaji({ raporYapi, eFaturaID, htmlUrl }) {
  const y = raporYapi && typeof raporYapi === "object" ? raporYapi : {};
  let cari = String(y.cari ?? "").trim();
  // Cari Yöre ise, gelen biçimden bağımsız olarak tercih edilen tam ünvanı yaz.
  if (cari && markaUnvanNormalize(cari).includes("yore sut")) {
    cari = YORE_TELEGRAM_UNVAN;
  }
  const sube = String(y.sube ?? "").trim();
  const faturaNo = String(y.faturaNo ?? eFaturaID ?? "").trim();
  const irsaliyeNolar = Array.isArray(y.irsaliyeNolar)
    ? y.irsaliyeNolar.map((x) => String(x ?? "").trim()).filter(Boolean)
    : [];

  // Kabul edilen tüm belge numaraları — tekrarları ele, sırayı koru.
  const numaralar = [...new Set([faturaNo, ...irsaliyeNolar].filter(Boolean))];

  const satirlar = ["🧾 <b>Fatura Kabul Raporu</b>"];
  if (cari) satirlar.push(`🏢 ${telegramHtmlKacis(cari)}`);
  if (sube) satirlar.push(`📍 ${telegramHtmlKacis(sube)}`);
  satirlar.push("");

  if (numaralar.length > 0) {
    satirlar.push("📋 <b>Kabul edilen fatura/irsaliye numaraları:</b>");
    for (const no of numaralar) satirlar.push(`• <code>${telegramHtmlKacis(no)}</code>`);
  } else {
    satirlar.push("📋 <i>Belge numarası bulunamadı.</i>");
  }

  // Rapor linki artık metnin içinde değil, mesajın altındaki gerçek butonda.
  const replyMarkup = htmlUrl
    ? {
        inline_keyboard: [
          [{ text: "📄 Raporu Görüntüle", url: String(htmlUrl) }],
        ],
      }
    : null;

  return { metin: satirlar.join("\n"), replyMarkup };
}

/**
 * Çoklu (toplu) fatura kabulü için tek birleşik Telegram mesajı üretir.
 * Kabul edilen tüm faturaları listeler; buton günlük excel raporuna bağlanır.
 * @param {object} p
 * @param {{ faturaNo?: string, cari?: string }[]} p.faturalar Kabul edilen faturalar
 * @param {string} [p.excelUrl] Günlük kabul excel raporunun URL'si (buton)
 */
function telegramTopluKabulMesaji({ faturalar, excelUrl }) {
  const liste = Array.isArray(faturalar) ? faturalar : [];
  const faturaNolar = [
    ...new Set(
      liste.map((f) => String(f?.faturaNo ?? "").trim()).filter(Boolean),
    ),
  ];

  // Tek cari varsa üstte göster; Yöre ise tam ünvanla.
  const cariler = [
    ...new Set(liste.map((f) => String(f?.cari ?? "").trim()).filter(Boolean)),
  ];
  let cariBaslik = "";
  if (cariler.length === 1) {
    cariBaslik = markaUnvanNormalize(cariler[0]).includes("yore sut")
      ? YORE_TELEGRAM_UNVAN
      : cariler[0];
  }

  const satirlar = ["🧾 <b>Fatura Kabul Raporu — Toplu</b>"];
  if (cariBaslik) satirlar.push(`🏢 ${telegramHtmlKacis(cariBaslik)}`);
  satirlar.push(`✅ <b>${faturaNolar.length}</b> fatura kabul edildi`, "");

  if (faturaNolar.length > 0) {
    satirlar.push("📋 <b>Kabul edilen fatura numaraları:</b>");
    for (const no of faturaNolar) satirlar.push(`• <code>${telegramHtmlKacis(no)}</code>`);
  } else {
    satirlar.push("📋 <i>Fatura numarası bulunamadı.</i>");
  }

  const replyMarkup = excelUrl
    ? {
        inline_keyboard: [
          [{ text: "Günlük Raporu Görüntüle", url: String(excelUrl) }],
        ],
      }
    : null;

  return { metin: satirlar.join("\n"), replyMarkup };
}

async function telegramMesajGonder(metin, secenekler = {}) {
  const chatId = secenekler.chatId || TELEGRAM_CHAT_ID;
  const replyMarkup = secenekler.replyMarkup || null;
  if (!TELEGRAM_BOT_TOKEN || !chatId) return false;
  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
    const yanit = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: metin,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
    });
    if (!yanit.ok) {
      console.warn(
        "[ivmegida][telegram]",
        yanit.status,
        await yanit.text().catch(() => ""),
      );
      return false;
    }
    return true;
  } catch (err) {
    console.warn(
      "[ivmegida][telegram] gönderim hatası:",
      err instanceof Error ? err.message : String(err ?? ""),
    );
    return false;
  }
}

function bunnyStorageBaseUrl() {
  const sub = BUNNY_STORAGE_REGION
    ? `${BUNNY_STORAGE_REGION}.storage.bunnycdn.com`
    : "storage.bunnycdn.com";
  return `https://${sub}`;
}

function bunnyStorageUrl(pathInZone) {
  const rel = String(pathInZone || "")
    .replace(/^\/+/, "")
    .replace(/\\/g, "/");
  return `${bunnyStorageBaseUrl()}/${encodeURIComponent(BUNNY_STORAGE_ZONE)}/${rel}`;
}

function bunnyPublicUrl(pathInZone) {
  const rel = String(pathInZone || "")
    .replace(/^\/+/, "")
    .replace(/\\/g, "/");
  return `${BUNNY_PULL_BASE_URL}/${rel}`;
}

async function bunnyTextYukle(pathInZone, text, contentType = "text/plain; charset=utf-8") {
  if (!BUNNY_STORAGE_ZONE || !BUNNY_STORAGE_PASSWORD) {
    throw new Error(
      "Bunny CDN ayarı eksik. BUNNY_STORAGE_ZONE ve BUNNY_STORAGE_PASSWORD tanımlayın.",
    );
  }
  const body = typeof text === "string" ? text : String(text ?? "");
  const r = await fetch(bunnyStorageUrl(pathInZone), {
    method: "PUT",
    headers: {
      AccessKey: BUNNY_STORAGE_PASSWORD,
      "Content-Type": contentType,
    },
    body,
  });
  if (!r.ok) {
    const t = await r.text().catch(() => "");
    throw new Error(`Bunny yükleme hatası (${r.status}): ${String(t || r.statusText).slice(0, 260)}`);
  }
}

async function bunnyBufferYukle(pathInZone, buffer, contentType) {
  if (!BUNNY_STORAGE_ZONE || !BUNNY_STORAGE_PASSWORD) {
    throw new Error(
      "Bunny CDN ayarı eksik. BUNNY_STORAGE_ZONE ve BUNNY_STORAGE_PASSWORD tanımlayın.",
    );
  }
  const r = await fetch(bunnyStorageUrl(pathInZone), {
    method: "PUT",
    headers: {
      AccessKey: BUNNY_STORAGE_PASSWORD,
      "Content-Type": contentType,
    },
    body: buffer,
  });
  if (!r.ok) {
    const t = await r.text().catch(() => "");
    throw new Error(`Bunny yükleme hatası (${r.status}): ${String(t || r.statusText).slice(0, 260)}`);
  }
}

/**
 * Belirtilen İstanbul günündeki kabul edilen faturalardan Excel üretir.
 * @param {string} kullaniciKodu
 * @param {string} [tarihYmd]
 */
async function gunlukKabulExcelUret(kullaniciKodu, tarihYmd) {
  const kk = String(kullaniciKodu ?? "").trim();
  const ymd = String(tarihYmd ?? "").trim() || istanbulYmd();
  const { startIso, endIso } = istanbulGunUtcAralik(ymd);
  const faturalar = arsivListeKabulEdilenTarih(kk, startIso, endIso);
  const buffer = await gunlukKabulExcelBuffer({
    tarihYmd: ymd,
    kullaniciKodu: kk,
    faturalar,
  });
  return { ymd, faturaSayisi: faturalar.length, buffer };
}

/**
 * Günlük Excel'i Bunny'ye yazar; CDN ayarı yoksa sessizce atlar.
 * @param {string} kullaniciKodu
 * @param {string} [tarihYmd]
 */
async function gunlukKabulExcelBunnyGuncelle(kullaniciKodu, tarihYmd) {
  if (!BUNNY_STORAGE_ZONE || !BUNNY_STORAGE_PASSWORD) return null;
  const { ymd, faturaSayisi, buffer } = await gunlukKabulExcelUret(
    kullaniciKodu,
    tarihYmd,
  );
  const yol = gunlukExcelBunnyYolu(kullaniciKodu, ymd);
  await bunnyBufferYukle(
    yol,
    buffer,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  return {
    ymd,
    faturaSayisi,
    path: yol,
    url: bunnyPublicUrl(yol),
  };
}

/** Mikro GelenFaturalarKabulV2 — güncellenen gelen faturayı kabul (EBelge UUID listesi) */
function mikroGelenFaturalarKabulUrlCoz() {
  const explicit = String(process.env.API_GELEN_FATURALAR_KABUL_URL ?? "").trim();
  if (explicit) return explicit;
  try {
    const u = new URL(API_GELEN_FATURALAR_URL);
    const p = u.pathname.replace(/\/+/g, "/");
    const replaced = p.replace(/gelenfaturalarv2$/i, "GelenFaturalarKabulV2");
    u.pathname =
      replaced !== p ? replaced : "/Api/APIMethods/GelenFaturalarKabulV2";
    return u.href.replace(/\/$/, "");
  } catch {
    return "http://192.168.1.100:8094/Api/APIMethods/GelenFaturalarKabulV2";
  }
}

const API_GELEN_FATURALAR_KABUL_URL = mikroGelenFaturalarKabulUrlCoz();

/**
 * Mikro AlimSatimEvragiKaydetV2 — gelen fatura kabulünden sonra alım/satım evrak kaydı (şube/satır parametreleri).
 * API_ALIM_SATIM_EVRAK_KAYDET_URL yoksa `GelenFaturalarV2` ile aynı host/path ön ekinden türetilir.
 */
function mikroAlimSatimEvragiKaydetUrlCoz() {
  const explicit = String(process.env.API_ALIM_SATIM_EVRAK_KAYDET_URL ?? "").trim();
  if (explicit) return explicit.replace(/\/$/, "");
  try {
    const u = new URL(API_GELEN_FATURALAR_URL);
    const p = u.pathname.replace(/\/+/g, "/");
    const replaced = p.replace(
      /gelenfaturalarv2$/i,
      "AlimSatimEvragiKaydetV2",
    );
    u.pathname =
      replaced !== p
        ? replaced
        : "/Api/APIMethods/AlimSatimEvragiKaydetV2";
    return u.href.replace(/\/$/, "");
  } catch {
    return "http://192.168.1.100:8094/Api/APIMethods/AlimSatimEvragiKaydetV2";
  }
}

const API_ALIM_SATIM_EVRAK_KAYDET_URL = mikroAlimSatimEvragiKaydetUrlCoz();

/** Alım/satım evrak satırında cari üçlüsü (Mikro) */
const ALIM_SATIM_CARI_KOD = "320.01.001";

/** Mikro’nun beklediği taban cha satırı; istemciden gelen alanlar üzerine yazılır */
const ALIM_SATIM_CHA_SATIR_VARSAYILAN = {
  cha_tip: 1,
  cha_cinsi: 6,
  cha_ticaret_turu: 0,
  cha_normal_Iade: 0,
  cha_evrak_tip: 0,
  cha_cari_cins: 0,
  cha_d_cins: 0,
  cha_d_kur: 1.0,
  cha_d_kurtar: null,
  cha_tpoz: 0,
  cha_kasa_hizkod: "",
  cha_kasa_hizmet: 0,
  cha_miktari: 0.0,
  cha_aratoplam: 0.0,
  cha_vergipntr: 0,
  cha_ft_iskonto1: 0.0,
  cha_isk_mas1: 0,
  cha_aciklama: "",
  cha_EArsiv_unvani_ad: "",
  cha_EArsiv_unvani_soyad: "",
  cha_EArsiv_daire_adi: "",
  cha_EArsiv_Vkn: "",
  cha_EArsiv_ulke: "",
  cha_EArsiv_Il: "",
  cha_EArsiv_tel_ulke_kod: "",
  cha_EArsiv_tel_bolge_kod: "",
  cha_EArsiv_tel_no: "",
  cha_EArsiv_mail: "",
};

/**
 * Mikro **proje** kodları — Mikro «Kayıt seçimi» KODU sütunu (arifogluSubeCoz.mjs).
 */
const ALIM_SATIM_PROJE_MAGAZADA_VARSAYILAN = MAGAZA_PROJE_KODU;

/**
 * Mikro **sorumluluk merkezi** kodları — 2. ekran KODU sütunu (arifogluSubeCoz.mjs).
 */
const ALIM_SATIM_SRMM_MAGAZADA_VARSAYILAN = MAGAZA_SRMM_KODU;

/**
 * Mikro’daki güncel kodlar için anahtarı string mağaza no tutan nesneler (.env ile **üzerine yazılır**).
 *
 * .env ile tek mağaza düzeltmek için:
 * ALIM_SATIM_PROJE_BY_MAGAZA_JSON={"11":"MYPRCODE"}
 * ALIM_SATIM_SRMM_BY_MAGAZA_JSON={"11":"MYSRMMCODE"}
 *
 * Varsayılan `ALIM_SATIM_*_MAGAZADA_VARSAYILAN` + env birleşimidir.
 *
 * @param {string} envAdi process.env anahtarı
 * @returns {Record<string, string>}
 */
function envMagazaDanMetinAlanHaritasiniOku(envAdi) {
  const ham = String(process.env[envAdi] ?? "").trim();
  if (!ham) return {};
  try {
    const o = JSON.parse(ham);
    if (!o || typeof o !== "object" || Array.isArray(o)) throw new SyntaxError();
    /** @type {Record<string, string>} */
    const out = {};
    for (const [k, v] of Object.entries(o)) {
      const key = String(k).trim();
      const val = String(v ?? "").trim();
      if (key && val) out[key] = val;
    }
    return out;
  } catch (e) {
    console.warn(
      `[ivmegida] ${envAdi} okunamadı (tek satır JSON nesne olmalı):`,
      e instanceof Error ? e.message : String(e),
    );
    return {};
  }
}

const ALIM_SATIM_PROJE_ENV_UZERI = envMagazaDanMetinAlanHaritasiniOku(
  "ALIM_SATIM_PROJE_BY_MAGAZA_JSON",
);
const ALIM_SATIM_SRMM_ENV_UZERI = envMagazaDanMetinAlanHaritasiniOku(
  "ALIM_SATIM_SRMM_BY_MAGAZA_JSON",
);

/** Proje kodu çözümü: varsayılan (ekran görüntüleri) + .env ile override */
const ALIM_SATIM_PROJE_MAGAZADA_COZUM = {
  ...ALIM_SATIM_PROJE_MAGAZADA_VARSAYILAN,
  ...ALIM_SATIM_PROJE_ENV_UZERI,
};
/** SRMM kodu çözümü */
const ALIM_SATIM_SRMM_MAGAZADA_COZUM = {
  ...ALIM_SATIM_SRMM_MAGAZADA_VARSAYILAN,
  ...ALIM_SATIM_SRMM_ENV_UZERI,
};

/**
 * Uygulama mağaza no (sipariş/şube özeti ile aynı, örn. 5=MALTEPE1) → Mikro şube kart `cha_subeno` / kök `SubeNo`.
 * Yoksa rakam olduğu gibi gönderilir. Yanlış kayıtlar için Mikro Kartlar » Şube sıra kodunu yazın (.env ile):
 * ALIM_SATIM_MIKTRO_CHA_SUBENO_BY_MAGAZA_JSON={"5":"2","11":"7"}
 *
 * Anahtâr **uygulama** mağaza numarası, değer **Mikro** şube no.
 */
const ALIM_SATIM_MIKTRO_CHA_SUBENO_BY_MAGAZA =
  envMagazaDanMetinAlanHaritasiniOku(
    "ALIM_SATIM_MIKTRO_CHA_SUBENO_BY_MAGAZA_JSON",
  );

/**
 * @param {number} uygMagazaNo
 */
function alimSatimMagazadanMikroChaSubeNo(uygMagazaNo) {
  const nHam = Number(uygMagazaNo);
  if (!Number.isFinite(nHam) || nHam < 1) return nHam;
  const v = ALIM_SATIM_MIKTRO_CHA_SUBENO_BY_MAGAZA[String(nHam)];
  if (v === undefined || String(v).trim() === "") return nHam;
  const nMk = Number(String(v).trim());
  return Number.isFinite(nMk) && nMk >= 1 ? nMk : nHam;
}

const API_GELEN_FATURA_PDF_URL =
  process.env.API_GELEN_FATURA_PDF_URL ||
  "http://192.168.1.100:8094/Api/APIMethods/GelenFaturaPdfV2";

const API_EBELGE_XML_URL =
  process.env.API_EBELGE_XML_URL ||
  "http://192.168.1.100:8094/Api/APIMethods/EBelgeXMLV2";

/** Mikro EIrsaliyeListesiV2 — gelen e-irsaliye listesi */
function mikroEIrsaliyeListesiUrlCoz() {
  const explicit = String(process.env.API_EIRSALIYE_LISTESI_URL ?? "").trim();
  if (explicit) return explicit;
  try {
    const u = new URL(API_GELEN_FATURALAR_URL);
    const p = u.pathname.replace(/\/[^/]*$/, "/EIrsaliyeListesiV2");
    return `${u.origin}${p}`;
  } catch {
    return "http://192.168.1.100:8094/Api/APIMethods/EIrsaliyeListesiV2";
  }
}

const API_EIRSALIYE_LISTESI_URL = mikroEIrsaliyeListesiUrlCoz();

/** Mikro EIrsaliyePdfV2 — gelen e-irsaliye PDF */
function mikroEIrsaliyePdfUrlCoz() {
  const explicit = String(process.env.API_EIRSALIYE_PDF_URL ?? "").trim();
  if (explicit) return explicit;
  try {
    const u = new URL(API_EIRSALIYE_LISTESI_URL);
    u.pathname = u.pathname.replace(/\/[^/]+$/i, "/EIrsaliyePdfV2");
    return u.href;
  } catch {
    return "http://192.168.1.100:8094/Api/APIMethods/EIrsaliyePdfV2";
  }
}

const API_EIRSALIYE_PDF_URL = mikroEIrsaliyePdfUrlCoz();

/** Mikro İrsaliyeDuzeltV2 — fatura kalemlerinin irsaliye satırı olarak gönderilmesi */
const API_IRSALIYE_DUZELT_URL =
  "http://192.168.1.100:8094/Api/APIMethods/IrsaliyeDuzeltV2";

/** Mikro IrsaliyeKaydetV2 — Mikro’da hiç olmayan irsaliye belgesini oluşturma */
function mikroIrsaliyeKaydetUrlCoz() {
  const explicit = String(process.env.API_IRSALIYE_KAYDET_URL ?? "").trim();
  if (explicit) return explicit.replace(/\/$/, "");
  try {
    const u = new URL(API_IRSALIYE_DUZELT_URL);
    u.pathname = u.pathname.replace(/\/[^/]+$/i, "/IrsaliyeKaydetV2");
    return u.href.replace(/\/$/, "");
  } catch {
    return "http://192.168.1.100:8094/Api/APIMethods/IrsaliyeKaydetV2";
  }
}

const API_IRSALIYE_KAYDET_URL = mikroIrsaliyeKaydetUrlCoz();

/** Mikro IrsaliyedenFaturaOlusturmaV2 — çıkış irsaliyesinden giriş faturası oluşturma */
function mikroIrsaliyedenFaturaOlusturUrlCoz() {
  const explicit = String(process.env.API_IRSALIYEDEN_FATURA_OLUSTUR_URL ?? "").trim();
  if (explicit) return explicit.replace(/\/$/, "");
  try {
    const u = new URL(API_IRSALIYE_DUZELT_URL);
    u.pathname = u.pathname.replace(
      /\/[^/]+$/i,
      "/IrsaliyedenFaturaOlusturmaV2",
    );
    return u.href.replace(/\/$/, "");
  } catch {
    return "http://192.168.1.100:8094/Api/APIMethods/IrsaliyedenFaturaOlusturmaV2";
  }
}

const API_IRSALIYEDEN_FATURA_OLUSTUR_URL = mikroIrsaliyedenFaturaOlusturUrlCoz();

function mikroJumpFiltreSinyalDizini() {
  return path.join(__dirname, "tmp", "mikro-jump");
}

/**
 * @param {string} gorevId
 * @param {{ gibIlkTarih?: string, gibSonTarih?: string, faturaBelgeNo?: string }} gorev
 */
/** Mikro Jump / belge no — harfler büyük (ES12026000002729). */
function mikroFaturaBelgeNoBuyukHarf(no) {
  return String(no ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
}

function mikroJumpFiltreSinyaliYaz(gorevId, gorev) {
  const id = String(gorevId ?? "").trim();
  if (!id) return false;
  const dir = mikroJumpFiltreSinyalDizini();
  fs.mkdirSync(dir, { recursive: true });
  const dosya = path.join(dir, `${id}.json`);
  fs.writeFileSync(
    dosya,
    JSON.stringify({
      gibIlkTarih: String(gorev.gibIlkTarih ?? "").trim(),
      gibSonTarih: String(gorev.gibSonTarih ?? "").trim(),
      faturaBelgeNo: mikroFaturaBelgeNoBuyukHarf(gorev.faturaBelgeNo),
      hazir: true,
      zaman: new Date().toISOString(),
    }),
    "utf8",
  );
  return true;
}

/** @param {string} gorevId */
function mikroJumpFiltreSinyaliIptal(gorevId) {
  const id = String(gorevId ?? "").trim();
  if (!id) return;
  const dir = mikroJumpFiltreSinyalDizini();
  fs.mkdirSync(dir, { recursive: true });
  const dosya = path.join(dir, `${id}.json`);
  fs.writeFileSync(
    dosya,
    JSON.stringify({ iptal: true, zaman: new Date().toISOString() }),
    "utf8",
  );
}

/** @param {string} gorevId */
function mikroJumpTopluBaglamaDosyasi(gorevId) {
  return path.join(mikroJumpFiltreSinyalDizini(), `toplu-${gorevId}.json`);
}

/** @param {string} gorevId */
function mikroJumpArifogluSonucDosyasi(gorevId) {
  return path.join(mikroJumpFiltreSinyalDizini(), `arifoglu-${gorevId}.json`);
}

/**
 * @param {string} gorevId
 * @param {Record<string, unknown>} veri
 */
function mikroJumpArifogluSonucYaz(gorevId, veri) {
  const id = String(gorevId ?? "").trim();
  if (!id) return false;
  const dir = mikroJumpFiltreSinyalDizini();
  fs.mkdirSync(dir, { recursive: true });
  /** @type {Record<string, unknown>} */
  let mevcut = {};
  try {
    mevcut = JSON.parse(fs.readFileSync(mikroJumpArifogluSonucDosyasi(id), "utf8"));
  } catch {
    /* ilk yazım */
  }
  fs.writeFileSync(
    mikroJumpArifogluSonucDosyasi(id),
    JSON.stringify({
      ...mevcut,
      ...veri,
      guncelleme: new Date().toISOString(),
    }),
    "utf8",
  );
  return true;
}

/**
 * @param {string} gorevId
 * @param {Array<{ gibIlkTarih?: string, gibSonTarih?: string, faturaBelgeNo?: string }>} faturalar
 */
function mikroJumpTopluBaglamaGoreviYaz(gorevId, faturalar) {
  const id = String(gorevId ?? "").trim();
  if (!id) return false;
  const liste = (Array.isArray(faturalar) ? faturalar : [])
    .map((f) => ({
      gibIlkTarih: String(f?.gibIlkTarih ?? "").trim(),
      gibSonTarih: String(f?.gibSonTarih ?? "").trim(),
      faturaBelgeNo: mikroFaturaBelgeNoBuyukHarf(f?.faturaBelgeNo),
    }))
    .filter((f) => f.gibIlkTarih && f.gibSonTarih && f.faturaBelgeNo);
  if (!liste.length) return false;
  const dir = mikroJumpFiltreSinyalDizini();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    mikroJumpTopluBaglamaDosyasi(id),
    JSON.stringify({ faturalar: liste, zaman: new Date().toISOString() }),
    "utf8",
  );
  return true;
}

/**
 * Mikro Jump sürecini zorla kapat (yeniden bağlama öncesi).
 * @param {string} [processName]
 * @returns {{ kapandi: boolean, onceCalisiyordu: boolean, hata?: string }}
 */
function mikroJumpSureciniKapat(processName) {
  const ad = String(
    processName || process.env.MIKRO_JUMP_PROCESS_NAME || "MikroJump",
  )
    .replace(/\.exe$/i, "")
    .trim() || "MikroJump";
  const adEsc = ad.replace(/'/g, "''");
  try {
    const once = execSync(
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "if (Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue) { 'VAR' } else { 'YOK' }"`,
      { encoding: "utf8", windowsHide: true },
    ).trim();
    const onceCalisiyordu = once === "VAR";
    if (!onceCalisiyordu) {
      return { kapandi: true, onceCalisiyordu: false };
    }
    execSync(
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "Stop-Process -Name '${adEsc}' -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 800; if (Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue) { 'VAR' } else { 'YOK' }"`,
      { encoding: "utf8", windowsHide: true },
    );
    const sonra = execSync(
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "if (Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue) { 'VAR' } else { 'YOK' }"`,
      { encoding: "utf8", windowsHide: true },
    ).trim();
    return { kapandi: sonra === "YOK", onceCalisiyordu: true };
  } catch (err) {
    return {
      kapandi: false,
      onceCalisiyordu: true,
      hata: err instanceof Error ? err.message : String(err ?? ""),
    };
  }
}

/**
 * Mikro Jump otomasyonunu arka planda başlat (fire-and-forget).
 * @param {{ gibIlkTarih?: string, gibSonTarih?: string, faturaBelgeNo?: string, paralel?: boolean, topluBaglama?: boolean, sadeceFiltre?: boolean, force?: boolean, gorevId?: string }} [gorev]
 * @returns {{ baslatildi: boolean, pid?: number, hata?: string, gorevId?: string }}
 */
function mikroJumpAkisiniBaslat(gorev = {}) {
  try {
    const scriptPath = path.join(__dirname, "scripts", "mikro-jump-ac.mjs");
    if (!fs.existsSync(scriptPath)) {
      return { baslatildi: false, hata: `Script bulunamadı: ${scriptPath}` };
    }
    /** @type {string[]} */
    const args = [scriptPath];
    const paralel = gorev.paralel === true;
    const topluBaglama = gorev.topluBaglama === true;
    const sadeceFiltre = gorev.sadeceFiltre === true;
    const force = gorev.force === true;
    const gorevId = String(gorev.gorevId ?? "").trim();
    if (force) args.push("--force");
    if (sadeceFiltre) args.push("--sadece-filtre");
    if (topluBaglama) {
      args.push("--toplu-baglama");
      if (gorevId) args.push("--gorev-id", gorevId);
    } else if (paralel) {
      args.push("--paralel");
      if (gorevId) args.push("--gorev-id", gorevId);
    } else {
      const gibIlk = String(gorev.gibIlkTarih ?? "").trim();
      const gibSon = String(gorev.gibSonTarih ?? "").trim();
      const faturaNo = mikroFaturaBelgeNoBuyukHarf(gorev.faturaBelgeNo);
      if (gibIlk) args.push("--gib-ilk", gibIlk);
      if (gibSon) args.push("--gib-son", gibSon);
      if (faturaNo) args.push("--fatura-no", faturaNo);
    }

    const logDir = mikroJumpFiltreSinyalDizini();
    fs.mkdirSync(logDir, { recursive: true });
    const logDosya = path.join(logDir, "jump-console.log");
    const logFd = fs.openSync(logDosya, "a");
    fs.writeSync(
      logFd,
      `\n===== jump start ${new Date().toISOString()} pid=? args=${args.slice(1).join(" ")} =====\n`,
    );
    const child = spawn(process.execPath, args, {
      cwd: __dirname,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", logFd, logFd],
    });
    fs.writeSync(logFd, `===== jump pid=${String(child.pid ?? "?")} =====\n`);
    child.unref();
    return { baslatildi: true, pid: child.pid, gorevId: gorevId || undefined };
  } catch (err) {
    return {
      baslatildi: false,
      hata: err instanceof Error ? err.message : String(err ?? ""),
    };
  }
}

/**
 * Arifoğlu e-irsaliye kabul — Mikro Jump 360231 otomasyonu.
 * @param {{ ilkTarih?: string, sonTarih?: string, eIrsaliyeID?: string }} [gorev]
 * @returns {{ baslatildi: boolean, pid?: number, hata?: string }}
 */
function mikroJumpArifogluAkisiniBaslat(gorev = {}) {
  try {
    const scriptPath = path.join(__dirname, "scripts", "mikro-jump-arifoglu.mjs");
    if (!fs.existsSync(scriptPath)) {
      return { baslatildi: false, hata: `Script bulunamadı: ${scriptPath}` };
    }
    const gorevId = String(gorev.gorevId ?? crypto.randomUUID()).trim();
    /** @type {string[]} */
    const args = [scriptPath, "--gorev-id", gorevId];
    const ilk = String(gorev.ilkTarih ?? "").trim();
    const son = String(gorev.sonTarih ?? "").trim();
    const eid = String(gorev.eIrsaliyeID ?? gorev.eIrsaliyeId ?? "").trim();
    const magazaNo = gorev.magazaNo ?? gorev.depoNo;
    const projeKodu = String(gorev.projeKodu ?? "").trim();
    const sorumlulukKodu = String(gorev.sorumlulukKodu ?? "").trim();
    const subeAdi = String(gorev.subeAdi ?? "").trim();
    if (ilk) args.push("--ilk-tarih", ilk);
    if (son) args.push("--son-tarih", son);
    if (eid) args.push("--irsaliye-no", eid);
    if (magazaNo != null && Number.isFinite(Number(magazaNo))) {
      args.push("--magaza-no", String(Math.trunc(Number(magazaNo))));
    }
    if (subeAdi) args.push("--sube-adi", subeAdi);
    if (projeKodu) args.push("--proje-kodu", projeKodu);
    if (sorumlulukKodu) args.push("--sorumluluk-kodu", sorumlulukKodu);

    mikroJumpArifogluSonucYaz(gorevId, {
      durum: "calisiyor",
      asama: "baslatildi",
      mesaj: "Mikro Jump başlatılıyor…",
      bitti: false,
      basarili: false,
      eIrsaliyeID: eid || undefined,
      ilkTarih: ilk || undefined,
      sonTarih: son || undefined,
    });

    const child = spawn(process.execPath, args, {
      cwd: __dirname,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
    });
    child.unref();
    return { baslatildi: true, pid: child.pid, gorevId };
  } catch (err) {
    return {
      baslatildi: false,
      hata: err instanceof Error ? err.message : String(err ?? ""),
    };
  }
}

/**
 * SqlVeri için tam URL; kullanıcı yazmazsa İrsaliyeDuzelt ile aynı host/port + aynı path klasörü kullanılır.
 */
function mikroSqlVeriOkuUrlCoz() {
  const explicit = String(process.env.API_SQL_VERI_OKU_URL ?? "").trim();
  if (explicit) return explicit;
  try {
    const u = new URL(API_IRSALIYE_DUZELT_URL);
    u.pathname = u.pathname.replace(/\/[^/]+$/i, "/SqlVeriOkuV2");
    return u.href.replace(/\/$/, "");
  } catch {
    return "http://192.168.1.100:8094/Api/APIMethods/SqlVeriOkuV2";
  }
}

/** Mikro SqlVeriOkuV2 — irsaliye satır GUID’leri için STOK_HAREKETLERI sorgusu (yetki gerekir) */
const API_SQL_VERI_OKU_URL = mikroSqlVeriOkuUrlCoz();

/**
 * DahiliStokHareketDuzeltV2 — stok bulunamadı / depoda yok senaryolarında dahili hareket (İrsaliye öncesi).
 * API_DAHILI_STOK_HAREKET_URL yoksa IrsaliyeDuzelt ile aynı klasörde türetilir.
 */
function mikroDahiliStokHareketUrlCoz() {
  const explicit = String(process.env.API_DAHILI_STOK_HAREKET_URL ?? "").trim();
  if (explicit) return explicit.replace(/\/$/, "");
  try {
    const u = new URL(API_IRSALIYE_DUZELT_URL);
    u.pathname = u.pathname.replace(
      /\/[^/]+$/i,
      "/DahiliStokHareketDuzeltV2",
    );
    return u.href.replace(/\/$/, "");
  } catch {
    return "";
  }
}

const API_DAHILI_STOK_HAREKET_URL = mikroDahiliStokHareketUrlCoz();

/** Mikro DahiliStokHareketGuidSilV2 — irsaliyede faturada olmayan sth_Guid satırını siler. */
function mikroDahiliStokHareketGuidSilUrlCoz() {
  const explicit = String(
    process.env.API_DAHILI_STOK_HAREKET_GUID_SIL_URL ?? "",
  ).trim();
  if (explicit) return explicit.replace(/\/$/, "");
  try {
    const u = new URL(API_IRSALIYE_DUZELT_URL);
    u.pathname = u.pathname.replace(
      /\/[^/]+$/i,
      "/DahiliStokHareketGuidSilV2",
    );
    return u.href.replace(/\/$/, "");
  } catch {
    return "";
  }
}

const API_DAHILI_STOK_HAREKET_GUID_SIL_URL =
  mikroDahiliStokHareketGuidSilUrlCoz();

/** Mikro IrsaliyeSatirSilV2 — irsaliye satırını sth_Guid ile siler (birincil). */
function mikroIrsaliyeSatirSilUrlCoz() {
  const explicit = String(process.env.API_IRSALIYE_SATIR_SIL_URL ?? "").trim();
  if (explicit) return explicit.replace(/\/$/, "");
  try {
    const u = new URL(API_IRSALIYE_DUZELT_URL);
    u.pathname = u.pathname.replace(/\/[^/]+$/i, "/IrsaliyeSatirSilV2");
    return u.href.replace(/\/$/, "");
  } catch {
    return "";
  }
}

const API_IRSALIYE_SATIR_SIL_URL = mikroIrsaliyeSatirSilUrlCoz();

/**
 * SqlVeri irsaliye sorgusu — istekte evrakTipIn yoksa bunlar kullanılır.
 * `none` / `*` / boş → sth_evraktip süzgesi kapalı (Mikro’nun önerdiği SqlVeri ile daha çok satır döner).
 */
const IRSALIYE_SQL_EVRAKTIP_IN_VARSAYILAN = "none";
const IRSALIYE_SQL_BELGE_NO_ESLE_VARSAYILAN = true;

/** Mikro cari kartları — doğru `IRSALIYE_STH_CARI_KODU` seçimi için */
const API_CARI_LISTESI_URL =
  process.env.API_CARI_LISTESI_URL ||
  "http://192.168.1.100:8094/Api/APIMethods/CariListesiV2";

/**
 * StokListesiV2 — sto_kod / sto_Guid (stok kartı satır kimliği) için.
 * API_STOK_LISTESI_URL yoksa APILogin ile aynı host kullanılır (diğer APIMethods uçlarıyla uyumlu).
 */
function mikroStokListesiUrlCoz() {
  const explicit = String(process.env.API_STOK_LISTESI_URL ?? "").trim();
  if (explicit) return explicit;
  try {
    const u = new URL(API_LOGIN_URL);
    u.pathname = "/Api/APIMethods/StokListesiV2";
    return u.href.replace(/\/$/, "");
  } catch {
    return "http://192.168.1.100:8094/Api/APIMethods/StokListesiV2";
  }
}

const API_STOK_LISTESI_URL = mikroStokListesiUrlCoz();

/** Mikro REST kökü — StokKaydet varsayılanı (`/API/APIMethods`; `.env` ile `API_STOK_KAYDET_URL` öncelikli). */
const MIKRO_APIMETHODS_BASE_VARSAYILAN =
  "http://192.168.1.100:8094/API/APIMethods";

/**
 * StokKaydetV2 — yeni stok kartı (barkod / satış fiyatı şablonu sunucudan).
 * API_STOK_KAYDET_URL yoksa StokListesi ile aynı klasörde türetilir; olmazsa LAN APIMethods tabanı.
 */
function mikroStokKaydetUrlCoz() {
  const explicit = String(process.env.API_STOK_KAYDET_URL ?? "").trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const varsayilanTam = `${MIKRO_APIMETHODS_BASE_VARSAYILAN.replace(/\/$/, "")}/StokKaydetV2`;
  try {
    const u = new URL(API_STOK_LISTESI_URL);
    const p = String(u.pathname || "").replace(/\/+/g, "/");
    const replaced = p.replace(/StokListesiV2$/i, "StokKaydetV2");
    if (replaced !== p) {
      u.pathname = replaced.replace(
        /\/Api\/APIMethods\//i,
        "/API/APIMethods/",
      );
      return u.href.replace(/\/$/, "");
    }
  } catch {
    /* varsayilanTam */
  }
  return varsayilanTam;
}

const API_STOK_KAYDET_URL = mikroStokKaydetUrlCoz();

/** CariListesiV2 varsayılan filtre (.env ile özelleştirin; örn. cari_lastup_date şartı) */
const CARI_LISTESI_DEFAULT_FIELD_NAME =
  process.env.CARI_LISTESI_FIELD_NAME ||
  "cari_kod, cari_unvan1,cari_unvan2,cari_hareket_tipi,cari_baglanti_tipi,cari_stok_alim_cinsi,cari_stok_satim_cinsi,cari_muh_kod,cari_doviz_cinsi";
const CARI_LISTESI_DEFAULT_WHERE_STR =
  process.env.CARI_LISTESI_WHERE_STR || "cari_baglanti_tipi=0";
const CARI_LISTESI_DEFAULT_SORT =
  process.env.CARI_LISTESI_SORT || "cari_kod, cari_unvan1";

const FIRMA_KODU = process.env.FIRMA_KODU || "IG25";
const API_KEY =
  process.env.API_KEY ||
  "hGnzEfw8rgFMPc2SULEQiv91kbyyjIrUq5G0fJNsAkZ9C2DdkV9nm2+C/pd9RUwSpecmIffmbhor7yDMba19nwiSNU2FEN8A6UGcI1SWHb8=";

/** LLM sağlayıcı — İvme sohbet (anahtar sunucuda; istemciye gönderilmez) */
const OPENAI_API_KEY = String(process.env.OPENAI_API_KEY ?? "").trim();
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";
const OPENAI_API_BASE = (
  String(process.env.OPENAI_API_BASE ?? "").trim() || "https://api.openai.com/v1"
).replace(/\/$/, "");

/** Bu cari ünvana göre faturalar listelenir */
const YORE_CARI_UNVAN =
  process.env.YORE_CARI_UNVAN ||
  "Yöre Süt Ürünleri Gıda ve İnşaat Pazarlama Sanayi Ticaret A.Ş.";

/** Arifoğlu — fatura listesinde eşleşmezse kullanılacak ünvan (opsiyonel .env) */
const ARIFOLU_CARI_UNVAN = String(
  process.env.ARIFOLU_CARI_UNVAN || "",
).trim();

/**
 * Markalar ekranında gösterilecek izinli markalar.
 * `esles`: gelen fatura cariUnvan’ı (normalize) ile eşleşme.
 */
const MARKALAR_KATALOG = [
  {
    id: "yore",
    etiket: "Yöre Süt",
    varsayilanCariUnvan: YORE_CARI_UNVAN,
    /** @param {string} n normalize edilmiş ünvan */
    esles(n) {
      return (
        n === markaUnvanNormalize(YORE_CARI_UNVAN) ||
        n.includes("yore sut")
      );
    },
  },
  {
    id: "arifoglu",
    etiket: "Arifoğlu",
    varsayilanCariUnvan: ARIFOLU_CARI_UNVAN,
    /** @param {string} n */
    esles(n) {
      if (!n) return false;
      if (n.includes("arifoglu")) return true;
      if (/arif\s*o\s*g\s*lu/.test(n)) return true;
      /* «Arif Oğlu», «ARİFOĞLU BAHARAT» vb. */
      if (n.includes("arif") && n.includes("oglu")) return true;
      return false;
    },
  },
];

/** @param {string} s */
function markaUnvanNormalize(s) {
  return String(s || "")
    .trim()
    .toLocaleLowerCase("tr-TR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ı/g, "i")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/\s+/g, " ");
}

/**
 * Filtre metninden katalog markasını bulur (etiket, id, ünvan veya anahtar kelime).
 * @param {string} filtreHam
 */
function markaKatalogundanBul(filtreHam) {
  const f = String(filtreHam || "").trim();
  if (!f) return null;
  const n = markaUnvanNormalize(f);
  for (const kat of MARKALAR_KATALOG) {
    if (kat.id === f) return kat;
    if (markaUnvanNormalize(kat.etiket) === n) return kat;
    if (
      kat.varsayilanCariUnvan &&
      markaUnvanNormalize(kat.varsayilanCariUnvan) === n
    ) {
      return kat;
    }
    if (kat.esles(n)) return kat;
  }
  return null;
}

/**
 * Fatura cari ünvanı seçilen marka filtresine uyuyor mu?
 * Tam eşleşme + katalog (Yöre / Arifoğlu) anahtar kelime eşleşmesi.
 * @param {string} cariUnvan
 * @param {string} filtreCariUnvan
 */
function faturaFiltreCariUyuyorMu(cariUnvan, filtreCariUnvan) {
  const filtre = String(filtreCariUnvan || "").trim();
  if (!filtre) return true;
  const u = String(cariUnvan || "").trim();
  if (u === filtre) return true;
  const kat = markaKatalogundanBul(filtre);
  if (kat) return kat.esles(markaUnvanNormalize(u));
  const fn = markaUnvanNormalize(filtre);
  const un = markaUnvanNormalize(u);
  return un === fn || (fn.length >= 6 && un.includes(fn));
}

function md5Hex(text) {
  return crypto.createHash("md5").update(text, "utf8").digest("hex");
}

/** YYYY-MM-DD (yerel saat) */
function todayYmd() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** `YYYY-MM-DD` veya ISO öneki → Mikro tarih `dd.MM.yyyy`; geçersizse bugün. */
function isoYmdDdMmYyTr(isoHam) {
  const s = String(isoHam ?? "").trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return `${m[3]}.${m[2]}.${m[1]}`;
  const t = todayYmd().split("-");
  return `${t[2]}.${t[1]}.${t[0]}`;
}

/** İstekte şifre boş veya yalnızca boşluksa Mikro için kullanılan düz metin (önceden tek boşluktu). */
const DEFAULT_MIKTRO_PLAIN_SIFRE = "145306";

function mikroPlainSifreNormalized(plainSifre) {
  if (plainSifre === undefined || plainSifre === null) {
    return DEFAULT_MIKTRO_PLAIN_SIFRE;
  }
  const s = String(plainSifre);
  if (s.trim() === "") return DEFAULT_MIKTRO_PLAIN_SIFRE;
  return s;
}

function buildPasswordHash(plainSifre) {
  const prefix = todayYmd();
  const plain = mikroPlainSifreNormalized(plainSifre);
  return md5Hex(`${prefix} ${plain}`);
}

function mikroSatirBasarili(apiJson) {
  const r = apiJson?.result?.[0];
  if (!r) return true;
  if (r.IsError === true) return false;
  if (r.StatusCode != null && Number(r.StatusCode) !== 200) return false;
  return true;
}

/** GelenFaturalarV2 boş sayfada IsError + bu metni döner; gerçek hata değil. */
function mikroListeBosMesajiMi(msg) {
  return /listelenecek\s+veri\s+bulunamad[ıi]/i.test(String(msg || "").trim());
}

/**
 * IrsaliyedenFaturaOlusturmaV2 yanıtı — Mikro tek metinde hata + kısmi kayıt özeti döner.
 * @param {unknown} apiJson
 * @param {string[]} [hedefIrsaliyeNos] İstekte gönderilen ticari irsaliye no (örn. CBC-102423)
 */
function mikroIrsaliyedenFaturaYanitCoz(apiJson, hedefIrsaliyeNos = []) {
  /** @type {Record<string, unknown> | undefined} */
  const r0 =
    typeof apiJson === "object" &&
      apiJson &&
      Array.isArray(/** @type {{ result?: unknown[] }} */(apiJson).result)
      ? /** @type {{ result: Record<string, unknown>[] }} */ (apiJson).result[0]
      : undefined;
  const mesaj = String(r0?.ErrorMessage ?? "").trim();
  const evrakM = mesaj.match(
    /Kaydedilen\s+toplam\s+evrak\s+sayısı\s*:\s*(\d+)/i,
  );
  const satirM = mesaj.match(
    /Kaydedilen\s+toplam\s+satır\s+sayısı\s*:\s*(\d+)/i,
  );
  const evrakKayit = evrakM ? Math.max(0, Number.parseInt(evrakM[1], 10) || 0) : 0;
  const satirKayit = satirM ? Math.max(0, Number.parseInt(satirM[1], 10) || 0) : 0;
  const evrakOlustu = evrakKayit >= 1;
  const klasikOk = mikroSatirBasarili(apiJson);
  const toplamM = mesaj.match(/Toplam\s+kayıt\s+sayısı\s*:\s*(\d+)/i);
  const toplamKayit = toplamM
    ? Math.max(0, Number.parseInt(toplamM[1], 10) || 0)
    : 0;
  const kismiSatirKayit =
    toplamKayit > 0 && satirKayit > 0 && toplamKayit !== satirKayit;
  /** Mikro çoğu gerçek hatada IsError + StatusCode≠200 döner; metindeki «evrak:1» yine de yanıltıcı olabilir. */
  const mikroSonucBayragiHatali =
    r0?.IsError === true ||
    (r0?.StatusCode != null && Number(r0.StatusCode) !== 200);

  /** @type {string[]} */
  const irsaliyeFaturalastirilamadi = [];
  for (const m of mesaj.matchAll(
    /([A-Z0-9][A-Z0-9-]*-\d+)\s+numaralı\s+irsaliye\s+faturalaştırılamadı/gi,
  )) {
    const no = String(m[1] ?? "").trim().toUpperCase();
    if (no && !irsaliyeFaturalastirilamadi.includes(no))
      irsaliyeFaturalastirilamadi.push(no);
  }

  const hesapKayitYapilamaz =
    /hesaba\s+kayıt\s+yapılamaz/i.test(mesaj) ||
    /alt\s+hesabı\s+var/i.test(mesaj);
  const hesapKoduUyari = mesaj.match(/(\d+)\s+kodlu\s+hesabın/i);

  /**
   * Mikro bazen IsError=false / StatusCode=200 ile
   * «İrsaliye Bulunamadı!, Uygunirsaliye bulunmadı» döner — evrak yok.
   */
  const irsaliyeBulunamadi =
    /irsaliye\s+bulunamad[ıi]/i.test(mesaj) ||
    /uygun\s*irsaliye\s+bulunmad/i.test(mesaj);

  /** «0134 Stok kodu bulunamadı» — Mikro yalnızca ilk eksik kodu yazar. */
  const stokKoduBulunamadi = /stok\s+kodu\s+bulunamadı/i.test(mesaj);
  /** @type {string[]} */
  const mesajdakiEksikStokKodlari = [];
  for (const m of mesaj.matchAll(
    /([A-Za-z0-9._-]+)\s+Stok\s+kodu\s+bulunamadı/gi,
  )) {
    const kod = String(m[1] ?? "").trim();
    if (kod && !mesajdakiEksikStokKodlari.includes(kod))
      mesajdakiEksikStokKodlari.push(kod);
  }

  const hedefNorm = (Array.isArray(hedefIrsaliyeNos) ? hedefIrsaliyeNos : [])
    .map((x) => String(x ?? "").trim().toUpperCase())
    .filter(Boolean);

  const hedefIrsaliyeBasarisiz = hedefNorm.some((h) =>
    irsaliyeFaturalastirilamadi.some(
      (r) => r === h || h.replace(/-/g, "") === r.replace(/-/g, ""),
    ),
  );

  /** Gerçek hata metni (Mikro bazen IsError+400 ile yine «evrak:1» döner — o zaman başarı say). */
  const mesajdeAcikHata =
    hesapKayitYapilamaz ||
    (hedefNorm.length > 0 && hedefIrsaliyeBasarisiz) ||
    kismiSatirKayit ||
    irsaliyeBulunamadi ||
    stokKoduBulunamadi;

  /**
   * klasikOk tek başına yetmez: Mikro «İrsaliye Bulunamadı» için de 200/IsError=false
   * dönebiliyor. Başarı = açık hata yok VE kaydedilen evrak ≥1 (veya boş başarı yanıtı).
   */
  const basarili =
    !mesajdeAcikHata && (evrakOlustu || (klasikOk && !mesaj));

  /** @type {string[]} */
  const uyariSatirlari = [];
  if (mikroSonucBayragiHatali && evrakOlustu && basarili) {
    uyariSatirlari.push(
      `Mikro StatusCode ${String(r0?.StatusCode ?? "?")} / IsError bayrağı var; metinde hata yok — evrak kaydı tamam kabul edildi.`,
    );
  }
  if (mikroSonucBayragiHatali && evrakOlustu && !basarili) {
    uyariSatirlari.push(
      `Mikro StatusCode ${String(r0?.StatusCode ?? "?")} / IsError — «Kaydedilen evrak: ${String(evrakKayit)}» yanıltıcı olabilir.`,
    );
  }
  if (kismiSatirKayit) {
    uyariSatirlari.push(
      `Kısmi satır: ${String(satirKayit)}/${String(toplamKayit)} satır kaydedildi; evrak tamamlanmamış olabilir.`,
    );
  }
  if (hesapKayitYapilamaz) {
    uyariSatirlari.push(
      hesapKoduUyari
        ? `${hesapKoduUyari[1]} kodlu hesap — alt hesap var / bu hesaba kayıt yapılamaz (Mikro muhasebe).`
        : "Mikro: hesaba kayıt yapılamaz (alt hesap veya kapayan hesap).",
    );
  }
  for (const ir of irsaliyeFaturalastirilamadi)
    uyariSatirlari.push(`İrsaliye faturalaştırılamadı: ${ir}`);
  if (irsaliyeBulunamadi) {
    uyariSatirlari.push(
      mesaj || "Mikro: irsaliye bulunamadı / uygun irsaliye yok — fatura evrakı oluşmadı.",
    );
  }
  if (evrakOlustu && !basarili)
    uyariSatirlari.push(
      `Kısmi kayıt: ${String(evrakKayit)} evrak / ${String(satirKayit)} satır kaydedildi; hedef fatura–irsaliye bağlantısı tamamlanmamış olabilir.`,
    );

  return {
    basarili,
    evrakOlustu,
    evrakKayit,
    satirKayit,
    toplamKayit,
    mesaj,
    statusCode: r0?.StatusCode ?? null,
    isError: r0?.IsError ?? null,
    klasikOk,
    irsaliyeFaturalastirilamadi,
    hedefIrsaliyeBasarisiz,
    hesapKayitYapilamaz,
    irsaliyeBulunamadi,
    stokKoduBulunamadi,
    mesajdakiEksikStokKodlari,
    mikroSonucBayragiHatali,
    kismiSatirKayit,
    uyariSatirlari,
  };
}

/**
 * Teşhis loglarında `Sifre` / `password` alanlarını maskele (iç içe nesneler).
 * @param {unknown} deep
 */
function mikroLogGovdeSifreMaskele(deep) {
  if (deep == null) return deep;
  if (Array.isArray(deep)) return deep.map(mikroLogGovdeSifreMaskele);
  if (typeof deep !== "object") return deep;
  /** @type {Record<string, unknown>} */
  const o = { .../** @type {Record<string, unknown>} */ (deep) };
  for (const [k, v] of Object.entries(o)) {
    const kl = k.toLowerCase();
    if (kl === "sifre" || kl === "password") {
      const s = typeof v === "string" ? v : v != null ? String(v) : "";
      o[k] = s ? `[redacted len=${s.length}]` : "[redacted]";
    } else if (v != null && typeof v === "object") {
      o[k] = mikroLogGovdeSifreMaskele(v);
    }
  }
  return o;
}

/** Mikro SqlVeri metninde N'…' için tek tırnak kaçışı. */
function sqlNvarcharGuvenli(s) {
  return String(s ?? "").replace(/'/g, "''");
}

function mikroSqlVeriHamSatirlariGenis(apiJson) {
  const ayik = mikroSqlHamSatirlariAyikla(apiJson);
  return mikroSqlHamSatirlariSqlResultlariGenislet(ayik);
}

/**
 * @param {{ ApiKey?: string, CalismaYili: number, FirmaKodu: string, KullaniciKodu: string, Sifre: string }} mikroGovde
 * @param {string} sqlGovde ORDER BY dahil tam SELECT gövdesi (FOR JSON ayrıca eklenir)
 */
async function mikroSqlVeriOkuTwin(mikroGovde, sqlGovde) {
  async function oku(forJson) {
    const sql = forJson ? `${sqlGovde}\nFOR JSON PATH` : sqlGovde;
    const upstream = await fetch(API_SQL_VERI_OKU_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, */*",
      },
      body: JSON.stringify({
        Mikro: mikroGovde,
        SQLSorgu: sql,
      }),
    });
    const text = await upstream.text();
    /** @type {unknown} */
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    return { ok: upstream.ok, status: upstream.status, data, forJson };
  }
  const [paketGrid, paketJson] = await Promise.all([oku(false), oku(true)]);
  return { paketGrid, paketJson };
}

/**
 * @returns {{ rows: Record<string, unknown>[], data: unknown, mod: string | null }}
 */
function mikroSqlVeriTwinEnIyiSatirlar(paketGrid, paketJson) {
  /** @type {unknown} */
  let pickData = null;
  /** @type {string | null} */
  let mod = null;
  /** @type {Record<string, unknown>[]} */
  let rows = [];
  const adaylar = [
    { p: paketGrid, l: "grid" },
    { p: paketJson, l: "for_json_path" },
  ];
  for (const ad of adaylar) {
    const paket = ad.p;
    if (!paket.ok || !mikroSatirBasarili(paket.data)) continue;
    const r = mikroSqlVeriHamSatirlariGenis(paket.data);
    if (r.length > rows.length || (r.length === rows.length && ad.l === "for_json_path")) {
      rows = r;
      pickData = paket.data;
      mod = ad.l;
    }
  }
  return { rows, data: pickData, mod };
}

/**
 * `E_IRSALIYE_DETAYLARI` satırından IrsaliyedenFatura için beklenen seri/sıra.
 * @returns {{ seri: string, sira: number } | null}
 */
function eirsaliyeDetayKayitindenEvrakOkuyucu(row) {
  if (!mikroSqlDuzgunSatirMi(row)) return null;
  /** @type {Record<string, unknown>} */
  const o = /** @type {Record<string, unknown>} */ (row);
  let seri = "";
  let sira = NaN;
  for (const [k, v] of Object.entries(o)) {
    const kl = String(k).toLowerCase().replace(/\s/g, "");
    if (kl.includes("gib") && kl.includes("evrak")) continue;
    if (kl.endsWith("_evrakno_seri")) seri = String(v ?? "").trim();
    else if (kl.endsWith("_evrakno_sira")) {
      const n = Number(v);
      if (Number.isFinite(n)) sira = n;
    }
  }
  const serTemiz = seri.replace(/^["']+|["']+$/g, "").trim();
  if (!serTemiz || !Number.isFinite(sira)) return null;
  return { seri: serTemiz, sira };
}

/**
 * @param {{
 *   mikroGovde: Record<string, unknown>,
 *   firmaClause: string,
 *   pozisyonClause: string,
 *   tipClause: string,
 *   kosulParantezIcinde: string
 * }} blocks
 */
async function mikroEIrsaliyeDetaySorgusuCalistir(blocks, topN = 1) {
  const t = Number(topN);
  const topSafe = Number.isFinite(t) && t >= 1 && t <= 50 ? Math.trunc(t) : 1;
  const sqlGovde = [
    `SELECT TOP (${topSafe})`,
    "  CAST(eir_evrakno_seri AS NVARCHAR(40)) AS eir_evrakno_seri,",
    "  eir_evrakno_sira,",
    "  CAST(eir_matbu_belgeno AS NVARCHAR(127)) AS eir_matbu_belgeno,",
    "  CAST(eir_uuid AS NVARCHAR(40)) AS eir_uuid,",
    "  LTRIM(RTRIM(ISNULL(CAST(eir_gib_seri AS NVARCHAR(10)), N''))) AS eir_gib_seri,",
    "  eir_gib_sira,",
    "  eir_firma_no,",
    "  CAST(eir_Guid AS NVARCHAR(40)) AS eir_Guid_text,",
    "  eir_pozisyon,",
    "  eir_tipi",
    "FROM E_IRSALIYE_DETAYLARI WITH (NOLOCK)",
    "WHERE eir_iptal = 0",
    blocks.firmaClause,
    blocks.pozisyonClause,
    blocks.tipClause,
    `AND (${blocks.kosulParantezIcinde})`,
    "ORDER BY eir_create_date DESC, eir_lastup_date DESC",
  ].join("\n");
  const { paketGrid, paketJson } = await mikroSqlVeriOkuTwin(
    blocks.mikroGovde,
    sqlGovde,
  );
  return mikroSqlVeriTwinEnIyiSatirlar(paketGrid, paketJson);
}

/**
 * Tek irsaliye için E_IRSALIYE_DETAYLARI üzerinden iç evrak (`eir_evrakno_seri/sira`).
 * Öncelik: kayıt `eir_Guid` → `eir_uuid` → gib seri/sıra → matbu belge (`irsaliye` metni ile eşlenir).
 */
async function mikroEIrsaliyeDetayCozTekIrsaliye(
  bloklar,
  irsaliyeMetinHam,
  /** @type {{ byKayitGuid?: string, byUuid?: string, gib?: { seri: string; sira: number } }} */ harici,
) {
  const ham = String(irsaliyeMetinHam ?? "").trim();

  function sonucOzeti(ok, tip, yanitHam) {
    return { tamam: !!ok, yolTipi: tip, yanitOzeti: yanitHam ?? null };
  }

  async function ilkSatir(whereSql, metaTip) {
    const r = await mikroEIrsaliyeDetaySorgusuCalistir(
      { ...bloklar, kosulParantezIcinde: whereSql },
      1,
    );
    const row = r.rows[0];
    const evrak = row ? eirsaliyeDetayKayitindenEvrakOkuyucu(row) : null;
    if (evrak)
      return {
        ok: /** @type {const} */ (true),
        evrak,
        tamSatir: row,
        yanitHam: r.data,
        cozMetodu: metaTip,
      };
    return {
      ok: /** @type {const} */ (false),
      evrak: null,
      tamSatir: row ?? null,
      yanitHam: r.data,
      cozMetodu: metaTip,
    };
  }

  if (harici?.byKayitGuid) {
    const g = sqlNvarcharGuvenli(harici.byKayitGuid.trim());
    const r = await ilkSatir(
      `TRY_CONVERT(UNIQUEIDENTIFIER, N'${g}') IS NOT NULL AND eir_Guid = TRY_CONVERT(UNIQUEIDENTIFIER, N'${g}')`,
      "eir_Guid_kaydi",
    );
    if (r.ok) return { ...r, denemeOzeti: sonucOzeti(true, "eir_Guid", !!r.yanitHam) };
  }
  if (harici?.byUuid) {
    const u = sqlNvarcharGuvenli(harici.byUuid.trim());
    const r = await ilkSatir(
      `LOWER(LTRIM(RTRIM(CAST(eir_uuid AS NVARCHAR(40))))) = LOWER(N'${u}')`,
      "eir_uuid",
    );
    if (r.ok) return { ...r, denemeOzeti: sonucOzeti(true, "eir_uuid", !!r.yanitHam) };
  }
  if (harici?.gib?.seri) {
    const gs = sqlNvarcharGuvenli(String(harici.gib.seri).trim());
    const gnum = Number(harici.gib.sira);
    if (Number.isFinite(gnum) && gs) {
      const rGib = await ilkSatir(
        `(LTRIM(RTRIM(UPPER(CAST(eir_gib_seri AS NVARCHAR(10))))) = UPPER(N'${gs}') AND eir_gib_sira = ${Math.trunc(gnum)})`,
        "eir_gib_seri_sira",
      );
      if (rGib.ok)
        return { ...rGib, denemeOzeti: sonucOzeti(true, "gib", !!rGib.yanitHam) };
    }
  }
  const escHam = sqlNvarcharGuvenli(ham);
  const rMatbu = await ilkSatir(
    `(LOWER(LTRIM(RTRIM(CAST(eir_matbu_belgeno AS NVARCHAR(127)))))) = LOWER(N'${escHam}')
     OR REPLACE(LOWER(LTRIM(RTRIM(CAST(eir_matbu_belgeno AS NVARCHAR(127))))), '-', N'') =
        REPLACE(LOWER(N'${escHam}'), '-', N''))`,
    "eir_matbu_belgeno",
  );
  if (rMatbu.ok)
    return { ...rMatbu, denemeOzeti: sonucOzeti(true, "matbu", !!rMatbu.yanitHam) };
  return {
    ok: /** @type {const} */ (false),
    evrak: null,
    tamSatir: rMatbu.tamSatir,
    yanitHam: rMatbu.yanitHam,
    cozMetodu: rMatbu.cozMetodu,
    denemeOzeti: sonucOzeti(false, "bos", !!rMatbu.yanitHam),
  };
}

function mikroListeyiAyikla(apiJson) {
  return apiJson?.result?.[0]?.Data?.list ?? [];
}

/**
 * GİB e-fatura numarası → Mikro `Fatura_Evrakno_seri` (kök) ve gösterim sırası.
 * Seri: ardışık harflerden **2 harf + rakam** (`ES1…` → `ES`) veya **1 harf + rakam** (`M0…` → `M`).
 * Sıra (gösterim): rakamların son 5 hanesi — Mikro İrsaliyeden API’ye `Fatura_Evrakno_sira` olarak gönderilmez.
 * @param {unknown} gibNo
 * @returns {{ gibNo: string, seri: string, sira: number, yontem: string } | null}
 */
function gibFaturaNoEvrakKimligiCoz(gibNo) {
  const ham = String(gibNo ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  if (!ham) return null;

  const seriM2 = ham.match(/^([A-Z]{2})(\d)/);
  const seriM1 = ham.match(/^([A-Z])(\d)/);
  const seri = seriM2 ? seriM2[1] : seriM1 ? seriM1[1] : "";
  const rakamlar = ham.replace(/\D/g, "");
  if (!seri || rakamlar.length < 5) return null;

  const sira = Number.parseInt(rakamlar.slice(-5), 10) || 0;
  if (sira <= 0) return null;

  return {
    gibNo: ham,
    seri,
    sira,
    yontem: seriM2 ? "gib_ilk2_harf_son5_rakam" : "gib_ilk_harf_son5_rakam",
  };
}

/** `msp_BaglantiliHareketFoyu` → msg_s_4086 ile eşleşecek fatura tip metinleri (virgülle). */
function baglantiliHareketFaturaTipListeCoz() {
  const ham = String(
    process.env.BAGLANTILI_HAREKET_FATURA_TIPLERI ??
    "Alış faturası,Satış faturası",
  ).trim();
  return ham.split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * @param {unknown} row
 */
function baglantiliHareketSatirNorm(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const o = /** @type {Record<string, unknown>} */ (row);
  const tip = String(o.msg_s_4086 ?? o.MSG_S_4086 ?? "").trim();
  const siraMetin = String(o.msg_s_0091 ?? o.MSG_S_0091 ?? "").trim();
  const rakamlar = siraMetin.replace(/\D/g, "");
  const sira = rakamlar ? Number.parseInt(rakamlar, 10) : NaN;
  const seri = String(
    o.msg_s_0090 ?? o.MSG_S_0090 ?? o.msg_s_0088 ?? o.MSG_S_0088 ?? "",
  ).trim();
  return {
    tip,
    seri,
    sira: Number.isFinite(sira) && sira > 0 ? sira : 0,
    siraMetin: siraMetin || (sira > 0 ? String(sira) : ""),
    row: o,
  };
}

/**
 * SQLResult1 satırlarından hedef evrak tipindeki faturayı bulur (msg_s_0091 = Mikro sıra).
 * @param {Record<string, unknown>[]} satirlar
 * @param {string[]} tipListe
 */
function baglantiliHareketFaturaSatirBul(satirlar, tipListe) {
  const norm = (x) => String(x).toLocaleLowerCase("tr-TR").trim();
  /** @type {ReturnType<typeof baglantiliHareketSatirNorm> | null} */
  let enIyi = null;
  for (const row of satirlar) {
    const n = baglantiliHareketSatirNorm(row);
    if (!n || !n.tip || n.sira <= 0) continue;
    for (const hedef of tipListe) {
      const h = norm(hedef);
      const t = norm(n.tip);
      if (t === h || t.includes(h) || h.includes(t)) {
        if (!enIyi || n.sira >= enIyi.sira) enIyi = n;
        break;
      }
    }
  }
  return enIyi;
}

/** STOK_HAREKETLERI Sql satırlarından ilk geçerli sth_Guid. */
function irsaliyeStokSqlIlkSthGuid(hamSatirlar) {
  if (!Array.isArray(hamSatirlar)) return "";
  for (const row of hamSatirlar) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const go = /** @type {Record<string, unknown>} */ (row);
    const g = mikroSqlGuidDegeriOku(go.sth_Guid ?? go.STH_GUID);
    if (g) return g;
  }
  return "";
}

/**
 * `execute dbo.msp_BaglantiliHareketFoyu` — irsaliye/stok hareket GUID ile bağlantılı evraklar.
 * @param {{ ApiKey?: string, CalismaYili: number, FirmaKodu: string, KullaniciKodu: string, Sifre: string }} mikroGovde
 * @param {unknown} evrakGuid
 * @param {{ firmaNo?: unknown, evrakTipListe?: string[] }} [opt]
 */
async function mikroBaglantiliHareketFoyuSorgula(mikroGovde, evrakGuid, opt = {}) {
  const g = guidStringTemizleVeDogrula(evrakGuid);
  if (!g) {
    return {
      basarili: false,
      hata: "Geçersiz evrak GUID (sth_Guid beklenir).",
    };
  }
  /** Akıştan çıkarıldı: SqlVeri execute dbo.msp_BaglantiliHareketFoyu çağrılmıyor. */
  void mikroGovde;
  void opt;
  return {
    basarili: true,
    evrakGuid: g,
    fatura: null,
    devreDisi: true,
  };
  /*
  const firmaNoHam = Number(opt.firmaNo ?? NaN);
  const firmaNo =
    Number.isFinite(firmaNoHam) && firmaNoHam > 0
      ? Math.trunc(firmaNoHam)
      : envInt("BAGLANTILI_HAREKET_FIRMA_NO", 0) ||
        envInt("MIKRO_FIRMA_NO", 0) ||
        16;
  const sql = `execute dbo.msp_BaglantiliHareketFoyu ${firmaNo},N'${sqlNvarcharGuvenli(g)}',0,0`;
  try {
    const { paketGrid, paketJson } = await mikroSqlVeriOkuTwin(mikroGovde, sql);
    const twin = mikroSqlVeriTwinEnIyiSatirlar(paketGrid, paketJson);
    const tipListe =
      Array.isArray(opt.evrakTipListe) && opt.evrakTipListe.length
        ? opt.evrakTipListe.map((x) => String(x).trim()).filter(Boolean)
        : baglantiliHareketFaturaTipListeCoz();
    const bulunan = baglantiliHareketFaturaSatirBul(twin.rows, tipListe);
    const fatura = bulunan
      ? {
          evrakTip: bulunan.tip,
          seri: bulunan.seri,
          sira: bulunan.sira,
          siraMetin: bulunan.siraMetin,
          kaynak: "msp_BaglantiliHareketFoyu",
        }
      : null;
    return {
      basarili: true,
      evrakGuid: g,
      firmaNo,
      satirSayisi: twin.rows.length,
      sqlMod: twin.mod,
      fatura,
    };
  } catch (e) {
    return {
      basarili: false,
      hata: String(e instanceof Error ? e.message : e),
    };
  }
  */
}

/**
 * İrsaliyeden / kabul için Mikro iç fatura sırası özeti (ekranda gösterim).
 * @param {Record<string, unknown> | null | undefined} fatura
 */
function mikroIcEvrakOzetiOlustur(fatura) {
  if (!fatura || typeof fatura !== "object") return null;
  const seri = String(fatura.seri ?? "").trim();
  const sira = Number(fatura.sira);
  const siraMetin = String(fatura.siraMetin ?? "").trim();
  if (!Number.isFinite(sira) || sira <= 0) return null;
  const gosterim =
    seri && siraMetin
      ? `${seri} / ${siraMetin}`
      : seri
        ? `${seri} / ${sira}`
        : siraMetin || String(sira);
  return {
    evrakTip: String(fatura.evrakTip ?? "").trim(),
    seri,
    sira,
    siraMetin: siraMetin || String(sira),
    gosterim,
    kaynak: String(fatura.kaynak ?? "baglantili_hareket_foyu"),
  };
}

/**
 * AlımSatım satırında GİB belge no varsa cha_evrakno_* alanlarını standart ayrıştırma ile düzeltir.
 * @param {Record<string, unknown>} merged
 */
function alimSatimSatirEvrakKimligiUygula(merged) {
  const gibHam = String(
    merged.gibFaturaNo ??
    merged.GIBFaturaNo ??
    merged.cha_belge_no ??
    merged.cha_GIBFaturaNo ??
    "",
  ).trim();
  if (!gibHam) return merged;

  const coz = gibFaturaNoEvrakKimligiCoz(gibHam);
  if (!coz) return merged;

  const siraOnce = Number(merged.cha_evrakno_sira);
  merged.cha_evrakno_seri = coz.seri;
  merged.cha_evrakno_sira = coz.sira;
  if (
    Number.isFinite(siraOnce) &&
    siraOnce > 0 &&
    siraOnce !== coz.sira &&
    (siraOnce > 999_999 || String(siraOnce).length >= 8)
  ) {
    console.warn(
      `[ivmegida][gib-evrak] GİB ${gibHam} — cha_evrakno_sira ${String(siraOnce)} → ${String(coz.sira)} (seri ${coz.seri}, ${coz.yontem})`,
    );
  }
  delete merged.gibFaturaNo;
  delete merged.GIBFaturaNo;
  return merged;
}

/**
 * `AlimSatimEvragiKaydetV2` başarı yanıtında `result[0].Data.list` ilk kayıt özeti.
 * @param {unknown} apiJson
 */
function mikroAlimSatimYanitiListIlk(apiJson) {
  const list =
    /** @type {{ result?: { Data?: { list?: unknown[] } }[] }} */ (
      apiJson
    )?.result?.[0]?.Data?.list;
  if (!Array.isArray(list) || list.length === 0) return null;
  const x = list[0];
  if (!x || typeof x !== "object") return null;
  const o = /** @type {Record<string, unknown>} */ (x);
  return {
    guid: String(o.guid ?? "").trim(),
    evrakno_seri: String(o.evrakno_seri ?? o.evraknoSeri ?? "").trim(),
    evrakno_sira: String(o.evrakno_sira ?? o.evraknoSira ?? "").trim(),
  };
}

/**
 * `result[0].Data.list` içinden evrak özetlerini topluca döndür.
 * @param {unknown} apiJson
 * @returns {{ guid: string, evrakno_seri: string, evrakno_sira: string }[]}
 */
function mikroYanitEvrakListesi(apiJson) {
  const list =
    /** @type {{ result?: { Data?: { list?: unknown[] } }[] }} */ (
      apiJson
    )?.result?.[0]?.Data?.list;
  if (!Array.isArray(list) || list.length === 0) return [];
  return list
    .map((x) => {
      if (!x || typeof x !== "object") return null;
      const o = /** @type {Record<string, unknown>} */ (x);
      const guid = String(o.guid ?? "").trim();
      if (!guid) return null;
      return {
        guid,
        evrakno_seri: String(o.evrakno_seri ?? o.evraknoSeri ?? "").trim(),
        evrakno_sira: String(o.evrakno_sira ?? o.evraknoSira ?? "").trim(),
      };
    })
    .filter(Boolean);
}

/**
 * StokListesiV2 yanıtı — liste çoğu kurulumda `Data.StokListesi`; bazen `Data.list`.
 * @param {unknown} apiJson
 * @returns {unknown[]}
 */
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

/**
 * StokListesiV2 ham satırından özet (İvme sohbet / KDV–birim karşılaştırma).
 * sto_perakende_vergi / sto_toptan_vergi Mikro’da çoğu kurulumda vergi tablosu işaretidir (doğrudan % olmayabilir).
 * @param {unknown} row
 */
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
      if (typeof v === "string") {
        const s = v.trim().toLowerCase();
        if (s === "true") return true;
        if (s === "false") return false;
      }
    }
    return null;
  };

  const sto_kod = pickStr(["sto_kod", "stokkodu", "stokkod", "stok_kod"]);
  let sto_Guid = guidStringTemizleVeDogrula(
    pickStr([
      "sto_guid",
      "stoguid",
      "sto_kart_guid",
      "stokkartguid",
      "stokkart_guid",
      "record_guid",
      "sto_row_guid",
      "stok_guid",
    ]),
  );
  if (!sto_Guid) {
    for (const [kl, v] of Object.entries(normKey)) {
      const guidAnahtariMu =
        kl.includes("guid") || kl.includes("uuid") || kl.endsWith("_uuid");
      if (!guidAnahtariMu) continue;
      const s = guidStringTemizleVeDogrula(v);
      if (s) {
        sto_Guid = s;
        break;
      }
    }
  }
  if (!sto_Guid && sto_kod) {
    const tum = guidStringTemizleVeDogrula(JSON.stringify(R));
    if (tum) sto_Guid = tum;
  }

  let sto_isim = pickStr(["sto_isim", "stoisim"]);
  if (!sto_isim) sto_isim = pickStr(["sto_kisa_ismi", "stokisaismi"]);

  const sto_kisa_ismi = pickStr(["sto_kisa_ismi", "stokisaismi"]);
  const sto_birim1_ad = pickStr(["sto_birim1_ad", "stobirim1ad"]);
  const bar_kodu = pickStr([
    "bar_kodu",
    "barkodu",
    "sto_barkod",
    "stobarkod",
    "bar_master",
    "barkod",
  ]);

  const pk = pickBool(["sto_pasif_fl", "stopasiffl"]);

  /** @type {Record<string, unknown>} */
  const out = {};
  if (sto_kod) out.sto_kod = sto_kod;
  if (sto_Guid) out.sto_Guid = sto_Guid;
  if (sto_isim) out.sto_isim = sto_isim;
  if (sto_kisa_ismi) out.sto_kisa_ismi = sto_kisa_ismi;
  if (sto_birim1_ad) out.sto_birim1_ad = sto_birim1_ad;
  if (bar_kodu) out.bar_kodu = bar_kodu;

  const perv = pickNum(["sto_perakende_vergi"]);
  const topt = pickNum(["sto_toptan_vergi"]);
  const mal = pickNum(["sto_standartmaliyet"]);
  /** Bazı sürümlerde satış fiyatı alanları — list API’sinde çoğu kurulumda gelmeyebilir */
  const satFiyat = pickNum([
    "sto_satisfiyat",
    "sto_satis_fiyat",
    "sto_sfiyat",
    "sto_perakende_fiyat",
    "sto_birimfiyat",
    "sto_perakende_satis_fiyat",
  ]);
  if (perv != null) out.sto_perakende_vergi = perv;
  if (topt != null) out.sto_toptan_vergi = topt;
  if (mal != null) out.sto_standartmaliyet = mal;
  if (satFiyat != null) out.sto_satis_fiyat = satFiyat;
  if (pk != null) out.sto_pasif_fl = pk;

  return out;
}

/** Sql sonuç satırında GUID (sth_Guid veya herhangi bir alandaki UUID metni). */
const IRSALIYE_MIKTRO_GUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** RFC dışı / eski Mikro sürümleri SqlVeri’de gevşek GUID dönebilir — ilk eşleşmeyi alırız */
const IRSALIYE_GUID_ILK_ESLESME_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function guidStringTemizleVeDogrula(raw) {
  if (raw == null) return "";
  let t = String(raw).trim().replace(/^\uFEFF/, "").replace(/[\u2013\u2014]/g, "-");
  const braced =
    /^\{([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}$/i.exec(
      t,
    );
  if (braced) t = braced[1];
  if (IRSALIYE_MIKTRO_GUID_RE.test(t)) return t;
  const tamSatir = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.exec(
    t,
  );
  if (tamSatir) return tamSatir[0];
  const icinde = IRSALIYE_GUID_ILK_ESLESME_RE.exec(t);
  return icinde ? icinde[0] : "";
}

/** Json.NET / tarih sarmalayıcıları için olası GUID taşıyıcıları */
function mikroSqlGuidDegeriOku(v) {
  if (v == null) return "";
  const s = guidStringTemizleVeDogrula(v);
  if (s) return s;
  if (typeof v === "object" && !Array.isArray(v)) {
    for (const kk of ["Value", "value", "Guid", "guid"]) {
      const inner = /** @type {{ [k: string]: unknown }} */ (v)[kk];
      const g = guidStringTemizleVeDogrula(inner);
      if (g) return g;
    }
  }
  return "";
}

/**
 * İç içe JSON metni / nesne içinde ilk geçerli UUID (SqlVeri SQLResult1 ham metni için).
 * @param {unknown} node
 * @param {number} maxDepth
 */
function mikroSqlDerinGuidBul(node, maxDepth = 10) {
  if (maxDepth <= 0 || node == null) return "";
  const direct = mikroSqlGuidDegeriOku(node);
  if (direct) return direct;
  if (typeof node === "string") {
    let t = node.trim();
    if (!t) return "";
    for (let i = 0; i < 8; i++) {
      if (t.startsWith('"') && t.endsWith('"')) {
        try {
          const inner = JSON.parse(t);
          if (typeof inner !== "string") {
            const g = mikroSqlDerinGuidBul(inner, maxDepth - 1);
            if (g) return g;
            break;
          }
          t = inner.trim();
          continue;
        } catch {
          break;
        }
      }
      if (
        (t.startsWith("[") && t.endsWith("]")) ||
        (t.startsWith("{") && t.endsWith("}"))
      ) {
        try {
          const parsed = JSON.parse(t);
          const g = mikroSqlDerinGuidBul(parsed, maxDepth - 1);
          if (g) return g;
        } catch {
          /* ham metin */
        }
        break;
      }
      break;
    }
    return mikroSqlGuidDegeriOku(t);
  }
  if (Array.isArray(node)) {
    for (const x of node) {
      const g = mikroSqlDerinGuidBul(x, maxDepth - 1);
      if (g) return g;
    }
    return "";
  }
  if (typeof node === "object") {
    for (const v of Object.values(node)) {
      const g = mikroSqlDerinGuidBul(v, maxDepth - 1);
      if (g) return g;
    }
  }
  return "";
}

/**
 * SqlVeri bazen SQLResult metnini Base64 saklar; decode sonrası JSON diziye düşer.
 * @param {string} t
 * @returns {Record<string, unknown>[] | null}
 */
function mikroSqlHamMetindenBase64JsonSatirlari(t) {
  const compact = String(t ?? "").replace(/\s/g, "");
  if (compact.length < 16 || compact.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+=*$/.test(compact)) return null;
  try {
    const dec = Buffer.from(compact, "base64").toString("utf8").trim();
    if (!dec || (!dec.startsWith("{") && !dec.startsWith("["))) return null;
    const parsed = JSON.parse(dec);
    const rows = mikroSqlDegerSatirListesine(parsed);
    return rows.length ? rows : null;
  } catch {
    return null;
  }
}

/** Ayıklanmış nesnenin irsaliye satırı (STOK_HAREKETLERI) olup olmadığı — sto_* kartlarıyla karışmasın. */
function mikroSqlIrsaliyeHamSatirAdayMi(row) {
  if (!mikroSqlDuzgunSatirMi(row)) return false;
  const keys = Object.keys(row);
  const lower = keys.map((k) => String(k).toLowerCase());
  const hasSth = lower.some((k) => k.startsWith("sth_"));
  const hasGuidCol = lower.some((k) => k.includes("guid"));
  if (hasSth && hasGuidCol) return true;
  return !!(hasSth && mikroSqlDerinGuidBul(row, 5));
}

/**
 * SqlVeri sürümü kabuktan çıkamayınca tüm API ağacında sth_* + guid içeren dizi ara (FOR JSON veya farklı sarma).
 * @param {unknown} apiJson
 * @returns {Record<string, unknown>[]}
 */
function mikroSqlDerindenSthSatirlariBul(apiJson) {
  /** @type {Record<string, unknown>[]} */
  const enIyi = [];
  /** @type {number} */
  let enIyiPuan = -1;

  function diziyiDegerlendir(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return;
    /** @type {Record<string, unknown>[]} */
    const satirlar = [];
    for (const x of arr) {
      if (mikroSqlDuzgunSatirMi(x) && mikroSqlIrsaliyeHamSatirAdayMi(x))
        satirlar.push(x);
    }
    if (satirlar.length === 0) return;
    let p = 0;
    for (const r of satirlar) {
      const g = irsaliyeSqlSatirKaydiNormalize(r);
      if (g?.sth_Guid) p += 12;
      else if (mikroSqlDerinGuidBul(r, 8)) p += 6;
      if (String(g?.sth_stok_kod ?? "").trim()) p += 4;
    }
    if (p > enIyiPuan) {
      enIyiPuan = p;
      enIyi.length = 0;
      enIyi.push(...satirlar);
    }
  }

  function gez(node, derinlik) {
    if (derinlik > 26 || node == null) return;
    if (Array.isArray(node)) {
      diziyiDegerlendir(node);
      for (const x of node) {
        gez(x, derinlik + 1);
      }
      return;
    }
    if (typeof node === "object") {
      for (const v of Object.values(node)) gez(v, derinlik + 1);
    }
  }
  gez(apiJson, 0);
  return enIyi;
}

/** Mikro bazen satırı { "0": v0, "1": v1 } şeklinde döner (sıra kolon sırası). */
function mikroSqlSayisalAnahtarlardanTuple(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const keys = Object.keys(o);
  if (keys.length === 0) return null;
  if (!keys.every((k) => /^\d+$/.test(k))) return null;
  keys.sort((a, b) => Number(a) - Number(b));
  return keys.map((k) => o[k]);
}

function mikroSqlDataKokunuBul(apiJson) {
  const r0 = apiJson?.result?.[0];
  let data = r0?.Data ?? r0?.data ?? apiJson?.Data;
  if (typeof data === "string") {
    const s = data.trim();
    if (!s) return null;
    try {
      data = JSON.parse(s);
      if (typeof data === "string") {
        try {
          data = JSON.parse(data);
        } catch {
          /* tek katman */
        }
      }
    } catch {
      return null;
    }
  }
  return data ?? null;
}

/** Mikro bazen kolon + satır dizisi döner. */
function mikroSqlTabloSatirlariColumnsRows(obj) {
  if (!obj || typeof obj !== "object") return [];
  const cols =
    obj.columns ??
    obj.Columns ??
    obj.columnNames ??
    obj.ColumnNames ??
    obj.ColNames ??
    obj.colNames;
  const rows =
    obj.rows ?? obj.Rows ?? obj.values ?? obj.Values ?? obj.data ?? obj.Data;
  if (!Array.isArray(cols) || !Array.isArray(rows)) return [];
  return rows.map((r) => {
    const o = {};
    if (!Array.isArray(r)) return r && typeof r === "object" ? r : o;
    cols.forEach((c, i) => {
      const key =
        typeof c === "string" ? c : c != null ? String(c) : `col${i}`;
      o[key] = r[i];
    });
    return o;
  });
}

function mikroSqlDuzgunSatirMi(x) {
  return (
    x != null &&
    typeof x === "object" &&
    !Array.isArray(x) &&
    !(x instanceof Date) &&
    Object.keys(x).length > 0
  );
}

function mikroSqlSatirPuani(arr) {
  const row = arr[0];
  let p = 0;
  for (const [k, val] of Object.entries(row)) {
    const kl = String(k).toLowerCase();
    if (kl.includes("guid")) p += 12;
    if (kl.includes("sth_")) p += 4;
    if (kl.includes("satir")) p += 2;
    if (typeof val === "string" && guidStringTemizleVeDogrula(val)) p += 8;
    if (
      val != null &&
      typeof val === "object" &&
      mikroSqlGuidDegeriOku(val)
    )
      p += 8;
  }
  /** Aynı puanda daha uzun dizi tercih (88 satır vs yanlışlıkla seçilen 7 satır) */
  return p * 10000 + Math.min(arr.length, 99999);
}

/**
 * Mikro SqlVeri çoğu kurulumda sonucu Data.SQLResult1, SQLResult2 … altında döner
 * (tek anahtarlı nesne; içerik JSON metni, nesne dizisi veya satır dizisi olabilir).
 */
function mikroSqlSqlResultAnahtariMi(k) {
  const s = String(k).replace(/\s/g, "");
  return /^sqlresult\d*$/i.test(s) || /^sql_result_\d+$/i.test(s);
}

/** SqlVeri tuple dizilerinde sütun sırası sürüme göre değişebilir; önce GUID taşıyan hücre aranır. */
function mikroSqlTupleIrsaliyeSatirina(tuple) {
  if (!Array.isArray(tuple)) return {};
  /** @type {Record<string, unknown>} */
  const o = {};
  let guidIx = -1;
  for (let i = 0; i < tuple.length; i++) {
    const g = mikroSqlGuidDegeriOku(tuple[i]);
    if (g) {
      o.sth_Guid = g;
      guidIx = i;
      break;
    }
  }
  if (guidIx < 0) {
    for (let i = 0; i < tuple.length; i++) {
      const g = mikroSqlDerinGuidBul(tuple[i], 6);
      if (g) {
        o.sth_Guid = g;
        guidIx = i;
        break;
      }
    }
  }
  if (guidIx < 0) {
    const g0 =
      mikroSqlGuidDegeriOku(tuple[0]) || mikroSqlDerinGuidBul(tuple[0], 5);
    if (g0) o.sth_Guid = g0;
    if (tuple[1] != null) o.sth_satirno = tuple[1];
    if (tuple[2] != null) o.sth_stok_kod = tuple[2];
    if (tuple[3] != null) o.sth_miktar = tuple[3];
    return o;
  }
  const rest = tuple.filter((_, i) => i !== guidIx);
  if (rest[0] != null) o.sth_satirno = rest[0];
  if (rest[1] != null) o.sth_stok_kod = rest[1];
  if (rest[2] != null) o.sth_miktar = rest[2];
  return o;
}

/**
 * SqlVeri ham SQLResult metni XML/HTML veya özel biçimde geldiğinde sth_Guid sırasını yakalar.
 * @param {string} t
 * @returns {Record<string, unknown>[]}
 */
function mikroSqlHamMetindenSthGuidSatirlari(t) {
  const raw = String(t ?? "").trim();
  if (raw.length < 36) return [];
  let s = raw
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
  /** @type {Record<string, unknown>[]} */
  const rows = [];
  const seen = new Set();
  const ekle = (guidHam, kodOptional) => {
    const g = guidStringTemizleVeDogrula(guidHam);
    if (!g || seen.has(g.toLowerCase())) return;
    seen.add(g.toLowerCase());
    /** @type {Record<string, unknown>} */
    const row = { sth_Guid: g };
    const kod =
      kodOptional != null ? String(kodOptional).trim().replace(/^"|"$/g, "") : "";
    if (kod && kod.length < 80) row.sth_stok_kod = kod;
    rows.push(row);
  };

  const reEtiket =
    /<[^/:>\s]*:?sth_guid\b[^>]*>([^<]+)<\/[^>]*>/gi;
  let m;
  while ((m = reEtiket.exec(s)) !== null) {
    ekle(m[1]);
  }

  const reAttr =
    /sth_guid\s*=\s*["']([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["']/gi;
  while ((m = reAttr.exec(s)) !== null) {
    ekle(m[1]);
  }

  const reEsnek =
    /(?:sth_guid|STH_GUID)\s*(?:[:=>]|=\s*")\s*["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
  while ((m = reEsnek.exec(s)) !== null) {
    ekle(m[1]);
  }

  const reStokSonraGuid =
    /sth\s*_?\s*stok\s*_?\s*kod[^0-9a-zA-Z'"<>]*["']?([^"'<\s]{2,48})["']?[\s\S]{0,960}?sth\s*_?\s*guid[^0-9a-f]{0,48}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
  while ((m = reStokSonraGuid.exec(s)) !== null) {
    ekle(m[2], m[1]);
  }

  return rows;
}

/**
 * SqlVeri alanındaki tek değeri irsaliye satır nesnelerine çözümler.
 * @param {unknown} v
 * @returns {Record<string, unknown>[]}
 */
function mikroSqlDegerSatirListesine(v) {
  if (v == null) return [];
  if (typeof v === "string") {
    let t = v.trim();
    if (!t) return [];
    if (/%[0-9a-fA-F]{2}/.test(t)) {
      try {
        const dec = decodeURIComponent(t.replace(/\+/g, " "));
        if (dec !== t) return mikroSqlDegerSatirListesine(dec);
      } catch {
        /* */
      }
    }
    for (let layer = 0; layer < 10; layer++) {
      if (
        (t.startsWith("[") && t.endsWith("]")) ||
        (t.startsWith("{") && t.endsWith("}"))
      ) {
        try {
          return mikroSqlDegerSatirListesine(JSON.parse(t));
        } catch {
          break;
        }
      }
      if (t.startsWith('"') && t.endsWith('"')) {
        try {
          const inner = JSON.parse(t);
          if (typeof inner !== "string") {
            return mikroSqlDegerSatirListesine(inner);
          }
          t = inner.trim();
          continue;
        } catch {
          break;
        }
      }
      break;
    }
    // SqlVeri bazen JSON yerine tek satırda TAB (veya virgül) ile kolonlar döner
    if (!/[{}[\]]/.test(t)) {
      let parts = [];
      if (t.includes("\t")) {
        parts = t.split(/\t+/).map((s) => s.trim()).filter(Boolean);
      } else if (t.includes(",")) {
        parts = t
          .split(",")
          .map((s) => s.trim().replace(/^"|"$/g, ""))
          .filter(Boolean);
      }
      if (parts.length >= 2) {
        const tup = mikroSqlTupleIrsaliyeSatirina(parts);
        if (Object.keys(tup).length > 0) return [tup];
      }
    }
    const g = mikroSqlGuidDegeriOku(t);
    if (g) return [{ sth_Guid: g }];
    const deep = mikroSqlDerinGuidBul(t, 8);
    if (deep) return [{ sth_Guid: deep }];
    const b64rows = mikroSqlHamMetindenBase64JsonSatirlari(t);
    if (b64rows) return b64rows;
    const hamSatirlar = mikroSqlHamMetindenSthGuidSatirlari(t);
    if (hamSatirlar.length > 0) return hamSatirlar;
    return [];
  }
  if (Array.isArray(v)) {
    if (v.length === 0) return [];
    if (v.every((x) => Array.isArray(x))) {
      return v
        .map((tuple) => mikroSqlTupleIrsaliyeSatirina(tuple))
        .filter(mikroSqlDuzgunSatirMi);
    }
    const nesneler = v.filter(mikroSqlDuzgunSatirMi);
    if (nesneler.length > 0) {
      return /** @type {Record<string, unknown>[]} */ (nesneler.slice());
    }
    return v.flatMap((x) => mikroSqlDegerSatirListesine(x));
  }
  if (typeof v === "object") {
    const o = /** @type {Record<string, unknown>} */ (v);
    const numTu = mikroSqlSayisalAnahtarlardanTuple(o);
    if (numTu && numTu.length > 0) {
      const tek = mikroSqlTupleIrsaliyeSatirina(numTu);
      if (mikroSqlDuzgunSatirMi(tek)) return [tek];
    }
    const sr = mikroSqlSqlResultSatirlariTopla(o);
    if (sr != null && sr.length > 0) return sr;
    const oKeys = Object.keys(o);
    const yalnizSqlResult =
      oKeys.length > 0 && oKeys.every((k) => mikroSqlSqlResultAnahtariMi(k));
    // Yalnızca SQLResult* kabuğu gerçek satır değildir; içerik çözülemediyse [o] dönmeyip derinleştir.
    if (mikroSqlDuzgunSatirMi(o) && !yalnizSqlResult) return [o];
    const tablo = mikroSqlTabloSatirlariColumnsRows(o);
    if (tablo.length) return tablo;
    return Object.values(o).flatMap((x) => mikroSqlDegerSatirListesine(x));
  }
  return [];
}

/**
 * @param {Record<string, unknown>} obj
 * @returns {Record<string, unknown>[] | null}
 */
function mikroSqlSqlResultSatirlariTopla(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const keys = Object.keys(obj).filter(mikroSqlSqlResultAnahtariMi);
  if (keys.length === 0) return null;
  keys.sort((a, b) => {
    const na = Number.parseInt(String(a).replace(/\D/g, "") || "0", 10);
    const nb = Number.parseInt(String(b).replace(/\D/g, "") || "0", 10);
    return na - nb;
  });
  const out = [];
  for (const k of keys) {
    out.push(...mikroSqlDegerSatirListesine(obj[k]));
  }
  return out.length > 0 ? out : null;
}

/**
 * SqlVeriOku yanıtından ham satır nesnelerini çıkarır (alan adları sürüme göre değişir).
 */
function mikroSqlHamSatirlariAyikla(apiJson) {
  const root = mikroSqlDataKokunuBul(apiJson);
  if (root == null) return [];

  if (typeof root === "object" && !Array.isArray(root)) {
    const sqlRows = mikroSqlSqlResultSatirlariTopla(
      /** @type {Record<string, unknown>} */(root),
    );
    if (sqlRows != null && sqlRows.length > 0) {
      const filtered = sqlRows.filter(mikroSqlDuzgunSatirMi);
      if (filtered.length > 0) return filtered;
    }
  }

  /** @type {Record<string, unknown>[][]} */
  const adaylar = [];

  /** Tüm elemanlar nesne olmak zorunda değil; düzgün satırları alıp aday yap */
  function ekle(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return;
    const filtered = arr.filter(mikroSqlDuzgunSatirMi);
    if (filtered.length > 0) adaylar.push(filtered);
  }

  if (Array.isArray(root)) {
    ekle(root);
  } else if (typeof root === "object") {
    ekle(root.list);
    ekle(root.rows);
    ekle(root.records);
    ekle(root.Recordset);
    ekle(root.recordset);
    ekle(root.Data);
    ekle(root.data);
    ekle(root.Items);
    ekle(root.items);
    ekle(mikroSqlTabloSatirlariColumnsRows(root));

    for (const v of Object.values(root)) {
      if (Array.isArray(v) && v.length > 0) {
        ekle(v);
      }
    }
  }

  if (adaylar.length === 0) {
    /** @type {Record<string, unknown>[][]} */
    const derin = [];
    function gez(node, derinlik) {
      if (derinlik > 14 || node == null) return;
      if (Array.isArray(node)) {
        const fil = node.filter(mikroSqlDuzgunSatirMi);
        if (fil.length > 0) derin.push(fil);
        for (const x of node) {
          if (derin.length > 120) return;
          gez(x, derinlik + 1);
        }
        return;
      }
      if (typeof node === "object") {
        for (const v of Object.values(node)) gez(v, derinlik + 1);
      }
    }
    gez(root, 0);
    if (derin.length === 0) return [];
    derin.sort((a, b) => mikroSqlSatirPuani(b) - mikroSqlSatirPuani(a));
    return derin[0];
  }
  adaylar.sort((a, b) => mikroSqlSatirPuani(b) - mikroSqlSatirPuani(a));
  return adaylar[0];
}

/**
 * Ayıklanan dizide kalan tek anahtarlı SQLResult* sarmalayıcılarını iç satırlara böler.
 * @param {Record<string, unknown>[]} rows
 */
function mikroSqlHamSatirlariSqlResultlariGenislet(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  /** @type {Record<string, unknown>[]} */
  const out = [];
  let sqlResultKabuguYakalandi = false;
  for (const row of rows) {
    if (!mikroSqlDuzgunSatirMi(row)) continue;
    const rk = Object.keys(row);
    const tek =
      rk.length === 1 &&
      mikroSqlSqlResultAnahtariMi(rk[0]) &&
      row[rk[0]] != null;
    if (!tek) {
      out.push(row);
      continue;
    }
    sqlResultKabuguYakalandi = true;
    const ic = mikroSqlDegerSatirListesine(row[rk[0]]);
    if (ic.length === 0) {
      continue;
    }
    for (const item of ic) {
      if (mikroSqlDuzgunSatirMi(item)) out.push(item);
    }
  }
  if (out.length > 0) return out;
  // Çözülemeyen SQLResult* kabuklarını geri verme — tek satır olarak yanlış GUID hatasına yol açıyordu.
  if (sqlResultKabuguYakalandi) return [];
  return rows;
}

/** Tek Sql satırından irsaliye güncelleme alanları */
function irsaliyeSqlSatirKaydiNormalize(row) {
  if (!mikroSqlDuzgunSatirMi(row)) return null;

  for (let unwrap = 0; unwrap < 12; unwrap++) {
    const rk = Object.keys(row);
    if (
      rk.length !== 1 ||
      !mikroSqlSqlResultAnahtariMi(rk[0]) ||
      row[rk[0]] == null
    )
      break;
    const ic = mikroSqlDegerSatirListesine(row[rk[0]]);
    const ilk = ic.find(mikroSqlDuzgunSatirMi);
    if (!ilk) break;
    row = ilk;
  }

  let guid = "";
  let satirno = NaN;
  let stok = "";
  let miktar = NaN;
  let tutar = NaN;
  let birimfiyat = NaN;
  let vergiOran = NaN;
  let evrakTip = NaN;
  let evrakSeriStr = "";
  let evrakSira = NaN;

  /** Önce tam kolon adı (yanlışlıkla üst nesnedeki tekrarlayan GUID’i almayı önler) */
  const lkMap = new Map();
  for (const k of Object.keys(row)) {
    lkMap.set(String(k).replace(/\s/g, "").toLowerCase(), k);
  }
  for (const pref of [
    "sth_guid",
    "stok_hareket_guid",
    "stokhareketguid",
    "stok_hareketleri_guid",
  ]) {
    const k = lkMap.get(pref);
    if (k != null && row[k] != null) {
      guid = mikroSqlGuidDegeriOku(row[k]);
      if (guid) break;
    }
  }

  for (const [k, v] of Object.entries(row)) {
    const kl = String(k).toLowerCase().replace(/\s/g, "");
    if (!guid && kl.includes("guid")) {
      guid = mikroSqlGuidDegeriOku(v);
    }
    if (Number.isNaN(satirno) && kl.includes("satirno")) {
      const n = Number(v);
      if (Number.isFinite(n)) satirno = n;
    }
    if (
      Number.isNaN(evrakTip) &&
      (kl === "sth_evraktip" || kl.includes("evraktip"))
    ) {
      const n = Number(v);
      if (Number.isFinite(n)) evrakTip = n;
    }
    if (Number.isNaN(miktar) && kl === "sth_miktar") {
      const n = Number(v);
      if (Number.isFinite(n)) miktar = n;
    }
    if (Number.isNaN(tutar) && kl === "sth_tutar") {
      const n = Number(v);
      if (Number.isFinite(n)) tutar = n;
    }
    if (Number.isNaN(birimfiyat) && kl === "sth_birimfiyat") {
      const n = Number(v);
      if (Number.isFinite(n)) birimfiyat = n;
    }
    // sth_vergi = vergi ORANI (yüzde), tutar değil (Mikro STOK_HAREKETLERI).
    if (Number.isNaN(vergiOran) && kl === "sth_vergi") {
      const n = Number(v);
      if (Number.isFinite(n)) vergiOran = n;
    }
    if (
      !stok &&
      (kl.includes("stok_kod") ||
        kl === "stokkodu" ||
        kl === "stokkod" ||
        (kl.endsWith("stok") && kl.length < 30))
    ) {
      const s = String(v ?? "").trim();
      if (s && !IRSALIYE_MIKTRO_GUID_RE.test(s)) stok = s;
    }
    if (
      evrakSeriStr === "" &&
      (kl === "sth_evrakno_seri" || kl.includes("evrakno_seri"))
    ) {
      const s = String(v ?? "").trim();
      if (s !== "") evrakSeriStr = s;
    }
    if (
      Number.isNaN(evrakSira) &&
      (kl === "sth_evrakno_sira" || kl.includes("evrakno_sira"))
    ) {
      const n = Number(v);
      if (Number.isFinite(n)) evrakSira = n;
    }
  }

  if (!guid) {
    for (const v of Object.values(row)) {
      guid = mikroSqlGuidDegeriOku(v);
      if (guid) break;
      if (v != null && typeof v === "object" && !Array.isArray(v)) {
        for (const vv of Object.values(v)) {
          guid = mikroSqlGuidDegeriOku(vv);
          if (guid) break;
        }
        if (guid) break;
      }
    }
  }

  if (!guid) guid = mikroSqlDerinGuidBul(row, 14);

  if (!guid) return null;

  return {
    sth_Guid: guid,
    sth_satirno: Number.isFinite(satirno) ? satirno : 0,
    sth_stok_kod: stok,
    ...(Number.isFinite(miktar) ? { sth_miktar: miktar } : {}),
    ...(Number.isFinite(tutar) ? { sth_tutar: tutar } : {}),
    ...(Number.isFinite(birimfiyat) ? { sth_birimfiyat: birimfiyat } : {}),
    ...(Number.isFinite(vergiOran) ? { sth_vergi: vergiOran } : {}),
    ...(Number.isFinite(evrakTip) ? { sth_evraktip: evrakTip } : {}),
    ...(evrakSeriStr !== "" ? { sth_evrakno_seri: evrakSeriStr } : {}),
    ...(Number.isFinite(evrakSira) ? { sth_evrakno_sira: evrakSira } : {}),
  };
}

/** Virgülle ayrılmış pozitif tam sayılar — SQL IN için (örn. "1,13"). */
function sqlTamSayiVirgulListesiGuvenli(raw) {
  const s = String(raw ?? "")
    .trim()
    .replace(/\s/g, "");
  if (!s) return "";
  if (!/^(\d+)(,\d+)*$/.test(s)) return "";
  return s;
}

/** e-Fatura irsaliye no → Mikro sth_evrakno_seri + sth_evrakno_sira (örn. CBC-99214). */
function irsaliyeSeriSiraParse(irsaliyeNo) {
  const t = String(irsaliyeNo ?? "").trim();
  const m = /^([A-Za-z0-9]{1,24})-(\d{1,9})$/.exec(t);
  if (!m) return null;
  const sira = Number.parseInt(m[2], 10);
  if (!Number.isFinite(sira) || sira < 0) return null;
  return { seri: m[1], sira };
}

/**
 * V17.07A+ — birden fazla irsaliyeyi tek faturada birleştirme (Mikro `Carisi_Ayni_Olan_Irsaliyeleri_Birlestir`).
 * @param {number} evrakAdet
 * @param {Record<string, unknown>} body
 */
function mikroIrsaliyeCarisiAyniBirlestirAktifMi(evrakAdet, body) {
  const govde =
    body.cariIrsaliyeleriBirlestir ??
    body.Carisi_Ayni_Olan_Irsaliyeleri_Birlestir;
  if (govde === false || govde === "false" || govde === "0") return false;
  if (govde === true || govde === "true" || govde === "1") return true;
  if (evrakAdet <= 1) return false;
  return (
    String(process.env.IRSALIYEDEN_CARISI_AYNI_BIRLESTIR ?? "1").trim() !==
    "0"
  );
}

/**
 * Toplu STOK_HAREKETLERI satırlarından ticari irsaliye no → iç Mikro evrak kimliği.
 * @param {{ raw: string, seri: string, sira: number }[]} parsedList
 * @param {Record<string, unknown>[]} hamSatirlar
 */
function irsaliyeStokSqlKimlikMapOlustur(parsedList, hamSatirlar) {
  const norm = (x) =>
    String(x ?? "")
      .trim()
      .toUpperCase()
      .replace(/\s/g, "");
  /** @type {Map<string, { seri: string, sira: number, sth_evraktip?: number, kaynak: string }>} */
  const out = new Map();
  for (const p of parsedList) {
    const ham = p.raw;
    if (out.has(ham)) continue;
    const ticariU = norm(ham);
    const ticariCompact = ticariU.replace(/-/g, "");
    for (const row of hamSatirlar) {
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      const go = /** @type {Record<string, unknown>} */ (row);
      const belge = norm(go.sth_belge_no);
      const seri = String(go.sth_evrakno_seri ?? "").trim();
      const sira = Number(go.sth_evrakno_sira);
      const seriEslesme =
        seri.toUpperCase() === String(p.seri).toUpperCase() && sira === p.sira;
      const belgeEslesme =
        !!belge &&
        (belge === ticariU ||
          belge === ticariCompact ||
          ticariU === belge ||
          ticariCompact === belge.replace(/-/g, ""));
      if (!seriEslesme && !belgeEslesme) continue;
      if (!seri || !Number.isFinite(sira)) continue;
      const tip = Number(go.sth_evraktip);
      out.set(ham, {
        seri,
        sira,
        ...(Number.isFinite(tip) ? { sth_evraktip: Math.trunc(tip) } : {}),
        kaynak: "sql_stok_hareketleri_batch",
      });
      break;
    }
  }
  return out;
}

/** Mikro JSON yanıtından PDF base64 çıkarır (Data nesne veya dizi olabilir; örn. Data[0].FaturaPdf) */
function pdfBase64Ayarla(obj) {
  const d = obj?.result?.[0]?.Data;
  if (d == null) return null;

  const temizle = (s) =>
    String(s)
      .trim()
      .replace(/^data:application\/pdf;base64,/i, "")
      .replace(/^data:[^;]+;base64,/i, "");

  const anahtarlar = [
    "FaturaPdf",
    "faturaPdf",
    "Pdf",
    "pdf",
    "PDF",
    "FileContent",
    "File",
    "Base64",
    "Content",
    "PdfBase64",
    "DosyaIcerik",
    "Bytes",
  ];

  function kayitdanAl(rec) {
    if (rec == null || typeof rec !== "object") return null;
    for (const k of anahtarlar) {
      const v = rec[k];
      if (typeof v === "string" && v.length > 80) return temizle(v);
    }
    for (const v of Object.values(rec)) {
      if (
        typeof v === "string" &&
        v.length > 200 &&
        /^[A-Za-z0-9+/=\s]+$/.test(v.slice(0, 400).replace(/\s/g, ""))
      ) {
        const t = v.replace(/\s/g, "");
        if (t.length > 200) return t;
      }
    }
    return null;
  }

  if (typeof d === "string") {
    const s = d.trim();
    if (s.length < 80) return null;
    return temizle(s);
  }

  if (Array.isArray(d)) {
    for (const item of d) {
      const bulundu = kayitdanAl(item);
      if (bulundu) return bulundu;
    }
    return null;
  }

  return kayitdanAl(d);
}

function xmlMetniDuzelt(s) {
  let t = String(s ?? "").trim();
  if (!t) return null;
  if (t.startsWith("<?xml") || (t.startsWith("<") && t.length > 20)) return t;
  if (
    /^[A-Za-z0-9+/=]+$/.test(t.replace(/\s/g, "")) &&
    t.replace(/\s/g, "").length > 80
  ) {
    try {
      const dec = Buffer.from(t.replace(/\s/g, ""), "base64").toString("utf8");
      const u = dec.trim();
      if (u.startsWith("<?xml") || (u.startsWith("<") && u.length > 20))
        return dec;
    } catch {
      /* atla */
    }
  }
  return null;
}

/** EBelgeXML yanıtından XML metni çıkarır */
function ebelgeXmlCikar(obj) {
  const d = obj?.result?.[0]?.Data;
  if (d == null) return null;

  const anahtarlar = [
    "BelgeXML",
    "BelgeXml",
    "EBelgeXML",
    "EBelgeXml",
    "eBelgeXML",
    "eBelgeXml",
    "FaturaXML",
    "FaturaXml",
    "UBLXML",
    "UblXML",
    "Xml",
    "XML",
    "XmlContent",
    "XMLContent",
    "Content",
    "RawXml",
    "DosyaIcerik",
  ];

  function kayitdanAl(rec) {
    if (rec == null || typeof rec !== "object") return null;
    for (const k of anahtarlar) {
      const v = rec[k];
      if (typeof v === "string") {
        const x = xmlMetniDuzelt(v);
        if (x) return x;
      }
    }
    for (const v of Object.values(rec)) {
      if (typeof v !== "string" || v.length < 20) continue;
      const x = xmlMetniDuzelt(v);
      if (x) return x;
    }
    return null;
  }

  const tek = xmlMetniDuzelt(d);
  if (tek) return tek;

  if (Array.isArray(d)) {
    for (const item of d) {
      const bulundu = kayitdanAl(item);
      if (bulundu) return bulundu;
    }
    return null;
  }

  return kayitdanAl(d);
}

app.post("/api/fatura-pdf", async (req, res) => {
  try {
    const { uuid, kullaniciKodu, sifre, calismaYili } = req.body || {};
    const uid = String(uuid || "").trim();
    if (!uid) {
      return res.status(400).json({ basarili: false, hata: "UUID zorunludur." });
    }

    const cy = Number.parseInt(String(calismaYili), 10) || 2026;
    const mikro = {
      ApiKey: API_KEY,
      CalismaYili: cy,
      FirmaKodu: FIRMA_KODU,
      KullaniciKodu: String(kullaniciKodu || ""),
      Sifre: buildPasswordHash(sifre),
      UUID: uid,
    };

    const upstream = await fetch(API_GELEN_FATURA_PDF_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, application/pdf, */*",
      },
      body: JSON.stringify({ Mikro: mikro }),
    });

    const ct = (upstream.headers.get("content-type") || "").toLowerCase();

    if (ct.includes("application/pdf")) {
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", "inline; filename=fatura.pdf");
      return res.send(buf);
    }

    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return res.status(502).json({
        basarili: false,
        hata: "API geçersiz yanıt verdi.",
      });
    }

    if (!upstream.ok) {
      return res.status(502).json({
        basarili: false,
        hata: "PDF isteği başarısız (HTTP).",
        yanit: data,
      });
    }

    if (!mikroSatirBasarili(data)) {
      return res.status(200).json({
        basarili: false,
        hata: data?.result?.[0]?.ErrorMessage || "PDF alınamadı.",
        yanit: data,
      });
    }

    const b64 = pdfBase64Ayarla(data);
    if (!b64) {
      return res.status(200).json({
        basarili: false,
        hata: "Yanıtta PDF verisi bulunamadı.",
        yanit: data,
      });
    }

    let buf;
    try {
      buf = Buffer.from(b64, "base64");
    } catch {
      return res.status(200).json({
        basarili: false,
        hata: "PDF base64 çözülemedi.",
      });
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "inline; filename=fatura.pdf");
    return res.send(buf);
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * Tek gelen fatura PDF’i (GelenFaturaPdfV2) → Buffer. /api/fatura-pdf ile aynı çözümleme.
 * @param {{ uuid: string, kullaniciKodu: string, sifre: unknown, calismaYili: unknown }} p
 * @returns {Promise<{ ok: true, buf: Buffer } | { ok: false, hata: string }>}
 */
async function gelenFaturaPdfBufferAl(p) {
  const cy = Number.parseInt(String(p.calismaYili), 10) || 2026;
  const upstream = await fetch(API_GELEN_FATURA_PDF_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, application/pdf, */*" },
    body: JSON.stringify({
      Mikro: {
        ApiKey: API_KEY,
        CalismaYili: cy,
        FirmaKodu: FIRMA_KODU,
        KullaniciKodu: String(p.kullaniciKodu || ""),
        Sifre: buildPasswordHash(p.sifre),
        UUID: String(p.uuid || "").trim(),
      },
    }),
  });
  const ct = (upstream.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("application/pdf")) {
    return { ok: true, buf: Buffer.from(await upstream.arrayBuffer()) };
  }
  const text = await upstream.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, hata: "API geçersiz yanıt verdi." };
  }
  if (!upstream.ok) return { ok: false, hata: "PDF isteği başarısız (HTTP)." };
  if (!mikroSatirBasarili(data)) {
    return { ok: false, hata: String(data?.result?.[0]?.ErrorMessage || "PDF alınamadı.") };
  }
  const b64 = pdfBase64Ayarla(data);
  if (!b64) return { ok: false, hata: "Yanıtta PDF verisi bulunamadı." };
  try {
    return { ok: true, buf: Buffer.from(b64, "base64") };
  } catch {
    return { ok: false, hata: "PDF base64 çözülemedi." };
  }
}

/**
 * Birden çok gelen faturanın PDF’ini tek PDF’te birleştirir (tek yazdırma diyalogu için).
 * Gövde: kullaniciKodu, sifre, calismaYili, uuids[] (sıra korunur, en fazla 200).
 * Mikro’dan 4’er paralel çekilir; alınamayanlar atlanır ve X-Pdf-Hatalari başlığında bildirilir.
 */
app.post("/api/fatura-pdf-toplu", async (req, res) => {
  try {
    const { kullaniciKodu, sifre, calismaYili } = req.body || {};
    const uuids = (Array.isArray(req.body?.uuids) ? req.body.uuids : [])
      .map((u) => String(u || "").trim())
      .filter(Boolean)
      .slice(0, 200);
    if (!uuids.length) {
      return res.status(400).json({ basarili: false, hata: "En az bir fatura (uuids) gerekli." });
    }
    /** @type {(Buffer | null)[]} */
    const buflar = new Array(uuids.length).fill(null);
    /** @type {{ uuid: string, hata: string }[]} */
    const hatalar = [];
    let sira = 0;
    async function isci() {
      while (sira < uuids.length) {
        const i = sira++;
        try {
          const s = await gelenFaturaPdfBufferAl({ uuid: uuids[i], kullaniciKodu, sifre, calismaYili });
          if (s.ok) buflar[i] = s.buf;
          else hatalar.push({ uuid: uuids[i], hata: s.hata });
        } catch (e) {
          hatalar.push({ uuid: uuids[i], hata: e instanceof Error ? e.message : String(e) });
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, uuids.length) }, () => isci()));

    const { PDFDocument } = await import("pdf-lib");
    const birlesik = await PDFDocument.create();
    /**
     * Çift taraflı baskı: tek sayfa sayısıyla biten faturanın arkasına boş sayfa eklenir,
     * böylece her fatura yeni bir kâğıttan başlar (son faturaya eklenmez). ciftTarafli:false ile kapatılır.
     */
    const ciftTarafli = req.body?.ciftTarafli !== false;
    const sonIndeks = buflar.reduce((s, b, i) => (b ? i : s), -1);
    let eklenen = 0;
    let bosSayfa = 0;
    for (let i = 0; i < uuids.length; i++) {
      const buf = buflar[i];
      if (!buf) continue;
      try {
        const kaynak = await PDFDocument.load(buf, { ignoreEncryption: true });
        const sayfalar = await birlesik.copyPages(kaynak, kaynak.getPageIndices());
        for (const s of sayfalar) birlesik.addPage(s);
        eklenen++;
        if (ciftTarafli && sayfalar.length % 2 === 1 && i !== sonIndeks) {
          const { width, height } = sayfalar[sayfalar.length - 1].getSize();
          birlesik.addPage([width, height]);
          bosSayfa++;
        }
      } catch (e) {
        hatalar.push({ uuid: uuids[i], hata: `PDF okunamadı: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
    if (eklenen === 0) {
      return res.status(502).json({ basarili: false, hata: "Hiçbir fatura PDF’i alınamadı.", hatalar });
    }
    const cikti = Buffer.from(await birlesik.save());
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename=faturalar-${eklenen}.pdf`);
    res.setHeader("X-Pdf-Eklenen", String(eklenen));
    res.setHeader("X-Pdf-Bos-Sayfa", String(bosSayfa));
    res.setHeader("X-Pdf-Hatalari", encodeURIComponent(JSON.stringify(hatalar.slice(0, 50))));
    res.setHeader("Access-Control-Expose-Headers", "X-Pdf-Eklenen, X-Pdf-Hatalari");
    return res.send(cikti);
  } catch (err) {
    console.error("[ivmegida][fatura-pdf-toplu]", err);
    return res.status(500).json({ basarili: false, hata: err instanceof Error ? err.message : "Sunucu hatası" });
  }
});

/** Gelen e-irsaliye PDF (EIrsaliyePdfV2) */
app.post("/api/arifoglu-irsaliye-pdf", async (req, res) => {
  try {
    const {
      uuid,
      id,
      kullaniciKodu,
      sifre,
      calismaYili,
      eFaturaTipi = 1,
    } = req.body || {};
    const uid = String(uuid || id || "").trim();
    if (!uid) {
      return res.status(400).json({ basarili: false, hata: "GUID (Id) zorunludur." });
    }
    if (!String(kullaniciKodu || "").trim()) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }

    const cy = Number.parseInt(String(calismaYili), 10) || 2026;
    const mikro = {
      ApiKey: API_KEY,
      CalismaYili: cy,
      FirmaKodu: FIRMA_KODU,
      KullaniciKodu: String(kullaniciKodu || ""),
      Sifre: buildPasswordHash(sifre),
      EFaturaTipi: Number(eFaturaTipi) || 1,
      Id: uid,
    };

    const upstream = await fetch(API_EIRSALIYE_PDF_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, application/pdf, */*",
      },
      body: JSON.stringify({ Mikro: mikro }),
    });

    const ct = (upstream.headers.get("content-type") || "").toLowerCase();

    if (ct.includes("application/pdf")) {
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="irsaliye-${uid.slice(0, 8)}.pdf"`,
      );
      return res.send(buf);
    }

    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return res.status(502).json({
        basarili: false,
        hata: "API geçersiz yanıt verdi.",
      });
    }

    if (!upstream.ok) {
      return res.status(502).json({
        basarili: false,
        hata: "İrsaliye PDF isteği başarısız (HTTP).",
        yanit: data,
      });
    }

    if (!mikroSatirBasarili(data)) {
      return res.status(200).json({
        basarili: false,
        hata: data?.result?.[0]?.ErrorMessage || "PDF alınamadı.",
        yanit: data,
      });
    }

    const b64 = pdfBase64Ayarla(data);
    if (!b64) {
      return res.status(200).json({
        basarili: false,
        hata: "Yanıtta PDF verisi bulunamadı.",
        yanit: data,
      });
    }

    let buf;
    try {
      buf = Buffer.from(b64, "base64");
    } catch {
      return res.status(200).json({
        basarili: false,
        hata: "PDF base64 çözülemedi.",
      });
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="irsaliye-${uid.slice(0, 8)}.pdf"`,
    );
    return res.send(buf);
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

// Tanılama: PDF/Not şube çözümü istemciden gelip sunucu terminaline yazılır.
app.post("/api/not-sube-log", (req, res) => {
  const b = req.body || {};
  const guid = String(b.guid ?? "").trim();
  const eFaturaID = String(b.eFaturaID ?? "").trim();
  const notMetni = String(b.notMetni ?? "").trim();
  const notSube = String(b.notSube ?? "").trim();
  const notAnahtar = String(b.notAnahtar ?? "").trim();
  const sbeSube = String(b.sbeSube ?? "").trim();
  console.log(
    `[ivmegida][not-sube] eFaturaID=${eFaturaID || "?"} guid=${guid || "?"}`,
  );
  console.log(`  Not metni   : ${notMetni || "(boş)"}`);
  console.log(
    `  Not'tan şube: ${notSube ? `${notSube}${notAnahtar ? ` (anahtar: ${notAnahtar})` : ""}` : "(eşleşmedi)"}`,
  );
  console.log(`  SBE şube    : ${sbeSube || "(yok)"}`);
  res.json({ basarili: true });
});

// Not metninden şube çözümü için son çare: yapay zekâ. SBE öneki ve sabit
// desenler eşleşmediğinde frontend buraya başvurur; AI yanıtı, gönderilen
// izinli şube listesinden TAM bir değere doğrulanır (liste dışı reddedilir).
app.post("/api/not-sube-ai", async (req, res) => {
  try {
    if (!String(OPENAI_API_KEY || "").trim()) {
      return res.status(503).json({
        basarili: false,
        hata:
          "OPENAI_API_KEY yok — Not metninden şube tahmini için yapay zekâ kullanılamıyor.",
      });
    }
    const b = req.body || {};
    const notMetni = String(b.notMetni || "").trim();
    const subeler = (Array.isArray(b.subeler) ? b.subeler : [])
      .map((s) => String(s || "").trim())
      .filter(Boolean);
    if (!notMetni) {
      return res.status(400).json({ basarili: false, hata: "notMetni zorunlu." });
    }
    if (!subeler.length) {
      return res
        .status(400)
        .json({ basarili: false, hata: "subeler listesi zorunlu." });
    }

    const sistem = [
      "Sen Türkçe e-fatura «Note» alanından mağaza/şube tespiti yapıyorsun.",
      'Yanıtı YALNIZCA tek JSON nesnesi ver — başına/sonuna metin ekleme. Şema: {"subeAdi":"..."}',
      `subeAdi SADECE şu listeden TAM olarak biri olmalı (aynen, küçük harf dahil aynı yaz): ${subeler.join(", ")}.`,
      "Not metnindeki kısaltma/yazım varyantlarını eşle: «M.TEPE 3»→maltepe 3, «MLT1»/«M.TEPE 1»→maltepe 1, «U.Mumcu»/«Uğur Mumcu»→uğur mumcu, «E.tepe»→esentepe, «Soğanlık»→soğanlık 2, «Sancaktepe»→sancaktepe, «Yakacık»→yakacık.",
      "Mutlaka listeden birini seç; metin belirsizse bile en olası şubeyi seç. Liste dışında bir değer döndürmek YASAK.",
    ].join("\n");

    const messages = [
      { role: "system", content: sistem },
      { role: "user", content: `Fatura Not metni:\n${notMetni}` },
    ];

    const upstream = await fetch(`${OPENAI_API_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: OPENAI_MODEL,
        messages,
        temperature: 0,
        max_tokens: 60,
        response_format: { type: "json_object" },
      }),
    });

    const rawText = await upstream.text();
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      data = { raw: rawText };
    }
    if (!upstream.ok) {
      const apiErr =
        data?.error?.message ||
        (typeof data?.raw === "string" ? String(data.raw).slice(0, 500) : null) ||
        `Bağlantı hatası (HTTP ${upstream.status})`;
      return res.status(502).json({ basarili: false, hata: apiErr });
    }

    const ham = openaiYanitMetniCikar(data);
    let secim = "";
    try {
      const o = JSON.parse(ham);
      secim = String(o?.subeAdi || "").trim();
    } catch {
      secim = "";
    }

    const norm = (s) => String(s || "").toLocaleLowerCase("tr-TR").trim();
    const eslesen = subeler.find((s) => norm(s) === norm(secim));
    if (!eslesen) {
      console.log(
        `[ivmegida][not-sube-ai] liste dışı/boş yanıt secim=«${secim}» not=«${notMetni}»`,
      );
      return res.json({
        basarili: false,
        hata: "AI liste dışı veya boş değer döndürdü.",
        aiHam: secim,
      });
    }

    console.log(`[ivmegida][not-sube-ai] not=«${notMetni}» → ${eslesen}`);
    res.json({ basarili: true, subeAdi: eslesen });
  } catch (e) {
    res.status(500).json({ basarili: false, hata: String(e?.message || e) });
  }
});

app.post("/api/e-belge-xml", async (req, res) => {
  try {
    const {
      uuid,
      kullaniciKodu,
      sifre,
      calismaYili,
      eFaturaTipi = 1,
      eBelgeTipi = 1,
    } = req.body || {};

    const uid = String(uuid || "").trim();
    if (!uid) {
      return res.status(400).json({ basarili: false, hata: "UUID zorunludur." });
    }

    const cy = Number.parseInt(String(calismaYili), 10) || 2026;
    const mikro = {
      ApiKey: API_KEY,
      CalismaYili: cy,
      FirmaKodu: FIRMA_KODU,
      KullaniciKodu: String(kullaniciKodu || ""),
      Sifre: buildPasswordHash(sifre),
      EBelge: {
        EFaturaTipi: Number(eFaturaTipi) || 1,
        EBelgeTipi: Number(eBelgeTipi) || 1,
        UUID: uid,
      },
    };

    const upstream = await fetch(API_EBELGE_XML_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, application/xml, text/xml, */*",
      },
      body: JSON.stringify({ Mikro: mikro }),
    });

    const ct = (upstream.headers.get("content-type") || "").toLowerCase();
    const text = await upstream.text();

    if (
      ct.includes("xml") ||
      text.trimStart().startsWith("<?xml") ||
      (text.trimStart().startsWith("<") && text.trimStart().length > 30)
    ) {
      if (!upstream.ok) {
        return res.status(502).json({
          basarili: false,
          hata: "e-Belge XML isteği başarısız (HTTP).",
        });
      }
      return res.json({ basarili: true, xml: text });
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return res.status(502).json({
        basarili: false,
        hata: "API geçersiz yanıt verdi.",
      });
    }

    if (!upstream.ok) {
      return res.status(502).json({
        basarili: false,
        hata: "e-Belge XML isteği başarısız (HTTP).",
        yanit: data,
      });
    }

    if (!mikroSatirBasarili(data)) {
      return res.status(200).json({
        basarili: false,
        hata: data?.result?.[0]?.ErrorMessage || "e-Belge XML alınamadı.",
        yanit: data,
      });
    }

    const xml = ebelgeXmlCikar(data);
    if (!xml) {
      return res.status(200).json({
        basarili: false,
        hata: "Yanıtta XML verisi bulunamadı.",
        yanit: data,
      });
    }

    return res.json({ basarili: true, xml });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/** Ortam değişkeni yoksa null — Kaydet gibi zorunlu alanlarda varsayılan uydurma. */
function envIntOrNull(name) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return null;
  }
  const n = Number.parseInt(String(raw).trim(), 10);
  return Number.isFinite(n) ? n : null;
}

function envInt(name, fallback) {
  const v = Number.parseInt(String(process.env[name] ?? ""), 10);
  return Number.isFinite(v) ? v : fallback;
}

function envFloat(name, fallback) {
  const v = Number.parseFloat(
    String(process.env[name] ?? "")
      .trim()
      .replace(/\s/g, "")
      .replace(",", "."),
  );
  return Number.isFinite(v) ? v : fallback;
}

function envStr(name, fallback) {
  const v = process.env[name];
  return v != null && String(v).trim() !== "" ? String(v).trim() : fallback;
}

/** `.env` için true/false (örn. StokKaydet barkod `bar_master`). */
function envBool(name, fallback) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === "") return fallback;
  const v = String(raw).trim().toLowerCase();
  if (["1", "true", "yes", "evet", "on"].includes(v)) return true;
  if (["0", "false", "no", "hayır", "hayir", "off"].includes(v)) return false;
  return fallback;
}

/**
 * Sipariş no metnindeki önekleri (örn. SBE80) IRSALIYE_PREFIX_CARI_JSON ile cari_kod'a çevirir.
 * Örnek ortam: IRSALIYE_PREFIX_CARI_JSON={"SBE80":"3200123456","SBE63":"3200999999"}
 */
function irsaliyeCariKoduSiparisten(siparisMetni) {
  const raw = process.env.IRSALIYE_PREFIX_CARI_JSON || "";
  if (!String(raw).trim()) return "";
  let map;
  try {
    map = JSON.parse(raw);
  } catch {
    return "";
  }
  if (map == null || typeof map !== "object" || Array.isArray(map)) return "";
  const up = String(siparisMetni || "").toUpperCase();
  if (!up) return "";
  const keys = Object.keys(map).sort(
    (a, b) => String(b).length - String(a).length,
  );
  for (const k of keys) {
    const kk = String(k).trim().toUpperCase();
    if (!kk) continue;
    if (up.includes(kk)) {
      const kod = String(map[k] ?? "").trim();
      if (kod) return kod;
    }
  }
  return "";
}

/** İrsaliye düzelt için sunucu tarafı varsayılan satır şablonu (.env ile ezilebilir) */
function irsaliyeVarsayilanSatirSablunu() {
  return {
    renk_beden: [],
    seriler: "",
    sth_birim_pntr: envInt("IRSALIYE_STH_BIRIM_PNTR", 1),
    sth_cari_cinsi: envStr("IRSALIYE_STH_CARI_CINSI", "0"),
    /** Örnek CR01 çoğu veride yok; mutlaka .env veya istekte `satir.sth_cari_kodu` verin */
    sth_cari_kodu: envStr("IRSALIYE_STH_CARI_KODU", ""),
    sth_cikis_depo_no: envInt("IRSALIYE_STH_CIKIS_DEPO_NO", 1),
    sth_cins: envStr("IRSALIYE_STH_CINS", "0"),
    sth_evrakno_seri: envStr("IRSALIYE_STH_EVRAKNO_SERI", "A"),
    sth_evrakno_sira: envInt("IRSALIYE_STH_EVRAKNO_SIRA", 1),
    /** Alış irsaliyesi satır ekleme/düzeltme: Jump toptan alış ile uyum için 13 */
    sth_evraktip: envStr("IRSALIYE_STH_EVRAKTIP", "13"),
    sth_giris_depo_no: envInt("IRSALIYE_STH_GIRIS_DEPO_NO", 1),
    sth_isk_mas1: envStr("IRSALIYE_STH_ISK_MAS1", "2"),
    sth_isk_mas2: envStr("IRSALIYE_STH_ISK_MAS2", "2"),
    sth_iskonto1: 0,
    sth_iskonto2: 0,
    sth_normal_iade: envStr("IRSALIYE_STH_NORMAL_IADE", "0"),
    /** Alış irsaliyesi: tip 0 (giriş); Duzelt/Kaydet ile aynı */
    sth_tip: envStr("IRSALIYE_STH_TIP", "0"),
    sth_vergisiz_fl: envInt("IRSALIYE_STH_VERGISIZ_FL", 0),
    sth_yetkili_uid: "",
    user_tablo: [],
  };
}

function irsaliyeVarsayilanEIrsaliyeDetay(zamanSql, matbuTarihSql) {
  return {
    eir_arac_tipi: envStr("IRSALIYE_EIR_ARAC_TIPI", ""),
    eir_asama_no: envStr("IRSALIYE_EIR_ASAMA_NO", ""),
    eir_baslama_zamani: zamanSql,
    eir_bayi_firma_kodu: envStr("IRSALIYE_EIR_BAYI_FIRMA_KODU", ""),
    eir_bitis_zamani: zamanSql,
    eir_detay_bilgi: envStr("IRSALIYE_EIR_DETAY_BILGI", ""),
    eir_eirs_olrk_gonderilsin: envInt("IRSALIYE_EIR_EIRS_OLRK_GONDERILSIN", 0),
    eir_guzergah_kodu: envStr("IRSALIYE_EIR_GUZERGAH_KODU", ""),
    eir_kargo_no: envStr("IRSALIYE_EIR_KARGO_NO", ""),
    eir_matbu_belgeno: envStr("IRSALIYE_EIR_MATBU_BELGENO", ""),
    eir_matbu_tarih: matbuTarihSql,
    eir_sofor2_adi: envStr("IRSALIYE_EIR_SOFOR2_ADI", ""),
    eir_sofor2_soyadi: envStr("IRSALIYE_EIR_SOFOR2_SOYADI", ""),
    eir_sofor2_tckn: envStr("IRSALIYE_EIR_SOFOR2_TCKN", ""),
    eir_sofor_adi: envStr("IRSALIYE_EIR_SOFOR_ADI", ""),
    eir_sofor_soyadi: envStr("IRSALIYE_EIR_SOFOR_SOYADI", ""),
    eir_sofor_tckn: envStr("IRSALIYE_EIR_SOFOR_TCKN", ""),
    eir_tasima_yontemi: envStr("IRSALIYE_EIR_TASIMA_YONTEMI", ""),
    eir_tasiyici_arac_plaka: envStr("IRSALIYE_EIR_PLAKA", ""),
    eir_tasiyici_dorse_plaka1: envStr("IRSALIYE_EIR_DORSE1", ""),
    eir_tasiyici_dorse_plaka2: envStr("IRSALIYE_EIR_DORSE2", ""),
    eir_tasiyici_firma_kodu: envStr("IRSALIYE_EIR_TASIYICI_FIRMA", ""),
    eir_toptanci_firma_kodu: envStr("IRSALIYE_EIR_TOPTANCI_FIRMA", ""),
  };
}

/**
 * Mikro CariListesiV2 — cari kod / ünvan listesi (İrsaliye için doğru `sth_cari_kodu` seçmek için).
 * Gövde: kullaniciKodu, sifre, calismaYili (giriş ile aynı kullanıcı şifre hash’i)
 * İsteğe bağlı: firmaKodu (genelde .env FIRMA_KODU), fieldName, sort, whereStr, index, size
 */
app.post("/api/cari-listesi", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const yilHam = body.calismaYili ?? new Date().getFullYear();
    const calismaYiliStr = String(
      Number.parseInt(String(yilHam), 10) || new Date().getFullYear(),
    );

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }

    const fieldName = String(
      body.fieldName || body.FieldName || CARI_LISTESI_DEFAULT_FIELD_NAME,
    ).trim();
    const sort = String(
      body.sort || body.Sort || CARI_LISTESI_DEFAULT_SORT,
    ).trim();
    const whereStr = String(
      body.whereStr ?? body.WhereStr ?? CARI_LISTESI_DEFAULT_WHERE_STR,
    ).trim();
    const index = Math.max(
      0,
      Number.parseInt(String(body.index ?? body.Index ?? 0), 10) || 0,
    );
    const size = String(body.size ?? body.Size ?? "50");
    const firmaKodu = String(
      body.firmaKodu ?? body.FirmaKodu ?? FIRMA_KODU,
    ).trim() || FIRMA_KODU;

    const mikro = {
      ApiKey: API_KEY,
      CalismaYili: calismaYiliStr,
      FirmaKodu: firmaKodu,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
    };

    const payload = {
      FieldName: fieldName,
      Index: index,
      Mikro: mikro,
      Size: size,
      Sort: sort,
      WhereStr: whereStr,
    };

    const upstream = await fetch(API_CARI_LISTESI_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, */*",
      },
      body: JSON.stringify(payload),
    });

    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    if (!upstream.ok) {
      return res.status(502).json({
        basarili: false,
        hata: "Cari listesi isteği başarısız (HTTP).",
        yanit: data,
      });
    }

    if (!mikroSatirBasarili(data)) {
      return res.status(200).json({
        basarili: false,
        hata:
          data?.result?.[0]?.ErrorMessage ||
          "Cari listesi reddedildi veya boş döndü.",
        yanit: data,
      });
    }

    return res.json({ basarili: true, yanit: data });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * Mikro StokListesiV2 — tek sayfa özet.
 * @param {Record<string, unknown>} opts
 */
async function mikroStokListesiOzetSayfaCek(opts) {
  const kullaniciKodu = String(opts.kullaniciKodu ?? "").trim();
  const sifre = opts.sifre ?? "";
  const yil =
    Number.parseInt(String(opts.calismaYili ?? new Date().getFullYear()), 10) ||
    new Date().getFullYear();
  const firmaKodu =
    String(opts.firmaKodu ?? opts.FirmaKodu ?? FIRMA_KODU).trim() ||
    FIRMA_KODU;
  const ilkTarih = String(opts.ilkTarih ?? `${yil}-01-01`).trim();
  const sonTarih = String(opts.sonTarih ?? `${yil}-12-31`).trim();
  const index = Math.max(
    0,
    Number.parseInt(String(opts.index ?? 0), 10) || 0,
  );
  const size = String(opts.size ?? "500");
  const sort = String(opts.sort ?? "-sto_kod").trim();
  const stokKod = String(opts.stokKod ?? "").trim();
  const tarihTipi = Number.parseInt(String(opts.tarihTipi ?? "2"), 10);

  const mikro = {
    ApiKey: API_KEY,
    CalismaYili: yil,
    FirmaKodu: firmaKodu,
    KullaniciKodu: kullaniciKodu,
    Sifre: buildPasswordHash(sifre),
  };

  const payload = {
    IlkTarih: ilkTarih,
    Index: index,
    Mikro: mikro,
    Size: size,
    SonTarih: sonTarih,
    Sort: sort,
    StokKod: stokKod,
    TarihTipi: Number.isFinite(tarihTipi) ? tarihTipi : 2,
  };

  const upstream = await fetch(API_STOK_LISTESI_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, */*",
    },
    body: JSON.stringify(payload),
  });

  const text = await upstream.text();
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }

  if (!upstream.ok) {
    return {
      basarili: false,
      hata:
        "Stok listesi isteği başarısız (HTTP). API_STOK_LISTESI_URL veya sunucu adresini kontrol edin.",
      yanit: data,
      ozet: [],
    };
  }

  if (!mikroSatirBasarili(data)) {
    return {
      basarili: false,
      hata:
        /** @type {{ result?: { ErrorMessage?: string }[] }} */ (data)?.result?.[0]
          ?.ErrorMessage || "Stok listesi reddedildi veya boş döndü.",
      yanit: data,
      ozet: [],
    };
  }

  const list = mikroStokListesiSatirlariAyikla(data);
  const ozet = list
    .map((row) => mikroStokListesiSatirOzet(row))
    .filter((o) => String(o.sto_kod ?? "").trim());

  return { basarili: true, yanit: data, ozet, hamSatirSayisi: list.length };
}

/** StokListesiV2 sayfa boyutu (sabit). */
const STOK_LISTESI_SAYFA_BOYUTU = 500;
/** Stok kartları — geniş tarih aralığı (eski / hiç güncellenmemiş kartlar kaçmasın). */
const STOK_LISTESI_ILK_TARIH = "1900-01-01";
const STOK_LISTESI_SON_TARIH = "2099-12-31";
/** 0: oluşturma, 1/2: diğer tarih filtreleri — birleştirilir. */
const STOK_LISTESI_TARIH_TIPLERI = Object.freeze([0, 1, 2]);

/**
 * Mikro StokListesiV2 — Index 0,1,2… (sayfa numarası); ham satır 0 olana kadar devam.
 * @param {Record<string, unknown>} auth
 * @param {string} firmaKodu
 * @param {{ ilkTarih?: string, sonTarih?: string, tarihTipi?: number, benzersiz?: Map<string, Record<string, unknown>>, tum?: Record<string, unknown>[] }} secenekler
 * @returns {Promise<number>} çekilen sayfa sayısı
 */
async function mikroStokListesiIndexSayfalariCek(auth, firmaKodu, secenekler = {}) {
  const kullaniciKodu = String(auth.kullaniciKodu ?? "").trim();
  const sifre = auth.sifre ?? "";
  const cy =
    Number.parseInt(String(auth.calismaYili ?? new Date().getFullYear()), 10) ||
    new Date().getFullYear();
  const fk = String(firmaKodu ?? "").trim() || FIRMA_KODU;
  const ilkTarih = String(secenekler.ilkTarih ?? STOK_LISTESI_ILK_TARIH).trim();
  const sonTarih = String(secenekler.sonTarih ?? STOK_LISTESI_SON_TARIH).trim();
  const tarihTipi = Number.parseInt(String(secenekler.tarihTipi ?? 2), 10);
  const benzersiz =
    secenekler.benzersiz ??
    /** @type {Map<string, Record<string, unknown>>} */ (new Map());
  const tum = secenekler.tum ?? /** @type {Record<string, unknown>[]} */ ([]);
  const maxTur = Math.max(
    1,
    Number.parseInt(String(process.env.STOK_TAMPON_MAX_TUR ?? "2000"), 10) ||
      2000,
  );

  let index = 0;
  let tur = 0;
  let sayfaSayisi = 0;
  while (tur < maxTur) {
    const sayfa = await mikroStokListesiOzetSayfaCek({
      kullaniciKodu,
      sifre,
      calismaYili: cy,
      firmaKodu: fk,
      index,
      size: String(STOK_LISTESI_SAYFA_BOYUTU),
      sort: "-sto_kod",
      tarihTipi: Number.isFinite(tarihTipi) ? tarihTipi : 2,
      ilkTarih,
      sonTarih,
    });
    if (!sayfa.basarili) {
      console.warn(
        `[ivmegida][stok] DURDU TarihTipi=${tarihTipi} Index=${index}: API başarısız — ${String(sayfa.hata ?? "").slice(0, 120)}`,
      );
      break;
    }
    const ham = Number(sayfa.hamSatirSayisi ?? 0);
    if (ham === 0) {
      console.log(
        `[ivmegida][stok] BİTTİ TarihTipi=${tarihTipi}: Index=${index} boş (toplam ${tum.length} kart).`,
      );
      break;
    }
    sayfaSayisi += 1;
    let yeniBuSayfa = 0;
    for (const o of sayfa.ozet || []) {
      const kod = String(o.sto_kod ?? "").trim();
      if (!kod || benzersiz.has(kod)) continue;
      benzersiz.set(kod, o);
      tum.push(o);
      yeniBuSayfa += 1;
    }
    if (sayfaSayisi <= 3 || sayfaSayisi % 20 === 0) {
      console.log(
        `[ivmegida][stok] TarihTipi=${tarihTipi} sayfa ${sayfaSayisi}: Index=${index}, ham=${ham}, yeni=${yeniBuSayfa}, toplam=${tum.length}`,
      );
    }
    index += 1;
    tur += 1;
    /* Son sayfa: ham=0 (bir sonraki Index boş). ham<500 ara sayfa olabilir — durma. */
  }

  if (tur >= maxTur) {
    console.warn(
      `[ivmegida][stok] Sayfalama üst sınırına ulaşıldı (TarihTipi=${tarihTipi}, ${maxTur} tur); ${tum.length} benzersiz kart.`,
    );
  }

  return sayfaSayisi;
}

/**
 * SqlVeri — STOKLAR tablosundan tarih filtresi olmadan tam liste (eksik kartları tamamlar).
 * @param {Record<string, unknown>} auth
 * @param {string} firmaKodu
 * @param {{ benzersiz?: Map<string, Record<string, unknown>>, tum?: Record<string, unknown>[] }} [secenekler]
 * @returns {Promise<{ sayfaSayisi: number, sqlEklenen: number }>}
 */
async function mikroStokSqlTamListeCek(auth, firmaKodu, secenekler = {}) {
  if (String(process.env.STOK_SYNC_SQL ?? "1").trim() === "0") {
    return { sayfaSayisi: 0, sqlEklenen: 0 };
  }

  const kullaniciKodu = String(auth.kullaniciKodu ?? "").trim();
  const sifre = auth.sifre ?? "";
  const cy =
    Number.parseInt(String(auth.calismaYili ?? new Date().getFullYear()), 10) ||
    new Date().getFullYear();
  const fk = String(firmaKodu ?? "").trim() || FIRMA_KODU;
  const benzersiz =
    secenekler.benzersiz ??
    /** @type {Map<string, Record<string, unknown>>} */ (new Map());
  const tum = secenekler.tum ?? /** @type {Record<string, unknown>[]} */ ([]);
  const oncekiSay = tum.length;
  const sayfaBoyutu = STOK_LISTESI_SAYFA_BOYUTU;
  const maxTur = Math.max(
    1,
    Number.parseInt(String(process.env.STOK_SQL_MAX_TUR ?? "2000"), 10) || 2000,
  );

  const mikroGovde = {
    ApiKey: API_KEY,
    CalismaYili: cy,
    FirmaKodu: fk,
    KullaniciKodu: kullaniciKodu,
    Sifre: buildPasswordHash(sifre),
  };

  let lastKod = "";
  let sayfaSayisi = 0;

  for (let tur = 0; tur < maxTur; tur++) {
    const kEsc = sqlNvarcharGuvenli(lastKod);
    const sqlGovde = [
      `SELECT TOP (${sayfaBoyutu})`,
      "  CAST(sto_Guid AS NVARCHAR(40)) AS sto_Guid,",
      "  CAST(sto_kod AS NVARCHAR(64)) AS sto_kod,",
      "  CAST(sto_isim AS NVARCHAR(127)) AS sto_isim,",
      "  CAST(sto_kisa_ismi AS NVARCHAR(50)) AS sto_kisa_ismi,",
      "  CAST(sto_birim1_ad AS NVARCHAR(10)) AS sto_birim1_ad,",
      "  sto_perakende_vergi,",
      "  sto_toptan_vergi,",
      "  sto_standartmaliyet,",
      "  sto_pasif_fl,",
      "  CAST(sto_anagrup_kod AS NVARCHAR(8)) AS sto_anagrup_kod",
      "FROM STOKLAR WITH (NOLOCK)",
      "WHERE ISNULL(sto_iptal, 0) = 0",
      ...(lastKod ? [`  AND sto_kod > N'${kEsc}'`] : []),
      "ORDER BY sto_kod",
    ].join("\n");

    const { paketGrid, paketJson } = await mikroSqlVeriOkuTwin(mikroGovde, sqlGovde);
    const { rows, mod } = mikroSqlVeriTwinEnIyiSatirlar(paketGrid, paketJson);
    if (!rows.length) {
      if (tur === 0) {
        /** @type {{ result?: { ErrorMessage?: string }[] }} */
        const d0 = paketGrid?.data;
        /** @type {{ result?: { ErrorMessage?: string }[] }} */
        const d1 = paketJson?.data;
        const err =
          d0?.result?.[0]?.ErrorMessage || d1?.result?.[0]?.ErrorMessage;
        if (err) {
          console.warn(
            `[ivmegida][stok-sql] SqlVeri başarısız: ${String(err).slice(0, 200)}`,
          );
        }
      }
      break;
    }

    sayfaSayisi += 1;
    /** @type {string} */
    let sayfaSonKod = lastKod;
    for (const row of rows) {
      const o = mikroStokListesiSatirOzet(row);
      const kod = String(o.sto_kod ?? "").trim();
      if (!kod) continue;
      sayfaSonKod = kod;
      if (benzersiz.has(kod)) continue;
      benzersiz.set(kod, o);
      tum.push(o);
    }

    if (sayfaSayisi <= 3 || sayfaSayisi % 20 === 0) {
      console.log(
        `[ivmegida][stok-sql] sayfa ${sayfaSayisi}: sto_kod>${lastKod || "∅"}, ham=${rows.length}, toplam=${tum.length}, mod=${mod ?? "?"}`,
      );
    }

    if (!sayfaSonKod || sayfaSonKod === lastKod) break;
    lastKod = sayfaSonKod;
    /* rows.length < 500 son sayfa olabilir; devam et, rows=0 olunca dur. */
  }

  const sqlEklenen = tum.length - oncekiSay;
  console.log(
    `[ivmegida][stok-sql] SqlVeri bitti: ${sayfaSayisi} sayfa, +${sqlEklenen} yeni kart (toplam ${tum.length}).`,
  );
  return { sayfaSayisi, sqlEklenen };
}

/**
 * Mikro StokListesiV2 — tüm kartlar (API + SqlVeri STOKLAR birleşik).
 * @param {Record<string, unknown>} auth
 * @param {string} firmaKodu
 * @param {{ ilkTarih?: string, sonTarih?: string }} [secenekler]
 * @returns {Promise<{ tum: Record<string, unknown>[], sayfaSayisi: number, apiSayfa: number, sqlSayfa: number, sqlEklenen: number }>}
 */
async function mikroStokListesiTumSayfalariCek(auth, firmaKodu, secenekler = {}) {
  const ilkTarih = String(secenekler.ilkTarih ?? STOK_LISTESI_ILK_TARIH).trim();
  const sonTarih = String(secenekler.sonTarih ?? STOK_LISTESI_SON_TARIH).trim();
  /** @type {Record<string, unknown>[]} */
  const tum = [];
  /** @type {Map<string, Record<string, unknown>>} */
  const benzersiz = new Map();
  let apiSayfa = 0;

  for (const tarihTipi of STOK_LISTESI_TARIH_TIPLERI) {
    const sp = await mikroStokListesiIndexSayfalariCek(auth, firmaKodu, {
      ilkTarih,
      sonTarih,
      tarihTipi,
      benzersiz,
      tum,
    });
    apiSayfa += sp;
  }

  const apiSonrasi = tum.length;
  const { sayfaSayisi: sqlSayfa, sqlEklenen } = await mikroStokSqlTamListeCek(
    auth,
    firmaKodu,
    { benzersiz, tum },
  );

  console.log(
    `[ivmegida][stok] Tam çekim bitti: ${tum.length} benzersiz kart (API ${apiSayfa} sayfa → ${apiSonrasi}, Sql +${sqlEklenen}, ${ilkTarih}–${sonTarih}).`,
  );

  return {
    tum,
    sayfaSayisi: apiSayfa + sqlSayfa,
    apiSayfa,
    sqlSayfa,
    sqlEklenen,
  };
}

/**
 * Mikro’dan tüm stok özetini sayfalayarak çeker ve MariaDB’ye yazar.
 * @param {Record<string, unknown>} auth
 * @param {string} firmaKodu
 */
async function mikroStokTamponunuTamCekVeDbKaydet(auth, firmaKodu) {
  const cy =
    Number.parseInt(String(auth.calismaYili ?? new Date().getFullYear()), 10) ||
    new Date().getFullYear();
  const { tum, sayfaSayisi } = await mikroStokListesiTumSayfalariCek(
    auth,
    firmaKodu,
  );

  if (await stokKartDbAktifMi()) {
    await stokKartlariTemizle(firmaKodu, cy);
    await stokKartlariTopluUpsert(firmaKodu, cy, tum, { tamSenkron: true });
    console.log(
      `[ivmegida][stok-db] Tam senkron (tablo sıfırlandı): ${tum.length} kart (${sayfaSayisi} sayfa, ${STOK_LISTESI_ILK_TARIH}–${STOK_LISTESI_SON_TARIH}) → MariaDB (${firmaKodu}/${cy}).`,
    );
  }

  return tum;
}

/** @type {Map<string, Promise<Record<string, unknown>>>} */
const stokGunlukSenkronKilit = new Map();

/**
 * Günlük stok senkronu — Mikro’daki tüm kartları çeker; yeni olanları ekler, değişenleri günceller.
 * @param {Record<string, unknown>} auth
 * @param {string} firmaKodu
 */
async function mikroStokEksikleriDbSenkron(auth, firmaKodu) {
  const cy =
    Number.parseInt(String(auth.calismaYili ?? new Date().getFullYear()), 10) ||
    new Date().getFullYear();
  const fk = String(firmaKodu ?? "").trim() || FIRMA_KODU;

  const dbOnceki = await stokKartlariSay(fk, cy);
  const dbKodSet = await stokKartlariDbKodSeti(fk, cy);

  const { tum: mikroTum } = await mikroStokListesiTumSayfalariCek(auth, fk);

  /** @type {Record<string, unknown>[]} */
  const yazilacak = [];
  let eklenen = 0;
  for (const o of mikroTum) {
    const kod = String(o.sto_kod ?? "").trim();
    if (!kod) continue;
    yazilacak.push(o);
    const nk = kod.toLocaleUpperCase("tr-TR");
    if (!dbKodSet.has(nk)) eklenen++;
  }
  const guncellenen = Math.max(0, yazilacak.length - eklenen);

  if (yazilacak.length > 0 && (await stokKartDbAktifMi())) {
    await stokKartlariTopluUpsert(fk, cy, yazilacak, { artimSenkron: true });
    console.log(
      `[ivmegida][stok-db] Günlük senkron: ${eklenen} yeni, ${guncellenen} güncellendi (${mikroTum.length} Mikro kart) → MariaDB (${fk}/${cy}).`,
    );
  } else {
    await stokKartGunlukSenkronIsaretle(fk, cy);
    console.log(
      `[ivmegida][stok-db] Günlük senkron: yazılacak kart yok (${mikroTum.length} Mikro tarandı, DB ${dbOnceki}).`,
    );
  }

  const meta = await stokKartMetaGet(fk, cy);
  return {
    eklenen,
    guncellenen,
    mikroToplam: mikroTum.length,
    dbOnceki,
    dbSonraki: await stokKartlariSay(fk, cy),
    meta: meta
      ? {
          sonTamSenkron: meta.son_tam_senkron ?? null,
          sonArtimSenkron: meta.son_artim_senkron ?? null,
        }
      : null,
  };
}

/**
 * sto_kod veya barkod ile Mikro’da canlı kart ara (tampon boş barkod sorununa karşı).
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili?: number, firmaKodu?: string }} auth
 * @param {string} kodVeyaBarkod
 * @returns {Promise<{ ozet: Record<string, unknown> | null, kaynak: string }>}
 */
async function mikroStokKodVeyaBarkodCanliBul(auth, kodVeyaBarkod) {
  const ara = String(kodVeyaBarkod ?? "").trim();
  if (!ara) return { ozet: null, kaynak: "" };

  const cy =
    Number.parseInt(String(auth.calismaYili ?? new Date().getFullYear()), 10) ||
    new Date().getFullYear();
  const firmaKodu =
    String(auth.firmaKodu ?? FIRMA_KODU).trim() || FIRMA_KODU;

  if (await stokKartDbAktifMi()) {
    try {
      const yerel = await stokKartKodVeyaBarkodBul(firmaKodu, cy, ara);
      if (yerel && String(yerel.sto_kod ?? "").trim()) {
        return { ozet: yerel, kaynak: "mariadb" };
      }
    } catch (e) {
      console.warn(
        `[ivmegida][stok-ara] MariaDB: ${e?.message || e}`,
      );
    }
  }

  const mikroGovde = {
    ApiKey: API_KEY,
    CalismaYili: cy,
    FirmaKodu: firmaKodu,
    KullaniciKodu: auth.kullaniciKodu,
    Sifre: buildPasswordHash(auth.sifre),
  };
  const varyantlar = [...stokKoduEslestirmeVaryantlari(ara)];
  if (!varyantlar.includes(ara)) varyantlar.unshift(ara);
  const inListe = varyantlar
    .map((v) => `N'${sqlNvarcharGuvenli(v)}'`)
    .join(", ");

  /**
   * @param {Record<string, unknown>[]} rows
   */
  function stokAdayTercihEt(rows) {
    const want = ara.toLocaleUpperCase("tr-TR");
    /** @type {Record<string, unknown> | null} */
    let ilk = null;
    for (const row of rows) {
      const o = mikroStokListesiSatirOzet(row);
      const kod = String(o.sto_kod ?? "").trim();
      if (!kod) continue;
      if (!ilk) ilk = o;
      if (kod.toLocaleUpperCase("tr-TR") === want) return o;
    }
    return ilk;
  }

  /** Önce STOKLAR.sto_kod (baştaki sıfır varyantları dahil) */
  try {
    const sqlKod = [
      "SELECT TOP 8",
      "  CAST(sto_Guid AS NVARCHAR(40)) AS sto_Guid,",
      "  CAST(sto_kod AS NVARCHAR(64)) AS sto_kod,",
      "  CAST(sto_isim AS NVARCHAR(127)) AS sto_isim,",
      "  CAST(sto_kisa_ismi AS NVARCHAR(50)) AS sto_kisa_ismi,",
      "  CAST(sto_birim1_ad AS NVARCHAR(10)) AS sto_birim1_ad,",
      "  sto_perakende_vergi,",
      "  sto_toptan_vergi,",
      "  sto_standartmaliyet,",
      "  sto_pasif_fl,",
      "  CAST(sto_anagrup_kod AS NVARCHAR(8)) AS sto_anagrup_kod",
      "FROM STOKLAR WITH (NOLOCK)",
      "WHERE ISNULL(sto_iptal, 0) = 0",
      `  AND sto_kod IN (${inListe})`,
    ].join("\n");
    const { paketGrid, paketJson } = await mikroSqlVeriOkuTwin(
      mikroGovde,
      sqlKod,
    );
    const { rows } = mikroSqlVeriTwinEnIyiSatirlar(paketGrid, paketJson);
    const o = stokAdayTercihEt(rows);
    if (o && String(o.sto_kod ?? "").trim()) {
      return { ozet: o, kaynak: "sql_stoklar" };
    }
  } catch (e) {
    console.warn(`[ivmegida][stok-ara] STOKLAR: ${e?.message || e}`);
  }

  /** Barkod tabloları (Mikro sürümüne göre isim değişebilir) */
  const barkodSqlAdaylari = [
    [
      "SELECT TOP 5",
      "  CAST(s.sto_Guid AS NVARCHAR(40)) AS sto_Guid,",
      "  CAST(s.sto_kod AS NVARCHAR(64)) AS sto_kod,",
      "  CAST(s.sto_isim AS NVARCHAR(127)) AS sto_isim,",
      "  CAST(s.sto_kisa_ismi AS NVARCHAR(50)) AS sto_kisa_ismi,",
      "  CAST(s.sto_birim1_ad AS NVARCHAR(10)) AS sto_birim1_ad,",
      `  CAST(b.bar_kodu AS NVARCHAR(64)) AS bar_kodu,`,
      "  s.sto_perakende_vergi,",
      "  s.sto_toptan_vergi,",
      "  s.sto_standartmaliyet,",
      "  s.sto_pasif_fl,",
      "  CAST(s.sto_anagrup_kod AS NVARCHAR(8)) AS sto_anagrup_kod",
      "FROM BARKOD_TANIMLARI b WITH (NOLOCK)",
      "INNER JOIN STOKLAR s WITH (NOLOCK) ON s.sto_kod = b.bar_stokkodu",
      "WHERE ISNULL(s.sto_iptal, 0) = 0",
      `  AND b.bar_kodu IN (${inListe})`,
    ].join("\n"),
    [
      "SELECT TOP 8",
      "  CAST(s.sto_Guid AS NVARCHAR(40)) AS sto_Guid,",
      "  CAST(s.sto_kod AS NVARCHAR(64)) AS sto_kod,",
      "  CAST(s.sto_isim AS NVARCHAR(127)) AS sto_isim,",
      "  CAST(s.sto_kisa_ismi AS NVARCHAR(50)) AS sto_kisa_ismi,",
      "  CAST(s.sto_birim1_ad AS NVARCHAR(10)) AS sto_birim1_ad,",
      `  CAST(b.bar_kodu AS NVARCHAR(64)) AS bar_kodu,`,
      "  s.sto_perakende_vergi,",
      "  s.sto_toptan_vergi,",
      "  s.sto_standartmaliyet,",
      "  s.sto_pasif_fl,",
      "  CAST(s.sto_anagrup_kod AS NVARCHAR(8)) AS sto_anagrup_kod",
      "FROM BARKODLAR b WITH (NOLOCK)",
      "INNER JOIN STOKLAR s WITH (NOLOCK) ON s.sto_kod = b.bar_stokkodu",
      "WHERE ISNULL(s.sto_iptal, 0) = 0",
      `  AND b.bar_kodu IN (${inListe})`,
    ].join("\n"),
  ];

  for (const sqlBar of barkodSqlAdaylari) {
    try {
      const { paketGrid, paketJson } = await mikroSqlVeriOkuTwin(
        mikroGovde,
        sqlBar,
      );
      const { rows } = mikroSqlVeriTwinEnIyiSatirlar(paketGrid, paketJson);
      for (const row of rows) {
        const o = mikroStokListesiSatirOzet(row);
        if (!String(o.sto_kod ?? "").trim()) continue;
        if (!o.bar_kodu) o.bar_kodu = ara;
        return { ozet: o, kaynak: "sql_barkod" };
      }
    } catch {
      /* tablo adı bu sürümde yok — sonraki aday */
    }
  }

  /** StokListesiV2 StokKod filtresi */
  try {
    const sayfa = await mikroStokListesiOzetSayfaCek({
      kullaniciKodu: auth.kullaniciKodu,
      sifre: auth.sifre,
      calismaYili: cy,
      firmaKodu,
      stokKod: ara,
      index: 0,
      size: "50",
      sort: "-sto_kod",
      tarihTipi: 2,
    });
    if (sayfa.basarili && sayfa.ozet?.length) {
      const varyantSet = new Set(
        varyantlar.map((v) => String(v).toLocaleUpperCase("tr-TR")),
      );
      const hit = sayfa.ozet.find((o) =>
        varyantSet.has(String(o.sto_kod ?? "").trim().toLocaleUpperCase("tr-TR")),
      ) || sayfa.ozet.find((o) =>
        varyantSet.has(String(o.bar_kodu ?? "").trim().toLocaleUpperCase("tr-TR")),
      );
      if (hit && String(hit.sto_kod ?? "").trim()) {
        return { ozet: hit, kaynak: "stok_listesi" };
      }
    }
  } catch (e) {
    console.warn(`[ivmegida][stok-ara] StokListesi: ${e?.message || e}`);
  }

  return { ozet: null, kaynak: "" };
}

/**
 * Ürün adı birebir uyan mevcut kartlar (yeni kart açmadan önce operatör seçimi).
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili?: number, firmaKodu?: string }} auth
 * @param {string} urunAdi
 * @returns {Promise<Record<string, unknown>[]>}
 */
async function mikroStokIsimAdaylariBul(auth, urunAdi) {
  const ad = String(urunAdi ?? "").replace(/\s+/g, " ").trim();
  if (ad.length < 3) return [];
  const cy =
    Number.parseInt(String(auth.calismaYili ?? new Date().getFullYear()), 10) ||
    new Date().getFullYear();
  const firmaKodu =
    String(auth.firmaKodu ?? FIRMA_KODU).trim() || FIRMA_KODU;

  if (await stokKartDbAktifMi()) {
    try {
      const yerel = await stokKartIsimleBul(firmaKodu, cy, ad);
      if (yerel.length) return yerel;
    } catch (e) {
      console.warn(`[ivmegida][stok-isim] MariaDB: ${e?.message || e}`);
    }
  }

  const mikroGovde = {
    ApiKey: API_KEY,
    CalismaYili: cy,
    FirmaKodu: firmaKodu,
    KullaniciKodu: auth.kullaniciKodu,
    Sifre: buildPasswordHash(auth.sifre),
  };
  const adEsc = sqlNvarcharGuvenli(ad);
  const sql = [
    "SELECT TOP 8",
    "  CAST(sto_Guid AS NVARCHAR(40)) AS sto_Guid,",
    "  CAST(sto_kod AS NVARCHAR(64)) AS sto_kod,",
    "  CAST(sto_isim AS NVARCHAR(127)) AS sto_isim,",
    "  CAST(sto_kisa_ismi AS NVARCHAR(50)) AS sto_kisa_ismi,",
    "  CAST(sto_birim1_ad AS NVARCHAR(10)) AS sto_birim1_ad,",
    "  sto_perakende_vergi,",
    "  sto_toptan_vergi,",
    "  sto_standartmaliyet,",
    "  sto_pasif_fl,",
    "  CAST(sto_anagrup_kod AS NVARCHAR(8)) AS sto_anagrup_kod",
    "FROM STOKLAR WITH (NOLOCK)",
    "WHERE ISNULL(sto_iptal, 0) = 0",
    `  AND (LTRIM(RTRIM(sto_isim)) = N'${adEsc}' OR LTRIM(RTRIM(sto_kisa_ismi)) = N'${adEsc}')`,
  ].join("\n");
  try {
    const { paketGrid, paketJson } = await mikroSqlVeriOkuTwin(mikroGovde, sql);
    const { rows } = mikroSqlVeriTwinEnIyiSatirlar(paketGrid, paketJson);
    /** @type {Record<string, unknown>[]} */
    const out = [];
    for (const row of rows) {
      const o = mikroStokListesiSatirOzet(row);
      if (!String(o.sto_kod ?? "").trim()) continue;
      out.push(o);
    }
    return out;
  } catch (e) {
    console.warn(`[ivmegida][stok-isim] STOKLAR: ${e?.message || e}`);
    return [];
  }
}

/**
 * Yeni/güncel tek stok kartını Mikro’dan çekip MariaDB’ye yazar (arka plan).
 * @param {Record<string, unknown>} auth
 * @param {string} firmaKodu
 * @param {string} stoKod
 */
async function mikroStokKartArkaPlanGuncelle(auth, firmaKodu, stoKod) {
  const kod = String(stoKod ?? "").trim();
  if (!kod) return;
  if (!(await stokKartDbAktifMi())) return;

  const sayfa = await mikroStokListesiOzetSayfaCek({
    kullaniciKodu: auth.kullaniciKodu,
    sifre: auth.sifre,
    calismaYili: auth.calismaYili,
    firmaKodu,
    stokKod: kod,
    index: 0,
    size: "50",
    sort: "-sto_kod",
    tarihTipi: 2,
  });

  const cy =
    Number.parseInt(String(auth.calismaYili ?? new Date().getFullYear()), 10) ||
    new Date().getFullYear();

  if (sayfa.basarili && sayfa.ozet?.length) {
    const hit =
      sayfa.ozet.find((o) => String(o.sto_kod ?? "").trim() === kod) ||
      sayfa.ozet[0];
    if (hit) {
      await stokKartOzetUpsert(firmaKodu, cy, hit);
      console.log(
        `[ivmegida][stok-db] Arka plan güncelleme: «${kod}» (Guid: ${String(hit.sto_Guid ?? "").slice(0, 8) || "—"}…).`,
      );
      return;
    }
  }

  console.warn(
    `[ivmegida][stok-db] Arka plan: Mikro’da «${kod}» bulunamadı; yerel kayıt korunuyor.`,
  );
}

/**
 * StokKaydet gövdesinden özet satırı (Guid henüz yok olabilir).
 * @param {Record<string, unknown>} stok
 * @param {string} [barKodu]
 */
function mikroStokGonderilenStoktanOzet(stok, barKodu = "") {
  const bar =
    String(barKodu ?? "").trim() ||
    (Array.isArray(stok.barkodlar) && stok.barkodlar[0]
      ? String(
          /** @type {Record<string, unknown>} */ (stok.barkodlar[0]).bar_kodu ??
            "",
        ).trim()
      : "");
  return {
    sto_kod: String(stok.sto_kod ?? "").trim(),
    sto_isim: String(stok.sto_isim ?? "").trim(),
    sto_kisa_ismi: String(stok.sto_kisa_ismi ?? stok.sto_isim ?? "").trim(),
    sto_birim1_ad: String(stok.sto_birim1_ad ?? "").trim(),
    sto_anagrup_kod: String(stok.sto_anagrup_kod ?? "").trim(),
    ...(bar ? { bar_kodu: bar } : {}),
    sto_perakende_vergi: stok.sto_perakende_vergi,
    sto_toptan_vergi: stok.sto_toptan_vergi,
  };
}

/**
 * MariaDB stok önbelleği — doluysa Mikro’ya gitmez; boşsa veya zorlaSenkron ise tam çeker.
 * Gövde: kullaniciKodu, sifre, calismaYili, firmaKodu?, zorlaSenkron?
 */
app.post("/api/stok-tampon", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy =
      Number.parseInt(String(body.calismaYili), 10) || new Date().getFullYear();
    const firmaKodu =
      String(body.firmaKodu ?? body.FirmaKodu ?? FIRMA_KODU).trim() ||
      FIRMA_KODU;
    const zorlaSenkron =
      body.zorlaSenkron === true || body.zorlaSenkron === "true";

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }

    const dbAktif = await stokKartDbAktifMi();
    if (dbAktif && !zorlaSenkron) {
      const say = await stokKartlariSay(firmaKodu, cy);
      if (say > 0) {
        const ozet = await stokKartlariListeOzet(firmaKodu, cy);
        const meta = await stokKartMetaGet(firmaKodu, cy);
        return res.json({
          basarili: true,
          ozet,
          kaynak: "mariadb",
          kayitSayisi: ozet.length,
          meta: meta
            ? {
                sonTamSenkron: meta.son_tam_senkron ?? null,
                sonArtimSenkron: meta.son_artim_senkron ?? null,
              }
            : null,
        });
      }
    }

    const ozet = await mikroStokTamponunuTamCekVeDbKaydet(
      { kullaniciKodu, sifre, calismaYili: cy },
      firmaKodu,
    );

    return res.json({
      basarili: true,
      ozet,
      kaynak: dbAktif ? "mikro" : "mikro_db_yok",
      kayitSayisi: ozet.length,
      senkron: true,
      dbAktif,
      dbYapilandirildi: stokKartDbYapilandirildiMi(),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * Günlük artımlı stok senkronu — bugün zaten yapıldıysa Mikro’ya gitmez; yeni ekler, değişenleri günceller.
 * Gövde: kullaniciKodu, sifre, calismaYili, firmaKodu?, zorla?
 */
app.post("/api/stok-gunluk-senkron", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy =
      Number.parseInt(String(body.calismaYili), 10) || new Date().getFullYear();
    const firmaKodu =
      String(body.firmaKodu ?? body.FirmaKodu ?? FIRMA_KODU).trim() ||
      FIRMA_KODU;
    const zorla = body.zorla === true || body.zorla === "true";

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }

    if (!(await stokKartDbAktifMi())) {
      return res.status(503).json({
        basarili: false,
        hata: "MariaDB stok önbelleği yapılandırılmamış veya bağlantı yok.",
      });
    }

    if (!zorla && (await stokKartBugunSenkronMu(firmaKodu, cy))) {
      const meta = await stokKartMetaGet(firmaKodu, cy);
      const kayitSayisi = await stokKartlariSay(firmaKodu, cy);
      return res.json({
        basarili: true,
        atlandi: true,
        mesaj: "Bugün stok senkronu zaten yapıldı.",
        kayitSayisi,
        meta: meta
          ? {
              sonTamSenkron: meta.son_tam_senkron ?? null,
              sonArtimSenkron: meta.son_artim_senkron ?? null,
            }
          : null,
      });
    }

    const kilitAnahtar = `${firmaKodu}|${cy}`;
    let is = stokGunlukSenkronKilit.get(kilitAnahtar);
    if (!is) {
      is = mikroStokEksikleriDbSenkron(
        { kullaniciKodu, sifre, calismaYili: cy },
        firmaKodu,
      ).finally(() => {
        stokGunlukSenkronKilit.delete(kilitAnahtar);
      });
      stokGunlukSenkronKilit.set(kilitAnahtar, is);
    }

    const sonuc = await is;
    return res.json({
      basarili: true,
      atlandi: false,
      eklenen: sonuc.eklenen,
      guncellenen: sonuc.guncellenen ?? 0,
      mikroToplam: sonuc.mikroToplam,
      dbOnceki: sonuc.dbOnceki,
      kayitSayisi: sonuc.dbSonraki,
      meta: sonuc.meta,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * İstemciden gelen stok özet listesini MariaDB stok_kartlari tablosuna yazar.
 * temizle=true ise önce firma/yıl kayıtları silinir (tam yeniden yazım).
 * Gövde: kullaniciKodu, sifre, calismaYili, firmaKodu?, temizle?, ozet[]
 */
app.post("/api/stok-db-yaz", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy =
      Number.parseInt(String(body.calismaYili), 10) || new Date().getFullYear();
    const firmaKodu =
      String(body.firmaKodu ?? body.FirmaKodu ?? FIRMA_KODU).trim() ||
      FIRMA_KODU;
    const temizle = body.temizle === true || body.temizle === "true";
    const ozet = Array.isArray(body.ozet) ? body.ozet : [];

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (!ozet.length) {
      return res.status(400).json({
        basarili: false,
        hata: "ozet dizisi boş; yazılacak stok kartı yok.",
      });
    }
    if (!(await stokKartDbAktifMi())) {
      return res.status(503).json({
        basarili: false,
        hata: "MariaDB stok önbelleği yapılandırılmamış veya bağlantı yok.",
      });
    }

    if (temizle) {
      await stokKartlariTemizle(firmaKodu, cy);
    }

    const yazilan = await stokKartlariTopluUpsert(firmaKodu, cy, ozet, {
      tamSenkron: temizle,
      artimSenkron: !temizle,
    });
    const kayitSayisi = await stokKartlariSay(firmaKodu, cy);
    const meta = await stokKartMetaGet(firmaKodu, cy);

    console.log(
      `[ivmegida][stok-db] İstemci yazımı: ${yazilan} kart${temizle ? " (tablo sıfırlandı)" : ""} → MariaDB (${firmaKodu}/${cy}, toplam ${kayitSayisi}).`,
    );

    return res.json({
      basarili: true,
      yazilan,
      kayitSayisi,
      temizlendi: temizle,
      meta: meta
        ? {
            sonTamSenkron: meta.son_tam_senkron ?? null,
            sonArtimSenkron: meta.son_artim_senkron ?? null,
          }
        : null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * Mikro StokListesiV2 — stok kartı listesi (sto_kod, sto_Guid vb.).
 * Gövde: kullaniciKodu, sifre, calismaYili
 * İsteğe bağlı: ilkTarih, sonTarih, index, size, sort, stokKod, tarihTipi, firmaKodu
 * Gövde `ozet: true` ise yanıtta `ozet`: sto_kod, sto_Guid, sto_isim, sto_kisa_ismi, sto_birim1_ad, sto_perakende_vergi, sto_toptan_vergi, sto_standartmaliyet, sto_pasif_fl (Mikro alanlarına göre dolabilir).
 */
app.post("/api/stok-listesi", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const yilHam = body.calismaYili ?? new Date().getFullYear();
    const yil = Number.parseInt(String(yilHam), 10) || new Date().getFullYear();

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }

    const ilkTarih = String(
      body.ilkTarih ?? body.IlkTarih ?? `${yil}-01-01`,
    ).trim();
    const sonTarih = String(
      body.sonTarih ?? body.SonTarih ?? `${yil}-12-31`,
    ).trim();
    /** Mikro StokListesiV2 — Index 0’dan başlar; sonraki sayfa için +1 (tampondaki sıra böyle). */
    const index = Math.max(
      0,
      Number.parseInt(String(body.index ?? body.Index ?? 0), 10) || 0,
    );
    const size = String(body.size ?? body.Size ?? "500");
    const sort = String(body.sort ?? body.Sort ?? "-sto_kod").trim();
    const stokKod = String(body.stokKod ?? body.StokKod ?? "").trim();
    const tarihTipi = Number.parseInt(
      String(body.tarihTipi ?? body.TarihTipi ?? "2"),
      10,
    );
    const firmaKodu =
      String(body.firmaKodu ?? body.FirmaKodu ?? FIRMA_KODU).trim() ||
      FIRMA_KODU;

    const mikro = {
      ApiKey: API_KEY,
      CalismaYili: yil,
      FirmaKodu: firmaKodu,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
    };

    const payload = {
      IlkTarih: ilkTarih,
      Index: index,
      Mikro: mikro,
      Size: size,
      SonTarih: sonTarih,
      Sort: sort,
      StokKod: stokKod,
      TarihTipi: Number.isFinite(tarihTipi) ? tarihTipi : 2,
    };

    const upstream = await fetch(API_STOK_LISTESI_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, */*",
      },
      body: JSON.stringify(payload),
    });

    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    if (!upstream.ok) {
      return res.status(502).json({
        basarili: false,
        hata:
          "Stok listesi isteği başarısız (HTTP). API_STOK_LISTESI_URL veya sunucu adresini kontrol edin.",
        yanit: data,
      });
    }

    if (!mikroSatirBasarili(data)) {
      return res.status(200).json({
        basarili: false,
        hata:
          data?.result?.[0]?.ErrorMessage ||
          "Stok listesi reddedildi veya boş döndü.",
        yanit: data,
      });
    }

    const list = mikroStokListesiSatirlariAyikla(data);
    const hamSatirSayisi = list.length;
    /** @type {Record<string, unknown>[] | undefined} */
    let ozet;
    if (body.ozet === true || body.Ozet === true) {
      ozet = list
        .map((row) => mikroStokListesiSatirOzet(row))
        .filter((o) => String(o.sto_kod ?? "").trim());
    }

    return res.json({
      basarili: true,
      yanit: data,
      hamSatirSayisi,
      ...(ozet != null ? { ozet } : {}),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * sto_kod / barkod canlı ara — yerel tamponda barkod eksik olsa bile Mikro’dan bulur.
 * Gövde: kullaniciKodu, sifre, calismaYili?, kod (veya sto_kod / barkod)
 */
app.post("/api/stok-kod-ara", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy =
      Number.parseInt(String(body.calismaYili ?? new Date().getFullYear()), 10) ||
      new Date().getFullYear();
    const kod = String(
      body.kod ?? body.sto_kod ?? body.barkod ?? body.bar_kodu ?? "",
    ).trim();
    const firmaKodu =
      String(body.firmaKodu ?? body.FirmaKodu ?? FIRMA_KODU).trim() ||
      FIRMA_KODU;

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (body.yalnizIsim === true) {
      const urunAdi = String(body.urunAdi ?? body.sto_isim ?? "").trim();
      if (!urunAdi) {
        return res.status(400).json({
          basarili: false,
          hata: "urunAdi zorunludur.",
        });
      }
      const adaylar = await mikroStokIsimAdaylariBul(
        { kullaniciKodu, sifre, calismaYili: cy, firmaKodu },
        urunAdi,
      );
      return res.json({
        basarili: true,
        bulundu: false,
        adaylar,
      });
    }
    if (!kod) {
      return res.status(400).json({
        basarili: false,
        hata: "kod / sto_kod / barkod zorunludur.",
      });
    }

    const sonuc = await mikroStokKodVeyaBarkodCanliBul(
      { kullaniciKodu, sifre, calismaYili: cy, firmaKodu },
      kod,
    );

    if (!sonuc.ozet) {
      return res.json({
        basarili: true,
        bulundu: false,
        kod,
        ozet: null,
        kaynak: "",
      });
    }

    if (await stokKartDbAktifMi()) {
      void stokKartOzetUpsert(firmaKodu, cy, sonuc.ozet).catch(() => {});
    }

    return res.json({
      basarili: true,
      bulundu: true,
      kod,
      ozet: sonuc.ozet,
      kaynak: sonuc.kaynak,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * SqlVeri başarılı gövdesinden irsaliye satır listesi (grid veya FOR JSON aynı ayrıştırıcı).
 * @param {unknown} data
 */
function irsaliyeSqlYanittanSatirlara(data) {
  let hamOnce = mikroSqlHamSatirlariAyikla(data);
  let hamSatirlar = mikroSqlHamSatirlariSqlResultlariGenislet(hamOnce);
  if (hamSatirlar.length === 0) {
    const derin = mikroSqlDerindenSthSatirlariBul(data);
    if (derin.length) {
      hamOnce = derin;
      hamSatirlar = derin;
    }
  }
  const satirlarHam = hamSatirlar
    .map(irsaliyeSqlSatirKaydiNormalize)
    .filter(Boolean);
  const satirlar = irsaliyeSatirlariGuidTekillestir(
    /** @type {{ sth_Guid: string, sth_satirno?: number, sth_stok_kod?: string }[]} */(
      satirlarHam
    ),
  );
  return { hamOnce, hamSatirlar, satirlarHam, satirlar };
}

/**
 * `/api/irsaliye-satirlari` ile aynı STOK_HAREKETLERI SqlVeri (sth_belge_no veya SERI‑SIRA).
 * Ticari numara (örn. CBC‑102735) ile `sth_belge_no` üzerinden eşleştiğinde dönüşteki ilk satırda
 * gerçek `sth_evrakno_seri/sira` bulunur (`IrsaliyedenFaturaOlusturmaV2` için).
 *
 * @param {{
 *   ApiKey?: string,
 *   CalismaYili: number,
 *   FirmaKodu: string,
 *   KullaniciKodu: string,
 *   Sifre: string,
 * }} mikro
 * @param {{ raw: string, seri: string, sira: number }[]} parsedList
 * @param {{
 *   evrakTipIn?: unknown,
 *   belgeNoEsle?: boolean,
 *   sthFirmano?: unknown,
 *   sthSubeno?: unknown,
 * }} [opt]
 */
async function irsaliyeParsedListStokHareketSqlVeriTwinCalistir(
  mikro,
  parsedList,
  opt = {},
) {
  const tipKaynakRaw =
    opt.evrakTipIn ?? IRSALIYE_SQL_EVRAKTIP_IN_VARSAYILAN;
  const tipStr = String(tipKaynakRaw ?? "").trim();
  const tipDisabled =
    /^none$/i.test(tipStr) || tipStr === "*" || tipStr === "";
  let tipClause = "";
  if (!tipDisabled) {
    const tipIn = sqlTamSayiVirgulListesiGuvenli(tipStr);
    tipClause = tipIn ? ` AND sth_evraktip IN (${tipIn})` : "";
  }

  let firmaClause = "";
  const fn = Number.parseInt(String(opt.sthFirmano ?? "").trim(), 10);
  if (Number.isFinite(fn)) firmaClause = ` AND sth_firmano = ${fn}`;

  let subeClause = "";
  const sn = Number.parseInt(String(opt.sthSubeno ?? "").trim(), 10);
  if (Number.isFinite(sn)) subeClause = ` AND sth_subeno = ${sn}`;

  const belgeKullan =
    typeof opt.belgeNoEsle === "boolean"
      ? opt.belgeNoEsle
      : IRSALIYE_SQL_BELGE_NO_ESLE_VARSAYILAN;

  const evrakParcalari = parsedList.map(({ seri, sira, raw }) => {
    const seriSql = seri.replace(/'/g, "''");
    const fullNoSql = raw.replace(/'/g, "''");
    const evrakPar = `(LOWER(LTRIM(RTRIM(CAST(sth_evrakno_seri AS NVARCHAR(40))))) = LOWER(N'${seriSql}') AND sth_evrakno_sira = ${sira})`;
    const belgePar = `(LOWER(LTRIM(RTRIM(CAST(sth_belge_no AS NVARCHAR(127))))) = LOWER(N'${fullNoSql}'))`;
    return belgeKullan ? `(${evrakPar} OR ${belgePar})` : evrakPar;
  });
  const evrakFiltre =
    evrakParcalari.length === 1
      ? evrakParcalari[0]
      : `(${evrakParcalari.join(" OR ")})`;

  const sqlGovde = [
    "SELECT sth_Guid, sth_satirno, sth_stok_kod, sth_miktar, sth_birimfiyat, sth_tutar, sth_vergi, sth_evraktip, sth_evrakno_seri, sth_evrakno_sira",
    "FROM STOK_HAREKETLERI WITH (NOLOCK)",
    "WHERE sth_iptal = 0",
    `AND ${evrakFiltre}`,
    tipClause,
    firmaClause,
    subeClause,
    "ORDER BY sth_evrakno_seri, sth_evrakno_sira, sth_satirno",
  ].join(" ");

  async function sqlVeriOku(forJson) {
    const sql = forJson ? `${sqlGovde}\nFOR JSON PATH` : sqlGovde;
    const upstream = await fetch(API_SQL_VERI_OKU_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, */*",
      },
      body: JSON.stringify({ Mikro: mikro, SQLSorgu: sql }),
    });
    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    return { ok: upstream.ok, status: upstream.status, data, forJson };
  }

  const [paketGrid, paketJson] = await Promise.all([
    sqlVeriOku(false),
    sqlVeriOku(true),
  ]);

  /** @type {{ hamOnce: unknown[], hamSatirlar: Record<string, unknown>[], satirlarHam: unknown[], satirlar: { sth_Guid: string }[], forJson: boolean, data: unknown } | null} */
  let picked = null;
  let gridSatirSayisi = 0;
  let jsonSatirSayisi = 0;

  for (const paket of [paketGrid, paketJson]) {
    if (!paket.ok || !mikroSatirBasarili(paket.data)) continue;
    const r = irsaliyeSqlYanittanSatirlara(paket.data);
    if (paket.forJson) jsonSatirSayisi = r.satirlar.length;
    else gridSatirSayisi = r.satirlar.length;
    const dahaIyi =
      !picked ||
      r.satirlar.length > picked.satirlar.length ||
      (r.satirlar.length === picked.satirlar.length &&
        r.satirlarHam.length > picked.satirlarHam.length);
    if (dahaIyi) {
      picked = {
        hamOnce: r.hamOnce,
        hamSatirlar: r.hamSatirlar,
        satirlarHam: r.satirlarHam,
        satirlar: r.satirlar,
        forJson: paket.forJson,
        data: paket.data,
      };
    }
  }

  const h0 =
    paketGrid.data?.result?.[0]?.ErrorMessage ||
    paketJson.data?.result?.[0]?.ErrorMessage ||
    "";
  const mikroHataOzeti = String(h0 ?? "").trim();

  return {
    sqlGovde,
    paketGrid,
    paketJson,
    picked,
    gridSatirSayisi,
    jsonSatirSayisi,
    mikroHataOzeti,
  };
}

/**
 * Aynı sth_Guid birden fazla OR koşulunda gelirse tekilleştir (sıra korunur).
 * @param {{ sth_Guid: string, sth_satirno?: number, sth_stok_kod?: string, sth_miktar?: unknown }[]} rows
 */
function irsaliyeSatirlariGuidTekillestir(rows) {
  const seen = new Set();
  /** @type {typeof rows} */
  const out = [];
  for (const row of rows) {
    const g = row?.sth_Guid ? String(row.sth_Guid).trim() : "";
    if (!g || seen.has(g)) continue;
    seen.add(g);
    out.push(row);
  }
  return out;
}

/**
 * `E_IRSALIYE_DETAYLARI` (Tablo 614) — SqlVeriOku ile e-İrsaliye satırları.
 *
 * Gövde: kullaniciKodu, şifre, calismaYili — süzgeç olarak **en az biri**: `eirKayitGuid`,
 * `eirUuid`, ikili `gibSeri`+`gibSira`, `matbuBelgeNo` **veya** `irsaliyeNo`.
 *
 * Opsiyonel: `firmaNo` (`eir_firma_no`), `eirPozisyon` (varsayılan 1 = gelen), `eirTipi`,
 * `top` (1–50, varsayılan 25), `yanitDetaylari: true` → ham Mikro yanitı da döner.
 */
app.post("/api/e-irsaliye-detay-sorgula", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;

    const matbuHam = String(body.matbuBelgeNo ?? body.irsaliyeNo ?? "").trim();
    const eirKayitGuidHam = String(
      body.eirKayitGuid ?? body.eir_Guid ?? "",
    ).trim();
    const uuidHam = String(body.eirUuid ?? body.eir_uuid ?? "").trim();
    const gibSeriHam = String(body.gibSeri ?? body.eir_gib_seri ?? "").trim();
    const gibSiraHam = Number(body.gibSira ?? body.eir_gib_sira ?? NaN);

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }

    /** @type {string[]} */
    const parcalar = [];
    if (eirKayitGuidHam) {
      const g = sqlNvarcharGuvenli(eirKayitGuidHam);
      parcalar.push(
        `(TRY_CONVERT(UNIQUEIDENTIFIER, N'${g}') IS NOT NULL AND eir_Guid = TRY_CONVERT(UNIQUEIDENTIFIER, N'${g}'))`,
      );
    }
    if (uuidHam) {
      const u = sqlNvarcharGuvenli(uuidHam);
      parcalar.push(
        `(LOWER(LTRIM(RTRIM(CAST(eir_uuid AS NVARCHAR(40))))) = LOWER(N'${u}'))`,
      );
    }
    if (gibSeriHam && Number.isFinite(gibSiraHam)) {
      const gs = sqlNvarcharGuvenli(gibSeriHam);
      parcalar.push(
        `(LTRIM(RTRIM(UPPER(CAST(eir_gib_seri AS NVARCHAR(10))))) = UPPER(N'${gs}') AND eir_gib_sira = ${Math.trunc(Number(gibSiraHam))})`,
      );
    }
    if (matbuHam) {
      const esc = sqlNvarcharGuvenli(matbuHam);
      parcalar.push(
        `(LOWER(LTRIM(RTRIM(CAST(eir_matbu_belgeno AS NVARCHAR(127)))))) = LOWER(N'${esc}')
 OR REPLACE(LOWER(LTRIM(RTRIM(CAST(eir_matbu_belgeno AS NVARCHAR(127))))), '-', N'') =
    REPLACE(LOWER(N'${esc}'), '-', N''))`,
      );
    }
    if (parcalar.length === 0) {
      return res.status(400).json({
        basarili: false,
        hata:
          "En az bir filtre gerekli: eirKayitGuid | eirUuid | gibSeri+gibSira | matbuBelgeNo | irsaliyeNo.",
      });
    }

    const firmaNum = Number(body.firmaNo ?? body.FirmaNo ?? NaN);
    const firmaClause = Number.isFinite(firmaNum)
      ? ` AND eir_firma_no = ${Math.trunc(firmaNum)}`
      : "";

    const ezPozF = Number(body.eirPozisyon);
    const pozisyonClause = Number.isFinite(ezPozF)
      ? ` AND eir_pozisyon = ${Math.trunc(ezPozF)}`
      : " AND eir_pozisyon = 1";

    const ezTipF = Number(body.eirTipi ?? body.EIR_TIPI);
    const tipClause = Number.isFinite(ezTipF)
      ? ` AND eir_tipi = ${Math.trunc(ezTipF)}`
      : "";

    const rawTop = Number(body.top ?? body.limit ?? 25);
    const topGuvenli = Number.isFinite(rawTop)
      ? Math.min(50, Math.max(1, Math.trunc(rawTop)))
      : 25;

    const mikroGovde = {
      ApiKey: API_KEY || "",
      CalismaYili: cy,
      FirmaKodu: FIRMA_KODU,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
    };

    const son = await mikroEIrsaliyeDetaySorgusuCalistir(
      {
        mikroGovde,
        firmaClause,
        pozisyonClause,
        tipClause,
        kosulParantezIcinde: `(${parcalar.join(" OR ")})`,
      },
      topGuvenli,
    );

    const apiVeri = son.data;
    const apiOk = mikroSatirBasarili(apiVeri);
    const r0 =
      apiVeri &&
        typeof apiVeri === "object" &&
        Array.isArray(apiVeri.result) &&
        apiVeri.result[0] &&
        typeof apiVeri.result[0] === "object"
        ? /** @type {{ ErrorMessage?: string }} */ (apiVeri.result[0])
        : null;
    const sqlErr = r0 ? String(r0.ErrorMessage ?? "").trim() : "";

    return res.json({
      basarili: apiOk && son.rows.length >= 0,
      sqlHataMesaji: sqlErr || undefined,
      satirSayisi: son.rows.length,
      sqlVeriModu: son.mod ?? null,
      satirlar: son.rows,
      ...(body.yanitDetaylari === true ||
        body.detayHamYanit === true ||
        String(body.hamYanit ?? "").trim() === "1"
        ? { mikroSqlYaniti: apiVeri }
        : {}),
      ...(!apiOk &&
        !(body.yanitDetaylari === true ||
          body.detayHamYanit === true ||
          String(body.hamYanit ?? "").trim() === "1") && {
        hataEk: "Tam yanıt için gövdede yanitDetaylari: true gönderin.",
      }),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err instanceof Error ? err.message : String(err ?? ""),
    });
  }
});

/**
 * `dbo.msp_BaglantiliHareketFoyu` — bağlantılı hareketler (SQLResult1).
 * Gövde: kullaniciKodu, sifre, calismaYili, evrakGuid (veya sth_Guid / baglantiliHareketGuid).
 * Yanıt: `mikroIcEvrak` — Alış/Satış faturası satırından msg_s_0091 (Mikro iç sıra).
 */
app.post("/api/baglantili-hareket-foyu", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;
    const guidHam =
      body.evrakGuid ?? body.sth_Guid ?? body.baglantiliHareketGuid ?? "";

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }

    const mikroGovde = {
      ApiKey: API_KEY || "",
      CalismaYili: cy,
      FirmaKodu: FIRMA_KODU,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
    };

    const sonuc = await mikroBaglantiliHareketFoyuSorgula(mikroGovde, guidHam, {
      firmaNo: body.firmaNo ?? body.FirmaNo,
      evrakTipListe: Array.isArray(body.evrakTipListe)
        ? body.evrakTipListe
        : undefined,
    });

    if (!sonuc.basarili) {
      return res.status(400).json(sonuc);
    }

    const mikroIcEvrak = mikroIcEvrakOzetiOlustur(sonuc.fatura);

    return res.json({
      basarili: true,
      evrakGuid: sonuc.evrakGuid,
      firmaNo: sonuc.firmaNo,
      satirSayisi: sonuc.satirSayisi,
      sqlMod: sonuc.sqlMod,
      fatura: sonuc.fatura,
      mikroIcEvrak,
      not: mikroIcEvrak
        ? `Mikro iç evrak: ${mikroIcEvrak.gosterim} (${mikroIcEvrak.evrakTip}). GİB son 5 rakam ile karıştırılmamalıdır.`
        : sonuc.satirSayisi > 0
          ? "Bağlantılı hareketler döndü ancak hedef fatura tipi satırı bulunamadı (henüz faturalaşmamış olabilir)."
          : "Bağlantılı hareket satırı yok.",
    });
  } catch (err) {
    console.error("[ivmegida][baglantili-hareket-foyu]", err);
    return res.status(500).json({
      basarili: false,
      hata: err instanceof Error ? err.message : String(err),
    });
  }
});

/**
 * Mikro SqlVeriOkuV2 ile irsaliye evrakına bağlı stok hareket satırları (sth_Guid vb.).
 * Gövde: kullaniciKodu, sifre, calismaYili
 * irsaliyeNo ("CBC-99214") **veya** irsaliyeNos: ["CBC-1","CBC-2"] (XML’deki tüm irsaliyeler önerilir).
 * İsteğe bağlı: evrakTipIn — virgülle tip listesi (örn. "1,13"); none / boş / tek `*` = sth_evraktip süzgesi kapalı.
 * `belgeNoEsle: false` → yalnızca `sth_evrakno_seri/sira`; `sth_belge_no` ticari yazımla eşleme kapatılır.
 */
app.post("/api/irsaliye-satirlari", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;

    const irsaliyeNosHam = Array.isArray(body.irsaliyeNos)
      ? body.irsaliyeNos
      : [];
    const tekNo = String(body.irsaliyeNo || "").trim();
    const nos = irsaliyeNosHam.length
      ? irsaliyeNosHam.map((x) => String(x ?? "").trim()).filter(Boolean)
      : tekNo
        ? [tekNo]
        : [];

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }
    if (nos.length === 0) {
      return res.status(400).json({
        basarili: false,
        hata:
          'En az bir irsaliye gerekli: irsaliyeNo veya irsaliyeNos (örn. ["CBC-99214"]).',
      });
    }

    /** @type {{ raw: string, seri: string, sira: number }[]} */
    const parsedList = [];
    for (const raw of nos) {
      const p = irsaliyeSeriSiraParse(raw);
      if (!p) {
        return res.status(400).json({
          basarili: false,
          hata: `İrsaliye numarası SERI-SIRA biçiminde olmalıdır (örn. "CBC-99214"): "${raw}"`,
        });
      }
      parsedList.push({ raw, seri: p.seri, sira: p.sira });
    }

    const mikro = {
      ApiKey: API_KEY || "",
      CalismaYili: cy,
      FirmaKodu: FIRMA_KODU,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
    };

    const {
      sqlGovde,
      paketGrid,
      paketJson,
      picked,
      gridSatirSayisi,
      jsonSatirSayisi,
    } = await irsaliyeParsedListStokHareketSqlVeriTwinCalistir(
      mikro,
      parsedList,
      {
        evrakTipIn: body.evrakTipIn,
        belgeNoEsle: body.belgeNoEsle,
        sthFirmano: body.sthFirmano,
        sthSubeno: body.sthSubeno,
      },
    );

    console.log(
      "[ivmegida][irsaliye-satirlari] sth_Guid SqlVeri isteği",
      JSON.stringify({
        ivmeEndpoint: "POST /api/irsaliye-satirlari",
        mikroSqlVeriUrl: API_SQL_VERI_OKU_URL,
        irsaliyeNos: nos,
        calismaYili: cy,
        kullaniciKodu,
        belgeNoEsle:
          typeof body.belgeNoEsle === "boolean"
            ? body.belgeNoEsle
            : IRSALIYE_SQL_BELGE_NO_ESLE_VARSAYILAN,
        evrakTipIn: body.evrakTipIn ?? IRSALIYE_SQL_EVRAKTIP_IN_VARSAYILAN,
        sqlSorgu: sqlGovde,
      }),
    );

    const tipStr = String(
      body.evrakTipIn ?? IRSALIYE_SQL_EVRAKTIP_IN_VARSAYILAN ?? "",
    ).trim();
    const tipDisabled =
      /^none$/i.test(tipStr) || tipStr === "*" || tipStr === "";

    if (!paketGrid.ok && !paketJson.ok) {
      const data = paketGrid.data ?? paketJson.data;
      return res.status(502).json({
        basarili: false,
        hata:
          "SqlVeriOku isteği başarısız (HTTP). İrsaliye ile aynı Mikro sunucusunda SqlVeriOkuV2 yolu ve kullanıcı SqlVeri yetkisini kontrol edin.",
        yanit: data,
      });
    }

    if (!picked) {
      const msg =
        paketGrid.data?.result?.[0]?.ErrorMessage ||
        paketJson.data?.result?.[0]?.ErrorMessage ||
        "İrsaliye satır sorgusu reddedildi.";
      return res.status(200).json({
        basarili: false,
        hata: msg,
        yanit: paketJson.data ?? paketGrid.data,
      });
    }

    const { hamOnce, hamSatirlar, satirlarHam, satirlar, forJson, data } =
      picked;

    if (hamOnce.length > 0 && hamSatirlar.length === 0) {
      return res.status(200).json({
        basarili: false,
        hata:
          "SqlVeri yanıtında satır kabuğu algılandı ancak içerik çözülemedi (çoğunlukla SQLResult*). IrsaliyeDuzeltV2 için sth_Guid irsaliye hareket satırıdır; sto_Guid stok kartıdır ve yerine kullanılamaz. Sql çıktısında sth_Guid düz kolon veya çözülebilir JSON ile gelmelidir (FOR JSON PATH deneyin).",
        irsaliyeNos: nos,
        irsaliyeNo: nos[0],
        sqlMeta: {
          ayiklananHamSatir: hamOnce.length,
          genisletSonrasi: hamSatirlar.length,
        },
        yanit: data,
      });
    }

    if (hamSatirlar.length > 0 && satirlarHam.length === 0) {
      const keys = Object.keys(hamSatirlar[0] || {});
      return res.status(200).json({
        basarili: false,
        hata:
          `SqlVeri ${hamSatirlar.length} satır döndü ancak buradan GUID çıkarılamadı. Örnek alan adları: ${keys.slice(0, 28).join(", ")}${keys.length > 28 ? " …" : ""}`,
        irsaliyeNos: nos,
        irsaliyeNo: nos[0],
        sqlMeta: { hamSatirSayisi: hamSatirlar.length, ornekAlanAdlari: keys },
        yanit: data,
      });
    }

    /** @type {Record<string, { satir: number, stoklar: string[] }>} */
    const evrakStokOzeti = {};
    for (const row of satirlarHam) {
      const seri = String(row.sth_evrakno_seri ?? "").trim();
      const sira = Number(row.sth_evrakno_sira);
      const stok = String(row.sth_stok_kod ?? "").trim();
      if (!seri || !Number.isFinite(sira) || !stok) continue;
      const key = `${seri}-${sira}`;
      if (!evrakStokOzeti[key]) evrakStokOzeti[key] = { satir: 0, stoklar: [] };
      evrakStokOzeti[key].satir++;
      if (evrakStokOzeti[key].stoklar.length < 40) {
        evrakStokOzeti[key].stoklar.push(stok);
      }
    }

    console.log(
      "[ivmegida][irsaliye-satirlari] Sql sonuç özeti",
      JSON.stringify({
        satirSayisi: satirlar.length,
        evrakStokOzeti,
        ornekGuidler: satirlar.slice(0, 5).map((r) => ({
          sth_Guid: String(r.sth_Guid ?? "").slice(0, 8) + "…",
          sth_stok_kod: r.sth_stok_kod,
          sth_evrakno_seri: r.sth_evrakno_seri,
          sth_evrakno_sira: r.sth_evrakno_sira,
        })),
      }),
    );

    // TUTAR TEŞHİSİ — sth_vergi Mikro'da satır KDV TUTARI'dır (oran değil).
    {
      let sumTutar = 0;
      let sumKdv = 0; // Σ sth_vergi (satır KDV tutarları)
      for (const r of satirlar) {
        const net = Number(r.sth_tutar);
        const satirKdv = Number(r.sth_vergi);
        if (Number.isFinite(net)) sumTutar += net;
        if (Number.isFinite(satirKdv)) sumKdv += satirKdv;
      }
      const haric = Math.round(sumTutar * 100) / 100;
      const kdv = Math.round(sumKdv * 100) / 100;
      console.log(
        "[ivmegida][irsaliye-satirlari][TUTAR TEŞHİS]",
        JSON.stringify(
          {
            satirSayisi: satirlar.length,
            "Σ sth_tutar (KDV hariç)": haric,
            "Σ sth_vergi (KDV tutarı)": kdv,
            "KDV dahil": Math.round((haric + kdv) * 100) / 100,
          },
          null,
          2,
        ),
      );
      console.log(
        `[ivmegida][irsaliye-satirlari][TUTAR TEŞHİS] ${satirlar.length} satırın tamamı:`,
      );
      for (const r of satirlar) {
        console.log(
          `   • #${r.sth_satirno ?? "?"} ${String(r.sth_stok_kod ?? "").padEnd(16)} miktar=${r.sth_miktar ?? "?"} sth_tutar=${r.sth_tutar ?? "?"} sth_vergi(KDV tutarı)=${r.sth_vergi ?? "?"} sth_birimfiyat=${r.sth_birimfiyat ?? "?"}`,
        );
      }
    }

    return res.json({
      basarili: true,
      irsaliyeNos: nos,
      irsaliyeNo: nos[0],
      seri: parsedList[0]?.seri,
      sira: parsedList[0]?.sira,
      satirlar,
      sqlSorgu: sqlGovde,
      sqlOzeti: {
        hamSatirSayisi: hamSatirlar.length,
        satirSayisi: satirlar.length,
        irsaliyeSayisi: nos.length,
        sthEvraktipSuzgeci: tipDisabled ? null : tipStr || null,
        sqlVeriGridSatir: gridSatirSayisi,
        sqlVeriJsonSatir: jsonSatirSayisi,
        sqlVeriSecilenMod: forJson ? "for_json_path" : "grid",
        mikroSqlVeriUrl: API_SQL_VERI_OKU_URL,
        belgeNoEsle:
          typeof body.belgeNoEsle === "boolean"
            ? body.belgeNoEsle
            : IRSALIYE_SQL_BELGE_NO_ESLE_VARSAYILAN,
        evrakStokOzeti,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * Tek bir irsaliye satırı gönderir (istemci faturaları sırayla çağırır).
 *
 * Mod A — IrsaliyeDuzeltV2 (mevcut satır güncelleme): satirGuncelle: { sth_Guid, sth_miktar (zorunlu), …sth_* }
 *   → Mikro gövdesi: evraklar: [{ satirlar: [{ sth_Guid, sth_miktar, … }] }].
 *
 * Mod B — Tam satır şablonu: satir (sth_*), siparisHam, eIrsaliyeDetaylari, zamanSql, matbuTarihSql
 */
app.post("/api/irsaliye-duzelt", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;
    const firmaKoduIrs =
      String(body.firmaKodu ?? body.FirmaKodu ?? FIRMA_KODU).trim() ||
      FIRMA_KODU;
    const sg =
      body.satirGuncelle &&
        typeof body.satirGuncelle === "object" &&
        !Array.isArray(body.satirGuncelle)
        ? body.satirGuncelle
        : null;
    const satirIstemci =
      body.satir && typeof body.satir === "object" ? body.satir : null;

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }

    if (sg) {
      const guid = guidStringTemizleVeDogrula(sg.sth_Guid ?? sg.sth_guid ?? "");
      if (!guid) {
        return res.status(400).json({
          basarili: false,
          hata: "satirGuncelle.sth_Guid zorunludur.",
        });
      }

      /** @param {unknown} v */
      function sthMiktarSayiya(v) {
        if (v === undefined || v === null || v === "") return NaN;
        const n =
          typeof v === "number"
            ? v
            : Number(
              String(v)
                .trim()
                .replace(/\s/g, "")
                .replace(",", "."),
            );
        return Number.isFinite(n) ? n : NaN;
      }

      const STH_NUMERIC = new Set([
        "sth_satirno",
        "sth_miktar",
        "sth_birimfiyat",
        "sth_tutar",
        "sth_vergi",
        "sth_iskonto1",
        "sth_iskonto2",
        "sth_masraf1",
      ]);
      /** @type {Record<string, unknown>} */
      const row = { sth_Guid: guid };
      for (const [k, v] of Object.entries(sg)) {
        if (k === "sth_Guid" || k === "sth_guid") continue;
        if (!k.startsWith("sth_")) continue;
        if (v === undefined || v === null) continue;
        if (STH_NUMERIC.has(k)) {
          const n =
            typeof v === "number"
              ? v
              : Number(String(v).replace(",", "."));
          if (Number.isFinite(n)) row[k] = n;
        } else {
          row[k] = v;
        }
      }

      let miktarSon = NaN;
      for (const c of [
        row.sth_miktar,
        sg.sth_miktar,
        sg.sth_Miktar,
        sg.STH_MIKTAR,
        sg.miktar,
        sg.Miktar,
      ]) {
        const n = sthMiktarSayiya(c);
        if (Number.isFinite(n)) {
          miktarSon = n;
          break;
        }
      }
      if (!Number.isFinite(miktarSon) || miktarSon <= 0) {
        return res.status(400).json({
          basarili: false,
          hata:
            "satirGuncelle.sth_miktar zorunludur; irsaliye satırına yazılacak pozitif miktar (ör. fatura kalem miktarı) gönderin.",
        });
      }
      row.sth_miktar = miktarSon;
      // Mevcut satır düzeltmede alış irsaliyesi alanları zorunlu.
      row.sth_evraktip = envStr("IRSALIYE_STH_EVRAKTIP", "13");
      row.sth_tip = envStr("IRSALIYE_STH_TIP", "0");
      row.sth_normal_iade = envStr("IRSALIYE_STH_NORMAL_IADE", "0");
      row.sth_cins = envStr("IRSALIYE_STH_CINS", "0");

      const mikro = {
        ApiKey: API_KEY || "",
        CalismaYili: cy,
        FirmaKodu: firmaKoduIrs,
        KullaniciKodu: kullaniciKodu,
        Sifre: buildPasswordHash(sifre),
        evraklar: [{ satirlar: [row] }],
      };

      const amac = String(body.amac || "").trim();
      const stokKodGuncelle = Object.prototype.hasOwnProperty.call(
        row,
        "sth_stok_kod",
      );
      if (amac === "tutar-duzeltme" || stokKodGuncelle) {
        console.log(
          `\n[ivmegida][irsaliye-duzelt] → Mikro IrsaliyeDuzeltV2${stokKodGuncelle ? ` (sth_stok_kod=${row.sth_stok_kod})` : ""}:`,
          API_IRSALIYE_DUZELT_URL,
        );
        console.log(
          JSON.stringify(
            {
              Mikro: {
                ...mikro,
                ApiKey: "(gizli)",
                Sifre: "(gizli)",
              },
            },
            null,
            2,
          ),
        );
      }

      const upstream = await fetch(API_IRSALIYE_DUZELT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, */*",
        },
        body: JSON.stringify({ Mikro: mikro }),
      });

      const text = await upstream.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }

      if (amac === "tutar-duzeltme" || stokKodGuncelle) {
        console.log(
          `[ivmegida][irsaliye-duzelt] ← Mikro yanıtı (HTTP ${upstream.status}, başarılı=${mikroSatirBasarili(data)}):`,
        );
        console.log(JSON.stringify(data, null, 2), "\n");
      }

      if (!upstream.ok) {
        return res.status(502).json({
          basarili: false,
          hata: "İrsaliye düzelt isteği başarısız (HTTP).",
          yanit: data,
        });
      }

      if (!mikroSatirBasarili(data)) {
        return res.status(200).json({
          basarili: false,
          hata:
            data?.result?.[0]?.ErrorMessage ||
            "İrsaliye satır güncelleme reddedildi.",
          yanit: data,
        });
      }

      return res.json({ basarili: true, yanit: data });
    }

    if (!satirIstemci) {
      return res.status(400).json({
        basarili: false,
        hata:
          "satir nesnesi veya satirGuncelle (sth_Guid ile) zorunludur.",
      });
    }

    let zamanSql = String(body.zamanSql || "").trim();
    let matbuTarihSql = String(body.matbuTarihSql || "").trim();
    if (!zamanSql || !matbuTarihSql) {
      const iso = String(body.issueDateIso || "").trim().slice(0, 10);
      const ok = /^\d{4}-\d{2}-\d{2}$/.test(iso);
      const gun = ok ? iso : todayYmd();
      if (!zamanSql) zamanSql = `${gun} 12:00:00.000`;
      if (!matbuTarihSql) matbuTarihSql = `${gun} 00:00:00.000`;
    }

    const sablon = irsaliyeVarsayilanSatirSablunu();
    let satir = { ...sablon, ...satirIstemci };
    // Eksik satır eklemede alış irsaliyesi alanları (Kaydet ile aynı).
    satir.sth_evraktip = envStr("IRSALIYE_STH_EVRAKTIP", "13");
    satir.sth_tip = envStr("IRSALIYE_STH_TIP", "0");
    satir.sth_normal_iade = envStr("IRSALIYE_STH_NORMAL_IADE", "0");
    satir.sth_cins = envStr("IRSALIYE_STH_CINS", "0");

    let cariKod = String(satir.sth_cari_kodu ?? "").trim();
    if (!cariKod) {
      const siparisHam = String(body.siparisHam ?? "").trim();
      const mapped = irsaliyeCariKoduSiparisten(siparisHam);
      if (mapped) {
        satir = { ...satir, sth_cari_kodu: mapped };
        cariKod = mapped;
      }
    }

    if (!cariKod) {
      const siparisOzeti = String(body.siparisHam ?? "").trim() || "—";
      return res.status(400).json({
        basarili: false,
        hata:
          `İrsaliye için cari kodu bulunamadı (sipariş referansı: «${siparisOzeti}»). Sunucuda IRSALIYE_PREFIX_CARI_JSON ile önek→cari eşlemesi tanımlayın (örn. {"SBE80":"MikrodakiCariKodu"}), veya IRSALIYE_STH_CARI_KODU / gövde satir.sth_cari_kodu kullanın. Cari kodları POST /api/cari-listesi ile listeleyebilirsiniz.`,
      });
    }

    let eDet = irsaliyeVarsayilanEIrsaliyeDetay(zamanSql, matbuTarihSql);
    const eOv = body.eIrsaliyeDetaylari;
    if (eOv && typeof eOv === "object") {
      eDet = { ...eDet, ...eOv };
    }

    const mikro = {
      ApiKey: API_KEY,
      CalismaYili: cy,
      FirmaKodu: firmaKoduIrs,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
      evraklar: [
        {
          e_irsaliye_detaylari: eDet,
          satirlar: [satir],
        },
      ],
    };

    const upstream = await fetch(API_IRSALIYE_DUZELT_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, */*",
      },
      body: JSON.stringify({ Mikro: mikro }),
    });

    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    if (!upstream.ok) {
      return res.status(502).json({
        basarili: false,
        hata: "İrsaliye düzelt isteği başarısız (HTTP).",
        yanit: data,
      });
    }

    if (!mikroSatirBasarili(data)) {
      return res.status(200).json({
        basarili: false,
        hata: data?.result?.[0]?.ErrorMessage || "İrsaliye düzelt reddedildi.",
        yanit: data,
      });
    }

    return res.json({ basarili: true, yanit: data });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * Mikro’da hiç olmayan irsaliye belgesini oluşturur (IrsaliyeKaydetV2).
 *
 * Gövde:
 * - kullaniciKodu, sifre, calismaYili
 * - irsaliyeNo: XML matbu no (örn. SBE63-1140699) → sth_evrakno_seri/sira
 * - satirlar: [{ sth_stok_kod, sth_miktar, sth_tutar, sth_birimfiyat?, sth_vergi?, sth_tarih? }]
 * - siparisHam / sth_cari_kodu: cari çözümü
 * - issueDateIso: tarih
 *
 * Şartlar: cari zorunlu; giris/cikis depo env veya gövdede zorunlu;
 * eir_eirs_olrk_gonderilsin her zaman 0 (GİB e-irsaliye gönderilmez).
 */
/**
 * Evrak no düzeltme botu için (SALT OKUNUR): faturanın Mikro’daki mevcut evrak seri/sırası ve
 * aday sıraların (örn. 31343, 313430, 3134300) aynı seride dolu olup olmadığı.
 * Gövde: kullaniciKodu, sifre, calismaYili, faturaBelgeNo, seri, adaylar[].
 */
app.post("/api/fatura-evrak-durumu", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const belge = String(body.faturaBelgeNo || "").trim().toUpperCase();
    const seri = String(body.seri || "").trim().toUpperCase();
    const adaylar = (Array.isArray(body.adaylar) ? body.adaylar : [])
      .map((x) => Number(x))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 5);
    if (!kullaniciKodu || !/^[A-Z0-9]{5,30}$/.test(belge) || !/^[A-Z]{1,5}$/.test(seri) || !adaylar.length) {
      return res.status(400).json({ basarili: false, hata: "kullaniciKodu, faturaBelgeNo, seri ve adaylar zorunlu/geçersiz." });
    }
    const mikroGovde = {
      ApiKey: API_KEY || "",
      CalismaYili: Number.parseInt(String(body.calismaYili), 10) || 2026,
      FirmaKodu: FIRMA_KODU,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(body.sifre ?? ""),
    };
    const oku = async (sql) => {
      const { paketGrid, paketJson } = await mikroSqlVeriOkuTwin(mikroGovde, sql);
      if (!paketGrid.ok && !paketJson.ok) throw new Error("SqlVeri HTTP hatası");
      // FOR JSON kabuğu ({ "JSON_F52E…": "[…]" }) çözülmeden gelebiliyor; burada açılır.
      return mikroSqlVeriTwinEnIyiSatirlar(paketGrid, paketJson).rows.flatMap((r) => {
        const k = Object.keys(r || {});
        if (k.length === 1 && /^JSON_/i.test(k[0]) && typeof r[k[0]] === "string") {
          try {
            const ic = JSON.parse(r[k[0]]);
            return Array.isArray(ic) ? ic : [];
          } catch {
            return [];
          }
        }
        return [r];
      });
    };
    const fatSatir = await oku(
      "SELECT cha_evrak_tip AS evrak_tip, CAST(cha_evrakno_seri AS NVARCHAR(20)) AS seri, cha_evrakno_sira AS sira " +
        `FROM CARI_HESAP_HAREKETLERI WITH (NOLOCK) WHERE cha_belge_no = N'${belge}'`,
    );
    /** @type {Map<string, { evrakTip: number, seri: string, sira: number }>} */
    const evraklar = new Map();
    for (const r of fatSatir) {
      const e = { evrakTip: Number(r.evrak_tip), seri: String(r.seri ?? "").trim().toUpperCase(), sira: Number(r.sira) };
      if (Number.isFinite(e.evrakTip) && e.seri && Number.isFinite(e.sira)) evraklar.set(`${e.evrakTip}|${e.seri}|${e.sira}`, e);
    }
    if (evraklar.size !== 1) {
      return res.json({
        basarili: false,
        hata: evraklar.size === 0
          ? `Mikro’da belge no «${belge}» ile fatura bulunamadı.`
          : `Belge no «${belge}» ile ${evraklar.size} farklı evrak bulundu; belirsiz.`,
        evraklar: [...evraklar.values()],
      });
    }
    const mevcut = [...evraklar.values()][0];
    const dolu = await oku(
      "SELECT DISTINCT cha_evrakno_sira AS sira, CAST(cha_belge_no AS NVARCHAR(50)) AS belge " +
        `FROM CARI_HESAP_HAREKETLERI WITH (NOLOCK) WHERE cha_evrak_tip = ${Math.trunc(mevcut.evrakTip)} ` +
        `AND cha_evrakno_seri = N'${seri}' AND cha_evrakno_sira IN (${adaylar.join(",")})`,
    );
    return res.json({
      basarili: true,
      mevcut,
      dolu: dolu.map((r) => ({ sira: Number(r.sira), belge: String(r.belge ?? "").trim() })),
    });
  } catch (err) {
    console.error("[ivmegida][fatura-evrak-durumu]", err);
    return res.status(500).json({ basarili: false, hata: err instanceof Error ? err.message : String(err ?? "") });
  }
});

/**
 * İrsaliyesiz faturadan otomatik irsaliye için seri ve sıradaki boş sıra (SALT OKUNUR).
 * Seri: .env IRSALIYESIZ_OTOMATIK_SERI (varsayılan "OTO"); sıra = MAX(sth_evrakno_sira) + 1.
 * Gövde: kullaniciKodu, sifre, calismaYili.
 */
app.post("/api/irsaliye-sonraki-sira", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    if (!kullaniciKodu) {
      return res.status(400).json({ basarili: false, hata: "Kullanıcı kodu zorunludur." });
    }
    const seri = String(process.env.IRSALIYESIZ_OTOMATIK_SERI || "OTO").trim().toUpperCase();
    if (!/^[A-Z0-9]{1,20}$/.test(seri)) {
      return res.status(500).json({ basarili: false, hata: `Geçersiz otomatik irsaliye serisi: «${seri}».` });
    }
    const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;
    const mikroGovde = {
      ApiKey: API_KEY || "",
      CalismaYili: cy,
      FirmaKodu: FIRMA_KODU,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(body.sifre ?? ""),
    };
    const sql =
      `SELECT ISNULL(MAX(sth_evrakno_sira), 0) AS son_sira, COUNT(*) AS satir_sayisi ` +
      `FROM STOK_HAREKETLERI WITH (NOLOCK) WHERE sth_evrakno_seri = N'${seri}'`;
    const { paketGrid, paketJson } = await mikroSqlVeriOkuTwin(mikroGovde, sql);
    const { rows } = mikroSqlVeriTwinEnIyiSatirlar(paketGrid, paketJson);
    const r0 = rows[0] || {};
    const sonHam = r0.son_sira ?? r0.SON_SIRA ?? Object.values(r0)[0];
    const son = Number(sonHam);
    if (!Number.isFinite(son) || son < 0) {
      return res.status(502).json({ basarili: false, hata: "Mikro’dan son irsaliye sırası okunamadı (SqlVeri)." });
    }
    const sira = Math.trunc(son) + 1;
    return res.json({ basarili: true, seri, sira, irsaliyeNo: `${seri}-${sira}` });
  } catch (err) {
    console.error("[ivmegida][irsaliye-sonraki-sira]", err);
    return res.status(500).json({ basarili: false, hata: err instanceof Error ? err.message : String(err ?? "") });
  }
});

app.post("/api/irsaliye-kaydet", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;
    const firmaKoduIrs =
      String(body.firmaKodu ?? body.FirmaKodu ?? FIRMA_KODU).trim() ||
      FIRMA_KODU;

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }

    const irsaliyeNo = String(
      body.irsaliyeNo ?? body.matbuIrsaliyeNo ?? "",
    ).trim();
    const parsed = irsaliyeSeriSiraParse(irsaliyeNo);
    if (!parsed) {
      return res.status(400).json({
        basarili: false,
        hata:
          "irsaliyeNo zorunludur ve SERI-SIRA biçiminde olmalıdır (örn. SBE63-1140699).",
      });
    }

    const satirlarHam = Array.isArray(body.satirlar) ? body.satirlar : [];
    if (satirlarHam.length === 0) {
      return res.status(400).json({
        basarili: false,
        hata: "satirlar dizisi zorunludur (en az 1 kalem).",
      });
    }

    const siparisHam = String(body.siparisHam ?? "").trim();
    let cariKod = String(
      body.sth_cari_kodu ?? body.cariKodu ?? "",
    ).trim();
    if (!cariKod) cariKod = irsaliyeCariKoduSiparisten(siparisHam);
    if (!cariKod) cariKod = irsaliyeCariKoduSiparisten(irsaliyeNo);
    if (!cariKod) cariKod = envStr("IRSALIYE_STH_CARI_KODU", "");
    if (!cariKod) {
      return res.status(400).json({
        basarili: false,
        hata:
          `İrsaliyeKaydet için cari kodu yok (sipariş/irsaliye: «${siparisHam || irsaliyeNo || "—"}»). ` +
          `IRSALIYE_PREFIX_CARI_JSON, IRSALIYE_STH_CARI_KODU veya gövde sth_cari_kodu tanımlayın.`,
      });
    }

    const girisDepo =
      body.sth_giris_depo_no != null &&
      Number.isFinite(Number(body.sth_giris_depo_no))
        ? Math.trunc(Number(body.sth_giris_depo_no))
        : (envIntOrNull("IRSALIYE_STH_GIRIS_DEPO_NO") ??
          envInt("IRSALIYE_STH_GIRIS_DEPO_NO", 1));
    const cikisDepo =
      body.sth_cikis_depo_no != null &&
      Number.isFinite(Number(body.sth_cikis_depo_no))
        ? Math.trunc(Number(body.sth_cikis_depo_no))
        : (envIntOrNull("IRSALIYE_STH_CIKIS_DEPO_NO") ??
          envInt("IRSALIYE_STH_CIKIS_DEPO_NO", 1));
    if (
      envIntOrNull("IRSALIYE_STH_GIRIS_DEPO_NO") == null &&
      (body.sth_giris_depo_no == null ||
        !Number.isFinite(Number(body.sth_giris_depo_no)))
    ) {
      console.warn(
        "[ivmegida][irsaliye-kaydet] IRSALIYE_STH_GIRIS_DEPO_NO tanımlı değil — varsayılan 1 kullanılıyor.",
      );
    }

    let zamanSql = String(body.zamanSql || "").trim();
    let matbuTarihSql = String(body.matbuTarihSql || "").trim();
    if (!zamanSql || !matbuTarihSql) {
      const iso = String(body.issueDateIso || "").trim().slice(0, 10);
      const ok = /^\d{4}-\d{2}-\d{2}$/.test(iso);
      const gun = ok ? iso : todayYmd();
      if (!zamanSql) zamanSql = `${gun} 12:00:00.000`;
      if (!matbuTarihSql) matbuTarihSql = `${gun} 00:00:00.000`;
    }

    const tarihTr = (() => {
      const iso = String(body.issueDateIso || "").trim().slice(0, 10);
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
      if (m) return `${m[3]}.${m[2]}.${m[1]}`;
      return "";
    })();

    const sablon = irsaliyeVarsayilanSatirSablunu();
    /** @type {Record<string, unknown>[]} */
    const satirlar = [];
    for (let i = 0; i < satirlarHam.length; i++) {
      const ham = satirlarHam[i];
      if (!ham || typeof ham !== "object" || Array.isArray(ham)) {
        return res.status(400).json({
          basarili: false,
          hata: `satirlar[${i}] geçersiz nesne.`,
        });
      }
      const stok = String(
        ham.sth_stok_kod ?? ham.stokKodu ?? "",
      ).trim();
      const miktar = Number(
        String(ham.sth_miktar ?? ham.miktar ?? "")
          .replace(",", ".")
          .trim(),
      );
      const tutar = Number(
        String(ham.sth_tutar ?? ham.tutar ?? "")
          .replace(",", ".")
          .trim(),
      );
      if (!stok) {
        return res.status(400).json({
          basarili: false,
          hata: `satirlar[${i}].sth_stok_kod zorunludur.`,
        });
      }
      if (!Number.isFinite(miktar) || miktar <= 0) {
        return res.status(400).json({
          basarili: false,
          hata: `satirlar[${i}].sth_miktar pozitif olmalıdır.`,
        });
      }
      if (!Number.isFinite(tutar) || tutar < 0) {
        return res.status(400).json({
          basarili: false,
          hata: `satirlar[${i}].sth_tutar geçerli olmalıdır.`,
        });
      }

      /** @type {Record<string, unknown>} */
      const satir = {
        ...sablon,
        sth_cari_kodu: cariKod,
        sth_evrakno_seri: parsed.seri,
        sth_evrakno_sira: parsed.sira,
        sth_giris_depo_no: girisDepo,
        sth_cikis_depo_no: cikisDepo,
        sth_satirno: i,
        sth_stok_kod: stok,
        sth_miktar: miktar,
        sth_tutar: tutar,
        // IrsaliyeDuzeltV2 ile aynı; istemci onayı gövdeyle ezebilir
        sth_evraktip: String(body.sth_evraktip ?? envStr("IRSALIYE_STH_EVRAKTIP", "13")),
        sth_tip: String(body.sth_tip ?? envStr("IRSALIYE_STH_TIP", "0")),
        sth_normal_iade: String(body.sth_normal_iade ?? envStr("IRSALIYE_STH_NORMAL_IADE", "0")),
        sth_cins: String(body.sth_cins ?? envStr("IRSALIYE_STH_CINS", "0")),
        renk_beden: [],
        seriler: "",
        user_tablo: [],
      };

      const bf = Number(
        String(ham.sth_birimfiyat ?? ham.birimFiyat ?? "")
          .replace(",", ".")
          .trim(),
      );
      if (Number.isFinite(bf) && bf > 0) satir.sth_birimfiyat = bf;

      const vergi = Number(
        String(ham.sth_vergi ?? ham.vergi ?? "")
          .replace(",", ".")
          .trim(),
      );
      if (Number.isFinite(vergi) && vergi >= 0) satir.sth_vergi = vergi;

      const vergiPntr = Number(ham.sth_vergi_pntr ?? ham.vergiPntr);
      if (Number.isFinite(vergiPntr) && vergiPntr > 0) {
        satir.sth_vergi_pntr = Math.trunc(vergiPntr);
      }

      const tarihSatir = String(ham.sth_tarih ?? "").trim();
      if (tarihSatir) satir.sth_tarih = tarihSatir;
      else if (tarihTr) satir.sth_tarih = tarihTr;

      satirlar.push(satir);
    }

    let eDet = irsaliyeVarsayilanEIrsaliyeDetay(zamanSql, matbuTarihSql);
    eDet = {
      ...eDet,
      eir_eirs_olrk_gonderilsin: 0,
      eir_matbu_belgeno: irsaliyeNo,
      eir_matbu_tarih: matbuTarihSql,
    };
    const eOv = body.eIrsaliyeDetaylari;
    if (eOv && typeof eOv === "object" && !Array.isArray(eOv)) {
      eDet = { ...eDet, ...eOv, eir_eirs_olrk_gonderilsin: 0 };
    }

    const mikro = {
      ApiKey: API_KEY,
      CalismaYili: cy,
      FirmaKodu: firmaKoduIrs,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
      SubeNo: Number.parseInt(String(body.subeNo ?? body.SubeNo ?? 0), 10) || 0,
      evraklar: [
        {
          e_irsaliye_detaylari: eDet,
          satirlar,
        },
      ],
    };

    console.log(
      `[ivmegida][irsaliye-kaydet] → Mikro IrsaliyeKaydetV2 ${API_IRSALIYE_KAYDET_URL} — ${parsed.seri}-${parsed.sira}, ${satirlar.length} satır, cari=${cariKod}, depo G/Ç=${girisDepo}/${cikisDepo}`,
    );

    const upstream = await fetch(API_IRSALIYE_KAYDET_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, */*",
      },
      body: JSON.stringify({ Mikro: mikro }),
    });

    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    if (!upstream.ok) {
      return res.status(502).json({
        basarili: false,
        hata: "İrsaliyeKaydet isteği başarısız (HTTP).",
        yanit: data,
      });
    }

    if (!mikroSatirBasarili(data)) {
      return res.status(200).json({
        basarili: false,
        hata:
          data?.result?.[0]?.ErrorMessage || "İrsaliyeKaydet reddedildi.",
        yanit: data,
        irsaliyeNo,
        seri: parsed.seri,
        sira: parsed.sira,
      });
    }

    return res.json({
      basarili: true,
      yanit: data,
      irsaliyeNo,
      seri: parsed.seri,
      sira: parsed.sira,
      satirAdet: satirlar.length,
      cariKodu: cariKod,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * sto_anagrup_kod için izin verilen kurumsal etiketler (01–18, 90–93) ve ürün adından küme tahmini.
 * @type {{ kod: number, kodEtiket: string, aciklama: string }[]}
 */
const STOK_CINS_SECENEKLERI = [
  { kod: 1, kodEtiket: "01", aciklama: "Peynir" },
  { kod: 2, kodEtiket: "02", aciklama: "Yoğurt, ayran, süt" },
  { kod: 3, kodEtiket: "03", aciklama: "Tereyağı, krema, kaymak" },
  { kod: 4, kodEtiket: "04", aciklama: "Zeytin" },
  { kod: 5, kodEtiket: "05", aciklama: "Turşu" },
  { kod: 6, kodEtiket: "06", aciklama: "Et ürünleri" },
  { kod: 7, kodEtiket: "07", aciklama: "Konserve" },
  { kod: 8, kodEtiket: "08", aciklama: "Tatlı" },
  { kod: 9, kodEtiket: "09", aciklama: "Unlu mamuller" },
  { kod: 10, kodEtiket: "10", aciklama: "Kuru gıda" },
  { kod: 11, kodEtiket: "11", aciklama: "Yağ" },
  { kod: 12, kodEtiket: "12", aciklama: "Yumurta" },
  { kod: 13, kodEtiket: "13", aciklama: "İçecek" },
  { kod: 14, kodEtiket: "14", aciklama: "Dondurma" },
  { kod: 15, kodEtiket: "15", aciklama: "Kozmetik" },
  { kod: 16, kodEtiket: "16", aciklama: "Hediyelik eşya" },
  { kod: 17, kodEtiket: "17", aciklama: "Gemlik special ürünler" },
  { kod: 18, kodEtiket: "18", aciklama: "Çikolata, bisküvi" },
  { kod: 90, kodEtiket: "90", aciklama: "Fabrika" },
  { kod: 91, kodEtiket: "91", aciklama: "Hizmet" },
  { kod: 92, kodEtiket: "92", aciklama: "Ambalaj" },
  { kod: 93, kodEtiket: "93", aciklama: "Temizlik malzemeleri" },
];

/** @returns {string[]} */
function stokAnagrupKoduWhitelist() {
  return STOK_CINS_SECENEKLERI.map((x) => x.kodEtiket);
}

/** @param {unknown} etiket */
function stokAnagrupKoduGecerliMi(etiket) {
  const t = String(etiket ?? "").trim();
  return STOK_CINS_SECENEKLERI.some((x) => x.kodEtiket === t);
}

/** UBL gövdesi vb. gevşek girdiyi kurumsal etikete yaklaştırır. */
function stokAnagrupEtiketiniNormalizeEt(ham) {
  const raw = String(ham ?? "").trim();
  if (!raw) return "";
  if (stokAnagrupKoduGecerliMi(raw)) return raw;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return "";
  if (n >= 1 && n <= 18) return String(n).padStart(2, "0");
  if (n >= 90 && n <= 93) return String(n);
  return "";
}

/**
 * sto_isim’den küme kodu tahmini → sto_anagrup_kod için kodEtiket ("01", …).
 * @returns {string | null}
 */
function stokAnagrupEtiketiKuraldan(stoIsim) {
  const n = stokCinsVeDovizIsimden(stoIsim);
  if (n == null) return null;
  const hit = STOK_CINS_SECENEKLERI.find((x) => x.kod === n);
  return hit ? hit.kodEtiket : null;
}

/** Mikro sto_birim1_ad — «Kayıt seçimi» birim İSMİ listesi (AI + StokKaydet doğrulaması). */
const STOK_BIRIM1_AD_IZINLI = new Set([
  "ADET",
  "AY",
  "CM",
  "CM2",
  "CM3",
  "ÇUVAL",
  "DAKİKA",
  "DM",
  "DM2",
  "DM3",
  "DÖNÜM",
  "FİLE",
  "GRAM",
  "GÜN",
  "HAFTA",
  "KAMYON",
  "KİLOGRAM",
  "KM",
  "KOLİ",
  "KONTEYNIR",
  "LİTRE",
  "M2",
  "M3",
  "MİLİGRAM",
  "MM",
  "MM2",
  "MM3",
  "MT",
  "PAKET",
  "PALET",
  "POŞET",
  "SAAT",
  "SANDIK",
  "SANİYE",
  "TON",
  "YIL",
]);

/**
 * Normalize edilmiş birimi eşanlamlılardan izinli listeye indirger.
 * @param {string} norm boşluksuz, büyük harf
 * @returns {string}
 */
function stokBirim1AdIzinliyeIndir(norm) {
  const s = String(norm ?? "").trim();
  if (!s) return "";
  if (STOK_BIRIM1_AD_IZINLI.has(s)) return s;

  /** @type {Record<string, string>} */
  const kanon = {
    KG: "KİLOGRAM",
    KGM: "KİLOGRAM",
    KILOGRAM: "KİLOGRAM",
    KİLOGRAM: "KİLOGRAM",
    KLG: "KİLOGRAM",
    GR: "GRAM",
    GRM: "GRAM",
    G: "GRAM",
    GRAM: "GRAM",
    MG: "MİLİGRAM",
    MİLİGRAM: "MİLİGRAM",
    MILIGRAM: "MİLİGRAM",
    LT: "LİTRE",
    LTR: "LİTRE",
    L: "LİTRE",
    LITRE: "LİTRE",
    LİTRE: "LİTRE",
    PK: "PAKET",
    PKT: "PAKET",
    PAKETİ: "PAKET",
    PCKET: "PAKET",
    KOLI: "KOLİ",
    KOLİ: "KOLİ",
    COLI: "KOLİ",
    COLİ: "KOLİ",
    PCS: "ADET",
    PIECE: "ADET",
    PIECES: "ADET",
    ADEDI: "ADET",
    AD: "ADET",
  };
  const t = kanon[s];
  if (t && STOK_BIRIM1_AD_IZINLI.has(t)) return t;
  return "";
}

/** İzinli birim listesi (istemci / uyarı mesajında kullanılmak için). */
function stokBirim1AdIzinliListeMetni() {
  return [...STOK_BIRIM1_AD_IZINLI].sort().join(", ");
}

/**
 * UBL fatura satırı birim kodunu (InvoicedQuantity@unitCode) izinli stok birimine
 * deterministik olarak eşler. Bu, satış biriminin EN güvenilir kaynağıdır ve
 * irsaliye/fatura miktar eşleştirmesiyle tutarlı kalmalıdır; AI tahmininden önceliklidir.
 * Eşlenemezse "" döner (AI önerisine düşülür).
 * Not: Ürün adındaki ambalaj gramajı (örn. «500GR») birim DEĞİLDİR; burada yalnızca
 * faturanın gerçek birim kodu dikkate alınır.
 * @param {unknown} ham
 * @returns {string}
 */
function ublBirimKoduIzinliBirimeMap(ham) {
  const s = String(ham ?? "")
    .normalize("NFKC")
    .trim()
    .toLocaleUpperCase("tr-TR");
  if (!s) return "";
  /** @type {Record<string, string>} */
  const map = {
    // Adet / piece (UN/ECE + serbest metin) — paketli ürünler buraya düşer
    C62: "ADET",
    NIU: "ADET",
    PCE: "ADET",
    EA: "ADET",
    H87: "ADET",
    ADET: "ADET",
    AD: "ADET",
    PIECE: "ADET",
    PIECES: "ADET",
    PCS: "ADET",
    // Ağırlık / hacim
    KGM: "KİLOGRAM",
    KG: "KİLOGRAM",
    KILOGRAM: "KİLOGRAM",
    KİLOGRAM: "KİLOGRAM",
    GRM: "GRAM",
    GR: "GRAM",
    GRAM: "GRAM",
    LTR: "LİTRE",
    LT: "LİTRE",
    LİTRE: "LİTRE",
    LITRE: "LİTRE",
  };
  const t = map[s];
  return t && STOK_BIRIM1_AD_IZINLI.has(t) ? t : "";
}

/** @param {unknown} ham */
function mikroStoBirim1AdNormalizeEt(ham) {
  const s =
    String(ham ?? "")
      .normalize("NFKC")
      .trim()
      .toLocaleUpperCase("tr-TR")
      .replace(/\s+/g, "") ?? "";
  if (!s) return "";
  return s.length > 22 ? s.slice(0, 22) : s;
}

/**
 * sto_isim’den küme (sto_anagrup_kod kodEtiketi) tahmini için sayı çıkarımı kullanılan kurallar.
 * Eşleşme yoksa null döner (.env ile sayı döndürme açılabilir).
 */
function stokCinsVeDovizIsimden(stoIsim) {
  const varsayilan = envInt("STOK_KAYDET_STO_CINS_VARSAYILAN", 10);
  const t = String(stoIsim ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase("tr-TR");

  /** @param {string[]} anahtarlar */
  const ic = (anahtarlar) =>
    anahtarlar.some((a) => {
      const x = String(a ?? "")
        .normalize("NFKC")
        .toLocaleLowerCase("tr-TR");
      return x.length > 0 && t.includes(x);
    });

  // 93 temizlik malzemeleri
  if (
    ic([
      "temizlik",
      "deterjan",
      "bulaşık deterjan",
      "bulasik deterjan",
      "çamaşır suyu",
      "camasir suyu",
      "yumuşatıcı",
      "yumusatici",
      "sıvı sabun",
      "sivi sabun",
      "temizlik malzemesi",
    ])
  )
    return 93;

  // 92 ambalaj
  if (
    ic([
      "ambalaj",
      "palet",
      "strafor",
      "streç",
      "strec",
      "koli bandı",
      "koli bandi",
      "torba",
      "poşet",
      "poset",
      "shrink",
      "stretch film",
    ])
  )
    return 92;

  // 91 hizmet
  if (
    ic([
      "hizmet",
      "servis ücret",
      "servis ucret",
      "nakliye ücret",
      "nakliye ucret",
      "komisyon",
    ])
  )
    return 91;

  // 90 fabrika
  if (
    ic([
      "fabrika",
      "yedek parça",
      "yedek parca",
      "makine",
      "yedek malzeme",
    ])
  )
    return 90;

  // 18 çikolata bisküvi
  if (
    ic([
      "çikolata",
      "cikolata",
      "bisküvi",
      "biskuvi",
      "gofret",
      "kraker",
      "gevrek",
      "bar ",
      "granola bar",
    ])
  )
    return 18;

  // 17 gemlik special ürünler
  if (ic(["gemlik"])) return 17;

  // 16 hediyelik eşya
  if (ic(["hediyelik", "hediye paket"])) return 16;

  // 15 kozmetik (mutfak kreması ile karışmasın — «yüz / saç» vb.)
  if (
    ic([
      "kozmetik",
      "parfüm",
      "parfum",
      "ruj",
      "oje",
      "losyon",
      "şampuan",
      "sampuan",
      "diş macunu",
      "dis macunu",
      "kolonya",
      "roll-on",
      "deodorant",
    ])
  )
    return 15;

  // 14 dondurma
  if (ic(["dondurma"])) return 14;

  // 13 içecek
  if (
    ic([
      "içecek",
      "icecek",
      "meşrubat",
      "mesrubat",
      "gazoz",
      "kola",
      "sprite",
      "fanta",
      "maden suyu",
      "energy drink",
      "smoothie",
      "şurup içecek",
      "surup icecek",
      "çay içecek",
      "soğuk çay",
      "soguk cay",
      "meyve suyu",
      "fruit juice",
      "litrelik içecek",
    ])
  )
    return 13;

  // 12 yumurta
  if (ic(["yumurta"])) return 12;

  // 11 yağ (sıvı/bitki — zeytinyağı dahil; tereyağı aşağıda 03)
  if (
    ic([
      "zeytinyağı",
      "zeytinyagi",
      "ayçiçek yağı",
      "aycicek yagi",
      "sıvı yağ",
      "sivi yag",
      "kanola",
      "mısır özü yağı",
      "misir ozu yagi",
      "rape yağı",
      "rape yagi",
      "bitkisel yağ",
      "bitkisel yag",
      "hidrolik yağ",
      "motor yağı",
      "motor yagi",
    ])
  )
    return 11;

  // 10 kuru gıda
  if (
    ic([
      "makarna",
      "pirinç",
      "pirinc",
      "bulgur",
      "mercimek",
      "nohut",
      "fasulye",
      "bakliyat",
      "bakliyatt",
      "irmik",
      "nişasta",
      "nisasta",
      "şeker ",
      "seker ",
      "toz şeker",
      "kahve ",
      "çay ",
      "cay ",
      "kuruyemiş",
      "kuruyemis",
      "fındık ",
      "findik ",
      "fıstık ",
      "karışık kuruyemiş",
      "kuruyemiş karışım",
      "kuruyemis karisim",
      "baharat",
      "tuz ",
      "kabartma tozu",
      "kabarma",
      "süt tozu",
      "sut tozu",
      "yoğurt tozu",
      "yogurt tozu",
    ])
  )
    return 10;

  // 09 unlu mamuller
  if (
    ic([
      "ekmek",
      "börek",
      "borek",
      "poğaça",
      "pogaca",
      "simit",
      "katmer",
      "gözleme",
      "gozleme",
      "mantı",
      "manti",
      "milföy",
      "milfoy",
      "mayalı hamur",
      "mayali hamur",
    ])
  )
    return 9;

  // 08 tatlı
  if (
    ic([
      "tatlı",
      "tatli",
      "baklava",
      "kadayıf",
      "kadayif",
      "helva",
      "halva",
      "lokum",
      "revani",
      "künefe",
      "kunefe",
      "şekerleme",
      "sekerleme",
    ])
  )
    return 8;

  // 07 konserve
  if (
    ic([
      "konserve",
      "salça",
      "salca",
      "konserve domates",
      "bezelye konservesi",
      "fasulye konservesi",
      "mısır konservesi",
      "misir konservesi",
    ])
  )
    return 7;

  // 06 et ürünleri
  if (
    ic([
      "sucuk",
      "salam",
      "sosis",
      "pastırma",
      "pastirma",
      "köfte",
      "kofte",
      "kuşbaşı",
      "kusbasi",
      "dana ",
      "kuzu ",
      "tavuk ",
      "et şiş",
      "et sis",
      "şiş köfte",
      "sis kofte",
      "şarküteri",
      "sarkuteri",
      "ızgara et",
      "izgara et",
      "fileto et",
      "hamburger köfte",
      "doner et",
      "döner et",
      "köfte ekmeği",
      "kofte ekmegi",
    ])
  )
    return 6;

  // 05 turşu
  if (ic(["turşu", "tursu", "turşusu"])) return 5;

  // 04 zeytin (yağ olarak işlenmiş olanlar yukarıda 11’e gitti)
  if (ic(["zeytin"])) return 4;

  // 03 tereyağı, krema, kaymak
  if (
    ic([
      "tereyağı",
      "tereyagi",
      "margarin",
      "krema",
      "kaymak",
      "şanti",
      "santi",
      "çırpılmış krema",
      "cirpilmis krema",
      "kaymaklı",
      "kaymakli",
      "yoğurt kreması",
      "yogurt kremasi",
      "laktozsuz krema",
    ])
  )
    return 3;

  // 02 Yoğurt, ayran, süt (toz/kuru varyantları yukarıda 10’da yakalanır)
  const sutTozuMu =
    /\bsüt\s*tozu\b/u.test(t) ||
    /\bsut\s*tozu\b/u.test(t) ||
    /\bsüt\s*toz\b/u.test(t);
  const sutSiviMu =
    /\bsüt\b/u.test(t) ||
    /\bsut\b/u.test(t);
  if (
    ic([
      "yoğurt",
      "yogurt",
      "ayran",
      "kefir",
      "probiyotik içecek",
      "probiyotik icecek",
      "laktozsuz süt",
      "laktozsuz sut",
      "pastörize süt",
      "pastorize sut",
      "uht süt",
      "uht sut",
      "steril süt",
      "steril sut",
      "litrelik süt",
      "litrelik sut",
      "çocuk sütü",
      "cocuk sutu",
      "içim süt",
      "icim sut",
      "günlük süt",
      "gunluk sut",
    ]) ||
    (sutSiviMu && !sutTozuMu)
  )
    return 2;

  // 01 Peynir
  if (
    ic([
      "peynir",
      "lor ",
      "lor.",
      "lor peynir",
      "çökelek",
      "cokelek",
      "kaşar",
      "kasar",
      "beyaz peynir",
      "tulum ",
      "çeçil",
      "cecil",
      "örnek peynir",
      "teleme",
      "ricotta",
      "mozzarella",
      "labne",
      "labneh",
      "mascarpone",
    ])
  )
    return 1;

  if (envBool("STOK_KAYDET_OTOMATIK_CINS_ESLESMEZSE_VARSAYILAN", false)) {
    return varsayilan;
  }
  return null;
}

/**
 * IG25 hesap planı — 153.01 altı KDV yaprakları (Mikro Jump Hesap Tanıtım ile uyumlu).
 * KDV % → 153.01.xxx son segment (#HVO# yerine).
 * Not: 153.01.000 üretilmez (üst/ara hesap; Mikro 153 hatası verir).
 */
const MIKRO_TICARI_MAL_KDV_YAPRAK = Object.freeze({
  1: "153.01.001",
  2: "153.01.002",
  8: "153.01.008",
  10: "153.01.010",
  18: "153.01.018",
  20: "153.01.020",
});

/** Mikro sto_perakende_vergi = vergi tablosu sıra no (pointer); KDV % değildir. */
const MIKRO_VERGI_PNTR_KDV_VARSAYILAN = Object.freeze({
  0: 1,
  1: 1,
  2: 10,
  3: 18,
  4: 20,
});

/** KDV % → Mikro vergi tablosu pointer (StokKaydet sto_perakende_vergi). */
const MIKRO_KDV_VERGI_PNTR_VARSAYILAN = Object.freeze({
  1: 1,
  10: 2,
  18: 3,
  20: 4,
});

/** @param {string} envKey */
function mikroSayiHaritasiEnvden(envKey, varsayilan) {
  const ham = String(process.env[envKey] ?? "").trim();
  if (!ham) return { ...varsayilan };
  try {
    const j = JSON.parse(ham);
    if (!j || typeof j !== "object" || Array.isArray(j)) return { ...varsayilan };
    /** @type {Record<number, number>} */
    const o = { ...varsayilan };
    for (const [k, v] of Object.entries(j)) {
      const pk = Number(k);
      const pv = Number(v);
      if (Number.isFinite(pk) && Number.isFinite(pv)) o[pk] = Math.round(pv);
    }
    return o;
  } catch {
    return { ...varsayilan };
  }
}

function mikroVergiPntrKdvHaritasi() {
  return mikroSayiHaritasiEnvden(
    "MIKRO_VERGI_PNTR_KDV_JSON",
    MIKRO_VERGI_PNTR_KDV_VARSAYILAN,
  );
}

function mikroKdvVergiPntrHaritasi() {
  return mikroSayiHaritasiEnvden(
    "MIKRO_KDV_VERGI_PNTR_JSON",
    MIKRO_KDV_VERGI_PNTR_VARSAYILAN,
  );
}

/** @param {unknown} ham */
function mikroKdvYuzdeNormalize(ham) {
  const n =
    typeof ham === "number"
      ? ham
      : Number(
        String(ham ?? "")
          .trim()
          .replace(/%/g, "")
          .replace(",", "."),
      );
  if (!Number.isFinite(n) || n < 0) return 1;
  return Math.round(n);
}

/**
 * StokKaydet muhasebe yaprak seçimi — asla 153.01.000 dönmez.
 * @param {unknown} kdvYuzde UBL / fatura satır KDV yüzdesi (1, 10, 20 …)
 */
function mikroTicariMalYaprakHesapKdvden(kdvYuzde) {
  const k = mikroKdvYuzdeNormalize(kdvYuzde);
  if (k === 0) return MIKRO_TICARI_MAL_KDV_YAPRAK[1];
  if (MIKRO_TICARI_MAL_KDV_YAPRAK[k]) return MIKRO_TICARI_MAL_KDV_YAPRAK[k];
  const pad = String(k).padStart(3, "0");
  if (pad === "001" || pad === "008" || pad === "010" || pad === "018" || pad === "020") {
    return `153.01.${pad}`;
  }
  return MIKRO_TICARI_MAL_KDV_YAPRAK[1];
}

/**
 * Mikro vergi pointer → KDV % (sto_perakende_vergi KDV yüzdesi değildir).
 * @param {unknown} pntr
 */
function mikroVergiPntrdanKdvYuzde(pntr) {
  const p = Number(pntr);
  if (!Number.isFinite(p) || p < 0) return null;
  const map = mikroVergiPntrKdvHaritasi();
  const k = map[Math.round(p)];
  return k != null ? mikroKdvYuzdeNormalize(k) : null;
}

/** @param {unknown} kdvYuzde */
function mikroKdvYuzdedenVergiPntr(kdvYuzde) {
  const k = mikroKdvYuzdeNormalize(kdvYuzde);
  const map = mikroKdvVergiPntrHaritasi();
  if (map[k] != null) return Math.round(map[k]);
  if (k === 1) return 1;
  if (k === 10) return 2;
  if (k === 20) return 4;
  return 1;
}

/**
 * StokKaydet için KDV % — yalnızca açık kdvYuzde / UBL alanları; pointer doğrudan % sayılmaz.
 * @param {Record<string, unknown>} body
 * @param {Record<string, unknown>} [stokGirdi]
 */
function mikroStokKaydetKdvYuzdeCoz(body, stokGirdi = {}) {
  const kdvYuzdeHam =
    body.kdvYuzde ??
    body.kdv_oran ??
    body.sto_kdv_yuzde ??
    stokGirdi.kdvYuzde ??
    stokGirdi.kdv_oran;
  if (kdvYuzdeHam !== undefined && kdvYuzdeHam !== null && kdvYuzdeHam !== "") {
    const k = mikroKdvYuzdeNormalize(kdvYuzdeHam);
    return k === 0 ? 1 : k;
  }
  const pntrHam =
    body.sto_perakende_vergi ?? stokGirdi.sto_perakende_vergi;
  if (pntrHam !== undefined && pntrHam !== null && pntrHam !== "") {
    const fromPntr = mikroVergiPntrdanKdvYuzde(pntrHam);
    if (fromPntr != null) return fromPntr;
  }
  return 1;
}

/**
 * `153.01.#HVO#` / `600.01.#HVO#` → KDV’ye göre gerçek yaprak (ör. %1 → 153.01.001).
 * @param {unknown} sablonKod
 * @param {unknown} kdvYuzde
 */
function mikroMuhKodHvoArticulCoz(sablonKod, kdvYuzde) {
  const s = String(sablonKod ?? "").trim();
  if (!s.includes("#HVO#")) return s;
  const yaprak = mikroTicariMalYaprakHesapKdvden(kdvYuzde);
  const suf = yaprak.split(".").pop() || "001";
  return s.replace(/#HVO#/g, suf);
}

/**
 * Stok kartı muhasebe entegrasyonu — `#HVO#` alanları `kdvYuzde` ile çözülür (sabit .env yaprak yok).
 * @param {unknown} [kdvYuzde] UBL / fatura satır KDV % (ör. 1, 10, 20)
 * @returns {Record<string, string>}
 */
function mikroStokMuhEntegrasyonSablonu(kdvYuzde) {
  const muhGrup = String(process.env.STOK_MUHGRUP_KODU ?? "T").trim() || "T";

  /** @type {Record<string, string>} */
  const ham = {
    sto_muhgrup_kodu: muhGrup,
    sto_muh_kod: String(process.env.STOK_MUH_KOD ?? "153.01.#HVO#").trim(),
    sto_muh_Iade_kod: String(
      process.env.STOK_MUH_IADE_KOD ?? "153.01.#HVO#",
    ).trim(),
    sto_muh_sat_muh_kod: String(
      process.env.STOK_MUH_SAT_KOD ?? "600.01.#HVO#",
    ).trim(),
    sto_muh_satIadmuhkod: String(
      process.env.STOK_MUH_SAT_IADE_KOD ?? "610.01.#HVO#",
    ).trim(),
    sto_muh_sat_isk_kod: String(process.env.STOK_MUH_SAT_ISK_KOD ?? "611").trim(),
    sto_muh_aIiskmuhkod: String(
      process.env.STOK_MUH_ALIS_ISK_KOD ?? "153.01.#HVO#",
    ).trim(),
    sto_muh_satmalmuhkod: String(
      process.env.STOK_MUH_SAT_MAL_KOD ?? "621",
    ).trim(),
    sto_yurtdisi_satmuhk: String(
      process.env.STOK_MUH_YURTDISI_SAT_KOD ?? "601",
    ).trim(),
    sto_ilavemasmuhkod: String(
      process.env.STOK_MUH_ILAVE_MASRAF_KOD ?? "153.01.#HVO#",
    ).trim(),
    sto_yatirimtesmuhkod: String(
      process.env.STOK_MUH_YATIRIM_TES_KOD ?? "258",
    ).trim(),
    sto_satfiyfarksmuhkod: String(
      process.env.STOK_MUH_SAT_FIY_FARK_KOD ?? "602.01.002",
    ).trim(),
    sto_depsatmuhkod: String(process.env.STOK_MUH_DEPO_SAT_KOD ?? "600").trim(),
    sto_bagortsatmuhkod: String(
      process.env.STOK_MUH_BAG_ORT_SAT_KOD ?? "600",
    ).trim(),
  };
  const artik = String(process.env.STOK_MKOD_ARTIK ?? "").trim();
  if (artik) ham.sto_mkod_artik = artik;

  /** @type {Record<string, string>} */
  const o = {};
  for (const [key, val] of Object.entries(ham)) {
    let resolved = mikroMuhKodHvoArticulCoz(val, kdvYuzde);
    if (/153\.01\.000\b/.test(resolved)) {
      resolved = MIKRO_TICARI_MAL_KDV_YAPRAK[1];
    }
    o[key] = resolved;
  }
  return o;
}

/**
 * İrsaliye satırlarındaki stok kodları için STOKLAR muhasebe alanları (153 teşhisi).
 * @param {Record<string, unknown>} mikroGovde
 * @param {string[]} stokKodlari
 */
async function mikroStokMuhTeshisSql(mikroGovde, stokKodlari) {
  const kodlar = [...new Set(stokKodlari.map((k) => String(k ?? "").trim()).filter(Boolean))];
  if (!kodlar.length || !API_SQL_VERI_OKU_URL) return [];

  const CHUNK = 60;
  /** @type {{ sto_kod: string, sto_isim: string, sto_muhgrup_kodu: string, sto_muh_kod: string }[]} */
  const birlesik = [];

  for (let off = 0; off < kodlar.length; off += CHUNK) {
    const parca = kodlar.slice(off, off + CHUNK);
    const inList = parca
      .map((k) => `N'${String(k).replace(/'/g, "''")}'`)
      .join(",");
    const sql = [
      "SELECT sto_kod, sto_isim, sto_muhgrup_kodu, sto_muh_kod",
      "FROM STOKLAR WITH (NOLOCK)",
      `WHERE sto_kod IN (${inList})`,
    ].join(" ");

    try {
      const upstream = await fetch(API_SQL_VERI_OKU_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, */*",
        },
        body: JSON.stringify({ Mikro: mikroGovde, SQLSorgu: sql }),
      });
      const text = await upstream.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        continue;
      }
      if (!upstream.ok || !mikroSatirBasarili(data)) continue;
      const r = irsaliyeSqlYanittanSatirlara(data);
      for (const row of r.hamSatirlar) {
        birlesik.push({
          sto_kod: String(row.sto_kod ?? "").trim(),
          sto_isim: String(row.sto_isim ?? "").trim(),
          sto_muhgrup_kodu: String(row.sto_muhgrup_kodu ?? "").trim(),
          sto_muh_kod: String(row.sto_muh_kod ?? "").trim(),
        });
      }
    } catch {
      /* sonraki parçaya devam */
    }
  }

  return birlesik;
}

/**
 * Mikro StokKaydetV2 — örnek gövde ile uyum: CalismaYili string, FirmaNo/SubeNo isteğe bağlı,
 * ApiKey diğer Mikro istekleri gibi gönderilir (`API_KEY`), barkod `bar_master` boolean,
 * POST adresi `/API/APIMethods/StokKaydetV2` varsayılanı.
 *
 * Gövde: kullaniciKodu, sifre, calismaYili, sto_kod (zorunlu),
 *        sto_isim, bar_kodu, sfiyat_fiyati, sto_perakende_vergi, sto_toptan_vergi,
 *        sto_birim1_ad (zorunlu; Öneri: Önce POST /api/stok-alan-ai-oneri ile üretin),
 *        sto_anagrup_kod (zorunlu; kurumsal "01"…"18","90"…"93"),
 *        isteğe bağlı stok (user_tablo, barkodlar / satis_fiyatlari tam nesne vb.).
 * Mikro: sto_cins ve sto_doviz_cinsi bu uç için her zaman **0**; muhasebe entegrasyonu
 * `mikroStokMuhEntegrasyonSablonu()` ile eski çalışan karta uyumlu (T + 153.01.#HVO# vb.).
 *
 * .env: STOK_KAYDET_INCLUDE_FIRMA_SUBE=1 → FirmaNo / SubeNo eklenir (veya gövde firmaNo/subeNo).
 * Ana grup seçiminde kullanıcı adıyla kural çıkarımı: /api/stok-alan-ai-oneri içinde stokAnagrupEtiketiKuraldan.
 */
/** İstemci: GİB kabul atlama, stok muhasebe şablonu (.env ile senkron). */
app.get("/api/yore-mikro-ayar", (req, res) => {
  const atla =
    String(process.env.ATLA_GELEN_FATURALAR_KABUL ?? "").trim() === "1";
  const kdvOrnek = mikroKdvYuzdeNormalize(
    req.query?.kdv ?? req.query?.kdvYuzde ?? 1,
  );
  /** @type {string[]} */
  const uyarilar = [];
  if (atla) {
    uyarilar.push(
      "ATLA_GELEN_FATURALAR_KABUL=1 — GİB kabul atlanıyor; tam akış için 0 yapın.",
    );
  }
  res.json({
    gelenKabulAtla: atla,
    stokMuhEntegrasyon: mikroStokMuhEntegrasyonSablonu(kdvOrnek),
    kdvYaprakHaritasi: { ...MIKRO_TICARI_MAL_KDV_YAPRAK },
    vergiPntrKdvHaritasi: mikroVergiPntrKdvHaritasi(),
    kdvYuzdeVergiPntrHaritasi: mikroKdvVergiPntrHaritasi(),
    stokMuhKdvOrnek: kdvOrnek,
    irsaliyedenCokluBirlestir:
      String(process.env.IRSALIYEDEN_CARISI_AYNI_BIRLESTIR ?? "1").trim() !==
      "0",
    uyarilar,
  });
});

app.post("/api/stok-kaydet", async (req, res) => {
  try {
    if (!API_STOK_KAYDET_URL) {
      return res.status(503).json({
        basarili: false,
        hata:
          "StokKaydet API adresi yok: .env içinde API_STOK_KAYDET_URL tanımlayın veya API_STOK_LISTESI_URL ile uyumlu taban kullanın.",
      });
    }

    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;
    const firmaKodu =
      String(body.firmaKodu ?? body.FirmaKodu ?? FIRMA_KODU).trim() ||
      FIRMA_KODU;

    const fnBody = body.firmaNo ?? body.FirmaNo;
    const snBody = body.subeNo ?? body.SubeNo;
    const firmaSubeAcikca =
      fnBody !== undefined ||
      snBody !== undefined ||
      envBool("STOK_KAYDET_INCLUDE_FIRMA_SUBE", false);
    const firmaNo =
      Number(fnBody ?? envInt("MIKRO_FIRMA_NO", 0)) || 0;
    const subeNo =
      Number(snBody ?? envInt("MIKRO_SUBE_NO", 0)) || 0;

    const stokGirdi =
      body.stok && typeof body.stok === "object" && !Array.isArray(body.stok)
        ? body.stok
        : {};

    const stoKod = String(
      body.sto_kod ?? body.sto_Kod ?? stokGirdi.sto_kod ?? "",
    ).trim();

    if (stokKartAcmaEngelliMi(stoKod)) {
      return res.status(400).json({
        basarili: false,
        atlandi: true,
        hata: stokKartAcmaEngelMesaji(stoKod),
      });
    }

    function mikroSayiya(v) {
      if (v === undefined || v === null || v === "") return NaN;
      const n =
        typeof v === "number"
          ? v
          : Number(
            String(v)
              .trim()
              .replace(/\s/g, "")
              .replace(",", "."),
          );
      return Number.isFinite(n) ? n : NaN;
    }

    const stoIsimHam = String(
      body.sto_isim ?? stokGirdi.sto_isim ?? "",
    ).trim();
    const stoIsim = stoIsimHam || `Stok ${stoKod}`;

    if (stokKartAcmaIsimEngelliMi(stoIsimHam)) {
      return res.status(400).json({
        basarili: false,
        atlandi: true,
        hata: stokKartAcmaIsimEngelMesaji(stoIsimHam),
      });
    }

    const barKodu = String(body.bar_kodu ?? body.bar_Kodu ?? "").trim();
    const effBar = barKodu || stoKod;

    const sfiyatHam =
      body.sfiyat_fiyati ??
      body.sfiyat_Fiyati ??
      stokGirdi.sfiyat_fiyati;
    let sfiyat = mikroSayiya(sfiyatHam);
    if (!Number.isFinite(sfiyat) || sfiyat < 0) {
      sfiyat = envFloat("STOK_KAYDET_SFiyat_VARSAYILAN", 0);
    }

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "kullaniciKodu zorunludur.",
      });
    }
    if (!stoKod) {
      return res.status(400).json({
        basarili: false,
        hata: "sto_kod zorunludur.",
      });
    }

    const kdvCozum = mikroStokKaydetKdvYuzdeCoz(body, stokGirdi);
    const vergiPntr = mikroKdvYuzdedenVergiPntr(kdvCozum);
    const stoPerakende = vergiPntr;
    const stoToptan = vergiPntr;
    const muhEnt = mikroStokMuhEntegrasyonSablonu(kdvCozum);

    /** Örnek Mikro gövdesi ile uyumlu alan sırasına yakın şablon (birleştirmeden sonra `stok`). */
    /** @type {Record<string, unknown>} */
    const sablon = {
      sto_kod: stoKod,
      sto_isim: stoIsim,
      sto_kisa_ismi: stoIsim,
      sto_cins: 0,
      sto_doviz_cinsi: 0,
      ...muhEnt,
      sto_birim1_ad: "",
      sto_perakende_vergi: stoPerakende,
      sto_toptan_vergi: stoToptan,
      barkodlar: [
        {
          bar_kodu: effBar,
          bar_barkodtipi: envInt("STOK_KAYDET_BAR_BARKODTIPI", 1),
          bar_birimpntr: envInt("STOK_KAYDET_BAR_BIRIM_PNTR", 1),
          bar_master: envBool("STOK_KAYDET_BAR_MASTER", false),
        },
      ],
      satis_fiyatlari: [
        {
          sfiyat_listesirano: envInt("STOK_KAYDET_SFIYAT_LISTESIRANO", 1),
          sfiyat_deposirano: envInt("STOK_KAYDET_SFIYAT_DEPOSIRANO", 1),
          sfiyat_odemeplan: envInt("STOK_KAYDET_SFIYAT_ODEMEPLAN", 0),
          sfiyat_birim_pntr: envInt("STOK_KAYDET_SFIYAT_BIRIM_PNTR", 1),
          sfiyat_fiyati: Math.round(sfiyat * 1e6) / 1e6,
          sfiyat_doviz: envInt("STOK_KAYDET_SFIYAT_DOVIZ", 0),
        },
      ],
    };

    /** @type {Record<string, unknown>} */
    const stok = { ...sablon, ...stokGirdi };
    stok.sto_kod = stoKod;
    if (!String(stok.sto_isim ?? "").trim()) stok.sto_isim = stoIsim;

    const effIsim = String(stok.sto_isim ?? "").trim() || stoIsim;
    stok.sto_isim = effIsim;
    stok.sto_kisa_ismi = effIsim;

    /** Mikro: bu köprüde sto_cins / sto_doviz_cinsi daima 0; küme kodu sto_anagrup_kod ile gider. */
    stok.sto_cins = 0;
    stok.sto_doviz_cinsi = 0;
    Object.assign(stok, muhEnt);

    const anaHam =
      body.sto_anagrup_kod ??
      body.sto_Anagrup_Kod ??
      stokGirdi.sto_anagrup_kod ??
      stokGirdi.sto_Anagrup_Kod ??
      stok.sto_anagrup_kod ??
      "";
    const stoAnagrupFinal = stokAnagrupEtiketiniNormalizeEt(String(anaHam));
    if (!stoAnagrupFinal || !stokAnagrupKoduGecerliMi(stoAnagrupFinal)) {
      return res.status(400).json({
        basarili: false,
        hata:
          `sto_anagrup_kod geçersiz veya eksik (${String(anaHam)}). İzin verilen: ${stokAnagrupKoduWhitelist().join(", ")}.`,
      });
    }
    stok.sto_anagrup_kod = stoAnagrupFinal;

    const birHam =
      body.sto_birim1_ad ??
      body.sto_Birim1_Ad ??
      stokGirdi.sto_birim1_ad ??
      stok.sto_birim1_ad ??
      "";
    const birNorm = stokBirim1AdIzinliyeIndir(
      mikroStoBirim1AdNormalizeEt(birHam),
    );
    if (!birNorm) {
      return res.status(400).json({
        basarili: false,
        hata:
          `sto_birim1_ad geçersiz veya eksik (${String(birHam)}). İzin verilen birim etiketleri: ${stokBirim1AdIzinliListeMetni()}.`,
      });
    }
    stok.sto_birim1_ad = birNorm;

    if (barKodu && Array.isArray(stok.barkodlar) && stok.barkodlar[0]) {
      const b0 = /** @type {Record<string, unknown>} */ (stok.barkodlar[0]);
      b0.bar_kodu = barKodu;
    }

    /** @type {Record<string, unknown>} */
    const mikro = {
      ApiKey: API_KEY || "",
      FirmaKodu: firmaKodu,
      CalismaYili: String(cy),
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
      stoklar: [stok],
    };
    if (firmaSubeAcikca || firmaNo !== 0 || subeNo !== 0) {
      mikro.FirmaNo = firmaNo;
      mikro.SubeNo = subeNo;
    }

    const upstream = await fetch(API_STOK_KAYDET_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, */*",
      },
      body: JSON.stringify({ Mikro: mikro }),
    });

    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    if (!upstream.ok) {
      return res.status(502).json({
        basarili: false,
        hata: "StokKaydet isteği başarısız (HTTP).",
        yanit: data,
      });
    }

    if (!mikroSatirBasarili(data)) {
      const hataMetni = String(
        data?.result?.[0]?.ErrorMessage ||
          data?.ErrorMessage ||
          "StokKaydet reddedildi.",
      );
      const mevcutMu =
        /sistemde\s+mevcut|zaten\s+(var|mevcut|kayıtlı|kayitli)|daha\s+önce\s+kayded|duplicate|unique|çakış|cakis/i.test(
          hataMetni,
        );
      if (mevcutMu) {
        const canli = await mikroStokKodVeyaBarkodCanliBul(
          { kullaniciKodu, sifre, calismaYili: cy, firmaKodu },
          barKodu || stoKod,
        );
        const mevcutOzet =
          canli.ozet ||
          (await mikroStokKodVeyaBarkodCanliBul(
            { kullaniciKodu, sifre, calismaYili: cy, firmaKodu },
            stoKod,
          ).then((x) => x.ozet));
        if (mevcutOzet && String(mevcutOzet.sto_kod ?? "").trim()) {
          if (await stokKartDbAktifMi()) {
            void stokKartOzetUpsert(firmaKodu, cy, mevcutOzet).catch(() => {});
          }
          console.log(
            `[ivmegida][stok-kaydet] Kart zaten mevcut («${stoKod}» → «${mevcutOzet.sto_kod}», kaynak=${canli.kaynak || "ara"}): StokKaydet atlandı.`,
          );
          return res.json({
            basarili: true,
            zatenMevcut: true,
            ozet: mevcutOzet,
            hata: hataMetni,
            yanit: data,
          });
        }
      }
      return res.status(200).json({
        basarili: false,
        hata: hataMetni,
        yanit: data,
      });
    }

    const authKayit = {
      kullaniciKodu,
      sifre,
      calismaYili: cy,
    };
    const stokDbAktif = await stokKartDbAktifMi();
    if (stokDbAktif) {
      const ozetYerel = mikroStokGonderilenStoktanOzet(stok, barKodu);
      void stokKartOzetUpsert(firmaKodu, cy, ozetYerel).catch((e) => {
        console.warn(
          `[ivmegida][stok-db] StokKaydet sonrası yerel yazım: ${e?.message || e}`,
        );
      });
      void mikroStokKartArkaPlanGuncelle(authKayit, firmaKodu, stoKod).catch(
        (e) => {
          console.warn(
            `[ivmegida][stok-db] Arka plan Mikro güncelleme: ${e?.message || e}`,
          );
        },
      );
    }

    return res.json({
      basarili: true,
      yanit: data,
      gonderilenStok: stok,
      kdvCozum,
      muhYaprak: mikroTicariMalYaprakHesapKdvden(kdvCozum),
      vergiPntr,
      stokDbGuncellendi: stokDbAktif,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * Mikro DahiliStokHareketDuzeltV2 — örn. stok kartı var ancak hareket/depo eksikse tamamlamak için.
 * Gövde: kullaniciKodu, sifre, calismaYili, sth_stok_kod, sth_miktar, sth_tutar,
 *        issueDateIso (YYYY-MM-DD → DD.MM.YYYY), isteğe bağlı satir (sth_* ek alanlar).
 */
app.post("/api/dahili-stok-hareket-duzelt", async (req, res) => {
  try {
    if (!API_DAHILI_STOK_HAREKET_URL) {
      return res.status(503).json({
        basarili: false,
        hata:
          "Dahili stok API adresi yok: .env içinde API_DAHILI_STOK_HAREKET_URL tanımlayın veya geçerli API_IRSALIYE tabanı kullanın.",
      });
    }

    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;
    const firmaKodu =
      String(body.firmaKodu ?? body.FirmaKodu ?? FIRMA_KODU).trim() ||
      FIRMA_KODU;
    const issueDateIso = String(body.issueDateIso ?? "").trim();

    const firmaNo =
      Number(body.firmaNo ?? body.FirmaNo ?? envInt("MIKRO_FIRMA_NO", 0)) || 0;
    const subeNo =
      Number(body.subeNo ?? body.SubeNo ?? envInt("MIKRO_SUBE_NO", 0)) || 0;

    const satirGirdi =
      body.satir && typeof body.satir === "object" && !Array.isArray(body.satir)
        ? body.satir
        : {};

    const stokKod = String(
      body.sth_stok_kod ??
      satirGirdi.sth_stok_kod ??
      satirGirdi.sth_Stok_Kod ??
      "",
    ).trim();

    function mikroSayiya(v) {
      if (v === undefined || v === null || v === "") return NaN;
      const n =
        typeof v === "number"
          ? v
          : Number(
            String(v)
              .trim()
              .replace(/\s/g, "")
              .replace(",", "."),
          );
      return Number.isFinite(n) ? n : NaN;
    }

    const miktarHam =
      body.sth_miktar ?? satirGirdi.sth_miktar ?? satirGirdi.sth_Miktar;
    const tutarHam =
      body.sth_tutar ?? satirGirdi.sth_tutar ?? satirGirdi.sth_Tutar;

    const miktar = mikroSayiya(miktarHam);
    const tutar = mikroSayiya(tutarHam);

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "kullaniciKodu zorunludur.",
      });
    }
    if (!stokKod) {
      return res.status(400).json({
        basarili: false,
        hata: "sth_stok_kod zorunludur.",
      });
    }
    if (!Number.isFinite(miktar) || miktar <= 0) {
      return res.status(400).json({
        basarili: false,
        hata: "sth_miktar pozitif sayı olmalıdır.",
      });
    }
    if (!Number.isFinite(tutar)) {
      return res.status(400).json({
        basarili: false,
        hata: "sth_tutar sayısal olmalıdır.",
      });
    }

    const tarihTr = (() => {
      const s = issueDateIso.slice(0, 10);
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
      if (m) return `${m[3]}.${m[2]}.${m[1]}`;
      const t = todayYmd().split("-");
      return `${t[2]}.${t[1]}.${t[0]}`;
    })();

    /** @type {Record<string, unknown>} */
    const sablon = {
      sth_birim_pntr: envInt("DAHILI_STOK_STH_BIRIM_PNTR", 4),
      sth_cikis_depo_no: envInt("DAHILI_STOK_STH_CIKIS_DEPO_NO", 1),
      sth_cins: envStr("DAHILI_STOK_STH_CINS", "6"),
      sth_evrakno_seri: envStr("DAHILI_STOK_STH_EVRAKNO_SERI", "DA"),
      sth_evrakno_sira: envInt("DAHILI_STOK_STH_EVRAKNO_SIRA", 1),
      sth_evraktip: envStr("DAHILI_STOK_STH_EVRAKTIP", "2"),
      sth_giris_depo_no: envInt("DAHILI_STOK_STH_GIRIS_DEPO_NO", 2),
      sth_isk_mas1: envStr("DAHILI_STOK_ISK_MAS1", "0"),
      sth_isk_mas2: envStr("DAHILI_STOK_ISK_MAS2", "1"),
      sth_normal_iade: envStr("DAHILI_STOK_NORMAL_IADE", "0"),
      sth_tip: envStr("DAHILI_STOK_STH_TIP", "2"),
      sth_vergi_pntr: envInt("DAHILI_STOK_VERGI_PNTR", 4),
      sth_vergisiz_fl: envInt("DAHILI_STOK_VERGISIZ_FL", 0),
      sth_tarih: tarihTr,
      sth_stok_kod: stokKod,
      sth_miktar: Math.round(miktar * 1e6) / 1e6,
      sth_tutar: Math.round(tutar * 1e6) / 1e6,
    };

    /** @type {Record<string, unknown>} */
    const satir = { ...sablon };
    for (const [k, v] of Object.entries(satirGirdi)) {
      if (!String(k).startsWith("sth_")) continue;
      if (v === undefined || v === null) continue;
      satir[k] = v;
    }
    satir.sth_stok_kod = stokKod;
    satir.sth_miktar = sablon.sth_miktar;
    satir.sth_tutar = sablon.sth_tutar;

    const mikro = {
      ApiKey: API_KEY || "",
      CalismaYili: cy,
      FirmaKodu: firmaKodu,
      FirmaNo: firmaNo,
      SubeNo: subeNo,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
      evraklar: [{ satirlar: [satir] }],
    };

    let dahiliBodyStr = JSON.stringify({ Mikro: mikro });
    /** Mikro örneklerinde kimi zaman yanlış yazılmış alan adı (siRA); ikisini de gönder. */
    const evrakSiraVal = satir.sth_evrakno_sira;
    if (evrakSiraVal !== undefined && evrakSiraVal !== null) {
      const once = `"sth_evrakno_sira":${JSON.stringify(evrakSiraVal)}`;
      const idx = dahiliBodyStr.indexOf(once);
      if (idx !== -1) {
        dahiliBodyStr =
          dahiliBodyStr.slice(0, idx) +
          once +
          `,"sth_evrakno_siRA":${JSON.stringify(evrakSiraVal)}` +
          dahiliBodyStr.slice(idx + once.length);
      }
    }

    const upstream = await fetch(API_DAHILI_STOK_HAREKET_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, */*",
      },
      body: dahiliBodyStr,
    });

    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    if (!upstream.ok) {
      return res.status(502).json({
        basarili: false,
        hata: "Dahili stok hareket isteği başarısız (HTTP).",
        yanit: data,
      });
    }

    if (!mikroSatirBasarili(data)) {
      return res.status(200).json({
        basarili: false,
        hata:
          data?.result?.[0]?.ErrorMessage ||
          "Dahili stok hareket reddedildi.",
        yanit: data,
      });
    }

    return res.json({
      basarili: true,
      yanit: data,
      gonderilenSatir: satir,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * Mikro IrsaliyeSatirSilV2 — faturada eşleşmeyen irsaliye satırını siler (birincil).
 * Gövde: kullaniciKodu, sifre, calismaYili, sth_Guid veya sth_Guids[] (en fazla 40).
 * @see https://apidocs.mikro.com.tr/apis/irsaliye/paths/~1api~1apimethods~1irsaliyesatirsilv2/post
 */
app.post("/api/irsaliye-satir-sil", async (req, res) => {
  try {
    if (!API_IRSALIYE_SATIR_SIL_URL) {
      return res.status(503).json({
        basarili: false,
        hata:
          "İrsaliye satır sil API adresi yok: API_IRSALIYE_SATIR_SIL_URL veya geçerli API_IRSALIYE tabanı gerekli.",
      });
    }

    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;
    const firmaKodu =
      String(body.firmaKodu ?? body.FirmaKodu ?? FIRMA_KODU).trim() ||
      FIRMA_KODU;

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "kullaniciKodu zorunludur.",
      });
    }

    const hamListe = Array.isArray(body.sth_Guids)
      ? body.sth_Guids
      : body.sth_Guid != null
        ? [body.sth_Guid]
        : [];
    /** @type {string[]} */
    const guids = [];
    const seen = new Set();
    for (const raw of hamListe) {
      const g = guidStringTemizleVeDogrula(raw);
      if (!g || seen.has(g)) continue;
      seen.add(g);
      guids.push(g);
    }

    if (guids.length === 0) {
      return res.status(400).json({
        basarili: false,
        hata: "En az bir geçerli sth_Guid gerekli (sth_Guid veya sth_Guids).",
      });
    }
    if (guids.length > 40) {
      return res.status(400).json({
        basarili: false,
        hata: "En fazla 40 sth_Guid tek istekte silinebilir.",
      });
    }

    const mikro = {
      ApiKey: API_KEY || "",
      CalismaYili: cy,
      FirmaKodu: firmaKodu,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
      evraklar: [
        {
          satirlar: guids.map((sth_Guid) => ({ sth_Guid })),
        },
      ],
    };

    console.log(
      "[ivmegida][irsaliye-satir-sil] → Mikro",
      API_IRSALIYE_SATIR_SIL_URL,
      guids.length,
      "guid",
    );

    const upstream = await fetch(API_IRSALIYE_SATIR_SIL_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, */*",
      },
      body: JSON.stringify({ Mikro: mikro }),
    });

    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    if (!upstream.ok) {
      return res.status(502).json({
        basarili: false,
        hata: "IrsaliyeSatirSilV2 isteği başarısız (HTTP).",
        yanit: data,
        sth_Guids: guids,
      });
    }

    if (!mikroSatirBasarili(data)) {
      return res.status(200).json({
        basarili: false,
        hata:
          data?.result?.[0]?.ErrorMessage ||
          "IrsaliyeSatirSilV2 reddedildi.",
        yanit: data,
        sth_Guids: guids,
      });
    }

    return res.json({
      basarili: true,
      silinenAdet: guids.length,
      sth_Guids: guids,
      api: "IrsaliyeSatirSilV2",
      yanit: data,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * Mikro DahiliStokHareketGuidSilV2 — faturada eşleşmeyen irsaliye satırını siler.
 * Gövde: kullaniciKodu, sifre, calismaYili, sth_Guid veya sth_Guids[] (en fazla 40).
 * @see https://apidocs.mikro.com.tr/apis/stok/paths/~1api~1apimethods~1dahilistokhareketguidsilv2/post
 */
app.post("/api/dahili-stok-hareket-guid-sil", async (req, res) => {
  try {
    if (!API_DAHILI_STOK_HAREKET_GUID_SIL_URL) {
      return res.status(503).json({
        basarili: false,
        hata:
          "Guid sil API adresi yok: API_DAHILI_STOK_HAREKET_GUID_SIL_URL veya geçerli API_IRSALIYE tabanı gerekli.",
      });
    }

    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;
    const firmaKodu =
      String(body.firmaKodu ?? body.FirmaKodu ?? FIRMA_KODU).trim() ||
      FIRMA_KODU;

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "kullaniciKodu zorunludur.",
      });
    }

    const hamListe = Array.isArray(body.sth_Guids)
      ? body.sth_Guids
      : body.sth_Guid != null
        ? [body.sth_Guid]
        : [];
    /** @type {string[]} */
    const guids = [];
    const seen = new Set();
    for (const raw of hamListe) {
      const g = guidStringTemizleVeDogrula(raw);
      if (!g || seen.has(g)) continue;
      seen.add(g);
      guids.push(g);
    }

    if (guids.length === 0) {
      return res.status(400).json({
        basarili: false,
        hata: "En az bir geçerli sth_Guid gerekli (sth_Guid veya sth_Guids).",
      });
    }
    if (guids.length > 40) {
      return res.status(400).json({
        basarili: false,
        hata: "En fazla 40 sth_Guid tek istekte silinebilir.",
      });
    }

    const mikro = {
      ApiKey: API_KEY || "",
      CalismaYili: cy,
      FirmaKodu: firmaKodu,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
      evraklar: [
        {
          satirlar: guids.map((sth_Guid) => ({ sth_Guid })),
        },
      ],
    };

    console.log(
      "[ivmegida][dahili-stok-hareket-guid-sil] → Mikro",
      API_DAHILI_STOK_HAREKET_GUID_SIL_URL,
      guids.length,
      "guid",
    );

    const upstream = await fetch(API_DAHILI_STOK_HAREKET_GUID_SIL_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, */*",
      },
      body: JSON.stringify({ Mikro: mikro }),
    });

    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    if (!upstream.ok) {
      return res.status(502).json({
        basarili: false,
        hata: "DahiliStokHareketGuidSilV2 isteği başarısız (HTTP).",
        yanit: data,
        sth_Guids: guids,
      });
    }

    if (!mikroSatirBasarili(data)) {
      return res.status(200).json({
        basarili: false,
        hata:
          data?.result?.[0]?.ErrorMessage ||
          "DahiliStokHareketGuidSilV2 reddedildi.",
        yanit: data,
        sth_Guids: guids,
      });
    }

    return res.json({
      basarili: true,
      silinenAdet: guids.length,
      sth_Guids: guids,
      yanit: data,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * Mikro GelenFaturalarKabulV2 — İrsaliye güncellemesi sonrası gelen faturayı kabul.
 * Gövde: kullaniciKodu, sifre, calismaYili ve uuid | uuids[] | eBelge: [{ UUID }]
 * Opsiyonel: **alimSatimEvraklari** — doluysa ardından **AlimSatimEvragiKaydetV2** (evrak/muhasebe).
 * **`atlaGelenFaturalarKabul`** veya **`sadeceEvrak`**: `true` ise GelenFaturalarKabulV2 çağrılmaz, yalnızca AlımSatım (varsa).
 * Başarılı yanıtta **`kabulTeshis`**: korrelasyon, GIB kabul özeti, AlımSatım özet (konsol ile eşleştir).
 */
app.post("/api/gelen-faturalar-kabul", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;

    /** @type {{ UUID: string }[]} */
    let eBelge = [];
    if (Array.isArray(body.eBelge)) {
      eBelge = body.eBelge.map((x) =>
        typeof x === "string" ? { UUID: String(x).trim() } : x,
      );
    } else if (Array.isArray(body.uuids)) {
      eBelge = body.uuids.map((u) => ({ UUID: String(u ?? "").trim() }));
    } else if (body.uuid != null && String(body.uuid).trim()) {
      eBelge = [{ UUID: String(body.uuid).trim() }];
    }

    eBelge = eBelge
      .map((x) => {
        if (!x || typeof x !== "object") return null;
        const o = /** @type {Record<string, unknown>} */ (x);
        const id = String(
          o.UUID ?? o.uuid ?? o.Uuid ?? "",
        ).trim();
        return id ? { UUID: id } : null;
      })
      .filter(Boolean);

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }
    if (eBelge.length === 0) {
      return res.status(400).json({
        basarili: false,
        hata: "En az bir e-belge UUID gerekli (uuid, uuids veya eBelge).",
      });
    }

    const kabulKorelasyonId = `kbl-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    /** @type {Record<string, unknown>} */
    const kabulTeshis = {
      korelasyonId: kabulKorelasyonId,
      zamanIso: new Date().toISOString(),
      not:
        "GelenFaturalarKabul = GİB kabul cevabı. Muhasebe evrakı için AlimSatimEvragiKaydetV2 gerekir (gövdede alimSatimEvraklari).",
    };

    const atlaGibKabul =
      body.atlaGelenFaturalarKabul === true ||
      body.sadeceEvrak === true ||
      String(process.env.ATLA_GELEN_FATURALAR_KABUL ?? "").trim() === "1";

    const alimHamListe = Array.isArray(body.alimSatimEvraklari)
      ? body.alimSatimEvraklari.filter((x) => x && typeof x === "object")
      : [];
    const alimHamAdet = alimHamListe.length;

    console.log(
      `\n[ivmegida][gelen-kabul][${kabulKorelasyonId}] — istek özeti\n` +
      JSON.stringify(
        {
          belgeUuidAdet: eBelge.length,
          uuidKisalar: eBelge.map((x) =>
            String(x.UUID ?? "")
              .slice(0, 8)
              .concat("…"),
          ),
          atlaGelenFaturalarKabul: atlaGibKabul,
          alimSatimHamSatirAdet: alimHamAdet,
          alimSatimRootSubeNo: body.alimSatimRootSubeNo ?? null,
          kullaniciKodu,
          calismaYili: cy,
          firmaNoHam: body.firmaNo ?? body.FirmaNo ?? null,
          gelenKabulUrl: API_GELEN_FATURALAR_KABUL_URL,
          alimSatimUrl: API_ALIM_SATIM_EVRAK_KAYDET_URL,
        },
        null,
        2,
      ) +
      "\n",
    );
    if (alimHamAdet > 0) {
      console.log(
        `[ivmegida][gelen-kabul][${kabulKorelasyonId}] alimSatimEvraklari ham satır özeti:`,
        JSON.stringify(
          /** @type {Record<string, unknown>[]} */(
            alimHamListe
          ).map((row) => ({
            cha_subeno: row.cha_subeno,
            cha_tarihi: row.cha_tarihi,
            cha_evrakno_seri: row.cha_evrakno_seri,
            cha_evrakno_sira: row.cha_evrakno_sira,
          })),
          null,
          2,
        ),
      );
    } else if (
      !atlaGibKabul &&
      Number(body.irsaliyeBeklenenAdet) > 0
    ) {
      console.log(
        `[ivmegida][gelen-kabul][${kabulKorelasyonId}] GİB kabul tamam; AlımSatım atlandı (irsaliyeli ${String(body.irsaliyeBeklenenAdet)} belge) — evrak için istemci İrsaliyedenFaturaOlusturmaV2 çağıracak.`,
      );
    } else if (!atlaGibKabul) {
      console.warn(
        `[ivmegida][gelen-kabul][${kabulKorelasyonId}] UYARI: alimSatimEvraklari yok — yalnızca GIB kabul; irsaliyesiz belgelerde evrak için AlımSatım gerekir.`,
      );
    } else {
      console.log(
        `[ivmegida][gelen-kabul][${kabulKorelasyonId}] GİB kabul atlandı; AlımSatım yok — evrak istemcide İrsaliyedenFatura ile.`,
      );
    }

    /** @type {unknown} */
    let data = null;

    if (atlaGibKabul) {
      kabulTeshis.gelenFaturalarKabul = {
        atlandi: true,
        not: "GelenFaturalarKabulV2 çağrılmadı (sadece evrak modu).",
      };
      console.log(
        `[ivmegida][gelen-kabul][${kabulKorelasyonId}] GelenFaturalarKabul ATLANDI.`,
      );
    } else {
      const mikro = {
        ApiKey: API_KEY || "",
        CalismaYili: cy,
        FirmaKodu: FIRMA_KODU,
        KullaniciKodu: kullaniciKodu,
        Sifre: buildPasswordHash(sifre),
        EBelge: eBelge,
      };

      const upstream = await fetch(API_GELEN_FATURALAR_KABUL_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, */*",
        },
        body: JSON.stringify({ Mikro: mikro }),
      });

      const text = await upstream.text();
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }

      /** @type {Record<string, unknown> | undefined} */
      const r0Kabul =
        typeof data === "object" &&
          data &&
          Array.isArray(/** @type {{ result?: unknown[] }} */(data).result)
          ? /** @type {{ result: Record<string, unknown>[] }} */ (
            data
          ).result[0]
          : undefined;

      kabulTeshis.gelenFaturalarKabul = {
        httpOk: upstream.ok,
        httpStatus: upstream.status,
        mikroStatusCode: r0Kabul?.StatusCode ?? null,
        mikroIsError: r0Kabul?.IsError ?? null,
        mikroSatirBasariliMi: mikroSatirBasarili(data),
        mikroDataNullMu: r0Kabul?.Data == null,
        mikroErrorMessageKisa: String(r0Kabul?.ErrorMessage ?? "")
          .trim()
          .slice(0, 500),
      };
      console.log(
        `[ivmegida][gelen-kabul][${kabulKorelasyonId}] GelenFaturalarKabul Mikro:`,
        JSON.stringify(kabulTeshis.gelenFaturalarKabul, null, 2),
      );

      if (!upstream.ok) {
        return res.status(502).json({
          basarili: false,
          hata:
            "Gelen faturalar kabul isteği başarısız (HTTP). API_GELEN_FATURALAR_KABUL_URL veya Mikro adresini kontrol edin.",
          yanit: data,
          kabulTeshis,
        });
      }

      if (!mikroSatirBasarili(data)) {
        return res.status(200).json({
          basarili: false,
          hata:
            data?.result?.[0]?.ErrorMessage ||
            "Gelen faturalar kabul reddedildi veya yanıt hatalı.",
          yanit: data,
          kabulTeshis,
        });
      }
    }

    /** @type {Record<string, unknown>[]} */
    const alimListeRaw = alimHamListe;

    /** @type {{ basarili: boolean; hata?: string; yanit?: unknown } | undefined} */
    let alimSatimEvragi;

    if (alimListeRaw.length > 0) {
      const firmaNoAlim =
        Number(body.firmaNo ?? body.FirmaNo ?? envInt("MIKRO_FIRMA_NO", 0)) ||
        0;

      const evraklar = alimListeRaw.map((row) => {
        const merged = alimSatimSatirEvrakKimligiUygula({
          ...ALIM_SATIM_CHA_SATIR_VARSAYILAN,
          .../** @type {Record<string, unknown>} */ (row),
          cha_kod: ALIM_SATIM_CARI_KOD,
          cha_ciro_cari_kodu: ALIM_SATIM_CARI_KOD,
        });
        delete merged.cha_satici_kodu;
        const magazaFromApp = Number(merged.cha_subeno);
        /** Proje / SRMM: uygulama mağaza no (sipariş/şube özeti) — Mikro `cha_subeno` henüz dönüşmeden */
        if (Number.isFinite(magazaFromApp) && magazaFromApp > 0) {
          const kMag = String(magazaFromApp);
          const projeVs = ALIM_SATIM_PROJE_MAGAZADA_COZUM[kMag] ?? kMag;
          const srmmVs = ALIM_SATIM_SRMM_MAGAZADA_COZUM[kMag] ?? projeVs;
          merged.cha_projekodu = String(projeVs).trim();
          merged.cha_srmrkkodu = String(srmmVs).trim();
          const mikroSb = alimSatimMagazadanMikroChaSubeNo(magazaFromApp);
          if (Number.isFinite(mikroSb) && mikroSb >= 1)
            merged.cha_subeno = mikroSb;
        }
        return merged;
      });

      /** Mikro kart şube sırasına göre grupla — karışık şubeler tek istekte yanlış yere düşebilir */
      /** @type {Map<number, Record<string, unknown>[]>} */
      const subeyeGoreSatirlar = new Map();
      for (const r of evraklar) {
        const sn = Number(r.cha_subeno);
        if (!Number.isFinite(sn) || sn < 1) continue;
        if (!subeyeGoreSatirlar.has(sn)) subeyeGoreSatirlar.set(sn, []);
        subeyeGoreSatirlar.get(sn)?.push(r);
      }

      kabulTeshis.alimSatimSunucuHazirlik = {
        birlesikSatirAdet: evraklar.length,
        mikroSubeGrupSayisi: subeyeGoreSatirlar.size,
        mikroSubeAnahtarlariSirali: [
          ...subeyeGoreSatirlar.keys(),
        ].sort((a, b) => a - b),
        herSatirChaSubenoBirlestirSonrasi: evraklar.map((r) => r.cha_subeno),
      };
      console.log(
        `[ivmegida][gelen-kabul][${kabulKorelasyonId}] AlımSatım birleşik evrak gövdesi (özet):`,
        JSON.stringify(kabulTeshis.alimSatimSunucuHazirlik, null, 2),
      );
      if (subeyeGoreSatirlar.size === 0) {
        console.warn(
          `[ivmegida][gelen-kabul][${kabulKorelasyonId}] AlımSatım atlanıyor: cha_subeno ≥ 1 yok — ALIM_SATIM_MIKTRO_CHA_SUBENO_BY_MAGAZA_JSON kontrol edin.`,
        );
      }

      /** @type {Record<string, unknown> | undefined} */
      let alimDiagSonPayload;

      try {
        if (subeyeGoreSatirlar.size === 0) {
          alimSatimEvragi = {
            basarili: false,
            hata:
              "Alım/satım: geçerli Mikro şube (cha_subeno) yok. Uygulama mağaza numarası ile Mikro şube kart sırası farklıysa .env ile eşleyin: ALIM_SATIM_MIKTRO_CHA_SUBENO_BY_MAGAZA_JSON",
          };
        } else {
          const grupAdet = subeyeGoreSatirlar.size;
          if (grupAdet > 1) {
            console.warn(
              `[AlimSatimEvragiKaydetV2] ${String(grupAdet)} farklı Mikro şubesi — her biri için ayrı KaydetV2 isteği atılıyor.`,
            );
          }

          /** @type {{ subeNo: number; firmaKodu: string; firmaNo: number; calismaYili: number; evrakno_seri: string; evrakno_sira: string; guid: string }[]} */
          const evrakOzetleri = [];
          /** @type {unknown[]} */
          const tumYanitlar = [];
          let tumBasarili = true;
          let ilkHata = "";
          const sirali = [...subeyeGoreSatirlar.entries()].sort(
            (a, b) => a[0] - b[0],
          );

          let gix = 0;
          for (const [mikroSubeNo, satirGrubu] of sirali) {
            gix += 1;
            const mikroAlimGrp = {
              ApiKey: API_KEY || "",
              FirmaKodu: FIRMA_KODU,
              FirmaNo: firmaNoAlim,
              CalismaYili: cy,
              KullaniciKodu: kullaniciKodu,
              Sifre: buildPasswordHash(sifre),
              SubeNo: mikroSubeNo,
              evraklar: satirGrubu,
            };
            alimDiagSonPayload = { Mikro: mikroAlimGrp };
            const istekPayload = alimDiagSonPayload;
            const istekHam = JSON.stringify(istekPayload);

            console.log(
              "\n========== [AlimSatimEvragiKaydetV2] İSTEK " +
              `(${String(gix)}/${String(sirali.length)}) MikroSubeNo=${String(mikroSubeNo)} ==========\n` +
              "URL: " +
              API_ALIM_SATIM_EVRAK_KAYDET_URL +
              "\n\nBODY (pretty):\n" +
              JSON.stringify(mikroLogGovdeSifreMaskele(istekPayload), null, 2) +
              "\n======================================================\n",
            );

            const upAlim = await fetch(API_ALIM_SATIM_EVRAK_KAYDET_URL, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/json, */*",
              },
              body: istekHam,
            });

            const textAlim = await upAlim.text();
            /** @type {unknown} */
            let dataAlim;
            try {
              dataAlim = JSON.parse(textAlim);
            } catch {
              dataAlim = { raw: textAlim };
            }

            const yanitOzeti =
              typeof dataAlim === "object" && dataAlim
                ? JSON.stringify(dataAlim, null, 2)
                : String(textAlim);
            console.log(
              "\n---------- [AlimSatimEvragiKaydetV2] YANIT MikroSubeNo=" +
              String(mikroSubeNo) +
              ` (${String(gix)}/${String(sirali.length)}) ----------\n` +
              `HTTP: ${upAlim.status} ${upAlim.statusText}\n\n` +
              yanitOzeti +
              "\n------------------------------------------------------\n",
            );

            const grpOk = upAlim.ok && mikroSatirBasarili(dataAlim);
            /** @type {Record<string, unknown> | undefined} */
            const r0 =
              typeof dataAlim === "object" &&
                dataAlim &&
                Array.isArray(
                /** @type {{ result?: unknown[] }} */(dataAlim).result,
                )
                ? /** @type {{ result: Record<string, unknown>[] }} */ (
                  dataAlim
                ).result[0]
                : undefined;

            tumYanitlar.push({
              mikroSubeNo,
              grubu: `${String(gix)}/${String(sirali.length)}`,
              yanit: dataAlim,
            });

            if (!grpOk) {
              tumBasarili = false;
              if (!ilkHata) {
                ilkHata = !upAlim.ok
                  ? `AlımSatım evrak (Mikro şube ${String(mikroSubeNo)}) HTTP hatası.`
                  : String(r0?.ErrorMessage ?? "").trim() ||
                  `AlımSatım evrak Mikro şube ${String(mikroSubeNo)} reddedildi.`;
              }
              continue;
            }

            const asilEvrakOz = mikroAlimSatimYanitiListIlk(dataAlim);
            if (
              asilEvrakOz?.evrakno_seri ||
              asilEvrakOz?.evrakno_sira ||
              asilEvrakOz?.guid
            ) {
              console.log(
                "[AlimSatimEvragiKaydetV2] Bağlam → Masaüstü: Firma=" +
                `${FIRMA_KODU} FirmaNo=${String(firmaNoAlim)} Yıl=${String(cy)} MikroŞube=${String(mikroSubeNo)} · ` +
                `SERİ=${asilEvrakOz?.evrakno_seri || "?"} SIRA=${asilEvrakOz?.evrakno_sira || "?"} guid=${asilEvrakOz?.guid || "?"}`,
              );
              evrakOzetleri.push({
                firmaKodu: FIRMA_KODU,
                firmaNo: firmaNoAlim,
                calismaYili: cy,
                subeNo: mikroSubeNo,
                ...asilEvrakOz,
              });
            }
          }

          /** @type {unknown} */
          const birlesikYanit =
            tumYanitlar.length === 1
              ? /** @type {{ yanit?: unknown }} */ (tumYanitlar[0])?.yanit
              : tumYanitlar;

          alimSatimEvragi = {
            basarili: tumBasarili,
            yanit: birlesikYanit,
            cokluMikroSubeGrubu: grupAdet > 1,
            evrakOzetleri,
            ...(evrakOzetleri[0] ? { evrakOzeti: evrakOzetleri[0] } : {}),
            ...(!tumBasarili && {
              hata:
                ilkHata ||
                "AlımSatım evrakların bir veya daha fazlası başarısız.",
            }),
          };
        }
      } catch (alErr) {
        console.error(
          "\n!!!!!!!!!! [AlimSatimEvragiKaydetV2] İSTİSNA !!!!!!!!!!\n" +
          "URL: " +
          API_ALIM_SATIM_EVRAK_KAYDET_URL +
          "\n\nBODY (pretty):\n" +
          JSON.stringify(mikroLogGovdeSifreMaskele(alimDiagSonPayload ?? {}), null, 2) +
          "\n\nHata:",
          alErr,
          "\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n",
        );
        alimSatimEvragi = {
          basarili: false,
          hata:
            alErr instanceof Error ? alErr.message : String(alErr ?? "") ||
              "AlımSatım evrak bağlantı hatası.",
        };
      }
    }

    if (alimListeRaw.length === 0) {
      kabulTeshis.alimSatimOzeti = {
        cagrildi: false,
        mikroListeEvrakKolonuUyari: atlaGibKabul
          ? "GİB kabul atlandı; evrak İrsaliyedenFatura (irsaliyeli) veya AlımSatım (irsaliyesiz) ile oluşmalı."
          : "Yalnızca GİB kabul edildiği için Mikro gelen liste ekranında evrak seri/sıra boş kalabilir.",
        cozum:
          "İstemci gövdesine alimSatimEvraklari (cha_subeno vb.) gönderin veya irsaliye varsa İrsaliyedenFatura akışına güvenin.",
      };
    } else if (alimSatimEvragi) {
      const ozRaw = Array.isArray(alimSatimEvragi.evrakOzetleri)
        ? alimSatimEvragi.evrakOzetleri
        : [];
      kabulTeshis.alimSatimOzeti = {
        cagrildi: true,
        mikroKayitBasarili: !!alimSatimEvragi.basarili,
        hata: alimSatimEvragi.hata ?? null,
        evrakOzetAdet: ozRaw.length,
        evrakOzetleri: ozRaw.slice(0, 12).map((raw) => {
          if (!raw || typeof raw !== "object" || Array.isArray(raw))
            return {};
          const o = /** @type {Record<string, unknown>} */ (raw);
          const g = String(o.guid ?? "").trim();
          return {
            firmaNo: o.firmaNo ?? null,
            subeNo: o.subeNo ?? null,
            guidKisa: g ? `${g.slice(0, 10)}…` : "",
            evrakno_seri: String(o.evrakno_seri ?? "").trim() || null,
            evrakno_sira: String(o.evrakno_sira ?? "").trim() || null,
          };
        }),
        uyariParselAciklamasi: (() => {
          const y = alimSatimEvragi.yanit;
          const yanObj =
            y != null && typeof y === "object" && !Array.isArray(y) ? y : {};
          const mikroTamam = mikroSatirBasarili(yanObj);
          return alimSatimEvragi.basarili &&
            mikroTamam &&
            ozRaw.length === 0
            ? "İşlem tamam görünür fakat yanitta Data.list çıkarılamadı — evrak seri/sıra özeti eksik olabilir; tam yanit konsolda."
            : null;
        })(),
      };
    }

    console.log(
      `[ivmegida][gelen-kabul][${kabulKorelasyonId}] SONUÇ (kabulTeshis):`,
      JSON.stringify(kabulTeshis, null, 2),
    );

    let sonucBasarili = true;
    if (
      atlaGibKabul &&
      alimListeRaw.length > 0 &&
      alimSatimEvragi &&
      !alimSatimEvragi.basarili
    ) {
      sonucBasarili = false;
    }

    return res.json({
      basarili: sonucBasarili,
      yanit: data,
      kabulTeshis,
      sadeceEvrakModu: atlaGibKabul,
      ...(alimSatimEvragi ? { alimSatimEvragi } : {}),
      ...(!sonucBasarili &&
        alimSatimEvragi?.hata && {
        hata: String(alimSatimEvragi.hata),
      }),
    });
  } catch (err) {
    console.error("[ivmegida][gelen-kabul]", err);
    res.status(500).json({
      basarili: false,
      hata: err instanceof Error ? err.message : String(err ?? ""),
    });
  }
});

/**
 * Mikro IrsaliyedenFaturaOlusturmaV2 — XML’deki irsaliye numaraları (SERI-SIRA) ile irsaliyeyi alış faturasına çevirir.
 *
 * Gövde: kullaniciKodu, şifre, calismaYili, irsaliyeNos: string[],
 * opsiyonel: issueDateIso (YYYY-MM-DD), faturaTarihiDdMmYyyy (`dd.MM.yyyy`), faturaBelgeNo, faturaEvraknoSeri,
 * kapayanHesapKodu, `sthEvraktip`/`sth_evraktip` (bu endpointte zorunlu 13 olarak gönderilir),
 *
 * Mikro’nun beklediği evrak kimliği daima sth_* alanlarıdır. UBL/XML’deki «CBC-102735» gibi ticari seri‑sıra
 * çoğu kurulumda STOK_HAREKETLERI’ndeki evrak ile aynı olmaz → API «İrsaliye bulunamadı» döner.
 * Gerçek evrak için (önce geçerlisi kullanılır):
 * — `mikroIrsaliyeEvrakKimlikleri` veya `mikroIrsaliyeEvrakMap`: elle `sth_evrakno_seri/sira`
 * — **`/api/irsaliye-satirlari` ile aynı STOK_HAREKETLERI SqlVeri** (ticari yazımla `sth_belge_no` eşlemesi dahil).
 * Varsayılan açık: `IRSALIYEDEN_FATURA_STOK_HAREKET_COZ` ≠ `0`; kapatmak: `sthEvrakStokSqlCoz: false` veya env `…=0`.
 * — Ardından `E_IRSALIYE_DETAYLARI`: `IRSALIYEDEN_FATURA_EIRSAL_DETAY_COZ` ≠ `0` iken —
 * `eirKayitGuidMap` | `eirUuidMap` | `eirGibMap` ya da matbu metin. Kapatmak: `sthEvrakEirsalDetaydanCoz: false`.
 * En sonda doğrudan UBL/CBC dilimlemesi (**iç Mikro evrakından farklıysa işe yaramaz**).
 *
 * Çoklu irsaliye (V17.07A+): `irsaliyeNos[]` → tek istekte `evraklar[]`; kökte
 * `Carisi_Ayni_Olan_Irsaliyeleri_Birlestir: "true"` ve `Fatura_Evrakno_seri` (GİB seri).
 * Kapatmak: `cariIrsaliyeleriBirlestir: false` veya `IRSALIYEDEN_CARISI_AYNI_BIRLESTIR=0`.
 */
app.post("/api/mikro-jump-toplu-baglama", (req, res) => {
  try {
    const body = req.body || {};
    const ham = Array.isArray(body.faturalar) ? body.faturalar : [];
    const faturalar = ham
      .map((f) => ({
        gibIlkTarih: String(f?.gibIlkTarih ?? f?.gibTarihIlk ?? "").trim(),
        gibSonTarih: String(f?.gibSonTarih ?? f?.gibTarihSon ?? "").trim(),
        faturaBelgeNo: mikroFaturaBelgeNoBuyukHarf(
          f?.faturaBelgeNo ?? f?.faturaNo ?? f?.belgeNo ?? "",
        ),
      }))
      .filter((f) => f.gibIlkTarih && f.gibSonTarih && f.faturaBelgeNo);

    if (!faturalar.length) {
      return res.status(400).json({
        basarili: false,
        hata: "En az bir geçerli fatura gerekli (gibIlkTarih, gibSonTarih, faturaBelgeNo).",
      });
    }

    const yenidenBaslat = body.yenidenBaslat === true;
    const sadeceFiltre =
      body.sadeceFiltre === true || yenidenBaslat === true;
    /** @type {{ kapandi: boolean, onceCalisiyordu: boolean, hata?: string } | null} */
    let kapatSonuc = null;
    if (yenidenBaslat) {
      kapatSonuc = mikroJumpSureciniKapat();
      console.log(
        `[ivmegida][mikro-jump-toplu] Yeniden bağlama: Mikro Jump ${
          kapatSonuc.onceCalisiyordu
            ? kapatSonuc.kapandi
              ? "kapatıldı"
              : "kapatılamadı"
            : "zaten kapalıydı"
        }.`,
      );
      if (kapatSonuc.onceCalisiyordu && !kapatSonuc.kapandi) {
        return res.status(500).json({
          basarili: false,
          hata:
            kapatSonuc.hata ||
            "Mikro Jump kapatılamadı; bağlama yeniden başlatılmadı.",
          mikroKapatma: kapatSonuc,
        });
      }
      try {
        execSync(
          `powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Sleep -Milliseconds 1500"`,
          { windowsHide: true },
        );
      } catch {
        /* */
      }
    }

    const gorevId = crypto.randomUUID();
    const yazildi = mikroJumpTopluBaglamaGoreviYaz(gorevId, faturalar);
    if (!yazildi) {
      return res.status(500).json({
        basarili: false,
        hata: "Toplu Jump görev dosyası yazılamadı.",
      });
    }

    /**
     * Yeniden başlatmada kullanıcı testi gibi yalnızca bağlama:
     * Jump kapalıysa önce --force ile açılıp giriş yapılır (sadece-filtre Jump ister).
     * Bu yüzden yenidenBaslat → tam açılış + toplu bağlama.
     * sadeceFiltre (yenidenBaslat yok) → açık Jump üzerinde filtre/bağlama.
     */
    const mikroJump = mikroJumpAkisiniBaslat({
      topluBaglama: true,
      gorevId,
      force: yenidenBaslat === true,
      sadeceFiltre: sadeceFiltre && !yenidenBaslat,
    });

    if (mikroJump.baslatildi) {
      console.log(
        `[ivmegida][mikro-jump-toplu] Bağlama başlatıldı (pid=${String(mikroJump.pid ?? "?")}, gorev=${gorevId}, adet=${faturalar.length}` +
          `${yenidenBaslat ? ", yeniden=1" : ""}` +
          `${sadeceFiltre && !yenidenBaslat ? ", sadeceFiltre=1" : ""}).`,
      );
    } else {
      console.warn(
        `[ivmegida][mikro-jump-toplu] Başlatılamadı: ${String(mikroJump.hata ?? "bilinmeyen hata")}`,
      );
    }

    return res.json({
      basarili: mikroJump.baslatildi,
      mikroJump,
      gorevId,
      faturaAdet: faturalar.length,
      faturaNolar: faturalar.map((f) => f.faturaBelgeNo),
      yenidenBaslat,
      mikroKapatma: kapatSonuc,
      ...(mikroJump.baslatildi
        ? {}
        : { hata: mikroJump.hata || "Mikro Jump başlatılamadı." }),
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({
      basarili: false,
      hata: err instanceof Error ? err.message : String(err ?? ""),
    });
  }
});

app.post("/api/irsaliyeden-fatura-olustur", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    const sifre = body.sifre ?? "";
    const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;
    /** @type {string[]} */
    let irsaliyeNos = Array.isArray(body.irsaliyeNos)
      ? body.irsaliyeNos.map((x) => String(x ?? "").trim()).filter(Boolean)
      : [];

    function tarihDdMmYyCoz(isoDdMmYyHam) {
      const t = String(isoDdMmYyHam ?? "").trim();
      if (/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(t)) return t;
      return isoYmdDdMmYyTr(isoDdMmYyHam ?? body.issueDateIso);
    }

    const tarihFatura = tarihDdMmYyCoz(
      body.faturaTarihiDdMmYyyy ??
      body.Fatura_Tarihi ??
      body.issueDateIso,
    );

    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }
    if (!irsaliyeNos.length) {
      irsaliyeNos = [];
      const tek = String(body.irsaliyeNo ?? "").trim();
      if (tek) irsaliyeNos = [tek];
    }
    if (irsaliyeNos.length === 0) {
      return res.status(400).json({
        basarili: false,
        hata: "En az bir irsaliyeNo veya irsaliyeNos[] gerekli.",
      });
    }

    const topluKabulAkisi = body.topluKabulAkisi === true;
    /**
     * Mikro Jump artık istek başında AÇILMAZ. Evrak oluşmazsa uygulamanın
     * gereksiz açılmaması için, başarı (`ok`) doğrulandıktan sonra doğrudan modda
     * başlatılır. Böylece «evrak oluşmazsa Mikro Jump açılmaz» kuralı sağlanır.
     * @type {string | null}
     */
    let mikroJumpGorevId = null;
    /** @type {{ baslatildi: boolean, pid?: number, hata?: string, gorevId?: string } | null} */
    let mikroJumpBaslatma = null;

    const firmaNoIf = Number(body.firmaNo ?? body.FirmaNo ?? envInt("MIKRO_FIRMA_NO", 0)) || 0;
    /** Kullanıcı talebi: IrsaliyedenFaturaOlusturmaV2 için sth_evraktip daima 13. */
    const sthEvraktipZorunlu = 13;
    const sthNormIade = Number(body.sthNormalIade ?? body.sth_normal_iade ?? 0) || 0;
    const faturaTipi = Number(body.faturaTipi ?? body.Fatura_Tipi ?? 0) || 0;
    const tevkifat = String(body.tevkifatUygulama ?? body.Tevkifat_Uygulama ?? "0");

    const kapVars = String(
      body.kapayanHesapKodu ??
      body.Kapayan_Hesap_Kodu ??
      process.env.IRSALIYEDEN_FATURA_KAPAYAN_CARI ??
      ALIM_SATIM_CARI_KOD,
    ).trim();
    const belNo = mikroFaturaBelgeNoBuyukHarf(
      body.faturaBelgeNo ?? body.Fatura_Belge_No ?? "",
    );
    const gibEvrakCoz = gibFaturaNoEvrakKimligiCoz(belNo);
    const serVars = String(
      body.faturaEvraknoSeri ??
      body.Fatura_Evrakno_seri ??
      gibEvrakCoz?.seri ??
      process.env.IRSALIYEDEN_FATURA_EVRAK_SERI ??
      "",
    ).trim();
    const siraGovde = Number(
      body.faturaEvraknoSira ?? body.Fatura_Evrakno_sira ?? NaN,
    );

    // const bagGuidGovde = guidStringTemizleVeDogrula(
    //   body.baglantiliHareketGuid ?? body.sth_Guid ?? body.evrakGuid ?? "",
    // );

    const evrakMapHam =
      body.mikroIrsaliyeEvrakMap && typeof body.mikroIrsaliyeEvrakMap === "object"
        ? /** @type {Record<string, unknown>} */ (body.mikroIrsaliyeEvrakMap)
        : null;
    const evrakArrHam = Array.isArray(body.mikroIrsaliyeEvrakKimlikleri)
      ? body.mikroIrsaliyeEvrakKimlikleri
      : null;

    const eirsaliyeDetayCozulsunMu =
      body.sthEvrakEirsalDetaydanCoz !== false &&
      String(
        process.env.IRSALIYEDEN_FATURA_EIRSAL_DETAY_COZ ?? "1",
      ).trim() !== "0";

    const irsaliyeStokHareketEvragiCozulsunMu =
      body.sthEvrakStokSqlCoz !== false &&
      String(
        process.env.IRSALIYEDEN_FATURA_STOK_HAREKET_COZ ?? "1",
      ).trim() !== "0";

    const eirKayitGuidMap =
      body.eirKayitGuidMap &&
        typeof body.eirKayitGuidMap === "object" &&
        !Array.isArray(body.eirKayitGuidMap)
        ? /** @type {Record<string, unknown>} */ (body.eirKayitGuidMap)
        : {};

    const eirUuidMapHam =
      body.eirUuidMap &&
        typeof body.eirUuidMap === "object" &&
        !Array.isArray(body.eirUuidMap)
        ? /** @type {Record<string, unknown>} */ (body.eirUuidMap)
        : {};

    const eirGibMapHam =
      body.eirGibMap &&
        typeof body.eirGibMap === "object" &&
        !Array.isArray(body.eirGibMap)
        ? /** @type {Record<string, unknown>} */ (body.eirGibMap)
        : {};

    const ezPozF = Number(body.eirPozisyon);
    const eirSqlPozisyonClause = Number.isFinite(ezPozF)
      ? ` AND eir_pozisyon = ${Math.trunc(ezPozF)}`
      : " AND eir_pozisyon = 1";

    const ezTipF = Number(body.eirTipi ?? body.EIR_TIPI);
    const eirSqlTipClause = Number.isFinite(ezTipF)
      ? ` AND eir_tipi = ${Math.trunc(ezTipF)}`
      : "";

    const eirSqlFirmaClause =
      firmaNoIf > 0 ? ` AND eir_firma_no = ${Math.trunc(firmaNoIf)}` : "";

    const mikroSqlGovdeSablon = {
      ApiKey: API_KEY || "",
      CalismaYili: cy,
      FirmaKodu: FIRMA_KODU,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
    };

    const sqlBlokOrtakEir = {
      mikroGovde: mikroSqlGovdeSablon,
      firmaClause: eirSqlFirmaClause,
      pozisyonClause: eirSqlPozisyonClause,
      tipClause: eirSqlTipClause,
      kosulParantezIcinde: "",
    };

    /** @type {{ irsaliyeMatni: string, kaynak: string, seri?: string, sira?: unknown, sth_evraktip?: number }[]} */
    const irsaliyeEvrakOzetiListe = [];

    /** @type {{ raw: string, seri: string, sira: number }[]} */
    const parsedIrsaliyeListe = irsaliyeNos
      .map((raw) => {
        const p = irsaliyeSeriSiraParse(raw);
        return p ? { raw, seri: p.seri, sira: p.sira } : null;
      })
      .filter(Boolean);

    /** @type {Map<string, { seri: string, sira: number, sth_evraktip?: number, kaynak: string }>} */
    let sqlKimlikMap = new Map();
    /** @type {Record<string, unknown>[]} */
    let sqlHamSatirlarBatch = [];
    if (irsaliyeStokHareketEvragiCozulsunMu && parsedIrsaliyeListe.length > 0) {
      try {
        const twinBatch = await irsaliyeParsedListStokHareketSqlVeriTwinCalistir(
          mikroSqlGovdeSablon,
          parsedIrsaliyeListe,
          {
            evrakTipIn: body.irsaliyeSqlEvrakTipIn ?? body.evrakTipIn,
            sthFirmano: body.sthFirmano,
            sthSubeno: body.sthSubeno,
            ...(typeof body.irsaliyeSqlBelgeNoEsle === "boolean"
              ? { belgeNoEsle: body.irsaliyeSqlBelgeNoEsle }
              : {}),
          },
        );
        sqlHamSatirlarBatch = twinBatch.picked?.hamSatirlar ?? [];
        sqlKimlikMap = irsaliyeStokSqlKimlikMapOlustur(
          parsedIrsaliyeListe,
          sqlHamSatirlarBatch,
        );
        if (sqlKimlikMap.size > 0) {
          console.log(
            `[ivmegida][irsaliyeden-fatura] Toplu Sql evrak eşlemesi: ${sqlKimlikMap.size}/${parsedIrsaliyeListe.length} irsaliye.`,
          );
        }
      } catch (_eBatch) {
        /* tek tek çözüme düş */
      }
    }

    /**
     * ÖN KONTROL — Faturalaştırmadan ÖNCE gerçek STOKLAR doğrulaması.
     * Yerel stok tamponu bayat olabildiğinden (örn. «0134» tamponda var ama
     * Mikro STOKLAR’da yok), faturalaştırma yarıda kesilip kısmi evrak oluşuyordu.
     * Burada tüm irsaliye kodlarını gerçek STOKLAR’da doğrulayıp, eksik kart varsa
     * faturalaştırmayı HİÇ başlatmadan net bir hata döndürüyoruz (Jump da açılmaz).
     */
    const stokOnKontrolAktif =
      body.stokOnKontrol !== false &&
      irsaliyeStokHareketEvragiCozulsunMu &&
      sqlHamSatirlarBatch.length > 0;
    if (stokOnKontrolAktif) {
      /** @type {{ siraNo: number, stokKodu: string, miktar: number }[]} */
      const onKontrolSatirlar = sqlHamSatirlarBatch
        .map((r, i) => {
          const rr = /** @type {Record<string, unknown>} */ (r);
          return {
            siraNo: Number.isFinite(Number(rr.sth_satirno))
              ? Number(rr.sth_satirno)
              : i,
            stokKodu: String(rr.sth_stok_kod ?? "").trim(),
            miktar: Number(rr.sth_miktar) || 0,
          };
        })
        .filter((r) => r.stokKodu);
      const onKontrolKodlar = [
        ...new Set(onKontrolSatirlar.map((r) => r.stokKodu)),
      ];
      if (onKontrolKodlar.length) {
        try {
          const mevcut = await mikroStokMuhTeshisSql(
            mikroSqlGovdeSablon,
            onKontrolKodlar,
          );
          const mevcutSet = new Set(
            mevcut.map((m) => String(m.sto_kod ?? "").trim()).filter(Boolean),
          );
          /** Kart açılmayan kalemler (palet/sunta + istemci muaf: kasa rulosu vb.) ön kontrolden çıkar. */
          /** @type {Set<string>} */
          const muafSet = new Set();
          const muafHam = body.stokOnKontrolMuafKodlar ?? body.stokKartEngelMuafKodlar;
          if (Array.isArray(muafHam)) {
            for (const ham of muafHam) {
              for (const v of stokKoduEslestirmeVaryantlari(String(ham ?? ""))) {
                if (v) muafSet.add(v);
              }
            }
          }
          /**
           * @param {string} kod
           */
          const stokOnKontrolMuafMi = (kod) => {
            if (stokKartAcmaEngelliMi(kod)) return true;
            for (const v of stokKoduEslestirmeVaryantlari(kod)) {
              if (muafSet.has(v)) return true;
            }
            return false;
          };
          const eksikKodlarHam = onKontrolKodlar.filter((k) => !mevcutSet.has(k));
          const muafAtlanan = eksikKodlarHam.filter((k) => stokOnKontrolMuafMi(k));
          const eksikKodlar = eksikKodlarHam.filter((k) => !stokOnKontrolMuafMi(k));
          if (muafAtlanan.length) {
            console.warn(
              `[ivmegida][irsaliyeden-fatura] ÖN KONTROL — kart açılmayan / muaf stok(lar) atlandı (faturalaştırma devam): ${muafAtlanan.join(", ")}`,
            );
          }
          if (eksikKodlar.length) {
            const eksikSet = new Set(eksikKodlar);
            const eksikSatirlar = onKontrolSatirlar
              .filter((r) => eksikSet.has(r.stokKodu))
              .sort((a, b) => a.siraNo - b.siraNo);
            console.warn(
              `[ivmegida][irsaliyeden-fatura] ÖN KONTROL — STOKLAR’da olmayan kart(lar): ${eksikKodlar.join(", ")} → faturalaştırma BAŞLATILMADI (Mikro Jump açılmaz).`,
            );
            for (const s of eksikSatirlar) {
              console.warn(
                `   • satır #${s.siraNo} · stok kod: ${s.stokKodu} · miktar: ${s.miktar}`,
              );
            }
            return res.json({
              basarili: false,
              stokKartiEksik: true,
              hata:
                `Faturalaştırma başlatılmadı: ${eksikKodlar.length} stok kartı Mikro STOKLAR’da yok (${eksikKodlar.join(", ")}). ` +
                "Bu kart(lar) açılmadan irsaliye faturalaştırılamaz.",
              irsaliyedenTeshis: {
                stokKartiEksik: true,
                bulunamayanStoklar: eksikKodlar,
                bulunamayanStokSatirlari: eksikSatirlar,
                faturalastirilamayanSatirlar: eksikSatirlar.map((s) => ({
                  ...s,
                  neden: "stok_karti_yok",
                })),
                onKontrol: true,
                onKontrolMuafAtlanan: muafAtlanan,
              },
              mikroJump: {
                baslatildi: false,
                atlandi: true,
                neden: "stok_karti_yok_on_kontrol",
              },
            });
          }
        } catch (_eOn) {
          /* ön kontrol yapılamazsa normal akışa devam (Mikro yine de reddeder) */
        }
      }
    }

    // const baglantiliHareketGuid =
    //   bagGuidGovde || irsaliyeStokSqlIlkSthGuid(sqlHamSatirlarBatch);
    // let baglantiFaturaKaynak = null;
    // if (baglantiliHareketGuid) {
    //   const bh = await mikroBaglantiliHareketFoyuSorgula(
    //     mikroSqlGovdeSablon,
    //     baglantiliHareketGuid,
    //     { firmaNo: firmaNoIf > 0 ? firmaNoIf : undefined },
    //   );
    //   if (bh.basarili && bh.fatura) baglantiFaturaKaynak = bh.fatura;
    // }

    const faturaEvrakSira =
      Number.isFinite(siraGovde) && siraGovde > 0
        ? Math.trunc(siraGovde)
        : 0;

    const evrakSiraKaynak =
      Number.isFinite(siraGovde) && siraGovde > 0 ? "istemci_govde" : "yok";

    if (belNo) {
      if (faturaEvrakSira > 0) {
        console.log(
          `[ivmegida][irsaliyeden-fatura] ${belNo} → Fatura_Evrakno SERİ=${serVars || gibEvrakCoz?.seri || ""} SIRA=${String(faturaEvrakSira)} (${evrakSiraKaynak}).`,
        );
      } else if (gibEvrakCoz) {
        console.log(
          `[ivmegida][irsaliyeden-fatura] ${belNo} → GİB seri «${gibEvrakCoz.seri}»; Fatura_Evrakno_sira gönderilmiyor (GİB son 5 rakam API’de geçersiz).`,
        );
      }
    }

    /**
     * @param {unknown} raw
     * @returns {{ seri: string, sira: number } | null}
     */
    function mikroEvrakKimligiCoz(raw) {
      if (raw == null || typeof raw !== "object" || Array.isArray(raw))
        return null;
      const o = /** @type {Record<string, unknown>} */ (raw);
      const seri = String(
        o.sth_evrakno_seri ?? o.seri ?? o.Seri ?? "",
      ).trim();
      const sira = Number(o.sth_evrakno_sira ?? o.sira ?? o.Sira);
      if (!seri || !Number.isFinite(sira) || sira < 0) return null;
      return { seri, sira };
    }

    const faturaSeriOrtak = serVars || gibEvrakCoz?.seri || "";

    /** @type {Record<string, unknown>[]} */
    const evraklar = [];
    for (let idx = 0; idx < irsaliyeNos.length; idx++) {
      const ham = irsaliyeNos[idx];
      let seriUst;
      let siraUst;
      /** @type {string} */
      let kullanilanKaynak = "";
      /** Sql stok satırından türeyen tip; gövde veya fallback ile ezilir */
      /** @type {number} */
      let sqlKaynakliHamStEt = NaN;

      const mapten =
        evrakMapHam && Object.prototype.hasOwnProperty.call(evrakMapHam, ham)
          ? mikroEvrakKimligiCoz(evrakMapHam[ham])
          : null;
      const diziden =
        evrakArrHam && idx < evrakArrHam.length
          ? mikroEvrakKimligiCoz(evrakArrHam[idx])
          : null;
      const yerel = mapten || diziden;

      if (yerel) {
        seriUst = yerel.seri;
        siraUst = yerel.sira;
        kullanilanKaynak = "manuel_mikro_map";
      } else {
        let icEvrakBulundu = false;
        const parsedHamMetin = irsaliyeSeriSiraParse(ham);

        const batchten = sqlKimlikMap.get(ham);
        if (batchten) {
          seriUst = batchten.seri;
          siraUst = batchten.sira;
          kullanilanKaynak = batchten.kaynak;
          if (batchten.sth_evraktip != null)
            sqlKaynakliHamStEt = batchten.sth_evraktip;
          icEvrakBulundu = true;
        }

        if (irsaliyeStokHareketEvragiCozulsunMu && parsedHamMetin && !icEvrakBulundu) {
          try {
            const twin = await irsaliyeParsedListStokHareketSqlVeriTwinCalistir(
              mikroSqlGovdeSablon,
              [
                {
                  raw: ham,
                  seri: parsedHamMetin.seri,
                  sira: parsedHamMetin.sira,
                },
              ],
              {
                evrakTipIn:
                  body.irsaliyeSqlEvrakTipIn ?? body.evrakTipIn,
                sthFirmano: body.sthFirmano,
                sthSubeno: body.sthSubeno,
                ...(typeof body.irsaliyeSqlBelgeNoEsle === "boolean"
                  ? { belgeNoEsle: body.irsaliyeSqlBelgeNoEsle }
                  : {}),
              },
            );
            const st0 = twin.picked?.satirlar?.[0];
            if (st0 && typeof st0 === "object") {
              const go = /** @type {Record<string, unknown>} */ (st0);
              const iSer = String(go.sth_evrakno_seri ?? "").trim();
              const iSir = Number(go.sth_evrakno_sira);
              if (iSer && Number.isFinite(iSir)) {
                seriUst = iSer;
                siraUst = iSir;
                kullanilanKaynak = "sql_stok_hareketleri";
                const et = Number(go.sth_evraktip);
                if (Number.isFinite(et)) sqlKaynakliHamStEt = Math.trunc(et);
                icEvrakBulundu = true;
              }
            }
          } catch (_eSh) {
            /* sth_belge_no / süzgeç farkında sessiz düşüş */
          }
        }

        if (eirsaliyeDetayCozulsunMu && !icEvrakBulundu) {
          /** @type {{ byKayitGuid?: string, byUuid?: string, gib?: { seri: string; sira: number } }} */
          const hariciKimlik = {};
          const kg = String(eirKayitGuidMap[ham] ?? "").trim();
          if (kg) hariciKimlik.byKayitGuid = kg;

          const uu = String(eirUuidMapHam[ham] ?? "").trim();
          if (uu) hariciKimlik.byUuid = uu;

          const gibHam = eirGibMapHam[ham];
          if (gibHam && typeof gibHam === "object" && !Array.isArray(gibHam)) {
            const go = /** @type {Record<string, unknown>} */ (gibHam);
            const gser = String(
              go.gibSeri ?? go.eir_gib_seri ?? go.seri ?? "",
            ).trim();
            const gsiraVal = Number(
              go.gibSira ?? go.eir_gib_sira ?? go.sira ?? NaN,
            );
            if (gser && Number.isFinite(gsiraVal)) {
              hariciKimlik.gib = {
                seri: gser,
                sira: gsiraVal,
              };
            }
          }

          try {
            const coz = await mikroEIrsaliyeDetayCozTekIrsaliye(
              sqlBlokOrtakEir,
              ham,
              hariciKimlik,
            );
            if (coz.ok && coz.evrak) {
              seriUst = coz.evrak.seri;
              siraUst = coz.evrak.sira;
              kullanilanKaynak = String(coz.cozMetodu ?? "e_ir_detay");
              icEvrakBulundu = true;
            }
          } catch (_eCz) {
            /* E_IR… SqlVeri hatası */
          }
        }

        if (!icEvrakBulundu) {
          if (!parsedHamMetin) {
            return res.status(400).json({
              basarili: false,
              hata: `İrsaliye numarası ayrıştırılamadı («${ham}»). Beklenen örnek: SERİ-SIRA (örn. CBC-99214). Elle evrak nesneleri veya eşleme öbekleri gönderilebilir.`,
            });
          }
          seriUst = parsedHamMetin.seri;
          siraUst = parsedHamMetin.sira;
          kullanilanKaynak =
            kullanilanKaynak || "xml_metin_fallback_sth_placeholder";
        }
      }

      const kalemHamStEt = sthEvraktipZorunlu;

      irsaliyeEvrakOzetiListe.push({
        irsaliyeMatni: ham,
        kaynak: kullanilanKaynak,
        sth_evrakno_seri: seriUst,
        sth_evrakno_sira: siraUst,
        sth_evraktip: kalemHamStEt,
      });

      /** Kullanıcı talebi: Fatura_Evrakno_seri yalnızca kökte gönderilir (evrak satırında değil). */
      /** @type {Record<string, unknown>} */
      const sat = {
        sth_evrakno_seri: seriUst,
        sth_evrakno_sira: siraUst,
        sth_evraktip: kalemHamStEt,
        sth_normal_iade: sthNormIade,
        Fatura_Tipi: faturaTipi,
        Kapayan_Hesap_Kodu: kapVars,
        Fatura_Belge_No: belNo,
        Fatura_Tarihi: tarihFatura,
        Tevkifat_Uygulama: tevkifat,
      };
      evraklar.push(sat);
    }

    const cokluIrsaliye = evraklar.length > 1;
    const carisiAyniBirlestir = mikroIrsaliyeCarisiAyniBirlestirAktifMi(
      evraklar.length,
      body,
    );
    const faturaSeriKok = faturaSeriOrtak;

    if (carisiAyniBirlestir && cokluIrsaliye) {
      console.log(
        `[ivmegida][irsaliyeden-fatura] Çoklu irsaliye (${evraklar.length}) → tek fatura; Carisi_Ayni_Olan_Irsaliyeleri_Birlestir=true.`,
      );
    }

    /** @type {Record<string, unknown>} */
    const mikroUst = {
      ApiKey: API_KEY || "",
      FirmaKodu: FIRMA_KODU,
      FirmaNo: firmaNoIf,
      CalismaYili: cy,
      KullaniciKodu: kullaniciKodu,
      Sifre: buildPasswordHash(sifre),
      evraklar,
      ...(carisiAyniBirlestir
        ? { Carisi_Ayni_Olan_Irsaliyeleri_Birlestir: "true" }
        : {}),
      ...(faturaSeriKok ? { Fatura_Evrakno_seri: faturaSeriKok } : {}),
      ...(faturaEvrakSira > 0
        ? { Fatura_Evrakno_sira: String(faturaEvrakSira) }
        : {}),
    };

    const payload = { Mikro: mikroUst };
    const payloadHam = JSON.stringify(payload);

    console.log(
      "\n========== [IrsaliyedenFaturaOlusturmaV2] İSTEK ==========\n" +
      "URL: " +
      API_IRSALIYEDEN_FATURA_OLUSTUR_URL +
      "\n\nBODY (pretty):\n" +
      JSON.stringify(payload, null, 2) +
      "\n============================================================\n",
    );

    const upstream = await fetch(API_IRSALIYEDEN_FATURA_OLUSTUR_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, */*",
      },
      body: payloadHam,
    });

    const text = await upstream.text();
    /** @type {unknown} */
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    console.log(
      "\n---------- [IrsaliyedenFaturaOlusturmaV2] YANIT ----------\n" +
      `HTTP: ${upstream.status} ${upstream.statusText}\n\n` +
      (typeof data === "object" && data
        ? JSON.stringify(data, null, 2)
        : String(text)) +
      "\n-----------------------------------------------------------\n",
    );

    if (!upstream.ok) {
      if (mikroJumpGorevId) mikroJumpFiltreSinyaliIptal(mikroJumpGorevId);
      return res.status(502).json({
        basarili: false,
        hata:
          "IrsaliyedenFaturaOlusturma isteği HTTP başarısız. API_IRSALIYEDEN_FATURA_OLUSTUR_URL adresini kontrol edin.",
        yanit: data,
      });
    }

    const irOz = mikroIrsaliyedenFaturaYanitCoz(data, irsaliyeNos);
    const ok = irOz.basarili;

    /** 153 teşhisi: irsaliye Sql’inden stok kodları → STOKLAR sto_muh_kod */
    let stokMuhTeshis = [];
    if (!ok && irOz.hesapKayitYapilamaz && irsaliyeStokHareketEvragiCozulsunMu) {
      try {
        const twin = await irsaliyeParsedListStokHareketSqlVeriTwinCalistir(
          mikroSqlGovdeSablon,
          irsaliyeNos
            .map((raw) => {
              const p = irsaliyeSeriSiraParse(raw);
              return p ? { raw, seri: p.seri, sira: p.sira } : null;
            })
            .filter(Boolean),
          {
            evrakTipIn: body.irsaliyeSqlEvrakTipIn ?? body.evrakTipIn,
            sthFirmano: body.sthFirmano,
            sthSubeno: body.sthSubeno,
          },
        );
        const kodlar = (twin.picked?.hamSatirlar ?? [])
          .map((r) => String(/** @type {Record<string, unknown>} */(r).sth_stok_kod ?? "").trim())
          .filter(Boolean);
        stokMuhTeshis = await mikroStokMuhTeshisSql(mikroSqlGovdeSablon, kodlar);
        if (stokMuhTeshis.length) {
          console.warn(
            "[ivmegida][irsaliyeden-fatura] 153 teşhis — irsaliye stok muhasebe:",
            JSON.stringify(stokMuhTeshis, null, 2),
          );
        }
      } catch (_t153) { }
    }

    /**
     * «Stok kodu bulunamadı» teşhisi: irsaliyedeki tüm kodları STOKLAR’da kontrol
     * et; Mikro yanıtı yalnızca ilk eksik kodu yazdığı için eksiklerin tamamını
     * (kart açılmamış kalemler) burada topla ve terminale + yanıta yaz.
     */
    let bulunamayanStoklar = [];
    /** @type {{ siraNo: number, stokKodu: string, stokAdi?: string, miktar: number, neden?: string }[]} */
    let bulunamayanStokSatirlari = [];
    let faturalastirilamayanSatirlar = [];
    if (
      (irOz.stokKoduBulunamadi || irOz.kismiSatirKayit) &&
      irsaliyeStokHareketEvragiCozulsunMu
    ) {
      try {
        const twin = await irsaliyeParsedListStokHareketSqlVeriTwinCalistir(
          mikroSqlGovdeSablon,
          irsaliyeNos
            .map((raw) => {
              const p = irsaliyeSeriSiraParse(raw);
              return p ? { raw, seri: p.seri, sira: p.sira } : null;
            })
            .filter(Boolean),
          {
            evrakTipIn: body.irsaliyeSqlEvrakTipIn ?? body.evrakTipIn,
            sthFirmano: body.sthFirmano,
            sthSubeno: body.sthSubeno,
          },
        );
        /** @type {Record<string, unknown>[]} irsaliye ham satırları (satır bazında) */
        const hamSatirlar = /** @type {Record<string, unknown>[]} */ (
          twin.picked?.hamSatirlar ?? []
        );
        const irsaliyeKodlar = [
          ...new Set(
            hamSatirlar
              .map((r) => String(r.sth_stok_kod ?? "").trim())
              .filter(Boolean),
          ),
        ];
        if (irsaliyeKodlar.length) {
          const mevcut = await mikroStokMuhTeshisSql(
            mikroSqlGovdeSablon,
            irsaliyeKodlar,
          );
          const mevcutSet = new Set(
            mevcut.map((m) => String(m.sto_kod ?? "").trim()).filter(Boolean),
          );
          bulunamayanStoklar = irsaliyeKodlar.filter((k) => !mevcutSet.has(k));

          const stoIsimMap = new Map(
            mevcut.map((m) => [String(m.sto_kod ?? "").trim(), String(m.sto_isim ?? "").trim()]),
          );

          /** Sıralı irsaliye satırları */
          const siraliSatirlar = hamSatirlar
            .map((r, i) => ({
              siraNo: Number.isFinite(Number(r.sth_satirno))
                ? Number(r.sth_satirno)
                : i,
              stokKodu: String(r.sth_stok_kod ?? "").trim(),
              miktar: Number(r.sth_miktar) || 0,
            }))
            .filter((r) => r.stokKodu)
            .sort((a, b) => a.siraNo - b.siraNo);

          /** Eksik stok kartı olan satırlar */
          const eksikSet = new Set(bulunamayanStoklar);
          const kartEksikSatirlar = siraliSatirlar
            .filter((r) => eksikSet.has(r.stokKodu))
            .map((r) => ({
              ...r,
              stokAdi: "",
              neden: "stok_karti_yok",
            }));

          /**
           * Mikro kısmi kayıt (örn. 37/42): genelde hata satırından itibaren kalan
           * satırlar faturalaştırılmaz — stok kartı olsa bile listeye al.
           */
          const kaydedilen = Math.max(0, Number(irOz.satirKayit) || 0);
          const toplam = Math.max(
            siraliSatirlar.length,
            Number(irOz.toplamKayit) || 0,
          );
          const eksikAdet = Math.max(0, toplam - kaydedilen);
          const kismiSatirlar =
            irOz.kismiSatirKayit && eksikAdet > 0
              ? siraliSatirlar.slice(-eksikAdet).map((r) => ({
                  ...r,
                  stokAdi: stoIsimMap.get(r.stokKodu) || "",
                  neden: eksikSet.has(r.stokKodu)
                    ? "stok_karti_yok"
                    : "kismi_kayit",
                }))
              : [];

          faturalastirilamayanSatirlar =
            kismiSatirlar.length > 0 ? kismiSatirlar : kartEksikSatirlar;
          bulunamayanStokSatirlari = faturalastirilamayanSatirlar;

          console.warn(
            `[ivmegida][irsaliyeden-fatura] Stok kartı bulunamayan kod (${bulunamayanStoklar.length} kod / ${kartEksikSatirlar.length} satır / toplam ${siraliSatirlar.length} satır):`,
            bulunamayanStoklar.length ? bulunamayanStoklar.join(", ") : "(STOKLAR taramasında eksik görünmedi)",
          );
          if (irOz.kismiSatirKayit && kismiSatirlar.length) {
            console.warn(
              `[ivmegida][irsaliyeden-fatura] Mikro kısmi kayıt — faturalaştırılamayan ${kismiSatirlar.length} satır (${kaydedilen}/${toplam} kaydedildi):`,
            );
          }
          if (faturalastirilamayanSatirlar.length) {
            console.warn(
              "[ivmegida][irsaliyeden-fatura] Faturalaştırılamayan satırlar:",
            );
            for (const s of faturalastirilamayanSatirlar) {
              const ad = s.stokAdi ? ` · ${s.stokAdi}` : "";
              const neden =
                s.neden === "stok_karti_yok"
                  ? " (stok kartı yok)"
                  : s.neden === "kismi_kayit"
                    ? " (kısmi kayıt — kart var)"
                    : "";
              console.warn(
                `   • satır #${s.siraNo} · stok kod: ${s.stokKodu}${ad} · miktar: ${s.miktar}${neden}`,
              );
            }
          }
          if (irOz.mesajdakiEksikStokKodlari?.length) {
            console.warn(
              "[ivmegida][irsaliyeden-fatura] Mikro mesajındaki eksik kod(lar):",
              irOz.mesajdakiEksikStokKodlari.join(", "),
            );
          }
        }
      } catch (_tStok) { }
    }
    /** @type {Record<string, unknown> | undefined} */
    const r0 =
      typeof data === "object" &&
        data &&
        Array.isArray(/** @type {{ result?: unknown[] }} */(data).result)
        ? /** @type {{ result: Record<string, unknown>[] }} */ (
          data
        ).result[0]
        : undefined;
    /** İrsaliyeden fatura bazen AlimSatim ile benzer liste döner — aynı ayrıştırıcıyı dene */
    const ilkOz = mikroAlimSatimYanitiListIlk(data);
    const evrakOzetleri = mikroYanitEvrakListesi(data);

    /** @type {{ kaydedildi: boolean, hata?: string, guid?: string } | null} */
    let evrakDbKayit = null;
    if (ok && !topluKabulAkisi) {
      if (evrakOzetleri.length === 0) {
        evrakDbKayit = {
          kaydedildi: false,
          hata:
            "API yanıtında result[0].Data.list içinde guid bulunamadı; DB kaydı atlandı.",
        };
      } else {
        /** @type {string[]} */
        const kaydedilenGuidler = [];
        try {
          for (const oz of evrakOzetleri) {
            kabulEvrakKaydet({
              kullanici_kodu: kullaniciKodu,
              kaynak_endpoint: "IrsaliyedenFaturaOlusturmaV2",
              evrak_guid: oz.guid,
              evrakno_seri: oz.evrakno_seri,
              evrakno_sira: oz.evrakno_sira,
              fatura_belge_no: belNo,
              irsaliyeNos,
            });
            kaydedilenGuidler.push(oz.guid);
          }
          evrakDbKayit = {
            kaydedildi: true,
            adet: kaydedilenGuidler.length,
            guidler: kaydedilenGuidler,
          };
        } catch (dbErr) {
          evrakDbKayit = {
            kaydedildi: false,
            hata: dbErr instanceof Error ? dbErr.message : String(dbErr ?? ""),
          };
        }
      }
    } else if (ok && topluKabulAkisi) {
      evrakDbKayit = {
        kaydedildi: false,
        atlandi: true,
        neden: "toplu_kabul_akisi",
      };
    }

    /**
     * Mikro Jump yalnızca evrak TAM oluştuysa açılır. Mikro bazen kısmi kayıtta
     * veya «İrsaliye Bulunamadı» metninde StatusCode 200 / IsError false döner;
     * kaydedilen evrak yokken Jump AÇILMAMALI.
     */
    const evrakTamOlustu =
      ok &&
      irOz.evrakOlustu === true &&
      Number(irOz.evrakKayit) >= 1 &&
      Number(irOz.satirKayit) >= 1 &&
      !irOz.kismiSatirKayit &&
      !irOz.stokKoduBulunamadi &&
      !irOz.irsaliyeBulunamadi &&
      (irOz.irsaliyeFaturalastirilamadi?.length ?? 0) === 0 &&
      !irOz.hedefIrsaliyeBasarisiz;

    /** @type {{ baslatildi: boolean, pid?: number, hata?: string, gorevId?: string, filtreSinyali?: boolean, atlandi?: boolean, neden?: string } | null} */
    let mikroJumpSonuc = mikroJumpBaslatma;
    if (evrakTamOlustu && !topluKabulAkisi) {
      // Evrak TAM oluştu — Mikro Jump'ı ancak ŞİMDİ doğrudan modda aç ve filtrele.
      const gibIlkTarih = String(
        body.gibIlkTarih ?? body.gibTarihIlk ?? "",
      ).trim();
      const gibSonTarih = String(
        body.gibSonTarih ?? body.gibTarihSon ?? "",
      ).trim();
      mikroJumpBaslatma = mikroJumpAkisiniBaslat({
        gibIlkTarih,
        gibSonTarih,
        faturaBelgeNo: belNo,
      });
      mikroJumpSonuc = {
        ...mikroJumpBaslatma,
        filtreSinyali: mikroJumpBaslatma.baslatildi,
      };
      if (mikroJumpBaslatma.baslatildi) {
        console.log(
          `[ivmegida][irsaliyeden-fatura] Evrak oluştu — Mikro Jump açılıyor (pid=${String(mikroJumpBaslatma.pid ?? "?")}` +
            `${belNo ? `, belge=${belNo}` : ""}` +
            `${gibIlkTarih && gibSonTarih ? `, tarih=${gibIlkTarih}–${gibSonTarih}` : ""}).`,
        );
      } else {
        console.warn(
          `[ivmegida][irsaliyeden-fatura] Mikro Jump başlatılamadı: ${String(mikroJumpBaslatma.hata ?? "bilinmeyen hata")}`,
        );
      }
    } else if (!evrakTamOlustu && !topluKabulAkisi) {
      const neden = irOz.irsaliyeBulunamadi
        ? "irsaliye_bulunamadi"
        : !ok || !irOz.evrakOlustu || Number(irOz.evrakKayit) < 1
          ? "evrak_olusmadi"
          : irOz.kismiSatirKayit
            ? "kismi_kayit"
            : (irOz.irsaliyeFaturalastirilamadi?.length ?? 0) > 0 ||
                irOz.hedefIrsaliyeBasarisiz
              ? "irsaliye_faturalastirilamadi"
              : irOz.stokKoduBulunamadi
                ? "stok_karti_yok"
                : "evrak_tam_olusmadi";
      mikroJumpSonuc = { baslatildi: false, atlandi: true, neden };
      const detay =
        neden === "irsaliye_bulunamadi"
          ? ` (${String(irOz.mesaj || "İrsaliye Bulunamadı").slice(0, 120)})`
          : neden === "kismi_kayit"
            ? ` (kısmi kayıt: ${String(irOz.satirKayit)}/${String(irOz.toplamKayit)} satır)`
            : neden === "irsaliye_faturalastirilamadi"
              ? ` (${(irOz.irsaliyeFaturalastirilamadi ?? []).join(", ")} faturalaştırılamadı)`
              : "";
      console.warn(
        `[ivmegida][irsaliyeden-fatura] Evrak TAM oluşmadı${detay} — Mikro Jump AÇILMADI (neden: ${neden}).`,
      );
    } else if (topluKabulAkisi) {
      mikroJumpSonuc = { baslatildi: false, atlandi: true, neden: "toplu_kabul_akisi" };
    }

    /** GİB referansı (gösterim); Mikro iç sıra baglantili veya istemci gövdesinden gelir */
    const gibEvrakOzeti = gibEvrakCoz
      ? {
        gibFaturaNo: belNo,
        evrakno_seri: gibEvrakCoz.seri,
        evrakno_sira_gib_son5: String(gibEvrakCoz.sira),
        kaynak: "gib_belge_no",
      }
      : null;

    // let mikroIcEvrak = mikroIcEvrakOzetiOlustur(baglantiFaturaKaynak);
    // if ((!mikroIcEvrak || !mikroIcEvrak.sira) && baglantiliHareketGuid && ok) {
    //   const bhSon = await mikroBaglantiliHareketFoyuSorgula(...);
    //   ...
    // }
    /** @type {ReturnType<typeof mikroIcEvrakOzetiOlustur>} */
    let mikroIcEvrak = null;

    if (irOz.evrakOlustu && ok) {
      console.log(
        `[ivmegida][irsaliyeden-fatura] Evrak oluştu (${String(irOz.evrakKayit)} evrak, ${String(irOz.satirKayit)} satır). ` +
        (mikroIcEvrak
          ? `Mikro iç evrak: ${mikroIcEvrak.gosterim}.`
          : gibEvrakOzeti
            ? `GİB ${gibEvrakOzeti.gibFaturaNo} (seri ${gibEvrakOzeti.evrakno_seri}).`
            : ""),
      );
    } else if (irOz.evrakOlustu || irOz.uyariSatirlari?.length) {
      console.warn(
        `[ivmegida][irsaliyeden-fatura] Kısmi / başarısız — ${(irOz.uyariSatirlari || []).join(" · ") || irOz.mesaj}`,
      );
    }

    return res.json({
      basarili: ok,
      yanit: data,
      evrakOzet: ilkOz || null,
      evrakDbKayit,
      mikroJump: mikroJumpSonuc,
      irsaliyedenTeshis: {
        evrakOlustu: irOz.evrakOlustu,
        evrakKayit: irOz.evrakKayit,
        satirKayit: irOz.satirKayit,
        cokluIrsaliye,
        irsaliyeAdet: evraklar.length,
        carisiAyniBirlestir: carisiAyniBirlestir && cokluIrsaliye,
        mikroMesaj: irOz.mesaj,
        gibEvrakBeklenen: gibEvrakOzeti,
        mikroIcEvrak,
        faturaEvrakSiraGonderilen:
          faturaEvrakSira > 0 ? faturaEvrakSira : null,
        evrakSiraKaynak,
        irsaliyeFaturalastirilamadi: irOz.irsaliyeFaturalastirilamadi,
        hesapKayitYapilamaz: irOz.hesapKayitYapilamaz,
        irsaliyeBulunamadi: irOz.irsaliyeBulunamadi,
        stokKoduBulunamadi: irOz.stokKoduBulunamadi,
        bulunamayanStoklar,
        bulunamayanStokSatirlari,
        faturalastirilamayanSatirlar,
        kismiSatirKayit: irOz.kismiSatirKayit,
        satirKayit: irOz.satirKayit,
        toplamKayit: irOz.toplamKayit,
        mesajdakiEksikStokKodlari: irOz.mesajdakiEksikStokKodlari,
        uyariSatirlari: irOz.uyariSatirlari,
        stokMuhTeshis,
        cozum153: !ok && irOz.hesapKayitYapilamaz
          ? "Mikro 153: StokKaydet ile her kalem KDV’sine göre 153.01.xxx yaprak atanmalı (Ivme KDV haritası). Jump’ta aynı irsaliyeyi faturalaştırmayı deneyin."
          : null,
        not: ok
          ? mikroIcEvrak
            ? `İrsaliyeden fatura tamam. Mikro iç evrak (takip): ${mikroIcEvrak.gosterim}. GİB no ile karıştırmayın.`
            : irOz.evrakOlustu && gibEvrakOzeti
              ? `İrsaliyeden fatura tamam. GİB ${gibEvrakOzeti.gibFaturaNo}.`
              : null
          : (irOz.uyariSatirlari || []).join(" ") ||
          "İrsaliyeden fatura tamamlanamadı; Mikro ErrorMessage konsolda.",
      },
      ...(ilkOz &&
        (ilkOz.guid || ilkOz.evrakno_seri || ilkOz.evrakno_sira)
        ? {
          evrakOzeti: {
            firmaKodu: FIRMA_KODU,
            firmaNo: firmaNoIf,
            calismaYili: cy,
            ...ilkOz,
            ...(mikroIcEvrak
              ? {
                mikroIcEvrak,
                evrakno_seri:
                  mikroIcEvrak.seri || ilkOz.evrakno_seri,
                evrakno_sira: String(
                  mikroIcEvrak.siraMetin || mikroIcEvrak.sira,
                ),
              }
              : {}),
          },
        }
        : {}),
      ...(!ilkOz?.evrakno_seri &&
        !mikroIcEvrak &&
        gibEvrakOzeti &&
        ok
        ? {
          evrakOzeti: {
            firmaKodu: FIRMA_KODU,
            firmaNo: firmaNoIf,
            calismaYili: cy,
            gibFaturaNo: gibEvrakOzeti.gibFaturaNo,
            evrakno_seri: gibEvrakOzeti.evrakno_seri,
          },
        }
        : {}),
      ...(mikroIcEvrak &&
        !(
          ilkOz &&
          (ilkOz.guid || ilkOz.evrakno_seri || ilkOz.evrakno_sira)
        ) &&
        ok
        ? {
          evrakOzeti: {
            firmaKodu: FIRMA_KODU,
            firmaNo: firmaNoIf,
            calismaYili: cy,
            evrakno_seri: mikroIcEvrak.seri,
            evrakno_sira: String(
              mikroIcEvrak.siraMetin || mikroIcEvrak.sira,
            ),
            mikroIcEvrak,
          },
        }
        : {}),
      ...(!ok && {
        hata:
          String(r0?.ErrorMessage ?? "").trim() ||
          "İrsaliyeden fatura oluşturma reddedildi.",
      }),
      ...(irsaliyeEvrakOzetiListe.length
        ? {
          /** Hangi iç evrak SERİ/SIRA ile Irsaliyeden Fatura’a gidildiği (izlenebilirlik) */
          irsaliyeEvrakOzetiListe,
        }
        : {}),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/** Yerel SQLite + MariaDB — işlenen fatura XML özetleri (camelCase veya snake_case gövde) */
app.post("/api/fatura-arsiv", async (req, res) => {
  try {
    const b = req.body || {};
    const kk = String(b.kullaniciKodu ?? b.kullanici_kodu ?? "").trim();
    const guid = String(b.guid ?? "").trim();
    if (!kk || !guid) {
      return res.status(400).json({
        basarili: false,
        hata: "kullaniciKodu ve guid zorunludur.",
      });
    }
    const arsivGovde = {
      kullanici_kodu: kk,
      guid,
      e_fatura_id: b.eFaturaID ?? b.e_fatura_id,
      cari_unvan: b.cariUnvan ?? b.cari_unvan,
      fatura_tipi: b.faturaTipi ?? b.fatura_tipi,
      issue_date_iso: b.issueDateIso ?? b.issue_date_iso,
      sube_adi: b.subeAdi ?? b.sube_adi,
      kalemler: b.kalemler,
      irsaliyeler: b.irsaliyeler,
      siparisler: b.siparisler,
      legalMonetary: b.legalMonetary ?? b.legal_monetary,
      kaynak: b.kaynak,
      xml_metin: b.xmlMetin ?? b.xml_metin ?? b.xml,
      genis_detay: b.genisDetay ?? b.genis_detay,
      irsaliye_guncelleme_sayisi:
        b.irsaliyeGuncellemeSayisi ?? b.irsaliye_guncelleme_sayisi,
      irsaliye_guncelleme_zaman:
        b.irsaliyeGuncellemeZaman ?? b.irsaliye_guncelleme_zaman,
      mikro_kabul_zaman: b.mikroKabulZaman ?? b.mikro_kabul_zaman,
    };
    arsivUpsert(arsivGovde);

    let mariaDb = false;
    if (await faturaMariaDbAktifMi()) {
      mariaDb = true;
      void faturaMariaUpsert(arsivGovde).catch((e) => {
        console.warn(
          `[ivmegida][fatura-db] MariaDB yazımı: ${e?.message || e}`,
        );
      });
    }

    return res.json({ basarili: true, mariaDb });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Arşiv kaydı başarısız.",
    });
  }
});

/**
 * Kabul özeti raporunu Bunny CDN'e kaydeder ve arşive işler.
 * Gövde: kullaniciKodu, guid, eFaturaID, raporMetin, raporBaslik?, raporHtml?
 */
app.post("/api/kabul-rapor-kaydet", async (req, res) => {
  try {
    const b = req.body || {};
    const kk = String(b.kullaniciKodu ?? b.kullanici_kodu ?? "").trim();
    const guid = String(b.guid ?? "").trim();
    const eFaturaID = String(b.eFaturaID ?? b.e_fatura_id ?? "").trim();
    console.log(
      `[ivmegida][kabul-rapor] istek: guid=${guid.slice(0, 8)}… eFatura=${eFaturaID || "—"} kullanici=${kk || "—"}`,
    );
    const raporBaslik = String(b.raporBaslik ?? "Fatura kabul raporu").trim();
    const raporMetin = String(b.raporMetin ?? "").trim();
    if (!kk || !guid) {
      return res.status(400).json({
        basarili: false,
        hata: "kullaniciKodu ve guid zorunludur.",
      });
    }
    if (!raporMetin) {
      return res.status(400).json({
        basarili: false,
        hata: "raporMetin boş olamaz.",
      });
    }

    const now = new Date();
    const y = String(now.getUTCFullYear());
    const m = String(now.getUTCMonth() + 1).padStart(2, "0");
    const d = String(now.getUTCDate()).padStart(2, "0");
    const zamanDamga = now.toISOString().replace(/[:.]/g, "-");
    const guidKisa = guid.slice(0, 12);
    const efNo = (eFaturaID || guidKisa)
      .replace(/[^\w.-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 50) || guidKisa;
    const kok = `kabul-raporlari/${kk}/${y}/${m}/${d}/${efNo}-${guidKisa}-${zamanDamga}`;
    const txtPath = `${kok}.txt`;
    const htmlPath = `${kok}.html`;

    const guvenliRapor = raporMetin.replace(/\r\n/g, "\n");
    const htmlGovde = String(b.raporHtml ?? "").trim() || `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${raporBaslik}</title>
  <style>
    body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; margin: 24px; color: #111827; }
    h1 { margin: 0 0 8px; font-size: 22px; }
    .meta { color: #4b5563; font-size: 13px; margin-bottom: 16px; }
    pre { white-space: pre-wrap; word-break: break-word; line-height: 1.45; background: #f8fafc; border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px; }
  </style>
</head>
<body>
  <h1>${raporBaslik}</h1>
  <div class="meta">GUID: ${guid} · e-Fatura: ${eFaturaID || "—"} · Oluşturma: ${now.toISOString()}</div>
  <pre>${guvenliRapor
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")}</pre>
</body>
</html>`;

    await bunnyTextYukle(txtPath, guvenliRapor, "text/plain; charset=utf-8");
    await bunnyTextYukle(htmlPath, htmlGovde, "text/html; charset=utf-8");

    const raporYapiHam = b.raporYapi ?? b.yapi ?? null;
    const raporYapi =
      raporYapiHam && typeof raporYapiHam === "object" && !Array.isArray(raporYapiHam)
        ? raporYapiHam
        : null;

    const rapor = {
      tur: "kabul_ozeti",
      baslik: raporBaslik,
      guid,
      eFaturaID,
      olusturma_zaman: now.toISOString(),
      bunny: {
        txtPath,
        htmlPath,
        txtUrl: bunnyPublicUrl(txtPath),
        htmlUrl: bunnyPublicUrl(htmlPath),
      },
      metin: guvenliRapor,
      ...(raporYapi ? { yapi: raporYapi } : {}),
    };

    arsivUpsert({
      kullanici_kodu: kk,
      guid,
      e_fatura_id: eFaturaID,
      genis_detay_patch: {
        kabulRaporu: rapor,
      },
    });

    let gunlukExcel = null;
    try {
      gunlukExcel = await gunlukKabulExcelBunnyGuncelle(kk, istanbulYmd(now));
    } catch (excelErr) {
      console.warn(
        "[ivmegida][kabul-rapor] günlük excel:",
        excelErr instanceof Error ? excelErr.message : String(excelErr ?? ""),
      );
    }

    console.log(
      `[ivmegida][kabul-rapor] kaydedildi: guid=${guid.slice(0, 8)}… html=${rapor.bunny.htmlUrl}` +
        (gunlukExcel?.url ? ` gunluk=${gunlukExcel.url}` : ""),
    );

    // Telegram bildirimi — özet + rapor butonu. Hata olsa bile kabul akışını bozmaz.
    // Çoklu kabulde per-fatura mesaj gönderilmez; toplu akış sonunda tek birleşik
    // mesaj /api/telegram-toplu-bildirim üzerinden atılır.
    const topluKabul = b.topluKabul === true || b.topluKabul === "true";
    let telegramGonderildi = false;
    if (!topluKabul) {
      const { metin: tgMetin, replyMarkup: tgButon } = telegramKabulRaporMesaji({
        raporYapi,
        eFaturaID,
        htmlUrl: rapor.bunny.htmlUrl,
      });
      telegramGonderildi = await telegramMesajGonder(tgMetin, {
        replyMarkup: tgButon,
      });
    }

    return res.json({
      basarili: true,
      rapor,
      gunlukExcel,
      telegramGonderildi,
    });
  } catch (err) {
    console.error("[ivmegida][kabul-rapor-kaydet]", err);
    return res.status(500).json({
      basarili: false,
      hata: err instanceof Error ? err.message : String(err ?? ""),
    });
  }
});

/**
 * Çoklu (toplu) fatura kabulü sonrası TEK birleşik Telegram bildirimi.
 * Yeni rapor/excel üretmez; buton, zaten oluşan günlük kabul excel raporuna bağlanır.
 * Gövde: kullaniciKodu, faturalar: [{ faturaNo, cari? }]
 */
app.post("/api/telegram-toplu-bildirim", async (req, res) => {
  try {
    const b = req.body || {};
    const kk = String(b.kullaniciKodu ?? b.kullanici_kodu ?? "").trim();
    const faturalar = Array.isArray(b.faturalar) ? b.faturalar : [];
    if (!kk) {
      return res.status(400).json({ basarili: false, hata: "kullaniciKodu zorunludur." });
    }
    if (faturalar.length === 0) {
      return res.json({ basarili: true, telegramGonderildi: false, atlandi: "fatura yok" });
    }

    // Günlük excel raporunun URL'si — yan etkisiz (dosya yeniden üretilmez).
    const excelUrl = bunnyPublicUrl(gunlukExcelBunnyYolu(kk, istanbulYmd()));

    const { metin, replyMarkup } = telegramTopluKabulMesaji({ faturalar, excelUrl });
    const telegramGonderildi = await telegramMesajGonder(metin, { replyMarkup });

    console.log(
      `[ivmegida][telegram-toplu] ${faturalar.length} fatura · gonderildi=${telegramGonderildi}`,
    );
    return res.json({ basarili: true, telegramGonderildi });
  } catch (err) {
    console.error("[ivmegida][telegram-toplu-bildirim]", err);
    return res.status(500).json({
      basarili: false,
      hata: err instanceof Error ? err.message : String(err ?? ""),
    });
  }
});

/**
 * Kabul edilen faturaların Excel raporu.
 * Query: kullaniciKodu,
 *        tarih=YYYY-MM-DD (tek gün, geriye uyum),
 *        ilkTarih + sonTarih=YYYY-MM-DD (aralık),
 *        ozet=1 (yalnızca sayı),
 *        guidler=g1,g2 (opsiyonel — yalnızca bu faturalar).
 */
app.get("/api/gunluk-kabul-excel", async (req, res) => {
  try {
    const kk = String(req.query.kullaniciKodu ?? "").trim();
    if (!kk) {
      return res.status(400).json({
        basarili: false,
        hata: "kullaniciKodu sorgu parametresi zorunludur.",
      });
    }

    const tarihHam = String(req.query.tarih ?? "").trim();
    const ilkHam = String(req.query.ilkTarih ?? "").trim();
    const sonHam = String(req.query.sonTarih ?? "").trim();
    const ymdRe = /^\d{4}-\d{2}-\d{2}$/;

    let ilkYmd = "";
    let sonYmd = "";
    if (ilkHam || sonHam) {
      ilkYmd = ilkHam || sonHam;
      sonYmd = sonHam || ilkHam;
    } else {
      ilkYmd = tarihHam || istanbulYmd();
      sonYmd = ilkYmd;
    }
    if (!ymdRe.test(ilkYmd) || !ymdRe.test(sonYmd)) {
      return res.status(400).json({
        basarili: false,
        hata: "tarih / ilkTarih / sonTarih YYYY-MM-DD olmalı.",
      });
    }
    if (ilkYmd > sonYmd) {
      return res.status(400).json({
        basarili: false,
        hata: "Başlangıç tarihi bitişten sonra olamaz.",
      });
    }
    const gunFark =
      (Date.parse(`${sonYmd}T00:00:00+03:00`) -
        Date.parse(`${ilkYmd}T00:00:00+03:00`)) /
        (24 * 60 * 60 * 1000) +
      1;
    if (gunFark > 93) {
      return res.status(400).json({
        basarili: false,
        hata: "En fazla 93 günlük aralık seçilebilir.",
      });
    }

    const tarihEtiket = kabulRaporTarihEtiketi(ilkYmd, sonYmd);
    const guidlerHam = String(req.query.guidler ?? "").trim();
    const guidler = guidlerHam
      ? guidlerHam
          .split(/[,;\s]+/)
          .map((g) => g.trim())
          .filter(Boolean)
      : [];
    const faturalar =
      guidler.length > 0
        ? arsivListeGuidler(kk, guidler)
        : (() => {
            const { startIso, endIso } = istanbulTarihAralikUtc(ilkYmd, sonYmd);
            return arsivListeKabulEdilenTarih(kk, startIso, endIso);
          })();
    if (String(req.query.ozet ?? "").trim() === "1") {
      return res.json({
        basarili: true,
        tarih: ilkYmd === sonYmd ? ilkYmd : undefined,
        ilkTarih: ilkYmd,
        sonTarih: sonYmd,
        tarihEtiket,
        faturaSayisi: faturalar.length,
      });
    }
    /** Ek sayfalar (Fiyat değişimleri / Bekleyen faturalar); hesaplanamazsa Excel eskisi gibi üretilir. */
    let ekRapor = null;
    try {
      ekRapor = raporOzetiOlustur({
        kabulEdilenler: faturalar,
        bekleyenler: arsivListeKabulBekleyen(kk, 500, 0),
      });
    } catch (eEk) {
      console.warn("[ivmegida][gunluk-kabul-excel] ek rapor atlandı:", eEk);
    }
    const buffer = await gunlukKabulExcelBuffer({
      tarihYmd: ilkYmd === sonYmd ? ilkYmd : `${ilkYmd}_${sonYmd}`,
      tarihEtiket,
      kullaniciKodu: kk,
      faturalar,
      ...(ekRapor ? { ekRapor } : {}),
    });
    const ad =
      guidler.length > 0
        ? `kabul-raporu-${ilkYmd === sonYmd ? ilkYmd : `${ilkYmd}_${sonYmd}`}-${faturalar.length}fatura.xlsx`
        : gunlukExcelDosyaAdi(ilkYmd, sonYmd);
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader("Content-Disposition", `attachment; filename="${ad}"`);
    res.setHeader("X-Fatura-Sayisi", String(faturalar.length));
    return res.send(buffer);
  } catch (err) {
    console.error("[ivmegida][gunluk-kabul-excel]", err);
    return res.status(500).json({
      basarili: false,
      hata: err instanceof Error ? err.message : String(err ?? ""),
    });
  }
});

/**
 * Rapor özeti (salt okunur, arşivden): kartlar, şube dağılımı, fiyat değişimleri, bekleyen faturalar.
 * Sorgu: kullaniciKodu, ilkTarih, sonTarih (YYYY-MM-DD, kabul zamanına göre, en fazla 93 gün).
 */
app.get("/api/rapor-ozet", (req, res) => {
  try {
    const kk = String(req.query.kullaniciKodu ?? "").trim();
    if (!kk) {
      return res.status(400).json({ basarili: false, hata: "kullaniciKodu sorgu parametresi zorunludur." });
    }
    const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
    const ilkYmd = String(req.query.ilkTarih ?? "").trim() || istanbulYmd();
    const sonYmd = String(req.query.sonTarih ?? "").trim() || ilkYmd;
    if (!ymdRe.test(ilkYmd) || !ymdRe.test(sonYmd) || ilkYmd > sonYmd) {
      return res.status(400).json({ basarili: false, hata: "ilkTarih / sonTarih YYYY-MM-DD olmalı ve ilk ≤ son." });
    }
    const gunFark =
      (Date.parse(`${sonYmd}T00:00:00+03:00`) - Date.parse(`${ilkYmd}T00:00:00+03:00`)) / 86400000 + 1;
    if (gunFark > 93) {
      return res.status(400).json({ basarili: false, hata: "En fazla 93 günlük aralık seçilebilir." });
    }
    const { startIso, endIso } = istanbulTarihAralikUtc(ilkYmd, sonYmd);
    const ozet = raporOzetiOlustur({
      kabulEdilenler: arsivListeKabulEdilenTarih(kk, startIso, endIso),
      bekleyenler: arsivListeKabulBekleyen(kk, 500, 0),
    });
    return res.json({
      basarili: true,
      ilkTarih: ilkYmd,
      sonTarih: sonYmd,
      tarihEtiket: kabulRaporTarihEtiketi(ilkYmd, sonYmd),
      ...ozet,
    });
  } catch (err) {
    console.error("[ivmegida][rapor-ozet]", err);
    return res.status(500).json({ basarili: false, hata: err instanceof Error ? err.message : String(err ?? "") });
  }
});

/**
 * İşlenen fatura listesi.
 * - `ozet=1`: `{ ozet: { bekleyen, tamamlanan } }` (mikro_kabul_zaman boş/dolu sayımı).
 * - `kabulEdilen=1`: yalnızca Mikro kabul zamanı dolu kayıtlar.
 * - `kabulEdilen=0`: yalnızca kabul bekleyenler (arşivde işlenmiş, mikro_kabul_zaman boş).
 * - aksi: tüm arşiv (güncelleme zamanına göre).
 */
app.get("/api/gecmis-faturalar", (req, res) => {
  try {
    const kk = String(req.query.kullaniciKodu ?? "").trim();
    if (!kk) {
      return res.status(400).json({
        basarili: false,
        hata: "kullaniciKodu sorgu parametresi zorunludur.",
      });
    }
    const ozetIsteniyor = String(req.query.ozet ?? "").trim() === "1";
    if (ozetIsteniyor) {
      const ozet = arsivSayimMikroKabul(kk);
      return res.json({ basarili: true, ozet });
    }
    const limit = Number(req.query.limit) || 150;
    const offset = Number(req.query.offset) || 0;
    const qKb = String(req.query.kabulEdilen ?? "").trim().toLowerCase();
    const sadeceKabul = qKb === "1" || qKb === "true";
    const yalnizcaBekleyen =
      qKb === "0" || qKb === "false" || qKb === "bekliyor";
    let faturalar;
    if (sadeceKabul) faturalar = arsivListeKabulEdilen(kk, limit, offset);
    else if (yalnizcaBekleyen)
      faturalar = arsivListeKabulBekleyen(kk, limit, offset);
    else faturalar = arsivListe(kk, limit, offset);
    return res.json({ basarili: true, faturalar });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

app.get("/api/gecmis-faturalar/:guid", (req, res) => {
  try {
    const kk = String(req.query.kullaniciKodu ?? "").trim();
    const guid = String(req.params.guid ?? "").trim();
    if (!kk || !guid) {
      return res.status(400).json({
        basarili: false,
        hata: "kullaniciKodu (sorgu) ve guid (yol) zorunludur.",
      });
    }
    const fatura = arsivGet(kk, guid);
    if (!fatura) {
      return res.status(404).json({
        basarili: false,
        hata: "Bu kullanıcı için arşivde fatura bulunamadı.",
      });
    }
    return res.json({ basarili: true, fatura });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * Mikro APILogin — yalnızca kimlik doğrulama.
 */
async function mikroSadeceGiris(p) {
  const kullaniciKodu = String(p.kullaniciKodu ?? "");
  const sifre = p.sifre ?? "";
  const calismaYili = p.calismaYili ?? "2026";
  const firmaNo = Number(p.firmaNo) || 0;
  const subeNo = Number(p.subeNo) || 0;

  const loginBody = {
    FirmaKodu: FIRMA_KODU,
    CalismaYili: String(calismaYili),
    ApiKey: API_KEY,
    KullaniciKodu: kullaniciKodu,
    Sifre: buildPasswordHash(sifre),
    FirmaNo: firmaNo,
    SubeNo: subeNo,
  };

  const girisUpstream = await fetch(API_LOGIN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(loginBody),
  });

  const girisText = await girisUpstream.text();
  let girisData;
  try {
    girisData = JSON.parse(girisText);
  } catch {
    girisData = { raw: girisText };
  }

  const { ApiKey: _lk, ...girisIstek } = loginBody;

  if (!girisUpstream.ok) {
    return {
      basarili: false,
      girisOk: false,
      hata: "Giriş sunucusu yanıt vermedi (HTTP).",
      girisIstek,
      girisYanit: girisData,
    };
  }

  if (!mikroSatirBasarili(girisData)) {
    const msg =
      girisData?.result?.[0]?.ErrorMessage ||
      "Giriş başarısız. Bilgileri kontrol edin.";
    return {
      basarili: false,
      girisOk: false,
      hata: msg,
      girisIstek,
      girisYanit: girisData,
    };
  }

  return {
    basarili: true,
    girisOk: true,
    girisIstek,
  };
}

/**
 * Gelen fatura satırlarından benzersiz cari ünvan (marka) listesi.
 * @param {Record<string, unknown>[]} tumListe
 */
function markalariListedenCikar(tumListe) {
  /** @type {Map<string, { cariUnvan: string, adet: number, vergiKimlikNo: string }>} */
  const map = new Map();
  for (const x of tumListe || []) {
    const u = String(x?.cariUnvan ?? "").trim();
    if (!u) continue;
    const cur = map.get(u) || {
      cariUnvan: u,
      adet: 0,
      vergiKimlikNo: "",
    };
    cur.adet += 1;
    if (!cur.vergiKimlikNo) {
      cur.vergiKimlikNo = String(x?.vergiKimlikNo ?? "").trim();
    }
    map.set(u, cur);
  }
  const ham = [...map.values()].sort(
    (a, b) =>
      b.adet - a.adet ||
      a.cariUnvan.localeCompare(b.cariUnvan, "tr", { sensitivity: "base" }),
  );
  return markalariKatalogaGoreFiltrele(ham);
}

/**
 * Yalnızca katalogdaki markaları döner (Yöre Süt, Arifoğlu).
 * @param {{ cariUnvan: string, adet: number, vergiKimlikNo?: string }[]} ham
 */
function markalariKatalogaGoreFiltrele(ham) {
  /** @type {{ id: string, etiket: string, cariUnvan: string, adet: number, vergiKimlikNo: string }[]} */
  const out = [];
  for (const kat of MARKALAR_KATALOG) {
    const eslesen = (ham || []).filter((m) =>
      kat.esles(markaUnvanNormalize(m.cariUnvan)),
    );
    if (eslesen.length === 0) {
      if (kat.id === "arifoglu") {
        const benzer = (ham || [])
          .filter((m) =>
            /arif|oglu|oğlu|oğlü/i.test(String(m.cariUnvan || "")),
          )
          .slice(0, 8)
          .map((m) => `${m.cariUnvan} (${m.adet})`);
        console.warn(
          "[ivmegida][markalar] Arifoğlu eşleşmedi. Benzer ünvanlar:",
          benzer.length ? benzer.join(" | ") : "(yok)",
          "| Toplam cari:",
          (ham || []).length,
        );
      }
      const varsayilan = String(kat.varsayilanCariUnvan || "").trim();
      out.push({
        id: kat.id,
        etiket: kat.etiket,
        /* Filtre katalog eslesmesi ile çalışır; etiket de kabul edilir */
        cariUnvan: varsayilan || kat.etiket,
        adet: 0,
        vergiKimlikNo: "",
      });
      continue;
    }
    const adet = eslesen.reduce((s, m) => s + (Number(m.adet) || 0), 0);
    const enIyi = [...eslesen].sort(
      (a, b) => (Number(b.adet) || 0) - (Number(a.adet) || 0),
    )[0];
    out.push({
      id: kat.id,
      etiket: kat.etiket,
      cariUnvan: String(enIyi.cariUnvan || "").trim(),
      adet,
      vergiKimlikNo: String(enIyi.vergiKimlikNo || "").trim(),
    });
  }
  return out;
}

/**
 * Sabit marka listesi — Mikro’ya gitmeden (her zaman Yöre Süt + Arifoğlu).
 * @returns {{ id: string, etiket: string, cariUnvan: string, adet: number, vergiKimlikNo: string }[]}
 */
function markalarSabitKatalogListe() {
  return MARKALAR_KATALOG.map((kat) => {
    const varsayilan = String(kat.varsayilanCariUnvan || "").trim();
    return {
      id: kat.id,
      etiket: kat.etiket,
      cariUnvan: varsayilan || kat.etiket,
      adet: 0,
      vergiKimlikNo: "",
    };
  });
}

/**
 * Mikro giriş + gelen faturalar; isteğe bağlı cari ünvan filtresi.
 * `filtreCariUnvan` boşsa tüm liste (marka çıkarımı için); doluysa o markanın faturaları.
 */
async function mikroYoreFaturaListesi(p) {
  const kullaniciKodu = String(p.kullaniciKodu ?? "");
  const sifre = p.sifre ?? "";
  const calismaYili = p.calismaYili ?? "2026";
  const {
    ilkTarih,
    sonTarih,
    gibFaturaNo = "",
    vkNo = "",
    index = 0,
    size = 100,
    firmaNo = 0,
    subeNo = 0,
  } = p;
  const filtreCariUnvan = String(p.filtreCariUnvan ?? "").trim();

  const giris = await mikroSadeceGiris({
    kullaniciKodu,
    sifre,
    calismaYili,
    firmaNo,
    subeNo,
  });
  if (!giris.basarili) return giris;

  const cy = Number.parseInt(String(calismaYili), 10) || 2026;
  const ilk = (ilkTarih && String(ilkTarih).trim()) || `${cy}-01-02`;
  const son = (sonTarih && String(sonTarih).trim()) || todayYmd();
  const sifreHash = buildPasswordHash(sifre);
  /** Mikro GelenFaturalarV2: Size ≤ 250 */
  const sayfaBoyutu = Math.min(Math.max(Number(size) || 100, 1), 250);
  const baslangicIndex = Math.max(0, Number(index) || 0);
  const tumSayfalariCek = p.tumSayfalariCek !== false;
  const maxSayfa = Math.min(Math.max(Number(p.maxSayfa) || 40, 1), 80);

  /** @type {Record<string, unknown>[]} */
  let tumListe = [];
  /** @type {Record<string, unknown> | null} */
  let sonFaturaIstek = null;
  /** @type {unknown} */
  let sonFaturaYanit = null;

  for (let sayfa = 0; sayfa < (tumSayfalariCek ? maxSayfa : 1); sayfa++) {
    const sayfaIndex = tumSayfalariCek ? sayfa : baslangicIndex;
    const mikro = {
      ApiKey: API_KEY,
      CalismaYili: cy,
      FirmaKodu: FIRMA_KODU,
      KullaniciKodu: kullaniciKodu,
      Sifre: sifreHash,
      IlkTarih: ilk,
      SonTarih: son,
      GIBFaturaNo: String(gibFaturaNo || ""),
      VKNo: String(vkNo || ""),
      Index: sayfaIndex,
      Size: sayfaBoyutu,
    };

    const faturaUpstream = await fetch(API_GELEN_FATURALAR_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ Mikro: mikro }),
    });

    const faturaText = await faturaUpstream.text();
    let faturaData;
    try {
      faturaData = JSON.parse(faturaText);
    } catch {
      faturaData = { raw: faturaText };
    }

    const { ApiKey: _fk, ...faturaIstek } = mikro;
    sonFaturaIstek = faturaIstek;
    sonFaturaYanit = faturaData;
    const girisIstek = giris.girisIstek;

    if (!faturaUpstream.ok) {
      return {
        basarili: false,
        girisOk: true,
        hata: "Gelen faturalar isteği başarısız (HTTP).",
        girisIstek,
        faturaIstek,
        faturaYanit: faturaData,
      };
    }

    const parca = mikroListeyiAyikla(faturaData);
    const msg =
      faturaData?.result?.[0]?.ErrorMessage || "Fatura listesi alınamadı.";
    if (!mikroSatirBasarili(faturaData)) {
      if (mikroListeBosMesajiMi(msg) || parca.length === 0) {
        console.warn(
          `[ivmegida][gelen-faturalar] boş sayfa (Index=${sayfaIndex}): ${String(msg).slice(0, 120)} — ${tumListe.length} kayıt korunuyor.`,
        );
        break;
      }
      return {
        basarili: false,
        girisOk: true,
        hata: msg,
        girisIstek,
        faturaIstek,
        faturaYanit: faturaData,
      };
    }

    tumListe = tumListe.concat(parca);
    if (!tumSayfalariCek || parca.length < sayfaBoyutu) break;
  }

  const girisIstek = giris.girisIstek;
  const secilen = filtreCariUnvan
    ? tumListe.filter((x) =>
        faturaFiltreCariUyuyorMu(
          String(x.cariUnvan ?? ""),
          filtreCariUnvan,
        ),
      )
    : tumListe;
  const yoreFaturalari = secilen.map((x) => ({
    guid: String(x.guid ?? x.Guid ?? "").trim(),
    faturaTipi: x.faturaTipi ?? "",
    eFaturaID: x.eFaturaID ?? "",
    faturaTuru: x.faturaTuru ?? "",
    faturaDurumKodu: String(x.faturaDurumKodu ?? ""),
    vergiKimlikNo: x.vergiKimlikNo ?? "",
    cariUnvan: x.cariUnvan ?? "",
  }));
  const markalar = markalariListedenCikar(tumListe);
  return {
    basarili: true,
    girisOk: true,
    filtreCariUnvan: filtreCariUnvan || "",
    tarihAraligi: { ilk, son },
    toplamGelen: tumListe.length,
    yoreAdet: yoreFaturalari.length,
    yoreFaturalari,
    markalar,
    girisIstek,
    faturaIstek: sonFaturaIstek,
    faturaYanit: sonFaturaYanit,
  };
}

/**
 * Mikro EBelgeXMLV2 — e-fatura / e-arşiv / e-irsaliye XML.
 * @param {{ kullaniciKodu: string, sifre: string, calismaYili?: string|number, uuid: string, eFaturaTipi?: number, eBelgeTipi?: number }} p
 */
async function mikroEBelgeXmlGetir(p) {
  const uid = String(p.uuid || "").trim();
  if (!uid) {
    return { basarili: false, hata: "UUID zorunludur." };
  }
  const cy = Number.parseInt(String(p.calismaYili ?? "2026"), 10) || 2026;
  const mikro = {
    ApiKey: API_KEY,
    CalismaYili: cy,
    FirmaKodu: FIRMA_KODU,
    KullaniciKodu: String(p.kullaniciKodu ?? ""),
    Sifre: buildPasswordHash(p.sifre),
    EBelge: {
      EFaturaTipi: Number(p.eFaturaTipi) || 1,
      EBelgeTipi: Number(p.eBelgeTipi) ?? 1,
      UUID: uid,
    },
  };

  const upstream = await fetch(API_EBELGE_XML_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, application/xml, text/xml, */*",
    },
    body: JSON.stringify({ Mikro: mikro }),
  });

  const ct = (upstream.headers.get("content-type") || "").toLowerCase();
  const text = await upstream.text();

  if (
    ct.includes("xml") ||
    text.trimStart().startsWith("<?xml") ||
    (text.trimStart().startsWith("<") && text.trimStart().length > 30)
  ) {
    if (!upstream.ok) {
      return { basarili: false, hata: "e-Belge XML isteği başarısız (HTTP)." };
    }
    return { basarili: true, xml: text };
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { basarili: false, hata: "API geçersiz yanıt verdi." };
  }

  if (!upstream.ok) {
    return {
      basarili: false,
      hata: "e-Belge XML isteği başarısız (HTTP).",
      yanit: data,
    };
  }

  if (!mikroSatirBasarili(data)) {
    return {
      basarili: false,
      hata: data?.result?.[0]?.ErrorMessage || "XML alınamadı.",
      yanit: data,
    };
  }

  const xml = ebelgeXmlCikar(data);
  if (!xml) {
    return { basarili: false, hata: "Yanıtta XML bulunamadı.", yanit: data };
  }
  return { basarili: true, xml };
}

/** Mikro e-irsaliye: yalnızca «İrsaliye oluşturuldu» (durum kodu 1000). */
function arifogluIrsaliyeOlusturulduMu(x) {
  const kod = String(
    x?.irsaliyeDurumKodu ?? x?.IrsaliyeDurumKodu ?? "",
  ).trim();
  if (kod === "1000") return true;
  const acik = String(x?.irsaliyeDurumAciklamasi ?? "")
    .trim()
    .toLocaleLowerCase("tr-TR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return acik === "irsaliye olusturuldu";
}

/**
 * @param {Record<string, unknown>} cached
 * @param {Record<string, unknown>} satir
 * @param {string} [kullaniciKodu] — şube düzeltmesi DB’ye yazılacaksa
 */
function arifogluIrsaliyeOnbellekSubeUygula(cached, satir, kullaniciKodu = "") {
  satir.subeAdi = cached.subeAdi;
  satir.magazaNo = cached.magazaNo;
  satir.notHam = cached.notHam;
  satir.subeEslesen = cached.subeEslesen;
  satir.subeKaynak = cached.subeKaynak;
  satir.xmlHata = cached.xmlHata;
  satir.onbellekten = true;

  // Eski önbellek: «maltepe» deseni «MALTEPE 3»ü yanlışlıkla maltepe 1 yapmış olabilir.
  const notHam = String(cached.notHam || "").trim();
  if (!notHam) return;
  const taze = notMetnindenSubeCoz(notHam);
  if (!taze.subeAdi) return;
  const eskiAd = String(cached.subeAdi || "").trim();
  const eskiNo = cached.magazaNo != null ? Number(cached.magazaNo) : null;
  if (taze.subeAdi === eskiAd && taze.magazaNo === eskiNo) return;

  satir.subeAdi = taze.subeAdi;
  satir.magazaNo = taze.magazaNo;
  satir.subeEslesen = taze.eslesen;
  satir.subeKaynak = "not";
  satir.onbellekten = false;
  const kk = String(kullaniciKodu || "").trim();
  if (kk) {
    arifogluIrsaliyeDbUpsert(
      kk,
      {
        ...satir,
        subeAdi: taze.subeAdi,
        magazaNo: taze.magazaNo,
        subeEslesen: taze.eslesen,
        subeKaynak: "not",
        notHam,
      },
      { subeGuncelle: true },
    );
  }
}

/**
 * EIrsaliyeListesiV2 + isteğe bağlı XML ile şube çözümü (Arifoğlu).
 * @param {Record<string, unknown>} p
 */
async function mikroArifogluIrsaliyeListesi(p) {
  const kullaniciKodu = String(p.kullaniciKodu ?? "");
  const sifre = p.sifre ?? "";
  const calismaYili = p.calismaYili ?? "2026";
  const filtreCariUnvan = String(
    p.filtreCariUnvan || ARIFOLU_CARI_UNVAN || "Arifoğlu",
  ).trim();
  const {
    ilkTarih,
    sonTarih,
    index = 0,
    size = 100,
    firmaNo = 0,
    subeNo = 0,
    eIrsaliyeTipi = 1,
  } = p;
  const xmlSubeHesapla = p.xmlSubeHesapla !== false;
  const xmlParalel = Math.min(Math.max(Number(p.xmlParalel) || 6, 1), 12);

  const giris = await mikroSadeceGiris({
    kullaniciKodu,
    sifre,
    calismaYili,
    firmaNo,
    subeNo,
  });
  if (!giris.basarili) return giris;

  const cy = Number.parseInt(String(calismaYili), 10) || 2026;
  const ilk = (ilkTarih && String(ilkTarih).trim()) || `${cy}-01-02`;
  const son = (sonTarih && String(sonTarih).trim()) || todayYmd();
  const sifreHash = buildPasswordHash(sifre);
  const sayfaBoyutu = Math.min(Math.max(Number(size) || 100, 1), 250);
  const baslangicIndex = Math.max(0, Number(index) || 0);
  const tumSayfalariCek = p.tumSayfalariCek !== false;
  const maxSayfa = Math.min(Math.max(Number(p.maxSayfa) || 40, 1), 80);

  /** @type {Record<string, unknown>[]} */
  let tumListe = [];
  /** @type {Record<string, unknown> | null} */
  let sonIstek = null;
  /** @type {unknown} */
  let sonYanit = null;

  for (let sayfa = 0; sayfa < (tumSayfalariCek ? maxSayfa : 1); sayfa++) {
    const sayfaIndex = tumSayfalariCek ? sayfa : baslangicIndex;
    const mikro = {
      ApiKey: API_KEY,
      CalismaYili: cy,
      FirmaKodu: FIRMA_KODU,
      KullaniciKodu: kullaniciKodu,
      Sifre: sifreHash,
      IlkTarih: ilk,
      SonTarih: son,
      Index: sayfaIndex,
      Size: sayfaBoyutu,
      EIrsaliyeTipi: Number(eIrsaliyeTipi) || 1,
    };

    const upstream = await fetch(API_EIRSALIYE_LISTESI_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ Mikro: mikro }),
    });

    const text = await upstream.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    const { ApiKey: _fk, ...istekLog } = mikro;
    sonIstek = istekLog;
    sonYanit = data;

    if (!upstream.ok) {
      return {
        basarili: false,
        girisOk: true,
        hata: "E-irsaliye listesi isteği başarısız (HTTP).",
        girisIstek: giris.girisIstek,
        irsaliyeIstek: istekLog,
        irsaliyeYanit: data,
      };
    }

    const parca = mikroListeyiAyikla(data);
    const msg =
      data?.result?.[0]?.ErrorMessage || "E-irsaliye listesi alınamadı.";
    if (!mikroSatirBasarili(data)) {
      if (mikroListeBosMesajiMi(msg) || parca.length === 0) {
        break;
      }
      return {
        basarili: false,
        girisOk: true,
        hata: msg,
        girisIstek: giris.girisIstek,
        irsaliyeIstek: istekLog,
        irsaliyeYanit: data,
      };
    }

    tumListe = tumListe.concat(parca);
    if (!tumSayfalariCek || parca.length < sayfaBoyutu) break;
  }

  const arifogluHam = tumListe.filter((x) =>
    faturaFiltreCariUyuyorMu(String(x.cariUnvan ?? ""), filtreCariUnvan),
  );

  /** Varsayılan: yalnızca «İrsaliye oluşturuldu» (1000). Şube by-eid için tüm durumlar. */
  const sadeceOlusturuldu = p.sadeceOlusturuldu !== false;
  const olusturulduListe = arifogluHam.filter((x) =>
    arifogluIrsaliyeOlusturulduMu(x),
  );
  const kaynakListe = sadeceOlusturuldu ? olusturulduListe : arifogluHam;

  /** @type {Record<string, unknown>[]} */
  let zenginListe = kaynakListe.map((x) => ({
    guid: String(x.guid ?? x.Guid ?? "").trim(),
    eIrsaliyeID: String(x.eIrsaliyeID ?? x.EIrsaliyeID ?? "").trim(),
    irsaliyeTipi: String(x.irsaliyeTipi ?? "").trim(),
    irsaliyeTuru: String(x.irsaliyeTuru ?? "").trim(),
    irsaliyeDurumKodu: String(x.irsaliyeDurumKodu ?? "").trim(),
    irsaliyeDurumAciklamasi: String(x.irsaliyeDurumAciklamasi ?? "").trim(),
    gIBDurumKodu: String(x.gIBDurumKodu ?? "").trim(),
    gIBDurumAciklamasi: String(x.gIBDurumAciklamasi ?? "").trim(),
    vergiKimlikNo: String(x.vergiKimlikNo ?? "").trim(),
    cariUnvan: String(x.cariUnvan ?? "").trim(),
    zarfID: String(x.zarfID ?? "").trim(),
    subeAdi: "",
    magazaNo: null,
    notHam: "",
    subeEslesen: "",
    subeKaynak: "",
    xmlHata: "",
    onbellekten: false,
  }));

  const guids = zenginListe
    .map((s) => String(s.guid || "").trim())
    .filter(Boolean);
  const cacheMap = arifogluIrsaliyeDbGetMap(kullaniciKodu, guids);
  let onbellekten = 0;

  for (const satir of zenginListe) {
    const g = String(satir.guid || "").trim();
    const cached = cacheMap.get(g);
    if (!cached) continue;
    arifogluIrsaliyeOnbellekSubeUygula(cached, satir, kullaniciKodu);
    onbellekten++;
  }

  /** @type {Record<string, unknown>[]} */
  const cozulecek = xmlSubeHesapla
    ? zenginListe.filter((s) => !cacheMap.has(String(s.guid || "").trim()))
    : [];

  let yeniCozulen = 0;

  if (cozulecek.length > 0) {
    /** @param {Record<string, unknown>} satir */
    async function tekSatirSube(satir) {
      const guid = String(satir.guid || "").trim();
      if (!guid) return;
      try {
        const xr = await mikroEBelgeXmlGetir({
          kullaniciKodu,
          sifre,
          calismaYili: cy,
          uuid: guid,
          eFaturaTipi: 1,
          eBelgeTipi: 2,
        });
        if (!xr.basarili || typeof xr.xml !== "string") {
          satir.xmlHata = String(xr.hata || "XML alınamadı.");
          return;
        }
        const coz = irsaliyeSubeXmlDen(xr.xml);
        satir.subeAdi = coz.subeAdi;
        satir.magazaNo = coz.magazaNo;
        satir.notHam = coz.notHam;
        satir.subeEslesen = coz.eslesen;
        satir.subeKaynak = coz.kaynak;
        if (!coz.subeAdi && coz.notHam) {
          const yedek = notMetnindenSubeCoz(coz.notHam);
          if (yedek.subeAdi) {
            satir.subeAdi = yedek.subeAdi;
            satir.magazaNo = yedek.magazaNo;
            satir.subeEslesen = yedek.eslesen;
          }
        }
        yeniCozulen++;
      } catch (e) {
        satir.xmlHata = String(e instanceof Error ? e.message : e);
      }
    }

    for (let i = 0; i < cozulecek.length; i += xmlParalel) {
      const dilim = cozulecek.slice(i, i + xmlParalel);
      await Promise.all(dilim.map((s) => tekSatirSube(s)));
    }

    arifogluIrsaliyeDbUpsertBatch(kullaniciKodu, cozulecek, {
      subeGuncelle: true,
    });
  }

  const onbellekMeta = zenginListe.filter((s) =>
    cacheMap.has(String(s.guid || "").trim()),
  );
  if (onbellekMeta.length) {
    arifogluIrsaliyeDbUpsertBatch(kullaniciKodu, onbellekMeta, {
      subeGuncelle: false,
    });
  }

  const subeSayim = /** @type {Record<string, number>} */ ({});
  let subesiz = 0;
  for (const s of zenginListe) {
    const ad = String(s.subeAdi || "").trim();
    if (ad) subeSayim[ad] = (subeSayim[ad] || 0) + 1;
    else subesiz++;
  }

  const dbSayim = arifogluIrsaliyeDbSayim(kullaniciKodu);

  return {
    basarili: true,
    girisOk: true,
    markaId: "arifoglu",
    filtreCariUnvan,
    tarihAraligi: { ilk, son },
    toplamGelen: tumListe.length,
    arifogluHamAdet: arifogluHam.length,
    olusturulduAdet: olusturulduListe.length,
    irsaliyeler: zenginListe,
    subeOzet: { subeSayim, subesiz },
    onbellek: {
      onbellekten,
      yeniCozulen,
      dbToplam: dbSayim.toplam,
      dbSubeli: dbSayim.subeli,
    },
    girisIstek: giris.girisIstek,
    irsaliyeIstek: sonIstek,
    irsaliyeYanit: sonYanit,
  };
}

/**
 * Seçili irsaliye GUID'leri için e-irsaliye XML → şube (toplu).
 * @param {Record<string, unknown>} p
 */
async function mikroArifogluIrsaliyeSubeToplu(p) {
  const kullaniciKodu = String(p.kullaniciKodu ?? "");
  const sifre = p.sifre ?? "";
  const calismaYili = p.calismaYili ?? "2026";
  const guids = Array.isArray(p.guids)
    ? p.guids.map((g) => String(g ?? "").trim()).filter(Boolean)
    : [];
  if (!guids.length) {
    return { basarili: false, hata: "GUID listesi boş." };
  }
  if (guids.length > 120) {
    return { basarili: false, hata: "En fazla 120 GUID gönderilebilir." };
  }

  const giris = await mikroSadeceGiris({
    kullaniciKodu,
    sifre,
    calismaYili,
  });
  if (!giris.basarili) return giris;

  const cy = Number.parseInt(String(calismaYili), 10) || 2026;
  const xmlParalel = Math.min(Math.max(Number(p.xmlParalel) || 6, 1), 12);

  const cacheMap = arifogluIrsaliyeDbGetMap(kullaniciKodu, guids);

  /** @type {Record<string, unknown>[]} */
  const sonuclar = guids.map((guid) => {
    const cached = cacheMap.get(guid);
    if (cached) {
      const satir = { ...cached, onbellekten: true };
      arifogluIrsaliyeOnbellekSubeUygula(cached, satir, kullaniciKodu);
      return satir;
    }
    return {
      guid,
      subeAdi: "",
      magazaNo: null,
      notHam: "",
      subeEslesen: "",
      subeKaynak: "",
      xmlHata: "",
      onbellekten: false,
    };
  });

  const cozulecek = sonuclar.filter((s) => !String(s.subeAdi || "").trim());

  /** @param {Record<string, unknown>} satir */
  async function tekSatirSube(satir) {
    const guid = String(satir.guid || "").trim();
    if (!guid) return;
    try {
      const xr = await mikroEBelgeXmlGetir({
        kullaniciKodu,
        sifre,
        calismaYili: cy,
        uuid: guid,
        eFaturaTipi: 1,
        eBelgeTipi: 2,
      });
      if (!xr.basarili || typeof xr.xml !== "string") {
        satir.xmlHata = String(xr.hata || "XML alınamadı.");
        return;
      }
      const coz = irsaliyeSubeXmlDen(xr.xml);
      satir.subeAdi = coz.subeAdi;
      satir.magazaNo = coz.magazaNo;
      satir.notHam = coz.notHam;
      satir.subeEslesen = coz.eslesen;
      satir.subeKaynak = coz.kaynak;
    } catch (e) {
      satir.xmlHata = String(e instanceof Error ? e.message : e);
    }
  }

  for (let i = 0; i < cozulecek.length; i += xmlParalel) {
    const dilim = cozulecek.slice(i, i + xmlParalel);
    await Promise.all(dilim.map((s) => tekSatirSube(s)));
  }

  if (cozulecek.length) {
    arifogluIrsaliyeDbUpsertBatch(kullaniciKodu, cozulecek, {
      subeGuncelle: true,
    });
  }

  return {
    basarili: true,
    girisOk: true,
    sonuclar,
    onbellekten: sonuclar.filter((s) => s.onbellekten).length,
    yeniCozulen: cozulecek.length,
  };
}

/**
 * e-irsaliye no listesi → şube (önbellek + gerekirse XML).
 * GUID bilinmeyenler için tarih aralığında EIrsaliyeListesiV2 ile eşlenir.
 * @param {Record<string, unknown>} p
 */
async function mikroArifogluIrsaliyeSubeByEIds(p) {
  const kullaniciKodu = String(p.kullaniciKodu ?? "").trim();
  const sifre = p.sifre ?? "";
  const calismaYili = p.calismaYili ?? "2026";
  const filtreCariUnvan = String(
    p.filtreCariUnvan || ARIFOLU_CARI_UNVAN || "Arifoğlu",
  ).trim();
  const eIds = [
    ...new Set(
      (Array.isArray(p.eIrsaliyeIDs) ? p.eIrsaliyeIDs : [])
        .map((x) => String(x ?? "").trim().toLocaleUpperCase("tr-TR"))
        .filter(Boolean),
    ),
  ];
  if (!eIds.length) {
    return { basarili: false, hata: "e-irsaliye no listesi boş." };
  }
  if (eIds.length > 200) {
    return { basarili: false, hata: "En fazla 200 e-irsaliye no gönderilebilir." };
  }

  const cacheByEid = arifogluIrsaliyeDbGetByEIds(kullaniciKodu, eIds);

  /** @type {Map<string, Record<string, unknown>>} */
  const harita = new Map();
  for (const eid of eIds) {
    const cached = cacheByEid.get(eid);
    if (!cached) {
      harita.set(eid, {
        eIrsaliyeID: eid,
        guid: "",
        subeAdi: "",
        magazaNo: null,
        notHam: "",
        subeEslesen: "",
        subeKaynak: "",
        xmlHata: "",
        onbellekten: false,
      });
      continue;
    }
    const satir = {
      eIrsaliyeID: eid,
      guid: cached.guid,
      subeAdi: cached.subeAdi,
      magazaNo: cached.magazaNo,
      notHam: cached.notHam,
      subeEslesen: cached.subeEslesen,
      subeKaynak: cached.subeKaynak,
      xmlHata: cached.xmlHata,
      onbellekten: true,
    };
    arifogluIrsaliyeOnbellekSubeUygula(cached, satir, kullaniciKodu);
    harita.set(eid, satir);
  }

  const guidEksik = eIds.filter((eid) => !String(harita.get(eid)?.guid || "").trim());
  if (guidEksik.length) {
    const ilk = String(p.ilkTarih || "").trim();
    const son = String(p.sonTarih || "").trim();
    if (ilk && son) {
      const liste = await mikroArifogluIrsaliyeListesi({
        kullaniciKodu,
        sifre,
        calismaYili,
        ilkTarih: ilk,
        sonTarih: son,
        filtreCariUnvan,
        xmlSubeHesapla: false,
        sadeceOlusturuldu: false,
      });
      if (liste.basarili && Array.isArray(liste.irsaliyeler)) {
        /** @type {Map<string, Record<string, unknown>>} */
        const listeMap = new Map();
        for (const row of liste.irsaliyeler) {
          const eid = String(row.eIrsaliyeID || "")
            .trim()
            .toLocaleUpperCase("tr-TR");
          if (!eid || listeMap.has(eid)) continue;
          listeMap.set(eid, row);
        }
        for (const eid of guidEksik) {
          const hit = listeMap.get(eid);
          if (!hit) continue;
          const mevcut = harita.get(eid) || {
            eIrsaliyeID: eid,
            guid: "",
            subeAdi: "",
            magazaNo: null,
            notHam: "",
            subeEslesen: "",
            subeKaynak: "",
            xmlHata: "",
            onbellekten: false,
          };
          mevcut.guid = String(hit.guid || "").trim();
          mevcut.irsaliyeDurumKodu = String(hit.irsaliyeDurumKodu || "");
          mevcut.irsaliyeDurumAciklamasi = String(
            hit.irsaliyeDurumAciklamasi || "",
          );
          mevcut.gIBDurumKodu = String(hit.gIBDurumKodu || "");
          mevcut.gIBDurumAciklamasi = String(hit.gIBDurumAciklamasi || "");
          if (hit.subeAdi && !mevcut.subeAdi) {
            mevcut.subeAdi = hit.subeAdi;
            mevcut.magazaNo = hit.magazaNo ?? null;
            mevcut.notHam = hit.notHam || "";
            mevcut.subeEslesen = hit.subeEslesen || "";
            mevcut.subeKaynak = hit.subeKaynak || "";
            mevcut.onbellekten = !!hit.onbellekten;
          }
          harita.set(eid, mevcut);
        }
      }
    }
  }

  const xmlGerek = eIds
    .map((eid) => harita.get(eid))
    .filter(
      (s) =>
        s &&
        String(s.guid || "").trim() &&
        !String(s.subeAdi || "").trim(),
    );

  if (xmlGerek.length) {
    const guidler = [
      ...new Set(xmlGerek.map((s) => String(s.guid || "").trim()).filter(Boolean)),
    ];
    const xmlSonuc = await mikroArifogluIrsaliyeSubeToplu({
      kullaniciKodu,
      sifre,
      calismaYili,
      guids: guidler,
      xmlParalel: p.xmlParalel,
    });
    if (xmlSonuc.basarili && Array.isArray(xmlSonuc.sonuclar)) {
      /** @type {Map<string, Record<string, unknown>>} */
      const byGuid = new Map();
      for (const row of xmlSonuc.sonuclar) {
        const g = String(row.guid || "").trim();
        if (g) byGuid.set(g, row);
      }
      for (const satir of xmlGerek) {
        const g = String(satir.guid || "").trim();
        const hit = byGuid.get(g);
        if (!hit) continue;
        satir.subeAdi = hit.subeAdi || "";
        satir.magazaNo = hit.magazaNo ?? null;
        satir.notHam = hit.notHam || "";
        satir.subeEslesen = hit.subeEslesen || "";
        satir.subeKaynak = hit.subeKaynak || "";
        satir.xmlHata = hit.xmlHata || "";
        satir.onbellekten = !!hit.onbellekten;
      }
    }
  }

  const sonuclar = eIds.map((eid) => harita.get(eid));
  return {
    basarili: true,
    sonuclar,
    onbellekten: sonuclar.filter((s) => s?.onbellekten).length,
    subeli: sonuclar.filter((s) => String(s?.subeAdi || "").trim()).length,
  };
}

app.post("/api/login", async (req, res) => {
  try {
    const body = req.body || {};
    const sonuc = await mikroSadeceGiris({
      kullaniciKodu: body.kullaniciKodu ?? "SRV",
      sifre: body.sifre ?? "",
      calismaYili: body.calismaYili ?? "2026",
      firmaNo: body.firmaNo,
      subeNo: body.subeNo,
    });
    const veriTabani = String(body.veriTabani ?? "");
    const { girisIstek: _gi, girisYanit: _gy, ...ozet } = sonuc;
    return res.status(200).json({ ...ozet, veriTabani });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * Sabit marka listesi (Yöre Süt, Arifoğlu). Mikro’dan fatura çekilmez.
 */
app.post("/api/markalar", async (req, res) => {
  try {
    const body = req.body || {};
    const kullaniciKodu = String(body.kullaniciKodu || "").trim();
    if (!kullaniciKodu) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }

    const cy = Number.parseInt(String(body.calismaYili ?? "2026"), 10) || 2026;
    const ilk =
      (body.ilkTarih && String(body.ilkTarih).trim()) || `${cy}-01-02`;
    const son = (body.sonTarih && String(body.sonTarih).trim()) || todayYmd();
    const markalar = markalarSabitKatalogListe();

    return res.json({
      basarili: true,
      tarihAraligi: { ilk, son },
      toplamGelen: null,
      markalar,
      varsayilanCariUnvan: YORE_CARI_UNVAN,
      sabitKatalog: true,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/** Oturumdaki kimlik bilgisiyle tarih aralığını değiştirip marka faturalarını yeniler */
app.post("/api/yore-faturalar", async (req, res) => {
  try {
    const {
      kullaniciKodu,
      sifre,
      calismaYili = "2026",
      ilkTarih,
      sonTarih,
      filtreCariUnvan,
    } = req.body || {};

    if (!String(kullaniciKodu || "").trim()) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }
    const ilk = String(ilkTarih || "").trim();
    const son = String(sonTarih || "").trim();
    if (!ilk || !son) {
      return res.status(400).json({
        basarili: false,
        hata: "Başlangıç ve bitiş tarihi zorunludur.",
      });
    }
    if (ilk > son) {
      return res.status(400).json({
        basarili: false,
        hata: "Bitiş tarihi başlangıçtan önce olamaz.",
      });
    }

    const filtre =
      String(filtreCariUnvan || "").trim() || YORE_CARI_UNVAN;

    const sonuc = await mikroYoreFaturaListesi({
      kullaniciKodu,
      sifre,
      calismaYili,
      ilkTarih: ilk,
      sonTarih: son,
      filtreCariUnvan: filtre,
      size: 250,
    });

    if (!sonuc.basarili) {
      return res.status(200).json({
        basarili: false,
        hata: sonuc.hata || "Liste alınamadı.",
        girisOk: sonuc.girisOk,
      });
    }

    const { girisIstek: _gi, faturaIstek: _fi, markalar: _m, ...ozet } = sonuc;
    return res.json({ basarili: true, ...ozet });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/** Arifoğlu gelen e-irsaliyeler (EIrsaliyeListesiV2) + XML Not → şube */
app.post("/api/arifoglu-irsaliyeler", async (req, res) => {
  try {
    const {
      kullaniciKodu,
      sifre,
      calismaYili = "2026",
      ilkTarih,
      sonTarih,
      filtreCariUnvan,
      xmlSubeHesapla = true,
      xmlParalel,
    } = req.body || {};

    if (!String(kullaniciKodu || "").trim()) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }
    const ilk = String(ilkTarih || "").trim();
    const son = String(sonTarih || "").trim();
    if (!ilk || !son) {
      return res.status(400).json({
        basarili: false,
        hata: "Başlangıç ve bitiş tarihi zorunludur.",
      });
    }
    if (ilk > son) {
      return res.status(400).json({
        basarili: false,
        hata: "Bitiş tarihi başlangıçtan önce olamaz.",
      });
    }

    const filtre =
      String(filtreCariUnvan || "").trim() || ARIFOLU_CARI_UNVAN || "Arifoğlu";

    const sonuc = await mikroArifogluIrsaliyeListesi({
      kullaniciKodu,
      sifre,
      calismaYili,
      ilkTarih: ilk,
      sonTarih: son,
      filtreCariUnvan: filtre,
      size: 250,
      xmlSubeHesapla: xmlSubeHesapla !== false,
      xmlParalel,
    });

    if (!sonuc.basarili) {
      return res.status(200).json({
        basarili: false,
        hata: sonuc.hata || "Liste alınamadı.",
        girisOk: sonuc.girisOk,
      });
    }

    const {
      girisIstek: _gi,
      irsaliyeIstek: _ii,
      irsaliyeYanit: _iy,
      ...ozet
    } = sonuc;
    return res.json({ basarili: true, ...ozet });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/** Arifoğlu e-irsaliye kabul — Mikro Jump 360231 (aç, giriş, tarih filtresi). */
app.post("/api/arifoglu-irsaliye-kabul-jump", (req, res) => {
  try {
    const body = req.body || {};
    const ilkTarih = String(body.ilkTarih ?? body.tarihIlk ?? "").trim();
    const sonTarih = String(body.sonTarih ?? body.tarihSon ?? "").trim();
    const eIrsaliyeID = String(
      body.eIrsaliyeID ?? body.eIrsaliyeId ?? body.irsaliyeNo ?? "",
    ).trim();
    const magazaNoRaw = body.magazaNo ?? body.depoNo;
    const magazaNo =
      magazaNoRaw != null && Number.isFinite(Number(magazaNoRaw))
        ? Math.trunc(Number(magazaNoRaw))
        : undefined;
    const projeKodu = String(body.projeKodu ?? "").trim();
    const sorumlulukKodu = String(body.sorumlulukKodu ?? "").trim();
    const subeAdi = String(body.subeAdi ?? "").trim();

    if (!ilkTarih || !sonTarih) {
      return res.status(400).json({
        basarili: false,
        hata: "Başlangıç ve bitiş tarihi zorunludur.",
      });
    }
    const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
    if (!ymdRe.test(ilkTarih) || !ymdRe.test(sonTarih)) {
      return res.status(400).json({
        basarili: false,
        hata: "Tarihler YYYY-MM-DD olmalı.",
      });
    }
    if (ilkTarih > sonTarih) {
      return res.status(400).json({
        basarili: false,
        hata: "Bitiş tarihi başlangıçtan önce olamaz.",
      });
    }

    const mikroJump = mikroJumpArifogluAkisiniBaslat({
      ilkTarih,
      sonTarih,
      eIrsaliyeID,
      magazaNo,
      subeAdi: subeAdi || undefined,
      projeKodu: projeKodu || undefined,
      sorumlulukKodu: sorumlulukKodu || undefined,
    });
    if (!mikroJump.baslatildi) {
      return res.status(500).json({
        basarili: false,
        hata: mikroJump.hata || "Mikro Jump akışı başlatılamadı.",
      });
    }

    console.log(
      `[ivmegida][arifoglu-jump] İrsaliye kabul başlatıldı (pid=${String(mikroJump.pid ?? "?")}, ${eIrsaliyeID || "—"}, ${ilkTarih}→${sonTarih}).`,
    );

    return res.json({
      basarili: true,
      pid: mikroJump.pid,
      gorevId: mikroJump.gorevId,
      ilkTarih,
      sonTarih,
      eIrsaliyeID: eIrsaliyeID || undefined,
      mesaj:
        "Mikro Jump açılıyor; 360231 e-irsaliye ekranında tarih aralığı girilecek.",
    });
  } catch (err) {
    console.error("[ivmegida][arifoglu-jump]", err);
    return res.status(500).json({
      basarili: false,
      hata: err instanceof Error ? err.message : String(err ?? ""),
    });
  }
});

/** Arifoğlu e-irsaliye kabul — Mikro Jump görev durumu (UI poll). */
app.get("/api/arifoglu-irsaliye-kabul-jump-durum/:gorevId", (req, res) => {
  try {
    const gorevId = String(req.params.gorevId ?? "").trim();
    if (!gorevId) {
      return res.status(400).json({ basarili: false, hata: "gorevId gerekli." });
    }
    const dosya = mikroJumpArifogluSonucDosyasi(gorevId);
    if (!fs.existsSync(dosya)) {
      return res.json({
        basarili: true,
        bitti: false,
        durum: "bekleniyor",
        mesaj: "Görev henüz başlamadı.",
      });
    }
    const j = JSON.parse(fs.readFileSync(dosya, "utf8"));
    return res.json({ basarili: true, ...j });
  } catch (err) {
    console.error("[ivmegida][arifoglu-jump-durum]", err);
    return res.status(500).json({
      basarili: false,
      hata: err instanceof Error ? err.message : String(err ?? ""),
    });
  }
});

/** Arifoğlu irsaliye GUID listesi → XML Not ile şube (toplu, en fazla 120) */
app.post("/api/arifoglu-irsaliye-sube", async (req, res) => {
  try {
    const {
      kullaniciKodu,
      sifre,
      calismaYili = "2026",
      guids,
      xmlParalel,
    } = req.body || {};

    if (!String(kullaniciKodu || "").trim()) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }

    const sonuc = await mikroArifogluIrsaliyeSubeToplu({
      kullaniciKodu,
      sifre,
      calismaYili,
      guids,
      xmlParalel,
    });

    if (!sonuc.basarili) {
      return res.status(200).json({
        basarili: false,
        hata: sonuc.hata || "Şube hesaplanamadı.",
        girisOk: sonuc.girisOk,
      });
    }

    const { girisIstek: _gi, ...ozet } = sonuc;
    return res.json({ basarili: true, ...ozet });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/** Arifoğlu e-irsaliye no (ARI…) → şube (önbellek / XML) */
app.post("/api/arifoglu-irsaliye-sube-by-eid", async (req, res) => {
  try {
    const {
      kullaniciKodu,
      sifre,
      calismaYili = "2026",
      eIrsaliyeIDs,
      ilkTarih,
      sonTarih,
      filtreCariUnvan,
      xmlParalel,
    } = req.body || {};

    if (!String(kullaniciKodu || "").trim()) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı kodu zorunludur.",
      });
    }
    if (sifre === undefined || sifre === null) {
      return res.status(400).json({
        basarili: false,
        hata: "Şifre zorunludur.",
      });
    }

    const sonuc = await mikroArifogluIrsaliyeSubeByEIds({
      kullaniciKodu,
      sifre,
      calismaYili,
      eIrsaliyeIDs,
      ilkTarih,
      sonTarih,
      filtreCariUnvan,
      xmlParalel,
    });

    if (!sonuc.basarili) {
      return res.status(200).json({
        basarili: false,
        hata: sonuc.hata || "Şube hesaplanamadı.",
      });
    }

    return res.json({ basarili: true, ...sonuc });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

function muhasebeAsistanSistemYazisi(faturaOzeti) {
  let json;
  try {
    json = JSON.stringify(faturaOzeti ?? {}, null, 2);
  } catch {
    json = "{}";
  }
  return `Sen Türkçe konuşan İvme uygulamasının «İvme sohbet» deneyimindesin: kullanıcı gelen e-faturalar listesi üzerindeyken yardım istiyor; muhasebe ve e-Fatura konularında pratik özet verirsin.
Kullanıcının şu anda ekranda gördüğü gelen fatura listesinin ÖZETİ aşağıdaki JSON'dadır. Sorularda önce bu bağlamı kullan; eksik bilgi varsa açıkça söyle.
Verdiğin bilgiler genel açıklama niteliğindedir; resmi vergi/muhasebe danışmanlığı değildir. Kesin işlemler için kullanıcıyı şirket muhasebesi ve mevzuatla doğrulamaya yönlendir.

Fatura listesi özeti (JSON):
${json}

Kurallar:
- Kök nesnedeki «indeksIrsaliyeNoEFaturaId»: tam irsaliye numarası → bu bağlamdaki e-Fatura ID listesi. Kullanıcı irsaliye söylediğinde önce burayı kullan, sonra ilgili «faturalar» girdisinin kalemlerini ve şubesini oku.
- «indeksSubeyeGoreEFaturaId»: şube adı anahtarı → e-Fatura ID listesi. Kullanıcı şube adı veya mağaza ile sorunca uygun anahtarı eşle (yazım/büyük-küçük harf toleranslı «bilinenSubeAdlari» ile karşılaştır).
- Her fatura satırında «irsaliyeNumaralari», «siparisReferanslari», «subeAdi», «magazaNo», «belgeXmlIslendi» ve «kalemler» birlikte değerlendirilir; şube önce karttan sonra sipariş önekinden türetilir.
- «kalemler» dizisi varsa bunlar e-fatura XML satırlarıdır: birimFiyat, satır tutarı, para kodları; «kdvOranlariYuzde» UBL satır vergisindeki yüzdeler (virgülle ayrılmış olabilir); «satirVergiTutari» satır vergi tutarıdır.
- «stokBaglam»: Mikro StokListesi özet tamponu — tamponKayitSayisi, kdvPerakendeDagilimOzeti (pointer dağılımı), ornekStokKartlari (örnek kayıtlar: sto_perakende_vergi, sto_toptan_vergi, sto_standartmaliyet, sto_pasif_fl, birim). «sonIkiYuklemeKarsilastirmasi»: tampon son yenilenmeden önceki anlık ile şimdiki kartların fark özeti (isim, vergi işaretleri, birim, pasif, standart maliyet); kullanıcı «eskiden şimdiye stok değişti mi» diye sorunca burayı kullan.
- «sto_standartmaliyet» çoğu Mikro kurulumunda maliyet / kart göstergesi olarak düşünülür; garantili «perakende satış birim fiyatı» alanı değildir. Satır bazlı net satış fiyatı sorularında önce fatura «kalemler»indeki birimFiyat / tutar alanlarına bak.
- «gecmisFaturaOzeti»: yerel SQLite arşivinden işlenmiş faturaların kısa listesi (UUID, e-Fatura no, kalem sayısı, irsaliye güncelleme, Mikro kabul durumu/zamanı, XML’nin arşivde olup olmadığı). Varsayılan bağlamda hem kabul bekleyen hem tamamlanan özetler gelebilir; tam kayıt/kalem/XML için kullanıcıya «Geçmiş faturalar» → «Detay» öner.
- Mikro «sto_perakende_vergi» / «sto_toptan_vergi» ile fatura satırı «kdvOranlariYuzde» farklı kaynaklardır; kullanıcıya karıştırmadan ikisini ayrı anlat.
- «kalemDurumu» «yuklenmedi» veya «belgeXmlIslendi» false ise satır/irsaliye/şube eksik olabilir; uydurma, kullanıcıya liste tamamlama veya «Kalemler» öner.
- «stokBaglam.tamponHazir» false ise Mikro stok tamponu henüz dolmamış olabilir (liste yükleme veya İrsaliye öncesi bekleyin); stok sorularında bunu belirt.
- Bu JSON dışında PDF/Mikro ham tablo yoksa «bu özet veride yok» de.
- Kısa, madde işaretli Türkçe yanıtlar; kişisel veri uydurma.`;
}

/* ========== Arifoğlu fatura akışı ==========
 * POST /api/arifoglu-fatura-plan   → SALT OKUNUR: fatura XML + Mikro ARI irsaliye satırları → plan
 * POST /api/arifoglu-fatura-uygula → Mikro’ya YAZAR (IrsaliyeDuzeltV2 + IrsaliyedenFatura);
 *   .env ARIFOGLU_CANLI=1 değilse kapalıdır (403). GİB kabul, bağlama ve evrak no düzeltme burada yok.
 */
const ARIFOGLU_CANLI = String(process.env.ARIFOGLU_CANLI ?? "").trim() === "1";

/**
 * @param {Record<string, unknown>} body
 */
async function arifogluFaturaPlaniHazirla(body) {
  const kullaniciKodu = String(body.kullaniciKodu || "").trim();
  const sifre = body.sifre ?? "";
  const cy = Number.parseInt(String(body.calismaYili), 10) || 2026;
  const faturaGuid = String(body.faturaGuid ?? body.guid ?? "").trim();
  if (!kullaniciKodu || !faturaGuid) {
    return { basarili: false, hata: "kullaniciKodu ve faturaGuid zorunludur." };
  }

  const xmlSon = await mikroEBelgeXmlGetir({
    uuid: faturaGuid,
    kullaniciKodu,
    sifre,
    calismaYili: cy,
    eFaturaTipi: 1,
    eBelgeTipi: 1,
  });
  if (!xmlSon.basarili || !xmlSon.xml) {
    return { basarili: false, hata: `Fatura XML alınamadı: ${xmlSon.hata || "boş yanıt"}` };
  }
  const faturaOzet = arifogluFaturaXmlOku(xmlSon.xml);
  const belgeler = faturaOzet.irsaliyeler.filter((b) => /^[A-Z0-9]{3,40}$/i.test(b));

  const mikroGovde = {
    ApiKey: API_KEY || "",
    CalismaYili: cy,
    FirmaKodu: FIRMA_KODU,
    KullaniciKodu: kullaniciKodu,
    Sifre: buildPasswordHash(sifre),
  };

  /** Her irsaliye belge no ile ayrı okunur (sth_belge_no sorgu çıktısında yok; satırı belgeye bağlamak için). */
  /** @type {Record<string, unknown>[]} */
  const mikroSatirlar = [];
  /** @type {string[]} */
  const okumaHatalari = [];
  const kuyruk = [...belgeler];
  async function isci() {
    while (kuyruk.length) {
      const belge = /** @type {string} */ (kuyruk.shift());
      try {
        const sonuc = await irsaliyeParsedListStokHareketSqlVeriTwinCalistir(
          mikroGovde,
          [{ raw: belge, seri: "__ARIFOGLU_BELGE__", sira: -1 }],
          { belgeNoEsle: true },
        );
        if (!sonuc.paketGrid.ok && !sonuc.paketJson.ok) {
          okumaHatalari.push(`${belge}: SqlVeri HTTP hatası`);
          continue;
        }
        for (const r of sonuc.picked?.satirlar ?? []) {
          mikroSatirlar.push({ .../** @type {Record<string, unknown>} */ (r), sth_belge_no: belge });
        }
      } catch (e) {
        okumaHatalari.push(`${belge}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, kuyruk.length) }, () => isci()));

  /** @type {Record<string, { subeAdi?: string, depoNo?: number | null, projeKodu?: string, sorumlulukKodu?: string }>} */
  const subeBilgisi = {};
  try {
    const onbellek = arifogluIrsaliyeDbGetByEIds(kullaniciKodu, belgeler);
    for (const b of belgeler) {
      const s = onbellek.get(b.toLocaleUpperCase("tr-TR"));
      if (!s) continue;
      const depoNo = Number(s.magazaNo) || null;
      subeBilgisi[b] = {
        subeAdi: String(s.subeAdi ?? ""),
        depoNo,
        projeKodu: arifogluProjeKoduCoz({ subeAdi: s.subeAdi, magazaNo: depoNo }),
        sorumlulukKodu: arifogluSrmmKoduCoz({ subeAdi: s.subeAdi, magazaNo: depoNo }),
      };
    }
  } catch {
    /* şube önbelleği opsiyonel */
  }

  const plan = arifogluFaturaPlaniOlustur({ faturaXml: xmlSon.xml, mikroSatirlar, subeBilgisi });
  for (const h of okumaHatalari) plan.hatalar.push(`Mikro okuma: ${h}`);
  plan.uygulanabilir = plan.hatalar.length === 0;
  return { basarili: true, plan, canliAcik: ARIFOGLU_CANLI };
}

app.post("/api/arifoglu-fatura-plan", async (req, res) => {
  try {
    const sonuc = await arifogluFaturaPlaniHazirla(req.body || {});
    res.status(sonuc.basarili ? 200 : 400).json(sonuc);
  } catch (err) {
    console.error(err);
    res.status(500).json({ basarili: false, hata: err instanceof Error ? err.message : "Sunucu hatası" });
  }
});

app.post("/api/arifoglu-fatura-uygula", async (req, res) => {
  try {
    if (!ARIFOGLU_CANLI) {
      return res.status(403).json({
        basarili: false,
        hata: "Arifoğlu canlı uygulama kapalı (.env’de ARIFOGLU_CANLI=1 değil). Yalnızca plan görüntülenebilir.",
      });
    }
    const body = req.body || {};
    if (body.onay !== true) {
      return res.status(400).json({ basarili: false, hata: "Uygulama için açık onay (onay: true) gerekli." });
    }
    const hazir = await arifogluFaturaPlaniHazirla(body);
    if (!hazir.basarili) return res.status(400).json(hazir);
    const { plan } = hazir;
    if (!plan.uygulanabilir) {
      return res.status(409).json({ basarili: false, hata: "Plan uygulanabilir değil; hataları giderin.", plan });
    }

    const yerel = `http://127.0.0.1:${PORT}`;
    const auth = {
      kullaniciKodu: String(body.kullaniciKodu || "").trim(),
      sifre: body.sifre ?? "",
      calismaYili: body.calismaYili,
    };
    /** @type {{ irsaliyeNo: string, sth_Guid: string, basarili: boolean, hata?: string }[]} */
    const duzeltmeler = [];
    for (const ip of plan.irsaliyeler) {
      for (const s of ip.satirlar) {
        if (!s.degisecek) continue;
        const r = await fetch(`${yerel}/api/irsaliye-duzelt`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...auth,
            amac: "tutar-duzeltme",
            satirGuncelle: { sth_Guid: s.sth_Guid, ...s.hedef },
          }),
        });
        const j = await r.json().catch(() => ({}));
        const ok = j?.basarili === true;
        duzeltmeler.push({ irsaliyeNo: ip.irsaliyeNo, sth_Guid: s.sth_Guid, basarili: ok, ...(ok ? {} : { hata: String(j?.hata || "IrsaliyeDuzeltV2 başarısız") }) });
        if (!ok) {
          return res.status(502).json({
            basarili: false,
            hata: `İrsaliye satırı düzeltilemedi (${ip.irsaliyeNo}); fatura oluşturulmadı.`,
            duzeltmeler,
            plan,
          });
        }
      }
    }

    const fp = plan.irsaliyedenFatura;
    const rF = await fetch(`${yerel}/api/irsaliyeden-fatura-olustur`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...auth,
        irsaliyeNos: fp.irsaliyeNos,
        faturaBelgeNo: fp.faturaBelgeNo,
        faturaEvraknoSeri: fp.faturaEvraknoSeri,
        issueDateIso: fp.issueDateIso,
        topluKabulAkisi: true,
        ...(fp.irsaliyeNos.length > 1 ? { cariIrsaliyeleriBirlestir: true } : {}),
      }),
    });
    const faturaSonuc = await rF.json().catch(() => ({ basarili: false, hata: "Yanıt okunamadı." }));
    res.status(faturaSonuc?.basarili ? 200 : 502).json({
      basarili: faturaSonuc?.basarili === true,
      duzeltmeler,
      faturaSonuc,
      not: "GİB gelen fatura kabulü, Mikro Jump bağlama ve evrak no düzeltmesi bu adımda yapılmadı.",
      plan,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ basarili: false, hata: err instanceof Error ? err.message : "Sunucu hatası" });
  }
});

function openaiYanitMetniCikar(apiJson) {
  const t = apiJson?.choices?.[0]?.message?.content;
  return typeof t === "string" ? t.trim() : "";
}

/**
 * Stok kartı için Mikro uyumlu birim + küme kodu önerisi (OpenAI JSON modu).
 * Gövde: sto_isim (zorunlu), sto_kod?, invoicedQtyBirim?, invoicedQty?
 *
 * Küme kodu kullanıcı adında kural yakalanırsa `sto_anagrup_kod` o etikete sabitlenir;
 * yakalanamazsa yapay zekâ yalnızca whitelist'ten seçer (01–18, 90–93).
 */
app.post("/api/stok-alan-ai-oneri", async (req, res) => {
  try {
    if (!String(OPENAI_API_KEY || "").trim()) {
      return res.status(503).json({
        basarili: false,
        hata:
          "OPENAI_API_KEY yok — sto_birim1_ad ve sto_anagrup_kod için yapay zekâ kullanılamıyor. .env ile OPENAI_API_KEY ekleyin.",
      });
    }

    const body = req.body || {};
    const sto_isim = String(body.sto_isim || "").trim();
    if (!sto_isim) {
      return res.status(400).json({ basarili: false, hata: "sto_isim zorunlu." });
    }

    const sto_kod = String(body.sto_kod ?? body.sto_Kod ?? "").trim();
    const ublBirim = String(
      body.invoicedQtyBirim ??
      body.invoicedQuantityBirimi ??
      body.invoiceQtyBirim ??
      body.ublBirim ??
      "",
    ).trim();
    const ublQty = String(
      body.invoicedQty ?? body.invoicedQuantity ?? body.qty ?? "",
    ).trim();

    // Faturanın gerçek birim kodu satış biriminin en güvenilir kaynağıdır;
    // eşlenebiliyorsa AI tahmininden önceliklidir (ürün adındaki gramaj birim değildir).
    const ublBirimMap = ublBirimKoduIzinliBirimeMap(ublBirim);

    const kuralAna = stokAnagrupEtiketiKuraldan(sto_isim);
    const izinListesiJson = JSON.stringify(
      STOK_CINS_SECENEKLERI.map((x) => ({
        kod: x.kodEtiket,
        aciklama: x.aciklama,
      })),
    );
    const izinCsv = stokAnagrupKoduWhitelist().join(", ");

    const sistem = [
      "Sen Türkiye’de kullanılan Mikro tabanlı envanter/Stok kartı alanlarını seçiyorsun.",
      'Yanıtı YALNIZCA tek JSON nesnesi olarak ver — başına/sonuna serbest metin ekleme. Şema: {"sto_birim1_ad":"...","sto_anagrup_kod":"..."}',
      `sto_birim1_ad: SADECE şu etiketlerden TAM olarak biri (büyük harf, boşluksuz): ${stokBirim1AdIzinliListeMetni()}.`,
      `sto_birim1_ad KRİTİK KURAL: Birimi ÖNCELİKLE UBL fatura birim koduna göre seç (C62/NIU/PCE/EA/H87/Adet → ADET; KGM → KİLOGRAM; GRM → GRAM; LTR → LİTRE).`,
      "Ürün adındaki ağırlık/hacim ifadeleri (örn. «500GR», «1KG», «250ML», «1LT») AMBALAJ/PAKET içeriğini belirtir; bunlar SATIŞ BİRİMİ DEĞİLDİR. Bu tür paketli/ambalajlı ürünler adetle satılır → sto_birim1_ad = ADET.",
      "GRAM/KİLOGRAM/LİTRE birimini SADECE ürün gerçekten dökme/tartılarak (ambalajsız) satılıyorsa seç. Ürün adında paket gramajı varsa bu bir pakettir → ADET.",
      ublBirimMap
        ? `Bu satır için faturanın birim kodu kesin olarak «${ublBirim}» → sto_birim1_ad = ${ublBirimMap} olmalı.`
        : "",
      `sto_anagrup_kod: Yalnızca şu etiketlerden TAM olarak biri yazılmalı: ${izinCsv}. İki haneliler 01-18 için baştaki sıfırı koru.`,
      "",
      kuralAna
        ? `Dahili küme kuralı: Bu ürün adı için sto_anagrup_kod Kesin olarak "${kuralAna}" olmalı (başka kod verme).`
        : `Dahili küme kuralı YOK — sto_anagrup_kod seçiminde sadece aşağıdaki listeden ürün adına EN uygun küme kodunu seç.`,
      "",
      "Koda göre küme başlıkları (referans JSON):",
      izinListesiJson,
    ].join("\n");

    /** @type {{ role: string, content: string }[]} */
    let messages = [
      { role: "system", content: sistem },
      {
        role: "user",
        content: [
          `Ürün adı: ${sto_isim}`,
          `Önerilen stok kodu: ${sto_kod || "—"}`,
          `UBL fatura satırı miktar birim kodu (varsa): ${ublBirim || "—"}`,
          `UBL miktar miktarı (varsa): ${ublQty || "—"}`,
          "Bu bilgilere göre sto_birim1_ad seç; sto_anagrup_kod için yukarıdaki kurallara uy.",
        ].join("\n"),
      },
    ];

    let sto_birim1_ad_final = "";
    /** @type {string} */
    let sto_anagrup_kod_final = "";
    /** @type {string} */
    let sonHamMetin = "";

    for (let deneme = 0; deneme < 2; deneme++) {
      const upstream = await fetch(`${OPENAI_API_BASE}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: OPENAI_MODEL,
          messages,
          temperature: 0.2,
          max_tokens: 400,
          response_format: { type: "json_object" },
        }),
      });

      const rawText = await upstream.text();
      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        data = { raw: rawText };
      }

      if (!upstream.ok) {
        const apiErr =
          data?.error?.message ||
          (typeof data?.raw === "string"
            ? String(data.raw).slice(0, 500)
            : null) ||
          `Bağlantı hatası (HTTP ${upstream.status})`;
        return res.status(502).json({
          basarili: false,
          hata: apiErr,
        });
      }

      sonHamMetin = openaiYanitMetniCikar(data);
      let jo;
      try {
        jo = JSON.parse(sonHamMetin);
      } catch {
        if (deneme === 1) {
          return res.status(502).json({
            basarili: false,
            hata: "Model JSON döndürmedi.",
            yanitHam: sonHamMetin.slice(0, 500),
          });
        }
        messages.push({ role: "assistant", content: sonHamMetin || "{}" });
        messages.push({
          role: "user",
          content:
            "Çıktı geçersiz JSON. Yalnızca tek bir JSON nesnesi ver: {\"sto_birim1_ad\":\"...\",\"sto_anagrup_kod\":\"...\"}",
        });
        continue;
      }

      sto_birim1_ad_final = stokBirim1AdIzinliyeIndir(
        mikroStoBirim1AdNormalizeEt(
          jo?.sto_birim1_ad ?? jo?.birim ?? jo?.birim1,
        ),
      );

      // Faturanın gerçek birim kodu eşlenebiliyorsa AI tahminini geçersiz kılar.
      if (ublBirimMap) sto_birim1_ad_final = ublBirimMap;

      const aiAgHam = jo?.sto_anagrup_kod ?? jo?.anagrup ?? jo?.ana_grup;
      const aiAgNorm = kuralAna
        ? kuralAna
        : stokAnagrupEtiketiniNormalizeEt(aiAgHam);

      sto_anagrup_kod_final = aiAgNorm;

      const agrOk =
        sto_anagrup_kod_final && stokAnagrupKoduGecerliMi(sto_anagrup_kod_final);
      const birOk = Boolean(sto_birim1_ad_final);

      if (birOk && agrOk) {
        break;
      }

      if (deneme === 1) {
        return res.status(200).json({
          basarili: false,
          hata: !birOk
            ? "Model izin verilen sto_birim1_ad döndürmedi."
            : "Model geçerli sto_anagrup_kod döndürmedi.",
          kurumsalKuralAnagrup: kuralAna,
          yanitHam: sonHamMetin.slice(0, 450),
        });
      }

      const anagrupDuzmesi =
        !agrOk && kuralAna
          ? `'sto_anagrup_kod' değişmez ve '${kuralAna}' olmalıdır. Önceki: ${JSON.stringify(aiAgHam)}`
          : !agrOk
            ? `sto_anagrup_kod olarak SADECE şunlardan TAM birini seç: ${izinCsv}. Önceki: ${JSON.stringify(aiAgHam)}`
            : "";

      messages.push({
        role: "assistant",
        content: sonHamMetin,
      });
      messages.push({
        role: "user",
        content: [
          !birOk
            ? `sto_birim1_ad boş veya izin listesinde yok. SADECE şunlardan biri: ${stokBirim1AdIzinliListeMetni()}. Ürün ve UBL birim koduna göre seç.`
            : `sto_birim1_ad kabul (${sto_birim1_ad_final}).`,
          anagrupDuzmesi,
          "Yalnızca tek JSON yeniden yaz.",
        ].filter(Boolean).join("\n"),
      });
    }

    return res.json({
      basarili: true,
      sto_birim1_ad: sto_birim1_ad_final,
      sto_anagrup_kod: sto_anagrup_kod_final,
      kurumsalKuralAnagrup: kuralAna,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

/**
 * İvme sohbet API — liste bağlamı istemciden gelir.
 * Gövde: { messages: [{ role: "user"|"assistant", content: string }], faturaOzeti?: object }
 */
app.post("/api/muhasebe-asistan", async (req, res) => {
  try {
    if (!String(OPENAI_API_KEY).trim()) {
      return res.status(503).json({
        basarili: false,
        hata:
          "İvme sohbeti yapılandırılmadı. Proje kökündeki .env dosyasına API anahtarını ekleyin ve sunucuyu yeniden başlatın.",
      });
    }

    const body = req.body || {};
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const faturaOzeti =
      body.faturaOzeti && typeof body.faturaOzeti === "object"
        ? body.faturaOzeti
        : {};

    if (messages.length === 0) {
      return res.status(400).json({
        basarili: false,
        hata: "En az bir mesaj gerekli.",
      });
    }

    const sonKullanici = [...messages].reverse().find((m) => m?.role === "user");
    if (!String(sonKullanici?.content ?? "").trim()) {
      return res.status(400).json({
        basarili: false,
        hata: "Kullanıcı mesajı boş olamaz.",
      });
    }

    const maxTur = 20;
    const kirpik = messages.slice(-maxTur);
    /** @type {{ role: "system" | "user" | "assistant", content: string }[]} */
    const chatMsgs = [
      { role: "system", content: muhasebeAsistanSistemYazisi(faturaOzeti) },
    ];
    for (const m of kirpik) {
      const role = m.role === "assistant" ? "assistant" : "user";
      if (role !== "assistant" && role !== "user") continue;
      const content = String(m.content ?? "").slice(0, 14000);
      if (!content.trim()) continue;
      chatMsgs.push({ role, content });
    }

    if (chatMsgs.length < 2) {
      return res.status(400).json({
        basarili: false,
        hata: "Geçerli sohbet içeriği yok.",
      });
    }

    if (chatMsgs[chatMsgs.length - 1].role !== "user") {
      return res.status(400).json({
        basarili: false,
        hata: "Son mesaj kullanıcıdan olmalı.",
      });
    }

    const upstream = await fetch(`${OPENAI_API_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: OPENAI_MODEL,
        messages: chatMsgs,
        temperature: 0.35,
        max_tokens: 4096,
      }),
    });

    const rawText = await upstream.text();
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      data = { raw: rawText };
    }

    if (!upstream.ok) {
      const apiErr =
        data?.error?.message ||
        (typeof data?.raw === "string" ? data.raw.slice(0, 500) : null) ||
        `Bağlantı hatası (HTTP ${upstream.status})`;
      return res.status(502).json({
        basarili: false,
        hata: apiErr,
      });
    }

    const yanit = openaiYanitMetniCikar(data);
    if (!yanit) {
      return res.status(200).json({
        basarili: false,
        hata: "İvme yanıt üretemedi (boş model çıktısı).",
        yanitHam: data,
      });
    }

    return res.json({ basarili: true, yanit });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      basarili: false,
      hata: err.message || "Sunucu hatası",
    });
  }
});

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";

function lanIpv4() {
  const ifs = os.networkInterfaces();
  for (const list of Object.values(ifs)) {
    for (const addr of list || []) {
      const v4 =
        addr.family === "IPv4" || addr.family === 4;
      if (v4 && !addr.internal) return addr.address;
    }
  }
  return null;
}

const server = app.listen(PORT, HOST, () => {
  console.log(`Yerel: http://127.0.0.1:${PORT}`);
  const lan = lanIpv4();
  if (lan) console.log(`Ağ:    http://${lan}:${PORT}`);
  if (!String(OPENAI_API_KEY).trim()) {
    console.warn(
      `[ivmegida] OPENAI_API_KEY boş — İvme sohbet ve stok birim/analiz (POST /api/stok-alan-ai-oneri) için .env ekleyin. Denenen yol: ${envPrimary} (var: ${fs.existsSync(envPrimary)})`,
    );
  }
  if (stokKartDbYapilandirildiMi()) {
    void Promise.all([stokKartDbAktifMi(), faturaMariaDbAktifMi()]).then(
      ([stokOk, faturaOk]) => {
        const dbAd = String(process.env.MARIADB_DATABASE ?? "").trim();
        if (stokOk) {
          console.log(`[ivmegida] Stok önbelleği: MariaDB (${dbAd}) hazır.`);
        }
        if (faturaOk) {
          console.log(`[ivmegida] Fatura arşivi: MariaDB (${dbAd}) hazır.`);
        }
        if (!stokOk && !faturaOk) {
          console.warn(
            "[ivmegida] MariaDB yapılandırıldı ancak bağlantı kurulamadı — MARIADB_HOST ve Remote MySQL IP iznini kontrol edin.",
          );
        }
      },
    );
  } else {
    console.warn(
      "[ivmegida] MariaDB yapılandırması yok — stok tamponu ve fatura arşivi yalnızca yerel SQLite / Mikro ile çalışır.",
    );
  }
});

server.on("error", (err) => {
  const code = err && typeof err === "object" && "code" in err ? err.code : "";
  if (code === "EADDRINUSE") {
    console.error(
      `[ivmegida] Port ${PORT} dolu (EADDRINUSE). Eski Node sürecini kapatın veya başka port: PowerShell → $env:PORT=3001; node server.js`,
    );
    console.error(
      `[ivmegida] Dinleyen PID: netstat -ano | findstr LISTENING — çıktıda :${PORT} satırındaki son sütun PID; taskkill /PID <pid> /F`,
    );
    process.exit(1);
  }
  throw err;
});
