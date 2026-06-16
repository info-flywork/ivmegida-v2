/**
 * Deneme: Mikro Jump — aç / öne getir / giriş (SRV → şifre → IG25) / ana ekran bekle.
 *
 * Kullanım:
 *   node scripts/mikro-jump-ac.mjs
 *   node scripts/mikro-jump-ac.mjs --giris-yok   (yalnızca aç/öne getir)
 *
 * .env (zorunlu — giriş bilgileri):
 *   MIKRO_JUMP_KULLANICI=SRV
 *   MIKRO_JUMP_SIFRE=...
 *   MIKRO_JUMP_VERITABANI=IG25
 *   MIKRO_JUMP_ANA_EKRAN_IPUCU=Kurumsal kaynak planlaması,İVME GIDA
 *   MIKRO_JUMP_GIRIS_EKRAN_TIMEOUT_SN=120
 */

import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import dotenv from "dotenv";

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, "..", ".env") });

const VARSAYILAN = {
  processName: "MikroJump",
  lnk: String.raw`C:\ProgramData\Microsoft\Windows\Start Menu\Programs\MikroJump v17xx Programları\mikroJump v17.lnk`,
  exe: String.raw`C:\Program Files\Mikro\v17xx\MikroJump.EXE`,
  anaEkranIpuclari: [
    "Kurumsal kaynak planlaması",
    "MikroJump Kurumsal kaynak planlaması",
    "İVME GIDA",
  ],
  adimArasiMs: 700,
  girisHazirBeklemeMs: 1500,
  anaEkranTimeoutSn: 90,
  girisEkranTimeoutSn: 120,
};

