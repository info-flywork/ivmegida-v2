/**
 * Mikro Jump — fatura bağlama sonrası EVRAK NO DÜZELTME + MUHASEBE FİŞİ YAZDIRMA
 * (doküman: "FATURA EVRAK NO DEĞİŞTİRME VE MUHASEBE FİŞİ YAZDIRMA DÖKÜMÜ").
 *
 * Her fatura için:
 *  1) 360025 Gelen Faturalar → tarih + GİB fatura no → satıra çift tık → Alış Faturası (062205)
 *  2) Ctrl+Shift+D → Evrak seri (M) / sıra (31343) → İleri → Alt+S → «Evet kaydedebilirsin» → e-belge «Evet»
 *  3) Seri/sıra yazılıp fatura yeniden açılır → «…» → Detay → Muhasebe fişine git
 *  4) Alt+K → Form: MUHFIS (YeniTip) → Yazdır: RICOH seçilir → TAMAM
 *
 * Güvenlik:
 *  - Sunucu kapalıyken / ayar kapalıyken çalışmaz: .env MIKRO_JUMP_EVRAK_NO_DUZELT=1 gerekir
 *    (elle --zorla ile tek seferlik denenebilir).
 *  - «Kayıt mevcut» ekranda beklenmez: hedef sıra (31343 → 313430 → 3134300) Mikro’dan
 *    SALT OKUNUR kontrol edilir; fatura zaten hedef numaradaysa hiçbir şey değiştirilmez.
 *  - Değişiklikten sonra yeni numara Mikro’dan okunarak doğrulanır.
 *  - Beklenen pencere / düğme bulunamazsa o fatura atlanır, sonraki faturaya geçilmez (bot durur).
 *  - --sadece-kontrol: Mikro’ya hiçbir şey yazmaz; yalnızca ne yapılacağını yazar (Jump açılmaz).
 *
 * Kullanım:
 *   node scripts/mikro-jump-evrak-no.mjs --gorev-id <id>               (evrakno-<id>.json listesi)
 *   node scripts/mikro-jump-evrak-no.mjs --gib-ilk 2026-10-01 --gib-son 2026-10-27 --fatura-no M012026000031343 [--zorla]
 *   node scripts/mikro-jump-evrak-no.mjs ... --sadece-kontrol
 */
import dotenv from "dotenv";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  yapilandirmaOku,
  powershellCalistir,
  mikroJumpTamAkis,
  mikroJumpTamamenKapat,
  mikroJumpTopluBaglamaSonrakiFaturayaHazirla,
  mikroJumpHedefEkrandaMi,
  mikroJumpTarihTusDizisi,
  mikroJumpSadeceSayilarGonder,
  mikroJumpSadeceTusGonder,
  mikroJumpMetinVeTusGonder,
  mikroJumpSendKeysMetin,
  mikroJumpEnterGonder,
  mikroJumpEnterTekrarla,
  mikroJumpEscGonder,
  mikroJumpHedefPencereOrtasinaTikla,
  mikroJumpFaturaListedeBekle,
  mikroJumpMikroTumUiMetinAl,
  mikroJumpTumPencereBasliklari,
  mikroJumpFaturaBelgeNoNormalize,
} from "./mikro-jump-ac.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, "..", ".env") });

const API = `http://127.0.0.1:${Number(process.env.PORT) || 3000}`;
const YAZICI_DESENI = new RegExp(process.env.MIKRO_JUMP_MUHFIS_YAZICI || "RICOH", "i");

/** @param {number} ms */
const bekle = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`[evrak-no] ${m}`);

/** @param {string} name */
function argVal(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? String(process.argv[i + 1]).trim()
    : "";
}
const bayrak = (name) => process.argv.includes(`--${name}`);

// ─────────────────────────────────────────── kurallar ───────────────────────────────────────────

/**
 * GİB fatura no → Mikro evrak seri/sıra. GİB no: 3 karakter seri + 4 hane yıl + 9 hane sıra.
 * Seri = baştaki harfler (M01… → M, ES1… → ES); sıra = son 9 hane, baştaki sıfırlar atılarak
 * (M012026000031343 → 31343; M012026000030100 → 30100).
 * @param {string} gibNo
 */
