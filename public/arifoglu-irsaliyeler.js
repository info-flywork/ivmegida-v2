const AUTH_SESSION_KEY = "ivmegida_auth";
const ARIFOLU_SESSION_KEY = "ivmegida_arifoglu_irsaliyeler";
const API_PORT = "3000";

/** Kayıtlı şube anahtarı → ekran yazımı (Türkçe title case; \b kullanma). */
const SUBE_GOSTERIM = {
  "uğur mumcu": "Uğur Mumcu",
  "soğanlık 2": "Soğanlık 2",
  "maltepe 1": "Maltepe 1",
  "sancaktepe": "Sancaktepe",
  "yakacık": "Yakacık",
  "maltepe 3": "Maltepe 3",
  "esentepe": "Esentepe",
};

const tarihIlk = document.getElementById("tarih-ilk");
const tarihSon = document.getElementById("tarih-son");
const filtreSube = document.getElementById("filtre-sube");
const arama = document.getElementById("arama");
const yenileBtn = document.getElementById("yenile");
const durumEl = document.getElementById("durum");
const metaEl = document.getElementById("meta");
const tabloGovde = document.getElementById("tablo-govde");
const bosEl = document.getElementById("bos");
const subeCipleriEl = document.getElementById("sube-cipleri");
const pdfModal = document.getElementById("pdf-modal");
const pdfBaslik = document.getElementById("pdf-baslik");
const pdfDurum = document.getElementById("pdf-durum");
const pdfCerceve = /** @type {HTMLIFrameElement | null} */ (
  document.getElementById("pdf-cerceve")
);
const pdfKapatBtn = document.getElementById("pdf-kapat");
const pdfBackdrop = document.getElementById("pdf-backdrop");
const kabulIlerlemeOverlay = document.getElementById("kabul-ilerleme-overlay");
const kabulIlerlemeBaslik = document.getElementById("kabul-ilerleme-baslik");
const kabulIlerlemeAlt = document.getElementById("kabul-ilerleme-alt");
const kabulIlerlemeBar = document.getElementById("kabul-ilerleme-bar");
const kabulIlerlemeAktifNo = document.getElementById("kabul-ilerleme-aktif-no");
const kabulIlerlemeAsamalar = document.getElementById("kabul-ilerleme-asamalar");

/** Kabul sürerken diğer irsaliyelere dokunulmasın */
let kabulIslemKilitli = false;

const KABUL_ASAMA_SIRASI = ["mikro", "giris", "filtre", "grid", "tamam"];

/** @type {{ auth: { kullaniciKodu: string, sifre: string, calismaYili: string } } | null} */
let oturumAuth = null;
/** @type {Record<string, unknown>[]} */
let irsaliyeListe = [];
/** @type {Record<string, number>} */
let subeSayim = {};
let aktifSubeFiltre = "";
/** @type {string | null} */
let sonPdfUrl = null;

function apiBaseUrl() {
  const { protocol, port } = window.location;
  if (protocol === "file:") return `http://127.0.0.1:${API_PORT}`;
  const p =
    port ||
    (protocol === "https:" ? "443" : protocol === "http:" ? "80" : "");
  if (p === API_PORT) return "";
  return `http://127.0.0.1:${API_PORT}`;
}

function todayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Bulunduğumuz ayın 1. günü (YYYY-MM-01). */
function ayinIlkGunuYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

