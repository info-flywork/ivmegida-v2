/**
 * Geçmiş faturalar — bağımsız sayfa (liste + PDF / kalemler).
 * Oturum: sessionStorage ivmegida_yore_faturalar (Yöre faturalar sayfasından).
 */
const YORE_SESSION_KEY = "ivmegida_yore_faturalar";
const API_PORT = "3000";

const filtreKabul = document.getElementById("filtre-kabul");
const yenileBtn = document.getElementById("yenile-btn");
const durumEl = document.getElementById("durum");
const listeTbody = document.getElementById("liste-tbody");
const bekleyenRozet = document.getElementById("bekleyen-rozet");
const detayBaslik = document.getElementById("detay-baslik");
const detayKapat = document.getElementById("detay-kapat");
const detayBos = document.getElementById("detay-bos");
const detayIcerik = document.getElementById("detay-icerik");
const detayOzet = document.getElementById("detay-ozet");
const pdfBolum = document.getElementById("pdf-bolum");
const kalemBolum = document.getElementById("kalem-bolum");
const pdfDurum = document.getElementById("pdf-durum");
const pdfCerceve = /** @type {HTMLIFrameElement | null} */ (
  document.getElementById("pdf-cerceve")
);
const kalemTbody = document.getElementById("kalem-tbody");
const raporBolum = document.getElementById("rapor-bolum");
const raporMetinEl = document.getElementById("rapor-metin");
const raporPdfBtn = document.getElementById("rapor-pdf-indir");
const raporCdnLink = /** @type {HTMLAnchorElement | null} */ (
  document.getElementById("rapor-cdn-link")
);
const raporIlkEl = /** @type {HTMLInputElement | null} */ (
  document.getElementById("rapor-ilk")
);
const raporSonEl = /** @type {HTMLInputElement | null} */ (
  document.getElementById("rapor-son")
);
const gunlukExcelBtn = /** @type {HTMLButtonElement | null} */ (
  document.getElementById("gunluk-excel-btn")
);

/** @type {{ v?: number, auth?: { kullaniciKodu?: string, sifre?: string, calismaYili?: string | number } } | null} */
let oturum = null;
/** @type {string | null} */
let sonPdfUrl = null;
/** @type {string} */
let seciliGuid = "";
/** @type {string} */
let seciliRaporMetin = "";

function apiBaseUrl() {
  const { protocol, hostname, port } = window.location;
  if (protocol === "file:") return `http://127.0.0.1:${API_PORT}`;
  const p = String(port || (protocol === "https:" ? "443" : "80"));
  if (p === API_PORT) return "";
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    return `http://127.0.0.1:${API_PORT}`;
  }
  return "";
}

function apiFetchOrigin() {
  const b = apiBaseUrl();
  return b || window.location.origin;
}

function pdfApiUrl() {
  const b = apiBaseUrl();
  return b ? `${b}/api/fatura-pdf` : "/api/fatura-pdf";
}

function oturumYukle() {
  try {
    const raw = sessionStorage.getItem(YORE_SESSION_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (!j?.auth?.kullaniciKodu || !(j.v >= 2)) return null;
    return j;
  } catch {
    return null;
  }
}

function durumYaz(metin, uyari = false) {
  if (!durumEl) return;
  durumEl.textContent = metin || "";
  durumEl.classList.toggle("uyari", !!uyari);
}

function isoTr(iso) {
  const s = String(iso || "").trim();
  if (!s) return "—";
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 19).replace("T", " ");
  return d.toLocaleString("tr-TR");
}

function paraBirimGoster(tutar, paraKodu) {
  const ham = String(tutar || "").trim();
  if (!ham) return "—";
  const kod = String(paraKodu || "").trim().toUpperCase();
  const normalize = ham.replace(/\s/g, "").replace(",", ".");
  const n = Number(normalize);
  const sayi = Number.isFinite(n)
    ? n.toLocaleString("tr-TR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
      })
    : ham;
  if (!kod) return sayi;
  if (kod === "TRY" || kod === "TRL") return `${sayi} ₺`;
  return `${sayi} ${kod}`;
}