export function evrakNoHedefi(gibNo) {
  const no = mikroJumpFaturaBelgeNoNormalize(gibNo);
  const m = /^([A-Z]+)\d*$/.exec(no);
  if (!m || no.length !== 16 || !/^\d{13}$/.test(no.slice(3))) return null;
  const sira = Number.parseInt(no.slice(-9), 10);
  if (!(sira > 0)) return null;
  return { seri: m[1], sira, adaylar: [sira, sira * 10, sira * 100] };
}

// ─────────────────────────────────────────── Mikro (salt okunur) ───────────────────────────────────────────

/** @param {string} gibNo @param {{ seri: string, adaylar: number[] }} hedef */
async function evrakDurumuOku(gibNo, hedef) {
  const r = await fetch(`${API}/api/fatura-evrak-durumu`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kullaniciKodu: process.env.MIKRO_JUMP_KULLANICI,
      sifre: process.env.MIKRO_JUMP_SIFRE,
      calismaYili: process.env.MIKRO_JUMP_CALISMA_YILI || new Date().getFullYear(),
      faturaBelgeNo: gibNo,
      seri: hedef.seri,
      adaylar: hedef.adaylar,
    }),
  });
  return await r.json().catch(() => ({ basarili: false, hata: "Sunucu yanıtı okunamadı." }));
}

/**
 * Hangi sıra kullanılacak? Fatura zaten adaylardan birindeyse «zaten».
 * @param {{ mevcut: { seri: string, sira: number }, dolu: { sira: number, belge: string }[] }} d
 * @param {{ seri: string, adaylar: number[] }} hedef
 * @param {string} gibNo
 */
export function evrakSiraSec(d, hedef, gibNo) {
  if (d.mevcut.seri === hedef.seri && hedef.adaylar.includes(d.mevcut.sira)) {
    return { durum: "zaten", sira: d.mevcut.sira };
  }
  const doluSet = new Set(
    d.dolu.filter((x) => String(x.belge).toUpperCase() !== gibNo).map((x) => x.sira),
  );
  const bos = hedef.adaylar.find((s) => !doluSet.has(s));
  return bos ? { durum: "degistir", sira: bos } : { durum: "dolu", sira: null };
}

/** Yazıcı bu bilgisayarda kurulu mu? */
function yaziciAdiBul() {
  try {
    const cikti = powershellCalistir(
      "Get-Printer -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name | ForEach-Object { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_)) }",
    );
    const adlar = cikti.split(/\r?\n/).filter(Boolean).map((b) => Buffer.from(b, "base64").toString("utf8"));
    return adlar.find((a) => YAZICI_DESENI.test(a)) || "";
  } catch {
    return "";
  }
}

// ─────────────────────────────────────────── UI otomasyonu (UIA) ───────────────────────────────────────────

const PS_TIK_TYPE =
  "if (-not ('IvmeTik' -as [type])) { Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class IvmeTik { [DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int X, int Y); [DllImport(\"user32.dll\")] public static extern void mouse_event(int f, int x, int y, int d, int e); public static void Tik(int x, int y, bool cift) { SetCursorPos(x, y); System.Threading.Thread.Sleep(60); mouse_event(2,0,0,0,0); mouse_event(4,0,0,0,0); if (cift) { System.Threading.Thread.Sleep(90); mouse_event(2,0,0,0,0); mouse_event(4,0,0,0,0); } } }' }";

/** @param {string} s */
const psStr = (s) => `'${String(s).replace(/'/g, "''")}'`;

/**
 * Mikro Jump pencerelerinde (opsiyonel başlık ipucuyla) adı eşleşen öğeyi bulur ve işlem yapar.
 * islem: "var" (yalnızca kontrol) | "tik" | "cift" | "sec" (liste öğesi seç; sira = kaçıncı eşleşme)
 * @param {{ pencere?: string, ad: string, tam?: boolean, islem: "var"|"tik"|"cift"|"sec", sira?: number, tip?: string }} p
 * @returns {string} "OK" | "YOK" | "HATA:<...>"
 */
