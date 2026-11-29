import type { ChatSourceRef, Env } from "../types.ts";

export interface CatalogFact { data: Record<string, unknown>; source: ChatSourceRef; text: string }

/** Facts about a specific product or property must come from its own row. */
export async function catalogFacts(env: Env, field: string, value: string, prefix = false): Promise<CatalogFact[]> {
  const sql = "SELECT id, source_path AS path, headings_json, line_start, line_end, snapshot_date, data_json, text " +
    "FROM rag_chunks WHERE json_extract(data_json, ?) " + (prefix ? "LIKE ?" : "= ?") + " ORDER BY source_path, line_start";
  const rows = await env.DB.prepare(sql).bind('$."' + field + '"', prefix ? value + "%" : value)
    .all<Omit<ChatSourceRef, "headings"> & { headings_json: string; data_json: string; text: string }>();
  return rows.results.map(({ data_json, headings_json, text, ...source }) => ({
    text,
    data: JSON.parse(data_json) as Record<string, unknown>,
    source: { ...source, headings: JSON.parse(headings_json) as string[] },
  }));
}

export async function equipmentFact(env: Env, id: string): Promise<CatalogFact | undefined> {
  const rows = await catalogFacts(env, id === "eltex-ntu-1l" ? "device_id" : "product_id", id);
  return rows.find(r => r.data["Цена покупки, ₽"] != null);
}

export async function catalogParagraphs(env: Env, path: string, heading: string) {
  const rows = await env.DB.prepare(
    "SELECT id, source_path AS path, headings_json, line_start, line_end, snapshot_date, text " +
    "FROM rag_chunks WHERE source_path=? AND kind='paragraph' AND json_extract(headings_json, '$[#-1]')=? ORDER BY line_start",
  ).bind(path, heading).all<Omit<ChatSourceRef, "headings"> & { headings_json: string; text: string }>();
  return rows.results.map(({ text, headings_json, ...source }) => ({
    text: text.slice(text.indexOf("\n") + 1), source: { ...source, headings: JSON.parse(headings_json) as string[] },
  }));
}