/** UN/ECE Rec 20 — e-Fatura birim kodları → Türkçe kısa ad */
const BIRIM_ETIKET = {
  C62: "ADET",
  H87: "ADET",
  NAR: "ADET",
  SET: "takım",
  PK: "paket",
  PA: "paket",
  XPA: "paket",
  XPK: "paket",
  XBX: "kutu",
  BX: "kutu",
  BG: "torba",
  SA: "çuval",
  RO: "rulo",
  PR: "çift",
  DZN: "düzine",
  KGM: "kg",
  GRM: "g",
  G: "g",
  MGM: "mg",
  TNE: "ton",
  KTN: "ton",
  LTR: "lt",
  L: "lt",
  MLT: "ml",
  CLT: "cl",
  MTR: "m",
  CMT: "cm",
  MMT: "mm",
  KMT: "km",
  MTK: "m²",
  MTQ: "m³",
  CMK: "cm²",
  MMQ: "mm³",
  KWH: "kWh",
  KJO: "kj",
  DAY: "gün",
  HUR: "saat",
};

function birimEtiket(kod) {
  const ham = String(kod || "").trim();
  if (!ham) return "—";
  const upper = ham.toUpperCase();
  return BIRIM_ETIKET[upper] || ham;
}

function pdfTemizle() {
  if (sonPdfUrl) {
    URL.revokeObjectURL(sonPdfUrl);
    sonPdfUrl = null;
  }
  if (pdfCerceve) pdfCerceve.removeAttribute("src");
}

function detayTemizle() {
  pdfTemizle();
  seciliGuid = "";
  seciliRaporMetin = "";
  if (detayBos) detayBos.hidden = false;
  if (detayIcerik) detayIcerik.hidden = true;
  if (detayKapat) detayKapat.hidden = true;
  if (detayBaslik) detayBaslik.textContent = "Detay";
  if (detayOzet) detayOzet.replaceChildren();
  if (kalemTbody) kalemTbody.replaceChildren();
  if (pdfBolum) pdfBolum.hidden = true;
  if (kalemBolum) kalemBolum.hidden = true;
  if (raporBolum) raporBolum.hidden = true;
  if (raporMetinEl) raporMetinEl.textContent = "Rapor bulunamadı.";
  if (raporPdfBtn) raporPdfBtn.disabled = true;
  if (raporCdnLink) {
    raporCdnLink.hidden = true;
    raporCdnLink.removeAttribute("href");
  }
  if (pdfDurum) {
    pdfDurum.textContent = "";
    pdfDurum.classList.remove("hata");
  }
  for (const tr of listeTbody?.querySelectorAll("tr.secili") || []) {
    tr.classList.remove("secili");
  }
}

async function raporuPdfIndir() {
  const metin = String(seciliRaporMetin || "").trim();
  if (!metin) return;
  try {
    const ad = `kabul-raporu-${(seciliGuid || "fatura").slice(0, 12)}.pdf`;
    const win = window.open("", "_blank", "noopener,noreferrer,width=900,height=800");
    if (!win) {
      durumYaz("PDF penceresi engellendi. Tarayıcı izinlerini kontrol edin.", true);
      return;
    }
    const guvenli = metin
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    win.document.write(`<!doctype html><html lang="tr"><head><meta charset="utf-8" /><title>${ad}</title><style>body{font-family:Arial,sans-serif;margin:24px;color:#111}pre{white-space:pre-wrap;word-break:break-word;line-height:1.45;font-size:12px}h1{font-size:18px}</style></head><body><h1>Fatura kabul raporu</h1><pre>${guvenli}</pre><script>setTimeout(()=>window.print(),120);<\/script></body></html>`);
    win.document.close();
  } catch (e) {
    durumYaz(e instanceof Error ? e.message : String(e), true);
  }
}

/**
 * @param {Record<string, unknown>} fat
 */
function raporDoldur(fat) {
  const gd = fat?.genisDetay && typeof fat.genisDetay === "object"
    ? /** @type {Record<string, unknown>} */ (fat.genisDetay)
    : {};
  const rk = gd?.kabulRaporu && typeof gd.kabulRaporu === "object"
    ? /** @type {Record<string, unknown>} */ (gd.kabulRaporu)
    : {};
  const metin = String(rk.metin || "").trim();
  seciliRaporMetin = metin;
  if (raporMetinEl) {
    raporMetinEl.textContent = metin || "Bu kayıt için rapor bulunamadı.";
  }
  if (raporPdfBtn) raporPdfBtn.disabled = !metin;
  const bunny = rk?.bunny && typeof rk.bunny === "object"
    ? /** @type {Record<string, unknown>} */ (rk.bunny)
    : {};
  const htmlUrl = String(bunny.htmlUrl || "").trim();
  if (raporCdnLink) {
    if (htmlUrl) {
      raporCdnLink.href = htmlUrl;
      raporCdnLink.hidden = false;
    } else {
      raporCdnLink.hidden = true;
      raporCdnLink.removeAttribute("href");
    }
  }
}