function uia(p) {
  const cfg = yapilandirmaOku();
  const ps = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName UIAutomationClient",
    "Add-Type -AssemblyName UIAutomationTypes",
    PS_TIK_TYPE,
    `$procs = Get-Process -Name ${psStr(cfg.processName)} -ErrorAction SilentlyContinue`,
    "if (-not $procs) { Write-Output 'YOK'; exit }",
    "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[int]$pp.Id] = $true }",
    "$AE = [System.Windows.Automation.AutomationElement]",
    "$TS = [System.Windows.Automation.TreeScope]",
    "$wins = $AE::RootElement.FindAll($TS::Children, [System.Windows.Automation.Condition]::TrueCondition)",
    `$pencere = ${psStr((p.pencere || "").toLocaleLowerCase("tr-TR"))}`,
    `$ad = ${psStr(p.ad.toLocaleLowerCase("tr-TR"))}`,
    `$tam = $${p.tam ? "true" : "false"}`,
    `$tip = ${psStr(p.tip || "")}`,
    "$bulunan = @()",
    "for ($i = 0; $i -lt $wins.Count; $i++) {",
    "  $w = $wins.Item($i)",
    "  if (-not $pidSet.ContainsKey([int]$w.Current.ProcessId)) { continue }",
    "  $kokler = @($w) + @($w.FindAll($TS::Descendants, (New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window))))",
    "  foreach ($k in $kokler) {",
    "    if ($pencere -and -not ([string]$k.Current.Name).ToLower().Contains($pencere)) { continue }",
    "    $nodes = $k.FindAll($TS::Descendants, [System.Windows.Automation.Condition]::TrueCondition)",
    "    for ($j = 0; $j -lt $nodes.Count; $j++) {",
    "      $n = $nodes.Item($j); $nm = ([string]$n.Current.Name).Trim().ToLower()",
    "      if (-not $nm) { continue }",
    "      if ($tip -and $n.Current.ControlType.ProgrammaticName -notlike ('*' + $tip)) { continue }",
    "      if (($tam -and $nm -eq $ad) -or (-not $tam -and $nm.Contains($ad))) { $bulunan += $n }",
    "    }",
    "    if ($bulunan.Count) { break }",
    "  }",
    "  if ($bulunan.Count) { break }",
    "}",
    "if (-not $bulunan.Count) { Write-Output 'YOK'; exit }",
    `$sira = ${Math.max(0, Number(p.sira) || 0)}`,
    "if ($sira -ge $bulunan.Count) { Write-Output 'YOK'; exit }",
    "$el = $bulunan[$sira]",
    `$islem = ${psStr(p.islem)}`,
    "if ($islem -eq 'var') { Write-Output 'OK'; exit }",
    "function Merkez($e) { $r = $e.Current.BoundingRectangle; if ($r.IsEmpty -or $r.Width -le 0) { return $null }; return @([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) }",
    "if ($islem -eq 'sec') {",
    "  $sp = $null; if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sp)) { $sp.Select(); Write-Output 'OK'; exit }",
    "  $m = Merkez $el; if ($m) { [IvmeTik]::Tik($m[0], $m[1], $false); Write-Output 'OK'; exit }; Write-Output 'HATA:secilemedi'; exit",
    "}",
    "if ($islem -eq 'tik') { $ip = $null; if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) { $ip.Invoke(); Write-Output 'OK'; exit } }",
    "$m = Merkez $el; if (-not $m) { Write-Output 'HATA:konum yok'; exit }",
    "[IvmeTik]::Tik($m[0], $m[1], ($islem -eq 'cift'))",
    "Write-Output 'OK'",
  ].join("\n");
  try {
    return powershellCalistir(ps) || "YOK";
  } catch (e) {
    return `HATA:${String(e?.message || e).slice(0, 200)}`;
  }
}

/**
 * Yazdır diyalogunda yazıcı açılır kutusunda adı desenle eşleşen yazıcıyı seçer (SelectionItem).
 * @param {string} yaziciAdi
 */
