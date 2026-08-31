/**
 * Ağustos ayında kabul edilen Yöre faturaları — sadece fatura numarası Excel.
 */
import "dotenv/config";
import path from "path";
import { fileURLToPath } from "url";
import ExcelJS from "exceljs";
import { arsivListeKabulEdilenTarih } from "../faturaArsivDb.mjs";
import { istanbulTarihAralikUtc } from "../gunlukKabulRaporu.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const YORE_CARI_UNVAN =
  process.env.YORE_CARI_UNVAN ||
  "Yöre Süt Ürünleri Gıda ve İnşaat Pazarlama Sanayi Ticaret A.Ş.";

function markaUnvanNormalize(s) {
  return String(s ?? "")
    .trim()
    .toLocaleLowerCase("tr-TR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function yoreMu(cariUnvan) {
  const n = markaUnvanNormalize(cariUnvan);
  const yore = markaUnvanNormalize(YORE_CARI_UNVAN);
  return n === yore || n.includes("yore sut");
}

const { startIso, endIso } = istanbulTarihAralikUtc("2026-08-01", "2026-08-31");

const kullaniciKodu = String(process.env.IVMEGIDA_KULLANICI ?? process.env.MIKRO_KULLANICI ?? "SRV").trim();

const faturalar = arsivListeKabulEdilenTarih(kullaniciKodu, startIso, endIso).filter((f) =>
  yoreMu(f.cari_unvan ?? f.cariUnvan),
);
const numaralar = faturalar
  .map((f) => String(f.e_fatura_id ?? f.eFaturaId ?? "").trim())
  .filter(Boolean)
  .sort((a, b) => a.localeCompare(b, "tr"));

const wb = new ExcelJS.Workbook();
const ws = wb.addWorksheet("Yöre Ağustos Kabul");
ws.columns = [{ header: "Fatura No", key: "no", width: 28 }];
for (const no of numaralar) ws.addRow({ no });

const outPath = path.join(__dirname, "yore-agustos-2026-kabul-faturalar.xlsx");
await wb.xlsx.writeFile(outPath);

console.log(JSON.stringify({ adet: numaralar.length, dosya: outPath, kullaniciKodu }, null, 2));
