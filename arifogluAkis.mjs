/**
 * Arifoğlu fatura akışı — PLANLAYICI (saf hesap, Mikro’ya istek atmaz).
 *
 * Girdi: Arifoğlu e-fatura XML’i + Mikro’daki ARI irsaliye satırları (STOK_HAREKETLERI).
 * Çıktı: her irsaliye satırı için hedef değerler (kod, miktar, fiyat, tutar, KDV), hedef evrak no,
 * irsaliyelerden fatura gövdesi ve kontroller. Uygulama (yazma) ayrı ve kilitlidir (server.js).
 *
 * Kurallar arifogluKurallar.mjs’de; burada:
 *  - Mikro satırı ham e-irsaliye (001/005/006, litre) ya da elle düzeltilmiş (0087/adet) olabilir;
 *    ikisi de litreye indirilip en güncel (bu faturanın) litre fiyatıyla yeniden hesaplanır.
 *  - Satır tutarı kuruşa yuvarlandığı için Σ irsaliye satırları ≠ fatura satırı olabilir;
 *    fark (kod başına) o kodun en büyük satırına yedirilir. KDV (%1) için de aynısı.
 */
import {
  ARIFOGLU_KDV_YUZDE,
  ARIFOGLU_KOD_ESLEME,
  arifogluEvrakNoCoz,
  arifogluFiyatTablosu,
  arifogluKodNormalize,
  arifogluSatirDonustur,
} from "./arifogluKurallar.mjs";

/** @param {number} x */
function kurus(x) {
  return Math.round(Number((x * 100).toFixed(8))) / 100;
}

/** @param {string} xml @param {string} ad */
function etiket(xml, ad) {
  const m = String(xml).match(
    new RegExp(String.raw`<(?:\w+:)?${ad}(?:\s[^>]*)?>([^<]*)</(?:\w+:)?${ad}>`),
  );
  return m ? m[1].trim() : "";
}

/**
 * Arifoğlu e-fatura XML’inden satırlar, irsaliye numaraları ve toplamlar.
 * @param {string} xml
 */
export function arifogluFaturaXmlOku(xml) {
  const metin = String(xml || "");
  const satirXml = metin.match(/<(?:\w+:)?InvoiceLine>[\s\S]*?<\/(?:\w+:)?InvoiceLine>/g) || [];
  const satirlar = satirXml.map((l) => {
    const sat = (l.match(/<(?:\w+:)?SellersItemIdentification>[\s\S]*?<\/(?:\w+:)?SellersItemIdentification>/) || [""])[0];
    const vergi = (l.match(/<(?:\w+:)?TaxSubtotal>[\s\S]*?<\/(?:\w+:)?TaxSubtotal>/) || [""])[0];
    return {
      kod: arifogluKodNormalize(etiket(sat, "ID")),
      litre: Number(etiket(l, "InvoicedQuantity")),
      litreFiyat: Number(etiket(l, "PriceAmount")),
      tutar: Number(etiket(l, "LineExtensionAmount")),
      kdvYuzde: Number(etiket(vergi, "Percent")),
      kdv: Number(etiket(vergi, "TaxAmount")),
    };
  });
  const bas = metin.slice(0, Math.max(0, metin.search(/<(?:\w+:)?InvoiceLine>/)));
  const lm = (bas.match(/<(?:\w+:)?LegalMonetaryTotal>[\s\S]*?<\/(?:\w+:)?LegalMonetaryTotal>/) || [""])[0];
  const vergiToplam = (bas.match(/<(?:\w+:)?TaxTotal>[\s\S]*?<\/(?:\w+:)?TaxTotal>/) || [""])[0];
  /** @type {string[]} */
  const irsaliyeler = [];
  for (const m of bas.matchAll(/<(?:\w+:)?DespatchDocumentReference>[\s\S]*?<\/(?:\w+:)?DespatchDocumentReference>/g)) {
    const id = etiket(m[0], "ID");
    if (id && !irsaliyeler.includes(id)) irsaliyeler.push(id);
  }
  return {
    faturaNo: etiket(bas, "ID"),
    tarih: etiket(bas, "IssueDate"),
    satirlar,
    irsaliyeler,
    matrah: Number(etiket(lm, "LineExtensionAmount")),
    kdvToplam: Number(etiket(vergiToplam, "TaxAmount")),
    odenecek: Number(etiket(lm, "PayableAmount")),
  };
}