function yaziciSec(yaziciAdi) {
  const cfg = yapilandirmaOku();
  const ps = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName UIAutomationClient",
    "Add-Type -AssemblyName UIAutomationTypes",
    `$procs = Get-Process -Name ${psStr(cfg.processName)} -ErrorAction SilentlyContinue`,
    "$pidSet = @{}; foreach ($pp in $procs) { $pidSet[[int]$pp.Id] = $true }",
    "$AE = [System.Windows.Automation.AutomationElement]; $TS = [System.Windows.Automation.TreeScope]",
    "$wins = $AE::RootElement.FindAll($TS::Descendants, (New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window)))",
    `$hedef = ${psStr(yaziciAdi.toLowerCase())}`,
    "foreach ($w in $wins) {",
    "  if (-not $pidSet.ContainsKey([int]$w.Current.ProcessId)) { continue }",
    "  if (-not ([string]$w.Current.Name).ToLower().StartsWith('yazd')) { continue }",
    "  $cbs = $w.FindAll($TS::Descendants, (New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::ComboBox)))",
    "  foreach ($cb in $cbs) {",
    "    $ep = $null; if ($cb.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ep)) { $ep.Expand(); Start-Sleep -Milliseconds 400 }",
    "    $items = $cb.FindAll($TS::Descendants, (New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)))",
    "    foreach ($it in $items) {",
    "      if (([string]$it.Current.Name).ToLower() -eq $hedef) {",
    "        $sp = $null; if ($it.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sp)) { $sp.Select() }",
    "        if ($ep) { try { $ep.Collapse() } catch {} }",
    "        Start-Sleep -Milliseconds 300",
    "        $vp = $null; $deger = ''",
    "        if ($cb.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) { $deger = $vp.Current.Value }",
    "        if (-not $deger) { $deger = $cb.Current.Name }",
    "        Write-Output ('OK|' + $deger); exit",
    "      }",
    "    }",
    "    if ($ep) { try { $ep.Collapse() } catch {} }",
    "  }",
    "}",
    "Write-Output 'YOK'",
  ].join("\n");
  try {
    return powershellCalistir(ps) || "YOK";
  } catch (e) {
    return `HATA:${String(e?.message || e).slice(0, 200)}`;
  }
}

/** @param {string} ipucu @param {number} sn */
async function pencereBekle(ipucu, sn = 20) {
  const ip = ipucu.toLocaleLowerCase("tr-TR");
  const bitis = Date.now() + sn * 1000;
  while (Date.now() < bitis) {
    const cfg = yapilandirmaOku();
    const basliklar = mikroJumpTumPencereBasliklari(cfg.processName).map((b) => b.toLocaleLowerCase("tr-TR"));
    if (basliklar.some((b) => b.includes(ip))) return true;
    if (uia({ ad: ipucu, islem: "var" }) === "OK") return true;
    await bekle(500);
  }
  return false;
}

/** @param {string} metin @param {number} sn */
async function metinBekle(metin, sn = 15) {
  const m = metin.toLocaleLowerCase("tr-TR");
  const bitis = Date.now() + sn * 1000;
  while (Date.now() < bitis) {
    const t = mikroJumpMikroTumUiMetinAl(yapilandirmaOku()).toLocaleLowerCase("tr-TR");
    if (t.includes(m)) return true;
    await bekle(500);
  }
  return false;
}

/** @param {string} ad @param {{ pencere?: string, tam?: boolean, sn?: number }} [o] */
async function dugmeyeBas(ad, o = {}) {
  const bitis = Date.now() + (o.sn ?? 10) * 1000;
  while (Date.now() < bitis) {
    const r = uia({ pencere: o.pencere, ad, tam: o.tam, islem: "tik" });
    if (r === "OK") return true;
    await bekle(500);
  }
  return false;
}

/** @param {string} tusDizisi @param {string} etiket */
function tus(tusDizisi, etiket) {
  const r = mikroJumpSadeceTusGonder(tusDizisi);
  if (r !== "OK") throw new Error(`${etiket}: tuş gönderilemedi (${r}).`);
}

// ─────────────────────────────────────────── tek fatura ───────────────────────────────────────────

/**
 * @param {{ gibIlkTarih: string, gibSonTarih: string, faturaBelgeNo: string }} f
 * @param {{ yazici: string, yazdir: boolean, ekranHazir: boolean }} o
 * @param {{ ekranKullanildi: boolean }} iz  Jump ekranına dokunulduysa true yapılır (çağıran formları kapatır).
 */