/**
 * @param {HTMLElement | null} ozEl
 * @param {Record<string, unknown>} fat
 */
function ozetDoldur(ozEl, fat) {
  if (!ozEl || !fat) return;
  ozEl.replaceChildren();
  const dl = document.createElement("dl");
  dl.className = "ozet-dl";

  /** @param {string} dt @param {string} dd */
  function sat(dt, dd) {
    const dtt = document.createElement("dt");
    dtt.textContent = dt;
    const ddt = document.createElement("dd");
    ddt.textContent = dd;
    dl.appendChild(dtt);
    dl.appendChild(ddt);
  }

  sat("e-Fatura numarası", String(fat.e_fatura_id || "—"));
  sat("Fatura tarihi", String(fat.issue_date_iso || "—"));
  sat("Cari ünvan", String(fat.cari_unvan || "—"));
  sat("Şube", String(fat.sube_adi || "—"));
  sat("Fatura tipi", String(fat.fatura_tipi || "—"));
  sat(
    "Kayıtlı kalem sayısı",
    String(
      fat.kalem_sayisi ??
        (Array.isArray(fat.kalemler) ? fat.kalemler.length : "—"),
    ),
  );
  sat(
    "İrsaliye güncelleme (Mikro satır)",
    String(fat.irsaliye_guncelleme_sayisi ?? "0"),
  );
  const kb = String(fat.mikro_kabul_zaman || "").trim();
  sat("Mikro kabul zamanı", kb ? isoTr(kb) : "Henüz yazılmamış");
  sat(
    "Durum",
    kb
      ? "Kabul tamamlandı (yerel arşiv)"
      : "Kabul bekliyor veya süreç tamamlanmadı",
  );
  sat(
    "XML yerelde",
    fat.xml_metin && String(fat.xml_metin).trim() ? "Evet" : "Hayır veya boş",
  );
  ozEl.appendChild(dl);
}

/**
 * @param {unknown[]} kalemler
 */
function kalemTablosuDoldur(kalemler) {
  if (!kalemTbody) return;
  kalemTbody.replaceChildren();
  const arr = Array.isArray(kalemler) ? kalemler : [];
  if (arr.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 6;
    td.className = "bos-huc";
    td.textContent =
      "Bu kayıtta kalem listesi yok. Ana ekrandan faturayı işleyip XML/kalem arşivinin dolmasını sağlayın.";
    tr.appendChild(td);
    kalemTbody.appendChild(tr);
    return;
  }
  let si = 0;
  for (const raw of arr) {
    const k = /** @type {Record<string, string>} */ (raw || {});
    si++;
    const tr = document.createElement("tr");
    const tdS = document.createElement("td");
    tdS.textContent = k.id || String(si);
    const tdU = document.createElement("td");
    tdU.textContent = k.urun || "—";
    const tdQ = document.createElement("td");
    tdQ.className = "num";
    tdQ.textContent = k.qty || "—";
    const tdBir = document.createElement("td");
    tdBir.textContent = birimEtiket(k.birim);
    const tdBf = document.createElement("td");
    tdBf.className = "num";
    tdBf.textContent = paraBirimGoster(k.bFiyat, k.bPara);
    const tdTut = document.createElement("td");
    tdTut.className = "num";
    tdTut.textContent = paraBirimGoster(k.tutar, k.tutarPara);
    tr.appendChild(tdS);
    tr.appendChild(tdU);
    tr.appendChild(tdQ);
    tr.appendChild(tdBir);
    tr.appendChild(tdBf);
    tr.appendChild(tdTut);
    kalemTbody.appendChild(tr);
  }
}

/**
 * @param {string} guid
 */
