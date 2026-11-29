// A compact reading view. Full responses, including every card, are retained in transcripts.json.
// node audit/customer-validation/read-transcript.mjs <commit> <first-id> <last-id> [--cards]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [revision, first, last, detail] = process.argv.slice(2);
if (!/^[0-9a-f]{40}$/.test(revision ?? "")) throw Error("Supply the commit");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const file = path.join(root, ".wrangler/audit/customer-validation", revision, "transcripts.json");
const { customers } = JSON.parse(fs.readFileSync(file, "utf8"));
for (const record of customers.filter(c => +c.id >= +first && +c.id <= +last)) {
  console.log("\n#" + record.id, record.rubric);
  for (const { clientInput, status, data } of record.responses) {
    console.log("  Клиент:", clientInput.message ?? JSON.stringify(clientInput.clientAction));
    console.log("  Ответ:", data.reply ?? data.error ?? status, "|", data.actionRequired ?? "");
    for (const c of data.cards ?? []) {
      if (detail === "--cards") console.log("  Карточка:", JSON.stringify(c));
      else if (c.type === "tariff") console.log("  Тариф:", c.name, c.paymentRub + "/" + c.periodDays, c.isAvailableForAddress ? "доступен" : c.availabilityReason,
        c.recommended ? "рекомендован" : "", c.unknownConditions?.join(" "));
      else if (c.type === "router_check") console.log("  Проверка:", c.routerModel, c.status, c.explanation, c.cableLimitMbps);
      else if (c.type === "router_offer") console.log("  Оборудование:", c.model, c.offer);
      else if (c.type === "application_summary") console.log("  Сводка:", c.ready, c.snapshot?.address.text, c.snapshot?.tariff.name,
        c.snapshot?.equipment.map(it => it.model), c.missingFields, c.warnings);
    }
  }
}