async function faturaIsle(f, o, iz) {
  const cfg = yapilandirmaOku();
  const gibNo = mikroJumpFaturaBelgeNoNormalize(f.faturaBelgeNo);
  const hedef = evrakNoHedefi(gibNo);
  if (!hedef) return { faturaNo: gibNo, durum: "hata", mesaj: "GİB fatura no biçimi tanınmadı." };

  const d = await evrakDurumuOku(gibNo, hedef);
  if (!d.basarili) return { faturaNo: gibNo, durum: "hata", mesaj: `Mikro okunamadı: ${d.hata}` };
  const secim = evrakSiraSec(d, hedef, gibNo);
  log(`${gibNo}: Mikro’da ${d.mevcut.seri}/${d.mevcut.sira} → hedef ${hedef.seri}/${secim.sira ?? "—"} (${secim.durum})`);
  if (secim.durum === "dolu") {
    return {
      faturaNo: gibNo,
      durum: "hata",
      mesaj: `Evrak no değiştirilemedi (${hedef.seri} / ${hedef.adaylar.join(", ")} kullanımda). Lütfen elle düzeltin.`,
    };
  }
  if (secim.durum === "zaten") {
    return { faturaNo: gibNo, durum: "zaten", evrak: `${hedef.seri} / ${secim.sira}`, mesaj: "Evrak no zaten düzeltilmiş; dokunulmadı." };
  }
  if (bayrak("sadece-kontrol")) {
    return { faturaNo: gibNo, durum: "kontrol", evrak: `${hedef.seri} / ${secim.sira}`, mesaj: "Sadece kontrol — değişiklik yapılmadı." };
  }

  // 1) 360025 → filtre → satıra çift tık → Alış Faturası
  iz.ekranKullanildi = true;
  if (!o.ekranHazir) {
    const h = await mikroJumpTopluBaglamaSonrakiFaturayaHazirla(cfg);
    if (h.durum !== "giris_tamam") throw new Error(`360025 açılamadı: ${h.mesaj}`);
  }
  if (!mikroJumpHedefEkrandaMi(cfg)) throw new Error("Gelen faturalar (360025) ekranı hazır değil.");
  await bekle(Math.max(cfg.adimArasiMs, 800));
  const ilkTus = mikroJumpTarihTusDizisi(f.gibIlkTarih);
  const sonTus = mikroJumpTarihTusDizisi(f.gibSonTarih);
  if (mikroJumpSadeceSayilarGonder(ilkTus) !== "OK") throw new Error("İlk tarih yazılamadı.");
  await bekle(cfg.adimArasiMs);
  mikroJumpEnterGonder();
  await bekle(cfg.adimArasiMs);
  if (mikroJumpSadeceSayilarGonder(sonTus) !== "OK") throw new Error("Son tarih yazılamadı.");
  await bekle(cfg.adimArasiMs);
  await mikroJumpEnterTekrarla(4, 220);
  await bekle(cfg.adimArasiMs);
  tus(mikroJumpSendKeysMetin(gibNo), "Fatura no");
  await bekle(cfg.adimArasiMs);
  mikroJumpHedefPencereOrtasinaTikla(cfg);
  const liste = await mikroJumpFaturaListedeBekle(cfg, gibNo, cfg.faturaListedeBeklemeSn);
  if (!liste.ok) throw new Error(`Fatura 360025 listesinde görünmedi: ${gibNo}`);
  if (uia({ ad: gibNo, tam: true, islem: "cift" }) !== "OK") throw new Error("Listede fatura satırına çift tıklanamadı.");
  if (!(await pencereBekle("Alış Faturası", 25))) throw new Error("Alış Faturası (062205) açılmadı.");
  await bekle(1200);

  // 2) Ctrl+Shift+D → seri / sıra → İleri → Alt+S → onaylar
  tus("^+d", "Ctrl+Shift+D");
  if (!(await pencereBekle("Evrak numarası değiştir", 10))) throw new Error("«Evrak numarası değiştir» penceresi açılmadı.");
  await bekle(500);
  if (mikroJumpMetinVeTusGonder(hedef.seri, "{TAB}") !== "OK") throw new Error("Evrak seri yazılamadı.");
  await bekle(300);
  if (mikroJumpSadeceSayilarGonder(String(secim.sira)) !== "OK") throw new Error("Evrak sıra yazılamadı.");
  await bekle(400);
  if (!(await dugmeyeBas("İleri", { pencere: "Evrak numarası değiştir", sn: 5 }))) throw new Error("«İleri» düğmesine basılamadı.");
  await bekle(1500);
  if (await metinBekle("mevcut", 2)) {
    mikroJumpEscGonder();
    throw new Error("Mikro «kayıt mevcut» dedi (ön kontrolde boş görünüyordu); fatura kaydedilmedi.");
  }
  tus("%s", "Alt+S");
  if (!(await dugmeyeBas("Evet kaydedebilirsin", { sn: 10 }))) throw new Error("«Evet kaydedebilirsin» bulunamadı.");
  await bekle(800);
  if (await metinBekle("e-belge bulunmaktadır", 6)) {
    if (!(await dugmeyeBas("Evet", { tam: true, sn: 5 }))) throw new Error("e-Belge uyarısında «Evet» bulunamadı.");
  }
  await bekle(2000);

  // Doğrula (Mikro’dan oku)
  let dogru = false;
  for (let i = 0; i < 5 && !dogru; i++) {
    const d2 = await evrakDurumuOku(gibNo, hedef);
    dogru = d2.basarili && d2.mevcut.seri === hedef.seri && d2.mevcut.sira === secim.sira;
    if (!dogru) await bekle(1000);
  }
  if (!dogru) throw new Error(`Kaydedildi görünüyor ama Mikro’da ${hedef.seri}/${secim.sira} okunamadı.`);
  const evrak = `${hedef.seri} / ${secim.sira}`;
  log(`${gibNo}: evrak no ${evrak} olarak düzeltildi ve doğrulandı.`);

  // 3–4) Muhasebe fişi yazdır
  if (!o.yazdir) return { faturaNo: gibNo, durum: "duzeltildi", evrak, mesaj: "Evrak no düzeltildi; yazdırma kapalı." };
  if (!o.yazici) {
    return { faturaNo: gibNo, durum: "duzeltildi", evrak, mesaj: "Evrak no düzeltildi; Ricoh yazıcı bu bilgisayarda kurulu değil, muhasebe fişi yazdırılamadı." };
  }
  try {
    if (mikroJumpMetinVeTusGonder(hedef.seri, "{TAB}") !== "OK") throw new Error("Seri yazılamadı.");
    await bekle(300);
    if (mikroJumpSadeceSayilarGonder(String(secim.sira)) !== "OK") throw new Error("Sıra yazılamadı.");
    mikroJumpEnterGonder();
    if (!(await metinBekle(gibNo, 15))) throw new Error("Fatura yeniden açılmadı.");
    await bekle(800);
    if (!(await dugmeyeBas("...", { pencere: "Alış Faturası", tam: true, sn: 5 }))) throw new Error("«…» düğmesi bulunamadı.");
    await bekle(600);
    if (!(await dugmeyeBas("Detay", { tam: true, sn: 5 }))) throw new Error("«Detay» seçeneği bulunamadı.");
    if (!(await dugmeyeBas("Muhasebe fişine git", { sn: 15 }))) throw new Error("«Muhasebe fişine git» bulunamadı.");
    if (!(await pencereBekle("Muhasebe fişi", 20))) throw new Error("Muhasebe fişi açılmadı.");
    await bekle(1000);
    tus("%k", "Alt+K");
    if (!(await pencereBekle("Form Seçin", 15))) throw new Error("«Form Seçin» açılmadı.");
    await bekle(600);
    if (uia({ pencere: "Form Seçin", ad: "MUHFIS", islem: "sec", sira: 1 }) !== "OK") throw new Error("İkinci form (MUHFIS YeniTip) seçilemedi.");
    await bekle(400);
    mikroJumpEnterGonder();
    if (!(await pencereBekle("Yazdır", 20))) throw new Error("Yazdır penceresi açılmadı.");
    await bekle(800);
    const ys = yaziciSec(o.yazici);
    if (!ys.startsWith("OK") || !ys.toLowerCase().includes(o.yazici.toLowerCase())) throw new Error(`Yazıcı seçilemedi (${ys}).`);
    if (!(await dugmeyeBas("TAMAM", { pencere: "Yazdır", tam: true, sn: 5 }))) throw new Error("Yazdır «TAMAM» bulunamadı.");
    await bekle(2500);
    log(`${gibNo}: muhasebe fişi ${o.yazici} yazıcısına gönderildi.`);
    return { faturaNo: gibNo, durum: "tamam", evrak, mesaj: "Evrak no düzeltildi, muhasebe fişi yazdırıldı." };
  } catch (e) {
    return { faturaNo: gibNo, durum: "duzeltildi", evrak, mesaj: `Evrak no düzeltildi; muhasebe fişi yazdırılamadı: ${String(e?.message || e)}` };
  }
}

