import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {fileURLToPath} from "node:url";

export const auditDir = path.dirname(fileURLToPath(import.meta.url));
export const projectDir = path.resolve(auditDir, "../..");
export function verifyFreeze() {
  const lines = fs.readFileSync(path.join(auditDir, "frozen.sha256"), "utf8").trim().split(/\r?\n/);
  for (const line of lines) {
    const [expected, file] = line.trim().split(/\s{2}/);
    const actual = crypto.createHash("sha256").update(fs.readFileSync(path.join(projectDir, file))).digest("hex");
    if (actual !== expected) throw Error("Frozen material changed: " + file);
  }
}
export function cases() {
  verifyFreeze();
  const source = fs.readFileSync(path.join(auditDir, "cases.txt"), "utf8");
  const records = source.trimEnd().split(/\r?\n/).filter(line => !line.startsWith("#")).map(line => {
    const [id, family, outcome, conversation, oracle] = line.split("|");
    return {id, family, outcome, turns: conversation.split(" ~ "), oracle};
  });
  if (records.length !== 100 || new Set(records.map(record => record.id)).size !== 100) throw Error("Corpus changed");
  return records;
}
