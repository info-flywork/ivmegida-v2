/**
 * Günlük kabul raporu — arşiv kayıtlarından Excel (xlsx) üretir.
 */
import ExcelJS from "exceljs";

const ISTANBUL_TZ = "Europe/Istanbul";
const TEAL = "0F766E";
const TEAL_SOFT = "CCFBF1";
const HEADER_FONT = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
const HEADER_FILL = { type: "pattern", pattern: "solid", fgColor: { argb: TEAL } };

/**
 * @param {Date | string | number} [d]
 */
export function istanbulYmd(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: ISTANBUL_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(dt);
}

/**
 * İstanbul takvim gününün UTC aralığı (TR UTC+3, DST yok).
 * @param {string} ymd YYYY-MM-DD
 */
export function istanbulGunUtcAralik(ymd) {
  const m = String(ymd || "")
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error("tarih YYYY-MM-DD olmalı.");
  const start = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00+03:00`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

/**
 * İstanbul’da [ilkYmd, sonYmd] kapalı aralığının UTC [start, end) karşılığı.
 * @param {string} ilkYmd
 * @param {string} sonYmd
 */
export function istanbulTarihAralikUtc(ilkYmd, sonYmd) {
  const ilk = istanbulGunUtcAralik(ilkYmd);
  const son = istanbulGunUtcAralik(sonYmd);
  if (ilk.startIso > son.startIso) {
    throw new Error("Başlangıç tarihi bitişten sonra olamaz.");
  }
  return { startIso: ilk.startIso, endIso: son.endIso };
}

/**
 * @param {string} ilkYmd
 * @param {string} sonYmd
 */
export function kabulRaporTarihEtiketi(ilkYmd, sonYmd) {
  const a = String(ilkYmd || "").trim();
  const b = String(sonYmd || "").trim();
  if (a && b && a !== b) return `${a} … ${b}`;
  return a || b || "";
}

function metin(v) {
  if (v == null) return "";
  const s = String(v).trim();
  return s === "—" ? "" : s;
}

const RAPOR_KURUS_GIZLE_ESIGI = 0.05;
const RAPOR_KURUS_MIKTAR_TOLERANS = 0.02;

function raporSayiAbsFark(a, b) {
  if (a == null || b == null || a === "" || a === "—") return null;
  const n1 = Number(String(a).replace(",", "."));
  const n2 = Number(String(b).replace(",", "."));
  if (!Number.isFinite(n1) || !Number.isFinite(n2)) return null;
  return Math.abs(n1 - n2);
}

function raporStokAyniMi(eski, yeni) {
  const a = metin(eski);
  const b = metin(yeni);
  if (!a || !b) return true;
  return a.toLocaleLowerCase("tr-TR") === b.toLocaleLowerCase("tr-TR");
}

/**
 * Kuruş/yuvarlama düzeltmesi — Excel’de gösterilmez.
 * @param {Record<string, unknown>} p
 */
function raporKurusGuncellemesiGizlensinMi(p) {
  if (!p || typeof p !== "object") return false;
  if (p.kurusDuzeltme === true) return true;
  const stokEski = p.stokEski ?? p.mikroStokKodu;
  const stokYeni = p.stokYeni ?? p.stokKodu;
  if (!raporStokAyniMi(stokEski, stokYeni)) return false;
  const mikF = raporSayiAbsFark(
    p.miktarEski ?? p.mikroMiktar,
    p.miktarYeni ?? p.miktar,
  );
  if (mikF != null && mikF > RAPOR_KURUS_MIKTAR_TOLERANS) return false;
  const tutarF = raporSayiAbsFark(
    p.tutarEski ?? p.mikroTutar,
    p.tutarYeni ?? p.faturaTutarHaric,
  );
  const bfF = raporSayiAbsFark(
    p.birimFiyatEski ?? p.mikroBirimFiyat,
    p.birimFiyatYeni ?? p.faturaBirimFiyat,
  );
  const vgF = raporSayiAbsFark(
    p.vergiEski ?? p.mikroVergi,
    p.vergiYeni ?? p.faturaVergi,
  );
  const paraFarkVar =
    (tutarF != null && tutarF > 0) ||
    (bfF != null && bfF > 0) ||
    (vgF != null && vgF > 0);
  if (!paraFarkVar) return false;
  return (
    (tutarF == null || tutarF <= RAPOR_KURUS_GIZLE_ESIGI) &&
    (bfF == null || bfF <= RAPOR_KURUS_GIZLE_ESIGI) &&
    (vgF == null || vgF <= RAPOR_KURUS_GIZLE_ESIGI)
  );
}

function birlestirBenzersiz(liste) {
  /** @type {string[]} */
  const out = [];
  /** @type {Set<string>} */
  const set = new Set();
  for (const x of liste || []) {
    const s = metin(x);
    if (!s) continue;
    const k = s.toLocaleLowerCase("tr-TR");
    if (set.has(k)) continue;
    set.add(k);
    out.push(s);
  }
  return out;
}

function irsaliyeListesi(ham) {
  if (Array.isArray(ham)) {
    return birlestirBenzersiz(
      ham.map((x) => {
        if (x == null) return "";
        if (typeof x === "string" || typeof x === "number") return String(x);
        if (typeof x === "object") {
          const o = /** @type {Record<string, unknown>} */ (x);
          return (
            o.no ||
            o.irsaliyeNo ||
            o.ID ||
            o.id ||
            o.belgeNo ||
            o.numara ||
            ""
          );
        }
        return "";
      }),
    );
  }
  if (typeof ham === "string" && ham.trim()) {
    return birlestirBenzersiz(ham.split(/[,;|/]+/));
  }
  return [];
}

/**
 * @param {unknown} yapi
 */
function yapiGecerliMi(yapi) {
  return !!(yapi && typeof yapi === "object" && !Array.isArray(yapi));
}

function asamaMetni(asama) {
  if (!asama) return "";
  if (typeof asama === "string") return asama.trim();
  if (typeof asama === "object") {
    const o = /** @type {Record<string, unknown>} */ (asama);
    return metin(o.mesaj) || metin(o.durum);
  }
  return "";
}

function bosSatirYapisi() {
  return {
    satirNo: 0,
    urun: "",
    stokEski: "",
    stokYeni: "",
    miktarEski: "",
    miktarYeni: "",
    tutarEski: "",
    tutarYeni: "",
    birimFiyatEski: "",
    birimFiyatYeni: "",
    vergiEski: "",
    vergiYeni: "",
    degisenAlanlar: "",
  };
}

/**
 * XML kaynak düzeltme parçasından eski→yeni alanları okur.
 * @param {string} alanlar
 * @param {ReturnType<typeof bosSatirYapisi>} hedef
 */
function alanlariIsle(alanlar, hedef) {
  const a = String(alanlar || "");
  let m = a.match(/stok\s*«([^»]*)»\s*→\s*«([^»]*)»/i);
  if (m) {
    hedef.stokEski = metin(m[1]) || hedef.stokEski;
    hedef.stokYeni = metin(m[2]) || hedef.stokYeni;
  }
  m = a.match(/tutar\s+([^\s→;]+)\s*→\s*([^\s;]+)/i);
  if (m) {
    hedef.tutarEski = metin(m[1]) || hedef.tutarEski;
    hedef.tutarYeni = metin(m[2]) || hedef.tutarYeni;
  }
  m = a.match(/\bbf\s+([^\s→;]+)\s*→\s*([^\s;]+)/i);
  if (m) {
    hedef.birimFiyatEski = metin(m[1]) || hedef.birimFiyatEski;
    hedef.birimFiyatYeni = metin(m[2]) || hedef.birimFiyatYeni;
  }
  m = a.match(/vergi\s+([^\s→;]+)\s*→\s*([^\s;]+)/i);
  if (m) {
    hedef.vergiEski = metin(m[1]) || hedef.vergiEski;
    hedef.vergiYeni = metin(m[2]) || hedef.vergiYeni;
  }
  m = a.match(/miktar\s+([^\s→;]+)\s*→\s*([^\s;]+)/i);
  if (m) {
    hedef.miktarEski = metin(m[1]) || hedef.miktarEski;
    hedef.miktarYeni = metin(m[2]) || hedef.miktarYeni;
  }
  if (a) {
    hedef.degisenAlanlar = [hedef.degisenAlanlar, a]
      .filter(Boolean)
      .join("; ");
  }
}

/**
 * İşlem adımlarından güncelleme / ekleme satırlarını çıkarır.
 * @param {unknown[]} adimlarHam
 */
export function adimlardanSatirDetaylari(adimlarHam) {
  const adimlar = (Array.isArray(adimlarHam) ? adimlarHam : [])
    .map((x) => String(x ?? "").trim())
    .filter(Boolean);

  /** @type {Map<number, ReturnType<typeof bosSatirYapisi>>} */
  const guncMap = new Map();
  /** @type {Record<string, unknown>[]} */
  const ekleme = [];
  /** @type {Set<string>} */
  const eklemeSet = new Set();
  /** @type {{ stok: string, evrak: string, guid: string, api: string }[]} */
  const silme = [];
  /** @type {Set<string>} */
  const silmeSet = new Set();

  for (const a of adimlar) {
    let m = a.match(
      /^\[Fazla Sql satır\]\s*silindi\s*—\s*stok=([^,]+),\s*evrak=([^,]+),\s*sth_Guid=([^,]+),\s*api=(.+)$/i,
    );
    if (m) {
      const stok = metin(m[1]);
      const evrak = metin(m[2]);
      const guid = metin(m[3]);
      const api = metin(m[4]);
      const anahtar = `${guid}|${stok}|${evrak}`;
      if (!silmeSet.has(anahtar)) {
        silmeSet.add(anahtar);
        silme.push({ stok, evrak, guid, api });
      }
      continue;
    }

    m = a.match(
      /^\[Kod değişimi\]\s*Satır\s+(\d+)(?:\/\d+)?:\s*(?:IrsaliyeDuzeltV2\s*—\s*)?(.+)$/i,
    );
    if (m) {
      const sn = Number(m[1]) || 0;
      const govde = metin(m[2]).replace(/\.$/, "");
      const cur = guncMap.get(sn) || bosSatirYapisi();
      cur.satirNo = sn;
      const st =
        govde.match(/stok\s*«([^»]*)»\s*→\s*«([^»]*)»/i) ||
        govde.match(/«([^»]*)»\s*→\s*«([^»]*)»/);
      if (st) {
        cur.stokEski = metin(st[1]) || cur.stokEski;
        cur.stokYeni = metin(st[2]) || cur.stokYeni;
        if (!cur.urun) cur.urun = cur.stokYeni || cur.stokEski;
      }
      alanlariIsle(
        st
          ? `stok «${cur.stokEski || "—"}» → «${cur.stokYeni || "—"}»`
          : govde.slice(0, 180),
        cur,
      );
      guncMap.set(sn, cur);
      continue;
    }

    m = a.match(
      /^Satır\s+(\d+)\s+karşılaştırma:\s*stok Xml«([^»]*)»\/Mikro«([^»]*)»=([^;]+);\s*miktar\s+([^/]+)\/([^=]+)=([^;]+);\s*tutar\s+([^/]+)\/([^=]+)=([^;]+);\s*bf\s+([^/]+)\/([^=]+)=([^;]+);\s*vergi\s+([^/]+)\/([^=]+)=([^;.]+)/i,
    );
    if (m) {
      const sn = Number(m[1]) || 0;
      const xmlStok = metin(m[2]);
      const mikroStok = metin(m[3]);
      const stokFark = /fark/i.test(m[4]);
      const miktarYeni = metin(m[5]);
      const miktarEski = metin(m[6]);
      const miktarFark = /fark/i.test(m[7]);
      const tutarYeni = metin(m[8]);
      const tutarEski = metin(m[9]);
      const tutarFark = /fark/i.test(m[10]);
      const bfYeni = metin(m[11]);
      const bfEski = metin(m[12]);
      const bfFark = /fark/i.test(m[13]);
      const vergiYeni = metin(m[14]);
      const vergiEski = metin(m[15]);
      const vergiFark = /fark/i.test(m[16]);
      if (stokFark || miktarFark || tutarFark || bfFark || vergiFark) {
        const cur = guncMap.get(sn) || bosSatirYapisi();
        cur.satirNo = sn;
        if (stokFark) {
          cur.stokEski = mikroStok || cur.stokEski;
          cur.stokYeni = xmlStok || cur.stokYeni;
        }
        if (miktarFark) {
          cur.miktarEski = miktarEski || cur.miktarEski;
          cur.miktarYeni = miktarYeni || cur.miktarYeni;
        }
        if (tutarFark) {
          cur.tutarEski = tutarEski || cur.tutarEski;
          cur.tutarYeni = tutarYeni || cur.tutarYeni;
        }
        if (bfFark) {
          cur.birimFiyatEski = bfEski || cur.birimFiyatEski;
          cur.birimFiyatYeni = bfYeni || cur.birimFiyatYeni;
        }
        if (vergiFark) {
          cur.vergiEski = vergiEski || cur.vergiEski;
          cur.vergiYeni = vergiYeni || cur.vergiYeni;
        }
        guncMap.set(sn, cur);
      }
      continue;
    }

    m = a.match(
      /^(?:\[Kod değişimi\]\s*)?Satır\s+(\d+)\/\d+:\s*(?:«([^»]*)»\s*)?(?:XML kaynak düzeltme|IrsaliyeDuzeltV2)\s*—\s*(.+)\.?$/i,
    );
    if (m) {
      const sn = Number(m[1]) || 0;
      const cur = guncMap.get(sn) || bosSatirYapisi();
      cur.satirNo = sn;
      const urun = metin(m[2]);
      if (urun && !cur.urun) cur.urun = urun;
      if (urun && !cur.stokYeni) cur.stokYeni = urun;
      alanlariIsle(String(m[3] || "").replace(/\.$/, ""), cur);
      guncMap.set(sn, cur);
      continue;
    }

    m = a.match(
      /^\[Eksik satır\]\s*Satır\s+(\d+):\s*eklendi\s*—\s*evrak=([^,]+),\s*sth_satirno=([^,]+),\s*sth_stok_kod=([^,]+),\s*sth_miktar=([^,]+),\s*sth_tutar=([^,]+),\s*sth_birimfiyat=([^,]+),\s*sth_vergi=([^,]+),\s*sth_tarih=([^,]+)/i,
    );
    if (m) {
      const anahtar = m.slice(1).join("|");
      if (!eklemeSet.has(anahtar)) {
        eklemeSet.add(anahtar);
        ekleme.push({
          satirNo: Number(m[1]) || 0,
          evrak: metin(m[2]),
          satirNoMikro: metin(m[3]),
          stok: metin(m[4]),
          miktar: metin(m[5]),
          tutar: metin(m[6]),
          birimFiyat: metin(m[7]),
          vergi: metin(m[8]),
          tarih: metin(m[9]),
          urun: "",
        });
      }
    }
  }

  return { guncelleme: [...guncMap.values()], ekleme, silme };
}

/**
 * @param {unknown[]} ozetHam
 * @param {ReturnType<typeof bosSatirYapisi>[]} guncelleme
 */
function ozettenGuncellemeDoldur(ozetHam, guncelleme) {
  const ozet = Array.isArray(ozetHam) ? ozetHam : [];
  /** @type {Map<number, ReturnType<typeof bosSatirYapisi>>} */
  const map = new Map();
  for (const g of guncelleme) map.set(g.satirNo, g);

  for (const raw of ozet) {
    if (!raw || typeof raw !== "object") continue;
    const r = /** @type {Record<string, unknown>} */ (raw);
    const durum = String(r.irsaliyeDurum || "").trim();
    if (durum !== "guncellendi" && durum !== "stok_guncellendi") continue;
    if (r.kurusDuzeltme === true || raporKurusGuncellemesiGizlensinMi(r)) continue;
    const sn = Number(r.satirNo) || 0;
    const cur = map.get(sn) || bosSatirYapisi();
    cur.satirNo = sn || cur.satirNo;
    if (!cur.urun) cur.urun = metin(r.urun);
    const stokYeni = metin(r.stokKodu);
    const stokEski = metin(r.mikroStokKodu);
    if (stokYeni && !cur.stokYeni) cur.stokYeni = stokYeni;
    if (stokEski && !cur.stokEski) cur.stokEski = stokEski;
    const mikYeni = r.miktar != null ? String(r.miktar) : "";
    const mikEski = r.mikroMiktar != null ? String(r.mikroMiktar) : "";
    if (mikYeni && !cur.miktarYeni) cur.miktarYeni = mikYeni;
    if (mikEski && !cur.miktarEski) cur.miktarEski = mikEski;
    const tutarYeni =
      r.faturaTutarHaric != null ? String(r.faturaTutarHaric) : "";
    const tutarEski = r.mikroTutar != null ? String(r.mikroTutar) : "";
    if (tutarYeni && !cur.tutarYeni) cur.tutarYeni = tutarYeni;
    if (tutarEski && !cur.tutarEski) cur.tutarEski = tutarEski;
    const bfYeni =
      r.faturaBirimFiyat != null ? String(r.faturaBirimFiyat) : "";
    const bfEski =
      r.mikroBirimFiyat != null ? String(r.mikroBirimFiyat) : "";
    if (bfYeni && !cur.birimFiyatYeni) cur.birimFiyatYeni = bfYeni;
    if (bfEski && !cur.birimFiyatEski) cur.birimFiyatEski = bfEski;
    const vergiYeni = r.faturaVergi != null ? String(r.faturaVergi) : "";
    const vergiEski = r.mikroVergi != null ? String(r.mikroVergi) : "";
    if (vergiYeni && !cur.vergiYeni) cur.vergiYeni = vergiYeni;
    if (vergiEski && !cur.vergiEski) cur.vergiEski = vergiEski;
    map.set(cur.satirNo || sn, cur);
  }
  return [...map.values()].sort((a, b) => a.satirNo - b.satirNo);
}

/**
 * Eski düz metin kabul raporundan satır bilgisi çıkarır.
 * @param {string} metinRapor
 */
function metindenSatirDetaylari(metinRapor) {
  const t = String(metinRapor || "").replace(/\r\n/g, "\n");
  /** @type {Map<number, ReturnType<typeof bosSatirYapisi>>} */
  const guncMap = new Map();
  /** @type {Record<string, unknown>[]} */
  const ekleme = [];
  /** @type {{ stok: string, evrak: string, guid: string, api: string }[]} */
  const silme = [];
  /** @type {{ kod: string, ad: string, barkod: string }[]} */
  const stoklar = [];

  for (const satir of t.split("\n")) {
    const s = satir.trim();
    let m = s.match(
      /^[•\-]\s*Satır\s+(\d+):\s*(.+?)\s*·\s*stok\s+(\S+)\s*·\s*miktar\s+(\S+)(?:\s*\(birim fiyat:\s*(.+?)\s*→\s*(.+?)\))?/i,
    );
    if (m) {
      const sn = Number(m[1]) || 0;
      const cur = guncMap.get(sn) || bosSatirYapisi();
      cur.satirNo = sn;
      if (!cur.urun) cur.urun = metin(m[2]);
      if (!cur.stokYeni) cur.stokYeni = metin(m[3]);
      if (!cur.miktarYeni) cur.miktarYeni = metin(m[4]);
      if (m[5] && !cur.birimFiyatEski) cur.birimFiyatEski = metin(m[5]);
      if (m[6] && !cur.birimFiyatYeni) cur.birimFiyatYeni = metin(m[6]);
      guncMap.set(sn, cur);
      continue;
    }

    m = s.match(/^-\s*Satır\s+(\d+)\s*\(([^)]*)\):\s*(.+)$/i);
    if (m) {
      const sn = Number(m[1]) || 0;
      const cur = guncMap.get(sn) || bosSatirYapisi();
      cur.satirNo = sn;
      if (!cur.urun) cur.urun = metin(m[2]);
      alanlariIsle(m[3], cur);
      guncMap.set(sn, cur);
      continue;
    }

    m = s.match(
      /^-\s*Satır\s+(\d+):\s*evrak=([^,]+),\s*sth_satirno=([^,]+),\s*sth_stok_kod=([^,]+),\s*sth_miktar=([^,]+),\s*sth_tutar=([^,]+),\s*sth_birimfiyat=([^,]+),\s*sth_vergi=([^,]+),\s*sth_tarih=(.+)$/i,
    );
    if (m) {
      ekleme.push({
        satirNo: Number(m[1]) || 0,
        evrak: metin(m[2]),
        satirNoMikro: metin(m[3]),
        stok: metin(m[4]),
        miktar: metin(m[5]),
        tutar: metin(m[6]),
        birimFiyat: metin(m[7]),
        vergi: metin(m[8]),
        tarih: metin(m[9]),
        urun: "",
      });
      continue;
    }

    m = s.match(
      /^-\s*Stok\s+(\S+)\s*·\s*evrak\s+(.+?)\s*·\s*GUID\s+(\S+)\s*·\s*API\s+(.+)$/i,
    );
    if (m) {
      silme.push({
        stok: metin(m[1]),
        evrak: metin(m[2]),
        guid: metin(m[3]).replace(/…$/, ""),
        api: metin(m[4]),
      });
      continue;
    }

    m = s.match(/^-\s*(\S+)\s+—\s+(.+?)(?:\s+\(barkod:\s*([^)]+)\))?$/);
    if (m && !/^Bu işlemde/i.test(s) && !/^Satır\s/i.test(s) && !/^Stok\s/i.test(s)) {
      stoklar.push({
        kod: metin(m[1]),
        ad: metin(m[2]),
        barkod: metin(m[3]),
      });
    }
  }

  return {
    guncelleme: [...guncMap.values()],
    ekleme,
    silme,
    yeniStokKartlari: stoklar,
  };
}

/**
 * Arşiv kaydından günlük Excel satır modeli.
 * @param {Record<string, unknown>} fat
 */
export function faturadanRaporYapisi(fat) {
  const gd =
    fat?.genisDetay && typeof fat.genisDetay === "object"
      ? /** @type {Record<string, unknown>} */ (fat.genisDetay)
      : {};
  const rk =
    gd?.kabulRaporu && typeof gd.kabulRaporu === "object"
      ? /** @type {Record<string, unknown>} */ (gd.kabulRaporu)
      : {};
  const yapiHam = yapiGecerliMi(rk.yapi)
    ? /** @type {Record<string, unknown>} */ (rk.yapi)
    : yapiGecerliMi(gd.kabulRaporYapi)
      ? /** @type {Record<string, unknown>} */ (gd.kabulRaporYapi)
      : {};

  const adimDetay = adimlardanSatirDetaylari(
    yapiHam.islemAdimlari || rk.islemAdimlari || gd.islemAdimlari || [],
  );
  const ozetSatir = Array.isArray(yapiHam.irsaliyeSatirOzeti)
    ? yapiHam.irsaliyeSatirOzeti
    : Array.isArray(gd.irsaliyeSatirOzeti)
      ? gd.irsaliyeSatirOzeti
      : [];

  /** @type {ReturnType<typeof bosSatirYapisi>[]} */
  let guncelleme = [];
  if (
    Array.isArray(yapiHam.guncellenenSatirlar) &&
    yapiHam.guncellenenSatirlar.length > 0
  ) {
    guncelleme = yapiHam.guncellenenSatirlar.map((x) => {
      const r = /** @type {Record<string, unknown>} */ (x || {});
      const cur = bosSatirYapisi();
      cur.satirNo = Number(r.satirNo) || 0;
      cur.urun = metin(r.urun) || metin(r.urunStok);
      cur.stokEski = metin(r.stokEski) || metin(r.mikroStokKodu);
      cur.stokYeni = metin(r.stokYeni) || metin(r.stokKodu);
      cur.miktarEski =
        r.miktarEski != null ? String(r.miktarEski) : metin(r.mikroMiktar);
      cur.miktarYeni =
        r.miktarYeni != null
          ? String(r.miktarYeni)
          : r.miktar != null
            ? String(r.miktar)
            : "";
      cur.tutarEski =
        r.tutarEski != null ? String(r.tutarEski) : r.mikroTutar != null ? String(r.mikroTutar) : "";
      cur.tutarYeni =
        r.tutarYeni != null
          ? String(r.tutarYeni)
          : r.faturaTutarHaric != null
            ? String(r.faturaTutarHaric)
            : "";
      cur.birimFiyatEski =
        r.birimFiyatEski != null
          ? String(r.birimFiyatEski)
          : r.mikroBirimFiyat != null
            ? String(r.mikroBirimFiyat)
            : "";
      cur.birimFiyatYeni =
        r.birimFiyatYeni != null
          ? String(r.birimFiyatYeni)
          : r.faturaBirimFiyat != null
            ? String(r.faturaBirimFiyat)
            : "";
      cur.vergiEski =
        r.vergiEski != null ? String(r.vergiEski) : r.mikroVergi != null ? String(r.mikroVergi) : "";
      cur.vergiYeni =
        r.vergiYeni != null
          ? String(r.vergiYeni)
          : r.faturaVergi != null
            ? String(r.faturaVergi)
            : "";
      cur.degisenAlanlar = metin(r.degisenAlanlar) || metin(r.alanlar);
      return cur;
    });
  } else {
    guncelleme = ozettenGuncellemeDoldur(ozetSatir, adimDetay.guncelleme);
  }

  let ekleme =
    Array.isArray(yapiHam.eklenenSatirlar) && yapiHam.eklenenSatirlar.length > 0
      ? yapiHam.eklenenSatirlar
      : adimDetay.ekleme;

  let silme =
    Array.isArray(yapiHam.silinenSatirlar) && yapiHam.silinenSatirlar.length > 0
      ? yapiHam.silinenSatirlar
      : Array.isArray(adimDetay.silme)
        ? adimDetay.silme
        : [];

  let stoklar = Array.isArray(yapiHam.yeniStokKartlari)
    ? yapiHam.yeniStokKartlari
    : [];

  if (
    guncelleme.length === 0 ||
    ekleme.length === 0 ||
    silme.length === 0 ||
    stoklar.length === 0
  ) {
    const metinDetay = metindenSatirDetaylari(String(rk.metin || ""));
    if (guncelleme.length === 0) {
      for (const g of metinDetay.guncelleme) guncelleme.push(g);
    }
    if (ekleme.length === 0) ekleme = metinDetay.ekleme;
    if (silme.length === 0) silme = metinDetay.silme || [];
    if (stoklar.length === 0) stoklar = metinDetay.yeniStokKartlari;
  }

  const irsaliyeNolar = birlestirBenzersiz([
    ...irsaliyeListesi(yapiHam.irsaliyeNolar),
    ...irsaliyeListesi(fat.irsaliyeler),
  ]);

  const evrak =
    yapiHam.evrak && typeof yapiHam.evrak === "object"
      ? yapiHam.evrak
      : {};
  const mikroIc =
    yapiHam.mikroIcEvrak && typeof yapiHam.mikroIcEvrak === "object"
      ? yapiHam.mikroIcEvrak
      : {};
  const asamalar =
    yapiHam.asamalar && typeof yapiHam.asamalar === "object"
      ? yapiHam.asamalar
      : rk.asamalar && typeof rk.asamalar === "object"
        ? rk.asamalar
        : {};

  return {
    guid: metin(yapiHam.guid) || metin(fat.guid),
    faturaNo:
      metin(yapiHam.faturaNo) ||
      metin(fat.e_fatura_id) ||
      metin(fat.eFaturaID),
    cari: metin(yapiHam.cari) || metin(fat.cari_unvan) || metin(fat.cariUnvan),
    sube: metin(yapiHam.sube) || metin(fat.sube_adi) || metin(fat.subeAdi),
    faturaTipi:
      metin(yapiHam.faturaTipi) ||
      metin(fat.fatura_tipi) ||
      metin(fat.faturaTipi),
    kabulZamani:
      metin(yapiHam.kabulZamani) || metin(fat.mikro_kabul_zaman),
    faturaTarihi: metin(fat.issue_date_iso),
    irsaliyeNolar,
    evrakGosterim:
      metin(/** @type {Record<string, unknown>} */ (evrak).gosterim) ||
      [
        metin(/** @type {Record<string, unknown>} */ (evrak).seri),
        metin(/** @type {Record<string, unknown>} */ (evrak).sira),
      ]
        .filter(Boolean)
        .join(" - "),
    mikroEvrak:
      metin(/** @type {Record<string, unknown>} */ (mikroIc).gosterim) ||
      [
        metin(/** @type {Record<string, unknown>} */ (mikroIc).seri),
        metin(
          /** @type {Record<string, unknown>} */ (mikroIc).siraMetin ??
            /** @type {Record<string, unknown>} */ (mikroIc).sira,
        ),
      ]
        .filter(Boolean)
        .join(" / "),
    asamaIrsaliye: asamaMetni(
      /** @type {Record<string, unknown>} */ (asamalar).irsaliye,
    ),
    asamaEvrak: asamaMetni(
      /** @type {Record<string, unknown>} */ (asamalar).evrak,
    ),
    asamaGib: asamaMetni(
      /** @type {Record<string, unknown>} */ (asamalar).gibKabul,
    ),
    kalemSayisi: Number(fat.kalem_sayisi) || 0,
    guncellenenSatirlar: guncelleme.filter(
      (g) => !raporKurusGuncellemesiGizlensinMi(
        /** @type {Record<string, unknown>} */ (g),
      ),
    ),
    eklenenSatirlar: Array.isArray(ekleme) ? ekleme : [],
    silinenSatirlar: Array.isArray(silme) ? silme : [],
    yeniStokKartlari: Array.isArray(stoklar) ? stoklar : [],
  };
}

function isoTr(iso) {
  const s = String(iso || "").trim();
  if (!s) return "";
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleString("tr-TR", { timeZone: ISTANBUL_TZ });
}

function hucreYaz(ws, row, col, deger) {
  const cell = ws.getCell(row, col);
  cell.value = deger == null || deger === "" ? "" : deger;
  cell.alignment = { vertical: "middle", wrapText: true };
  cell.font = { size: 10, name: "Calibri" };
  return cell;
}

/**
 * @param {import("exceljs").Worksheet} ws
 * @param {string[]} basliklar
 * @param {number[]} genislik
 */
function sayfaBaslik(ws, basliklar, genislik) {
  ws.views = [{ state: "frozen", ySplit: 1 }];
  const row = ws.getRow(1);
  row.height = 22;
  for (let i = 0; i < basliklar.length; i++) {
    const cell = row.getCell(i + 1);
    cell.value = basliklar[i];
    cell.font = HEADER_FONT;
    cell.fill = HEADER_FILL;
    cell.alignment = { vertical: "middle", wrapText: true };
    cell.border = {
      bottom: { style: "thin", color: { argb: "0D5F58" } },
    };
  }
  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: basliklar.length },
  };
  for (let i = 0; i < genislik.length; i++) {
    ws.getColumn(i + 1).width = genislik[i];
  }
}

function bosSatirYaz(ws, colCount, mesaj) {
  ws.mergeCells(2, 1, 2, colCount);
  const cell = ws.getCell(2, 1);
  cell.value = mesaj;
  cell.font = { italic: true, color: { argb: "64748B" }, size: 10 };
  cell.alignment = { vertical: "middle" };
}

/**
 * @param {{
 *   tarihYmd: string,
 *   kullaniciKodu: string,
 *   faturalar: Record<string, unknown>[],
 *   tarihEtiket?: string,
 * }} opts
 */
export async function gunlukKabulExcelBuffer(opts) {
  const tarihYmd = String(opts.tarihYmd || "").trim();
  const tarihEtiket =
    String(opts.tarihEtiket || "").trim() || tarihYmd;
  const kk = String(opts.kullaniciKodu || "").trim();
  const yapilar = (opts.faturalar || []).map((f) => faturadanRaporYapisi(f));

  const wb = new ExcelJS.Workbook();
  wb.creator = "İvmegida";
  wb.created = new Date();
  wb.title = `Kabul raporu ${tarihEtiket}`;

  const faturaWs = wb.addWorksheet("Faturalar", {
    properties: { tabColor: { argb: TEAL } },
  });
  const faturaBaslik = [
    "Kabul zamanı",
    "Fatura no",
    "İrsaliye no",
    "Cari",
    "Şube",
    "Fatura tipi",
    "Fatura tarihi",
    "Kalem sayısı",
    "Güncellenen satır",
    "Eklenen satır",
    "Silinen satır",
    "Yeni stok kartı",
    "Oluşan evrak",
    "Mikro takip no",
    "İrsaliye aşaması",
    "Evrak aşaması",
    "GİB kabul",
  ];
  sayfaBaslik(
    faturaWs,
    faturaBaslik,
    [20, 22, 28, 36, 22, 16, 14, 12, 16, 14, 14, 14, 22, 18, 28, 28, 28],
  );
  if (yapilar.length === 0) {
    bosSatirYaz(
      faturaWs,
      faturaBaslik.length,
      `${tarihEtiket} döneminde kabul edilen fatura yok.`,
    );
  } else {
    yapilar.forEach((y, i) => {
      const r = i + 2;
      const degerler = [
        isoTr(y.kabulZamani),
        y.faturaNo,
        y.irsaliyeNolar.join(", "),
        y.cari,
        y.sube,
        y.faturaTipi,
        y.faturaTarihi,
        y.kalemSayisi,
        y.guncellenenSatirlar.length,
        y.eklenenSatirlar.length,
        (y.silinenSatirlar || []).length,
        y.yeniStokKartlari.length,
        y.evrakGosterim,
        y.mikroEvrak,
        y.asamaIrsaliye,
        y.asamaEvrak,
        y.asamaGib,
      ];
      degerler.forEach((d, c) => hucreYaz(faturaWs, r, c + 1, d));
      if (i % 2 === 1) {
        for (let c = 1; c <= faturaBaslik.length; c++) {
          faturaWs.getCell(r, c).fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: TEAL_SOFT },
          };
        }
      }
    });
  }

  const guncWs = wb.addWorksheet("Güncellenen satırlar", {
    properties: { tabColor: { argb: "B45309" } },
  });
  const guncBaslik = [
    "Fatura no",
    "İrsaliye no",
    "Satır no",
    "Ürün",
    "Stok (eski)",
    "Stok (yeni)",
    "Miktar (eski)",
    "Miktar (yeni)",
    "Tutar (eski)",
    "Tutar (yeni)",
    "Birim fiyat (eski)",
    "Birim fiyat (yeni)",
    "Vergi (eski)",
    "Vergi (yeni)",
    "Değişen alanlar",
  ];
  sayfaBaslik(
    guncWs,
    guncBaslik,
    [20, 24, 10, 36, 18, 18, 14, 14, 14, 14, 16, 16, 12, 12, 40],
  );
  let guncRow = 2;
  for (const y of yapilar) {
    for (const s of y.guncellenenSatirlar) {
      const rec = /** @type {Record<string, unknown>} */ (s);
      const degerler = [
        y.faturaNo,
        y.irsaliyeNolar.join(", "),
        rec.satirNo || "",
        rec.urun || rec.urunStok || "",
        rec.stokEski || "",
        rec.stokYeni || rec.stokKodu || "",
        rec.miktarEski || "",
        rec.miktarYeni || rec.miktar || "",
        rec.tutarEski || "",
        rec.tutarYeni || "",
        rec.birimFiyatEski || "",
        rec.birimFiyatYeni || "",
        rec.vergiEski || "",
        rec.vergiYeni || "",
        rec.degisenAlanlar || rec.alanlar || "",
      ];
      degerler.forEach((d, c) => hucreYaz(guncWs, guncRow, c + 1, d));
      guncRow += 1;
    }
  }
  if (guncRow === 2) {
    bosSatirYaz(guncWs, guncBaslik.length, "Bu günde güncellenen satır yok.");
  }

  const ekWs = wb.addWorksheet("Eklenen satırlar", {
    properties: { tabColor: { argb: "15803D" } },
  });
  const ekBaslik = [
    "Fatura no",
    "İrsaliye no",
    "Satır no",
    "Ürün",
    "Evrak (seri-sıra)",
    "Mikro satır no",
    "Stok kodu",
    "Miktar",
    "Tutar",
    "Birim fiyat",
    "Vergi",
    "Tarih",
  ];
  sayfaBaslik(ekWs, ekBaslik, [20, 24, 10, 36, 18, 14, 20, 12, 14, 14, 12, 14]);
  let ekRow = 2;
  for (const y of yapilar) {
    for (const s of y.eklenenSatirlar) {
      const rec = /** @type {Record<string, unknown>} */ (s);
      const degerler = [
        y.faturaNo,
        y.irsaliyeNolar.join(", "),
        rec.satirNo || "",
        rec.urun || "",
        rec.evrak || "",
        rec.satirNoMikro || "",
        rec.stok || rec.stokKodu || "",
        rec.miktar || "",
        rec.tutar || "",
        rec.birimFiyat || "",
        rec.vergi || "",
        rec.tarih || "",
      ];
      degerler.forEach((d, c) => hucreYaz(ekWs, ekRow, c + 1, d));
      ekRow += 1;
    }
  }
  if (ekRow === 2) {
    bosSatirYaz(ekWs, ekBaslik.length, "Bu günde eklenen satır yok.");
  }

  const silWs = wb.addWorksheet("Silinen satırlar", {
    properties: { tabColor: { argb: "B91C1C" } },
  });
  const silBaslik = [
    "Fatura no",
    "İrsaliye no",
    "Stok kodu",
    "Evrak",
    "sth_Guid",
    "API",
  ];
  sayfaBaslik(silWs, silBaslik, [22, 24, 20, 20, 40, 28]);
  let silRow = 2;
  for (const y of yapilar) {
    for (const s of y.silinenSatirlar || []) {
      const rec = /** @type {Record<string, unknown>} */ (s);
      const degerler = [
        y.faturaNo,
        y.irsaliyeNolar.join(", "),
        rec.stok || "",
        rec.evrak || "",
        rec.guid || "",
        rec.api || "",
      ];
      degerler.forEach((d, c) => hucreYaz(silWs, silRow, c + 1, d));
      silRow += 1;
    }
  }
  if (silRow === 2) {
    bosSatirYaz(silWs, silBaslik.length, "Bu günde silinen satır yok.");
  }

  const stokWs = wb.addWorksheet("Yeni stok kartları", {
    properties: { tabColor: { argb: "6D28D9" } },
  });
  const stokBaslik = ["Fatura no", "İrsaliye no", "Stok kodu", "Ürün adı", "Barkod"];
  sayfaBaslik(stokWs, stokBaslik, [22, 24, 22, 40, 20]);
  let stokRow = 2;
  for (const y of yapilar) {
    for (const s of y.yeniStokKartlari) {
      const rec = /** @type {Record<string, unknown>} */ (s);
      const degerler = [
        y.faturaNo,
        y.irsaliyeNolar.join(", "),
        rec.kod || rec.stokKodu || "",
        rec.ad || rec.urun || "",
        rec.barkod || "",
      ];
      degerler.forEach((d, c) => hucreYaz(stokWs, stokRow, c + 1, d));
      stokRow += 1;
    }
  }
  if (stokRow === 2) {
    bosSatirYaz(stokWs, stokBaslik.length, "Bu günde yeni stok kartı açılmadı.");
  }

  const ozetWs = wb.addWorksheet("Özet", {
    properties: { tabColor: { argb: "0F172A" } },
  });
  sayfaBaslik(ozetWs, ["Alan", "Değer"], [28, 48]);
  const ozetSatirlari = [
    ["Rapor dönemi (İstanbul)", tarihEtiket],
    ["Kullanıcı", kk],
    ["Kabul edilen fatura", yapilar.length],
    [
      "Güncellenen satır (toplam)",
      yapilar.reduce((n, y) => n + y.guncellenenSatirlar.length, 0),
    ],
    [
      "Eklenen satır (toplam)",
      yapilar.reduce((n, y) => n + y.eklenenSatirlar.length, 0),
    ],
    [
      "Silinen satır (toplam)",
      yapilar.reduce((n, y) => n + (y.silinenSatirlar || []).length, 0),
    ],
    [
      "Yeni stok kartı (toplam)",
      yapilar.reduce((n, y) => n + y.yeniStokKartlari.length, 0),
    ],
    ["Oluşturma", new Date().toLocaleString("tr-TR", { timeZone: ISTANBUL_TZ })],
  ];
  ozetSatirlari.forEach((pair, i) => {
    hucreYaz(ozetWs, i + 2, 1, pair[0]);
    hucreYaz(ozetWs, i + 2, 2, pair[1]);
  });

  // Ek sayfalar (raporEkleri.mjs) — yalnızca opts.ekRapor verilirse, mevcut sayfalardan SONRA eklenir.
  const ek = opts.ekRapor;
  if (ek && typeof ek === "object") {
    const fiyatWs = wb.addWorksheet("Fiyat değişimleri", {
      properties: { tabColor: { argb: "B45309" } },
    });
    const fiyatBaslik = [
      "Fatura no", "Fatura tarihi", "Şube", "Stok kodu", "Ürün", "Miktar",
      "İrsaliye fiyatı", "Fatura fiyatı", "Fark %", "Tutar etkisi (₺)",
    ];
    sayfaBaslik(fiyatWs, fiyatBaslik, [22, 14, 16, 18, 40, 10, 16, 16, 10, 16]);
    const fiyatlar = Array.isArray(ek.fiyatDegisimleri) ? ek.fiyatDegisimleri : [];
    if (fiyatlar.length === 0) {
      bosSatirYaz(fiyatWs, fiyatBaslik.length, "Bu dönemde irsaliye ile fatura arasında fiyat değişimi yok.");
    } else {
      fiyatlar.forEach((x, i) => {
        [x.faturaNo, x.faturaTarihi, x.sube, x.stokKodu, x.urun, x.miktar,
          x.irsaliyeFiyat, x.faturaFiyat, x.farkYuzde, x.tutarEtkisi]
          .forEach((v, c) => hucreYaz(fiyatWs, i + 2, c + 1, v));
      });
    }

    const bekWs = wb.addWorksheet("Bekleyen faturalar", {
      properties: { tabColor: { argb: "B91C1C" } },
    });
    const bekBaslik = [
      "Fatura no", "Fatura tarihi", "Cari", "Şube", "Kalem", "Durum", "Beklediği gün", "Son işlem",
    ];
    sayfaBaslik(bekWs, bekBaslik, [22, 14, 36, 16, 8, 40, 14, 22]);
    const bekler = Array.isArray(ek.bekleyenler) ? ek.bekleyenler : [];
    if (bekler.length === 0) {
      bosSatirYaz(bekWs, bekBaslik.length, "Panelden kabul bekleyen fatura yok.");
    } else {
      bekler.forEach((x, i) => {
        [x.faturaNo, x.faturaTarihi, x.cari, x.sube, x.kalemSayisi, x.durum, x.bekledigiGun ?? "", x.sonIslem]
          .forEach((v, c) => hucreYaz(bekWs, i + 2, c + 1, v));
      });
    }
  }

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

/**
 * @param {string} ilkYmd
 * @param {string} [sonYmd]
 */
export function gunlukExcelDosyaAdi(ilkYmd, sonYmd) {
  const a = String(ilkYmd || "").trim();
  const b = String(sonYmd || "").trim();
  if (b && b !== a) return `kabul-raporu-${a}_${b}.xlsx`;
  return `gunluk-kabul-raporu-${a}.xlsx`;
}

/**
 * @param {string} kullaniciKodu
 * @param {string} ymd
 */
export function gunlukExcelBunnyYolu(kullaniciKodu, ymd) {
  const [y, m, d] = String(ymd).split("-");
  const kk = String(kullaniciKodu || "")
    .replace(/[^\w.-]+/g, "-")
    .slice(0, 40);
  return `kabul-raporlari/${kk}/${y}/${m}/${d}/gunluk-kabul-raporu.xlsx`;
}
