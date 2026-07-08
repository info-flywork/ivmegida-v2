/**
 * Teşhis: Mikro Jump "Gelen faturalar e-Fatura" ekranındaki UIAutomation ağacını döker.
 *
 * Amaç: "Faturaya bağlı" tikinin ve fatura satırının UIAutomation'a hangi
 * ControlType / Name / Pattern / BoundingRectangle ile göründüğünü görmek.
 *
 * Kullanım (Mikro açık ve hedef ekran görünürken):
 *   node scripts/mikro-jump-teshis.mjs
 *   node scripts/mikro-jump-teshis.mjs --fatura-no "M012026000019135"
 *
 * Çıktı: konsola tablo + tmp/mikro-jump/teshis-agac.txt dosyasına tam döküm.
 */

import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import dotenv from "dotenv";

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, "..", ".env") });

const PROCESS_NAME = "MikroJump";
const HEDEF_IPUCLARI = (() => {
  const ham = String(process.env.MIKRO_JUMP_HEDEF_EKRAN_IPUCU ?? "").trim();
  const liste =
    ham.length > 0
      ? ham.split(",").map((s) => s.trim()).filter(Boolean)
      : [
          "Gelen faturalar e-Fatura",
          "Gelen faturalar e-fatura",
          "Gelen faturalar",
          "360025",
          "e-Fatura",
        ];
  return liste;
})();

function argOku(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")) {
    return String(process.argv[i + 1]).trim();
  }
  return "";
}

function psStringArrayLiteral(arr) {
  const vals = (Array.isArray(arr) ? arr : [])
    .map((s) => String(s ?? "").trim().toLocaleLowerCase("tr-TR"))
    .filter(Boolean)
    .map((s) => `'${s.replace(/'/g, "''")}'`);
  return vals.length ? `@(${vals.join(",")})` : "@()";
}

const PS_EN_IYI_PENCERE =
  "$hedef = $procs | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Sort-Object { ([string]$_.MainWindowTitle).Length } -Descending | Select-Object -First 1";

