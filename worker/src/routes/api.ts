import {
  formatMetricsCsv,
  getBusinessMetricsReport,
  chatMetricWrites,
  countModelDecision,
} from "../analytics/metrics.ts";
import { runChatTurn, type LlmCaller } from "../agent/orchestrator.ts";
import { normalizePhrase, readAddress } from "../agent/language.ts";
import { coverageLocationKey, formatAddressText, resolveAddress, sameServiceLocation } from "../domain/address.ts";
import {
  createInitialSessionState,
  QuoteConflictError,
  requestCoverageCheck,
  replayCoverageRequest,
  submitApplication,
} from "../domain/applications.ts";
import { getCurrentDateIso } from "../domain/date.ts";
import { holdsSessionLease } from "../domain/session-write.ts";
import type { ChatClientAction, ChatTurnResult, Env, SessionState } from "../types.ts";
import { takeQuota } from "./quota.ts";

type Body = Record<string, unknown>;
type TurnProof = { id: string; payload: string };
type Session = { id: string; state: SessionState; chatRevision: string | null; turnProof?: TurnProof; addressDraftHash?: string; coverageAddressHash?: string };
type AddressDraft = { input: NonNullable<SessionState["addressInput"]>; formattedAddress: string };

class HttpError extends Error {
  status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function jsonResponse(body: unknown, status = 200): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (status === 429) headers["Retry-After"] = "60";
  return new Response(JSON.stringify(body), { status, headers });
}

async function digest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function newToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

