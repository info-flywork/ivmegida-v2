/**
 * Deneme: Mikro Jump — aç / öne getir / giriş / ana ekran / 360025 Gelen faturalar e-Fatura.
 *
 * Kullanım:
 *   node scripts/mikro-jump-ac.mjs
 *   node scripts/mikro-jump-ac.mjs --giris-yok   (yalnızca aç/öne getir)
 *
 * Tek fatura (tam akış — aç, giriş, filtre):
 *   node scripts/mikro-jump-ac.mjs --gib-ilk "02.01.2026" --gib-son "23.06.2026" --fatura-no "M012026000018130"
 *
 * Mikro zaten açıksa aç adımını atla:
 *   node scripts/mikro-jump-ac.mjs --atla-ac --gib-ilk "02.01.2026" --gib-son "23.06.2026" --fatura-no "M012026000018130"
 *
 * Yalnızca filtre (hedef ekranda olmalı veya ana ekrandan space+360025 ile açılır):
 *   node scripts/mikro-jump-ac.mjs --sadece-filtre --gib-ilk "02.01.2026" --gib-son "23.06.2026" --fatura-no "M012026000018130"
 *
 * Çoklu fatura toplu bağlama denemesi (ESC + yeniden aç döngüsü dahil):
 *   node scripts/mikro-jump-ac.mjs --toplu-deneme --gib-ilk "02.01.2026" --gib-son "23.06.2026" --faturalar "M01...,M02..."
 *
 * Mock (Mikro olmadan adım logları — akış sırasını doğrulamak için):
 *   node scripts/mikro-jump-ac.mjs --mock --sadece-filtre --gib-ilk "02.01.2026" --gib-son "23.06.2026" --fatura-no "M012026000018130"
 *   node scripts/mikro-jump-ac.mjs --mock --toplu-deneme --gib-ilk "02.01.2026" --gib-son "23.06.2026" --faturalar "M01...,M02..."
 *
 * .env (zorunlu — giriş bilgileri):
 *   MIKRO_JUMP_KULLANICI=SRV
 *   MIKRO_JUMP_SIFRE=...
 *   MIKRO_JUMP_VERITABANI=IG25
 *   MIKRO_JUMP_ANA_EKRAN_IPUCU=Kurumsal kaynak planlaması,İVME GIDA
 *   MIKRO_JUMP_GIRIS_EKRAN_TIMEOUT_SN=120
 */

import { execSync, spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import dotenv from "dotenv";

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, "..", ".env") });

/** Haberler popup debug log (stdio ignore olduğu için dosyaya da yazılır). */
const HABERLER_LOG_DOSYA = join(__dirname, "..", "tmp", "mikro-jump", "haberler-debug.log");

const VARSAYILAN = {
  processName: "MikroJump",
  lnk: String.raw`C:\ProgramData\Microsoft\Windows\Start Menu\Programs\MikroJump v17xx Programları\mikroJump v17.lnk`,
  exe: String.raw`C:\Program Files\Mikro\v17xx\MikroJump.EXE`,
  anaEkranIpuclari: [
    "Kurumsal kaynak planlaması",
    "MikroJump Kurumsal kaynak planlaması",
    "İVME GIDA",
  ],
  hedefProgramKodu: "360025",
  hedefEkranIpuclari: [
    "Gelen faturalar e-Fatura",
    "Gelen faturalar e-fatura",
    "Gelen faturalar",
    "360025",
    "e-Fatura",
  ],
  adimArasiMs: 700,
  girisHazirBeklemeMs: 1500,
  anaEkranTimeoutSn: 90,
  girisEkranTimeoutSn: 120,
  hedefEkranTimeoutSn: 45,
  hedefEkranOnceBeklemeMs: 3000,
  evrakSonrasiBeklemeMs: 1200,
  hedefEkranSifirlamaTimeoutSn: 25,
  faturaListedeBeklemeSn: 10,
  filtreSinyalBeklemeSn: 600,
  filtreSonrasiKapatBeklemeMs: 5000,
};

