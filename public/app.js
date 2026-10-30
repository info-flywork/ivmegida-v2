const form = document.getElementById("login-form");
const out = document.getElementById("out");
const submitBtn = document.getElementById("submit-btn");

const API_PORT = "3000";
const YORE_SESSION_KEY = "ivmegida_yore_faturalar";
const AUTH_SESSION_KEY = "ivmegida_auth";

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

function markalarSayfasi() {
  const u = new URL("markalar.html", window.location.href);
  // Daha önce bir marka açıldıysa marka seçimi atlanıp doğrudan o fatura sayfasına gidilir.
  try {
    const son = JSON.parse(localStorage.getItem("ivmegida_son_marka") || "null");
    if (son?.cariUnvan) u.searchParams.set("otomatik", "1");
  } catch {
    /* yok say */
  }
  return u.href;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  out.hidden = false;
  out.textContent = "Giriş yapılıyor…";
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
      const auth = {
        kullaniciKodu: payload.kullaniciKodu,
        sifre: payload.sifre,
        calismaYili: payload.calismaYili,
      };
      try {
        sessionStorage.setItem(
          AUTH_SESSION_KEY,
          JSON.stringify({
            v: 1,
            auth,
            veriTabani: payload.veriTabani,
          }),
        );
        /* Eski fatura oturumunu temizle — marka yeniden seçilecek */
        sessionStorage.removeItem(YORE_SESSION_KEY);
        sessionStorage.removeItem("ivmegida_yore_xml_kart_ozet");
      } catch (_) {
        out.classList.add("err");
        out.textContent =
          "Oturum tarayıcıya yazılamadı (depolama dolu veya kapalı).";
        return;
      }
      window.location.assign(markalarSayfasi());
    } else {
      out.classList.add("err");
      out.textContent =
        typeof data?.hata === "string" && data.hata
          ? data.hata
          : JSON.stringify(data, null, 2);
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