/** Mikro stok kodu → Arifoğlu kodu (0087 → 001 …). */
const MIKRO_KOD_TERS = Object.freeze(
  Object.fromEntries(Object.entries(ARIFOGLU_KOD_ESLEME).map(([a, e]) => [e.mikroKod, a])),
);

/**
 * Mikro satırını Arifoğlu koduna ve litreye indirger.
 * Ham e-irsaliye: 001/005/006 + litre. Düzeltilmiş: 0087/…143/…136 + litre/adet.
 * @param {Record<string, unknown>} row
 * @returns {{ ok: true, arifogluKod: string, litre: number, durum: "ham"|"duzeltilmis" } | { ok: false, hata: string }}
 */
export function arifogluMikroSatiriLitreyeIndir(row) {
  const kodHam = String(row.sth_stok_kod ?? "").trim();
  const miktar = Number(row.sth_miktar);
  if (!(miktar > 0)) return { ok: false, hata: `«${kodHam}» satırında miktar yok.` };
  const arifKod = arifogluKodNormalize(kodHam);
  if (ARIFOGLU_KOD_ESLEME[arifKod] && /^\d{1,3}$/.test(kodHam)) {
    return { ok: true, arifogluKod: arifKod, litre: miktar, durum: "ham" };
  }
  const ters = MIKRO_KOD_TERS[kodHam];
  if (ters) {
    const { carpan } = ARIFOGLU_KOD_ESLEME[ters];
    return { ok: true, arifogluKod: ters, litre: Math.round(miktar * carpan * 1e6) / 1e6, durum: "duzeltilmis" };
  }
  return { ok: false, hata: `Tanımsız stok kodu «${kodHam}» (Arifoğlu kod eşlemesinde yok).` };
}

/**
 * Plan üretir.
 * @param {{
 *   faturaXml: string,
 *   mikroSatirlar: Record<string, unknown>[],
 *   subeBilgisi?: Record<string, { subeAdi?: string, depoNo?: number | null, projeKodu?: string, sorumlulukKodu?: string }>,
 * }} p
 */