function psHedefPencereSecimAdimlari(adEsc, ipuclarPs) {
  return [
    `$procs = Get-Process -Name '${adEsc}' -ErrorAction SilentlyContinue`,
    "if (-not $procs) { Write-Output 'NO_WINDOW'; exit }",
    `$ipuclar = ${ipuclarPs}`,
    "$hedef = $null",
    "if ($ipuclar.Count -gt 0) {",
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

function powershellCalistir(ps) {
  return execSync(
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps.replace(/"/g, '\\"')}"`,
    { encoding: "utf8", windowsHide: true, maxBuffer: 40 * 1024 * 1024 },
  );
}

function main() {
  const faturaNo = argOku("fatura-no");
  const adEsc = PROCESS_NAME.replace(/'/g, "''");
  const ipuclarPs = psStringArrayLiteral(HEDEF_IPUCLARI);
  const tmpDir = join(__dirname, "..", "tmp", "mikro-jump");
  try {
    mkdirSync(tmpDir, { recursive: true });
  } catch {}
  const ciktiDosya = join(tmpDir, "teshis-agac.txt").replace(/\\/g, "\\\\");
  const noEsc = String(faturaNo ?? "").replace(/'/g, "''");

  const ps = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName UIAutomationClient",
    "Add-Type -AssemblyName UIAutomationTypes",
    ...psHedefPencereSecimAdimlari(adEsc, ipuclarPs),
    "$root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)",
    "if (-not $root) { Write-Output 'NO_ROOT'; exit }",
    "$all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
    "$sb = New-Object System.Text.StringBuilder",
    "$ctSayac = @{}",
    "for ($i = 0; $i -lt $all.Count; $i++) {",
    "  $e = $all.Item($i)",
    "  try { $ct = $e.Current.ControlType.ProgrammaticName } catch { $ct = '?' }",
    "  if ($ctSayac.ContainsKey($ct)) { $ctSayac[$ct]++ } else { $ctSayac[$ct] = 1 }",
    "  try { $nm = [string]$e.Current.Name } catch { $nm = '' }",
    "  try { $aid = [string]$e.Current.AutomationId } catch { $aid = '' }",
    "  try { $r = $e.Current.BoundingRectangle; $rect = ('{0},{1} {2}x{3}' -f [int]$r.X,[int]$r.Y,[int]$r.Width,[int]$r.Height) } catch { $rect = '-' }",
    "  $toggle = ''",
    "  try { $tp = $e.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern); $toggle = 'TOGGLE=' + $tp.Current.ToggleState } catch { }",
    "  $val = ''",
    "  try { $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $val = 'VAL=' + $vp.Current.Value } catch { }",
    "  $line = ('[{0}] ct={1} aid={2} rect={3} {4} {5} name=' + $nm) -f $i,$ct,$aid,$rect,$toggle,$val",
    "  [void]$sb.AppendLine($line)",
    "}",
    `Set-Content -Path '${ciktiDosya}' -Value $sb.ToString() -Encoding UTF8`,
    "Write-Output '=== ControlType ozeti ==='",
    "$ctSayac.GetEnumerator() | Sort-Object Value -Descending | ForEach-Object { Write-Output ('  {0} = {1}' -f $_.Key, $_.Value) }",
    "Write-Output ('Toplam eleman: ' + $all.Count)",
    "Write-Output '=== TOGGLE tasiyanlar ==='",
    "for ($i = 0; $i -lt $all.Count; $i++) { $e = $all.Item($i); try { $tp = $e.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern); $nm = [string]$e.Current.Name; $ct = $e.Current.ControlType.ProgrammaticName; Write-Output ('  [{0}] {1} state={2} name={3}' -f $i,$ct,$tp.Current.ToggleState,$nm) } catch { } }",
    ...(noEsc
      ? [
          `Write-Output '=== fatura no iceren elemanlar (${noEsc}) ==='`,
          `$no = '${noEsc}'`,
          "for ($i = 0; $i -lt $all.Count; $i++) { $e = $all.Item($i); try { $nm = [string]$e.Current.Name } catch { $nm = '' }; if ($nm -and $nm.Contains($no)) { $ct = $e.Current.ControlType.ProgrammaticName; $r = $e.Current.BoundingRectangle; Write-Output ('  [{0}] {1} rect={2},{3} {4}x{5} name={6}' -f $i,$ct,[int]$r.X,[int]$r.Y,[int]$r.Width,[int]$r.Height,$nm) } }",
        ]
      : []),
    "Write-Output '=== GRID hucre adaylari (SRV/Ticari/SATIS/2001/Fatura kabu) ==='",
    "$aranan = @('SRV','Ticari','SATIS','2001','Fatura kabu','1300','9F6E0')",
    "for ($i = 0; $i -lt $all.Count; $i++) {",
    "  $e = $all.Item($i)",
    "  try { $nm = [string]$e.Current.Name } catch { $nm = '' }",
    "  if (-not $nm) { continue }",
    "  $es = $false; foreach ($a in $aranan) { if ($nm -eq $a -or $nm.StartsWith($a)) { $es = $true; break } }",
    "  if (-not $es) { continue }",
    "  $ct = $e.Current.ControlType.ProgrammaticName",
    "  $r = $e.Current.BoundingRectangle",
    "  Write-Output ('  [{0}] {1} rect={2},{3} {4}x{5} name={6}' -f $i,$ct,[int]$r.X,[int]$r.Y,[int]$r.Width,[int]$r.Height,$nm)",
    "}",
    "Write-Output '=== Pencere alt yarisindaki (grid bolgesi) kisa metinli elemanlar ==='",
    "$rr = $root.Current.BoundingRectangle",
    "$ustSinir = $rr.Y + ($rr.Height * 0.28)",
    "$altSinir = $rr.Y + $rr.Height - 60",
    "for ($i = 0; $i -lt $all.Count; $i++) {",
    "  $e = $all.Item($i)",
    "  try { $nm = [string]$e.Current.Name } catch { $nm = '' }",
    "  if (-not $nm -or $nm.Length -gt 40) { continue }",
    "  $r = $e.Current.BoundingRectangle",
    "  if ($r.Width -le 0 -or $r.Height -le 0) { continue }",
    "  if ($r.Y -lt $ustSinir -or $r.Y -gt $altSinir) { continue }",
    "  $ct = $e.Current.ControlType.ProgrammaticName",
    "  Write-Output ('  [{0}] {1} rect={2},{3} {4}x{5} name={6}' -f $i,$ct,[int]$r.X,[int]$r.Y,[int]$r.Width,[int]$r.Height,$nm)",
    "}",
    `Write-Output '=== Tam agac dosyasi yazildi ==='`,
  ].join("; ");

  console.log("[teshis] Mikro Jump hedef ekran ağacı taranıyor…");
  if (faturaNo) console.log("[teshis] fatura no:", faturaNo);
  try {
    const out = powershellCalistir(ps);
    console.log(out.trim());
  } catch (err) {
    console.error("[teshis] hata:", err?.message || err);
    process.exit(1);
  }
}

main();