/** PowerShell: pencere odaklama (SetForegroundWindow + AttachThreadInput). */
const PS_WIN_FOCUS_TYPE =
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class IvmeWinFocus { [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); [DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr hWnd); [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr ProcessId); [DllImport(\"kernel32.dll\")] public static extern uint GetCurrentThreadId(); [DllImport(\"user32.dll\")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach); public const int SW_RESTORE = 9; public const int SW_SHOW = 5; public static void Odakla(IntPtr h) { var fg = GetForegroundWindow(); var fgT = GetWindowThreadProcessId(fg, IntPtr.Zero); var cur = GetCurrentThreadId(); var tgt = GetWindowThreadProcessId(h, IntPtr.Zero); AttachThreadInput(cur, fgT, true); AttachThreadInput(cur, tgt, true); if (IsIconic(h)) { ShowWindow(h, SW_RESTORE); } else { ShowWindow(h, SW_SHOW); } SetForegroundWindow(h); AttachThreadInput(cur, tgt, false); AttachThreadInput(cur, fgT, false); } }'";

/** @param {number} ms */
function bekle(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {string} ps
 * @returns {string}
 */
function powershellCalistir(ps) {
  return execSync(
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps.replace(/"/g, '\\"')}"`,
    { encoding: "utf8", windowsHide: true },
  ).trim();
}

/** @returns {ReturnType<typeof yapilandirmaOku>} */
function yapilandirmaOku() {
  const anaIpucuHam = String(process.env.MIKRO_JUMP_ANA_EKRAN_IPUCU ?? "").trim();
  const anaEkranIpuclari =
    anaIpucuHam.length > 0
      ? anaIpucuHam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [...VARSAYILAN.anaEkranIpuclari];
  return {
    processName: (
      process.env.MIKRO_JUMP_PROCESS_NAME || VARSAYILAN.processName
    ).trim(),
    lnk: (process.env.MIKRO_JUMP_LNK || VARSAYILAN.lnk).trim(),
    exe: (process.env.MIKRO_JUMP_EXE || VARSAYILAN.exe).trim(),
    kullanici: String(process.env.MIKRO_JUMP_KULLANICI ?? "").trim(),
    sifre: String(process.env.MIKRO_JUMP_SIFRE ?? "").trim(),
    veritabani: String(process.env.MIKRO_JUMP_VERITABANI ?? "").trim(),
    anaEkranIpuclari,
    adimArasiMs:
      Number(process.env.MIKRO_JUMP_ADIM_ARASI_MS) || VARSAYILAN.adimArasiMs,
    anaEkranTimeoutSn:
      Number(process.env.MIKRO_JUMP_ANA_EKRAN_TIMEOUT_SN) ||
      VARSAYILAN.anaEkranTimeoutSn,
    girisEkranTimeoutSn:
      Number(process.env.MIKRO_JUMP_GIRIS_EKRAN_TIMEOUT_SN) ||
      VARSAYILAN.girisEkranTimeoutSn,
    girisHazirBeklemeMs:
      Number(process.env.MIKRO_JUMP_GIRIS_HAZIR_BEKLEME_MS) ||
      VARSAYILAN.girisHazirBeklemeMs,
  };
}

/**
 * SendKeys için güvenli metin (SRV, IG25 vb.).
 * @param {string} metin
 */
function sendKeysMetinGuvenli(metin) {
  return String(metin)
    .replace(/[+^%~()[\]{}]/g, (c) => `{${c}}`);
}

/**
 * @param {string} processName
 * @returns {{ baslik: string, pencereVar: boolean }}
 */
export function mikroJumpPencereBilgisi(processName) {
  const ad = String(processName || "MikroJump").replace(/\.exe$/i, "");
  const adEsc = ad.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      `$p = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1; if ($p) { $p.MainWindowTitle + '|||PENCERE' } else { '|||YOK' }`,
    );
    const parcalar = cikti.split("|||");
    return {
      baslik: parcalar[0] ?? "",
      pencereVar: parcalar[1] === "PENCERE",
    };
  } catch {
    return { baslik: "", pencereVar: false };
  }
}

/**
 * @param {string} processName
 * @returns {string}
 */
export function mikroJumpAnaPencereBasligi(processName) {
  return mikroJumpPencereBilgisi(processName).baslik;
}

/**
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
export function mikroJumpAnaEkrandaMi(cfg) {
  const baslik = mikroJumpAnaPencereBasligi(cfg.processName);
  if (!baslik || !cfg.anaEkranIpuclari.length) return false;
  const bl = baslik.toLocaleLowerCase("tr-TR");
  return cfg.anaEkranIpuclari.some((ip) =>
    bl.includes(String(ip).toLocaleLowerCase("tr-TR")),
  );
}

/**
 * Splash «Yükleniyor..» ekranı (1. ekran) hâlâ görünüyor mu?
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
export function mikroJumpYukleniyorMu(cfg) {
  const { baslik, pencereVar } = mikroJumpPencereBilgisi(cfg.processName);
  if (!pencereVar) return true;
  if (!baslik) return false;
  const bl = baslik.toLocaleLowerCase("tr-TR");
  return bl.includes("yükleniyor") || bl.includes("yukleniyor");
}

/**
 * Giriş formu (2. ekran) hazır: ana ekran değil, yükleme bitmiş, pencere var.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
export function mikroJumpGirisEkraniHazirMi(cfg) {
  if (mikroJumpAnaEkrandaMi(cfg)) return false;
  if (mikroJumpYukleniyorMu(cfg)) return false;
  return mikroJumpPencereBilgisi(cfg.processName).pencereVar;
}

/**
 * Yükleme ekranı geçip giriş formu gelene kadar bekle.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
export async function mikroJumpGirisEkraniBekle(cfg) {
  console.log(
    `[mikro-jump-ac] yükleme ekranı bitiyor / giriş formu bekleniyor (en fazla ${cfg.girisEkranTimeoutSn} sn)…`,
  );
  const deadline = Date.now() + cfg.girisEkranTimeoutSn * 1000;
  let sonBaslik = "";
  let hazirSayaci = 0;
  while (Date.now() < deadline) {
    await bekle(450);
    const bilgi = mikroJumpPencereBilgisi(cfg.processName);
    sonBaslik = bilgi.baslik;
    if (mikroJumpAnaEkrandaMi(cfg)) {
      return {
        ok: true,
        zatenAnaEkran: true,
        baslik: sonBaslik,
      };
    }
    if (mikroJumpGirisEkraniHazirMi(cfg)) {
      hazirSayaci += 1;
      if (hazirSayaci >= 2) {
        const etiket = sonBaslik
          ? `«${sonBaslik.slice(0, 80)}»`
          : "(pencere var, başlık boş — giriş formu)";
        console.log(`[mikro-jump-ac] giriş ekranı hazır: ${etiket}`);
        return { ok: true, zatenAnaEkran: false, baslik: sonBaslik };
      }
    } else {
      hazirSayaci = 0;
    }
    const durumMetni = sonBaslik
      ? `«${sonBaslik.slice(0, 50)}»`
      : bilgi.pencereVar
        ? "(pencere var, başlık henüz yok)"
        : "(pencere bekleniyor)";
    process.stdout.write(`\r[mikro-jump-ac] bekleniyor… ${durumMetni}`);
  }
  console.log("");
  return { ok: false, baslik: sonBaslik };
}

/**
 * @param {string} processName
 * @returns {boolean}
 */
export function mikroJumpCalisiyorMu(processName) {
  const ad = String(processName || "MikroJump").replace(/\.exe$/i, "");
  const adEsc = ad.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      `$p = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue; if ($p) { '1' } else { '0' }`,
    );
    if (cikti === "1") return true;
  } catch {
    /* tasklist yedek */
  }
  try {
    const cikti = execSync(`tasklist /FI "IMAGENAME eq ${ad}.exe" /NH`, {
      encoding: "utf8",
      windowsHide: true,
    });
    return cikti.toLowerCase().includes(`${ad.toLowerCase()}.exe`);
  } catch {
    return false;
  }
}

/**
 * @param {string} processName
 * @returns {"OK"|"NO_PROCESS"|"NO_WINDOW"}
 */
export function mikroJumpPencereyiOneGetir(processName) {
  const ad = String(processName || "MikroJump").replace(/\.exe$/i, "");
  const adEsc = ad.replace(/'/g, "''");
  const ps = [
    PS_WIN_FOCUS_TYPE,
    `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
    "if (-not $procs) { Write-Output 'NO_PROCESS'; exit }",
    "$hedef = $procs | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1",
    "if (-not $hedef) { Write-Output 'NO_WINDOW'; exit }",
    "[IvmeWinFocus]::Odakla($hedef.MainWindowHandle)",
    "Write-Output 'OK'",
  ].join("; ");
  try {
    return /** @type {"OK"|"NO_PROCESS"|"NO_WINDOW"} */ (
      powershellCalistir(ps)
    );
  } catch {
    return "NO_WINDOW";
  }
}

/**
 * Jump penceresine odaklanıp tuş gönder (Windows.Forms SendWait).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} keys SendKeys dizisi (ör. "SRV{ENTER}")
 * @returns {"OK"|"NO_WINDOW"|"FOCUS_FAIL"}
 */
function mikroJumpOdaklaVeTusGonder(cfg, keys) {
  const adEsc = cfg.processName.replace(/'/g, "''");
  const keysEsc = keys.replace(/'/g, "''");
  try {
    return /** @type {"OK"|"NO_WINDOW"|"FOCUS_FAIL"} */ (
      powershellCalistir(
        [
          PS_WIN_FOCUS_TYPE,
          "Add-Type -AssemblyName System.Windows.Forms",
          `$p = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1`,
          "if (-not $p) { Write-Output 'NO_WINDOW'; exit }",
          "[IvmeWinFocus]::Odakla($p.MainWindowHandle)",
          "$ws = New-Object -ComObject WScript.Shell",
          "[void]$ws.SendKeys('%')",
          "Start-Sleep -Milliseconds 120",
          "if ($p.MainWindowTitle) { [void]$ws.AppActivate($p.MainWindowTitle) }",
          "Start-Sleep -Milliseconds 800",
          `[System.Windows.Forms.SendKeys]::SendWait('${keysEsc}')`,
          "Write-Output 'OK'",
        ].join("; "),
      )
    );
  } catch {
    return "FOCUS_FAIL";
  }
}

/**
 * Supervisor çakışma uyarısı çıkmışsa dialogu odaklayıp Enter ile onayla.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {"ONAYLANDI"|"YOK"|"HATA"}
 */
function mikroJumpCakismaUyarisiniOnayla(cfg) {
  const adEsc = cfg.processName.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        PS_WIN_FOCUS_TYPE,
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        "Add-Type -AssemblyName System.Windows.Forms",
        `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
        "if (-not $procs) { Write-Output 'YOK'; exit }",
        "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[string]$pp.Id] = $true }",
        "$root = [System.Windows.Automation.AutomationElement]::RootElement",
        "$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)",
        "$hedef = $null",
        "for ($i = 0; $i -lt $wins.Count; $i++) {",
        "  $w = $wins.Item($i)",
        "  $winPid = [string]$w.Current.ProcessId",
        "  if (-not $pidSet.ContainsKey($winPid)) { continue }",
        "  $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
        "  $metin = ''",
        "  for ($j = 0; $j -lt $nodes.Count; $j++) { $n = $nodes.Item($j).Current.Name; if ($n) { $metin += ' ' + $n } }",
        "  $bl = $metin.ToLowerInvariant()",
        "  if ($bl.Contains('supervisor sistemde gözüküyor') -or ($bl.Contains('devam için') -and $bl.Contains('tamam') -and $bl.Contains('iptal'))) { $hedef = $w; break }",
        "}",
        "if (-not $hedef) { Write-Output 'YOK'; exit }",
        "$h = [IntPtr]::Zero",
        "try { $h = [IntPtr]([int64]$hedef.Current.NativeWindowHandle) } catch { $h = [IntPtr]::Zero }",
        "if ($h -ne [IntPtr]::Zero) { [IvmeWinFocus]::Odakla($h) }",
        "Start-Sleep -Milliseconds 180",
        "[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')",
        "Write-Output 'ONAYLANDI'",
      ].join("; "),
    );
    if (cikti === "ONAYLANDI" || cikti === "YOK") return cikti;
    return "HATA";
  } catch {
    return "HATA";
  }
}