async function arsivKaydiAl(guid) {
  const g = String(guid || "").trim();
  const kk = oturum?.auth?.kullaniciKodu;
  if (!g || !kk) return { fat: null, hata: "Oturum veya GUID eksik." };
  try {
    const u = new URL(
      `/api/gecmis-faturalar/${encodeURIComponent(g)}`,
      apiFetchOrigin(),
    );
    u.searchParams.set("kullaniciKodu", kk);
    const r = await fetch(u.href);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.basarili || !j.fatura) {
      return {
        fat: null,
        hata:
          typeof j.hata === "string" ? j.hata : "Arşiv kaydı okunamadı.",
      };
    }
    return { fat: /** @type {Record<string, unknown>} */ (j.fatura) };
  } catch (e) {
    return {
      fat: null,
      hata: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * @param {string} guid
 */
async function pdfYukle(guid) {
  const g = String(guid || "").trim();
  pdfTemizle();
  if (pdfDurum) {
    pdfDurum.textContent = "PDF indiriliyor…";
    pdfDurum.classList.remove("hata");
  }
  if (!oturum?.auth) {
    if (pdfDurum) {
      pdfDurum.textContent = "Oturum yok.";
      pdfDurum.classList.add("hata");
    }
    return;
  }
  try {
    const r = await fetch(pdfApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuid: g,
        kullaniciKodu: oturum.auth.kullaniciKodu,
        sifre: oturum.auth.sifre,
        calismaYili: oturum.auth.calismaYili,
      }),
    });
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("application/pdf")) {
      const blob = await r.blob();
      sonPdfUrl = URL.createObjectURL(blob);
      if (pdfCerceve) pdfCerceve.src = sonPdfUrl;
      if (pdfDurum) {
        pdfDurum.textContent = "";
        pdfDurum.classList.remove("hata");
      }
      return;
    }
    let msg = "PDF alınamadı.";
    try {
      const jj = await r.json();
      msg = jj.hata || jj.message || msg;
    } catch {
      /* */
    }
    if (pdfDurum) {
      pdfDurum.textContent = msg;
      pdfDurum.classList.add("hata");
    }
  } catch (e) {
    if (pdfDurum) {
      pdfDurum.textContent = e instanceof Error ? e.message : String(e);
      pdfDurum.classList.add("hata");
    }
  }
}

/**
 * @param {string} guid
 * @param {"pdf"|"kalemler"|"rapor"} mod
 * @param {HTMLTableRowElement | null} [tr]
 */
async function detayAc(guid, mod, tr = null) {
  const g = String(guid || "").trim();
  if (!g) {
    durumYaz("Bu kayıtta GUID yok.", true);
    return;
  }
  if (!oturum?.auth) {
    durumYaz("Önce Yöre faturalar sayfasından giriş yapın.", true);
    return;
  }

  seciliGuid = g;
  for (const row of listeTbody?.querySelectorAll("tr") || []) {
    row.classList.toggle("secili", row === tr || row.dataset.guid === g);
  }

  if (detayBos) detayBos.hidden = true;
  if (detayIcerik) detayIcerik.hidden = false;
  if (detayKapat) detayKapat.hidden = false;
  if (detayBaslik)
    detayBaslik.textContent = mod === "pdf"
      ? "Detay — PDF"
      : mod === "rapor"
        ? "Detay — Rapor"
        : "Detay — Kalemler";
  if (pdfBolum) pdfBolum.hidden = mod !== "pdf";
  if (kalemBolum) kalemBolum.hidden = mod !== "kalemler";
  if (raporBolum) raporBolum.hidden = mod !== "rapor";
  if (detayOzet) detayOzet.replaceChildren();
  if (kalemTbody) kalemTbody.replaceChildren();
  if (raporMetinEl) raporMetinEl.textContent = "Rapor bulunamadı.";
  if (raporPdfBtn) raporPdfBtn.disabled = true;
  if (raporCdnLink) {
    raporCdnLink.hidden = true;
    raporCdnLink.removeAttribute("href");
  }
  pdfTemizle();

  durumYaz(mod === "pdf" ? "PDF yükleniyor…" : "Kalemler yükleniyor…");

  const { fat, hata } = await arsivKaydiAl(g);
  if (!fat) {
    if (detayOzet) {
      const p = document.createElement("p");
      p.className = "hata";
      p.textContent = hata || "Kayıt okunamadı.";
      detayOzet.appendChild(p);
    }
    durumYaz(hata || "Arşiv kaydı okunamadı.", true);
    return;
  }

  ozetDoldur(detayOzet, fat);
  const no = String(fat.e_fatura_id || g).trim();

  if (mod === "pdf") {
    await pdfYukle(g);
    durumYaz(`PDF: ${no}`);
  } else if (mod === "rapor") {
    raporDoldur(fat);
    durumYaz(`Rapor: ${no}`);
  } else {
    kalemTablosuDoldur(
      Array.isArray(fat.kalemler) ? /** @type {unknown[]} */ (fat.kalemler) : [],
    );
    durumYaz(`Kalemler: ${no}`);
  }
}