/** Alış faturası / muhasebe fişi / diyalog pencerelerini Esc ile kapatır (sonraki fatura 360025’ten yeniden açılır). */
async function formlariKapat() {
  for (let i = 0; i < 4; i++) {
    mikroJumpEscGonder();
    await bekle(600);
  }
}

// ─────────────────────────────────────────── ana akış ───────────────────────────────────────────

/** @param {string} gorevId */
function listeDosyasi(gorevId) {
  return join(__dirname, "..", "tmp", "mikro-jump", `evrakno-${gorevId}.json`);
}

function listeOku() {
  const gorevId = argVal("gorev-id");
  if (gorevId) {
    const dosya = listeDosyasi(gorevId);
    if (!existsSync(dosya)) return { gorevId, liste: [] };
    try {
      const v = JSON.parse(readFileSync(dosya, "utf8"));
      try { unlinkSync(dosya); } catch { /* */ }
      return { gorevId, liste: Array.isArray(v?.faturalar) ? v.faturalar : [] };
    } catch {
      return { gorevId, liste: [] };
    }
  }
  const no = argVal("fatura-no");
  return {
    gorevId: `tek-${Date.now()}`,
    liste: no ? [{ gibIlkTarih: argVal("gib-ilk"), gibSonTarih: argVal("gib-son"), faturaBelgeNo: no }] : [],
  };
}

