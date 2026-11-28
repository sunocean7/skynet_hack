export interface Env {
  DB: D1Database;
  AI?: Ai;
  VECTORIZE?: VectorizeIndex;
  ASSETS?: Fetcher;
  LLM_PROVIDER?: string;
  LLM_MODEL?: string;
  LLM_BASE_URL?: string;
  LLM_API_KEY?: string;
  DEMO_DATE_OVERRIDE?: string;
  ADMIN_TOKEN?: string;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function handleHealth(env: Env): Promise<Response> {
  try {
    const [zones, addresses, tariffs, routers, ragChunks] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS count FROM zones").first<{ count: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM addresses").first<{ count: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM tariffs").first<{ count: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM routers").first<{ count: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM rag_chunks").first<{ count: number }>(),
    ]);

    return jsonResponse({
      ok: true,
      service: "skynet-assistant-worker",
      bindings: {
        db: true,
        ai: Boolean(env.AI),
        vectorize: Boolean(env.VECTORIZE),
        assets: Boolean(env.ASSETS),
      },
      llmProvider: env.LLM_PROVIDER || "workers-ai",
      counts: {
        zones: zones?.count ?? 0,
        addresses: addresses?.count ?? 0,
        tariffs: tariffs?.count ?? 0,
        routers: routers?.count ?? 0,
        rag_chunks: ragChunks?.count ?? 0,
      },
    });
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Database health check failed",
      },
      500
    );
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health" && request.method === "GET") {
      return handleHealth(env);
    }

    if (url.pathname.startsWith("/api/")) {
      return jsonResponse({ error: "Not found" }, 404);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return jsonResponse({ error: "Static assets directory is not built yet" }, 404);
  },
};
