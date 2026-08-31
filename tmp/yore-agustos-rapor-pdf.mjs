/**
 * Yöre Ağustos 2026 özet raporu — PDF
 */
import PDFDocument from "pdfkit";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.join(__dirname, "yore-agustos-2026-rapor.pdf");
const fontPath = "C:/Windows/Fonts/arial.ttf";
const fontBoldPath = "C:/Windows/Fonts/arialbd.ttf";

const doc = new PDFDocument({ size: "A4", margin: 56 });
const stream = fs.createWriteStream(outPath);
doc.pipe(stream);

doc.registerFont("body", fontPath);
doc.registerFont("bold", fontBoldPath);

function baslik(text) {
  doc.moveDown(0.6);
  doc.font("bold").fontSize(13).fillColor("#0f766e").text(text);
  doc.moveDown(0.2);
  doc
    .strokeColor("#ccfbf1")
    .lineWidth(1.5)
    .moveTo(doc.x, doc.y)
    .lineTo(doc.page.width - doc.page.margins.right, doc.y)
    .stroke();
  doc.moveDown(0.5);
  doc.font("body").fontSize(11).fillColor("#1e293b");
}

function satir(label, value, renk = "#1e293b") {
  doc.font("body").fontSize(11).fillColor("#64748b").text(label, { continued: true });
  doc.font("bold").fillColor(renk).text("  " + value);
}

function kutu(bas, govde, renk = "#1e293b") {
  const y = doc.y;
  doc
    .roundedRect(56, y, doc.page.width - 112, 52, 6)
    .fillAndStroke("#f8fafc", "#e2e8f0");
  doc.fillColor(renk).font("bold").fontSize(11).text(bas, 68, y + 10, { width: doc.page.width - 136 });
  doc.font("body").fontSize(10).fillColor("#475569").text(govde, 68, y + 26, { width: doc.page.width - 136 });
  doc.y = y + 60;
}

doc.font("bold").fontSize(20).fillColor("#0f766e").text("Yöre Faturaları");
doc.font("bold").fontSize(20).fillColor("#0f766e").text("Ağustos 2026 Özet Raporu");
doc.moveDown(0.3);
doc.font("body").fontSize(10).fillColor("#64748b").text("Dönem: 1–31 Ağustos 2026  ·  Hazırlanma: 28 Ağustos 2026");

baslik("Genel Durum");
satir("Ağustos ayında kabul edilen fatura:", "105 adet");
satir("Başarılı:", "102 adet (%97,1)", "#047857");
satir("Sorunlu (elle müdahale gerekir):", "3 adet (%2,9)", "#b91c1c");
doc.moveDown(0.4);
doc.font("body").fontSize(10).fillColor("#64748b").text(
  "Kuruş düzeyindeki küçük fiyat farkı uyarıları normal kabul kapsamında değerlendirilmiştir; sorun sayılmamıştır.",
  { width: doc.page.width - 112 },
);

baslik("Sorunlu Faturalar");
kutu(
  "M012026000022559 — Başarısız",
  "Sebep: Fiyat tutarsızlığı. Bazı ürün satırları irsaliye ile tam eşleşmedi. Elle kontrol gerekir.",
  "#b91c1c",
);
kutu(
  "M012026000024689 — Kısmen başarılı",
  "Fatura kabul edildi. Sebep: Muhasebe fişi oluşmadı. Sorun kabul aşamasında değil, Mikro bağlama adımında kaldı.",
  "#b45309",
);
kutu(
  "M012026000024692 — Kısmen başarılı",
  "Fatura sorunsuz kabul edildi. Sebep: Muhasebe fişi oluşmadı. 689 ile aynı gün işlendi.",
  "#b45309",
);

baslik("Fatura Bağlama");
doc.font("body").fontSize(11).fillColor("#1e293b").text(
  "Geçmişte birden fazla fatura kabul edildiğinde yalnızca ilki bağlanıyor, sonrakiler takılıyordu. Bu sorun giderildi; faturalar artık sırayla bağlanıyor. Takılma olursa «Jump bağlamayı yeniden başlat» ile tekrar denenebilir.",
  { width: doc.page.width - 112 },
);

doc.moveDown(1);
const ozetY = doc.y;
doc.roundedRect(56, ozetY, doc.page.width - 112, 72, 8).fillAndStroke("#f0fdfa", "#99f6e4");
doc.font("bold").fontSize(12).fillColor("#0f766e").text("Özet", 68, ozetY + 12);
doc.font("bold").fontSize(11).fillColor("#047857").text("102 fatura sorunsuz tamamlandı.", 68, ozetY + 32);
doc.font("bold").fontSize(11).fillColor("#b91c1c").text(
  "3 fatura için ek işlem gerekiyor: 1 fiyat tutarsızlığı, 2 muhasebe fişi eksik.",
  68,
  ozetY + 48,
  { width: doc.page.width - 136 },
);

doc.end();

stream.on("finish", () => {
  console.log(outPath);
});
