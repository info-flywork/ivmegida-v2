import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "mikro-jump");
const files = fs.readdirSync(dir).filter(f => f.startsWith("toplu-") && f.endsWith(".json"));

const tumFaturalar = new Set();
const agustosBatch = [];
for (const f of files) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  const zaman = j.zaman || "";
  const faturalar = (j.faturalar || []).map(x => x.faturaBelgeNo);
  faturalar.forEach(n => tumFaturalar.add(n));
  if (zaman.startsWith("2026-08")) {
    agustosBatch.push({ dosya: f, zaman, adet: faturalar.length, faturalar });
  }
}
agustosBatch.sort((a,b) => a.zaman.localeCompare(b.zaman));
const agustosFaturaSet = new Set();
agustosBatch.forEach(b => b.faturalar.forEach(n => agustosFaturaSet.add(n)));

console.log(JSON.stringify({
  topluBatchSayisi: files.length,
  agustosBatchSayisi: agustosBatch.length,
  agustosJumpListesindekiFatura: agustosFaturaSet.size,
  tumZamanlarJumpFatura: tumFaturalar.size,
  agustosBatchler: agustosBatch.map(b => ({ zaman: b.zaman, adet: b.adet, ilk: b.faturalar[0], son: b.faturalar[b.faturalar.length-1] })),
  hedef689692Batch: agustosBatch.find(b => b.faturalar.includes("M012026000024689")),
}, null, 2));