/**
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
function baslatmaYoluBul(cfg) {
  if (cfg.lnk && existsSync(cfg.lnk)) return { yol: cfg.lnk, tur: "lnk" };
  if (cfg.exe && existsSync(cfg.exe)) return { yol: cfg.exe, tur: "exe" };
  throw new Error(
    `Mikro Jump bulunamadı. LNK: ${cfg.lnk} · EXE: ${cfg.exe}`,
  );
}

/** @param {string} yol */
function startProcessIleAc(yol) {
  const yolEsc = yol.replace(/'/g, "''");
  powershellCalistir(`Start-Process -FilePath '${yolEsc}'`);
}

/**
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {number} [beklemeSn]
 */
async function mikroJumpBaslatVeDogrula(cfg, beklemeSn = 8) {
  const ilk = baslatmaYoluBul(cfg);
  startProcessIleAc(ilk.yol);

  const adimMs = 500;
  const denemeSayisi = Math.ceil((beklemeSn * 1000) / adimMs);
  for (let i = 0; i < denemeSayisi; i++) {
    await bekle(adimMs);
    if (mikroJumpCalisiyorMu(cfg.processName)) {
      mikroJumpPencereyiOneGetir(cfg.processName);
      return true;
    }
  }

  if (ilk.tur === "lnk" && cfg.exe && existsSync(cfg.exe)) {
    console.warn(
      "[mikro-jump-ac] LNK sonrası süreç görülmedi; doğrudan EXE deneniyor…",
    );
    startProcessIleAc(cfg.exe);
    for (let i = 0; i < denemeSayisi; i++) {
      await bekle(adimMs);
      if (mikroJumpCalisiyorMu(cfg.processName)) {
        mikroJumpPencereyiOneGetir(cfg.processName);
        return true;
      }
    }
  }

  return false;
}

/**
 * SRV → Enter → şifre → Enter → IG25 → Enter×3 → ana ekran bekle.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
export async function mikroJumpGirisVeAnaEkranBekle(cfg) {
  if (!cfg.kullanici || !cfg.veritabani) {
    return {
      durum: "hata",
      mesaj:
        "MIKRO_JUMP_KULLANICI ve MIKRO_JUMP_VERITABANI .env içinde tanımlı olmalı.",
    };
  }
  if (!cfg.sifre) {
    return {
      durum: "hata",
      mesaj: "MIKRO_JUMP_SIFRE .env içinde tanımlı olmalı.",
    };
  }
  if (!cfg.anaEkranIpuclari.length) {
    return {
      durum: "hata",
      mesaj: "MIKRO_JUMP_ANA_EKRAN_IPUCU .env içinde tanımlı olmalı.",
    };
  }

  const pencere = mikroJumpPencereyiOneGetir(cfg.processName);
  if (pencere === "NO_PROCESS") {
    return { durum: "hata", mesaj: "Mikro Jump çalışmıyor; önce uygulamayı açın." };
  }
  if (pencere === "NO_WINDOW") {
    return {
      durum: "hata",
      mesaj: "Jump süreci var ama pencere bulunamadı; giriş tuşları gönderilemedi.",
    };
  }

  if (mikroJumpAnaEkrandaMi(cfg)) {
    return {
      durum: "zaten_giris",
      mesaj: `Ana ekran zaten açık: «${mikroJumpAnaPencereBasligi(cfg.processName).slice(0, 80)}»`,
      baslik: mikroJumpAnaPencereBasligi(cfg.processName),
    };
  }

  const girisBek = await mikroJumpGirisEkraniBekle(cfg);
  if (girisBek.zatenAnaEkran) {
    return {
      durum: "zaten_giris",
      mesaj: `Ana ekran zaten açık: «${(girisBek.baslik || "").slice(0, 80)}»`,
      baslik: girisBek.baslik,
    };
  }
  if (!girisBek.ok) {
    return {
      durum: "hata",
      mesaj:
        `Giriş ekranı ${cfg.girisEkranTimeoutSn} sn içinde gelmedi ` +
        `(yükleme ekranı takılı olabilir). Son başlık: «${girisBek.baslik || "—"}»`,
      baslik: girisBek.baslik,
    };
  }

  const odak = mikroJumpPencereyiOneGetir(cfg.processName);
  if (odak !== "OK") {
    return {
      durum: "hata",
      mesaj: "Giriş öncesi Jump penceresine odaklanılamadı.",
    };
  }
  console.log(
    `[mikro-jump-ac] giriş formu hazır; ${cfg.girisHazirBeklemeMs} ms bekleniyor…`,
  );
  await bekle(cfg.girisHazirBeklemeMs);

  console.log("[mikro-jump-ac] kullanıcı adı gönderiliyor…");
  const kullaniciSonuc = mikroJumpOdaklaVeTusGonder(
    cfg,
    `${sendKeysMetinGuvenli(cfg.kullanici)}{ENTER}`,
  );
  console.log("  tuş sonucu:", kullaniciSonuc);
  if (kullaniciSonuc !== "OK") {
    return {
      durum: "hata",
      mesaj: `Kullanıcı adı gönderilemedi (${kullaniciSonuc}). Jump penceresi önde olmalı.`,
    };
  }
  await bekle(cfg.adimArasiMs);

  console.log("[mikro-jump-ac] şifre gönderiliyor…");
  const sifreSonuc = mikroJumpOdaklaVeTusGonder(
    cfg,
    `${sendKeysMetinGuvenli(cfg.sifre)}{ENTER}`,
  );
  console.log("  tuş sonucu:", sifreSonuc);
  if (sifreSonuc !== "OK") {
    return {
      durum: "hata",
      mesaj: `Şifre gönderilemedi (${sifreSonuc}).`,
    };
  }
  await bekle(cfg.adimArasiMs);

  console.log("[mikro-jump-ac] veritabanı gönderiliyor…");
  const vtSonuc = mikroJumpOdaklaVeTusGonder(
    cfg,
    `${sendKeysMetinGuvenli(cfg.veritabani)}{ENTER}{ENTER}{ENTER}`,
  );
  console.log("  tuş sonucu:", vtSonuc);
  if (vtSonuc !== "OK") {
    return {
      durum: "hata",
      mesaj: `Veritabanı adı gönderilemedi (${vtSonuc}).`,
    };
  }

  console.log(
    `[mikro-jump-ac] ana ekran bekleniyor (en fazla ${cfg.anaEkranTimeoutSn} sn)…`,
  );
  const deadline = Date.now() + cfg.anaEkranTimeoutSn * 1000;
  let sonUyariEnterMs = 0;
  while (Date.now() < deadline) {
    await bekle(500);
    const simdi = Date.now();
    if (simdi - sonUyariEnterMs > 900) {
      const uyariSonuc = mikroJumpCakismaUyarisiniOnayla(cfg);
      if (uyariSonuc === "ONAYLANDI") {
        sonUyariEnterMs = simdi;
        console.log("[mikro-jump-ac] Supervisor uyarısı onaylandı (Enter).");
      } else if (uyariSonuc === "HATA") {
        console.warn("[mikro-jump-ac] Supervisor uyarı kontrolü hata verdi.");
      }
    }
    if (mikroJumpAnaEkrandaMi(cfg)) {
      const baslik = mikroJumpAnaPencereBasligi(cfg.processName);
      return {
        durum: "giris_tamam",
        mesaj: `Ana ekran geldi: «${baslik.slice(0, 100)}»`,
        baslik,
      };
    }
  }

  const sonBaslik = mikroJumpAnaPencereBasligi(cfg.processName);
  return {
    durum: "zaman_asimi",
    mesaj:
      `Ana ekran ${cfg.anaEkranTimeoutSn} sn içinde doğrulanamadı. ` +
      `Son pencere başlığı: «${sonBaslik || "—"}». Giriş alanları farklı olabilir.`,
    baslik: sonBaslik,
  };
}

/**
 * @param {{ zorla?: boolean }} [secenekler]
 */
export async function mikroJumpAcDeneme(secenekler = {}) {
  const cfg = yapilandirmaOku();
  const calisiyor = mikroJumpCalisiyorMu(cfg.processName);

  if (calisiyor && !secenekler.zorla) {
    const pencere = mikroJumpPencereyiOneGetir(cfg.processName);
    if (pencere === "OK") {
      return {
        durum: "one_getirildi",
        mesaj: `${cfg.processName} zaten çalışıyordu; pencere öne getirildi.`,
        calisiyor: true,
        pencere,
      };
    }
    if (pencere === "NO_WINDOW") {
      return {
        durum: "zaten_acik",
        mesaj:
          `${cfg.processName} süreci çalışıyor ancak görünür pencere bulunamadı ` +
          "(simge durumunda/tray olabilir).",
        calisiyor: true,
        pencere,
      };
    }
    return {
      durum: "zaten_acik",
      mesaj: `${cfg.processName} zaten çalışıyor; yeni örnek başlatılmadı.`,
      calisiyor: true,
      pencere,
    };
  }

  if (calisiyor && secenekler.zorla) {
    mikroJumpPencereyiOneGetir(cfg.processName);
  }

  const dogrulandi = await mikroJumpBaslatVeDogrula(cfg);

  if (!dogrulandi) {
    return {
      durum: "hata",
      mesaj:
        `${cfg.processName} başlatılamadı veya süreç doğrulanamadı. ` +
        "Yol veya süreç adını (.env) kontrol edin.",
      calisiyor: false,
    };
  }

  const pencere = mikroJumpPencereyiOneGetir(cfg.processName);

  if (calisiyor && secenekler.zorla) {
    return {
      durum: "baslatildi",
      mesaj: `${cfg.processName}: --force ile ek start gönderildi.`,
      calisiyor: true,
      pencere,
    };
  }

  return {
    durum: "baslatildi",
    mesaj:
      pencere === "OK"
        ? `${cfg.processName} başlatıldı ve pencere öne getirildi.`
        : `${cfg.processName} başlatıldı (süreç doğrulandı).`,
    calisiyor: false,
    pencere,
  };
}

async function cli() {
  const zorla = process.argv.includes("--force");
  const girisYok = process.argv.includes("--giris-yok");
  const cfg = yapilandirmaOku();

  console.log("[mikro-jump-ac] deneme modu");
  console.log("  süreç adı:", cfg.processName);
  console.log("  lnk:", cfg.lnk, existsSync(cfg.lnk) ? "✓" : "✗");
  console.log("  exe:", cfg.exe, existsSync(cfg.exe) ? "✓" : "✗");
  console.log(
    "  şu an çalışıyor:",
    mikroJumpCalisiyorMu(cfg.processName) ? "evet" : "hayır",
  );
  console.log(
    "  ana ekran:",
    mikroJumpAnaEkrandaMi(cfg) ? "evet" : "hayır",
  );
  if (!girisYok) {
    console.log("  giriş kullanıcı:", cfg.kullanici || "—");
    console.log("  giriş veritabanı:", cfg.veritabani || "—");
    console.log("  şifre (.env):", cfg.sifre ? "(tanımlı)" : "(eksik!)");
  }

  try {
    const sonuc = await mikroJumpAcDeneme({ zorla });
    console.log(`[mikro-jump-ac] ${sonuc.durum}: ${sonuc.mesaj}`);
    if (sonuc.pencere) console.log("  pencere:", sonuc.pencere);

    if (sonuc.durum === "hata") {
      process.exit(1);
    }

    if (!girisYok) {
      const giris = await mikroJumpGirisVeAnaEkranBekle(cfg);
      console.log(`[mikro-jump-ac] giris: ${giris.durum} — ${giris.mesaj}`);
      if (giris.baslik) console.log("  başlık:", giris.baslik);
      if (giris.durum === "hata" || giris.durum === "zaman_asimi") {
        process.exit(1);
      }
    }

    process.exit(0);
  } catch (err) {
    console.error("[mikro-jump-ac] hata:", err?.message || err);
    process.exit(1);
  }
}

const buDosya = fileURLToPath(import.meta.url);
if (
  process.argv[1] &&
  process.argv[1].replace(/\\/g, "/") === buDosya.replace(/\\/g, "/")
) {
  void cli();
}