async function bekleyenRozetYenile() {
  if (!bekleyenRozet || !oturum?.auth?.kullaniciKodu) {
    if (bekleyenRozet) {
      bekleyenRozet.hidden = true;
      bekleyenRozet.textContent = "";
    }
    return;
  }
  try {
    const u = new URL("/api/gecmis-faturalar", apiFetchOrigin());
    u.searchParams.set("kullaniciKodu", oturum.auth.kullaniciKodu);
    u.searchParams.set("ozet", "1");
    const r = await fetch(u.href);
    const j = await r.json().catch(() => ({}));
    const num = Number(j?.ozet?.bekleyen);
    if (!j.basarili || !Number.isFinite(num) || num <= 0) {
      bekleyenRozet.hidden = true;
      bekleyenRozet.textContent = "";
      return;
    }
    bekleyenRozet.textContent = num > 99 ? "99+" : String(num);
    bekleyenRozet.hidden = false;
  } catch {
    bekleyenRozet.hidden = true;
  }
}

async function listeYukle() {
  if (!listeTbody) return;
  if (!oturum?.auth?.kullaniciKodu) {
    listeTbody.replaceChildren();
    durumYaz(
      "Oturum yok. Yöre faturalar sayfasından giriş yapıp buraya dönün.",
      true,
    );
    return;
  }

  durumYaz("Yükleniyor…");
  listeTbody.replaceChildren();

  try {
    const u = new URL("/api/gecmis-faturalar", apiFetchOrigin());
    u.searchParams.set("kullaniciKodu", oturum.auth.kullaniciKodu);
    u.searchParams.set("limit", "200");
    u.searchParams.set("offset", "0");
    const filtre = String(filtreKabul?.value ?? "kabul").trim();
    if (filtre === "kabul") u.searchParams.set("kabulEdilen", "1");
    else if (filtre === "bekliyor") u.searchParams.set("kabulEdilen", "0");

    const r = await fetch(u.href);
    const j = await r.json().catch(() => ({}));
    if (!j.basarili || !Array.isArray(j.faturalar)) {
      durumYaz(
        typeof j.hata === "string" ? j.hata : "Liste alınamadı.",
        true,
      );
      void bekleyenRozetYenile();
      return;
    }

    const mf =
      filtre === "kabul"
        ? "Mikro kabulü tamamlananlar."
        : filtre === "bekliyor"
          ? "Kabul bekleyen arşiv kayıtları."
          : "Tüm işlenen kayıtlar.";
    durumYaz(`${j.faturalar.length} kayıt. ${mf}`);

    for (const row of j.faturalar) {
      const guid = String(row.guid || "").trim();
      const kb = String(row.mikro_kabul_zaman || "").trim();
      const tr = document.createElement("tr");
      tr.dataset.guid = guid;
      if (guid && guid === seciliGuid) tr.classList.add("secili");

      const tdNo = document.createElement("td");
      tdNo.textContent = row.e_fatura_id || "—";
      const tdTarih = document.createElement("td");
      tdTarih.textContent = row.issue_date_iso || "—";
      const tdSube = document.createElement("td");
      tdSube.textContent = row.sube_adi || "—";
      const tdKal = document.createElement("td");
      tdKal.className = "num";
      tdKal.textContent = String(row.kalem_sayisi ?? "0");
      const tdDurum = document.createElement("td");
      tdDurum.textContent = kb ? "Kabul" : "Bekliyor";

      const tdIslem = document.createElement("td");
      const wrap = document.createElement("div");
      wrap.className = "islem-hucre";

      const btnPdf = document.createElement("button");
      btnPdf.type = "button";
      btnPdf.className = "btn btn-kucuk btn-teal";
      btnPdf.textContent = "PDF";
      btnPdf.addEventListener("click", (e) => {
        e.stopPropagation();
        void detayAc(guid, "pdf", tr);
      });

      const btnKal = document.createElement("button");
      btnKal.type = "button";
      btnKal.className = "btn btn-kucuk";
      btnKal.textContent = "Kalemler";
      btnKal.addEventListener("click", (e) => {
        e.stopPropagation();
        void detayAc(guid, "kalemler", tr);
      });

      const btnRapor = document.createElement("button");
      btnRapor.type = "button";
      btnRapor.className = "btn btn-kucuk";
      btnRapor.textContent = "Rapor";
      btnRapor.addEventListener("click", (e) => {
        e.stopPropagation();
        void detayAc(guid, "rapor", tr);
      });

      wrap.appendChild(btnPdf);
      wrap.appendChild(btnKal);
      wrap.appendChild(btnRapor);
      tdIslem.appendChild(wrap);

      tr.addEventListener("click", () => void detayAc(guid, "kalemler", tr));

      tr.appendChild(tdNo);
      tr.appendChild(tdTarih);
      tr.appendChild(tdSube);
      tr.appendChild(tdKal);
      tr.appendChild(tdDurum);
      tr.appendChild(tdIslem);
      listeTbody.appendChild(tr);
    }
    void bekleyenRozetYenile();
    void gunlukExcelOzetYenile();
  } catch (e) {
    durumYaz(e instanceof Error ? e.message : String(e), true);
    void bekleyenRozetYenile();
  }
}