export function arifogluFaturaPlaniOlustur(p) {
  const fatura = arifogluFaturaXmlOku(p.faturaXml);
  const fiyat = arifogluFiyatTablosu(fatura.satirlar);
  /** @type {string[]} */
  const hatalar = [];
  /** @type {string[]} */
  const uyarilar = [];

  if (!fatura.irsaliyeler.length) hatalar.push("Faturada irsaliye referansı yok.");
  for (const s of fatura.satirlar) {
    if (!ARIFOGLU_KOD_ESLEME[s.kod]) hatalar.push(`Faturada tanımsız Arifoğlu kodu «${s.kod}».`);
    if (s.kdvYuzde !== ARIFOGLU_KDV_YUZDE) uyarilar.push(`Fatura satırı «${s.kod}» KDV %${s.kdvYuzde} (beklenen %${ARIFOGLU_KDV_YUZDE}).`);
  }

  const rows = Array.isArray(p.mikroSatirlar) ? p.mikroSatirlar : [];
  /** @type {Map<string, Record<string, unknown>[]>} */
  const belgeyeGore = new Map();
  for (const r of rows) {
    const b = String(r.sth_belge_no ?? "").trim().toUpperCase();
    if (!belgeyeGore.has(b)) belgeyeGore.set(b, []);
    belgeyeGore.get(b)?.push(r);
  }

  /** @type {any[]} */
  const irsaliyePlanlari = [];
  /** @type {{ ip: number, sp: number, arifogluKod: string }[]} */
  const tumSatirRef = [];
  for (const irNo of fatura.irsaliyeler) {
    const mikro = belgeyeGore.get(irNo.toUpperCase()) || [];
    const hedefEvrak = arifogluEvrakNoCoz(irNo);
    const sube = p.subeBilgisi?.[irNo] ?? null;
    const plan = {
      irsaliyeNo: irNo,
      mikroda: mikro.length > 0,
      mikroEvrak: mikro.length
        ? { seri: String(mikro[0].sth_evrakno_seri ?? "").trim(), sira: Number(mikro[0].sth_evrakno_sira) }
        : null,
      hedefEvrak,
      sube,
      satirlar: /** @type {any[]} */ ([]),
      hatalar: /** @type {string[]} */ ([]),
    };
    if (!mikro.length) plan.hatalar.push("Mikro’da yok (e-irsaliye henüz kabul edilmemiş).");
    if (sube && !(Number(sube.depoNo) > 0 && sube.projeKodu && sube.sorumlulukKodu)) {
      plan.hatalar.push(`Şube çözülemedi (depo/proje/sorumluluk eksik${sube.subeAdi ? `, şube «${sube.subeAdi}»` : ""}).`);
    }
    if (plan.mikroEvrak && hedefEvrak &&
      (plan.mikroEvrak.seri.toUpperCase() !== hedefEvrak.seri || plan.mikroEvrak.sira !== hedefEvrak.sira)) {
      plan.evrakNoDegismeli = true;
    }
    for (const r of mikro) {
      const ind = arifogluMikroSatiriLitreyeIndir(r);
      if (!ind.ok) { plan.hatalar.push(ind.hata); continue; }
      const d = arifogluSatirDonustur({ kod: ind.arifogluKod, litre: ind.litre, litreFiyat: fiyat[ind.arifogluKod] });
      if (!d.ok) { plan.hatalar.push(d.hata); continue; }
      const hedef = {
        sth_stok_kod: d.mikroKod,
        sth_miktar: d.miktar,
        sth_birimfiyat: d.birimFiyat,
        sth_tutar: d.tutar,
        sth_vergi: kurus((d.tutar * ARIFOGLU_KDV_YUZDE) / 100),
      };
      plan.satirlar.push({
        sth_Guid: String(r.sth_Guid ?? ""),
        mevcut: {
          sth_stok_kod: String(r.sth_stok_kod ?? ""),
          sth_miktar: Number(r.sth_miktar),
          sth_birimfiyat: Number(r.sth_birimfiyat),
          sth_tutar: Number(r.sth_tutar),
          sth_vergi: Number(r.sth_vergi),
        },
        kaynak: ind.durum,
        arifogluKod: ind.arifogluKod,
        litre: ind.litre,
        hedef,
      });
      tumSatirRef.push({ ip: irsaliyePlanlari.length, sp: plan.satirlar.length - 1, arifogluKod: ind.arifogluKod });
    }
    irsaliyePlanlari.push(plan);
  }

  // Kod başına fatura ile karşılaştır; tutar / KDV kuruş farkını en büyük satıra yedir.
  /** @type {any[]} */
  const kodKontrol = [];
  for (const fs of fatura.satirlar) {
    const refs = tumSatirRef.filter((x) => x.arifogluKod === fs.kod);
    const sat = refs.map((x) => irsaliyePlanlari[x.ip].satirlar[x.sp]);
    const litre = Math.round(sat.reduce((a, s) => a + s.litre, 0) * 1e6) / 1e6;
    let tutar = kurus(sat.reduce((a, s) => a + s.hedef.sth_tutar, 0));
    let kdv = kurus(sat.reduce((a, s) => a + s.hedef.sth_vergi, 0));
    const k = { kod: fs.kod, faturaLitre: fs.litre, irsaliyeLitre: litre, faturaTutar: fs.tutar, irsaliyeTutar: tutar, faturaKdv: fs.kdv, irsaliyeKdv: kdv, tutarYedirme: 0, kdvYedirme: 0, ok: true };
    if (Math.abs(litre - fs.litre) > 1e-6) {
      k.ok = false;
      hatalar.push(`«${fs.kod}» miktarı tutmuyor: faturada ${fs.litre} lt, irsaliyelerde ${litre} lt.`);
    } else if (sat.length) {
      const enBuyuk = sat.reduce((a, s) => (s.hedef.sth_tutar > a.hedef.sth_tutar ? s : a), sat[0]);
      const tFark = kurus(fs.tutar - tutar);
      if (tFark !== 0) {
        if (Math.abs(tFark) <= 0.01 * sat.length) {
          enBuyuk.hedef.sth_tutar = kurus(enBuyuk.hedef.sth_tutar + tFark);
          enBuyuk.hedef.sth_birimfiyat = Math.round((enBuyuk.hedef.sth_tutar / enBuyuk.hedef.sth_miktar) * 1e6) / 1e6;
          k.tutarYedirme = tFark;
          tutar = kurus(tutar + tFark);
        } else {
          k.ok = false;
          hatalar.push(`«${fs.kod}» tutarı tutmuyor: faturada ${fs.tutar}, irsaliyelerde ${tutar}.`);
        }
      }
      const kFark = kurus(fs.kdv - kdv);
      if (kFark !== 0 && Math.abs(kFark) <= 0.01 * sat.length) {
        enBuyuk.hedef.sth_vergi = kurus(enBuyuk.hedef.sth_vergi + kFark);
        k.kdvYedirme = kFark;
        kdv = kurus(kdv + kFark);
      } else if (kFark !== 0) {
        k.ok = false;
        hatalar.push(`«${fs.kod}» KDV tutmuyor: faturada ${fs.kdv}, irsaliyelerde ${kdv}.`);
      }
      k.irsaliyeTutar = tutar;
      k.irsaliyeKdv = kdv;
    }
    kodKontrol.push(k);
  }

  for (const ip of irsaliyePlanlari) {
    for (const h of ip.hatalar) hatalar.push(`${ip.irsaliyeNo}: ${h}`);
    for (const s of ip.satirlar) {
      const m = s.mevcut, h = s.hedef;
      s.degisecek =
        m.sth_stok_kod !== h.sth_stok_kod ||
        Math.abs(m.sth_miktar - h.sth_miktar) > 1e-6 ||
        Math.abs(m.sth_tutar - h.sth_tutar) >= 0.005 ||
        Math.abs(m.sth_vergi - h.sth_vergi) >= 0.005;
    }
  }

  const toplamTutar = kurus(kodKontrol.reduce((a, k) => a + k.irsaliyeTutar, 0));
  const toplamKdv = kurus(kodKontrol.reduce((a, k) => a + k.irsaliyeKdv, 0));
  const faturaSeri = (String(fatura.faturaNo).match(/^[A-Z]+/) || [""])[0];
  return {
    fatura: {
      no: fatura.faturaNo,
      tarih: fatura.tarih,
      seri: faturaSeri,
      matrah: fatura.matrah,
      kdv: fatura.kdvToplam,
      odenecek: fatura.odenecek,
      irsaliyeSayisi: fatura.irsaliyeler.length,
    },
    fiyatTablosu: fiyat,
    irsaliyeler: irsaliyePlanlari,
    kodKontrol,
    toplam: { matrah: toplamTutar, kdv: toplamKdv, odenecek: kurus(toplamTutar + toplamKdv) },
    toplamTutuyor: Math.abs(kurus(toplamTutar + toplamKdv) - fatura.odenecek) < 0.005,
    irsaliyedenFatura: {
      irsaliyeNos: irsaliyePlanlari
        .filter((ip) => ip.mikroEvrak)
        .map((ip) => `${ip.mikroEvrak.seri}-${ip.mikroEvrak.sira}`),
      faturaBelgeNo: fatura.faturaNo,
      faturaEvraknoSeri: faturaSeri,
      issueDateIso: fatura.tarih,
    },
    hatalar,
    uyarilar,
    uygulanabilir: hatalar.length === 0,
  };
}