/** PowerShell: pencere odaklama (SetForegroundWindow + AttachThreadInput). */
const PS_WIN_FOCUS_TYPE =
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class IvmeWinFocus { [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); [DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr hWnd); [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr ProcessId); [DllImport(\"kernel32.dll\")] public static extern uint GetCurrentThreadId(); [DllImport(\"user32.dll\")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach); public const int SW_RESTORE = 9; public const int SW_SHOW = 5; public const int SW_MAXIMIZE = 3; public static void Odakla(IntPtr h) { var fg = GetForegroundWindow(); var fgT = GetWindowThreadProcessId(fg, IntPtr.Zero); var cur = GetCurrentThreadId(); var tgt = GetWindowThreadProcessId(h, IntPtr.Zero); AttachThreadInput(cur, fgT, true); AttachThreadInput(cur, tgt, true); if (IsIconic(h)) { ShowWindow(h, SW_RESTORE); } else { ShowWindow(h, SW_SHOW); } SetForegroundWindow(h); AttachThreadInput(cur, tgt, false); AttachThreadInput(cur, fgT, false); } public static void TamEkranYap(IntPtr h) { Odakla(h); ShowWindow(h, SW_MAXIMIZE); SetForegroundWindow(h); } }'";

/** Aynı PS oturumunda IvmeWinFocus yalnızca bir kez yüklenir (Add-Type çakışması önlenir). */
const PS_WIN_FOCUS_ENSURE = `if (-not ('IvmeWinFocus' -as [type])) { ${PS_WIN_FOCUS_TYPE} }`;

/** Win32 keybd_event ile Alt+E / Alt+B / Sağ Ok / Enter (SendKeys çakışmalarını azaltır). */
const PS_KEYS_ALT_E_TYPE =
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class IvmeKeys { [DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); public const uint KEYUP = 0x0002; private static void AltTus(byte vk) { keybd_event(0x12, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(50); keybd_event(vk, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(50); keybd_event(vk, 0, KEYUP, UIntPtr.Zero); keybd_event(0x12, 0, KEYUP, UIntPtr.Zero); } public static void AltE() { AltTus(0x45); } public static void AltB() { AltTus(0x42); } public static void AltF4() { AltTus(0x73); } public static void SagOk() { keybd_event(0x27, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(45); keybd_event(0x27, 0, KEYUP, UIntPtr.Zero); } public static void EnterTus() { keybd_event(0x0D, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(45); keybd_event(0x0D, 0, KEYUP, UIntPtr.Zero); } public static void EscTus() { keybd_event(0x1B, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(45); keybd_event(0x1B, 0, KEYUP, UIntPtr.Zero); } public static void RakamTus(char ch) { byte vk = (byte)ch; keybd_event(vk, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(40); keybd_event(vk, 0, KEYUP, UIntPtr.Zero); } }'";

const PS_KEYS_ALT_E_ENSURE = `if (-not ('IvmeKeys' -as [type])) { ${PS_KEYS_ALT_E_TYPE} }`;

/** Caps Lock tuşu (VK_CAPITAL) — durumu tersine çevirir. */
const PS_CAPS_TYPE =
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class IvmeCaps { [DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); public static void Cevir() { keybd_event(0x14, 0x45, 0x1, UIntPtr.Zero); keybd_event(0x14, 0x45, 0x1 | 0x2, UIntPtr.Zero); } }'";

const PS_CAPS_ENSURE = `if (-not ('IvmeCaps' -as [type])) { ${PS_CAPS_TYPE} }`;

/**
 * SendKeys, Caps Lock açıkken harflerin büyük/küçüğünü ters yazar (M012… → m012…, SRV → srv);
 * Mikro’da fatura no / giriş eşleşmez. Harf içeren SendWait öncesi Caps Lock kapatılır,
 * sonra kullanıcının eski durumuna geri döndürülür. Harf yoksa (TAB, ENTER, rakam) dokunulmaz.
 * @param {string} keysEsc PowerShell tek tırnak için kaçışlı SendKeys dizisi
 * @returns {string[]}
 */
function psSendWaitCapsKorumali(keysEsc) {
  const harfVar = /\p{L}/u.test(String(keysEsc).replace(/\{[^}]*\}/g, ""));
  if (!harfVar) {
    return [`[System.Windows.Forms.SendKeys]::SendWait('${keysEsc}')`];
  }
  return [
    PS_CAPS_ENSURE,
    "$ivmeCapsAcikti = [System.Windows.Forms.Control]::IsKeyLocked([System.Windows.Forms.Keys]::CapsLock)",
    "if ($ivmeCapsAcikti) { [IvmeCaps]::Cevir(); Start-Sleep -Milliseconds 80 }",
    `try { [System.Windows.Forms.SendKeys]::SendWait('${keysEsc}') } finally { if ($ivmeCapsAcikti) { Start-Sleep -Milliseconds 80; [IvmeCaps]::Cevir() } }`,
  ];
}

/** Pencere iç alanının ortasına sol tık. */
const PS_MOUSE_SOL_TIK_TYPE =
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class IvmeMouse { [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; } [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; } [DllImport(\"user32.dll\")] public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect); [DllImport(\"user32.dll\")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint); [DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int X, int Y); [DllImport(\"user32.dll\")] public static extern void mouse_event(int dwFlags, int dx, int dy, int dwData, int dwExtraInfo); public const int LEFTDOWN = 0x0002; public const int LEFTUP = 0x0004; public static void SolTik(int x, int y) { SetCursorPos(x, y); System.Threading.Thread.Sleep(100); mouse_event(LEFTDOWN, 0, 0, 0, 0); mouse_event(LEFTUP, 0, 0, 0, 0); } public static void CiftTik(int x, int y) { SetCursorPos(x, y); System.Threading.Thread.Sleep(120); mouse_event(LEFTDOWN, 0, 0, 0, 0); mouse_event(LEFTUP, 0, 0, 0, 0); System.Threading.Thread.Sleep(180); mouse_event(LEFTDOWN, 0, 0, 0, 0); mouse_event(LEFTUP, 0, 0, 0, 0); } public static void SecVeCiftTik(int x, int y) { SetCursorPos(x, y); System.Threading.Thread.Sleep(120); mouse_event(LEFTDOWN, 0, 0, 0, 0); mouse_event(LEFTUP, 0, 0, 0, 0); System.Threading.Thread.Sleep(200); mouse_event(LEFTDOWN, 0, 0, 0, 0); mouse_event(LEFTUP, 0, 0, 0, 0); System.Threading.Thread.Sleep(180); mouse_event(LEFTDOWN, 0, 0, 0, 0); mouse_event(LEFTUP, 0, 0, 0, 0); } public static void ClientOrtasinaTikla(IntPtr h) { RECT r; GetClientRect(h, out r); var pt = new POINT { X = (r.Left + r.Right) / 2, Y = (r.Top + r.Bottom) / 2 }; ClientToScreen(h, ref pt); SolTik(pt.X, pt.Y); } public static void EkrandaSolTik(int x, int y) { SolTik(x, y); } public static void EkrandaCiftTik(int x, int y) { CiftTik(x, y); } public static void EkrandaSecVeCiftTik(int x, int y) { SecVeCiftTik(x, y); } }'";

const PS_MOUSE_SOL_TIK_ENSURE = `if (-not ('IvmeMouse' -as [type])) { ${PS_MOUSE_SOL_TIK_TYPE} }`;

/** Win32 EnumWindows — başlığında «haberler» geçen görünür pencere (popup HWND). */
const PS_ENUM_HABER_TYPE =
  "Add-Type -TypeDefinition 'using System; using System.Text; using System.Runtime.InteropServices; public class IvmeEnumHaber { public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam); [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; } [DllImport(\"user32.dll\")] public static extern bool EnumWindows(EnumProc cb, IntPtr lp); [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr hWnd); [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid); [DllImport(\"user32.dll\", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int n); [DllImport(\"user32.dll\")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r); public static IntPtr Bul(int[] pids) { IntPtr found = IntPtr.Zero; EnumWindows((h, l) => { if (!IsWindowVisible(h)) return true; uint pid; GetWindowThreadProcessId(h, out pid); bool ok=false; for (int i=0;i<pids.Length;i++) if (pids[i]==(int)pid){ok=true;break;} if (!ok) return true; var sb=new StringBuilder(512); GetWindowText(h,sb,512); var t=sb.ToString().ToLowerInvariant(); if (t.IndexOf(\"haberler\")>=0 || (t.IndexOf(\"mikro\")>=0 && t.IndexOf(\"haber\")>=0)) { found=h; return false; } return true; }, IntPtr.Zero); return found; } public static string Merkez(IntPtr h) { RECT r; if (!GetWindowRect(h, out r)) return \"\"; if ((r.Right-r.Left)<40 || (r.Bottom-r.Top)<40) return \"\"; return ((r.Left+r.Right)/2).ToString() + \",\" + ((r.Top+r.Bottom)/2).ToString(); } }'";

const PS_ENUM_HABER_ENSURE = `if (-not ('IvmeEnumHaber' -as [type])) { ${PS_ENUM_HABER_TYPE} }`;

/**
 * Haberler popup tanı: Win32 pencereler + Enum HWND + UIA eşleşmeler.
 * Tek satır JSON yazar: HABER_JSON|{...}
 */
const PS_HABER_TANI = [
  "Add-Type -AssemblyName UIAutomationClient",
  "Add-Type -AssemblyName UIAutomationTypes",
  "$yontem = 'yok'",
  "$hwndStr = '0'",
  "$baslik = ''",
  "$merkez = ''",
  "$uiaListe = New-Object System.Collections.Generic.List[string]",
  "$winListe = New-Object System.Collections.Generic.List[string]",
  "foreach ($pp in $procs) {",
  "  $t = [string]$pp.MainWindowTitle",
  "  $mh = [int64]$pp.MainWindowHandle",
  "  $winListe.Add(('pid=' + $pp.Id + ' hwnd=' + $mh + ' title=' + ($t -replace '[\\|\\r\\n]', ' ')))",
  "}",
  "$h = [IvmeEnumHaber]::Bul($pids)",
  "if ($h -ne [IntPtr]::Zero) {",
  "  $yontem = 'enum_hwnd'",
  "  $hwndStr = [string]([int64]$h)",
  "  $sb = New-Object System.Text.StringBuilder 512",
  "  [void][IvmeEnumHaber]::GetWindowText($h, $sb, 512)",
  "  $baslik = $sb.ToString()",
  "  $merkez = [IvmeEnumHaber]::Merkez($h)",
  "}",
  "$root = [System.Windows.Automation.AutomationElement]::RootElement",
  "$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)",
  "for ($i = 0; $i -lt $wins.Count; $i++) {",
  "  $w = $wins.Item($i)",
  "  if (-not $pidSet.ContainsKey([string]$w.Current.ProcessId)) { continue }",
  "  $bn = [string]$w.Current.Name",
  "  $bnL = $bn.ToLowerInvariant()",
  "  try { $wh = [int64]$w.Current.NativeWindowHandle } catch { $wh = 0 }",
  "  if ($bnL.Contains('haberler') -or ($bnL.Contains('mikro') -and $bnL.Contains('haber'))) {",
  "    $uiaListe.Add(('top name=' + ($bn -replace '[\\|\\r\\n]', ' ') + ' hwnd=' + $wh))",
  "    if ($yontem -eq 'yok' -and $wh -ne 0) { $yontem = 'uia_top_hwnd'; $hwndStr = [string]$wh; $baslik = $bn; $h = [IntPtr]$wh; $merkez = [IvmeEnumHaber]::Merkez($h) }",
  "  }",
  "  $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
  "  $ust = [Math]::Min($nodes.Count, 500)",
  "  for ($j = 0; $j -lt $ust; $j++) {",
  "    $nd = $nodes.Item($j)",
  "    $nm = [string]$nd.Current.Name",
  "    if (-not $nm) { continue }",
  "    $nmL = $nm.ToLowerInvariant()",
  "    $eslesen = $nmL.Contains('haberler') -or ($nmL.Contains('mikro') -and $nmL.Contains('haber')) -or $nmL.Contains('haberleri guncelle') -or $nmL.Contains('haberleri güncelle')",
  "    if (-not $eslesen) { continue }",
  "    try { $nh = [int64]$nd.Current.NativeWindowHandle } catch { $nh = 0 }",
  "    $rect = $nd.Current.BoundingRectangle",
  "    $rx = [int]$rect.X; $ry = [int]$rect.Y; $rw = [int]$rect.Width; $rh = [int]$rect.Height",
  "    $uiaListe.Add(('desc name=' + ($nm -replace '[\\|\\r\\n]', ' ') + ' hwnd=' + $nh + ' rect=' + $rx + ',' + $ry + ',' + $rw + 'x' + $rh))",
  "    $guncelle = $nmL.Contains('guncelle') -or $nmL.Contains('güncelle')",
  "    if ($yontem -eq 'yok' -and -not $guncelle) {",
  "      if ($nh -ne 0) { $yontem = 'uia_desc_hwnd'; $hwndStr = [string]$nh; $baslik = $nm; $h = [IntPtr]$nh; $merkez = [IvmeEnumHaber]::Merkez($h) }",
  "      elseif ($rw -gt 20 -and $rh -gt 20) { $yontem = 'uia_desc_rect'; $baslik = $nm; $merkez = ([int]($rx + $rw/2)).ToString() + ',' + ([int]($ry + $rh/2)).ToString() }",
  "    }",
  "  }",
  "}",
  "$varMi = if ($yontem -ne 'yok') { '1' } else { '0' }",
  "$procCsv = ($winListe -join ' || ')",
  "$uiaCsv = ($uiaListe -join ' || ')",
  "Write-Output ('HABER_JSON|var=' + $varMi + '|yontem=' + $yontem + '|hwnd=' + $hwndStr + '|baslik=' + ($baslik -replace '[\\|\\r\\n]', ' ') + '|merkez=' + $merkez + '|procSayisi=' + $procs.Count + '|pencereler=' + $procCsv + '|uia=' + $uiaCsv)",
].join("; ");

/** @param {string} msg */
function haberLog(msg) {
  const satir = `[mikro-jump-ac][haberler] ${msg}`;
  console.log(satir);
  try {
    mkdirSync(dirname(HABERLER_LOG_DOSYA), { recursive: true });
    appendFileSync(
      HABERLER_LOG_DOSYA,
      `${new Date().toISOString()} ${satir}\n`,
      "utf8",
    );
  } catch {
    /* log dosyası yazılamazsa sessiz geç */
  }
}

/**
 * PowerShell HABER_JSON satırını parse et.
 * @param {string} cikti
 */
function haberJsonParse(cikti) {
  const ham = String(cikti ?? "").trim();
  const satir =
    ham
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .reverse()
      .find((s) => s.startsWith("HABER_JSON|")) || "";
  /** @type {Record<string, string>} */
  const o = {
    var: "0",
    yontem: "yok",
    hwnd: "0",
    baslik: "",
    merkez: "",
    procSayisi: "0",
    pencereler: "",
    uia: "",
    ham,
  };
  if (!satir) return o;
  for (const parca of satir.slice("HABER_JSON|".length).split("|")) {
    const ix = parca.indexOf("=");
    if (ix < 0) continue;
    o[parca.slice(0, ix)] = parca.slice(ix + 1);
  }
  return o;
}

/**
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} [asama]
 */
function mikroJumpHaberlerPopupTani(cfg, asama = "") {
  const adEsc = cfg.processName.replace(/'/g, "''");
  const etiket = asama ? ` (${asama})` : "";
  try {
    const cikti = powershellCalistir(
      [
        PS_ENUM_HABER_ENSURE,
        `$procs = @(Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue)`,
        "if (-not $procs -or $procs.Count -lt 1) { Write-Output 'HABER_JSON|var=0|yontem=yok|hwnd=0|baslik=|merkez=|procSayisi=0|pencereler=(process yok)|uia='; exit }",
        "$pids = @($procs | ForEach-Object { [int]$_.Id })",
        "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[string]$pp.Id] = $true }",
        "$h = [IntPtr]::Zero",
        PS_HABER_TANI,
      ].join("; "),
    );
    const t = haberJsonParse(cikti);
    haberLog(`tanı${etiket}: var=${t.var} yöntem=${t.yontem} hwnd=${t.hwnd}`);
    haberLog(`  başlık: ${t.baslik || "(boş)"}`);
    haberLog(`  merkez: ${t.merkez || "(yok)"}`);
    haberLog(`  process sayısı: ${t.procSayisi}`);
    if (t.pencereler) {
      for (const w of t.pencereler.split(" || ").filter(Boolean)) {
        haberLog(`  pencere: ${w}`);
      }
    }
    if (t.uia) {
      for (const u of t.uia.split(" || ").filter(Boolean)) {
        haberLog(`  uia: ${u}`);
      }
    } else {
      haberLog("  uia: (eşleşme yok)");
    }
    return t;
  } catch (e) {
    haberLog(`tanı${etiket} HATA: ${e?.message || e}`);
    return {
      var: "0",
      yontem: "hata",
      hwnd: "0",
      baslik: "",
      merkez: "",
      procSayisi: "0",
      pencereler: "",
      uia: "",
      ham: String(e?.message || e),
    };
  }
}

/** En iyi Mikro penceresini seç (handle var, başlığı uzun olanı tercih et). */
const PS_EN_IYI_PENCERE =
  "$hedef = $procs | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Sort-Object { ([string]$_.MainWindowTitle).Length } -Descending | Select-Object -First 1";

let _mockAktif = false;

/** @type {string} */
let _mockPanoMetni = "";

/** @param {boolean} aktif */
export function mikroJumpMockModunuAyarla(aktif) {
  _mockAktif = !!aktif;
  if (!aktif) _mockPanoMetni = "";
}

/** @param {string} metin */
export function mikroJumpMockPanosuAyarla(metin) {
  _mockPanoMetni = String(metin ?? "");
}

/** @returns {boolean} */
export function mikroJumpMockAktifMi() {
  return _mockAktif;
}

/**
 * @param {string} etiket
 * @param {string} [detay]
 * @returns {boolean} mock aktifse true (gerçek tuş atlanır)
 */
function mikroJumpMockLogVeAtla(etiket, detay = "") {
  if (!_mockAktif) return false;
  const ek = detay ? `: ${detay}` : "";
  console.log(`[mikro-jump-ac][MOCK] ${etiket}${ek}`);
  return true;
}

/** @param {number} ms */
function bekle(ms) {
  const gercek = _mockAktif ? Math.min(ms, 80) : ms;
  return new Promise((resolve) => setTimeout(resolve, gercek));
}

/**
 * PowerShell çalıştır. Kısa betikler -Command ile; uzun betikler (Windows
 * komut satırı ~8191 karakter limitini aşanlar) geçici .ps1 dosyasına yazılıp
 * -File ile çalıştırılır ("The command line is too long." hatasını önler).
 * @param {string} ps
 * @returns {string}
 */
export function powershellCalistir(ps) {
  const komut = `powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps.replace(/"/g, '\\"')}"`;
  if (komut.length <= 7500) {
    return execSync(komut, { encoding: "utf8", windowsHide: true }).trim();
  }
  const dosya = join(
    tmpdir(),
    `mikro-jump-ps-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.ps1`,
  );
  try {
    writeFileSync(dosya, `\uFEFF${ps}`, "utf8");
    return execSync(
      `powershell -NoProfile -ExecutionPolicy Bypass -File "${dosya}"`,
      { encoding: "utf8", windowsHide: true, maxBuffer: 40 * 1024 * 1024 },
    ).trim();
  } finally {
    try {
      unlinkSync(dosya);
    } catch {}
  }
}

/**
 * @param {string[]} arr
 */
function psStringArrayLiteral(arr) {
  const vals = (Array.isArray(arr) ? arr : [])
    .map((s) => String(s ?? "").trim().toLocaleLowerCase("tr-TR"))
    .filter(Boolean)
    .map((s) => `'${s.replace(/'/g, "''")}'`);
  return vals.length ? `@(${vals.join(",")})` : "@()";
}

/** @returns {ReturnType<typeof yapilandirmaOku>} */
export function yapilandirmaOku() {
  const anaIpucuHam = String(process.env.MIKRO_JUMP_ANA_EKRAN_IPUCU ?? "").trim();
  const anaEkranIpuclari =
    anaIpucuHam.length > 0
      ? anaIpucuHam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [...VARSAYILAN.anaEkranIpuclari];
  const hedefEkranIpucuHam = String(
    process.env.MIKRO_JUMP_HEDEF_EKRAN_IPUCU ?? "",
  ).trim();
  const hedefEkranIpuclari =
    hedefEkranIpucuHam.length > 0
      ? hedefEkranIpucuHam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [...VARSAYILAN.hedefEkranIpuclari];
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
    hedefProgramKodu: (
      process.env.MIKRO_JUMP_HEDEF_PROGRAM_KODU || VARSAYILAN.hedefProgramKodu
    ).trim(),
    hedefEkranIpuclari,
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
    hedefEkranTimeoutSn:
      Number(process.env.MIKRO_JUMP_HEDEF_EKRAN_TIMEOUT_SN) ||
      VARSAYILAN.hedefEkranTimeoutSn,
    hedefEkranOnceBeklemeMs:
      Number(process.env.MIKRO_JUMP_HEDEF_EKRAN_ONCE_BEKLEME_MS) ||
      VARSAYILAN.hedefEkranOnceBeklemeMs,
    evrakSonrasiBeklemeMs:
      Number(process.env.MIKRO_JUMP_EVRAK_SONRASI_BEKLEME_MS) ||
      VARSAYILAN.evrakSonrasiBeklemeMs,
    hedefEkranSifirlamaTimeoutSn:
      Number(process.env.MIKRO_JUMP_HEDEF_SIFIRLAMA_TIMEOUT_SN) ||
      VARSAYILAN.hedefEkranSifirlamaTimeoutSn,
    faturaListedeBeklemeSn:
      Number(process.env.MIKRO_JUMP_FATURA_LISTE_BEKLEME_SN) ||
      VARSAYILAN.faturaListedeBeklemeSn,
    filtreSinyalBeklemeSn:
      Number(process.env.MIKRO_JUMP_FILTRE_SINYAL_BEKLEME_SN) ||
      VARSAYILAN.filtreSinyalBeklemeSn,
    filtreSonrasiKapatBeklemeMs:
      Number(process.env.MIKRO_JUMP_FILTRE_SONRASI_KAPAT_BEKLEME_MS) ||
      VARSAYILAN.filtreSonrasiKapatBeklemeMs,
  };
}

/** @param {string} gorevId */
function mikroJumpFiltreSinyalDosyasi(gorevId) {
  return join(__dirname, "..", "tmp", "mikro-jump", `${gorevId}.json`);
}

/**
 * SendKeys için güvenli metin (SRV, IG25 vb.).
 * @param {string} metin
 */
export function mikroJumpSendKeysMetin(metin) {
  return String(metin).replace(/[+^%~()[\]{}*]/g, (c) => `{${c}}`);
}

/** @deprecated Dahili; dışarıdan mikroJumpSendKeysMetin kullanın. */
function sendKeysMetinGuvenli(metin) {
  return mikroJumpSendKeysMetin(metin);
}

/**
 * @param {string} name
 * @param {string} [fallback]
 */
function argVal(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")) {
    return String(process.argv[i + 1]).trim();
  }
  return fallback;
}

/** @param {string} name */
function argAllValues(name) {
  /** @type {string[]} */
  const vals = [];
  for (let i = 0; i < process.argv.length; i++) {
    if (
      process.argv[i] === `--${name}` &&
      process.argv[i + 1] &&
      !process.argv[i + 1].startsWith("--")
    ) {
      vals.push(String(process.argv[i + 1]).trim());
    }
  }
  return vals;
}

/**
 * Mikro’da fatura belge no harfleri büyük olmalı (örn. ES12026000002729).
 * @param {unknown} no
 * @returns {string}
 */
export function mikroJumpFaturaBelgeNoNormalize(no) {
  return String(no ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
}

/**
 * Fatura kabulünden gelen Jump görevi (CLI: --gib-ilk --gib-son --fatura-no).
 * @returns {{ gibIlkTarih: string, gibSonTarih: string, faturaBelgeNo: string } | null}
 */
export function mikroJumpGorevArgvOku() {
  const gibIlkTarih = argVal("gib-ilk");
  const gibSonTarih = argVal("gib-son");
  const faturaBelgeNo = mikroJumpFaturaBelgeNoNormalize(argVal("fatura-no"));
  if (!gibIlkTarih && !gibSonTarih && !faturaBelgeNo) return null;
  return { gibIlkTarih, gibSonTarih, faturaBelgeNo };
}

/** @returns {boolean} */
export function mikroJumpParalelModMu() {
  return process.argv.includes("--paralel");
}

/** @returns {boolean} */
export function mikroJumpTopluBaglamaModMu() {
  return (
    process.argv.includes("--toplu-baglama") ||
    process.argv.includes("--toplu-deneme")
  );
}

/** @returns {boolean} */
export function mikroJumpTopluDenemeModMu() {
  return process.argv.includes("--toplu-deneme");
}

/** @returns {boolean} */
export function mikroJumpSadeceFiltreModMu() {
  return process.argv.includes("--sadece-filtre");
}

/**
 * CLI toplu deneme listesi (--faturalar "A,B" veya birden fazla --fatura-no).
 * @returns {Array<{ gibIlkTarih: string, gibSonTarih: string, faturaBelgeNo: string }> | null}
 */
export function mikroJumpTopluDenemeListeOku() {
  const gibIlkTarih = argVal("gib-ilk");
  const gibSonTarih = argVal("gib-son");
  const listHam = argVal("faturalar");
  const nos = argAllValues("fatura-no");
  const belgeler = listHam
    ? listHam
        .split(/[,;]/)
        .map((s) => s.trim())
        .filter(Boolean)
    : nos.filter(Boolean);
  if (!gibIlkTarih || !gibSonTarih || !belgeler.length) return null;
  return belgeler.map((faturaBelgeNo) => ({
    gibIlkTarih,
    gibSonTarih,
    faturaBelgeNo: mikroJumpFaturaBelgeNoNormalize(faturaBelgeNo),
  }));
}

/** @returns {string} */
export function mikroJumpGorevIdArgvOku() {
  return argVal("gorev-id");
}

/** @param {string} gorevId */
function mikroJumpTopluBaglamaDosyasi(gorevId) {
  return join(__dirname, "..", "tmp", "mikro-jump", `toplu-${gorevId}.json`);
}

/**
 * @param {string} gorevId
 * @returns {Array<{ gibIlkTarih: string, gibSonTarih: string, faturaBelgeNo: string }>}
 */
function mikroJumpTopluBaglamaListeOku(gorevId) {
  const id = String(gorevId ?? "").trim();
  if (!id) return [];
  const dosya = mikroJumpTopluBaglamaDosyasi(id);
  if (!existsSync(dosya)) return [];
  try {
    const ham = readFileSync(dosya, "utf8");
    const veri = JSON.parse(ham);
    try {
      unlinkSync(dosya);
    } catch {
      /* */
    }
    const liste = Array.isArray(veri?.faturalar) ? veri.faturalar : [];
    return liste
      .map((f) => ({
        gibIlkTarih: String(f?.gibIlkTarih ?? "").trim(),
        gibSonTarih: String(f?.gibSonTarih ?? "").trim(),
        faturaBelgeNo: mikroJumpFaturaBelgeNoNormalize(f?.faturaBelgeNo),
      }))
      .filter((f) => f.gibIlkTarih && f.gibSonTarih && f.faturaBelgeNo);
  } catch {
    return [];
  }
}

/**
 * Fatura kabulü tamamlanınca sunucunun yazdığı sinyali bekle.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} gorevId
 */
async function mikroJumpFiltreSinyaliBekle(cfg, gorevId) {
  const id = String(gorevId ?? "").trim();
  if (!id) {
    return { ok: false, hata: "gorev_id_bos" };
  }
  const dosya = mikroJumpFiltreSinyalDosyasi(id);
  const maxSn = cfg.filtreSinyalBeklemeSn;
  const deadline = Date.now() + maxSn * 1000;
  while (Date.now() < deadline) {
    if (existsSync(dosya)) {
      try {
        const ham = readFileSync(dosya, "utf8");
        const veri = JSON.parse(ham);
        try {
          unlinkSync(dosya);
        } catch {
          /* */
        }
        if (veri?.iptal) {
          return { ok: false, iptal: true };
        }
        const gorev = {
          gibIlkTarih: String(veri?.gibIlkTarih ?? "").trim(),
          gibSonTarih: String(veri?.gibSonTarih ?? "").trim(),
          faturaBelgeNo: mikroJumpFaturaBelgeNoNormalize(veri?.faturaBelgeNo),
        };
        if (!gorev.gibIlkTarih || !gorev.gibSonTarih || !gorev.faturaBelgeNo) {
          return { ok: false, hata: "sinyal_eksik" };
        }
        return { ok: true, gorev };
      } catch {
        return { ok: false, hata: "sinyal_okunamadi" };
      }
    }
    await bekle(450);
  }
  return { ok: false, zamanAsimi: true };
}

/**
 * Mikro Gelen faturalar tarih tuş dizisi: DDMM + (yıl − 1800).
 * Örn. 02.01.2026 → 0201226, 23.06.2026 → 2306226
 * @param {string} tarihHam dd.MM.yyyy veya yyyy-MM-dd
 */
export function mikroJumpTarihTusDizisi(tarihHam) {
  const s = String(tarihHam ?? "").trim();
  if (!s) return "";
  let gun = 0;
  let ay = 0;
  let yil = 0;
  const tr = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (tr) {
    gun = Number(tr[1]);
    ay = Number(tr[2]);
    yil = Number(tr[3]);
  } else {
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (iso) {
      yil = Number(iso[1]);
      ay = Number(iso[2]);
      gun = Number(iso[3]);
    }
  }
  if (!gun || !ay || !yil || yil < 1800) return "";
  const yyy = String(yil - 1800);
  return `${String(gun).padStart(2, "0")}${String(ay).padStart(2, "0")}${yyy}`;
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
      `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue; $p = $procs | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Sort-Object { ([string]$_.MainWindowTitle).Length } -Descending | Select-Object -First 1; if ($p) { $p.MainWindowTitle + '|||PENCERE' } else { '|||YOK' }`,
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
 * Süreçte görünür tüm pencere başlıklarını döndür.
 * @param {string} processName
 * @returns {string[]}
 */
export function mikroJumpTumPencereBasliklari(processName) {
  const ad = String(processName || "MikroJump").replace(/\.exe$/i, "");
  const adEsc = ad.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
        "if (-not $procs) { '' ; exit }",
        "$arr = @()",
        "foreach ($p in $procs) { if ($p.MainWindowHandle -ne [IntPtr]::Zero -and $p.MainWindowTitle) { $arr += [string]$p.MainWindowTitle } }",
        "$arr -join '|||'",
      ].join("; "),
    );
    return String(cikti || "")
      .split("|||")
      .map((x) => x.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Mikro ana penceresindeki UI metnini (AutomationElement.Name) base64 olarak döndür.
 * @param {string} processName
 * @returns {string}
 */
function mikroJumpUiMetinAl(processName) {
  const ad = String(processName || "MikroJump").replace(/\.exe$/i, "");
  const adEsc = ad.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        `$p = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Sort-Object { ([string]$_.MainWindowTitle).Length } -Descending | Select-Object -First 1`,
        "if (-not $p) { Write-Output ''; exit }",
        "$root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)",
        "if (-not $root) { Write-Output ''; exit }",
        "$nodes = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
        "$metin = ''",
        "for ($i = 0; $i -lt $nodes.Count; $i++) { $n = $nodes.Item($i).Current.Name; if ($n) { $metin += ' ' + $n } }",
        "[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($metin))",
      ].join("; "),
    );
    if (!cikti) return "";
    return Buffer.from(cikti, "base64").toString("utf8");
  } catch {
    return "";
  }
}

/**
 * @param {string} metin
 * @param {string[]} ipuclar
 * @param {string} [programKodu]
 * @returns {string|null} eşleşen ipucu
 */
function mikroJumpMetinIpucuEslestir(metin, ipuclar, programKodu = "") {
  const bl = String(metin || "").toLocaleLowerCase("tr-TR");
  if (!bl) return null;
  for (const ip of ipuclar) {
    const aranan = String(ip).toLocaleLowerCase("tr-TR");
    if (aranan && bl.includes(aranan)) return ip;
  }
  const kod = String(programKodu).toLocaleLowerCase("tr-TR");
  if (
    kod &&
    bl.includes(kod) &&
    (bl.includes("evrak no") ||
      bl.includes("alış faturası") ||
      bl.includes("alis faturasi") ||
      bl.includes("gelen faturalar") ||
      bl.includes("e-fatura"))
  ) {
    return programKodu;
  }
  return null;
}

/**
 * Başlık boş kalsa bile ana ekran içeriği (menü/toolbar yazıları) var mı?
 * @param {string} processName
 * @returns {boolean}
 */
export function mikroJumpAnaEkranIcerikIpuclariVarMi(processName) {
  const metin = mikroJumpUiMetinAl(processName);
  const bl = metin.toLocaleLowerCase("tr-TR");
  return (
    bl.includes("güncel durum") ||
    bl.includes("guncel durum") ||
    bl.includes("hızlı erişim") ||
    bl.includes("hizli erisim")
  );
}

/**
 * Hedef ekran UI içeriği (sekme/form metinleri) görünür mü?
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {string|null} eşleşen ipucu
 */
export function mikroJumpHedefEkranIcerikEslesmesi(cfg) {
  const metin = mikroJumpUiMetinAl(cfg.processName);
  return mikroJumpMetinIpucuEslestir(
    metin,
    cfg.hedefEkranIpuclari,
    cfg.hedefProgramKodu,
  );
}

/**
 * Hedef ekran geldikten sonra doğrudan Alt+E ile yeni evrak aç.
 * (062205 Alış Faturası akışı — şimdilik kullanılmıyor.)
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
export async function mikroJumpEvrakNoYeniEvrakGerekirse(cfg) {
  await bekle(cfg.evrakSonrasiBeklemeMs);
  console.log("[mikro-jump-ac] hedef ekran aktifken doğrudan Alt+E gönderiliyor…");
  const tusSonuc = mikroJumpOdaklaVeAltEGonder(cfg);
  console.log("  Alt+E sonucu:", tusSonuc);
  if (tusSonuc !== "OK") {
    return {
      evrakIslem: "hata",
      mesaj: `Yeni evrak (Alt+E) gönderilemedi (${tusSonuc}).`,
    };
  }

  const altESonrasiBeklemeMs = 500 + Math.floor(Math.random() * 501);
  console.log(
    `[mikro-jump-ac] Alt+E sonrası ${altESonrasiBeklemeMs} ms bekleniyor…`,
  );
  await bekle(altESonrasiBeklemeMs);
  const sagOkSonuc = mikroJumpSagOkGonder();
  console.log("  Sağ ok sonucu:", sagOkSonuc);
  if (sagOkSonuc !== "OK") {
    return {
      evrakIslem: "hata",
      mesaj: `Sağ ok gönderilemedi (${sagOkSonuc}).`,
    };
  }

  await bekle(180);
  const enterSonuc = mikroJumpEnterGonder();
  console.log("  Enter sonucu:", enterSonuc);
  if (enterSonuc !== "OK") {
    return {
      evrakIslem: "hata",
      mesaj: `Enter gönderilemedi (${enterSonuc}).`,
    };
  }

  console.log(
    `[mikro-jump-ac] yeni evrak ekranı bekleniyor (en fazla ${cfg.hedefEkranSifirlamaTimeoutSn} sn)…`,
  );
  const beklemeDeadline = Date.now() + cfg.hedefEkranSifirlamaTimeoutSn * 1000;
  while (Date.now() < beklemeDeadline) {
    await bekle(350);
    if (mikroJumpHedefEkrandaMi(cfg)) {
      const eslesme = mikroJumpHedefEkranIcerikEslesmesi(cfg);
      const ozet = eslesme || cfg.hedefProgramKodu;
      console.log(`[mikro-jump-ac] yeni evrak ekranı hazır (UI: ${ozet})`);
      await bekle(cfg.adimArasiMs);
      return {
        evrakIslem: "yeni_evrak",
        evrakMesaj: `Yeni evrak ekranı hazır (UI: ${ozet})`,
      };
    }
  }

  return {
    evrakIslem: "hata",
    mesaj:
      `Alt+E + Sağ ok + Enter sonrası Alış Faturası ekranı ` +
      `${cfg.hedefEkranSifirlamaTimeoutSn} sn içinde doğrulanamadı.`,
  };
}

/**
 * Gelen faturalar hedef penceresini UI ipuçlarıyla seç (PowerShell adımları).
 * @param {string} adEsc
 * @param {string} ipuclarPs
 * @returns {string[]}
 */
function psHedefPencereSecimAdimlari(adEsc, ipuclarPs) {
  return [
    `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
    "if (-not $procs) { Write-Output 'NO_WINDOW'; exit }",
    `$ipuclar = ${ipuclarPs}`,
    "$hedef = $null",
    "if ($ipuclar.Count -gt 0) {",
    "  Add-Type -AssemblyName UIAutomationClient",
    "  foreach ($cand in ($procs | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })) {",
    "    $ae = [System.Windows.Automation.AutomationElement]::FromHandle($cand.MainWindowHandle)",
    "    if (-not $ae) { continue }",
    "    $nodes = $ae.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
    "    $metin = ''",
    "    for ($i = 0; $i -lt $nodes.Count; $i++) { $n = $nodes.Item($i).Current.Name; if ($n) { $metin += ' ' + $n } }",
    "    $bl = $metin.ToLowerInvariant()",
    "    $es = $false; foreach ($ip in $ipuclar) { if ($bl.Contains($ip)) { $es = $true; break } }",
    "    if ($es) { $hedef = $cand; break }",
    "  }",
    "}",
    `if (-not $hedef) { ${PS_EN_IYI_PENCERE} }`,
    "if (-not $hedef) { Write-Output 'NO_WINDOW'; exit }",
    "$p = $hedef",
  ];
}

/**
 * Hedef ekran penceresinin UI metnini döndür.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {string}
 */
function mikroJumpHedefUiMetinAl(cfg) {
  const adEsc = cfg.processName.replace(/'/g, "''");
  const ipuclarPs = psStringArrayLiteral(cfg.hedefEkranIpuclari);
  try {
    const cikti = powershellCalistir(
      [
        "$ErrorActionPreference = 'Stop'",
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        ...psHedefPencereSecimAdimlari(adEsc, ipuclarPs),
        "$root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)",
        "if (-not $root) { Write-Output ''; exit }",
        "$nodes = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
        "$metin = ''",
        "for ($i = 0; $i -lt $nodes.Count; $i++) { $n = $nodes.Item($i).Current.Name; if ($n) { $metin += ' ' + $n } }",
        "[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($metin))",
      ].join("; "),
    );
    if (!cikti || cikti === "NO_WINDOW") return "";
    return Buffer.from(cikti, "base64").toString("utf8");
  } catch {
    return "";
  }
}

/**
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} faturaNo
 */
function mikroJumpFaturaListedeGorunurMu(cfg, faturaNo) {
  const no = mikroJumpFaturaBelgeNoNormalize(faturaNo);
  if (!no) return false;
  const metin = String(mikroJumpHedefUiMetinAl(cfg) || "").toUpperCase();
  return metin.includes(no);
}

/**
 * Fatura numarası listede görünene kadar bekle.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} faturaNo
 * @param {number} [maxSn]
 */
export async function mikroJumpFaturaListedeBekle(cfg, faturaNo, maxSn = 10) {
  if (mikroJumpMockLogVeAtla("fatura listede bekle", faturaNo)) {
    return { ok: true };
  }
  const deadline = Date.now() + maxSn * 1000;
  while (Date.now() < deadline) {
    if (mikroJumpFaturaListedeGorunurMu(cfg, faturaNo)) {
      return { ok: true };
    }
    await bekle(350);
  }
  return { ok: false };
}

/**
 * Hedef ekran penceresinin tam ortasına sol tık.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {"OK"|"NO_WINDOW"|"FOCUS_FAIL"}
 */
export function mikroJumpHedefPencereOrtasinaTikla(cfg) {
  if (mikroJumpMockLogVeAtla("hedef pencere ortasına tık")) return "OK";
  const adEsc = cfg.processName.replace(/'/g, "''");
  const ipuclarPs = psStringArrayLiteral(cfg.hedefEkranIpuclari);
  try {
    return /** @type {"OK"|"NO_WINDOW"|"FOCUS_FAIL"} */ (
      powershellCalistir(
        [
          "$ErrorActionPreference = 'Stop'",
          PS_WIN_FOCUS_ENSURE,
          PS_MOUSE_SOL_TIK_ENSURE,
          ...psHedefPencereSecimAdimlari(adEsc, ipuclarPs),
          "[IvmeWinFocus]::Odakla($p.MainWindowHandle)",
          "Start-Sleep -Milliseconds 120",
          "[IvmeMouse]::ClientOrtasinaTikla($p.MainWindowHandle)",
          "Write-Output 'OK'",
        ].join("; "),
      )
    );
  } catch {
    return "FOCUS_FAIL";
  }
}

/** Gelen İrsaliyeler (360231) pencere başlığı — sabit doğrulama metni. */
export const MIKRO_JUMP_GELEN_IRSALIYELER_BASLIK =
  "Gelen İrsaliyeler (360231)";

/**
 * @param {string} s
 */
function gelenIrsaliyeBaslikNorm(s) {
  return String(s ?? "")
    .trim()
    .toLocaleLowerCase("tr-TR")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ı/g, "i");
}

/**
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
function mikroJumpGelenIrsaliyelerUiEslesmesi(cfg) {
  const uiMetin =
    mikroJumpHedefUiMetinAl(cfg) || mikroJumpUiMetinAl(cfg.processName);
  const uiNorm = gelenIrsaliyeBaslikNorm(uiMetin);
  if (!uiNorm) return null;

  if (
    uiNorm.includes("gelen irsaliyeler") &&
    uiNorm.includes("360231")
  ) {
    return "gelen_irsaliyeler_360231";
  }
  if (
    uiNorm.includes("gib id") &&
    uiNorm.includes("irsaliyeye bagli")
  ) {
    return "grid_sutunlari";
  }
  if (uiNorm.includes("360231") && uiNorm.includes("gelen irsaliye")) {
    return "360231_icerik";
  }
  return null;
}

/**
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
export function mikroJumpGelenIrsaliyelerBasligiDogrula(cfg) {
  if (mikroJumpMockAktifMi()) {
    return { ok: true, baslik: MIKRO_JUMP_GELEN_IRSALIYELER_BASLIK };
  }
  const hedefNorm = gelenIrsaliyeBaslikNorm(MIKRO_JUMP_GELEN_IRSALIYELER_BASLIK);
  const basliklar = mikroJumpTumPencereBasliklari(cfg.processName);
  for (const b of basliklar) {
    const norm = gelenIrsaliyeBaslikNorm(b);
    if (norm === hedefNorm) {
      return { ok: true, baslik: b, kaynak: "pencere_basligi" };
    }
    if (norm.includes("gelen irsaliyeler") && norm.includes("360231")) {
      return { ok: true, baslik: b, kaynak: "pencere_basligi" };
    }
  }

  const uiEslesme = mikroJumpGelenIrsaliyelerUiEslesmesi(cfg);
  if (uiEslesme) {
    return {
      ok: true,
      baslik: MIKRO_JUMP_GELEN_IRSALIYELER_BASLIK,
      kaynak: uiEslesme,
    };
  }

  if (mikroJumpHedefEkrandaMi(cfg)) {
    const uiNorm = gelenIrsaliyeBaslikNorm(
      mikroJumpHedefUiMetinAl(cfg) || mikroJumpUiMetinAl(cfg.processName),
    );
    if (uiNorm.includes("360231")) {
      return {
        ok: true,
        baslik: MIKRO_JUMP_GELEN_IRSALIYELER_BASLIK,
        kaynak: "hedef_ekran_360231",
      };
    }
  }

  const ana = mikroJumpAnaPencereBasligi(cfg.processName) || "";
  const anaNorm = gelenIrsaliyeBaslikNorm(ana);
  if (anaNorm === hedefNorm) {
    return { ok: true, baslik: ana, kaynak: "ana_pencere_basligi" };
  }
  if (anaNorm.includes("gelen irsaliyeler") && anaNorm.includes("360231")) {
    return { ok: true, baslik: ana, kaynak: "ana_pencere_basligi" };
  }
  return {
    ok: false,
    baslik: ana || basliklar[0] || null,
    basliklar,
  };
}

/**
 * Mikro sürecine ait tüm pencerelerin UI metnini birleştir (modal diyaloglar dahil).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {string}
 */
export function mikroJumpMikroTumUiMetinAl(cfg) {
  const adEsc = cfg.processName.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
        "if (-not $procs) { Write-Output ''; exit }",
        "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[string]$pp.Id] = $true }",
        "$root = [System.Windows.Automation.AutomationElement]::RootElement",
        "$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)",
        "$metin = ''",
        "for ($i = 0; $i -lt $wins.Count; $i++) {",
        "  $w = $wins.Item($i)",
        "  $winPid = [string]$w.Current.ProcessId",
        "  if (-not $pidSet.ContainsKey($winPid)) { continue }",
        "  $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
        "  for ($j = 0; $j -lt $nodes.Count; $j++) {",
        "    $n = $nodes.Item($j).Current.Name",
        "    if ($n) { $metin += ' ' + $n }",
        "  }",
        "}",
        "[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($metin))",
      ].join("; "),
    );
    if (!cikti) return "";
    return Buffer.from(cikti, "base64").toString("utf8");
  } catch {
    return "";
  }
}

/**
 * Alt+K sonrası irsaliye oluşturma formu (Depo / Evrak Seri / Proje / Sorumluluk / İleri).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
export function mikroJumpIrsaliyeKabulFormuGorunurMu(cfg) {
  if (mikroJumpMockAktifMi()) return true;
  const metin =
    mikroJumpMikroTumUiMetinAl(cfg) ||
    mikroJumpHedefUiMetinAl(cfg) ||
    mikroJumpUiMetinAl(cfg.processName);
  const n = gelenIrsaliyeBaslikNorm(metin);
  if (!n) return false;

  const gridListesi =
    n.includes("gib id") &&
    n.includes("irsaliyeye bagli") &&
    !n.includes("olusacak irsaliye tipi");
  if (gridListesi) return false;

  let isaret = 0;
  if (n.includes("olusacak irsaliye tipi") || n.includes("olusacak irsaliye")) {
    isaret += 2;
  }
  if (n.includes("proje kodu")) isaret++;
  if (n.includes("sorumluluk merkezi")) isaret++;
  if (n.includes("evrak seri")) isaret++;
  if (n.includes("depo")) isaret++;
  if (n.includes("ileri")) isaret++;
  if (n.includes("normal irsaliye")) isaret++;
  // Grid listesi değilse ve en az bir form ipucu varsa yeterli
  if (isaret >= 1) return true;
  return isaret >= 2;
}

/**
 * Alt+K sonrası kabul formu: UI algılanırsa hemen devam; algılanamazsa fallbackMs sonra yine devam.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {{ fallbackMs?: number, pollMs?: number }} [secenekler]
 */
export async function mikroJumpIrsaliyeKabulFormuBekle(cfg, secenekler = {}) {
  const fallbackMs = secenekler.fallbackMs ?? 1500;
  const pollMs = secenekler.pollMs ?? 180;
  if (mikroJumpMockAktifMi()) {
    return { ok: true, mesaj: "Mock: kabul formu hazır.", algilandi: true, deneme: 1 };
  }

  console.log(
    `[mikro-jump-ac] İrsaliye kabul formu bekleniyor (algı veya ${fallbackMs} ms fallback)…`,
  );
  const baslangic = Date.now();
  let deneme = 0;
  while (Date.now() - baslangic < fallbackMs) {
    deneme++;
    if (mikroJumpIrsaliyeKabulFormuGorunurMu(cfg)) {
      const beklemeMs = Date.now() - baslangic;
      console.log(
        `[mikro-jump-ac] İrsaliye kabul formu algılandı (${deneme}. deneme, ${beklemeMs} ms).`,
      );
      await bekle(Math.max(cfg.adimArasiMs, 250));
      return {
        ok: true,
        mesaj: "Kabul formu algılandı.",
        algilandi: true,
        deneme,
        beklemeMs,
      };
    }
    await bekle(pollMs);
  }

  console.log(
    `[mikro-jump-ac] Form UI algılanamadı; ${fallbackMs} ms sonra Tab akışına geçiliyor.`,
  );
  return {
    ok: true,
    mesaj: `Form algılanamadı; ${fallbackMs} ms beklenip devam ediliyor.`,
    algilandi: false,
    deneme,
    beklemeMs: Date.now() - baslangic,
  };
}

/**
 * @returns {{ ok: boolean, metin?: string, mesaj?: string }}
 */
export function mikroJumpPanodanOku() {
  if (mikroJumpMockAktifMi()) {
    return { ok: true, metin: _mockPanoMetni || "" };
  }
  if (mikroJumpMockLogVeAtla("panodan oku")) {
    return { ok: true, metin: _mockPanoMetni || "" };
  }
  try {
    const cikti = powershellCalistir(
      [
        "$ErrorActionPreference = 'Stop'",
        "Add-Type -AssemblyName System.Windows.Forms",
        "$t = [System.Windows.Forms.Clipboard]::GetText()",
        "if ($null -eq $t) { $t = '' }",
        "[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($t))",
      ].join("; "),
    );
    if (!cikti) {
      return { ok: false, mesaj: "Pano boş veya okunamadı." };
    }
    const metin = Buffer.from(cikti, "base64").toString("utf8");
    return { ok: true, metin };
  } catch (err) {
    return { ok: false, mesaj: err?.message || "Pano okunamadı." };
  }
}

/**
 * @param {string} tsv
 */
export function mikroJumpGelenIrsaliyeGridTsvGecerliMi(tsv) {
  const ilk = String(tsv || "")
    .split(/\r?\n/)
    .find((l) => l.trim());
  if (!ilk || !ilk.includes("\t")) return false;
  const norm = gelenIrsaliyeBaslikNorm(ilk);
  return (
    norm.includes("gib id") &&
    (norm.includes("irsaliyeye bagli") || norm.includes("irsaliyeye bağlı"))
  );
}

/**
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
export async function mikroJumpHedefGridPanoyaKopyala(cfg) {
  if (mikroJumpMockAktifMi()) {
    if (_mockPanoMetni) {
      return { ok: true, tsv: _mockPanoMetni };
    }
    return { ok: false, mesaj: "Mock pano boş; mikroJumpMockPanosuAyarla kullanın." };
  }

  const tik = mikroJumpHedefPencereOrtasinaTikla(cfg);
  if (tik !== "OK") {
    return { ok: false, mesaj: `Grid ortasına tıklanamadı (${tik}).` };
  }
  await bekle(250);

  let tus = mikroJumpSadeceTusGonder("^a");
  if (tus !== "OK") {
    return { ok: false, mesaj: `Ctrl+A başarısız (${tus}).` };
  }
  await bekle(180);

  tus = mikroJumpSadeceTusGonder("^c");
  if (tus !== "OK") {
    return { ok: false, mesaj: `Ctrl+C başarısız (${tus}).` };
  }
  await bekle(300);

  const pano = mikroJumpPanodanOku();
  if (!pano.ok) {
    return { ok: false, mesaj: pano.mesaj || "Panodan veri alınamadı." };
  }
  const metin = String(pano.metin ?? "").trim();
  if (!metin) {
    return { ok: false, mesaj: "Panodan boş veri alındı." };
  }
  return { ok: true, tsv: metin };
}

/**
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {{ maxSn?: number, minSatir?: number, mockTsv?: string }} [secenekler]
 */
export async function mikroJumpGelenIrsaliyeGridBekleVeKopyala(
  cfg,
  secenekler = {},
) {
  const maxSn = secenekler.maxSn ?? 60;
  const minSatir = secenekler.minSatir ?? 2;

  if (mikroJumpMockAktifMi()) {
    const mock = secenekler.mockTsv || _mockPanoMetni;
    if (mock && mikroJumpGelenIrsaliyeGridTsvGecerliMi(mock)) {
      const satirlar = mock.split(/\r?\n/).filter((l) => l.trim());
      return {
        ok: true,
        tsv: mock,
        satirSayisi: Math.max(0, satirlar.length - 1),
        deneme: 1,
      };
    }
    return {
      ok: false,
      mesaj: "Mock grid TSV geçersiz veya eksik.",
    };
  }

  const deadline = Date.now() + maxSn * 1000;
  let deneme = 0;
  while (Date.now() < deadline) {
    deneme++;
    const kopya = await mikroJumpHedefGridPanoyaKopyala(cfg);
    if (kopya.ok && kopya.tsv && mikroJumpGelenIrsaliyeGridTsvGecerliMi(kopya.tsv)) {
      const satirlar = kopya.tsv.split(/\r?\n/).filter((l) => l.trim());
      if (satirlar.length >= minSatir) {
        console.log(
          `[mikro-jump-ac] Grid kopyalandı (${satirlar.length - 1} kayıt, ${deneme}. deneme).`,
        );
        return {
          ok: true,
          tsv: kopya.tsv,
          satirSayisi: satirlar.length - 1,
          deneme,
        };
      }
    }
    await bekle(Math.max(900, cfg.adimArasiMs));
  }
  return {
    ok: false,
    mesaj: `Grid verisi ${maxSn} sn içinde alınamadı (${deneme} deneme).`,
  };
}

/**
 * Grid odaklıyken yalnızca seçili satırı panoya kopyala (Ctrl+C, Ctrl+A yok).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
export async function mikroJumpHedefGridSeciliSatirPanoyaKopyala(cfg) {
  if (mikroJumpMockAktifMi()) {
    const satirlar = String(_mockPanoMetni || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const veri = satirlar.find((l, i) => i > 0 && l.includes("\t")) || "";
    if (!veri) {
      return { ok: false, mesaj: "Mock seçili satır boş." };
    }
    return { ok: true, tsv: veri };
  }

  const tik = mikroJumpHedefPencereOrtasinaTikla(cfg);
  if (tik !== "OK") {
    return { ok: false, mesaj: `Grid odaklanamadı (${tik}).` };
  }
  await bekle(200);

  const tus = mikroJumpSadeceTusGonder("^c");
  if (tus !== "OK") {
    return { ok: false, mesaj: `Ctrl+C başarısız (${tus}).` };
  }
  await bekle(280);

  const pano = mikroJumpPanodanOku();
  if (!pano.ok) {
    return { ok: false, mesaj: pano.mesaj || "Seçili satır panodan okunamadı." };
  }
  const metin = String(pano.metin ?? "").trim();
  if (!metin) {
    return { ok: false, mesaj: "Seçili satır panosu boş." };
  }
  return { ok: true, tsv: metin };
}

/**
 * @param {string} metin
 * @param {number} idxGib
 */
function gridTekSatirGibIdCikar(metin, idxGib) {
  const satirlar = String(metin || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const satir of satirlar) {
    const norm = gelenIrsaliyeBaslikNorm(satir);
    if (norm.includes("gib id") && satir.includes("\t")) continue;
    const hucreler = satir.split("\t");
    if (idxGib >= 0 && idxGib < hucreler.length) {
      const gib = String(hucreler[idxGib] ?? "").trim();
      if (gib) return gib;
    }
    for (const h of hucreler) {
      const t = String(h ?? "").trim();
      if (/^(ARI|EIR)\d/i.test(t)) return t;
    }
  }
  return "";
}

/**
 * Grid ok tuşlarını mesafeye göre toplu/hızlı gönder.
 * @param {"{DOWN}"|"{UP}"} okTus
 * @param {number} adet
 * @returns {"OK"|"FOCUS_FAIL"}
 */
async function mikroJumpGridOkTuslariGonder(okTus, adet) {
  if (adet <= 0) return "OK";

  let chunk = 1;
  let aralikMs = 55;
  let onSleepMs = 40;
  if (adet > 200) {
    chunk = 50;
    aralikMs = 8;
    onSleepMs = 4;
  } else if (adet > 80) {
    chunk = 30;
    aralikMs = 12;
    onSleepMs = 5;
  } else if (adet > 25) {
    chunk = 15;
    aralikMs = 18;
    onSleepMs = 6;
  } else if (adet > 10) {
    chunk = 8;
    aralikMs = 28;
    onSleepMs = 10;
  }

  let kalan = adet;
  while (kalan > 0) {
    const n = Math.min(chunk, kalan);
    const tus = mikroJumpSadeceTusGonder(okTus.repeat(n), { onSleepMs });
    if (tus !== "OK") return tus;
    kalan -= n;
    if (kalan > 0) await bekle(aralikMs);
  }
  return "OK";
}

/**
 * Ctrl+A sonrası çoklu seçimde Ctrl+C her zaman ilk satırı verir; HOME ile tek satıra inilir.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
async function mikroJumpHedefGridIlkSatiraKonumla(cfg) {
  const tik = mikroJumpHedefPencereOrtasinaTikla(cfg);
  if (tik !== "OK") {
    return { ok: false, mesaj: `Grid odaklanamadı (${tik}).` };
  }
  await bekle(180);

  let tus = mikroJumpSadeceTusGonder("{HOME}");
  if (tus !== "OK") {
    return { ok: false, mesaj: `HOME başarısız (${tus}).` };
  }
  await bekle(220);
  return { ok: true };
}

/**
 * Ctrl+C ile mevcut index → Space → ok tuşları → Space → Alt+K.
 * Ok sayısı: hedefIndex - mevcutIndex (ilk satırdan hedefe tam mesafe).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {{ hedefIndex: number, idxGib: number, satirlar: Array<{ gibId: string }>, hedefGibId?: string }} opts
 */
export async function mikroJumpHedefGridIndeksIleSatiraGit(cfg, opts = {}) {
  const hedefIndex = Number(opts.hedefIndex);
  const idxGib = Number(opts.idxGib);
  const satirlar = Array.isArray(opts.satirlar) ? opts.satirlar : [];

  if (!Number.isFinite(hedefIndex) || hedefIndex < 0) {
    return { ok: false, mesaj: "Hedef satır indexi geçersiz." };
  }
  if (!satirlar.length) {
    return { ok: false, mesaj: "Grid satır listesi boş." };
  }

  if (mikroJumpMockLogVeAtla("grid index navigasyon", String(hedefIndex))) {
    return {
      ok: true,
      mesaj: "Mock: index navigasyonu tamamlandı.",
      hedefIndex,
      mevcutIndex: 0,
      tusSayisi: hedefIndex,
    };
  }

  const konum = await mikroJumpHedefGridIlkSatiraKonumla(cfg);
  if (!konum.ok) {
    return { ok: false, mesaj: konum.mesaj || "Grid ilk satıra konumlanamadı." };
  }

  const secili = await mikroJumpHedefGridSeciliSatirPanoyaKopyala(cfg);
  if (!secili.ok) {
    return { ok: false, mesaj: secili.mesaj || "Seçili satır kopyalanamadı." };
  }

  const mevcutGib = gridTekSatirGibIdCikar(secili.tsv, idxGib);
  let mevcutIndex = -1;
  if (mevcutGib) {
    const norm = mevcutGib.toLocaleUpperCase("tr-TR");
    mevcutIndex = satirlar.findIndex(
      (s) => s.gibId.toLocaleUpperCase("tr-TR") === norm,
    );
  }
  if (mevcutIndex < 0) {
    return {
      ok: false,
      mesaj: `Seçili satır indexlenemedi (GİB Id: ${mevcutGib || "—"}).`,
      pano: secili.tsv,
    };
  }

  const tusSayisi = hedefIndex - mevcutIndex;

  const yon = tusSayisi > 0 ? "↓" : tusSayisi < 0 ? "↑" : "—";
  const adet = Math.abs(tusSayisi);
  console.log(
    `[mikro-jump-ac] Grid index navigasyon: hedef=${hedefIndex}, mevcut=${mevcutIndex}, ok=${yon}${adet}${adet > 25 ? " (hızlı)" : ""}`,
  );

  let tus = mikroJumpSadeceTusGonder(" ");
  if (tus !== "OK") {
    return { ok: false, mesaj: `Space başarısız (${tus}).` };
  }
  await bekle(180);

  if (adet > 0) {
    const okTus = tusSayisi > 0 ? "{DOWN}" : "{UP}";
    tus = await mikroJumpGridOkTuslariGonder(okTus, adet);
    if (tus !== "OK") {
      return { ok: false, mesaj: `Ok tuşları başarısız (${tus}, ${adet} adet).` };
    }
  }

  await bekle(120);

  tus = mikroJumpSadeceTusGonder(" ");
  if (tus !== "OK") {
    return { ok: false, mesaj: `Alt+K öncesi Space başarısız (${tus}).` };
  }
  await bekle(160);

  tus = mikroJumpSadeceTusGonder("%k");
  if (tus !== "OK") {
    return { ok: false, mesaj: `Alt+K başarısız (${tus}).` };
  }
  await bekle(Math.max(cfg.adimArasiMs, 500));

  const hedefGibId =
    opts.hedefGibId ||
    satirlar[hedefIndex]?.gibId ||
    `#${hedefIndex}`;
  console.log(
    `[mikro-jump-ac] Grid satırına gidildi (index ${hedefIndex}, ${hedefGibId}); Space + Alt+K gönderildi.`,
  );
  return {
    ok: true,
    mesaj: `Satır seçildi (index ${hedefIndex}, ${hedefGibId}).`,
    hedefIndex,
    mevcutIndex,
    tusSayisi,
    mevcutGibId: mevcutGib,
  };
}

/** @deprecated Ctrl+F yerine mikroJumpHedefGridIndeksIleSatiraGit kullanın. */
export async function mikroJumpHedefGridSatiraGit(cfg, gibId) {
  return {
    ok: false,
    mesaj: `Ctrl+F devre dışı; index navigasyonu gerekli (GİB Id: ${gibId}).`,
  };
}

/**
 * Gelen faturalar e-Fatura ekranında tarih aralığı + belge no filtresi.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {{ gibIlkTarih?: string, gibSonTarih?: string, faturaBelgeNo?: string }} gorev
 * @param {{ kapatMikro?: boolean }} [secenekler]
 */
async function mikroJumpGelenFaturaFiltreAkisi(cfg, gorev, secenekler = {}) {
  const ilkTus = mikroJumpTarihTusDizisi(gorev?.gibIlkTarih ?? "");
  const sonTus = mikroJumpTarihTusDizisi(gorev?.gibSonTarih ?? "");
  const faturaNo = mikroJumpFaturaBelgeNoNormalize(gorev?.faturaBelgeNo);
  if (!ilkTus || !sonTus || !faturaNo) {
    return {
      durum: "hata",
      mesaj:
        "Jump görevi eksik (gibIlkTarih, gibSonTarih veya faturaBelgeNo boş).",
    };
  }

  console.log(
    `[mikro-jump-ac] Gelen fatura filtresi: ilk=${gorev.gibIlkTarih} (${ilkTus}), son=${gorev.gibSonTarih} (${sonTus}), belge=${faturaNo}`,
  );

  // 360025 sonrası: ekran gelene kadar bekle; tarih öncesi tık/Tab/Alt yok.
  if (!mikroJumpHedefEkrandaMi(cfg)) {
    console.log(
      `[mikro-jump-ac] filtre öncesi hedef ekran bekleniyor (en fazla ${cfg.hedefEkranTimeoutSn} sn)…`,
    );
    const deadline = Date.now() + cfg.hedefEkranTimeoutSn * 1000;
    while (Date.now() < deadline && !mikroJumpHedefEkrandaMi(cfg)) {
      await bekle(400);
    }
  }
  if (!mikroJumpHedefEkrandaMi(cfg)) {
    return {
      durum: "hata",
      mesaj:
        "Gelen faturalar ekranı henüz hazır değil; tarih tuşlanmadı.",
    };
  }
  // 360025 sonrası: tık / Space / Tab / Alt yok — sadece kısa bekle + rakam.
  await bekle(Math.max(cfg.adimArasiMs, 800));

  console.log(`[mikro-jump-ac] ilk tarih (yalnızca rakam): ${ilkTus}`);
  let tus = mikroJumpSadeceSayilarGonder(ilkTus);
  if (tus !== "OK") {
    return { durum: "hata", mesaj: `İlk tarih gönderilemedi (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log("[mikro-jump-ac] ilk tarih sonrası Enter…");
  tus = mikroJumpEnterGonder();
  if (tus !== "OK") {
    return { durum: "hata", mesaj: `İlk tarih sonrası Enter gönderilemedi (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log(`[mikro-jump-ac] son tarih (yalnızca rakam): ${sonTus}`);
  tus = mikroJumpSadeceSayilarGonder(sonTus);
  if (tus !== "OK") {
    return { durum: "hata", mesaj: `Son tarih gönderilemedi (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log("[mikro-jump-ac] son tarih sonrası 4× Enter…");
  tus = await mikroJumpEnterTekrarla(4, 220);
  if (tus !== "OK") {
    return { durum: "hata", mesaj: `Son tarih sonrası Enter gönderilemedi (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log(`[mikro-jump-ac] fatura belge no (odak/tıklama yok): ${faturaNo}`);
  tus = mikroJumpSadeceTusGonder(sendKeysMetinGuvenli(faturaNo));
  if (tus !== "OK") {
    return { durum: "hata", mesaj: `Fatura no gönderilemedi (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log("[mikro-jump-ac] sayfa ortasına tıklanıyor…");
  tus = mikroJumpHedefPencereOrtasinaTikla(cfg);
  if (tus !== "OK") {
    return { durum: "hata", mesaj: `Sayfa ortasına tıklanamadı (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  const faturaBekleSn = cfg.faturaListedeBeklemeSn;
  console.log(
    `[mikro-jump-ac] fatura listede bekleniyor (max ${faturaBekleSn} sn): ${faturaNo}`,
  );
  const faturaBekle = await mikroJumpFaturaListedeBekle(cfg, faturaNo, faturaBekleSn);
  if (!faturaBekle.ok) {
    console.warn(
      `[mikro-jump-ac] fatura ${faturaNo} ${faturaBekleSn} sn içinde listede görünmedi; Alt+B yine deneniyor…`,
    );
  } else {
    console.log(`[mikro-jump-ac] fatura listede göründü: ${faturaNo}`);
  }
  await bekle(cfg.adimArasiMs);

  console.log("[mikro-jump-ac] Alt+B (listele)…");
  tus = mikroJumpAltBGonder();
  if (tus !== "OK") {
    return { durum: "hata", mesaj: `Alt+B gönderilemedi (${tus}).` };
  }
  await bekle(1000);

  console.log("[mikro-jump-ac] Alt+B sonrası Enter…");
  tus = mikroJumpEnterGonder();
  if (tus !== "OK") {
    return { durum: "hata", mesaj: `Alt+B sonrası Enter gönderilemedi (${tus}).` };
  }
  await bekle(cfg.adimArasiMs);

  console.log("[mikro-jump-ac] Alt+B sonrası 2. Enter…");
  tus = mikroJumpEnterGonder();
  if (tus !== "OK") {
    return { durum: "hata", mesaj: `Alt+B sonrası 2. Enter gönderilemedi (${tus}).` };
  }

  const kapatMikro = secenekler.kapatMikro !== false;
  /** @type {boolean | undefined} */
  let mikroKapatildi;
  if (kapatMikro) {
    const kapatBekleMs = cfg.filtreSonrasiKapatBeklemeMs;
    console.log(
      `[mikro-jump-ac] 2. Enter sonrası ${Math.round(kapatBekleMs / 1000)} sn bekleniyor, Mikro Jump kapatılacak…`,
    );
    await bekle(kapatBekleMs);
    mikroKapatildi = await mikroJumpTamamenKapat(cfg);
    if (!mikroKapatildi) {
      console.warn("[mikro-jump-ac] Mikro Jump kapatılamadı (süreç hâlâ çalışıyor olabilir).");
    }
  }

  console.log(`[mikro-jump-ac] Gelen fatura filtresi tamamlandı: ${faturaNo}`);
  return {
    durum: "giris_tamam",
    mesaj: kapatMikro
      ? `Gelen fatura filtresi uygulandı (${faturaNo}); Mikro Jump kapatıldı.`
      : `Gelen fatura filtresi uygulandı (${faturaNo}).`,
    jumpFiltre: { ilkTus, sonTus, faturaNo },
    ...(kapatMikro ? { mikroKapatildi } : {}),
  };
}

/**
 * Bağlanan faturalar için evrak no düzeltme + muhasebe fişi botunu (mikro-jump-evrak-no.mjs) ayrı süreçte başlatır.
 * Yalnızca .env MIKRO_JUMP_EVRAK_NO_DUZELT=1 iken; aksi halde hiçbir şey yapmaz.
 * @param {Array<{ gibIlkTarih: string, gibSonTarih: string, faturaBelgeNo: string }>} faturalar
 */
function mikroJumpEvrakNoDuzeltmeBaslat(faturalar) {
  if (String(process.env.MIKRO_JUMP_EVRAK_NO_DUZELT ?? "").trim() !== "1") return;
  if (!faturalar.length || mikroJumpMockAktifMi() || mikroJumpTopluDenemeModMu()) return;
  try {
    const gorevId = `evr-${Date.now()}`;
    const dir = join(__dirname, "..", "tmp", "mikro-jump");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `evrakno-${gorevId}.json`), JSON.stringify({ faturalar }), "utf8");
    const cocuk = spawn(process.execPath, [join(__dirname, "mikro-jump-evrak-no.mjs"), "--gorev-id", gorevId], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    cocuk.unref();
    console.log(`[mikro-jump-ac] Evrak no düzeltme başlatıldı (${faturalar.length} fatura, görev ${gorevId}).`);
  } catch (e) {
    console.warn(`[mikro-jump-ac] Evrak no düzeltme başlatılamadı: ${e?.message || e}`);
  }
}

/**
 * Hedef ekran başarılıysa Gelen fatura filtresini uygula (varsa görev).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {Record<string, unknown>} sonuc
 * @param {{ gibIlkTarih?: string, gibSonTarih?: string, faturaBelgeNo?: string } | null} [gorev]
 * @param {{ paralel?: boolean, topluBaglama?: boolean, gorevId?: string }} [secenekler]
 */
async function mikroJumpHedefSonrasiTamamla(cfg, sonuc, gorev = null, secenekler = {}) {
  if (sonuc.durum !== "giris_tamam") return sonuc;

  if (secenekler.hedefEkrandaDur === true) {
    return {
      ...sonuc,
      mesaj: sonuc.mesaj || `Hedef ekran hazır (${cfg.hedefProgramKodu}).`,
    };
  }

  if (secenekler.topluBaglama) {
    const inlineListe = Array.isArray(secenekler.topluBaglamaListe)
      ? secenekler.topluBaglamaListe.filter(
          (f) => f?.gibIlkTarih && f?.gibSonTarih && f?.faturaBelgeNo,
        )
      : [];
    /** @type {Array<{ gibIlkTarih: string, gibSonTarih: string, faturaBelgeNo: string }>} */
    let faturalar = inlineListe;
    if (!faturalar.length) {
      const gorevId = String(
        secenekler.gorevId ?? mikroJumpGorevIdArgvOku() ?? "",
      ).trim();
      if (!gorevId) {
        return {
          ...sonuc,
          durum: "hata",
          mesaj:
            "Toplu bağlama modunda --gorev-id veya --toplu-deneme --faturalar gerekli.",
        };
      }
      faturalar = mikroJumpTopluBaglamaListeOku(gorevId);
    }
    if (!faturalar.length) {
      return {
        ...sonuc,
        durum: "hata",
        mesaj: `Toplu bağlama listesi okunamadı (görev ${gorevId}).`,
      };
    }
    console.log(
      `[mikro-jump-ac] Toplu bağlama: ${faturalar.length} fatura sırayla işlenecek.`,
    );
    /** @type {Record<string, unknown>} */
    let sonFiltre = { ...sonuc };
    let basariliAdet = 0;
    /** @type {typeof faturalar} */
    const baglananlar = [];
    for (let i = 0; i < faturalar.length; i++) {
      const f = faturalar[i];
      console.log(
        `[mikro-jump-ac] Toplu bağlama ${i + 1}/${faturalar.length}: ${f.faturaBelgeNo}`,
      );
      const filtre = await mikroJumpGelenFaturaFiltreAkisi(cfg, f, {
        kapatMikro: i === faturalar.length - 1,
      });
      if (filtre.durum !== "giris_tamam") {
        console.warn(
          `[mikro-jump-ac] Toplu bağlama hata (${f.faturaBelgeNo}): ${filtre.mesaj || filtre.durum}`,
        );
        sonFiltre = {
          ...sonFiltre,
          ...filtre,
          durum: "hata",
          mesaj: filtre.mesaj || sonFiltre.mesaj,
        };
      } else {
        basariliAdet += 1;
        baglananlar.push(f);
        sonFiltre = { ...sonFiltre, ...filtre };
      }
      if (i < faturalar.length - 1) {
        // Bağlama (Alt+B + Enter) UI'nin kapanması için kısa beklet, sonra 360025.
        console.log(
          "[mikro-jump-ac] bağlama sonrası bekleniyor, sıradaki fatura için 360025…",
        );
        await bekle(Math.max(cfg.adimArasiMs, 1500));
        let hazir = await mikroJumpTopluBaglamaSonrakiFaturayaHazirla(cfg);
        if (hazir.durum !== "giris_tamam") {
          console.warn(
            `[mikro-jump-ac] Sonraki faturaya geçiş 1. deneme başarısız: ${hazir.mesaj || hazir.durum}`,
          );
          await bekle(1200);
          hazir = await mikroJumpTopluBaglamaSonrakiFaturayaHazirla(cfg);
        }
        if (hazir.durum !== "giris_tamam") {
          console.warn(
            `[mikro-jump-ac] Sonraki faturaya geçiş başarısız: ${hazir.mesaj || hazir.durum}`,
          );
          sonFiltre = {
            ...sonFiltre,
            durum: "hata",
            mesaj: hazir.mesaj || sonFiltre.mesaj,
          };
          break;
        }
      }
    }
    console.log(
      `[mikro-jump-ac] Toplu bağlama bitti: ${basariliAdet}/${faturalar.length} fatura.`,
    );
    mikroJumpEvrakNoDuzeltmeBaslat(baglananlar);
    return {
      ...sonFiltre,
      durum: basariliAdet > 0 ? "giris_tamam" : "hata",
      mesaj:
        basariliAdet === faturalar.length
          ? `Toplu bağlama tamamlandı (${faturalar.length} fatura).`
          : `Toplu bağlama kısmi: ${basariliAdet}/${faturalar.length} fatura.`,
      topluBaglama: { toplam: faturalar.length, basarili: basariliAdet },
    };
  }

  let jumpGorev = gorev ?? mikroJumpGorevArgvOku();

  if (secenekler.paralel) {
    const gorevId = String(secenekler.gorevId ?? mikroJumpGorevIdArgvOku() ?? "").trim();
    if (!gorevId) {
      return {
        ...sonuc,
        durum: "hata",
        mesaj: "Paralel modda --gorev-id gerekli.",
      };
    }
    console.log(
      `[mikro-jump-ac] Gelen faturalar e-Fatura hazır; fatura kabulü bekleniyor (görev ${gorevId})…`,
    );
    const bek = await mikroJumpFiltreSinyaliBekle(cfg, gorevId);
    if (!bek.ok) {
      const mesaj = bek.iptal
        ? "Fatura kabulü başarısız; bağlama filtresi atlandı."
        : bek.zamanAsimi
          ? `Fatura kabul sinyali ${cfg.filtreSinyalBeklemeSn} sn içinde gelmedi.`
          : `Fatura kabul sinyali okunamadı (${String(bek.hata ?? "bilinmeyen")}).`;
      return {
        ...sonuc,
        durum: bek.iptal ? "iptal" : "zaman_asimi",
        mesaj,
      };
    }
    jumpGorev = bek.gorev;
    console.log(
      `[mikro-jump-ac] Fatura kabulü tamam; bağlama filtresi başlıyor (${jumpGorev.faturaBelgeNo}).`,
    );
  }

  if (!jumpGorev?.gibIlkTarih || !jumpGorev?.gibSonTarih || !jumpGorev?.faturaBelgeNo) {
    console.log(
      "[mikro-jump-ac] Gelen faturalar e-Fatura ekranı hazır; filtre görevi yok — akış sonlandırıldı.",
    );
    return sonuc;
  }

  const filtre = await mikroJumpGelenFaturaFiltreAkisi(cfg, jumpGorev);
  if (filtre.durum !== "giris_tamam") {
    return {
      ...sonuc,
      ...filtre,
      durum: filtre.durum === "hata" ? "hata" : sonuc.durum,
      mesaj: filtre.mesaj || sonuc.mesaj,
    };
  }

  console.log("[mikro-jump-ac] Gelen fatura Jump akışı tamamlandı.");
  return { ...sonuc, ...filtre };
}

/**
 * Hedef ekran (örn. Gelen faturalar e-Fatura 360025) görünür mü?
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {boolean}
 */
export function mikroJumpHedefEkrandaMi(cfg) {
  const tumBasliklar = mikroJumpTumPencereBasliklari(cfg.processName);
  if (cfg.hedefEkranIpuclari.length && tumBasliklar.length) {
    const ipuclar = cfg.hedefEkranIpuclari.map((ip) =>
      String(ip).toLocaleLowerCase("tr-TR"),
    );
    const baslikEslesmeVar = tumBasliklar.some((baslik) => {
      const bl = baslik.toLocaleLowerCase("tr-TR");
      return ipuclar.some((ip) => bl.includes(ip));
    });
    if (baslikEslesmeVar) return true;
  }
  return mikroJumpHedefEkranIcerikEslesmesi(cfg) !== null;
}

/**
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
export function mikroJumpAnaEkrandaMi(cfg) {
  const tumBasliklar = mikroJumpTumPencereBasliklari(cfg.processName);
  if (cfg.anaEkranIpuclari.length && tumBasliklar.length) {
    const ipuclar = cfg.anaEkranIpuclari.map((ip) =>
      String(ip).toLocaleLowerCase("tr-TR"),
    );
    const baslikEslesmeVar = tumBasliklar.some((baslik) => {
      const bl = baslik.toLocaleLowerCase("tr-TR");
      return ipuclar.some((ip) => bl.includes(ip));
    });
    if (baslikEslesmeVar) return true;
  }
  return mikroJumpAnaEkranIcerikIpuclariVarMi(cfg.processName);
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
    PS_WIN_FOCUS_ENSURE,
    `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
    "if (-not $procs) { Write-Output 'NO_PROCESS'; exit }",
    PS_EN_IYI_PENCERE,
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
 * Pencere odaklanana kadar birkaç kez dene (geçici NO_WINDOW / Add-Type için).
 * @param {string} processName
 * @param {number} [deneme]
 * @param {number} [aralikMs]
 * @returns {Promise<"OK"|"NO_PROCESS"|"NO_WINDOW">}
 */
export async function mikroJumpPencereyiOneGetirRetry(
  processName,
  deneme = 15,
  aralikMs = 500,
) {
  for (let i = 0; i < deneme; i++) {
    const sonuc = mikroJumpPencereyiOneGetir(processName);
    if (sonuc === "OK" || sonuc === "NO_PROCESS") return sonuc;
    if (i < deneme - 1) {
      process.stdout.write(
        `\r[mikro-jump-ac] pencere odaklanıyor… (${i + 1}/${deneme})`,
      );
      await bekle(aralikMs);
    }
  }
  console.log("");
  return "NO_WINDOW";
}

/**
 * Yalnızca rakam tuşları (0-9) — odak değiştirme, Enter, Alt, Tab yok.
 * @param {string} rakamDizisi
 * @returns {"OK"|"FOCUS_FAIL"}
 */
export function mikroJumpSadeceSayilarGonder(rakamDizisi) {
  const s = String(rakamDizisi ?? "").replace(/\D/g, "");
  if (!s) return "OK";
  if (mikroJumpMockLogVeAtla("rakamlar", s)) return "OK";
  const escaped = s.replace(/'/g, "''");
  try {
    return /** @type {"OK"|"FOCUS_FAIL"} */ (
      powershellCalistir(
        [
          "$ErrorActionPreference = 'Stop'",
          PS_KEYS_ALT_E_ENSURE,
          `$rakamlar = '${escaped}'`,
          "foreach ($ch in $rakamlar.ToCharArray()) {",
          "  [IvmeKeys]::RakamTus($ch)",
          "  Start-Sleep -Milliseconds 45",
          "}",
          "Write-Output 'OK'",
        ].join("; "),
      )
    );
  } catch {
    return "FOCUS_FAIL";
  }
}

/**
 * Odak/tıklama olmadan SendKeys ile metin gönder (aktif pencereye).
 * @param {string} keys
 * @param {{ onSleepMs?: number }} [secenekler]
 * @returns {"OK"|"FOCUS_FAIL"}
 */
export function mikroJumpSadeceTusGonder(keys, secenekler = {}) {
  const keysEsc = String(keys ?? "").replace(/'/g, "''");
  if (!keysEsc) return "OK";
  if (mikroJumpMockLogVeAtla("SendKeys", keysEsc)) return "OK";
  const onSleepMs = Number(secenekler.onSleepMs ?? 90);
  try {
    return /** @type {"OK"|"FOCUS_FAIL"} */ (
      powershellCalistir(
        [
          "$ErrorActionPreference = 'Stop'",
          "Add-Type -AssemblyName System.Windows.Forms",
          `Start-Sleep -Milliseconds ${Math.max(0, onSleepMs)}`,
          ...psSendWaitCapsKorumali(keysEsc),
          "Write-Output 'OK'",
        ].join("; "),
      )
    );
  } catch {
    return "FOCUS_FAIL";
  }
}

/**
 * Metin gönder; isteğe bağlı SendKeys soneki (örn. `{ENTER}`).
 * @param {string} metin
 * @param {string} [tus]
 * @returns {"OK"|"FOCUS_FAIL"}
 */
export function mikroJumpMetinVeTusGonder(metin, tus = "") {
  return mikroJumpSadeceTusGonder(mikroJumpSendKeysMetin(metin) + tus);
}

/**
 * Jump penceresine odaklanıp tuş gönder (Windows.Forms SendWait).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} keys SendKeys dizisi (ör. "SRV{ENTER}")
 * @returns {"OK"|"NO_WINDOW"|"FOCUS_FAIL"}
 */
function mikroJumpOdaklaVeTusGonder(cfg, keys, secenekler = {}) {
  if (mikroJumpMockLogVeAtla("odak + tuş", keys)) return "OK";
  const adEsc = cfg.processName.replace(/'/g, "''");
  const keysEsc = keys.replace(/'/g, "''");
  const altMenuAc = secenekler.altMenuAc !== false;
  const hedefIpuclari = Array.isArray(secenekler.hedefEkranIpuclari)
    ? secenekler.hedefEkranIpuclari
    : [];
  const ipuclarPs = psStringArrayLiteral(hedefIpuclari);
  try {
    const adimlar = [
      "$ErrorActionPreference = 'Stop'",
      PS_WIN_FOCUS_ENSURE,
      "Add-Type -AssemblyName System.Windows.Forms",
      `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
      "if (-not $procs) { Write-Output 'NO_WINDOW'; exit }",
      `$ipuclar = ${ipuclarPs}`,
      "$hedef = $null",
      "if ($ipuclar.Count -gt 0) {",
      "  Add-Type -AssemblyName UIAutomationClient",
      "  foreach ($cand in ($procs | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })) {",
      "    $ae = [System.Windows.Automation.AutomationElement]::FromHandle($cand.MainWindowHandle)",
      "    if (-not $ae) { continue }",
      "    $nodes = $ae.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
      "    $metin = ''",
      "    for ($i = 0; $i -lt $nodes.Count; $i++) { $n = $nodes.Item($i).Current.Name; if ($n) { $metin += ' ' + $n } }",
      "    $bl = $metin.ToLowerInvariant()",
      "    $es = $false; foreach ($ip in $ipuclar) { if ($bl.Contains($ip)) { $es = $true; break } }",
      "    if ($es) { $hedef = $cand; break }",
      "  }",
      "}",
      `if (-not $hedef) { ${PS_EN_IYI_PENCERE} }`,
      "if (-not $hedef) { Write-Output 'NO_WINDOW'; exit }",
      "$p = $hedef",
      "[IvmeWinFocus]::Odakla($p.MainWindowHandle)",
    ];
    if (altMenuAc) {
      adimlar.push(
        "$ws = New-Object -ComObject WScript.Shell",
        "[void]$ws.SendKeys('%')",
        "Start-Sleep -Milliseconds 120",
        "if ($p.MainWindowTitle) { [void]$ws.AppActivate($p.MainWindowTitle) }",
      );
    }
    adimlar.push(
      "Start-Sleep -Milliseconds 800",
      ...psSendWaitCapsKorumali(keysEsc),
      "Write-Output 'OK'",
    );
    return /** @type {"OK"|"NO_WINDOW"|"FOCUS_FAIL"} */ (
      powershellCalistir(adimlar.join("; "))
    );
  } catch {
    return "FOCUS_FAIL";
  }
}

/**
 * Alt+E — keybd_event ile doğrudan gönderilir (odak değiştirmez).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {"OK"|"FOCUS_FAIL"}
 */
function mikroJumpOdaklaVeAltEGonder(cfg) {
  try {
    return /** @type {"OK"|"FOCUS_FAIL"} */ (
      powershellCalistir(
        [
          "$ErrorActionPreference = 'Stop'",
          PS_KEYS_ALT_E_ENSURE,
          "Start-Sleep -Milliseconds 120",
          "[IvmeKeys]::AltE()",
          "Write-Output 'OK'",
        ].join("; "),
      )
    );
  } catch {
    return "FOCUS_FAIL";
  }
}

/**
 * Sağ ok — keybd_event ile doğrudan gönderilir.
 * @returns {"OK"|"FOCUS_FAIL"}
 */
function mikroJumpSagOkGonder() {
  try {
    return /** @type {"OK"|"FOCUS_FAIL"} */ (
      powershellCalistir(
        [
          "$ErrorActionPreference = 'Stop'",
          PS_KEYS_ALT_E_ENSURE,
          "Start-Sleep -Milliseconds 90",
          "[IvmeKeys]::SagOk()",
          "Write-Output 'OK'",
        ].join("; "),
      )
    );
  } catch {
    return "FOCUS_FAIL";
  }
}

/**
 * Enter — keybd_event ile doğrudan gönderilir.
 * @returns {"OK"|"FOCUS_FAIL"}
 */
export function mikroJumpEnterGonder() {
  if (mikroJumpMockLogVeAtla("Enter")) return "OK";
  try {
    return /** @type {"OK"|"FOCUS_FAIL"} */ (
      powershellCalistir(
        [
          "$ErrorActionPreference = 'Stop'",
          PS_KEYS_ALT_E_ENSURE,
          "Start-Sleep -Milliseconds 90",
          "[IvmeKeys]::EnterTus()",
          "Write-Output 'OK'",
        ].join("; "),
      )
    );
  } catch {
    return "FOCUS_FAIL";
  }
}

/**
 * Esc — gelen faturalar ekranını kapatır (toplu bağlama sonrası geçiş).
 * @returns {"OK"|"FOCUS_FAIL"}
 */
export function mikroJumpEscGonder() {
  if (mikroJumpMockLogVeAtla("Esc")) return "OK";
  try {
    return /** @type {"OK"|"FOCUS_FAIL"} */ (
      powershellCalistir(
        [
          "$ErrorActionPreference = 'Stop'",
          PS_KEYS_ALT_E_ENSURE,
          "Start-Sleep -Milliseconds 90",
          "[IvmeKeys]::EscTus()",
          "Write-Output 'OK'",
        ].join("; "),
      )
    );
  } catch {
    return "FOCUS_FAIL";
  }
}

/**
 * Space sonrası program kodunu gönder. SendKeys yerine rakam tuşları (IvmeKeys) —
 * Mikro program aramasında karakter kaybını azaltır.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {Promise<"OK"|"NO_WINDOW"|"FOCUS_FAIL"|"HATA">}
 */
async function mikroJumpHedefProgramKoduGonder(cfg) {
  const kod = String(cfg.hedefProgramKodu ?? "").trim();
  if (!kod) return "HATA";

  console.log(`[mikro-jump-ac] program kodu gönderiliyor: ${kod}`);

  const odak = await mikroJumpPencereyiOneGetirRetry(cfg.processName, 5, 350);
  if (odak !== "OK") {
    console.warn(
      "[mikro-jump-ac] program kodu öncesi odak zayıf; rakam tuşları yine deneniyor…",
    );
  }
  await bekle(Math.max(cfg.adimArasiMs, 1000));

  /** @type {"OK"|"NO_WINDOW"|"FOCUS_FAIL"} */
  let tus;
  if (/^\d+$/.test(kod)) {
    console.log(`[mikro-jump-ac] program kodu rakam tuşlarıyla yazılıyor: ${kod}`);
    tus = mikroJumpSadeceSayilarGonder(kod);
  } else {
    tus = mikroJumpOdaklaVeTusGonder(cfg, sendKeysMetinGuvenli(kod), {
      altMenuAc: false,
    });
  }
  if (tus !== "OK") return tus;

  return "OK";
}

/**
 * Ana ekrandan space + 360025 ile Gelen faturalar ekranını aç.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {{ ilkAcilis?: boolean, zorlaAc?: boolean }} [secenekler]
 */
async function mikroJumpGelenFaturalarEkraniniSpaceIleAc(cfg, secenekler = {}) {
  const ilkAcilis = secenekler.ilkAcilis !== false;
  const zorlaAc = secenekler.zorlaAc === true;

  if (
    mikroJumpMockLogVeAtla(
      zorlaAc ? "space + hedef kodu (yeniden aç)" : "space + hedef kodu",
      cfg.hedefProgramKodu,
    )
  ) {
    return {
      durum: "giris_tamam",
      mesaj: `MOCK: Gelen faturalar ekranı (${cfg.hedefProgramKodu})`,
      hedefEslesme: cfg.hedefProgramKodu,
    };
  }

  // Açılış popup'ları — yalnızca ana ekrandayken (hedef açıkken Space basılmaz).
  if (!mikroJumpHedefEkrandaMi(cfg)) {
    await mikroJumpAcilisEngelleriniKapat(cfg, "hedef ekran açılmadan önce");
  }

  if (!zorlaAc && mikroJumpHedefEkrandaMi(cfg)) {
    const eslesme = mikroJumpHedefEkranIcerikEslesmesi(cfg);
    const ozet = eslesme || cfg.hedefProgramKodu;
    console.log(`[mikro-jump-ac] hedef ekran zaten açık (UI: ${ozet})`);
    return {
      durum: "giris_tamam",
      mesaj: `Hedef ekran zaten açık (UI: ${ozet})`,
      hedefEslesme: ozet,
    };
  }

  if (!mikroJumpAnaEkrandaMi(cfg)) {
    // ESC / kapanış sonrası ana ekran geç gelebilir — kısa süre bekle.
    let anaHazir = false;
    for (let i = 0; i < 12; i++) {
      await bekle(500);
      if (mikroJumpAnaEkrandaMi(cfg)) {
        anaHazir = true;
        break;
      }
    }
    if (!anaHazir) {
      return {
        durum: "hata",
        mesaj: "Gelen faturalar açılamadı: ana ekran henüz hazır değil.",
      };
    }
  }

  if (ilkAcilis) {
    console.log(
      `[mikro-jump-ac] ana ekran hazır; space öncesi ${cfg.hedefEkranOnceBeklemeMs} ms bekleniyor…`,
    );
    await bekle(cfg.hedefEkranOnceBeklemeMs);
  } else {
    await bekle(cfg.adimArasiMs);
  }

  console.log("[mikro-jump-ac] pencere odaklanıyor…");
  const odak = await mikroJumpPencereyiOneGetirRetry(cfg.processName, 6, 400);
  if (odak !== "OK") {
    console.warn("[mikro-jump-ac] odak zayıf; tuş gönderimi yine de deneniyor…");
  }

  // Tek Space: yalnızca ana ekranda program araması. Sonrasında yalnızca kod.
  console.log("[mikro-jump-ac] space gönderiliyor (program araması)…");
  const spaceSonuc = mikroJumpOdaklaVeTusGonder(cfg, " ", { altMenuAc: false });
  console.log("  space sonucu:", spaceSonuc);
  if (spaceSonuc !== "OK") {
    return {
      durum: "hata",
      mesaj: `Space tuşu gönderilemedi (${spaceSonuc}).`,
    };
  }
  await bekle(500);

  const acSonuc = await mikroJumpHedefProgramKoduGonder(cfg);
  console.log("  kod sonucu:", acSonuc);
  if (acSonuc !== "OK") {
    return {
      durum: "hata",
      mesaj: `Hedef ekran komutu gönderilemedi (${acSonuc}).`,
    };
  }

  console.log(
    `[mikro-jump-ac] hedef ekran bekleniyor (en fazla ${cfg.hedefEkranTimeoutSn} sn)…`,
  );
  const hedefDeadline = Date.now() + cfg.hedefEkranTimeoutSn * 1000;
  while (Date.now() < hedefDeadline) {
    await bekle(450);
    if (mikroJumpHedefEkrandaMi(cfg)) {
      const eslesme = mikroJumpHedefEkranIcerikEslesmesi(cfg);
      const ozet = eslesme || cfg.hedefProgramKodu;
      // 360025 sonrası hiçbir tuş yok — sadece bekle, sonra tarih rakamları.
      const oturtMs = Math.max(cfg.adimArasiMs, 1200);
      console.log(
        `[mikro-jump-ac] hedef ekran hazır (UI: ${ozet}); tarih öncesi ${oturtMs} ms bekleniyor (tuş yok)…`,
      );
      await bekle(oturtMs);
      return {
        durum: "giris_tamam",
        mesaj: `Hedef ekran geldi (UI: ${ozet})`,
        hedefEslesme: ozet,
      };
    }
  }

  return {
    durum: "zaman_asimi",
    mesaj:
      `Hedef ekran ${cfg.hedefEkranTimeoutSn} sn içinde doğrulanamadı ` +
      `(${cfg.hedefProgramKodu}).`,
  };
}

/**
 * Toplu bağlama: sonraki fatura öncesi gelen faturaları kapatıp space+360025 ile yeniden aç.
 * Birinci faturadan sonra odak/ana ekran hazır olmadan 360025 gönderilmesin diye
 * sadece-filtre yeniden açma akışıyla aynı sağlam adımlar kullanılır.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
export async function mikroJumpTopluBaglamaSonrakiFaturayaHazirla(cfg) {
  console.log(
    "[mikro-jump-ac] sonraki fatura: gelen faturalar kapatılıp 360025 ile yeniden açılacak…",
  );

  await mikroJumpPencereyiOneGetirRetry(cfg.processName, 6, 400);
  await bekle(300);

  // Bağlama sonrası diyalog / liste odağında ESC kaybolmasın diye önce ortaya tıkla.
  const tik = mikroJumpHedefPencereOrtasinaTikla(cfg);
  if (tik !== "OK") {
    console.warn(
      `[mikro-jump-ac] sonraki fatura öncesi ortaya tıklanamadı (${tik}); ESC yine denenecek.`,
    );
  }
  await bekle(350);

  for (let escTur = 1; escTur <= 2; escTur++) {
    console.log(
      `[mikro-jump-ac] sonraki fatura için ESC (${escTur}/2) — gelen faturalar kapanır…`,
    );
    const esc = mikroJumpEscGonder();
    if (esc !== "OK") {
      console.warn(`[mikro-jump-ac] ESC gönderilemedi (${esc}).`);
    }
    await bekle(Math.max(cfg.adimArasiMs, 900));

    let anaHazir = mikroJumpAnaEkrandaMi(cfg);
    if (anaHazir) break;
    // Hâlâ hedef ekrandaysa bir ESC daha; değilse ana ekranı bekle.
    if (!mikroJumpHedefEkrandaMi(cfg)) break;
  }

  let anaHazir = mikroJumpAnaEkrandaMi(cfg);
  for (let i = 0; i < 16 && !anaHazir; i++) {
    await bekle(500);
    anaHazir = mikroJumpAnaEkrandaMi(cfg);
  }
  if (!anaHazir) {
    console.warn(
      "[mikro-jump-ac] ESC sonrası ana ekran doğrulanamadı; yine de space + 360025 denenecek.",
    );
  } else {
    console.log("[mikro-jump-ac] ana ekran hazır — 360025 yeniden açılıyor…");
  }

  await mikroJumpAcilisEngelleriniKapat(cfg, "sonraki fatura 360025 öncesi");
  await bekle(400);

  console.log("[mikro-jump-ac] gelen faturalar yeniden açılıyor (space + 360025)…");
  let ac = await mikroJumpGelenFaturalarEkraniniSpaceIleAc(cfg, {
    ilkAcilis: false,
    zorlaAc: true,
  });

  // Ana ekran geç algılanırsa bir kez daha dene.
  if (ac.durum !== "giris_tamam") {
    console.warn(
      `[mikro-jump-ac] 360025 yeniden açma 1. deneme başarısız (${ac.mesaj || ac.durum}); tekrar deneniyor…`,
    );
    await mikroJumpPencereyiOneGetirRetry(cfg.processName, 6, 400);
    await bekle(800);
    await mikroJumpAcilisEngelleriniKapat(cfg, "360025 yeniden deneme öncesi");
    ac = await mikroJumpGelenFaturalarEkraniniSpaceIleAc(cfg, {
      ilkAcilis: true,
      zorlaAc: true,
    });
  }

  if (ac.durum !== "giris_tamam") {
    return {
      durum: ac.durum === "zaman_asimi" ? "zaman_asimi" : "hata",
      mesaj: ac.mesaj || "Gelen faturalar yeniden açılamadı (360025).",
    };
  }

  // Filtre alanları hazır olsun diye kısa beklet.
  await bekle(Math.max(cfg.adimArasiMs, 1000));
  console.log("[mikro-jump-ac] sonraki fatura için Gelen faturalar ekranı hazır.");
  return { durum: "giris_tamam", mesaj: "Sonraki fatura için ekran hazır." };
}

/**
 * Alt+B — Gelen faturalar listele.
 * @returns {"OK"|"FOCUS_FAIL"}
 */
function mikroJumpAltBGonder() {
  if (mikroJumpMockLogVeAtla("Alt+B")) return "OK";
  try {
    return /** @type {"OK"|"FOCUS_FAIL"} */ (
      powershellCalistir(
        [
          "$ErrorActionPreference = 'Stop'",
          PS_KEYS_ALT_E_ENSURE,
          "Start-Sleep -Milliseconds 120",
          "[IvmeKeys]::AltB()",
          "Write-Output 'OK'",
        ].join("; "),
      )
    );
  } catch {
    return "FOCUS_FAIL";
  }
}

/**
 * @param {number} adet
 * @param {number} [arasiMs]
 */
export async function mikroJumpEnterTekrarla(adet, arasiMs = 200) {
  for (let i = 0; i < adet; i++) {
    const sonuc = mikroJumpEnterGonder();
    if (sonuc !== "OK") return sonuc;
    if (i < adet - 1) await bekle(arasiMs);
  }
  return "OK";
}

/** @typedef {'kapali'|'pencere_yok'|'yukleniyor'|'giris_formu'|'supervisor_uyari'|'ana_ekran'|'hedef_ekran'|'bilinmiyor'} MikroJumpAsama */

/** @type {Record<MikroJumpAsama, string>} */
const ASAMA_ETIKET = {
  kapali: "Mikro kapalı",
  pencere_yok: "Süreç var, görünür pencere yok",
  yukleniyor: "Yükleniyor ekranı",
  giris_formu: "Giriş formu",
  supervisor_uyari: "Supervisor çakışma uyarısı",
  ana_ekran: "Ana ekran (KRP)",
  hedef_ekran: "Hedef ekran (Gelen faturalar e-Fatura)",
  bilinmiyor: "Bilinmeyen pencere",
};

/**
 * Supervisor çakışma uyarısı var mı? (Enter basmaz)
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {boolean}
 */
function mikroJumpSupervisorUyarisiVarMi(cfg) {
  const adEsc = cfg.processName.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
        "if (-not $procs) { Write-Output '0'; exit }",
        "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[string]$pp.Id] = $true }",
        "$root = [System.Windows.Automation.AutomationElement]::RootElement",
        "$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)",
        "for ($i = 0; $i -lt $wins.Count; $i++) {",
        "  $w = $wins.Item($i)",
        "  $winPid = [string]$w.Current.ProcessId",
        "  if (-not $pidSet.ContainsKey($winPid)) { continue }",
        "  $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
        "  $metin = ''",
        "  for ($j = 0; $j -lt $nodes.Count; $j++) { $n = $nodes.Item($j).Current.Name; if ($n) { $metin += ' ' + $n } }",
        "  $bl = $metin.ToLowerInvariant()",
        "  if ($bl.Contains('supervisor sistemde gözüküyor') -or ($bl.Contains('devam için') -and $bl.Contains('tamam') -and $bl.Contains('iptal'))) { Write-Output '1'; exit }",
        "}",
        "Write-Output '0'",
      ].join("; "),
    );
    return cikti === "1";
  } catch {
    return false;
  }
}

/**
 * Ana ekranda zaman zaman çıkan «… Anımsatıcı» (hatırlatma) dialogu açık mı?
 * (Banka taksiti vb. anımsatmalar — tuş/space gönderimini çalar, akışı bloklar.)
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {boolean}
 */
function mikroJumpAnimsaticiUyarisiVarMi(cfg) {
  const adEsc = cfg.processName.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
        "if (-not $procs) { Write-Output '0'; exit }",
        "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[string]$pp.Id] = $true }",
        "$root = [System.Windows.Automation.AutomationElement]::RootElement",
        "$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)",
        "for ($i = 0; $i -lt $wins.Count; $i++) {",
        "  $w = $wins.Item($i)",
        "  $winPid = [string]$w.Current.ProcessId",
        "  if (-not $pidSet.ContainsKey($winPid)) { continue }",
        "  $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
        "  $metin = ''",
        "  for ($j = 0; $j -lt $nodes.Count; $j++) { $n = $nodes.Item($j).Current.Name; if ($n) { $metin += ' ' + $n } }",
        "  $bl = $metin.ToLowerInvariant()",
        "  if ($bl.Contains('hiçbirini anımsatma') -or ($bl.Contains('anımsatıcı') -and $bl.Contains('yeniden anımsat'))) { Write-Output '1'; exit }",
        "}",
        "Write-Output '0'",
      ].join("; "),
    );
    return cikti === "1";
  } catch {
    return false;
  }
}

/**
 * «Anımsatıcı» dialogundaki «Hiçbirini Anımsatma» butonunu bulup tetikler.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {"KAPATILDI"|"YOK"|"HATA"}
 */
function mikroJumpAnimsaticiUyarisiniKapat(cfg) {
  if (!mikroJumpAnimsaticiUyarisiVarMi(cfg)) return "YOK";
  const adEsc = cfg.processName.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        "$ErrorActionPreference = 'Stop'",
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
        "if (-not $procs) { Write-Output 'YOK'; exit }",
        "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[string]$pp.Id] = $true }",
        "$root = [System.Windows.Automation.AutomationElement]::RootElement",
        "$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)",
        "$btn = $null",
        "for ($i = 0; $i -lt $wins.Count -and -not $btn; $i++) {",
        "  $w = $wins.Item($i)",
        "  $winPid = [string]$w.Current.ProcessId",
        "  if (-not $pidSet.ContainsKey($winPid)) { continue }",
        "  $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
        "  for ($j = 0; $j -lt $nodes.Count; $j++) {",
        "    $nd = $nodes.Item($j)",
        "    $nm = $nd.Current.Name",
        "    if (-not $nm) { continue }",
        "    $nl = $nm.ToLowerInvariant()",
        "    if ($nl.Contains('hiçbirini') -and $nl.Contains('anımsat')) { $btn = $nd; break }",
        "  }",
        "}",
        "if (-not $btn) { Write-Output 'YOK'; exit }",
        "$pat = $null",
        "try { $pat = $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern) } catch { $pat = $null }",
        "if ($pat) { $pat.Invoke(); Start-Sleep -Milliseconds 300; Write-Output 'KAPATILDI'; exit }",
        "Write-Output 'HATA'",
      ].join("; "),
    );
    if (cikti === "KAPATILDI" || cikti === "YOK") return cikti;
    return "HATA";
  } catch {
    return "HATA";
  }
}

/**
 * Anımsatıcı dialogu açıksa «Hiçbirini Anımsatma» ile kapat (loglu, mock'ta atlar).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} [etiket]
 * @returns {"KAPATILDI"|"YOK"|"HATA"}
 */
function mikroJumpAnimsaticiVarsaKapat(cfg, etiket = "") {
  if (mikroJumpMockAktifMi()) return "YOK";
  const sonuc = mikroJumpAnimsaticiUyarisiniKapat(cfg);
  if (sonuc === "KAPATILDI") {
    console.log(
      `[mikro-jump-ac] Anımsatıcı dialogu kapatıldı (Hiçbirini Anımsatma)${etiket ? ` — ${etiket}` : ""}.`,
    );
  } else if (sonuc === "HATA") {
    console.warn(
      "[mikro-jump-ac] Anımsatıcı dialogu tespit edildi ama kapatılamadı (buton bulunamadı / invoke edilemedi).",
    );
  }
  return sonuc;
}

/**
 * Mikro içindeki webview çerez / gizlilik banner'ı açık mı?
 * (consentmanager.net — «Gizliliğinize önem veriyoruz!» / «Hepsini kabul et»)
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {boolean}
 */
export function mikroJumpGizlilikBanneriVarMi(cfg) {
  const adEsc = cfg.processName.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
        "if (-not $procs) { Write-Output '0'; exit }",
        "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[string]$pp.Id] = $true }",
        "$root = [System.Windows.Automation.AutomationElement]::RootElement",
        "$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)",
        "for ($i = 0; $i -lt $wins.Count; $i++) {",
        "  $w = $wins.Item($i)",
        "  $winPid = [string]$w.Current.ProcessId",
        "  if (-not $pidSet.ContainsKey($winPid)) { continue }",
        "  $baslik = [string]$w.Current.Name",
        "  $blBaslik = $baslik.ToLowerInvariant()",
        "  if ($blBaslik.Contains('gizliliğinize') -or $blBaslik.Contains('gizliliginize')) { Write-Output '1'; exit }",
        "  $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
        "  $metin = $baslik",
        "  $ust = [Math]::Min($nodes.Count, 220)",
        "  for ($j = 0; $j -lt $ust; $j++) { $n = $nodes.Item($j).Current.Name; if ($n) { $metin += ' ' + $n } }",
        "  $bl = $metin.ToLowerInvariant()",
        "  $hepsini = $bl.Contains('hepsini kabul')",
        "  $gizlilik = $bl.Contains('gizliliğinize') -or $bl.Contains('gizliliginize') -or $bl.Contains('gizlilik')",
        "  $cerez = $bl.Contains('cookie') -or $bl.Contains('consentmanager') -or $bl.Contains('çerez') -or $bl.Contains('cerez')",
        "  if ($hepsini -and ($gizlilik -or $cerez)) { Write-Output '1'; exit }",
        "}",
        "Write-Output '0'",
      ].join("; "),
    );
    return cikti === "1";
  } catch {
    return false;
  }
}

/**
 * Çerez / gizlilik banner'ındaki «Hepsini kabul et» butonunu tetikler.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {"KAPATILDI"|"YOK"|"HATA"}
 */
export function mikroJumpGizlilikBanneriniKapat(cfg) {
  if (!mikroJumpGizlilikBanneriVarMi(cfg)) return "YOK";
  const adEsc = cfg.processName.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        "$ErrorActionPreference = 'Stop'",
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
        "if (-not $procs) { Write-Output 'YOK'; exit }",
        "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[string]$pp.Id] = $true }",
        "$root = [System.Windows.Automation.AutomationElement]::RootElement",
        "$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)",
        "$btn = $null",
        "for ($i = 0; $i -lt $wins.Count -and -not $btn; $i++) {",
        "  $w = $wins.Item($i)",
        "  $winPid = [string]$w.Current.ProcessId",
        "  if (-not $pidSet.ContainsKey($winPid)) { continue }",
        "  $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
        "  for ($j = 0; $j -lt $nodes.Count; $j++) {",
        "    $nd = $nodes.Item($j)",
        "    $nm = $nd.Current.Name",
        "    if (-not $nm) { continue }",
        "    $nl = $nm.ToLowerInvariant()",
        "    if ($nl.Contains('hepsini kabul')) { $btn = $nd; break }",
        "  }",
        "}",
        "if (-not $btn) { Write-Output 'YOK'; exit }",
        "$pat = $null",
        "try { $pat = $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern) } catch { $pat = $null }",
        "if ($pat) { $pat.Invoke(); Start-Sleep -Milliseconds 400; Write-Output 'KAPATILDI'; exit }",
        "Write-Output 'HATA'",
      ].join("; "),
    );
    if (cikti === "KAPATILDI" || cikti === "YOK") return cikti;
    return "HATA";
  } catch {
    return "HATA";
  }
}

/**
 * Gizlilik / çerez banner'ı açıksa «Hepsini kabul et» ile kapat (loglu, mock'ta atlar).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} [etiket]
 * @returns {"KAPATILDI"|"YOK"|"HATA"}
 */
export function mikroJumpGizlilikBanneriVarsaKapat(cfg, etiket = "") {
  if (mikroJumpMockAktifMi()) return "YOK";
  const sonuc = mikroJumpGizlilikBanneriniKapat(cfg);
  if (sonuc === "KAPATILDI") {
    console.log(
      `[mikro-jump-ac] Gizlilik/çerez banner kapatıldı (Hepsini kabul et)${etiket ? ` — ${etiket}` : ""}.`,
    );
  } else if (sonuc === "HATA") {
    console.warn(
      "[mikro-jump-ac] Gizlilik/çerez banner tespit edildi ama kapatılamadı (buton bulunamadı / invoke edilemedi).",
    );
  }
  return sonuc;
}

/**
 * «Mikro'dan haberler..» popup'ı açık mı? (Win32 başlık + UIA yedek)
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} [asama] log etiketi
 * @returns {boolean}
 */
export function mikroJumpHaberlerPopupVarMi(cfg, asama = "") {
  const t = mikroJumpHaberlerPopupTani(cfg, asama || "varMi");
  return t.var === "1";
}

/**
 * Haberler popup: tanı → odak → ortasına tık → Alt+F4 / Esc (her adım loglanır).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {Promise<"KAPATILDI"|"YOK"|"HATA">}
 */
export async function mikroJumpHaberlerPopupunuKapat(cfg) {
  const adEsc = cfg.processName.replace(/'/g, "''");
  haberLog("—— kapatma başlıyor ——");
  const once = mikroJumpHaberlerPopupTani(cfg, "kapat-öncesi");
  if (once.var !== "1") {
    haberLog("sonuç: YOK (popup yok)");
    return "YOK";
  }

  /**
   * @param {'AltF4'|'Esc'} tus
   * @param {string} denemeAdi
   */
  function kapatBetigi(tus, denemeAdi) {
    return [
      "$ErrorActionPreference = 'Stop'",
      PS_ENUM_HABER_ENSURE,
      PS_WIN_FOCUS_ENSURE,
      PS_KEYS_ALT_E_ENSURE,
      PS_MOUSE_SOL_TIK_ENSURE,
      "Add-Type -AssemblyName System.Windows.Forms",
      "Add-Type -AssemblyName UIAutomationClient",
      "Add-Type -AssemblyName UIAutomationTypes",
      `$procs = @(Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue)`,
      "if (-not $procs -or $procs.Count -lt 1) { Write-Output 'KAPAT_LOG|durum=YOK|neden=process_yok'; exit }",
      "$pids = @($procs | ForEach-Object { [int]$_.Id })",
      "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[string]$pp.Id] = $true }",
      "$h = [IntPtr]::Zero",
      "$yontem = 'yok'",
      "$baslik = ''",
      "$cx = 0; $cy = 0",
      "$h = [IvmeEnumHaber]::Bul($pids)",
      "if ($h -ne [IntPtr]::Zero) {",
      "  $yontem = 'enum_hwnd'",
      "  $sb = New-Object System.Text.StringBuilder 512",
      "  [void][IvmeEnumHaber]::GetWindowText($h, $sb, 512)",
      "  $baslik = $sb.ToString()",
      "  $merkez = [IvmeEnumHaber]::Merkez($h)",
      "  if ($merkez -and $merkez.Contains(',')) { $par=$merkez.Split(','); $cx=[int]$par[0]; $cy=[int]$par[1] }",
      "}",
      "if ($h -eq [IntPtr]::Zero) {",
      "  $root = [System.Windows.Automation.AutomationElement]::RootElement",
      "  $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)",
      "  for ($i = 0; $i -lt $wins.Count -and $yontem -eq 'yok'; $i++) {",
      "    $w = $wins.Item($i)",
      "    if (-not $pidSet.ContainsKey([string]$w.Current.ProcessId)) { continue }",
      "    $bn = ([string]$w.Current.Name).ToLowerInvariant()",
      "    try { $wh = [int64]$w.Current.NativeWindowHandle } catch { $wh = 0 }",
      "    if (($bn.Contains('haberler') -or ($bn.Contains('mikro') -and $bn.Contains('haber'))) -and $wh -ne 0) {",
      "      $h = [IntPtr]$wh; $yontem = 'uia_top_hwnd'; $baslik = [string]$w.Current.Name",
      "      $merkez = [IvmeEnumHaber]::Merkez($h)",
      "      if ($merkez -and $merkez.Contains(',')) { $par=$merkez.Split(','); $cx=[int]$par[0]; $cy=[int]$par[1] }",
      "      break",
      "    }",
      "    $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
      "    $ust = [Math]::Min($nodes.Count, 500)",
      "    for ($j = 0; $j -lt $ust; $j++) {",
      "      $nd = $nodes.Item($j)",
      "      $nm = [string]$nd.Current.Name",
      "      if (-not $nm) { continue }",
      "      $nmL = $nm.ToLowerInvariant()",
      "      if ($nmL.Contains('guncelle') -or $nmL.Contains('güncelle')) { continue }",
      "      if (-not ($nmL.Contains('haberler') -or ($nmL.Contains('mikro') -and $nmL.Contains('haber')))) { continue }",
      "      $baslik = $nm",
      "      try { $nh = [int64]$nd.Current.NativeWindowHandle } catch { $nh = 0 }",
      "      $rect = $nd.Current.BoundingRectangle",
      "      if ($nh -ne 0) {",
      "        $h = [IntPtr]$nh; $yontem = 'uia_desc_hwnd'",
      "        $merkez = [IvmeEnumHaber]::Merkez($h)",
      "        if ($merkez -and $merkez.Contains(',')) { $par=$merkez.Split(','); $cx=[int]$par[0]; $cy=[int]$par[1] }",
      "      } elseif ($rect.Width -gt 20 -and $rect.Height -gt 20) {",
      "        $yontem = 'uia_desc_rect'",
      "        $cx = [int]($rect.X + $rect.Width / 2)",
      "        $cy = [int]($rect.Y + $rect.Height / 2)",
      "      }",
      "      break",
      "    }",
      "  }",
      "}",
      "if ($yontem -eq 'yok') {",
      "  $scr = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds",
      "  $cx = [int]($scr.X + $scr.Width / 2)",
      "  $cy = [int]($scr.Y + $scr.Height / 2)",
      "  $yontem = 'ekran_ortasi_yedek'",
      "}",
      "if ($cx -eq 0 -and $cy -eq 0) {",
      "  $scr = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds",
      "  $cx = [int]($scr.X + $scr.Width / 2)",
      "  $cy = [int]($scr.Y + $scr.Height / 2)",
      "}",
      "if ($h -ne [IntPtr]::Zero) { [IvmeWinFocus]::Odakla($h); Start-Sleep -Milliseconds 280 }",
      "[IvmeMouse]::EkrandaSolTik($cx, $cy)",
      "Start-Sleep -Milliseconds 200",
      "if ($h -ne [IntPtr]::Zero) { [IvmeWinFocus]::Odakla($h); Start-Sleep -Milliseconds 120 }",
      tus === "Esc" ? "[IvmeKeys]::EscTus()" : "[IvmeKeys]::AltF4()",
      "Start-Sleep -Milliseconds 550",
      `Write-Output ('KAPAT_LOG|durum=OK|deneme=${denemeAdi}|tus=${tus}|yontem=' + $yontem + '|hwnd=' + [string]([int64]$h) + '|baslik=' + ($baslik -replace '[\\|\\r\\n]', ' ') + '|tik=' + $cx + ',' + $cy)`,
    ].join("; ");
  }

  /** @param {string} cikti */
  function kapatLogYaz(cikti) {
    const ham = String(cikti ?? "").trim();
    const satir =
      ham
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .reverse()
        .find((s) => s.startsWith("KAPAT_LOG|")) || ham;
    haberLog(`PS kapat çıktı: ${satir}`);
    return satir;
  }

  try {
    haberLog("deneme-1: HWND/UIA bul → tık → Alt+F4");
    let cikti = powershellCalistir(kapatBetigi("AltF4", "1-AltF4"));
    kapatLogYaz(cikti);

    for (let i = 0; i < 6; i++) {
      const kontrol = mikroJumpHaberlerPopupTani(cfg, `doğrula-1.${i + 1}`);
      if (kontrol.var !== "1") {
        haberLog(`sonuç: KAPATILDI (deneme-1 sonrası, doğrula ${i + 1})`);
        return "KAPATILDI";
      }
      await bekle(220);
    }

    haberLog("deneme-2: hâlâ açık → Esc");
    cikti = powershellCalistir(kapatBetigi("Esc", "2-Esc"));
    kapatLogYaz(cikti);
    await bekle(350);
    {
      const kontrol = mikroJumpHaberlerPopupTani(cfg, "doğrula-2");
      if (kontrol.var !== "1") {
        haberLog("sonuç: KAPATILDI (deneme-2 Esc sonrası)");
        return "KAPATILDI";
      }
    }

    haberLog("deneme-3: hâlâ açık → tekrar Alt+F4");
    cikti = powershellCalistir(kapatBetigi("AltF4", "3-AltF4"));
    kapatLogYaz(cikti);
    await bekle(400);
    const son = mikroJumpHaberlerPopupTani(cfg, "doğrula-son");
    if (son.var !== "1") {
      haberLog("sonuç: KAPATILDI (deneme-3 sonrası)");
      return "KAPATILDI";
    }
    haberLog("sonuç: HATA (3 denemeden sonra hâlâ açık)");
    return "HATA";
  } catch (e) {
    haberLog(`sonuç: HATA (exception: ${e?.message || e})`);
    return "HATA";
  }
}

/**
 * Haberler popup açıksa kapat; sonra ana Jump penceresini öne alıp akışa devam et.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} [etiket]
 * @returns {Promise<"KAPATILDI"|"YOK"|"HATA">}
 */
export async function mikroJumpHaberlerPopupVarsaKapat(cfg, etiket = "") {
  if (mikroJumpMockAktifMi()) {
    haberLog(`atlandı (MOCK)${etiket ? ` — ${etiket}` : ""}`);
    return "YOK";
  }
  haberLog(`—— kontrol${etiket ? ` @ ${etiket}` : ""} ——`);
  const tani = mikroJumpHaberlerPopupTani(cfg, etiket || "kontrol");
  if (tani.var !== "1") {
    haberLog(`popup yok${etiket ? ` (${etiket})` : ""} → devam`);
    return "YOK";
  }
  haberLog(
    `popup VAR → kapatılacak (yöntem adayı=${tani.yontem}, hwnd=${tani.hwnd})${etiket ? ` @ ${etiket}` : ""}`,
  );
  const sonuc = await mikroJumpHaberlerPopupunuKapat(cfg);
  if (sonuc === "KAPATILDI") {
    haberLog(`kapatıldı OK${etiket ? ` — ${etiket}` : ""}`);
    const odak = await mikroJumpPencereyiOneGetirRetry(cfg.processName, 8, 300);
    haberLog(`ana Jump odak sonucu: ${odak} — işleme devam`);
    await bekle(500);
  } else if (sonuc === "HATA") {
    haberLog(
      `kapatılamadı (HATA)${etiket ? ` — ${etiket}` : ""} → ana pencere öne alınıp devam denenecek`,
    );
    await mikroJumpPencereyiOneGetirRetry(cfg.processName, 5, 300);
    await bekle(300);
  }
  return sonuc;
}

/**
 * Açılışta bazen gelen «Sürüm Yenilikleri» (17.07c vb.) penceresi açık mı?
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
function mikroJumpSurumYenilikleriVarMi(cfg) {
  const adEsc = cfg.processName.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
        "if (-not $procs) { Write-Output '0'; exit }",
        "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[string]$pp.Id] = $true }",
        "$root = [System.Windows.Automation.AutomationElement]::RootElement",
        "$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)",
        "for ($i = 0; $i -lt $wins.Count; $i++) {",
        "  $w = $wins.Item($i)",
        "  $winPid = [string]$w.Current.ProcessId",
        "  if (-not $pidSet.ContainsKey($winPid)) { continue }",
        "  $baslik = [string]$w.Current.Name",
        "  $blBaslik = $baslik.ToLowerInvariant()",
        "  if ($blBaslik.Contains('sürüm yenilik') -or $blBaslik.Contains('surum yenilik')) { Write-Output '1'; exit }",
        "  $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
        "  $metin = $baslik",
        "  $ust = [Math]::Min($nodes.Count, 180)",
        "  for ($j = 0; $j -lt $ust; $j++) { $n = $nodes.Item($j).Current.Name; if ($n) { $metin += ' ' + $n } }",
        "  $bl = $metin.ToLowerInvariant()",
        "  if ($bl.Contains('sürüm yenilikleri') -or $bl.Contains('surum yenilikleri')) { Write-Output '1'; exit }",
        "  if ($bl.Contains('yenilikler') -and $bl.Contains('kılavuz') -and ($bl.Contains('sürüm') -or $bl.Contains('surum'))) { Write-Output '1'; exit }",
        "}",
        "Write-Output '0'",
      ].join("; "),
    );
    return cikti === "1";
  } catch {
    return false;
  }
}

/**
 * Giriş sonrası «X.YYz Sürümü Yayınlandı / yeniliklerini incelemek ister misiniz?»
 * Evet/Hayır dialogu (sürüm numarası değişebilir).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
function mikroJumpSurumSorusuVarMi(cfg) {
  const adEsc = cfg.processName.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
        "if (-not $procs) { Write-Output '0'; exit }",
        "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[string]$pp.Id] = $true }",
        "$root = [System.Windows.Automation.AutomationElement]::RootElement",
        "$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)",
        "for ($i = 0; $i -lt $wins.Count; $i++) {",
        "  $w = $wins.Item($i)",
        "  $winPid = [string]$w.Current.ProcessId",
        "  if (-not $pidSet.ContainsKey($winPid)) { continue }",
        "  $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
        "  $metin = [string]$w.Current.Name",
        "  $ust = [Math]::Min($nodes.Count, 120)",
        "  for ($j = 0; $j -lt $ust; $j++) { $n = $nodes.Item($j).Current.Name; if ($n) { $metin += ' ' + $n } }",
        "  $bl = $metin.ToLowerInvariant()",
        "  $evet = $bl.Contains('evet')",
        "  $hayir = $bl.Contains('hayır') -or $bl.Contains('hayir')",
        "  if (-not ($evet -and $hayir)) { continue }",
        "  $yayin = $bl.Contains('yayınlandı') -or $bl.Contains('yayinlandi') -or $bl.Contains('yayınlandi')",
        "  $incele = $bl.Contains('incelemek ister') -or $bl.Contains('yeniliklerini incele')",
        "  $surum = $bl.Contains('sürüm') -or $bl.Contains('surum')",
        "  if ($surum -and ($yayin -or $incele)) { Write-Output '1'; exit }",
        "}",
        "Write-Output '0'",
      ].join("; "),
    );
    return cikti === "1";
  } catch {
    return false;
  }
}

/**
 * Sürüm sorusu dialogunda odak varsayılan «Evet»te; Tab → «Hayır», Enter ile kapat.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {Promise<"KAPATILDI"|"YOK"|"HATA">}
 */
async function mikroJumpSurumSorusunuKapat(cfg) {
  if (!mikroJumpSurumSorusuVarMi(cfg)) return "YOK";
  const tusSonuc = mikroJumpOdaklaVeTusGonder(cfg, "{TAB}{ENTER}");
  if (tusSonuc !== "OK") return "HATA";
  for (let i = 0; i < 10; i++) {
    await bekle(250);
    if (!mikroJumpSurumSorusuVarMi(cfg)) return "KAPATILDI";
  }
  // Bazı kurulumlarda odak sırası ters olabilir: doğrudan Hayır butonuna tıkla.
  const tik = mikroJumpSurumSorusuHayirTikla(cfg);
  if (tik === "KAPATILDI") return "KAPATILDI";
  return "HATA";
}

/**
 * «Hayır» butonunu UI Automation ile bulup Invoke et.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {"KAPATILDI"|"YOK"|"HATA"}
 */
function mikroJumpSurumSorusuHayirTikla(cfg) {
  if (!mikroJumpSurumSorusuVarMi(cfg)) return "YOK";
  const adEsc = cfg.processName.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        "$ErrorActionPreference = 'Stop'",
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
        "if (-not $procs) { Write-Output 'YOK'; exit }",
        "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[string]$pp.Id] = $true }",
        "$root = [System.Windows.Automation.AutomationElement]::RootElement",
        "$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)",
        "$btn = $null",
        "for ($i = 0; $i -lt $wins.Count -and -not $btn; $i++) {",
        "  $w = $wins.Item($i)",
        "  $winPid = [string]$w.Current.ProcessId",
        "  if (-not $pidSet.ContainsKey($winPid)) { continue }",
        "  $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
        "  $metin = ''",
        "  for ($j = 0; $j -lt $nodes.Count; $j++) { $n = $nodes.Item($j).Current.Name; if ($n) { $metin += ' ' + $n } }",
        "  $bl = $metin.ToLowerInvariant()",
        "  $yayin = $bl.Contains('yayınlandı') -or $bl.Contains('yayinlandi')",
        "  $incele = $bl.Contains('incelemek ister') -or $bl.Contains('yeniliklerini incele')",
        "  $surum = $bl.Contains('sürüm') -or $bl.Contains('surum')",
        "  if (-not ($surum -and ($yayin -or $incele))) { continue }",
        "  for ($j = 0; $j -lt $nodes.Count; $j++) {",
        "    $nd = $nodes.Item($j)",
        "    $nm = $nd.Current.Name",
        "    if (-not $nm) { continue }",
        "    $nl = $nm.ToLowerInvariant().Trim()",
        "    if ($nl -eq 'hayır' -or $nl -eq 'hayir') { $btn = $nd; break }",
        "  }",
        "}",
        "if (-not $btn) { Write-Output 'YOK'; exit }",
        "$pat = $null",
        "try { $pat = $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern) } catch { $pat = $null }",
        "if ($pat) { $pat.Invoke(); Start-Sleep -Milliseconds 300; Write-Output 'KAPATILDI'; exit }",
        "Write-Output 'HATA'",
      ].join("; "),
    );
    if (cikti === "KAPATILDI" || cikti === "YOK") return cikti;
    return "HATA";
  } catch {
    return "HATA";
  }
}

/**
 * Sürüm sorusu açıksa Tab+Enter (Hayır) ile kapat.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} [etiket]
 * @returns {Promise<"KAPATILDI"|"YOK"|"HATA">}
 */
async function mikroJumpSurumSorusuVarsaKapat(cfg, etiket = "") {
  if (mikroJumpMockAktifMi()) return "YOK";
  const sonuc = await mikroJumpSurumSorusunuKapat(cfg);
  if (sonuc === "KAPATILDI") {
    console.log(
      `[mikro-jump-ac] Sürüm sorusu kapatıldı (Tab+Enter → Hayır)${etiket ? ` — ${etiket}` : ""}.`,
    );
  } else if (sonuc === "HATA") {
    console.warn(
      "[mikro-jump-ac] Sürüm sorusu (Yayınlandı / incelemek ister misiniz?) kapatılamadı.",
    );
  }
  return sonuc;
}

/**
 * Sürüm yenilikleri penceresini ESC ile kapat.
 * Space KULLANILMAZ — Space ana ekranda program araması / gelen faturalarda tarih
 * odağını bozar.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {Promise<"KAPATILDI"|"YOK"|"HATA">}
 */
async function mikroJumpSurumYenilikleriniKapat(cfg) {
  if (!mikroJumpSurumYenilikleriVarMi(cfg)) return "YOK";
  // Hedef (Gelen faturalar) açıksa Space/ESC buraya basılmasın.
  if (mikroJumpHedefEkrandaMi(cfg)) return "YOK";
  mikroJumpEscGonder();
  for (let i = 0; i < 10; i++) {
    await bekle(250);
    if (!mikroJumpSurumYenilikleriVarMi(cfg)) return "KAPATILDI";
  }
  mikroJumpEscGonder();
  await bekle(400);
  if (!mikroJumpSurumYenilikleriVarMi(cfg)) return "KAPATILDI";
  return "HATA";
}

/**
 * Sürüm yenilikleri açıksa ESC ile kapat (loglu, mock'ta atlar).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} [etiket]
 * @returns {Promise<"KAPATILDI"|"YOK"|"HATA">}
 */
async function mikroJumpSurumYenilikleriVarsaKapat(cfg, etiket = "") {
  if (mikroJumpMockAktifMi()) return "YOK";
  const sonuc = await mikroJumpSurumYenilikleriniKapat(cfg);
  if (sonuc === "KAPATILDI") {
    console.log(
      `[mikro-jump-ac] Sürüm yenilikleri penceresi kapatıldı (ESC)${etiket ? ` — ${etiket}` : ""}.`,
    );
  } else if (sonuc === "HATA") {
    console.warn(
      "[mikro-jump-ac] Sürüm yenilikleri tespit edildi ama kapatılamadı; 360025 yine de denenecek.",
    );
  }
  return sonuc;
}

/**
 * Açılışta Space/360025 tuşlarını çalan popup'ları kapat.
 * Gelen faturalar (hedef) ekranındayken hiçbir şey basılmaz.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {string} [etiket]
 */
async function mikroJumpAcilisEngelleriniKapat(cfg, etiket = "") {
  // Haberler popup ana/hedef fark etmeksizin Space/tuşları çalabilir — önce kapat.
  await mikroJumpHaberlerPopupVarsaKapat(cfg, etiket);
  if (mikroJumpHedefEkrandaMi(cfg)) {
    console.log(
      `[mikro-jump-ac] açılış engeli atlandı (Gelen faturalar açık)${etiket ? ` — ${etiket}` : ""}.`,
    );
    return;
  }
  // Önce Evet/Hayır sürüm sorusu (giriş sonrası), sonra tam yenilikler ekranı.
  await mikroJumpSurumSorusuVarsaKapat(cfg, etiket);
  if (mikroJumpHedefEkrandaMi(cfg)) return;
  mikroJumpAnimsaticiVarsaKapat(cfg, etiket);
  if (mikroJumpHedefEkrandaMi(cfg)) return;
  mikroJumpGizlilikBanneriVarsaKapat(cfg, etiket);
  if (mikroJumpHedefEkrandaMi(cfg)) return;
  await mikroJumpHaberlerPopupVarsaKapat(cfg, etiket);
  if (mikroJumpHedefEkrandaMi(cfg)) return;
  await mikroJumpSurumYenilikleriVarsaKapat(cfg, etiket);
}

/**
 * Mikro Jump şu an hangi aşamada?
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {MikroJumpAsama}
 */
export function mikroJumpAsamaTespit(cfg) {
  if (!mikroJumpCalisiyorMu(cfg.processName)) return "kapali";
  if (mikroJumpHedefEkrandaMi(cfg)) return "hedef_ekran";
  if (mikroJumpAnaEkrandaMi(cfg)) return "ana_ekran";
  if (mikroJumpSurumSorusuVarMi(cfg)) return "ana_ekran";
  if (mikroJumpSurumYenilikleriVarMi(cfg)) return "ana_ekran";
  if (mikroJumpHaberlerPopupVarMi(cfg)) return "ana_ekran";
  if (mikroJumpSupervisorUyarisiVarMi(cfg)) return "supervisor_uyari";
  if (mikroJumpYukleniyorMu(cfg)) return "yukleniyor";
  if (mikroJumpGirisEkraniHazirMi(cfg)) return "giris_formu";
  const { pencereVar } = mikroJumpPencereBilgisi(cfg.processName);
  if (!pencereVar && mikroJumpTumPencereBasliklari(cfg.processName).length === 0) {
    return "pencere_yok";
  }
  return "bilinmiyor";
}

/**
 * Supervisor çakışma uyarısı çıkmışsa: dialog penceresini odakla, ekranın tam
 * ortasına sol tıkla, ardından Enter (varsayılan «Tamam» tetiklenir).
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @returns {"ONAYLANDI"|"YOK"|"HATA"}
 */
function mikroJumpCakismaUyarisiniOnayla(cfg) {
  if (!mikroJumpSupervisorUyarisiVarMi(cfg)) return "YOK";
  const adEsc = cfg.processName.replace(/'/g, "''");
  try {
    const cikti = powershellCalistir(
      [
        "$ErrorActionPreference = 'Stop'",
        PS_WIN_FOCUS_ENSURE,
        PS_KEYS_ALT_E_ENSURE,
        PS_MOUSE_SOL_TIK_ENSURE,
        "Add-Type -AssemblyName System.Windows.Forms",
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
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
        "Start-Sleep -Milliseconds 250",
        "$scr = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds",
        "$cx = [int]($scr.X + $scr.Width / 2)",
        "$cy = [int]($scr.Y + $scr.Height / 2)",
        "[IvmeMouse]::EkrandaSolTik($cx, $cy)",
        "Start-Sleep -Milliseconds 250",
        "[IvmeKeys]::EnterTus()",
        "Start-Sleep -Milliseconds 400",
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
 * Mikro Jump süreçlerini tamamen kapat (Stop-Process -Force) ve kapandığını doğrula.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {number} [beklemeSn]
 * @returns {Promise<boolean>}
 */
export async function mikroJumpTamamenKapat(cfg, beklemeSn = 15) {
  if (mikroJumpMockAktifMi()) {
    console.log("[mikro-jump-ac][MOCK] Mikro kapatma atlandı");
    return true;
  }
  const adEsc = cfg.processName.replace(/'/g, "''");
  console.log(`[mikro-jump-ac] Mikro Jump kapatılıyor (Stop-Process -Force)…`);
  try {
    powershellCalistir(
      `Stop-Process -Name '${adEsc}' -Force -ErrorAction SilentlyContinue`,
    );
  } catch {
    /* süreç zaten yoksa yoksay */
  }
  const adimMs = 500;
  const denemeSayisi = Math.ceil((beklemeSn * 1000) / adimMs);
  for (let i = 0; i < denemeSayisi; i++) {
    await bekle(adimMs);
    if (!mikroJumpCalisiyorMu(cfg.processName)) {
      console.log("[mikro-jump-ac] Mikro Jump kapandı.");
      return true;
    }
  }
  return !mikroJumpCalisiyorMu(cfg.processName);
}

/**
 * Giriş formuna kullanıcı / şifre / veritabanı gönder.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
async function mikroJumpGirisBilgileriniGonder(cfg) {
  const odak = await mikroJumpPencereyiOneGetirRetry(cfg.processName, 15, 500);
  if (odak === "NO_PROCESS") {
    return { durum: "hata", mesaj: "Mikro Jump süreci bulunamadı." };
  }
  if (odak !== "OK") {
    console.warn(
      "[mikro-jump-ac] odak alınamadı; tuş gönderimi yine de deneniyor…",
    );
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
    return { durum: "hata", mesaj: `Şifre gönderilemedi (${sifreSonuc}).` };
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
  return { durum: "ok" };
}

/**
 * Ana ekran gelene kadar bekle; Supervisor / sürüm popup'larını kapat.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 */
async function mikroJumpAnaEkranaKadarBekle(cfg) {
  if (mikroJumpAnaEkrandaMi(cfg)) {
    const baslik = mikroJumpAnaPencereBasligi(cfg.processName);
    console.log(
      `[mikro-jump-ac] ana ekran zaten açık: «${(baslik || "—").slice(0, 100)}»`,
    );
    return { durum: "ok", baslik };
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
      // Giriş sonrası sürüm sorusu (Evet/Hayır) önce kapatılsın.
      const surumSoru = await mikroJumpSurumSorusuVarsaKapat(
        cfg,
        "ana ekran beklenirken",
      );
      if (surumSoru === "KAPATILDI") {
        sonUyariEnterMs = simdi;
        continue;
      }

      const uyariSonuc = mikroJumpCakismaUyarisiniOnayla(cfg);
      if (uyariSonuc === "ONAYLANDI") {
        sonUyariEnterMs = simdi;
        if (mikroJumpSupervisorUyarisiVarMi(cfg)) {
          console.warn(
            "[mikro-jump-ac] Supervisor uyarısı hâlâ açık; Tamam tıklaması etkisiz olabilir.",
          );
        } else {
          console.log("[mikro-jump-ac] Supervisor uyarısı onaylandı (Tamam).");
        }
      } else if (uyariSonuc === "HATA") {
        console.warn("[mikro-jump-ac] Supervisor «Tamam» butonu bulunamadı veya tıklanamadı.");
      } else {
        const engel = await mikroJumpAcilisEngelleriniKapat(
          cfg,
          "ana ekran beklenirken",
        );
        void engel;
        // Haberler vb. kapandıysa ana Jump odaklanmış olmalı — hemen tekrar bak.
        if (mikroJumpAnaEkrandaMi(cfg)) {
          const baslik = mikroJumpAnaPencereBasligi(cfg.processName);
          console.log(
            `[mikro-jump-ac] ana ekran engel sonrası hazır: «${(baslik || "—").slice(0, 100)}»`,
          );
          return { durum: "ok", baslik };
        }
      }
    }
    if (mikroJumpAnaEkrandaMi(cfg)) {
      const baslik = mikroJumpAnaPencereBasligi(cfg.processName);
      console.log(
        `[mikro-jump-ac] ana ekran geldi: «${(baslik || "—").slice(0, 100)}»`,
      );
      return { durum: "ok", baslik };
    }
  }

  const sonBaslik = mikroJumpAnaPencereBasligi(cfg.processName);
  return {
    durum: "zaman_asimi",
    mesaj:
      `Ana ekran ${cfg.anaEkranTimeoutSn} sn içinde doğrulanamadı. ` +
      `Son pencere başlığı: «${sonBaslik || "—"}».`,
    baslik: sonBaslik,
  };
}

/**
 * Space + program kodu ile hedef ekranı aç ve doğrula.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {{ gibIlkTarih?: string, gibSonTarih?: string, faturaBelgeNo?: string } | null} [gorev]
 * @param {{ paralel?: boolean, gorevId?: string }} [secenekler]
 */
async function mikroJumpHedefEkraniAcVeBekle(cfg, gorev = null, secenekler = {}) {
  if (mikroJumpHedefEkrandaMi(cfg)) {
    const eslesme = mikroJumpHedefEkranIcerikEslesmesi(cfg);
    const ozet = eslesme || cfg.hedefProgramKodu;
    console.log(`[mikro-jump-ac] hedef ekran zaten açık (UI: ${ozet})`);
    return await mikroJumpHedefSonrasiTamamla(
      cfg,
      {
        durum: "giris_tamam",
        mesaj: `Hedef ekran zaten açık (UI: ${ozet})`,
        baslik: mikroJumpAnaPencereBasligi(cfg.processName),
        hedefEslesme: ozet,
      },
      gorev,
      secenekler,
    );
  }

  const acSonuc = await mikroJumpGelenFaturalarEkraniniSpaceIleAc(cfg, {
    ilkAcilis: true,
  });
  if (acSonuc.durum !== "giris_tamam") {
    return {
      durum: acSonuc.durum === "zaman_asimi" ? "zaman_asimi" : "hata",
      mesaj: acSonuc.mesaj || "Hedef ekran açılamadı.",
      baslik: mikroJumpAnaPencereBasligi(cfg.processName),
    };
  }

  return await mikroJumpHedefSonrasiTamamla(
    cfg,
    {
      durum: "giris_tamam",
      mesaj: acSonuc.mesaj || "Hedef ekran geldi",
      baslik: mikroJumpAnaPencereBasligi(cfg.processName),
      hedefEslesme: acSonuc.hedefEslesme,
    },
    gorev,
    secenekler,
  );
}

/**
 * Mevcut aşamayı tespit edip kaldığı yerden devam et.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {{ gibIlkTarih?: string, gibSonTarih?: string, faturaBelgeNo?: string } | null} [gorev]
 * @param {{ paralel?: boolean, topluBaglama?: boolean, gorevId?: string }} [secenekler]
 */
export async function mikroJumpTamAkis(cfg, gorev = null, secenekler = {}) {
  const jumpGorev =
    secenekler.paralel || secenekler.topluBaglama
      ? null
      : (gorev ?? mikroJumpGorevArgvOku());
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

  if (!mikroJumpMockAktifMi() && !mikroJumpCalisiyorMu(cfg.processName)) {
    return { durum: "hata", mesaj: "Mikro Jump çalışmıyor; önce uygulamayı açın." };
  }

  if (mikroJumpMockAktifMi()) {
    console.log("[mikro-jump-ac][MOCK] giriş ve ana ekran atlandı");
    const ac = await mikroJumpGelenFaturalarEkraniniSpaceIleAc(cfg, {
      ilkAcilis: true,
    });
    if (ac.durum !== "giris_tamam") return ac;
    return await mikroJumpHedefSonrasiTamamla(
      cfg,
      {
        durum: "giris_tamam",
        mesaj: ac.mesaj || "MOCK tam akış",
        hedefEslesme: ac.hedefEslesme,
      },
      jumpGorev,
      secenekler,
    );
  }

  await mikroJumpPencereyiOneGetirRetry(cfg.processName, 8, 400);
  await mikroJumpAcilisEngelleriniKapat(cfg, "tam akış başlamadan");
  // Engeller (haberler vb.) sonrası odak ana Jump’ta kalsın.
  await mikroJumpPencereyiOneGetirRetry(cfg.processName, 6, 300);
  await bekle(350);

  let asama = mikroJumpAsamaTespit(cfg);
  console.log(
    `[mikro-jump-ac] mevcut aşama: ${asama} (${ASAMA_ETIKET[asama]})`,
  );
  const basliklar = mikroJumpTumPencereBasliklari(cfg.processName);
  if (basliklar.length) {
    console.log("  pencere başlıkları:", basliklar.join(" | "));
  }

  // Bilinmeyen ekran: önce bilinen engelleri bir kez daha kapatmayı dene
  // (çerez banner vb. ana ekranı maskeliyorsa yeniden başlatmaya gerek kalmaz).
  if (asama === "bilinmiyor") {
    await mikroJumpAcilisEngelleriniKapat(
      cfg,
      "bilinmiyor sonrası ikinci deneme",
    );
    asama = mikroJumpAsamaTespit(cfg);
    console.log(
      `[mikro-jump-ac] bilinmiyor sonrası yeniden aşama: ${asama} (${ASAMA_ETIKET[asama]})`,
    );
  }

  // Bilinmeyen ekran: güvenli toparlama için Mikro'yu tamamen kapatıp yeniden aç.
  if (asama === "bilinmiyor") {
    const yenidenBaslatmaSayisi = Number(secenekler._yenidenBaslatmaSayisi || 0);
    const guncelBasliklar = mikroJumpTumPencereBasliklari(cfg.processName);
    const bilinmeyenBaslik =
      guncelBasliklar[0] ||
      basliklar[0] ||
      mikroJumpAnaPencereBasligi(cfg.processName) ||
      "—";
    if (yenidenBaslatmaSayisi >= 2) {
      return {
        durum: "hata",
        mesaj:
          `Bilinmeyen ekran ${yenidenBaslatmaSayisi} kez Mikro yeniden başlatılmasına ` +
          `rağmen aşılamadı; manuel kontrol gerekiyor. Pencere: «${bilinmeyenBaslik}».`,
        baslik: bilinmeyenBaslik,
        asama,
      };
    }
    console.warn(
      `[mikro-jump-ac] Bilinmeyen ekran tespit edildi («${bilinmeyenBaslik}») — Mikro tamamen kapatılıp yeniden açılacak ` +
        `(deneme ${yenidenBaslatmaSayisi + 1}/2).`,
    );
    const kapatildi = await mikroJumpTamamenKapat(cfg);
    if (!kapatildi) {
      return {
        durum: "hata",
        mesaj: "Bilinmeyen ekran sonrası Mikro Jump kapatılamadı.",
        asama,
      };
    }
    await bekle(2000);
    const baslatildi = await mikroJumpBaslatVeDogrula(cfg, 25);
    if (!baslatildi) {
      return {
        durum: "hata",
        mesaj: "Bilinmeyen ekran sonrası Mikro Jump yeniden başlatılamadı.",
        asama,
      };
    }
    console.log(
      "[mikro-jump-ac] Mikro yeniden açıldı; tam akış baştan çalıştırılıyor.",
    );
    return await mikroJumpTamAkis(cfg, gorev, {
      ...secenekler,
      _yenidenBaslatmaSayisi: yenidenBaslatmaSayisi + 1,
    });
  }

  if (asama === "hedef_ekran") {
    console.log(
      "[mikro-jump-ac] Gelen faturalar ekranı zaten açık — önce ekran ortasına tıklanıp ESC ile kapatılacak, sonra space + 360025 ile temiz yeniden açılacak.",
    );
    const tik = mikroJumpHedefPencereOrtasinaTikla(cfg);
    if (tik !== "OK") {
      console.warn(
        `[mikro-jump-ac] Gelen faturalar ekranı ortasına tıklanamadı (${tik}); ESC yine de denenecek.`,
      );
    }
    await bekle(300);
    const esc = mikroJumpEscGonder();
    if (esc !== "OK") {
      console.warn(
        `[mikro-jump-ac] ESC gönderilemedi (${esc}); mevcut açık ekranla devam edilecek.`,
      );
    }
    await bekle(cfg.adimArasiMs);

    // ESC sonrası ana ekrana dönüşü bekle (en fazla ~6 sn).
    let anaHazir = mikroJumpAnaEkrandaMi(cfg);
    for (let i = 0; i < 12 && !anaHazir; i++) {
      await bekle(500);
      anaHazir = mikroJumpAnaEkrandaMi(cfg);
    }
    if (!anaHazir) {
      console.warn(
        "[mikro-jump-ac] ESC sonrası ana ekran doğrulanamadı; yine de yeniden açma denenecek.",
      );
    }

    const yenidenAc = await mikroJumpGelenFaturalarEkraniniSpaceIleAc(cfg, {
      ilkAcilis: false,
      zorlaAc: true,
    });
    if (yenidenAc.durum !== "giris_tamam") {
      return {
        durum: yenidenAc.durum === "zaman_asimi" ? "zaman_asimi" : "hata",
        mesaj:
          yenidenAc.mesaj ||
          "Gelen faturalar ekranı ESC sonrası temiz yeniden açılamadı.",
        baslik: mikroJumpAnaPencereBasligi(cfg.processName),
      };
    }

    return await mikroJumpHedefSonrasiTamamla(
      cfg,
      {
        durum: "giris_tamam",
        mesaj: yenidenAc.mesaj || "Gelen faturalar ekranı temiz yeniden açıldı.",
        baslik: mikroJumpAnaPencereBasligi(cfg.processName),
        hedefEslesme: yenidenAc.hedefEslesme,
        asama: "hedef_ekran",
      },
      jumpGorev,
      secenekler,
    );
  }

  if (asama === "ana_ekran") {
    console.log("[mikro-jump-ac] giriş atlandı — ana ekranda devam ediliyor.");
    return {
      ...(await mikroJumpHedefEkraniAcVeBekle(cfg, jumpGorev, secenekler)),
      asama: "ana_ekran",
    };
  }

  if (asama === "supervisor_uyari") {
    const uyari = mikroJumpCakismaUyarisiniOnayla(cfg);
    console.log(`[mikro-jump-ac] Supervisor uyarısı: ${uyari}`);
    await bekle(800);
    asama = mikroJumpAsamaTespit(cfg);
    console.log(
      `[mikro-jump-ac] uyarı sonrası aşama: ${asama} (${ASAMA_ETIKET[asama]})`,
    );
    if (asama === "hedef_ekran") {
      return await mikroJumpHedefSonrasiTamamla(
        cfg,
        {
          durum: "giris_tamam",
          mesaj: "Hedef ekran zaten açık (Supervisor sonrası).",
          asama,
        },
        jumpGorev,
        secenekler,
      );
    }
    if (asama === "ana_ekran") {
      return {
        ...(await mikroJumpHedefEkraniAcVeBekle(cfg, jumpGorev, secenekler)),
        asama,
      };
    }
  }

  const girisGerekli =
    asama === "giris_formu" ||
    asama === "yukleniyor" ||
    asama === "pencere_yok";

  if (girisGerekli) {
    if (asama === "yukleniyor" || asama === "pencere_yok") {
      const girisBek = await mikroJumpGirisEkraniBekle(cfg);
      if (girisBek.zatenAnaEkran) {
        console.log("[mikro-jump-ac] yükleme sırasında ana ekrana geçildi.");
        return {
          ...(await mikroJumpHedefEkraniAcVeBekle(cfg, jumpGorev, secenekler)),
          asama: "ana_ekran",
        };
      }
      if (!girisBek.ok) {
        return {
          durum: "hata",
          mesaj:
            `Giriş ekranı ${cfg.girisEkranTimeoutSn} sn içinde gelmedi. ` +
            `Son başlık: «${girisBek.baslik || "—"}»`,
          baslik: girisBek.baslik,
          asama,
        };
      }
    }

    if (mikroJumpAnaEkrandaMi(cfg)) {
      console.log("[mikro-jump-ac] giriş atlandı — ana ekrana ulaşıldı.");
    } else {
      const girisSonuc = await mikroJumpGirisBilgileriniGonder(cfg);
      if (girisSonuc.durum !== "ok") return { ...girisSonuc, asama };
    }
  }

  const anaSonuc = await mikroJumpAnaEkranaKadarBekle(cfg);
  if (anaSonuc.durum !== "ok") {
    return { ...anaSonuc, asama: mikroJumpAsamaTespit(cfg) };
  }

  return {
    ...(await mikroJumpHedefEkraniAcVeBekle(cfg, jumpGorev, secenekler)),
    asama: mikroJumpAsamaTespit(cfg),
  };
}

/** @deprecated mikroJumpTamAkis kullanın */
export async function mikroJumpGirisVeAnaEkranBekle(cfg) {
  return mikroJumpTamAkis(cfg);
}

/**
 * @param {{ zorla?: boolean }} [secenekler]
 */
export async function mikroJumpAcDeneme(secenekler = {}) {
  const cfg = yapilandirmaOku();
  const calisiyor = mikroJumpCalisiyorMu(cfg.processName);

  if (calisiyor && !secenekler.zorla) {
    const pencere = await mikroJumpPencereyiOneGetirRetry(cfg.processName, 6, 400);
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
    await mikroJumpPencereyiOneGetirRetry(cfg.processName, 4, 300);
  }

  if (mikroJumpCalisiyorMu(cfg.processName) && !secenekler.zorla) {
    const pencere = await mikroJumpPencereyiOneGetirRetry(cfg.processName, 6, 400);
    return {
      durum: pencere === "OK" ? "one_getirildi" : "zaten_acik",
      mesaj:
        pencere === "OK"
          ? `${cfg.processName} zaten çalışıyordu; pencere öne getirildi.`
          : `${cfg.processName} süreci çalışıyor; yeni örnek başlatılmadı.`,
      calisiyor: true,
      pencere,
    };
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

/**
 * Sadece-filtre modu: hedef ekrana geçip filtre/toplu bağlama döngüsünü çalıştır.
 * @param {ReturnType<typeof yapilandirmaOku>} cfg
 * @param {{ topluBaglama?: boolean, topluBaglamaListe?: Array<{ gibIlkTarih: string, gibSonTarih: string, faturaBelgeNo: string }> }} [secenekler]
 * @param {{ gibIlkTarih?: string, gibSonTarih?: string, faturaBelgeNo?: string } | null} [gorev]
 */
async function mikroJumpSadeceFiltreAkisi(cfg, secenekler = {}, gorev = null) {
  if (!mikroJumpMockAktifMi()) {
    if (!mikroJumpCalisiyorMu(cfg.processName)) {
      return { durum: "hata", mesaj: "Mikro Jump çalışmıyor." };
    }
    await mikroJumpPencereyiOneGetirRetry(cfg.processName, 6, 400);
    await mikroJumpAcilisEngelleriniKapat(cfg, "sadece-filtre başlamadan");
    const asama = mikroJumpAsamaTespit(cfg);
    console.log(
      `[mikro-jump-ac] sadece-filtre aşama: ${asama} (${ASAMA_ETIKET[asama]})`,
    );
    if (asama === "hedef_ekran") {
      console.log(
        "[mikro-jump-ac] Gelen faturalar ekranı zaten açık — önce ekran ortasına tıklanıp ESC ile kapatılacak, sonra space + 360025 ile temiz yeniden açılacak.",
      );
      const tik = mikroJumpHedefPencereOrtasinaTikla(cfg);
      if (tik !== "OK") {
        console.warn(
          `[mikro-jump-ac] Gelen faturalar ekranı ortasına tıklanamadı (${tik}); ESC yine de denenecek.`,
        );
      }
      await bekle(300);
      const esc = mikroJumpEscGonder();
      if (esc !== "OK") {
        console.warn(
          `[mikro-jump-ac] ESC gönderilemedi (${esc}); mevcut açık ekranla devam edilecek.`,
        );
      }
      await bekle(cfg.adimArasiMs);

      let anaHazir = mikroJumpAnaEkrandaMi(cfg);
      for (let i = 0; i < 12 && !anaHazir; i++) {
        await bekle(500);
        anaHazir = mikroJumpAnaEkrandaMi(cfg);
      }
      if (!anaHazir) {
        console.warn(
          "[mikro-jump-ac] ESC sonrası ana ekran doğrulanamadı; yine de yeniden açma denenecek.",
        );
      }

      const ac = await mikroJumpGelenFaturalarEkraniniSpaceIleAc(cfg, {
        ilkAcilis: false,
        zorlaAc: true,
      });
      if (ac.durum !== "giris_tamam") return ac;
    } else if (asama === "ana_ekran") {
      const ac = await mikroJumpGelenFaturalarEkraniniSpaceIleAc(cfg, {
        ilkAcilis: true,
      });
      if (ac.durum !== "giris_tamam") return ac;
    } else {
      return {
        durum: "hata",
        mesaj:
          `Sadece-filtre: hedef ekranda değilsiniz (${ASAMA_ETIKET[asama]}). ` +
          "Önce tam akışla giriş yapın veya Gelen faturalar ekranını açın.",
      };
    }
  } else {
    console.log("[mikro-jump-ac][MOCK] hedef ekran varsayıldı (sadece-filtre)");
  }

  return await mikroJumpHedefSonrasiTamamla(
    cfg,
    { durum: "giris_tamam", mesaj: "Sadece filtre modu" },
    gorev,
    secenekler,
  );
}

async function cli() {
  const mock = process.argv.includes("--mock");
  mikroJumpMockModunuAyarla(mock);
  const zorla = process.argv.includes("--force");
  const girisYok = process.argv.includes("--giris-yok");
  const atlaAc = process.argv.includes("--atla-ac");
  const sadeceFiltre = mikroJumpSadeceFiltreModMu();
  const cfg = yapilandirmaOku();

  haberLog(`======== oturum başlangıç pid=${process.pid} ========`);
  haberLog(`log dosyası: ${HABERLER_LOG_DOSYA}`);

  console.log("[mikro-jump-ac] deneme modu");
  if (mock) console.log("  mock: evet (tuşlar simüle edilir)");
  if (sadeceFiltre) console.log("  sadece-filtre: evet");
  if (atlaAc) console.log("  atla-ac: evet");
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
  if (mikroJumpCalisiyorMu(cfg.processName)) {
    const asama = mikroJumpAsamaTespit(cfg);
    console.log("  mevcut aşama:", asama, `(${ASAMA_ETIKET[asama]})`);
  }
  if (!girisYok) {
    console.log("  giriş kullanıcı:", cfg.kullanici || "—");
    console.log("  giriş veritabanı:", cfg.veritabani || "—");
    console.log("  şifre (.env):", cfg.sifre ? "(tanımlı)" : "(eksik!)");
  }

  try {
    if (sadeceFiltre) {
      const topluDeneme = mikroJumpTopluDenemeModMu();
      const topluBaglama = mikroJumpTopluBaglamaModMu();
      const gorevId = mikroJumpGorevIdArgvOku();
      const topluListe = topluDeneme ? mikroJumpTopluDenemeListeOku() : null;
      const tekGorev = mikroJumpGorevArgvOku();
      if (topluDeneme && !topluListe?.length) {
        console.error(
          "[mikro-jump-ac] --toplu-deneme için --gib-ilk --gib-son ve " +
            '--faturalar "NO1,NO2" (veya birden fazla --fatura-no) gerekli.',
        );
        process.exit(1);
      }
      if (topluListe?.length) {
        console.log(`  toplu deneme: ${topluListe.length} fatura`, topluListe);
        const sonuc = await mikroJumpSadeceFiltreAkisi(cfg, {
          topluBaglama: true,
          topluBaglamaListe: topluListe,
        });
        console.log(`[mikro-jump-ac] ${sonuc.durum}: ${sonuc.mesaj}`);
        process.exit(sonuc.durum === "giris_tamam" ? 0 : 1);
      }
      if (topluBaglama && gorevId) {
        console.log(`  toplu bağlama (sadece-filtre): görev ${gorevId}`);
        const sonuc = await mikroJumpSadeceFiltreAkisi(cfg, {
          topluBaglama: true,
          gorevId,
        });
        console.log(`[mikro-jump-ac] ${sonuc.durum}: ${sonuc.mesaj}`);
        process.exit(sonuc.durum === "giris_tamam" ? 0 : 1);
      }
      if (
        tekGorev?.gibIlkTarih &&
        tekGorev?.gibSonTarih &&
        tekGorev?.faturaBelgeNo
      ) {
        console.log("  Jump görevi:", tekGorev);
        const sonuc = await mikroJumpSadeceFiltreAkisi(cfg, {}, tekGorev);
        console.log(`[mikro-jump-ac] ${sonuc.durum}: ${sonuc.mesaj}`);
        process.exit(sonuc.durum === "giris_tamam" ? 0 : 1);
      }
      console.error(
        "[mikro-jump-ac] --sadece-filtre için --gib-ilk --gib-son --fatura-no " +
          "veya --faturalar \"NO1,NO2\" / --toplu-baglama --gorev-id gerekli.",
      );
      process.exit(1);
    }

    if (!atlaAc && !mock) {
      const sonuc = await mikroJumpAcDeneme({ zorla });
      console.log(`[mikro-jump-ac] ${sonuc.durum}: ${sonuc.mesaj}`);
      if (sonuc.pencere) console.log("  pencere:", sonuc.pencere);

      if (sonuc.durum === "hata") {
        process.exit(1);
      }
    } else if (mock) {
      console.log("[mikro-jump-ac][MOCK] aç/öne getir atlandı");
    } else {
      console.log("[mikro-jump-ac] --atla-ac: aç adımı atlandı");
    }

    if (!girisYok) {
      const paralel = mikroJumpParalelModMu();
      const topluBaglama = mikroJumpTopluBaglamaModMu();
      const topluDeneme = mikroJumpTopluDenemeModMu();
      const topluListe = topluDeneme ? mikroJumpTopluDenemeListeOku() : null;
      if (topluDeneme && !topluListe?.length) {
        console.error(
          "[mikro-jump-ac] --toplu-deneme için --gib-ilk --gib-son ve " +
            '--faturalar "NO1,NO2" (veya birden fazla --fatura-no) gerekli.',
        );
        process.exit(1);
      }
      const gorevId = mikroJumpGorevIdArgvOku();
      const akisSecenekleri = topluBaglama
        ? {
            topluBaglama: true,
            gorevId,
            ...(topluListe ? { topluBaglamaListe: topluListe } : {}),
          }
        : paralel
          ? { paralel: true, gorevId }
          : {};
      const gorev = paralel || topluBaglama ? null : mikroJumpGorevArgvOku();
      if (gorev) {
        console.log("  Jump görevi:", gorev);
      }
      if (topluBaglama) {
        console.log(
          "  toplu bağlama modu: evet",
          topluListe
            ? `(CLI deneme, ${topluListe.length} fatura)`
            : gorevId
              ? `(görev ${gorevId})`
              : "",
        );
      } else if (paralel) {
        console.log("  paralel mod: evet", gorevId ? `(görev ${gorevId})` : "");
      }
      const giris = await mikroJumpTamAkis(cfg, gorev, akisSecenekleri);
      console.log(`[mikro-jump-ac] giris: ${giris.durum} — ${giris.mesaj}`);
      if (giris.asama) console.log("  son aşama:", giris.asama);
      if (giris.baslik) console.log("  başlık:", giris.baslik);
      if (giris.evrakIslem) console.log("  yeni evrak:", giris.evrakIslem);
      if (giris.durum === "giris_tamam") {
        console.log(
          "[mikro-jump-ac] akış tamamlandı: Gelen faturalar e-Fatura ekranı hazır.",
        );
      }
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
