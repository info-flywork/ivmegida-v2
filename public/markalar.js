const AUTH_SESSION_KEY = "ivmegida_auth";
const YORE_SESSION_KEY = "ivmegida_yore_faturalar";
const YORE_XML_OZET_SESSION_KEY = "ivmegida_yore_xml_kart_ozet";
const API_PORT = "3000";

const grid = document.getElementById("marka-grid");
const emptyEl = document.getElementById("marka-empty");
const durumEl = document.getElementById("marka-durum");
const metaEl = document.getElementById("marka-meta");
const yenileBtn = document.getElementById("marka-yenile");
const tarihIlk = document.getElementById("marka-tarih-ilk");
const tarihSon = document.getElementById("marka-tarih-son");
const araInput = document.getElementById("marka-ara");

/** @type {{ auth: { kullaniciKodu: string, sifre: string, calismaYili: string } } | null} */
let oturumAuth = null;
/** @type {{ cariUnvan: string, adet: number, vergiKimlikNo?: string }[]} */
let markaListe = [];
let varsayilanCariUnvan = "";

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
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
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

function durumYaz(metin, uyari = false) {
  if (!durumEl) return;
  durumEl.textContent = metin || "";
  durumEl.classList.toggle("uyari", !!uyari);
  durumEl.hidden = !metin;
}

function kisaAd(unvan) {
  const u = String(unvan || "").trim();
  if (!u) return "—";
  const parca = u.split(/\s+/).slice(0, 3).join(" ");
  return parca.length > 42 ? `${parca.slice(0, 40)}…` : parca;
}

function basHarf(unvan) {
  const u = String(unvan || "").trim();
  if (!u) return "?";
  return u.charAt(0).toLocaleUpperCase("tr-TR");
}

function filtreliMarkalar() {
  const q = String(araInput?.value || "")
    .trim()
    .toLocaleLowerCase("tr-TR");
  if (!q) return markaListe;
  return markaListe.filter((m) =>
    String(m.cariUnvan || "")
      .toLocaleLowerCase("tr-TR")
      .includes(q),
  );
}

function markalariCiz() {
  if (!grid) return;
  grid.replaceChildren();
  const liste = filtreliMarkalar();
  if (emptyEl) emptyEl.hidden = liste.length > 0;
  if (!liste.length) {
    if (emptyEl) {
      emptyEl.textContent = markaListe.length
        ? "Aramaya uyan marka yok."
        : "Marka listesi yüklenemedi. Sayfayı yenileyin.";
    }
    return;
  }

  for (const m of liste) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "marka-kart";
    if (
      varsayilanCariUnvan &&
      m.cariUnvan === varsayilanCariUnvan
    ) {
      btn.classList.add("marka-kart-onerilen");
    }
    btn.dataset.cariUnvan = m.cariUnvan;
    if (m.id) btn.dataset.markaId = m.id;

    const roz = document.createElement("span");
    roz.className = "marka-kart-harf";
    roz.setAttribute("aria-hidden", "true");
    roz.textContent = basHarf(m.cariUnvan);

    const govde = document.createElement("span");
    govde.className = "marka-kart-govde";

    const ad = document.createElement("strong");
    ad.className = "marka-kart-ad";
    ad.textContent = String(m.etiket || "").trim() || kisaAd(m.cariUnvan);

    const tam = document.createElement("span");
    tam.className = "marka-kart-unvan";
    tam.textContent = m.cariUnvan;

    const meta = document.createElement("span");
    meta.className = "marka-kart-meta";
    const adet = Number(m.adet);
    if (Number.isFinite(adet) && adet > 0) {
      const parcalar = [`${adet} fatura`];
      if (m.vergiKimlikNo) parcalar.push(`VKN ${m.vergiKimlikNo}`);
      meta.textContent = parcalar.join(" · ");
    } else {
      meta.textContent = "Seçince liste yüklenecek";
    }

    govde.appendChild(ad);
    govde.appendChild(tam);
    govde.appendChild(meta);

    const ok = document.createElement("span");
    ok.className = "marka-kart-ok";
    ok.setAttribute("aria-hidden", "true");
    ok.textContent = "→";

    btn.appendChild(roz);
    btn.appendChild(govde);
    btn.appendChild(ok);
    btn.addEventListener("click", () => void markaSec(m));
    grid.appendChild(btn);
  }
}

