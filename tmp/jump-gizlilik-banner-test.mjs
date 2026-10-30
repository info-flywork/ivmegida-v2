/**
 * Gizlilik/çerez banner Jump düzeltmesi — Mikro yazmadan dry-test.
 * Canlı banner yokken: wiring + Mikro kapalı güvenli dönüş + mock akış.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  yapilandirmaOku,
  mikroJumpAsamaTespit,
  mikroJumpCalisiyorMu,
  mikroJumpMockModunuAyarla,
  mikroJumpGizlilikBanneriVarMi,
  mikroJumpGizlilikBanneriniKapat,
  mikroJumpGizlilikBanneriVarsaKapat,
} from "../scripts/mikro-jump-ac.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcPath = path.join(__dirname, "..", "scripts", "mikro-jump-ac.mjs");
const src = fs.readFileSync(srcPath, "utf8");

let fail = 0;
function ok(ad, kosul, detay = "") {
  if (kosul) {
    console.log(`  ✓ ${ad}${detay ? ` — ${detay}` : ""}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${ad}${detay ? ` — ${detay}` : ""}`);
  }
}

console.log("=== 1) Kaynak wiring ===");
ok(
  "tespit fonksiyonu var",
  src.includes("function mikroJumpGizlilikBanneriVarMi"),
);
ok(
  "kapat fonksiyonu var",
  src.includes("function mikroJumpGizlilikBanneriniKapat"),
);
ok(
  "Hepsini kabul et tetikleniyor",
  src.includes("hepsini kabul") && src.includes("Hepsini kabul et"),
);
ok(
  "açılış engellerine bağlı",
  /mikroJumpAnimsaticiVarsaKapat[\s\S]{0,200}mikroJumpGizlilikBanneriVarsaKapat/.test(
    src,
  ),
);
ok(
  "bilinmiyor ikinci engel denemesi",
  src.includes("bilinmiyor sonrası ikinci deneme"),
);
ok(
  "hata mesajında pencere başlığı",
  src.includes("Pencere: «${bilinmeyenBaslik}»") ||
    src.includes("Pencere: «") ,
);

console.log("\n=== 2) Mikro kapalı — tespit/kapat güvenli ===");
const cfg = yapilandirmaOku();
const calisiyor = mikroJumpCalisiyorMu(cfg.processName);
ok("MikroJump kapalı (canlı banner yok)", !calisiyor, calisiyor ? "açık!" : "kapalı");
ok("aşama = kapali", mikroJumpAsamaTespit(cfg) === "kapali", mikroJumpAsamaTespit(cfg));

const varMi = mikroJumpGizlilikBanneriVarMi(cfg);
ok("VarMi → false (Mikro yok)", varMi === false, String(varMi));
const kapat = mikroJumpGizlilikBanneriniKapat(cfg);
ok("Kapat → YOK", kapat === "YOK", String(kapat));

console.log("\n=== 3) Mock — banner kapat atlanır ===");
mikroJumpMockModunuAyarla(true);
const mockKapat = mikroJumpGizlilikBanneriVarsaKapat(cfg, "dry-test");
ok("mock VarsaKapat → YOK", mockKapat === "YOK", String(mockKapat));
mikroJumpMockModunuAyarla(false);

console.log("\n=== Özet ===");
if (fail) {
  console.log(`BAŞARISIZ: ${fail} kontrol`);
  process.exit(1);
}
console.log(
  "OK — wiring + Mikro kapalı/mock güvenli. Canlı «Hepsini kabul et» için Mikro Jump + banner gerekir.",
);
process.exit(0);