function istanbulBugunYmd() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** @returns {{ ilk: string, son: string } | null} */
function raporAralikDegeri() {
  const bugun = istanbulBugunYmd();
  const ilk = String(raporIlkEl?.value || "").trim() || bugun;
  const son = String(raporSonEl?.value || "").trim() || bugun;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ilk) || !/^\d{4}-\d{2}-\d{2}$/.test(son)) {
    return null;
  }
  if (ilk > son) return null;
  return { ilk, son };
}

function raporAralikEtiket(ilk, son) {
  return ilk === son ? ilk : `${ilk} … ${son}`;
}

async function gunlukExcelOzetYenile() {
  if (!oturum?.auth?.kullaniciKodu || !gunlukExcelBtn) return;
  const ar = raporAralikDegeri();
  if (!ar) return;
  try {
    const u = new URL("/api/gunluk-kabul-excel", apiFetchOrigin());
    u.searchParams.set("kullaniciKodu", oturum.auth.kullaniciKodu);
    u.searchParams.set("ilkTarih", ar.ilk);
    u.searchParams.set("sonTarih", ar.son);
    u.searchParams.set("ozet", "1");
    const r = await fetch(u.href);
    const j = await r.json().catch(() => ({}));
    const n = Number(j?.faturaSayisi);
    const etiket = String(j?.tarihEtiket || raporAralikEtiket(ar.ilk, ar.son));
    if (j.basarili && Number.isFinite(n)) {
      gunlukExcelBtn.title = `${etiket}: ${n} kabul edilen fatura`;
    }
  } catch {
    /* sessiz */
  }
}

async function gunlukExcelIndir() {
  if (!oturum?.auth?.kullaniciKodu) {
    durumYaz("Önce Yöre faturalar sayfasından giriş yapın.", true);
    return;
  }
  const ar = raporAralikDegeri();
  if (!ar) {
    durumYaz("Geçerli bir başlangıç ve bitiş tarihi seçin.", true);
    return;
  }
  const etiket = raporAralikEtiket(ar.ilk, ar.son);
  if (gunlukExcelBtn) gunlukExcelBtn.disabled = true;
  durumYaz(`${etiket} kabul raporu hazırlanıyor…`);
  try {
    const u = new URL("/api/gunluk-kabul-excel", apiFetchOrigin());
    u.searchParams.set("kullaniciKodu", oturum.auth.kullaniciKodu);
    u.searchParams.set("ilkTarih", ar.ilk);
    u.searchParams.set("sonTarih", ar.son);
    const r = await fetch(u.href);
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (
      !r.ok ||
      (!ct.includes("spreadsheetml") &&
        !ct.includes("octet-stream") &&
        !ct.includes("excel"))
    ) {
      let msg = "Excel alınamadı.";
      try {
        const j = await r.json();
        if (typeof j.hata === "string" && j.hata) msg = j.hata;
      } catch {
        /* */
      }
      durumYaz(msg, true);
      return;
    }
    const blob = await r.blob();
    const ad =
      r.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ||
      (ar.ilk === ar.son
        ? `gunluk-kabul-raporu-${ar.ilk}.xlsx`
        : `kabul-raporu-${ar.ilk}_${ar.son}.xlsx`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = ad;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    const say = r.headers.get("x-fatura-sayisi");
    durumYaz(
      say != null
        ? `${etiket} Excel indirildi (${say} fatura).`
        : `${etiket} Excel indirildi.`,
    );
  } catch (e) {
    durumYaz(e instanceof Error ? e.message : String(e), true);
  } finally {
    if (gunlukExcelBtn) gunlukExcelBtn.disabled = false;
  }
}

/* ========== Rapor özeti (ek; /api/rapor-ozet — yalnızca arşiv okunur) ========== */
const raporOzetBtn = /** @type {HTMLButtonElement | null} */ (
  document.getElementById("rapor-ozet-btn")
);
const raporOzetIcerik = document.getElementById("rapor-ozet-icerik");

/** @param {unknown} v @param {number} [ond] */
function raporSayi(v, ond = 2) {
  const n = Number(v);
  return Number.isFinite(n)
    ? n.toLocaleString("tr-TR", { minimumFractionDigits: ond, maximumFractionDigits: ond })
    : "—";
}

/** @param {unknown} s */
function raporEsc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] || c);
}

