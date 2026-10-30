/**
 * Rapor ekleri — arşivdeki kayıtlardan SALT OKUNUR türetilen ek raporlar.
 *  - Fiyat değişimleri: irsaliyedeki (Mikro) birim fiyat → faturadaki birim fiyat
 *  - Kabul bekleyen / yarım kalan faturalar
 *  - Özet kartları
 * Mevcut raporu değiştirmez; Excel’e ek sayfa ve geçmiş faturalar sayfasına özet olarak eklenir.
 */

/** Fiyat farkı bu oranın (%) altındaysa kuruş/yuvarlama sayılır, rapora girmez. */
const FIYAT_FARK_ESIK_YUZDE = 0.5;
/** Fiyat farkı bu tutarın (₺) altındaysa rapora girmez. */
const FIYAT_FARK_ESIK_TL = 0.05;

/** @param {number} x */
function kurus(x) {
  return Math.round(Number((x * 100).toFixed(8))) / 100;
}

/** @param {unknown} v */
function sayi(v) {
  if (v == null || v === "" || v === "—") return NaN;
  const n = Number(String(v).trim().replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
}

/** @param {unknown} s */
function kodNorm(s) {
  return String(s ?? "").trim().toLocaleUpperCase("tr-TR").replace(/^0+(?=\d)/, "");
}

/** @param {Record<string, unknown>} fat */
function kabulYapisi(fat) {
  const gd = fat?.genisDetay && typeof fat.genisDetay === "object" ? /** @type {any} */ (fat.genisDetay) : {};
  const rk = gd.kabulRaporu && typeof gd.kabulRaporu === "object" ? gd.kabulRaporu : {};
  return (rk.yapi && typeof rk.yapi === "object" ? rk.yapi : null) ||
    (gd.kabulRaporYapi && typeof gd.kabulRaporYapi === "object" ? gd.kabulRaporYapi : {});
}

/**
 * Kabul edilen faturalardaki gerçek fiyat değişimleri.
 * Yalnızca stok kodu ve miktarı aynı kalan satırlar alınır (kod değişimi / yanlış eşleşme
 * fiyat zammı gibi görünmesin). Mikro’da fiyat yoksa (0) satır alınmaz.
 * @param {Record<string, unknown>[]} faturalar arsivListeKabulEdilenTarih çıktısı
 */
export function fiyatDegisimleriCikar(faturalar) {
  /** @type {any[]} */
  const out = [];
  for (const fat of Array.isArray(faturalar) ? faturalar : []) {
    const y = kabulYapisi(fat);
    const satirlar = Array.isArray(y.irsaliyeSatirOzeti) ? y.irsaliyeSatirOzeti : [];
    for (const s of satirlar) {
      const eski = sayi(s.mikroBirimFiyat);
      const yeni = sayi(s.faturaBirimFiyat);
      const miktar = sayi(s.miktar);
      const mikroMiktar = sayi(s.mikroMiktar);
      if (!(eski > 0) || !(yeni > 0) || !(miktar > 0)) continue;
      if (s.mikroStokKodu && kodNorm(s.mikroStokKodu) !== kodNorm(s.stokKodu)) continue;
      if (Number.isFinite(mikroMiktar) && Math.abs(mikroMiktar - miktar) > 0.0005) continue;
      const fark = yeni - eski;
      const yuzde = (fark / eski) * 100;
      if (Math.abs(fark) < FIYAT_FARK_ESIK_TL || Math.abs(yuzde) < FIYAT_FARK_ESIK_YUZDE) continue;
      const mikroTutar = sayi(s.mikroTutar);
      const faturaTutar = sayi(s.faturaTutarHaric);
      const tutarEtkisi =
        Number.isFinite(mikroTutar) && Number.isFinite(faturaTutar)
          ? kurus(faturaTutar - mikroTutar)
          : kurus(fark * miktar);
      out.push({
        faturaNo: String(fat.e_fatura_id ?? ""),
        faturaTarihi: String(fat.issue_date_iso ?? ""),
        kabulZamani: String(fat.mikro_kabul_zaman ?? ""),
        cari: String(fat.cari_unvan ?? ""),
        sube: String(fat.sube_adi ?? ""),
        stokKodu: String(s.stokKodu ?? ""),
        urun: String(s.urun ?? ""),
        miktar,
        irsaliyeFiyat: Math.round(eski * 10000) / 10000,
        faturaFiyat: Math.round(yeni * 10000) / 10000,
        farkYuzde: Math.round(yuzde * 100) / 100,
        tutarEtkisi,
      });
    }
  }
  out.sort((a, b) => Math.abs(b.tutarEtkisi) - Math.abs(a.tutarEtkisi));
  return out;
}

/**
 * Panelden kabul edilmemiş arşiv kayıtları.
 * «İrsaliyesi düzeltildi, kabul edilmedi» = yarım kalan (öncelikli); diğerleri bekleyen.
 * Not: Mikro’da panel dışında (elle) kabul edilmiş faturalar da burada görünebilir.
 * @param {Record<string, unknown>[]} bekleyenler arsivListeKabulBekleyen çıktısı
 * @param {Date} [simdi]
 */
export function bekleyenFaturalarCikar(bekleyenler, simdi = new Date()) {
  const gun = 24 * 60 * 60 * 1000;
  return (Array.isArray(bekleyenler) ? bekleyenler : [])
    .map((r) => {
      const irsGunc = Number(r.irsaliye_guncelleme_sayisi) || 0;
      const tarih = String(r.issue_date_iso ?? "");
      const t = Date.parse(`${tarih.slice(0, 10)}T00:00:00+03:00`);
      const bekledigiGun = Number.isFinite(t) ? Math.max(0, Math.floor((simdi.getTime() - t) / gun)) : null;
      return {
        faturaNo: String(r.e_fatura_id ?? ""),
        faturaTarihi: tarih,
        cari: String(r.cari_unvan ?? ""),
        sube: String(r.sube_adi ?? ""),
        kalemSayisi: Number(r.kalem_sayisi) || 0,
        durum: irsGunc > 0 ? "İrsaliye düzeltildi, fatura kabul edilmedi" : "Panelden işlenmedi",
        yarimKaldi: irsGunc > 0,
        bekledigiGun,
        sonIslem: String(r.irsaliye_guncelleme_zaman || r.guncelleme_zaman || ""),
      };
    })
    .sort((a, b) => Number(b.yarimKaldi) - Number(a.yarimKaldi) || (b.bekledigiGun ?? 0) - (a.bekledigiGun ?? 0));
}

/**
 * @param {{ kabulEdilenler: Record<string, unknown>[], bekleyenler: Record<string, unknown>[], simdi?: Date, bekleyenGunSiniri?: number }} p
 */
export function raporOzetiOlustur(p) {
  const kabul = Array.isArray(p.kabulEdilenler) ? p.kabulEdilenler : [];
  const fiyat = fiyatDegisimleriCikar(kabul);
  const gunSiniri = Number(p.bekleyenGunSiniri) > 0 ? Number(p.bekleyenGunSiniri) : 45;
  const bekleyenTum = bekleyenFaturalarCikar(p.bekleyenler, p.simdi);
  /** Eski kayıtlar çoğunlukla panel dışında (Mikro’da elle) işlenmiştir; listede yalnızca sayı olarak verilir. */
  const bekleyen = bekleyenTum.filter((x) => x.bekledigiGun == null || x.bekledigiGun <= gunSiniri);
  const eskiBekleyen = bekleyenTum.length - bekleyen.length;
  let toplamTutar = 0;
  let guncellenenSatir = 0;
  let yeniStokKarti = 0;
  /** @type {Record<string, { fatura: number, tutar: number }>} */
  const subeler = {};
  for (const f of kabul) {
    const lm = f.legalMonetary && typeof f.legalMonetary === "object" ? /** @type {any} */ (f.legalMonetary) : {};
    const tutar = sayi(lm.payable ?? lm.taxInclusive);
    if (Number.isFinite(tutar)) toplamTutar += tutar;
    const y = kabulYapisi(f);
    guncellenenSatir += Array.isArray(y.guncellenenSatirlar) ? y.guncellenenSatirlar.length : 0;
    yeniStokKarti += Array.isArray(y.yeniStokKartlari) ? y.yeniStokKartlari.length : 0;
    const sube = String(f.sube_adi || "").trim() || "—";
    subeler[sube] ??= { fatura: 0, tutar: 0 };
    subeler[sube].fatura++;
    if (Number.isFinite(tutar)) subeler[sube].tutar += tutar;
  }
  const zam = fiyat.filter((x) => x.tutarEtkisi > 0);
  const indirim = fiyat.filter((x) => x.tutarEtkisi < 0);
  return {
    kartlar: {
      kabulEdilenFatura: kabul.length,
      toplamTutar: kurus(toplamTutar),
      guncellenenSatir,
      yeniStokKarti,
      fiyatDegisimiSatir: fiyat.length,
      fiyatDegisimiEtkisi: kurus(fiyat.reduce((a, x) => a + x.tutarEtkisi, 0)),
      zamSatir: zam.length,
      indirimSatir: indirim.length,
      yarimKalan: bekleyen.filter((x) => x.yarimKaldi).length,
      bekleyen: bekleyen.length,
      bekleyenGunSiniri: gunSiniri,
      eskiBekleyen,
    },
    subeler: Object.entries(subeler)
      .map(([sube, v]) => ({ sube, fatura: v.fatura, tutar: kurus(v.tutar) }))
      .sort((a, b) => b.tutar - a.tutar),
    fiyatDegisimleri: fiyat,
    bekleyenler: bekleyen,
  };
}
