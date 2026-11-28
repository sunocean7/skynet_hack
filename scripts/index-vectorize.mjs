import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const VECTORIZE_INDEX = "skynet-rag";
const BATCH_SIZE = 20;

function loadDevVars() {
  const devVarsPath = path.join(rootDir, ".dev.vars");
  if (!fs.existsSync(devVarsPath)) return;
  const content = fs.readFileSync(devVarsPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

async function fetchEmbeddings(texts, accountId, apiToken) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text: texts }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Workers AI REST error ${response.status}: ${body}`);
  }

  const payload = await response.json();
  const vectors = payload?.result?.data;
  if (!Array.isArray(vectors) || vectors.length !== texts.length) {
    throw new Error(`Unexpected Workers AI embedding response shape`);
  }
  return vectors;
}

async function main() {
  loadDevVars();
  const dryRun = process.argv.includes("--dry-run");
  const catalogPath = path.join(rootDir, "rag-data", "catalog.json");
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8").replace(/^\uFEFF/, ""));
  const chunks = catalog.chunks ?? [];

  if (chunks.length === 0) {
    throw new Error("rag-data/catalog.json has 0 chunks");
  }

  const totalChars = chunks.reduce((sum, c) => sum + c.text.length, 0);
  const maxChars = Math.max(...chunks.map((c) => c.text.length));

  if (dryRun) {
    console.log(
      `[dry-run] Validated ${chunks.length} chunks (totalChars=${totalChars}, maxChars=${maxChars}) for ${EMBEDDING_MODEL} -> index "${VECTORIZE_INDEX}"`
    );
    console.log(`[dry-run] Sample ID: ${chunks[0].id}`);
    return;
  }

  const accountId = process.env.CF_ACCOUNT_ID?.trim();
  const apiToken = process.env.CF_API_TOKEN?.trim();
  if (!accountId || !apiToken) {
    throw new Error(
      "Missing CF_ACCOUNT_ID or CF_API_TOKEN. Set them in environment or .dev.vars before running live Vectorize indexing."
    );
  }

  const vectorsOut = [];
  for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
    const batch = chunks.slice(i, i + BATCH_SIZE);
    const embeddings = await fetchEmbeddings(
      batch.map((c) => c.text),
      accountId,
      apiToken
    );
    for (let j = 0; j < batch.length; j++) {
      const chunk = batch[j];
      vectorsOut.push(
        JSON.stringify({
          id: chunk.id,
          values: embeddings[j],
          metadata: {
            source_path: chunk.source.path,
            kind: chunk.kind,
            snapshot_date: chunk.snapshot_date,
          },
        })
      );
    }
    console.log(`Embedded ${Math.min(i + BATCH_SIZE, chunks.length)}/${chunks.length} chunks`);
  }

  const wranglerDir = path.join(rootDir, ".wrangler");
  fs.mkdirSync(wranglerDir, { recursive: true });
  const ndjsonPath = path.join(wranglerDir, "rag-vectors.ndjson");
  fs.writeFileSync(ndjsonPath, vectorsOut.join("\n") + "\n", "utf8");

  const wranglerCmd = process.platform === "win32" ? "npx.cmd" : "npx";
  execFileSync(
    wranglerCmd,
    ["wrangler", "vectorize", "upsert", VECTORIZE_INDEX, `--file=${ndjsonPath}`],
    { cwd: rootDir, stdio: "inherit" }
  );
  console.log(`Upserted ${vectorsOut.length} vectors into ${VECTORIZE_INDEX}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