async function raporOzetiGoster() {
  if (!raporOzetIcerik) return;
  if (!oturum?.auth?.kullaniciKodu) {
    raporOzetIcerik.innerHTML = '<p class="rapor-ozet-not">Oturum yok. Önce Yöre faturalar sayfasından giriş yapın.</p>';
    return;
  }
  const ar = raporAralikDegeri();
  if (!ar) {
    raporOzetIcerik.innerHTML = '<p class="rapor-ozet-not">Geçerli bir tarih aralığı seçin (başlangıç ≤ bitiş).</p>';
    return;
  }
  raporOzetIcerik.innerHTML = '<p class="rapor-ozet-not">Rapor hazırlanıyor…</p>';
  if (raporOzetBtn) raporOzetBtn.disabled = true;
  try {
    const u = new URL("/api/rapor-ozet", apiFetchOrigin());
    u.searchParams.set("kullaniciKodu", oturum.auth.kullaniciKodu);
    u.searchParams.set("ilkTarih", ar.ilk);
    u.searchParams.set("sonTarih", ar.son);
    const r = await fetch(u.href);
    const j = await r.json().catch(() => ({ basarili: false, hata: "Yanıt okunamadı." }));
    if (!j?.basarili) {
      raporOzetIcerik.innerHTML = `<p class="rapor-ozet-not">Rapor alınamadı: ${raporEsc(j?.hata || "bilinmeyen hata")}</p>`;
      return;
    }
    const k = j.kartlar || {};
    const kart = (etiket, deger, alt = "", sinif = "") =>
      `<div class="rapor-kart ${sinif}"><div class="etiket">${raporEsc(etiket)}</div><div class="deger">${deger}</div>${alt ? `<div class="alt">${alt}</div>` : ""}</div>`;
    const etki = Number(k.fiyatDegisimiEtkisi) || 0;
    let html = `<p class="rapor-ozet-not">Dönem: <strong>${raporEsc(j.tarihEtiket || raporAralikEtiket(ar.ilk, ar.son))}</strong> (Mikro kabul zamanına göre)</p>
      <div class="rapor-kartlar">
        ${kart("Kabul edilen fatura", raporSayi(k.kabulEdilenFatura, 0))}
        ${kart("Toplam tutar", `${raporSayi(k.toplamTutar)} ₺`)}
        ${kart("Güncellenen irsaliye satırı", raporSayi(k.guncellenenSatir, 0), `${raporSayi(k.yeniStokKarti, 0)} yeni stok kartı`)}
        ${kart("Fiyat değişimi", raporSayi(k.fiyatDegisimiSatir, 0), `${raporSayi(k.zamSatir, 0)} artış · ${raporSayi(k.indirimSatir, 0)} azalış`, k.fiyatDegisimiSatir ? "uyari" : "")}
        ${kart("Fiyat değişiminin etkisi", `${etki > 0 ? "+" : ""}${raporSayi(etki)} ₺`, "fatura − irsaliye")}
        ${kart("Yarım kalan fatura", raporSayi(k.yarimKalan, 0), "irsaliye düzeltildi, kabul yok", k.yarimKalan ? "kritik" : "")}
        ${kart("Panelden kabul bekleyen", raporSayi(k.bekleyen, 0), `son ${raporSayi(k.bekleyenGunSiniri, 0)} gün · daha eski ${raporSayi(k.eskiBekleyen, 0)}`)}
      </div>`;

    const subeler = Array.isArray(j.subeler) ? j.subeler : [];
    if (subeler.length) {
      html += `<h3>Şube dağılımı</h3><div class="rapor-tablo-kap"><table><thead><tr><th>Şube</th><th class="sayi">Fatura</th><th class="sayi">Tutar (₺)</th></tr></thead><tbody>${subeler
        .map((s) => `<tr><td>${raporEsc(s.sube)}</td><td class="sayi">${raporSayi(s.fatura, 0)}</td><td class="sayi">${raporSayi(s.tutar)}</td></tr>`)
        .join("")}</tbody></table></div>`;
    }

    const fiyat = Array.isArray(j.fiyatDegisimleri) ? j.fiyatDegisimleri : [];
    html += `<h3>Fiyat değişimleri (irsaliye → fatura)</h3>`;
    html += fiyat.length
      ? `<div class="rapor-tablo-kap"><table><thead><tr><th>Fatura</th><th>Şube</th><th>Ürün</th><th class="sayi">Miktar</th><th class="sayi">İrsaliye</th><th class="sayi">Fatura</th><th class="sayi">Fark %</th><th class="sayi">Etki (₺)</th></tr></thead><tbody>${fiyat
        .map((x) => {
          const sinif = x.tutarEtkisi > 0 ? "artis" : "azalis";
          return `<tr><td>${raporEsc(x.faturaNo)}</td><td>${raporEsc(x.sube)}</td><td title="${raporEsc(x.stokKodu)}">${raporEsc(x.urun)}</td><td class="sayi">${raporSayi(x.miktar, 3)}</td><td class="sayi">${raporSayi(x.irsaliyeFiyat)}</td><td class="sayi">${raporSayi(x.faturaFiyat)}</td><td class="sayi ${sinif}">${x.farkYuzde > 0 ? "+" : ""}${raporSayi(x.farkYuzde)}</td><td class="sayi ${sinif}">${x.tutarEtkisi > 0 ? "+" : ""}${raporSayi(x.tutarEtkisi)}</td></tr>`;
        })
        .join("")}</tbody></table></div>`
      : '<p class="rapor-ozet-not">Bu dönemde irsaliye ile fatura arasında fiyat değişimi yok.</p>';

    const bek = Array.isArray(j.bekleyenler) ? j.bekleyenler : [];
    html += `<h3>Panelden kabul bekleyen / yarım kalan faturalar</h3>`;
    html += bek.length
      ? `<div class="rapor-tablo-kap"><table><thead><tr><th>Fatura</th><th>Tarih</th><th>Cari</th><th>Şube</th><th>Durum</th><th class="sayi">Gün</th></tr></thead><tbody>${bek
        .map((x) => `<tr><td>${raporEsc(x.faturaNo)}</td><td>${raporEsc(x.faturaTarihi)}</td><td>${raporEsc(x.cari)}</td><td>${raporEsc(x.sube)}</td><td${x.yarimKaldi ? ' class="artis"' : ""}>${raporEsc(x.durum)}</td><td class="sayi">${x.bekledigiGun ?? "—"}</td></tr>`)
        .join("")}</tbody></table></div>
        <p class="rapor-ozet-not">Not: Mikro’da panel dışında (elle) kabul edilen faturalar da burada görünebilir.</p>`
      : '<p class="rapor-ozet-not">Panelden kabul bekleyen fatura yok.</p>';

    raporOzetIcerik.innerHTML = html;
  } catch (e) {
    raporOzetIcerik.innerHTML = `<p class="rapor-ozet-not">Rapor alınamadı: ${raporEsc(e instanceof Error ? e.message : String(e))}</p>`;
  } finally {
    if (raporOzetBtn) raporOzetBtn.disabled = false;
  }
}