async function main() {
  const acik = String(process.env.MIKRO_JUMP_EVRAK_NO_DUZELT ?? "").trim() === "1";
  const kontrol = bayrak("sadece-kontrol");
  if (!acik && !bayrak("zorla") && !kontrol) {
    log("Kapalı (.env MIKRO_JUMP_EVRAK_NO_DUZELT=1 değil). Çıkılıyor.");
    return;
  }
  const { gorevId, liste } = listeOku();
  const faturalar = liste.filter((f) => f?.faturaBelgeNo && f?.gibIlkTarih && f?.gibSonTarih);
  if (!faturalar.length) {
    log("İşlenecek fatura yok (liste boş veya tarih/fatura no eksik).");
    return;
  }
  const yazdir = String(process.env.MIKRO_JUMP_MUHFIS_YAZDIR ?? "1").trim() !== "0";
  const yazici = yazdir ? yaziciAdiBul() : "";
  log(`${faturalar.length} fatura · yazdırma ${yazdir ? (yazici ? `açık (${yazici})` : "açık ama Ricoh yazıcı kurulu değil") : "kapalı"}${kontrol ? " · SADECE KONTROL" : ""}`);

  /** @type {Record<string, unknown>[]} */
  const sonuclar = [];
  let jumpAcik = false;
  let ekranHazir = false;
  try {
    for (let i = 0; i < faturalar.length; i++) {
      if (!kontrol && !jumpAcik) {
        const cfg = yapilandirmaOku();
        const g = await mikroJumpTamAkis(cfg, null, { hedefEkrandaDur: true });
        if (g.durum !== "giris_tamam") throw new Error(`Mikro Jump / 360025 açılamadı: ${g.mesaj}`);
        jumpAcik = true;
        ekranHazir = true;
      }
      const iz = { ekranKullanildi: false };
      try {
        const s = await faturaIsle(faturalar[i], { yazici, yazdir, ekranHazir }, iz);
        if (iz.ekranKullanildi) {
          await formlariKapat();
          ekranHazir = false;
        }
        sonuclar.push(s);
        log(`${s.faturaNo}: ${s.durum} — ${s.mesaj}`);
      } catch (e) {
        const m = String(e?.message || e);
        sonuclar.push({ faturaNo: faturalar[i].faturaBelgeNo, durum: "hata", mesaj: m });
        log(`${faturalar[i].faturaBelgeNo}: HATA — ${m}. Güvenlik için durduruldu (kalan ${faturalar.length - i - 1} fatura işlenmedi).`);
        break;
      }
    }
  } finally {
    if (jumpAcik) await mikroJumpTamamenKapat(yapilandirmaOku());
    const dir = join(__dirname, "..", "tmp", "mikro-jump");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `evrakno-sonuc-${gorevId}.json`), JSON.stringify({ zaman: new Date().toISOString(), sonuclar }, null, 2), "utf8");
    log(`Sonuç: tmp/mikro-jump/evrakno-sonuc-${gorevId}.json`);
  }
}

const calistir = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (calistir) {
  main().catch((e) => {
    console.error("[evrak-no] hata:", e?.message || e);
    process.exitCode = 1;
  });
}