async function markalariYukle() {
  if (!oturumAuth?.auth) return;
  const ilk = String(tarihIlk?.value || "").trim();
  const son = String(tarihSon?.value || "").trim();
  if (!ilk || !son) {
    durumYaz("Başlangıç ve bitiş tarihini seçin.", true);
    return;
  }
  if (ilk > son) {
    durumYaz("Bitiş tarihi başlangıçtan önce olamaz.", true);
    return;
  }

  if (yenileBtn) yenileBtn.disabled = true;
  durumYaz("Markalar yükleniyor…");
  try {
    const r = await fetch(`${apiBaseUrl()}/api/markalar`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: oturumAuth.auth.kullaniciKodu,
        calismaYili: oturumAuth.auth.calismaYili,
        ilkTarih: ilk,
        sonTarih: son,
      }),
    });
    const ham = await r.text();
    let j = {};
    try {
      j = ham ? JSON.parse(ham) : {};
    } catch {
      durumYaz(
        r.status === 404 || ham.trimStart().startsWith("<!")
          ? "Marka API bulunamadı (404). Node sunucusunu yeniden başlatın (node server.js)."
          : `Sunucu JSON dönmedi (HTTP ${r.status}).`,
        true,
      );
      markaListe = [];
      markalariCiz();
      return;
    }
    if (!j.basarili) {
      durumYaz(j.hata || "Marka listesi alınamadı.", true);
      markaListe = [];
      markalariCiz();
      return;
    }
    markaListe = Array.isArray(j.markalar) ? j.markalar : [];
    varsayilanCariUnvan = String(j.varsayilanCariUnvan || "").trim();
    if (metaEl) {
      const ar = j.tarihAraligi || {};
      metaEl.textContent = `${markaListe.length} marka · ${ar.ilk || ilk} → ${ar.son || son}`;
    }
    durumYaz("");
    markalariCiz();
  } catch (e) {
    durumYaz(String(/** @type {Error} */ (e)?.message || e), true);
    markaListe = [];
    markalariCiz();
  } finally {
    if (yenileBtn) yenileBtn.disabled = false;
  }
}

