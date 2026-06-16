const form = document.getElementById("login-form");
const out = document.getElementById("out");
const submitBtn = document.getElementById("submit-btn");

const API_PORT = "3000";
const YORE_SESSION_KEY = "ivmegida_yore_faturalar";

function apiBaseUrl() {
  const { protocol, hostname, port } = window.location;
  if (protocol === "file:") {
    return `http://127.0.0.1:${API_PORT}`;
  }
  const p =
    port ||
    (protocol === "https:" ? "443" : protocol === "http:" ? "80" : "");
  if (p === API_PORT) return "";
  return `http://127.0.0.1:${API_PORT}`;
}

function loginUrl() {
  const base = apiBaseUrl();
  return `${base}/api/login`;
}

function yoreListesiSayfasi() {
  return new URL("yore-faturalar.html", window.location.href).href;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  out.hidden = false;
  out.textContent = "Giriş ve fatura listesi alınıyor…";
  out.classList.remove("err");
  submitBtn.disabled = true;

  const fd = new FormData(form);
  const payload = {
    kullaniciKodu: (fd.get("kullaniciKodu") || "").trim(),
    sifre: fd.get("sifre") ?? "",
    calismaYili: (fd.get("calismaYili") || "").trim(),
    veriTabani: (fd.get("veriTabani") || "").trim(),
  };

  try {
    const r = await fetch(loginUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await r.json();

    const girisBasarili = data?.girisOk === true || data?.basarili === true;
    if (girisBasarili) {
      const rows = data.yoreFaturalari || [];
      const kayit = {
        v: 2,
        filtreCariUnvan: data.filtreCariUnvan || "",
        tarihAraligi: data.tarihAraligi || {},
        yoreAdet: rows.length,
        listeBilgiMesaji:
          rows.length === 0 && typeof data.hata === "string"
            ? data.hata
            : "",
        auth: {
          kullaniciKodu: payload.kullaniciKodu,
          sifre: payload.sifre,
          calismaYili: payload.calismaYili,
        },
        kalemler: rows.map((x) => ({
          guid: x.guid ?? "",
          faturaTipi: x.faturaTipi ?? "",
          eFaturaID: x.eFaturaID ?? "",
          cariUnvan: x.cariUnvan ?? "",
        })),
      };
      try {
        sessionStorage.setItem(YORE_SESSION_KEY, JSON.stringify(kayit));
      } catch (_) {
        out.classList.add("err");
        out.textContent =
          "Liste tarayıcıya yazılamadı (depolama dolu veya kapalı).";
        return;
      }
      window.location.assign(yoreListesiSayfasi());
    } else {
      out.classList.add("err");
      out.textContent = JSON.stringify(data, null, 2);
    }
  } catch (err) {
    out.classList.add("err");
    const msg =
      err instanceof TypeError && String(err.message).includes("fetch")
        ? [
            "Sunucuya ulaşılamadı (Failed to fetch).",
            "",
            "• Sayfayı mutlaka Node sunucusundan açın: http://127.0.0.1:" +
              API_PORT +
              " (veya konsoldaki Ağ: adresi).",
            "• index.html’i çift tıklayıp file:// ile açmayın; başka porttaki Önizleme/Live Server da API’yi bulamaz.",
            "• node server.js çalışıyor olmalı.",
          ].join("\n")
        : String(err);
    out.textContent = msg;
  } finally {
    submitBtn.disabled = false;
  }
});
