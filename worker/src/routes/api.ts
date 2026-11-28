import {
  formatMetricsCsv,
  getBusinessMetricsReport,
  recordBlockedInjection,
  recordSessionStageMetric,
} from "../analytics/metrics.ts";
import { LlmUnavailableError } from "../agent/llm-client.ts";
import { runChatTurn, type LlmCaller } from "../agent/orchestrator.ts";
import { resolveAddress } from "../domain/address.ts";
import {
  applyAddressToSessionState,
  applyTariffToSessionState,
  createInitialSessionState,
  requestCoverageCheck,
  submitApplication,
} from "../domain/applications.ts";
import { getCurrentDateIso } from "../domain/date.ts";
import type {
  AddressInput,
  ChatClientAction,
  ChatMessageRecord,
  Env,
  PeriodDays,
  SessionState,
} from "../types.ts";

interface SessionRow {
  id: string;
  session_token_hash: string;
  state_json: string;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  role: "user" | "assistant";
  content: string;
  meta_json: string | null;
  created_at: string;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function generateRandomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text.trim()) return {};
  if (text.length > 32768) {
    throw new HttpError("Payload too large", 413);
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new HttpError("JSON object expected", 400);
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError("Invalid JSON payload", 400);
  }
}

class HttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function logAnalyticsEvent(
  env: Env,
  sessionId: string | null,
  eventType: string,
  stage?: string,
  payload?: Record<string, unknown>
): Promise<void> {
  if (env.ENABLE_RAW_ANALYTICS !== "true") {
    return;
  }
  try {
    await env.DB
      .prepare(
        "INSERT INTO analytics_events (id, session_id, event_type, stage, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .bind(
        `evt-${crypto.randomUUID().slice(0, 10)}`,
        sessionId,
        eventType,
        stage ?? null,
        payload ? JSON.stringify(payload) : null,
        new Date().toISOString()
      )
      .run();
  } catch {
    // Non-fatal diagnostics failure must not break user flow
  }
}

async function loadAuthorizedSession(
  db: D1Database,
  sessionId: string,
  token: string | null
): Promise<{ row: SessionRow; state: SessionState }> {
  if (!token || !token.trim()) {
    throw new HttpError("Missing X-Session-Token header", 401);
  }
  const row = await db
    .prepare("SELECT * FROM sessions WHERE id = ?")
    .bind(sessionId)
    .first<SessionRow>();
  if (!row) {
    throw new HttpError("Session not found", 404);
  }
  const providedHash = await sha256Hex(token.trim());
  if (providedHash !== row.session_token_hash) {
    throw new HttpError("Invalid session token", 403);
  }
  return {
    row,
    state: JSON.parse(row.state_json) as SessionState,
  };
}

async function loadSessionMessages(
  db: D1Database,
  sessionId: string
): Promise<ChatMessageRecord[]> {
  const rows = await db
    .prepare(
      "SELECT id, role, content, meta_json, created_at FROM messages WHERE session_id = ? ORDER BY created_at ASC"
    )
    .bind(sessionId)
    .all<MessageRow>();

  return (rows.results ?? []).map((r) => {
    const meta = r.meta_json
      ? (JSON.parse(r.meta_json) as {
          cards?: ChatMessageRecord["cards"];
          sources?: ChatMessageRecord["sources"];
          actionRequired?: ChatMessageRecord["actionRequired"];
        })
      : {};
    return {
      id: r.id,
      role: r.role,
      content: r.content,
      cards: meta.cards,
      sources: meta.sources,
      actionRequired: meta.actionRequired,
      created_at: r.created_at,
    };
  });
}