function authOku() {
  try {
    const raw = sessionStorage.getItem(AUTH_SESSION_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (!j?.auth?.kullaniciKodu) return null;
    return j;
  } catch {
    return null;
  }
}

function oturumOku() {
  try {
    const raw = sessionStorage.getItem(ARIFOLU_SESSION_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function durumYaz(metin, tip = "") {
  if (!durumEl) return;
  durumEl.textContent = metin || "";
  durumEl.classList.remove("uyari", "hata");
  if (tip) durumEl.classList.add(tip);
  durumEl.hidden = !metin;
}

/** @param {string} subeAdi */
function subeBaslik(subeAdi) {
  const s = String(subeAdi || "")
    .trim()
    .toLocaleLowerCase("tr-TR");
  if (!s) return "—";
  if (SUBE_GOSTERIM[s]) return SUBE_GOSTERIM[s];
  // Türkçe harfler \w sayılmaz; \b ile title-case bozulur.
  return s.replace(/(^|[\s\-_/]+)(\S)/g, (_, p, c) =>
    p + c.toLocaleUpperCase("tr-TR"),
  );
}

function filtreliListe() {
  const q = String(arama?.value || "")
    .trim()
    .toLocaleLowerCase("tr-TR");
  const sube = String(aktifSubeFiltre || filtreSube?.value || "").trim();
  return irsaliyeListe.filter((r) => {
    if (sube && String(r.subeAdi || "") !== sube) return false;
    if (!q) return true;
    const birlesik = [r.eIrsaliyeID, r.subeAdi, r.magazaNo]
      .map((x) => String(x ?? "").toLocaleLowerCase("tr-TR"))
      .join(" ");
    return birlesik.includes(q);
  });
}

function subeFiltreleriniGuncelle() {
  if (!filtreSube) return;
  const mevcut = filtreSube.value;
  filtreSube.replaceChildren();
  const opt0 = document.createElement("option");
  opt0.value = "";
  opt0.textContent = "Tümü";
  filtreSube.appendChild(opt0);
  const subeler = Object.keys(subeSayim).sort((a, b) =>
    a.localeCompare(b, "tr-TR"),
  );
  for (const s of subeler) {
    const o = document.createElement("option");
    o.value = s;
    o.textContent = `${subeBaslik(s)} (${subeSayim[s]})`;
    filtreSube.appendChild(o);
  }
  if (mevcut && subeler.includes(mevcut)) filtreSube.value = mevcut;

  if (!subeCipleriEl) return;
  subeCipleriEl.replaceChildren();
  if (!subeler.length) {
    subeCipleriEl.hidden = true;
    return;
  }
  subeCipleriEl.hidden = false;
  const tum = document.createElement("button");
  tum.type = "button";
  tum.className = `sube-cip${!aktifSubeFiltre ? " aktif" : ""}`;
  tum.textContent = `Tümü (${irsaliyeListe.length})`;
  tum.addEventListener("click", () => {
    aktifSubeFiltre = "";
    if (filtreSube) filtreSube.value = "";
    tabloyuCiz();
    subeCipleriGuncelleAktif();
  });
  subeCipleriEl.appendChild(tum);
  for (const s of subeler) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `sube-cip${aktifSubeFiltre === s ? " aktif" : ""}`;
    b.dataset.sube = s;
    b.textContent = `${subeBaslik(s)} (${subeSayim[s]})`;
    b.addEventListener("click", () => {
      aktifSubeFiltre = s;
      if (filtreSube) filtreSube.value = s;
      tabloyuCiz();
      subeCipleriGuncelleAktif();
    });
    subeCipleriEl.appendChild(b);
  }
}

function subeCipleriGuncelleAktif() {
  if (!subeCipleriEl) return;
  for (const b of subeCipleriEl.querySelectorAll(".sube-cip")) {
    const el = /** @type {HTMLElement} */ (b);
    const sube = String(el.dataset.sube || "");
    const aktif = aktifSubeFiltre
      ? sube === aktifSubeFiltre
      : !sube && (el.textContent || "").startsWith("Tümü");
    el.classList.toggle("aktif", !!aktif);
  }
}

function uiKilitiniGuncelle() {
  if (yenileBtn) yenileBtn.disabled = kabulIslemKilitli;
  if (tarihIlk) tarihIlk.disabled = kabulIslemKilitli;
  if (tarihSon) tarihSon.disabled = kabulIslemKilitli;
  if (filtreSube) filtreSube.disabled = kabulIslemKilitli;
  if (arama) arama.disabled = kabulIslemKilitli;
  if (subeCipleriEl) {
    for (const b of subeCipleriEl.querySelectorAll("button")) {
      /** @type {HTMLButtonElement} */ (b).disabled = kabulIslemKilitli;
    }
  }
}

/**
 * @param {Record<string, string>} durumlar
 */
function kabulIlerlemeAsamalariCiz(durumlar) {
  if (!kabulIlerlemeAsamalar) return;
  for (const li of kabulIlerlemeAsamalar.querySelectorAll("li[data-asama]")) {
    const key = String(li.getAttribute("data-asama") || "");
    li.dataset.durum = String(durumlar[key] || "beklemede");
  }
}

/** @param {string} asama */
function kabulAsamaDurumlari(asama) {
  const idx = KABUL_ASAMA_SIRASI.indexOf(asama);
  /** @type {Record<string, string>} */
  const d = { mikro: "beklemede", giris: "beklemede", filtre: "beklemede", grid: "beklemede" };
  if (asama === "baslatildi" || idx < 0) {
    d.mikro = "aktif";
    return d;
  }
  if (asama === "hata") {
    if (idx >= 0 && idx < KABUL_ASAMA_SIRASI.length - 1) {
      const aktifKey = KABUL_ASAMA_SIRASI[idx];
      for (let i = 0; i < idx; i++) d[KABUL_ASAMA_SIRASI[i]] = "tamam";
      d[aktifKey] = "hata";
    }
    return d;
  }
  if (asama === "tamam") {
    for (const k of Object.keys(d)) d[k] = "tamam";
    return d;
  }
  for (let i = 0; i < KABUL_ASAMA_SIRASI.length; i++) {
    const key = KABUL_ASAMA_SIRASI[i];
    if (key === "tamam") break;
    if (i < idx) d[key] = "tamam";
    else if (i === idx) d[key] = "aktif";
  }
  return d;
}

/** @param {string} asama */
function kabulIlerlemeYuzde(asama) {
  const idx = KABUL_ASAMA_SIRASI.indexOf(asama);
  if (asama === "tamam") return 100;
  if (asama === "hata") return Math.max(0, idx >= 0 ? Math.round((idx / 4) * 100) : 0);
  if (idx <= 0) return 8;
  return Math.min(95, Math.round((idx / 4) * 100));
}

/**
 * @param {string} eIrsaliyeID
 */
function kabulIlerlemeAc(eIrsaliyeID) {
  kabulIslemKilitli = true;
  document.body.classList.add("kabul-islem-kilitli");
  uiKilitiniGuncelle();
  tabloyuCiz();
  if (kabulIlerlemeBaslik) {
    kabulIlerlemeBaslik.textContent = "e-İrsaliye kabulü işleniyor";
  }
  if (kabulIlerlemeAlt) {
    kabulIlerlemeAlt.textContent =
      "Adımları buradan takip edebilirsiniz. Bu sırada diğer irsaliyelere dokunamazsınız.";
  }
  if (kabulIlerlemeAktifNo) {
    kabulIlerlemeAktifNo.textContent = `${eIrsaliyeID} — Hazırlanıyor…`;
  }
  if (kabulIlerlemeBar) kabulIlerlemeBar.style.width = "0%";
  kabulIlerlemeAsamalariCiz(kabulAsamaDurumlari("baslatildi"));
  if (kabulIlerlemeOverlay) kabulIlerlemeOverlay.hidden = false;
}

/**
 * @param {{ asama?: string, mesaj?: string, eIrsaliyeID?: string, bitti?: boolean, basarili?: boolean, durum?: string }} j
 * @param {string} eIrsaliyeID
 */
function kabulIlerlemePollGuncelle(j, eIrsaliyeID) {
  const asama = String(j.asama || "baslatildi");
  const mesaj = String(j.mesaj || "İşleniyor…");
  const eid = String(j.eIrsaliyeID || eIrsaliyeID || "—");

  if (kabulIlerlemeAktifNo) {
    kabulIlerlemeAktifNo.textContent = `${eid} — ${mesaj}`;
  }
  if (kabulIlerlemeBar) {
    kabulIlerlemeBar.style.width = `${kabulIlerlemeYuzde(asama)}%`;
  }
  kabulIlerlemeAsamalariCiz(kabulAsamaDurumlari(asama));

  if (j.bitti) {
    if (kabulIlerlemeBaslik) {
      kabulIlerlemeBaslik.textContent = j.basarili
        ? "e-İrsaliye kabulü tamamlandı"
        : "e-İrsaliye kabulü tamamlanamadı";
    }
    if (kabulIlerlemeBar) {
      kabulIlerlemeBar.style.width = j.basarili ? "100%" : `${kabulIlerlemeYuzde(asama)}%`;
    }
  }
}

function kabulIlerlemeKapat() {
  kabulIslemKilitli = false;
  document.body.classList.remove("kabul-islem-kilitli");
  uiKilitiniGuncelle();
  tabloyuCiz();
  if (kabulIlerlemeOverlay) kabulIlerlemeOverlay.hidden = true;
}

/** @param {number} ms */
function bekle(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * @param {string} gorevId
 * @param {string} eIrsaliyeID
 */
async function irsaliyeKabulDurumBekle(gorevId, eIrsaliyeID) {
  const maxMs = 12 * 60 * 1000;
  const baslangic = Date.now();
  while (Date.now() - baslangic < maxMs) {
    await bekle(1500);
    try {
      const r = await fetch(
        `${apiBaseUrl()}/api/arifoglu-irsaliye-kabul-jump-durum/${encodeURIComponent(gorevId)}`,
      );
      const j = await r.json();
      if (!j.basarili) continue;
      kabulIlerlemePollGuncelle(j, eIrsaliyeID);
      if (j.bitti) return j;
    } catch {
      /* poll devam */
    }
  }
  return {
    bitti: true,
    basarili: false,
    durum: "hata",
    asama: "hata",
    mesaj: "Zaman aşımı — işlem tamamlanmadı.",
  };
}

function pdfUrlTemizle() {
  if (sonPdfUrl) {
    URL.revokeObjectURL(sonPdfUrl);
    sonPdfUrl = null;
  }
  if (pdfCerceve) pdfCerceve.src = "about:blank";
}

function pdfModalKapat() {
  if (pdfModal) pdfModal.hidden = true;
  pdfUrlTemizle();
  if (pdfDurum) pdfDurum.textContent = "";
}

/**
 * @param {string} guid
 * @param {string} eIrsaliyeID
 */
async function irsaliyePdfAc(guid, eIrsaliyeID) {
  const g = String(guid || "").trim();
  if (!g || !oturumAuth?.auth) {
    durumYaz("PDF için GUID veya oturum yok.", "uyari");
    return;
  }
  if (pdfModal) pdfModal.hidden = false;
  if (pdfBaslik) {
    pdfBaslik.textContent = eIrsaliyeID
      ? `PDF — ${eIrsaliyeID}`
      : "e-İrsaliye PDF";
  }
  pdfUrlTemizle();
  if (pdfDurum) pdfDurum.textContent = "PDF yükleniyor…";

  try {
    const r = await fetch(`${apiBaseUrl()}/api/arifoglu-irsaliye-pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuid: g,
        kullaniciKodu: oturumAuth.auth.kullaniciKodu,
        sifre: oturumAuth.auth.sifre,
        calismaYili: oturumAuth.auth.calismaYili,
        eFaturaTipi: 1,
      }),
    });
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (!r.ok || !ct.includes("application/pdf")) {
      let msg = "PDF alınamadı.";
      try {
        const j = await r.json();
        if (typeof j.hata === "string" && j.hata) msg = j.hata;
      } catch {
        /* */
      }
      if (pdfDurum) pdfDurum.textContent = msg;
      return;
    }
    const blob = await r.blob();
    sonPdfUrl = URL.createObjectURL(blob);
    if (pdfCerceve) pdfCerceve.src = sonPdfUrl;
    if (pdfDurum) pdfDurum.textContent = "";
  } catch (e) {
    if (pdfDurum) {
      pdfDurum.textContent = String(
        /** @type {Error} */ (e)?.message || e,
      );
    }
  }
}

/**
 * Mikro Jump 360231 — e-irsaliye kabul akışını başlatır.
 * @param {string} eIrsaliyeID
 * @param {number | null | undefined} [magazaNo]
 * @param {string} [subeAdi]
 */
async function irsaliyeKabulBaslat(eIrsaliyeID, magazaNo, subeAdi) {
  if (kabulIslemKilitli) return;

  const eid = String(eIrsaliyeID || "").trim();
  const ilk = String(tarihIlk?.value || "").trim();
  const son = String(tarihSon?.value || "").trim();
  if (!ilk || !son) {
    durumYaz("İrsaliye kabul için başlangıç ve bitiş tarihini seçin.", "uyari");
    return;
  }
  if (ilk > son) {
    durumYaz("Bitiş tarihi başlangıçtan önce olamaz.", "uyari");
    return;
  }
  if (magazaNo == null || !Number.isFinite(Number(magazaNo))) {
    durumYaz(
      "Bu irsaliye için depo/mağaza no çözülemedi; önce şube bilgisini yükleyin.",
      "uyari",
    );
    return;
  }

  kabulIlerlemeAc(eid);
  durumYaz("");

  try {
    const r = await fetch(`${apiBaseUrl()}/api/arifoglu-irsaliye-kabul-jump`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ilkTarih: ilk,
        sonTarih: son,
        eIrsaliyeID: eid || undefined,
        magazaNo: Math.trunc(Number(magazaNo)),
        subeAdi: String(subeAdi || "").trim() || undefined,
      }),
    });
    const j = await r.json();
    if (!j.basarili) {
      kabulIlerlemeKapat();
      durumYaz(j.hata || "Mikro Jump başlatılamadı.", "hata");
      return;
    }

    const gorevId = String(j.gorevId || "").trim();
    if (!gorevId) {
      kabulIlerlemeKapat();
      durumYaz("Görev kimliği alınamadı.", "hata");
      return;
    }

    const sonuc = await irsaliyeKabulDurumBekle(gorevId, eid);
    kabulIlerlemePollGuncelle(sonuc, eid);
    await bekle(sonuc.basarili ? 1200 : 2500);
    kabulIlerlemeKapat();

    if (sonuc.basarili) {
      durumYaz(String(sonuc.mesaj || "İrsaliye kabul işlemi tamamlandı."));
    } else {
      durumYaz(String(sonuc.mesaj || sonuc.hata || "İrsaliye kabul tamamlanamadı."), "hata");
    }
  } catch (e) {
    kabulIlerlemeKapat();
    durumYaz(String(/** @type {Error} */ (e)?.message || e), "hata");
  }
}

function tabloyuCiz() {
  if (!tabloGovde) return;
  tabloGovde.replaceChildren();
  const liste = filtreliListe();
  if (bosEl) bosEl.hidden = liste.length > 0;
  for (const r of liste) {
    const tr = document.createElement("tr");
    const subeAdi = String(r.subeAdi || "").trim();
    const guid = String(r.guid || "").trim();
    const eid = String(r.eIrsaliyeID || "—");

    const tdNo = document.createElement("td");
    const strong = document.createElement("strong");
    strong.textContent = eid;
    tdNo.appendChild(strong);

    const tdSube = document.createElement("td");
    tdSube.className = subeAdi ? "sube-var" : "sube-yok";
    tdSube.textContent = subeAdi ? subeBaslik(subeAdi) : "Çözülemedi";

    const tdDepo = document.createElement("td");
    tdDepo.className = "mono";
    tdDepo.textContent = r.magazaNo != null ? String(r.magazaNo) : "—";

    const tdPdf = document.createElement("td");
    const islemWrap = document.createElement("div");
    islemWrap.className = "satir-islem";

    const btnPdf = document.createElement("button");
    btnPdf.type = "button";
    btnPdf.className = "btn btn-kucuk";
    btnPdf.textContent = "PDF";
    btnPdf.disabled = kabulIslemKilitli || !guid;
    btnPdf.title = guid ? "E-irsaliye PDF görüntüle" : "GUID yok";
    btnPdf.addEventListener("click", (e) => {
      e.stopPropagation();
      if (kabulIslemKilitli) return;
      void irsaliyePdfAc(guid, eid);
    });

    const btnKabul = document.createElement("button");
    btnKabul.type = "button";
    btnKabul.className = "btn btn-kucuk btn-kabul";
    btnKabul.textContent = "İrsaliye Kabul";
    btnKabul.disabled = kabulIslemKilitli;
    btnKabul.title = kabulIslemKilitli
      ? "Başka bir kabul işlemi sürüyor"
      : "Mikro Jump 360231 ile e-irsaliye kabul ekranını aç";
    btnKabul.addEventListener("click", (e) => {
      e.stopPropagation();
      if (kabulIslemKilitli) return;
      void irsaliyeKabulBaslat(eid, r.magazaNo, subeAdi);
    });

    islemWrap.appendChild(btnPdf);
    islemWrap.appendChild(btnKabul);
    tdPdf.appendChild(islemWrap);

    tr.appendChild(tdNo);
    tr.appendChild(tdSube);
    tr.appendChild(tdDepo);
    tr.appendChild(tdPdf);
    tabloGovde.appendChild(tr);
  }
}

async function irsaliyeleriYukle() {
  if (kabulIslemKilitli) return;
  if (!oturumAuth?.auth) {
    window.location.assign(new URL("index.html", window.location.href).href);
    return;
  }
  const ilk = String(tarihIlk?.value || "").trim();
  const son = String(tarihSon?.value || "").trim();
  if (!ilk || !son) {
    durumYaz("Başlangıç ve bitiş tarihini seçin.", "uyari");
    return;
  }
  if (ilk > son) {
    durumYaz("Bitiş tarihi başlangıçtan önce olamaz.", "uyari");
    return;
  }

  const ot = oturumOku();
  const filtreCariUnvan = String(ot?.filtreCariUnvan || "").trim();

  if (yenileBtn) yenileBtn.disabled = true;
  durumYaz("E-irsaliyeler yükleniyor…");

  try {
    const r = await fetch(`${apiBaseUrl()}/api/arifoglu-irsaliyeler`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: oturumAuth.auth.kullaniciKodu,
        sifre: oturumAuth.auth.sifre,
        calismaYili: oturumAuth.auth.calismaYili,
        ilkTarih: ilk,
        sonTarih: son,
        filtreCariUnvan: filtreCariUnvan || undefined,
        xmlSubeHesapla: true,
      }),
    });
    const j = await r.json();
    if (!j.basarili) {
      durumYaz(j.hata || "Liste alınamadı.", "hata");
      irsaliyeListe = [];
      tabloyuCiz();
      return;
    }

    irsaliyeListe = Array.isArray(j.irsaliyeler) ? j.irsaliyeler : [];
    subeSayim = j.subeOzet?.subeSayim || {};
    const ar = j.tarihAraligi || { ilk, son };
    const ob = j.onbellek || {};
    const subesiz = Number(j.subeOzet?.subesiz) || 0;

    if (metaEl) {
      metaEl.textContent = [
        `${irsaliyeListe.length} irsaliye (İrsaliye oluşturuldu)`,
        j.olusturulduAdet != null && j.arifogluHamAdet != null
          ? `· ${j.arifogluHamAdet} Arifoğlu'dan`
          : "",
        `· ${ar.ilk} → ${ar.son}`,
        ob.onbellekten > 0 ? `· ${ob.onbellekten} önbellekten` : "",
        ob.yeniCozulen > 0 ? `· ${ob.yeniCozulen} yeni çözüldü` : "",
        subesiz > 0 ? `· ${subesiz} şubesiz` : "",
      ]
        .filter(Boolean)
        .join(" ");
    }

    const kayit = {
      v: 1,
      filtreCariUnvan: j.filtreCariUnvan || filtreCariUnvan,
      tarihAraligi: ar,
      auth: oturumAuth.auth,
      irsaliyeAdet: irsaliyeListe.length,
    };
    sessionStorage.setItem(ARIFOLU_SESSION_KEY, JSON.stringify(kayit));

    subeFiltreleriniGuncelle();
    tabloyuCiz();
    durumYaz("");
  } catch (e) {
    durumYaz(String(/** @type {Error} */ (e)?.message || e), "hata");
  } finally {
    if (yenileBtn) yenileBtn.disabled = false;
  }
}

function baslat() {
  oturumAuth = authOku();
  if (!oturumAuth) {
    window.location.assign(new URL("index.html", window.location.href).href);
    return;
  }

  const ot = oturumOku();
  const bugun = todayYmd();
  const ayBas = ayinIlkGunuYmd();
  if (tarihIlk) tarihIlk.value = ot?.tarihAraligi?.ilk || ayBas;
  if (tarihSon) tarihSon.value = ot?.tarihAraligi?.son || bugun;

  yenileBtn?.addEventListener("click", () => void irsaliyeleriYukle());
  arama?.addEventListener("input", () => tabloyuCiz());
  filtreSube?.addEventListener("change", () => {
    aktifSubeFiltre = String(filtreSube.value || "");
    tabloyuCiz();
    subeCipleriGuncelleAktif();
  });
  pdfKapatBtn?.addEventListener("click", () => pdfModalKapat());
  pdfBackdrop?.addEventListener("click", () => pdfModalKapat());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && pdfModal && !pdfModal.hidden) pdfModalKapat();
  });

  void irsaliyeleriYukle();
}

baslat();