async function markaSec(marka) {
  const unvan = String(
    typeof marka === "string" ? marka : marka?.cariUnvan || "",
  ).trim();
  const markaId = String(
    typeof marka === "object" && marka ? marka.id || "" : "",
  ).trim();
  if (!unvan || !oturumAuth?.auth) return;
  const ilk = String(tarihIlk?.value || "").trim();
  const son = String(tarihSon?.value || "").trim();
  if (!ilk || !son) {
    durumYaz("Tarih aralığı eksik.", true);
    return;
  }

  durumYaz(`«${kisaAd(unvan)}» yükleniyor…`);
  if (yenileBtn) yenileBtn.disabled = true;
  for (const b of grid?.querySelectorAll("button") || []) {
    b.disabled = true;
  }

  if (markaId === "arifoglu") {
    try {
      const r = await fetch(`${apiBaseUrl()}/api/yore-faturalar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kullaniciKodu: oturumAuth.auth.kullaniciKodu,
          sifre: oturumAuth.auth.sifre,
          calismaYili: oturumAuth.auth.calismaYili,
          ilkTarih: ilk,
          sonTarih: son,
          filtreCariUnvan: unvan,
        }),
      });
      const j = await r.json();
      if (!j.basarili) {
        durumYaz(j.hata || "Fatura listesi alınamadı.", true);
        return;
      }
      const rows = j.yoreFaturalari || [];
      const kayit = {
        v: 2,
        markaId: "arifoglu",
        filtreCariUnvan: j.filtreCariUnvan || unvan,
        tarihAraligi: j.tarihAraligi || { ilk, son },
        yoreAdet: rows.length,
        listeBilgiMesaji:
          rows.length === 0 && typeof j.hata === "string" ? j.hata : "",
        auth: oturumAuth.auth,
        kalemler: rows.map((x) => ({
          guid: x.guid ?? "",
          faturaTipi: x.faturaTipi ?? "",
          eFaturaID: x.eFaturaID ?? "",
          cariUnvan: x.cariUnvan ?? "",
        })),
      };
      try {
        sessionStorage.setItem(YORE_SESSION_KEY, JSON.stringify(kayit));
        sessionStorage.removeItem(YORE_XML_OZET_SESSION_KEY);
      } catch {
        durumYaz("Liste tarayıcıya yazılamadı.", true);
        return;
      }
      window.location.assign(
        new URL("yore-faturalar.html", window.location.href).href,
      );
    } catch (e) {
      durumYaz(String(/** @type {Error} */ (e)?.message || e), true);
    } finally {
      if (yenileBtn) yenileBtn.disabled = false;
      for (const b of grid?.querySelectorAll("button") || []) {
        b.disabled = false;
      }
    }
    return;
  }

  try {
    const r = await fetch(`${apiBaseUrl()}/api/yore-faturalar`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kullaniciKodu: oturumAuth.auth.kullaniciKodu,
        sifre: oturumAuth.auth.sifre,
        calismaYili: oturumAuth.auth.calismaYili,
        ilkTarih: ilk,
        sonTarih: son,
        filtreCariUnvan: unvan,
      }),
    });
    const j = await r.json();
    if (!j.basarili) {
      durumYaz(j.hata || "Fatura listesi alınamadı.", true);
      return;
    }
    const rows = j.yoreFaturalari || [];
    const kayit = {
      v: 2,
      filtreCariUnvan: j.filtreCariUnvan || unvan,
      tarihAraligi: j.tarihAraligi || { ilk, son },
      yoreAdet: rows.length,
      listeBilgiMesaji:
        rows.length === 0 && typeof j.hata === "string" ? j.hata : "",
      auth: oturumAuth.auth,
      kalemler: rows.map((x) => ({
        guid: x.guid ?? "",
        faturaTipi: x.faturaTipi ?? "",
        eFaturaID: x.eFaturaID ?? "",
        cariUnvan: x.cariUnvan ?? "",
      })),
    };
    try {
      sessionStorage.setItem(YORE_SESSION_KEY, JSON.stringify(kayit));
      sessionStorage.removeItem(YORE_XML_OZET_SESSION_KEY);
    } catch {
      durumYaz("Liste tarayıcıya yazılamadı.", true);
      return;
    }
    window.location.assign(
      new URL("yore-faturalar.html", window.location.href).href,
    );
  } catch (e) {
    durumYaz(String(/** @type {Error} */ (e)?.message || e), true);
  } finally {
    if (yenileBtn) yenileBtn.disabled = false;
    for (const b of grid?.querySelectorAll("button") || []) {
      b.disabled = false;
    }
  }
}

function baslat() {
  const a = authOku();
  if (!a?.auth) {
    window.location.assign(new URL("index.html", window.location.href).href);
    return;
  }
  oturumAuth = a;
  const cy = Number.parseInt(String(a.auth.calismaYili || ""), 10) || new Date().getFullYear();
  if (tarihIlk && !tarihIlk.value) tarihIlk.value = `${cy}-01-02`;
  if (tarihSon && !tarihSon.value) tarihSon.value = todayYmd();
  void markalariYukle();
}

if (yenileBtn) yenileBtn.addEventListener("click", () => void markalariYukle());
if (araInput) araInput.addEventListener("input", () => markalariCiz());

baslat();
