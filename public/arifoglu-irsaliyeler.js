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
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-kucuk";
    btn.textContent = "PDF";
    btn.disabled = !guid;
    btn.title = guid ? "E-irsaliye PDF görüntüle" : "GUID yok";
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      void irsaliyePdfAc(guid, eid);
    });
    tdPdf.appendChild(btn);

    tr.appendChild(tdNo);
    tr.appendChild(tdSube);
    tr.appendChild(tdDepo);
    tr.appendChild(tdPdf);
    tabloGovde.appendChild(tr);
  }
}

async function irsaliyeleriYukle() {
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
  const yilBas = `${new Date().getFullYear()}-01-02`;
  if (tarihIlk) tarihIlk.value = ot?.tarihAraligi?.ilk || yilBas;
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
