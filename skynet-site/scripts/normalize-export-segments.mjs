import { copyFile, glob } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const out = fileURLToPath(new URL("../out/", import.meta.url));

// Next 16 exports nested RSC segments using the OS separator on Windows.
// The browser requests the same segments with dots on every platform.
for await (const file of glob("**/__next.*/**/*.txt", { cwd: out })) {
  const parts = file.split(path.sep);
  const segment = parts.findIndex(part => part.startsWith("__next."));
  const flatName = parts.slice(segment).join(".");
  await copyFile(path.join(out, file), path.join(out, ...parts.slice(0, segment), flatName));
}