if (raporOzetBtn) raporOzetBtn.addEventListener("click", () => void raporOzetiGoster());

function baslat() {
  oturum = oturumYukle();
  const bugun = istanbulBugunYmd();
  if (raporIlkEl && !raporIlkEl.value) raporIlkEl.value = bugun;
  if (raporSonEl && !raporSonEl.value) raporSonEl.value = bugun;
  if (!oturum) {
    durumYaz(
      "Oturum yok. Önce Yöre faturalar sayfasından giriş yapın.",
      true,
    );
    if (yenileBtn) yenileBtn.disabled = true;
    if (filtreKabul) filtreKabul.disabled = true;
    if (gunlukExcelBtn) gunlukExcelBtn.disabled = true;
    if (raporIlkEl) raporIlkEl.disabled = true;
    if (raporSonEl) raporSonEl.disabled = true;
    return;
  }
  void listeYukle();
}

if (yenileBtn) yenileBtn.addEventListener("click", () => void listeYukle());
if (filtreKabul)
  filtreKabul.addEventListener("change", () => void listeYukle());
if (detayKapat) detayKapat.addEventListener("click", () => detayTemizle());
if (raporPdfBtn) raporPdfBtn.addEventListener("click", () => void raporuPdfIndir());
if (gunlukExcelBtn)
  gunlukExcelBtn.addEventListener("click", () => void gunlukExcelIndir());
if (raporIlkEl)
  raporIlkEl.addEventListener("change", () => void gunlukExcelOzetYenile());
if (raporSonEl)
  raporSonEl.addEventListener("change", () => void gunlukExcelOzetYenile());

baslat();
