import type {
  Env,
  KnowledgeChunk,
  KnowledgeSearchHit,
  KnowledgeSearchResult,
} from "../types.ts";

import { publicSearchQuery } from "../agent/topics.ts";

interface RagChunkRow {
  id: string;
  kind: "paragraph" | "table_row";
  snapshot_date: string;
  text: string;
  data_json: string | null;
  source_path: string;
  headings_json: string;
  line_start: number;
  line_end: number;
}

const STOP_WORDS = new Set([
  "и",
  "в",
  "во",
  "на",
  "с",
  "со",
  "по",
  "для",
  "от",
  "до",
  "за",
  "к",
  "у",
  "о",
  "об",
  "или",
  "ли",
  "что",
  "как",
  "где",
  "это",
  "при",
  "не",
  "да",
  "нет",
]);

function tokenize(input: string): string[] {
  const cleaned = input
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9-]+/gi, " ")
    .trim();
  if (!cleaned) return [];

  const rawTokens = cleaned.split(/\s+/);
  const tokens: string[] = [];
  for (const token of rawTokens) {
    if (token.length < 2 || STOP_WORDS.has(token)) continue;
    tokens.push(token);
    if (token.includes("-")) {
      for (const part of token.split("-")) {
        if (part.length >= 2 && !STOP_WORDS.has(part)) {
          tokens.push(part);
        }
      }
    }
  }
  return [...new Set(tokens)];
}

function mapChunkRow(row: RagChunkRow): KnowledgeChunk {
  return {
    id: row.id,
    kind: row.kind,
    snapshot_date: row.snapshot_date,
    text: row.text,
    data: row.data_json ? (JSON.parse(row.data_json) as Record<string, unknown>) : null,
    source: {
      path: row.source_path,
      headings: JSON.parse(row.headings_json) as string[],
      line_start: row.line_start,
      line_end: row.line_end,
    },
  };
}

function scoreLexicalChunks(
  query: string,
  chunks: KnowledgeChunk[]
): Array<{ chunk: KnowledgeChunk; score: number }> {
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return [];

  const normalizedQuery = query.toLowerCase().replace(/ё/g, "е").trim();
  const docTokens = chunks.map((chunk) => ({
    chunk,
    lowerText: chunk.text.toLowerCase().replace(/ё/g, "е"),
    tokens: new Set(tokenize(chunk.text)),
  }));

  // Compute IDF over 106 chunks
  const n = docTokens.length || 1;
  const idf = new Map<string, number>();
  for (const qt of queryTokens) {
    let df = 0;
    for (const doc of docTokens) {
      if (doc.tokens.has(qt) || doc.lowerText.includes(qt)) {
        df += 1;
      }
    }
    idf.set(qt, Math.log((n + 1) / (df + 0.5)) + 1);
  }

  const scored: Array<{ chunk: KnowledgeChunk; score: number }> = [];
  for (const doc of docTokens) {
    let score = 0;
    for (const qt of queryTokens) {
      const weight = idf.get(qt) ?? 1;
      if (doc.tokens.has(qt)) {
        score += weight * 1.5;
      } else if (qt.length >= 4 && doc.lowerText.includes(qt)) {
        score += weight * 0.9;
      } else if (qt.length >= 5) {
        const stem = qt.slice(0, Math.max(4, qt.length - 2));
        if (doc.lowerText.includes(stem)) {
          score += weight * 0.6;
        }
      }
    }

    // Boost exact phrase or entity ID matches
    if (normalizedQuery.length >= 4 && doc.lowerText.includes(normalizedQuery)) {
      score += 4;
    }

    if (score > 0) {
      scored.push({ chunk: doc.chunk, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

async function queryVectorize(
  env: Pick<Env, "AI" | "VECTORIZE">,
  query: string,
  topK: number
): Promise<Array<{ id: string; score: number }> | null> {
  if (!env.AI || !env.VECTORIZE) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);

  try {
    const vectorPromise = (async () => {
      const embedRes = (await env.AI!.run("@cf/baai/bge-m3", {
        text: [query],
      })) as { data?: number[][] };
      const vector = embedRes?.data?.[0];
      if (!Array.isArray(vector) || vector.length === 0) return null;

      const vecRes = await env.VECTORIZE!.query(vector, {
        topK,
        returnMetadata: "all",
      });
      return (vecRes.matches ?? []).map((m) => ({ id: m.id, score: m.score }));
    })();

    const timeoutPromise = new Promise<null>((resolve) => {
      controller.signal.addEventListener("abort", () => resolve(null), { once: true });
    });

    return await Promise.race([vectorPromise, timeoutPromise]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Hybrid search across RAG chunks: fast D1 lexical scoring (<1 ms CPU for 106 chunks)
 * fused via RRF with optional Cloudflare Vectorize semantic results.
 */
export async function searchKnowledge(
  env: Pick<Env, "DB" | "AI" | "VECTORIZE">,
  query: string,
  limit = 5
): Promise<KnowledgeSearchResult> {
  const safeLimit = Math.max(1, Math.min(limit, 12));

  const rows = await env.DB.prepare(
    "SELECT id, kind, snapshot_date, text, data_json, source_path, headings_json, line_start, line_end FROM rag_chunks"
  ).all<RagChunkRow>();

  const chunks = (rows.results ?? []).map(mapChunkRow);
  const chunkById = new Map(chunks.map((c) => [c.id, c]));

  const lexicalTop = scoreLexicalChunks(query, chunks).slice(0, safeLimit * 2);
  const publicQuery = publicSearchQuery(query);
  const vectorMatches = publicQuery ? await queryVectorize(env, publicQuery, safeLimit * 2) : null;

  if (!vectorMatches || vectorMatches.length === 0) {
    return {
      query,
      mode: "lexical_fallback",
      hits: lexicalTop.slice(0, safeLimit).map((item) => ({
        chunk: item.chunk,
        score: Number(item.score.toFixed(4)),
        matchedBy: "lexical",
      })),
    };
  }

  // Reciprocal Rank Fusion (RRF)
  const k = 60;
  const rrfScores = new Map<
    string,
    { score: number; hasLexical: boolean; hasVector: boolean }
  >();

  lexicalTop.forEach((item, idx) => {
    const prev = rrfScores.get(item.chunk.id) ?? {
      score: 0,
      hasLexical: false,
      hasVector: false,
    };
    prev.score += 1 / (k + idx + 1);
    prev.hasLexical = true;
    rrfScores.set(item.chunk.id, prev);
  });

  vectorMatches.forEach((item, idx) => {
    if (!chunkById.has(item.id)) return;
    const prev = rrfScores.get(item.id) ?? {
      score: 0,
      hasLexical: false,
      hasVector: false,
    };
    prev.score += 1 / (k + idx + 1);
    prev.hasVector = true;
    rrfScores.set(item.id, prev);
  });

  const hits: KnowledgeSearchHit[] = [...rrfScores.entries()]
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, safeLimit)
    .map(([id, meta]) => ({
      chunk: chunkById.get(id)!,
      score: Number(meta.score.toFixed(6)),
      matchedBy:
        meta.hasLexical && meta.hasVector
          ? "hybrid"
          : meta.hasVector
            ? "vector"
            : "lexical",
    }));

  return {
    query,
    mode: "hybrid",
    hits,
  };
}