async function readBody(req: Request): Promise<Body> {
  const body = req.body;
  if (!body) return {};
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let size = 0,
    text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32768) {
        await reader.cancel();
        throw new HttpError("Слишком большой запрос.", 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  if (!text.trim()) return {};
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {
    /* The same error applies to malformed JSON and non-object bodies. */
  }
  throw new HttpError("Ожидался объект JSON.", 400);
}

function field(body: Body, name: string, max: number, required = true): string {
  const value = typeof body[name] === "string" ? body[name].trim() : "";
  if (value.length > max || (required && !value))
    throw new HttpError("Проверьте поле " + name + ".", 400);
  return value;
}

const unknownCity = "Населённый пункт не подтверждён";
const addressStorageVersion = 2;

// Keep only catalogue-backed address text in resumable sessions. The explicit coverage form accepts
// an unknown address separately. The transcript and free-text notes never become a database record.
async function resumableState(
  db: D1Database,
  original: SessionState,
): Promise<SessionState> {
  const state = structuredClone(original);
  state.needs.notes = null;
  const input = state.addressInput;
  const resolution = state.resolvedAddress;
  if (input) {
    // Validate each field on its own. A shared street name cannot establish the city.
    const catalog = resolution?.address ?? await db.prepare(
      "SELECT " +
        "(SELECT region FROM addresses WHERE region=? LIMIT 1) AS region," +
        "(SELECT locality FROM addresses WHERE locality=? LIMIT 1) AS locality," +
        "(SELECT municipal_area FROM addresses WHERE municipal_area=? LIMIT 1) AS municipal_area," +
        "(SELECT street FROM addresses WHERE street=? LIMIT 1) AS street",
    ).bind(input.region ?? null, input.locality ?? null, input.municipal_area ?? null, resolution?.canonicalStreet ?? input.street ?? null)
      .first<{ region: string | null; locality: string | null; municipal_area: string | null; street: string | null }>();
    const unknownRegion = "Регион не подтверждён";
    const unknownArea = "Район не подтверждён";
    // Omitting an unsupported suffix could turn a distinct property into the confirmed main house.
    const safeNumber = (value: string | null | undefined) => {
      if (!value) return null;
      const number = value.trim();
      if (number === "без корпуса") return number;
      if (/^(?:(?:стр(?:оение)?\.?|корп(?:ус)?\.?)\s*)?\d{1,4}(?:[/-]\d{1,3})?[а-яa-z]?$/iu.test(number)) return number;
      if (/^(?:\d{1,4}\s+)?лит(?:ера|ер)?\.?\s*[а-яa-z]$/iu.test(number)) return number;
      return "Требует уточнения";
    };
    state.addressInput = {
      region: catalog?.region ?? (input.region ? unknownRegion : null),
      locality: catalog?.locality ?? (input.locality ? unknownCity : null),
      municipal_area: catalog?.municipal_area ?? (input.municipal_area ? unknownArea : null),
      street: catalog?.street ?? null,
      house: catalog?.street || !input.street ? safeNumber(input.house) : null,
      building: catalog?.street || !input.street ? safeNumber(input.building) : null,
      property_type: input.property_type,
      urban_showcase_confirmed: input.urban_showcase_confirmed,
    };
    if (resolution && !resolution.address) {
      resolution.formattedAddress = formatAddressText({
        ...state.addressInput,
        region: catalog?.region, locality: catalog?.locality, municipal_area: catalog?.municipal_area,
      });
    }
  }
  return state;
}

async function authorize(
  db: D1Database,
  id: string,
  token: string | null,
): Promise<Session> {
  if (!token || token.length > 128)
    throw new HttpError("Требуется ключ сессии.", 401);
  const row = await db
    .prepare("SELECT session_token_hash,state_json FROM sessions WHERE id=?")
    .bind(id)
    .first<{ session_token_hash: string; state_json: string }>();
  if (!row) throw new HttpError("Сессия не найдена.", 404);
  if ((await digest(token)) !== row.session_token_hash)
    throw new HttpError("Ключ сессии не подходит.", 403);
  const { addressVersion, addressDraftHash, coverageAddressHash, chatWriteId, turnProof, ...stored } = JSON.parse(row.state_json) as
    SessionState & { addressVersion?: number; addressDraftHash?: string; coverageAddressHash?: string; chatWriteId?: string; turnProof?: TurnProof };
  const previous = stored.resolvedAddress;
  if (addressVersion !== addressStorageVersion && stored.addressInput && previous && !previous.address) {
    // Old rows sometimes contain the first indexed city or omit a building qualifier.
    // Only an outstanding choice between buildings of the same identified house is recoverable.
    const first = previous.candidates[0];
    const knownHouse = first && previous.status === "ambiguous_building" &&
      previous.candidates.every(candidate => candidate.locality === first.locality &&
        candidate.street === first.street && candidate.house === first.house);
    stored.addressInput = knownHouse
      ? { region: first.region, locality: first.locality, municipal_area: first.municipal_area,
          street: first.street, house: first.house, building: null, property_type: first.property_type }
      : { locality: unknownCity, property_type: stored.addressInput.property_type };
  }
  return { id, state: await resumableState(db, stored), chatRevision: chatWriteId ?? null, turnProof, addressDraftHash, coverageAddressHash };
}

async function saveChatTurn(
  db: D1Database,
  id: string,
  owner: string,
  state: SessionState,
  turn: ChatTurnResult,
  addressDraftHash?: string,
  coverageAddressHash?: string,
  turnProof?: TurnProof,
) {
  const update = db
    .prepare(
      `
    UPDATE sessions SET state_json=?, updated_at=? WHERE id=?
    AND ${holdsSessionLease}
  `,
    )
    .bind(JSON.stringify({ ...state, addressDraftHash, coverageAddressHash, addressVersion: addressStorageVersion, chatWriteId: owner, turnProof }), new Date().toISOString(), id, id, owner);
  // A late turn cannot emit business events. A failed event rolls back the turn too.
  const [result] = await db.batch([update, ...chatMetricWrites(db, id, owner, turn)]);
  if (result.meta.changes !== 1)
    throw new HttpError("Диалог обновился. Повторите действие.", 409);
}

async function withSessionWrite(
  req: Request,
  env: Env,
  body: Body,
  run: (session: Session, owner: string) => Promise<Response>,
) {
  const id = field(body, "sessionId", 100);
  const token = req.headers.get("X-Session-Token");
  await authorize(env.DB, id, token);
  if (!(await takeQuota(env.DB, "session:" + id, 60, 24)))
    throw new HttpError(
      "Слишком много действий. Попробуйте через минуту.",
      429,
    );
  const owner = crypto.randomUUID();
  const lease = await env.DB.prepare(
    `
    INSERT INTO session_write_leases (session_id,owner,expires_at) VALUES (?,?,unixepoch()+180)
    ON CONFLICT(session_id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at
    WHERE session_write_leases.expires_at<=unixepoch() RETURNING owner
  `,
  )
    .bind(id, owner)
    .first();
  if (!lease) throw new HttpError("Предыдущее действие ещё выполняется. Повторите отправку через несколько секунд.", 409, "session_busy");
  try {
    const session = await authorize(env.DB, id, token);
    return await run(session, owner);
  } finally {
    await env.DB.prepare(
      "DELETE FROM session_write_leases WHERE session_id=? AND owner=?",
    )
      .bind(id, owner)
      .run();
  }
}

async function requireAdmin(req: Request, env: Env) {
  const supplied = req.headers.get("Authorization") ?? "";
  if (
    !supplied.startsWith("Bearer ") ||
    !env.ADMIN_TOKEN ||
    supplied.length > 2048 ||
    (await digest(supplied.slice(7))) !== (await digest(env.ADMIN_TOKEN))
  ) {
    throw new HttpError("Требуется доступ сотрудника.", 401);
  }
}

function parseAction(value: unknown): ChatClientAction | undefined {
  if (value == null) return;
  if (typeof value !== "object" || Array.isArray(value))
    throw new HttpError("Неизвестное действие.", 400);
  const b = value as Body;
  const type = b.type;
  const period = b.periodDays;
  if (
    period !== undefined &&
    period !== 30 &&
    period !== 90 &&
    period !== 180 &&
    period !== 365
  )
    throw new HttpError("Недоступный период оплаты.", 400);
  if (type === "select_tariff")
    return { type, tariffId: field(b, "tariffId", 80), periodDays: period };
  if (type === "select_period" && period) return { type, periodDays: period };
  if (type === "toggle_equipment") {
    if (b.selected !== undefined && typeof b.selected !== "boolean")
      throw new HttpError("Уточните выбор оборудования.", 400);
    return { type, equipmentId: field(b, "equipmentId", 80), selected: b.selected };
  }
  if (
    type === "set_ont_mode" &&
    (b.ontMode === "buy" ||
      b.ontMode === "rent" ||
      b.ontMode === "client_has_ont")
  )
    return { type, ontMode: b.ontMode };
  if (type === "keep_current_router" || type === "provide_router_later" || type === "prepare_application")
    return { type };
  throw new HttpError("Неизвестное действие.", 400);
}

function formFields(body: Body, sessionId: string) {
  if (body.consent !== true)
    throw new HttpError("Подтвердите отправку заявки.", 400);
  return {
    sessionId,
    idempotencyKey: field(body, "idempotencyKey", 120),
    customerName: field(body, "customerName", 100),
    customerPhone: field(body, "customerPhone", 32),
    comment: field(body, "comment", 500, false) || null,
  };
}

function handleValidation(error: unknown): never {
  if (error instanceof QuoteConflictError)
    throw new HttpError(error.message, 409, error.code);
  if (error instanceof Error && /^[А-ЯЁ]/u.test(error.message))
    throw new HttpError(error.message, 400);
  throw error;
}

function operatorSummary(state: SessionState) {
  return {
    address: state.resolvedAddress?.address
      ? formatAddressText(state.resolvedAddress.address)
      : null,
    zoneId: state.resolvedAddress?.zoneId ?? null,
    technology: state.resolvedAddress?.technology ?? null,
    coverageStatus: state.resolvedAddress?.coverageStatus ?? "unknown",
    selectedTariffId: state.selectedTariffId,
    selectedPeriodDays: state.selectedPeriodDays,
    routerModel: state.routerCheck?.router?.model ?? null,
    routerStatus: state.routerCheck?.status ?? null,
    selectedEquipmentIds: state.selectedEquipmentIds,
    stage: state.stage,
    needs: {
      usersCount: state.needs.usersCount,
      highResVideo: state.needs.highResVideo,
      simultaneousCalls: state.needs.simultaneousCalls,
      gaming: state.needs.gaming,
      largeDownloads: state.needs.largeDownloads,
      monthlyBudgetRub: state.needs.monthlyBudgetRub ?? null,
      simultaneousCallsCount: state.needs.simultaneousCallsCount ?? null,
    },
    applicationId: state.lastApplicationId,
    coverageRequestId: state.lastCoverageRequestId,
  };
}

type TicketRow = {
  id: string;
  status: string;
  created_at: string;
  summary_json: string;
};
function ticketView(row: TicketRow) {
  return {
    id: row.id,
    status: row.status,
    createdAt: row.created_at,
    summary: JSON.parse(row.summary_json),
  };
}

export async function handleHealth(env: Env) {
  try {
    const ready = await env.DB.prepare(
      `SELECT EXISTS(SELECT 1 FROM tariffs) AND EXISTS(SELECT 1 FROM addresses)
        AND EXISTS(SELECT 1 FROM zones)
        AND NOT EXISTS(SELECT 1 FROM tariffs t LEFT JOIN zones z ON z.id=t.zone_id WHERE z.id IS NULL)
        AND NOT EXISTS(SELECT 1 FROM addresses a LEFT JOIN zones z ON z.id=a.zone_id
          WHERE a.coverage_status='demo_confirmed' AND z.id IS NULL)
        AND EXISTS(SELECT 1 FROM routers) AND EXISTS(SELECT 1 FROM rag_chunks)
        AND (SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name IN
          ('sessions','applications','coverage_requests','operator_tickets','session_write_leases',
           'request_buckets','funnel_stages','blocked_counts','model_usage')) = 9 AS ready`,
    ).first<{ ready: number }>();
    return jsonResponse({ ok: !!ready?.ready }, ready?.ready ? 200 : 503);
  } catch {
    return jsonResponse({ ok: false }, 503);
  }
}

export async function handleApiRequest(
  req: Request,
  env: Env,
  deps?: { llmCaller?: LlmCaller },
): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  try {
    if (path === "/api/health" && req.method === "GET")
      return await handleHealth(env);
    if (path === "/api/session" && req.method === "POST") {
      const body = await readBody(req);
      const id = field(body, "sessionId", 100, false);
      if (id) {
        try {
          const { state, chatRevision } = await authorize(
            env.DB,
            id,
            req.headers.get("X-Session-Token"),
          );
          return jsonResponse({
            sessionId: id,
            resumed: true,
            chatRevision,
            state,
            messages: [],
          });
        } catch (e) {
          if (!(e instanceof HttpError && e.status === 404)) throw e;
        }
      }
      const ip = req.headers.get("CF-Connecting-IP");
      // When deployed with an admin secret, use a rotating, blinded per-client bucket key.
      const group =
        ip && env.ADMIN_TOKEN
          ? await digest(
              env.ADMIN_TOKEN + new Date().toISOString().slice(0, 10) + ip,
            )
          : "shared";
      if (
        !(await takeQuota(
          env.DB,
          "new-session:" + group,
          60,
          group === "shared" ? 60 : 12,
        ))
      )
        throw new HttpError("Попробуйте открыть чат через минуту.", 429);
      const sessionId = "sess-" + crypto.randomUUID(),
        sessionToken = newToken(),
        state = createInitialSessionState(),
        now = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO sessions (id,session_token_hash,state_json,created_at,updated_at) VALUES (?,?,?,?,?)",
        ).bind(
          sessionId,
          await digest(sessionToken),
          JSON.stringify(state),
          now,
          now,
        ),
        env.DB.prepare(
          "INSERT INTO funnel_stages (session_id,stage) VALUES (?,'opened')",
        ).bind(sessionId),
      ]);
      return jsonResponse(
        { sessionId, sessionToken, resumed: false, chatRevision: null, state, messages: [] },
        201,
      );
    }
    if (path.startsWith("/api/session/") && req.method === "GET") {
      const { id, state } = await authorize(
        env.DB,
        path.slice("/api/session/".length),
        req.headers.get("X-Session-Token"),
      );
      return jsonResponse({ sessionId: id, state, messages: [] });
    }
    if (path === "/api/chat" && req.method === "POST") {
      const body = await readBody(req);
      const raw = field(body, "message", 2000, false),
        action = parseAction(body.clientAction);
      if (!raw && !action) throw new HttpError("Введите сообщение.", 400);
      return await withSessionWrite(
        req,
        env,
        body,
        async ({ id, state, addressDraftHash, coverageAddressHash, chatRevision, turnProof }, owner) => {
          // The open tab may return the previous address. Only recover the exact draft
          // issued to this session and still associated with its latest turn.
          const fingerprint = (value: unknown) => digest(JSON.stringify([req.headers.get("X-Session-Token"), value]));
          const draft = addressDraftHash && body.addressDraft && await fingerprint(body.addressDraft) === addressDraftHash
            ? body.addressDraft as AddressDraft : null;
          let nextProof: TurnProof | undefined;
          if (body.clientTurnId !== undefined) {
            const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
            const turnId = field(body, "clientTurnId", 36);
            if (!uuid.test(turnId) || (body.previousChatRevision !== null &&
                (typeof body.previousChatRevision !== "string" || !uuid.test(body.previousChatRevision))))
              throw new HttpError("Обновите диалог перед повтором.", 400);
            nextProof = { id: await fingerprint(turnId),
              payload: await fingerprint([turnId, body.previousChatRevision, raw, action, body.addressDraft ?? null]) };
            const applied = nextProof.id === turnProof?.id;
            if (applied && nextProof.payload !== turnProof?.payload)
              throw new HttpError("Содержимое повторного запроса изменилось. Проверьте сообщение и отправьте его заново.", 409, "turn_id_conflict");
            if (applied || body.previousChatRevision !== chatRevision) {
              const receipt = state.lastApplicationId ?? state.lastCoverageRequestId;
              const summary = receipt ? "Номер вашего обращения — " + receipt + "." :
                state.selectedTariffId ? "Проверить сохранённые условия можно кнопкой «Оформить»." :
                state.resolvedAddress?.coverageStatus === "demo_confirmed" ? "Чтобы увидеть варианты ещё раз, напишите «Покажи тарифы»." : "";
              const reply = applied
                ? (action ? "Предыдущее действие уже выполнено." : "Предыдущее сообщение уже обработано. Если нужен текст пропущенного ответа, задайте вопрос ещё раз.")
                : "С момента запроса диалог изменился. Я восстановил актуальный подбор. Если действие ещё нужно, выберите его заново.";
              return jsonResponse({ sessionId: id, state, chatRevision, addressDraft: draft, cards: [], sources: [],
                degraded: false, actionRequired: "none", recovery: applied ? "applied" : "changed", reply: [reply, summary].filter(Boolean).join(" ") });
            }
          }
          if (state.resolvedAddress && draft) {
            state.addressInput = draft.input;
            state.resolvedAddress.formattedAddress = draft.formattedAddress;
          }
          const turn = await runChatTurn({
            env,
            state,
            history: [],
            userMessage: raw,
            clientAction: action,
            llmCaller: deps?.llmCaller,
          });
          // Unknown streets are removed from chat storage. Compare a recheck with the
          // separately submitted coverage request before deciding its receipt belongs to a past address.
          if (state.lastCoverageRequestId && !turn.state.lastCoverageRequestId && turn.state.addressInput?.street &&
              turn.state.addressInput.house && !turn.state.resolvedAddress?.address) {
            const address = await env.DB.prepare("SELECT address_text FROM coverage_requests WHERE session_id=? AND id=?")
              .bind(id, state.lastCoverageRequestId).first<string>("address_text");
            if (address && sameServiceLocation(
              readAddress(normalizePhrase(address), createInitialSessionState()), turn.state.addressInput,
            )) {
              turn.state.lastCoverageRequestId = state.lastCoverageRequestId;
              turn.state.previousReceiptId = state.previousReceiptId;
            }
          }
          const next = await resumableState(env.DB, turn.state);
          const input = turn.state.addressInput;
          const safe = next.addressInput;
          const needsDraft = input && safe && (
            input.street && !safe.street || input.locality && safe.locality === unknownCity && input.locality !== unknownCity
          );
          const addressDraft: AddressDraft | null = needsDraft && turn.state.resolvedAddress
            ? { input, formattedAddress: turn.state.resolvedAddress.formattedAddress } : null;
          const locationKey = coverageLocationKey(input);
          const checkedThisTurn = turn.analyticsEvents.some(event => event.eventType === "address_checked");
          const coverageHash = checkedThisTurn
            ? (locationKey ? await fingerprint(locationKey) : undefined) : coverageAddressHash;
          await saveChatTurn(env.DB, id, owner, next, turn, addressDraft ? await fingerprint(addressDraft) : undefined, coverageHash, nextProof);
          if (turn.modelDecision) {
            try {
              await countModelDecision(env.DB, turn.modelDecision);
            } catch {
              console.warn("Model usage counter unavailable");
            }
          }
          return jsonResponse({
            sessionId: id,
            chatRevision: owner,
            reply: turn.reply,
            state: next,
            addressDraft,
            cards: turn.cards,
            sources: turn.sources,
            degraded: turn.degraded === true,
            actionRequired: turn.actionRequired,
          });
        },
      );
    }
    if (path === "/api/applications" && req.method === "POST") {
      const body = await readBody(req);
      return await withSessionWrite(
        req,
        env,
        body,
        async ({ id, state }, owner) => {
          const fields = formFields(body, id),
            expectedQuoteVersion = field(body, "quoteVersion", 128);
          let submitted;
          try {
            submitted = await submitApplication(
              env.DB,
              { ...fields, state, expectedQuoteVersion, leaseOwner: owner },
              getCurrentDateIso(env),
            );
          } catch (e) {
            handleValidation(e);
          }
          const { id: applicationId, status } = submitted.application;
          return jsonResponse(
            {
              created: submitted.created,
              application: { id: applicationId, status },
            },
            submitted.created ? 201 : 200,
          );
        },
      );
    }
    if (path === "/api/coverage-requests" && req.method === "POST") {
      const body = await readBody(req);
      return await withSessionWrite(
        req,
        env,
        body,
        async ({ id, state, coverageAddressHash }, owner) => {
          const fields = formFields(body, id);
          const addressText = field(body, "addressText", 250);
          try {
            const receipt = await replayCoverageRequest(env.DB, { ...fields, addressText });
            if (receipt) return jsonResponse({ created: false, coverageRequest: receipt });
          } catch (error) {
            handleValidation(error);
          }
          const linked = state.resolvedAddress;
          const originalText = field(body, "originalAddressText", 250, false);
          const parseFormLocation = (value: string) => value === linked?.formattedAddress && state.addressInput?.street && state.addressInput.house
            ? { ...state.addressInput } : readAddress(normalizePhrase(value), createInitialSessionState());
          const entered = parseFormLocation(addressText);
          const baseline = originalText ? parseFormLocation(originalText) : entered;
          const original = baseline?.street && baseline.house ? baseline : entered;
          if (original) original.locality ??= state.addressInput?.locality;
          const originalKey = coverageLocationKey(original);
          const hash = originalKey && await digest(JSON.stringify([req.headers.get("X-Session-Token"), originalKey]));
          if (coverageAddressHash ? hash !== coverageAddressHash
            : coverageLocationKey(state.addressInput) && !sameServiceLocation(original, state.addressInput))
            throw new HttpError("Адрес в чате изменился. Вернитесь в чат и откройте форму для актуального дома.", 409);
          if (
            !linked ||
            linked.status === "needs_clarification" ||
            linked.status === "ambiguous_building" ||
            linked.status === "multiple_matches"
          )
            throw new HttpError("Сначала уточните адрес в чате.", 400);
          if (linked.coverageStatus === "demo_confirmed")
            throw new HttpError("По этому адресу доступен подбор тарифа.", 400);
          if (!entered?.street || !entered.house) {
            throw new HttpError(
              "Укажите улицу и номер дома для проверки.",
              400,
            );
          }
          const submittedLocation = {
            ...entered,
            infer_unique_locality: false,
            locality: entered.locality ?? state.addressInput?.locality,
            property_type:
              entered.property_type ?? state.addressInput?.property_type,
          };
          if (!submittedLocation.locality || submittedLocation.locality === unknownCity)
            throw new HttpError("Укажите населённый пункт в полном адресе для проверки.", 400);
          const checked = await resolveAddress(env.DB, submittedLocation);
          if (checked.coverageStatus === "demo_confirmed")
            throw new HttpError("По этому адресу доступен подбор тарифа.", 400);
          if (
            checked.status === "ambiguous_building" ||
            checked.status === "multiple_matches"
          )
            throw new HttpError("Уточните корпус или населённый пункт.", 400);
          let result;
          try {
            result = await requestCoverageCheck(env.DB, {
              ...fields,
              leaseOwner: owner,
              addressId: checked.address?.id ?? null,
              addressText,
              location: { locality: submittedLocation.locality, street: checked.address?.street ?? entered.street,
                house: entered.house, building: entered.building ?? null },
              reason:
                checked.coverageStatus === "unavailable"
                  ? "no_available_offers"
                  : checked.address ? "unknown_coverage" : "address_not_in_db",
            });
          } catch (e) {
            handleValidation(e);
          }
          const { id: coverageId, status } = result.coverageRequest;
          return jsonResponse(
            {
              created: result.created,
              coverageRequest: { id: coverageId, status },
            },
            result.created ? 201 : 200,
          );
        },
      );
    }
    if (path === "/api/handoff" && req.method === "POST") {
      const body = await readBody(req);
      return await withSessionWrite(req, env, body, async ({ id, state }, owner) => {
        const row = await env.DB.prepare(
          `
          INSERT INTO operator_tickets(id,session_id,summary_json,created_at) SELECT ?,?,?,? WHERE ${holdsSessionLease}
          ON CONFLICT(session_id) DO UPDATE SET summary_json=excluded.summary_json, status='queued'
          RETURNING id,status,summary_json,created_at
        `,
        )
          .bind(
            "op-" + crypto.randomUUID(),
            id,
            JSON.stringify(operatorSummary(state)),
            new Date().toISOString(),
            id, owner,
          )
          .first<TicketRow>();
        if (!row) throw new HttpError("Диалог обновился. Повторите обращение к оператору.", 409);
        const { summary, ...ticket } = ticketView(row);
        return jsonResponse({ ok: true, ticket, summary });
      });
    }
    if (path === "/api/operator/tickets" && req.method === "GET") {
      await requireAdmin(req, env);
      const rows = await env.DB.prepare(
        `
        SELECT * FROM (
          SELECT 'handoff' AS kind,id,status,summary_json,created_at FROM operator_tickets
          UNION ALL
          SELECT 'coverage',id,status,
            json_object('reason',reason,'address',address_text,'coverageStatus','unknown','stage','address'),created_at
          FROM coverage_requests
        ) ORDER BY created_at DESC,id DESC LIMIT 100
      `,
      ).all<TicketRow & { kind: "handoff" | "coverage" }>();
      return jsonResponse({
        tickets: rows.results.map((row) => ({
          ...ticketView(row),
          kind: row.kind,
        })),
      });
    }
    if (path.startsWith("/api/operator/tickets/") && req.method === "PATCH") {
      await requireAdmin(req, env);
      const body = await readBody(req);
      if (body.status !== "closed")
        throw new HttpError("Неизвестный статус.", 400);
      const result = await env.DB.prepare(
        "UPDATE operator_tickets SET status='closed' WHERE id=?",
      )
        .bind(path.slice("/api/operator/tickets/".length))
        .run();
      if (!result.meta.changes)
        throw new HttpError("Обращение не найдено.", 404);
      return jsonResponse({ ok: true });
    }
    if (path === "/api/metrics" && req.method === "GET") {
      await requireAdmin(req, env);
      const report = await getBusinessMetricsReport(
        env.DB,
        Number(url.searchParams.get("days") ?? 30),
      );
      if (url.searchParams.get("format") === "csv")
        return new Response(formatMetricsCsv(report), {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="skynet-metrics.csv"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      return jsonResponse(report);
    }
    return jsonResponse({ error: "Не найдено." }, 404);
  } catch (e) {
    if (e instanceof HttpError)
      return jsonResponse({ error: e.message, code: e.code }, e.status);
    return jsonResponse(
      { error: "Не удалось завершить действие. Попробуйте ещё раз." },
      500,
    );
  }
}