export async function handleHealth(env: Env): Promise<Response> {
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
      currentDateIso: getCurrentDateIso(env),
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

export async function handleApiRequest(
  request: Request,
  env: Env,
  deps?: { llmCaller?: LlmCaller }
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  try {
    if (path === "/api/health" && method === "GET") {
      return handleHealth(env);
    }

    // POST /api/session
    if (path === "/api/session" && method === "POST") {
      const body = await parseJsonBody(request);
      const requestedId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
      const tokenHeader = request.headers.get("X-Session-Token");

      if (requestedId && tokenHeader) {
        try {
          const { state } = await loadAuthorizedSession(env.DB, requestedId, tokenHeader);
          const messages = await loadSessionMessages(env.DB, requestedId);
          return jsonResponse({
            sessionId: requestedId,
            resumed: true,
            state,
            messages,
          });
        } catch (err) {
          if (err instanceof HttpError && err.status !== 404) {
            throw err;
          }
          // If session ID was expired/missing, fall through to create fresh session
        }
      }

      const sessionId = `sess-${crypto.randomUUID()}`;
      const sessionToken = generateRandomToken();
      const tokenHash = await sha256Hex(sessionToken);
      const initialState = createInitialSessionState();
      const now = new Date().toISOString();

      await env.DB.prepare(
        "INSERT INTO sessions (id, session_token_hash, state_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
        .bind(sessionId, tokenHash, JSON.stringify(initialState), now, now)
        .run();

      await recordSessionStageMetric(env.DB, { sessionId, stage: "opened" });
      await logAnalyticsEvent(env, sessionId, "chat_opened", "greeting");

      return jsonResponse(
        {
          sessionId,
          sessionToken,
          resumed: false,
          state: initialState,
          messages: [],
        },
        201
      );
    }

    // GET /api/session/:id
    if (path.startsWith("/api/session/") && method === "GET") {
      const sessionId = decodeURIComponent(path.slice("/api/session/".length)).trim();
      if (!sessionId) throw new HttpError("Missing sessionId", 400);

      const { state } = await loadAuthorizedSession(
        env.DB,
        sessionId,
        request.headers.get("X-Session-Token")
      );
      const messages = await loadSessionMessages(env.DB, sessionId);
      return jsonResponse({ sessionId, state, messages });
    }

    // POST /api/chat
    if (path === "/api/chat" && method === "POST") {
      const body = await parseJsonBody(request);
      const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
      if (!sessionId) throw new HttpError("sessionId is required", 400);

      const { state } = await loadAuthorizedSession(
        env.DB,
        sessionId,
        request.headers.get("X-Session-Token")
      );

      const rawMessage = typeof body.message === "string" ? body.message : "";
      const clientAction =
        body.clientAction && typeof body.clientAction === "object"
          ? (body.clientAction as ChatClientAction)
          : undefined;

      if (!rawMessage.trim() && !clientAction) {
        throw new HttpError("message or clientAction is required", 400);
      }
      if (rawMessage.length > 2000) {
        throw new HttpError("Message exceeds 2000 characters limit", 400);
      }

      const history = await loadSessionMessages(env.DB, sessionId);

      try {
        const result = await runChatTurn({
          env,
          state,
          history,
          userMessage: rawMessage,
          clientAction,
          llmCaller: deps?.llmCaller,
        });

        const now = new Date().toISOString();
        if (rawMessage.trim()) {
          await env.DB.prepare(
            "INSERT INTO messages (id, session_id, role, content, meta_json, created_at) VALUES (?, ?, 'user', ?, NULL, ?)"
          )
            .bind(`msg-${crypto.randomUUID().slice(0, 10)}`, sessionId, rawMessage.trim(), now)
            .run();
        }

        const assistantTime = new Date(Date.now() + 1).toISOString();
        await env.DB.prepare(
          "INSERT INTO messages (id, session_id, role, content, meta_json, created_at) VALUES (?, ?, 'assistant', ?, ?, ?)"
        )
          .bind(
            `msg-${crypto.randomUUID().slice(0, 10)}`,
            sessionId,
            result.reply,
            JSON.stringify({
              cards: result.cards,
              sources: result.sources,
              actionRequired: result.actionRequired,
            }),
            assistantTime
          )
          .run();

        await env.DB.prepare("UPDATE sessions SET state_json = ?, updated_at = ? WHERE id = ?")
          .bind(JSON.stringify(result.state), assistantTime, sessionId)
          .run();

        const injectionBlocked = result.analyticsEvents.some(
          (e) => e.eventType === "prompt_injection_blocked"
        );
        if (injectionBlocked) {
          await recordBlockedInjection(env.DB);
        } else {
          await recordSessionStageMetric(env.DB, { sessionId, stage: "engaged" });
          const reachedForm =
            result.actionRequired === "open_application_form" ||
            result.actionRequired === "open_coverage_form" ||
            result.cards.some((c) => c.type === "application_summary" && c.ready);
          if (reachedForm) {
            await recordSessionStageMetric(env.DB, { sessionId, stage: "reached_form" });
          }
        }

        for (const evt of result.analyticsEvents) {
          await logAnalyticsEvent(env, sessionId, evt.eventType, evt.stage, evt.payload);
        }

        return jsonResponse({
          sessionId,
          reply: result.reply,
          state: result.state,
          cards: result.cards,
          sources: result.sources,
          actionRequired: result.actionRequired,
        });
      } catch (err) {
        if (err instanceof LlmUnavailableError) {
          await logAnalyticsEvent(env, sessionId, "llm_error", state.stage, {
            status: err.status,
          });
          return jsonResponse(
            {
              error: err.message,
              code: "LLM_UNAVAILABLE",
              state,
            },
            err.status
          );
        }
        throw err;
      }
    }

    // POST /api/applications
    if (path === "/api/applications" && method === "POST") {
      const body = await parseJsonBody(request);
      const idempotencyKey =
        typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
      const customerName =
        typeof body.customerName === "string" ? body.customerName.trim() : "";
      const customerPhone =
        typeof body.customerPhone === "string" ? body.customerPhone.trim() : "";
      const comment = typeof body.comment === "string" ? body.comment.trim() : null;
      const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : null;

      if (!idempotencyKey) throw new HttpError("idempotencyKey is required", 400);

      let effectiveState: SessionState;
      if (sessionId) {
        const loaded = await loadAuthorizedSession(
          env.DB,
          sessionId,
          request.headers.get("X-Session-Token")
        );
        effectiveState = loaded.state;
      } else {
        // Reconstruct and validate state server-side for standalone API calls
        const addressInput =
          body.addressInput && typeof body.addressInput === "object"
            ? (body.addressInput as AddressInput)
            : null;
        const tariffId = typeof body.tariffId === "string" ? body.tariffId.trim() : "";
        const periodDaysRaw = Number(body.periodDays ?? 30);
        const periodDays: PeriodDays =
          periodDaysRaw === 90 || periodDaysRaw === 180 || periodDaysRaw === 365
            ? periodDaysRaw
            : 30;
        if (!addressInput || !tariffId) {
          throw new HttpError(
            "Either sessionId + X-Session-Token or (addressInput + tariffId) is required",
            400
          );
        }
        const resolution = await resolveAddress(env.DB, addressInput);
        effectiveState = applyAddressToSessionState(
          createInitialSessionState(),
          addressInput,
          resolution
        );
        effectiveState = applyTariffToSessionState(effectiveState, tariffId, periodDays);
        if (Array.isArray(body.selectedEquipmentIds)) {
          effectiveState.selectedEquipmentIds = body.selectedEquipmentIds.filter(
            (x): x is string => typeof x === "string"
          );
        }
        if (body.ontMode === "buy" || body.ontMode === "rent" || body.ontMode === "client_has_ont") {
          effectiveState.ontMode = body.ontMode;
        }
      }

      const currentDateIso = getCurrentDateIso(env);
      let submitted;
      try {
        submitted = await submitApplication(
          env.DB,
          {
            idempotencyKey,
            sessionId,
            state: effectiveState,
            customerName,
            customerPhone,
            comment,
          },
          currentDateIso
        );
      } catch (err) {
        throw new HttpError(err instanceof Error ? err.message : "Validation failed", 400);
      }

      if (sessionId && submitted.created) {
        const nextState: SessionState = {
          ...effectiveState,
          stage: "submitted",
          confirmed: true,
          lastApplicationId: submitted.application.id,
        };
        await env.DB.prepare("UPDATE sessions SET state_json = ?, updated_at = ? WHERE id = ?")
          .bind(JSON.stringify(nextState), new Date().toISOString(), sessionId)
          .run();
      }

      if (submitted.created) {
        await recordSessionStageMetric(env.DB, { sessionId, stage: "application_submitted" });
        await logAnalyticsEvent(env, sessionId, "application_submitted", "submitted", {
          tariffId: submitted.application.tariff_id,
          periodDays: submitted.application.period_days,
        });
      }

      return jsonResponse(submitted, submitted.created ? 201 : 200);
    }

    // POST /api/coverage-requests
    if (path === "/api/coverage-requests" && method === "POST") {
      const body = await parseJsonBody(request);
      const idempotencyKey =
        typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
      const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : null;
      const addressText = typeof body.addressText === "string" ? body.addressText.trim() : "";
      const addressId = typeof body.addressId === "string" ? body.addressId.trim() : null;
      const customerName =
        typeof body.customerName === "string" ? body.customerName.trim() : "";
      const customerPhone =
        typeof body.customerPhone === "string" ? body.customerPhone.trim() : "";
      const comment = typeof body.comment === "string" ? body.comment.trim() : null;
      const reasonRaw = typeof body.reason === "string" ? body.reason : "address_not_in_db";
      const reason =
        reasonRaw === "no_available_offers" || reasonRaw === "unknown_coverage"
          ? reasonRaw
          : "address_not_in_db";

      let sessionState: SessionState | null = null;
      if (sessionId) {
        const loaded = await loadAuthorizedSession(
          env.DB,
          sessionId,
          request.headers.get("X-Session-Token")
        );
        sessionState = loaded.state;
      }

      let result;
      try {
        result = await requestCoverageCheck(env.DB, {
          idempotencyKey,
          sessionId,
          addressId: addressId ?? sessionState?.resolvedAddress?.address?.id ?? null,
          addressText: addressText || sessionState?.resolvedAddress?.formattedAddress || "",
          reason,
          customerName,
          customerPhone,
          comment,
        });
      } catch (err) {
        throw new HttpError(err instanceof Error ? err.message : "Validation failed", 400);
      }

      if (sessionId && sessionState && result.created) {
        const nextState: SessionState = {
          ...sessionState,
          lastCoverageRequestId: result.coverageRequest.id,
        };
        await env.DB.prepare("UPDATE sessions SET state_json = ?, updated_at = ? WHERE id = ?")
          .bind(JSON.stringify(nextState), new Date().toISOString(), sessionId)
          .run();
      }

      if (result.created) {
        await recordSessionStageMetric(env.DB, { sessionId, stage: "coverage_requested" });
        await logAnalyticsEvent(env, sessionId, "coverage_check_requested", "address", {
          reason,
        });
      }

      return jsonResponse(result, result.created ? 201 : 200);
    }

    // POST /api/handoff
    if (path === "/api/handoff" && method === "POST") {
      const body = await parseJsonBody(request);
      const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
      const reason =
        typeof body.reason === "string" && body.reason.trim()
          ? body.reason.trim().slice(0, 300)
          : "Запрос соединения с оператором";

      if (!sessionId) throw new HttpError("sessionId is required", 400);
      const { state } = await loadAuthorizedSession(
        env.DB,
        sessionId,
        request.headers.get("X-Session-Token")
      );
      const messages = await loadSessionMessages(env.DB, sessionId);

      const summary = {
        sessionId,
        reason,
        address: state.resolvedAddress?.formattedAddress ?? null,
        zoneId: state.resolvedAddress?.zoneId ?? null,
        technology: state.resolvedAddress?.technology ?? null,
        coverageStatus: state.resolvedAddress?.coverageStatus ?? "unknown",
        selectedTariffId: state.selectedTariffId,
        selectedPeriodDays: state.selectedPeriodDays,
        routerModel: state.clientRouter?.model ?? null,
        routerStatus: state.routerCheck?.status ?? null,
        selectedEquipmentIds: state.selectedEquipmentIds,
        recentMessagesCount: messages.length,
        channel: "callback_summary",
        contactPhone: "+7 (812) 386-20-20",
      };

      await logAnalyticsEvent(env, sessionId, "operator_handoff_prepared", state.stage);

      return jsonResponse({ ok: true, summary });
    }

    // GET /api/metrics (protected by ADMIN_TOKEN)
    if (path === "/api/metrics" && method === "GET") {
      const adminToken = env.ADMIN_TOKEN?.trim();
      if (!adminToken) {
        return jsonResponse({ error: "ADMIN_TOKEN is not configured" }, 503);
      }
      const auth = request.headers.get("Authorization") ?? "";
      const expected = `Bearer ${adminToken}`;
      if (auth !== expected) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }

      const daysParam = Number(url.searchParams.get("days") ?? 30);
      const format = (url.searchParams.get("format") ?? "json").toLowerCase();
      const report = await getBusinessMetricsReport(env.DB, Number.isFinite(daysParam) ? daysParam : 30);

      if (format === "csv") {
        return new Response(formatMetricsCsv(report), {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="skynet-metrics.csv"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      return jsonResponse(report);
    }

    return jsonResponse({ error: "Not found" }, 404);
  } catch (err) {
    if (err instanceof HttpError) {
      return jsonResponse({ error: err.message }, err.status);
    }
    return jsonResponse(
      { error: err instanceof Error ? err.message : "Internal server error" },
      500
    );
  }
}
