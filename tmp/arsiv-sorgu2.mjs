import { arsivListeKabulEdilenTarih } from "../faturaArsivDb.mjs";
import { istanbulTarihAralikUtc } from "../gunlukKabulRaporu.mjs";

const { startIso, endIso } = istanbulTarihAralikUtc("2026-08-01", "2026-08-31");
console.log({ startIso, endIso });

const rows = arsivListeKabulEdilenTarih("SRV", startIso, endIso);
console.log("count", rows.length);
if (rows[0]) console.log("first", rows[0].eFaturaId, rows[0].cariUnvan);
