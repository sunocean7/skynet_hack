import type {
  ApplicationRecord,
  ChatApiResponse,
  ChatClientAction,
  ChatMessageRecord,
  CoverageRequestRecord,
  HandoffSummary,
  SessionState,
} from "./types";

// A stalled connection must release the composer and the submit button.
const requestTimeout = () => typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(20_000) : undefined;

const STORAGE_KEY = "skynet-assistant-session-v1";

export interface StoredSessionCreds {
  sessionId: string;
  sessionToken: string;
}
export interface ChatDelivery {
  clientTurnId: string;
  previousChatRevision: string | null;
  addressDraft?: ChatApiResponse["addressDraft"];
}

export class ApiClientError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

export function loadStoredCreds(): StoredSessionCreds | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSessionCreds>;
    if (typeof parsed.sessionId === "string" && typeof parsed.sessionToken === "string") {
      return { sessionId: parsed.sessionId, sessionToken: parsed.sessionToken };
    }
  } catch {
    return null;
  }
  return null;
}

export function saveStoredCreds(creds: StoredSessionCreds): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(creds));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearStoredCreds(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}

function friendlyHttpErrorMessage(status: number, serverMessage?: string): string {
  const msg = (serverMessage ?? "").trim();
  const looksTechnical =
    !msg ||
    /HTTP\s*\d{3}/i.test(msg) ||
    /rate_limit|Internal server error|Invalid JSON|Payload too large|^\s*\{/.test(msg);

  if (!looksTechnical) {
    return msg;
  }
  if (status === 400) {
    return "Не удалось обработать запрос — проверьте, пожалуйста, введённые данные.";
  }
  if (status === 401 || status === 403) {
    return "Сессия диалога устарела. Нажмите «Начать новый диалог» в шапке чата и попробуйте снова.";
  }
  if (status === 413) {
    return "Сообщение получилось слишком длинным. Попробуйте сократить его и отправить снова.";
  }
  if (status === 429) {
    return "Сейчас слишком много обращений подряд. Подождите немного и нажмите «Повторить».";
  }
  if (status >= 500) {
    return "Помощник сейчас временно недоступен. Попробуйте нажать «Повторить» чуть позже или свяжитесь с оператором.";
  }
  return "Что-то пошло не так при связи с сервером. Нажмите «Повторить».";
}

async function parseError(res: Response): Promise<ApiClientError> {
  try {
    const data = (await res.json()) as { error?: string; code?: string };
    return new ApiClientError(
      friendlyHttpErrorMessage(res.status, data.error),
      res.status,
      data.code
    );
  } catch {
    return new ApiClientError(friendlyHttpErrorMessage(res.status), res.status);
  }
}

export async function ensureSession(forceNew = false): Promise<{
  creds: StoredSessionCreds;
  chatRevision: string | null;
  state: SessionState;
  messages: ChatMessageRecord[];
}> {
  const existing = forceNew ? null : loadStoredCreds();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (existing) {
    headers["X-Session-Token"] = existing.sessionToken;
  }

  let res: Response;
  try {
    res = await fetch("/api/session", {
      method: "POST",
      signal: requestTimeout(),
      headers,
      body: JSON.stringify(existing ? { sessionId: existing.sessionId } : {}),
    });
  } catch {
    throw new ApiClientError("Не удалось подключиться к серверу помощника.", 0, "NETWORK_ERROR");
  }

  // If stored token was rejected (e.g. local DB reset), create a fresh session
  if (!res.ok && existing && (res.status === 401 || res.status === 403 || res.status === 404)) {
    clearStoredCreds();
    return ensureSession(true);
  }

  if (!res.ok) {
    throw await parseError(res);
  }

  const data = (await res.json()) as {
    sessionId: string;
    chatRevision?: string | null;
    sessionToken?: string;
    resumed: boolean;
    state: SessionState;
    messages: ChatMessageRecord[];
  };

  const creds: StoredSessionCreds = {
    sessionId: data.sessionId,
    sessionToken: data.sessionToken ?? existing?.sessionToken ?? "",
  };
  saveStoredCreds(creds);

  return {
    creds,
    chatRevision: data.chatRevision ?? null,
    state: data.state,
    messages: data.messages ?? [],
  };
}

export async function sendChatMessage(params: {
  creds: StoredSessionCreds;
  message?: string;
  clientAction?: ChatClientAction;
  delivery: ChatDelivery;
}): Promise<ChatApiResponse> {
  let res: Response;
  try {
    res = await fetch("/api/chat", {
      method: "POST",
      signal: requestTimeout(),
      headers: {
        "Content-Type": "application/json",
        "X-Session-Token": params.creds.sessionToken,
      },
      body: JSON.stringify({
        sessionId: params.creds.sessionId,
        message: params.message ?? "",
        clientAction: params.clientAction,
        ...params.delivery,
      }),
    });
  } catch {
    throw new ApiClientError("Сетевая ошибка при отправке сообщения.", 0, "NETWORK_ERROR");
  }

  if (!res.ok) {
    throw await parseError(res);
  }

  return (await res.json()) as ChatApiResponse;
}

export async function submitApplication(params: {
  creds: StoredSessionCreds;
  idempotencyKey: string;
  consent: boolean;
  quoteVersion: string;
  customerName: string;
  customerPhone: string;
  comment?: string;
}): Promise<{ created: boolean; application: ApplicationRecord }> {
  let res: Response;
  try {
    res = await fetch("/api/applications", {
      method: "POST",
      signal: requestTimeout(),
      headers: {
        "Content-Type": "application/json",
        "X-Session-Token": params.creds.sessionToken,
      },
      body: JSON.stringify({
        idempotencyKey: params.idempotencyKey,
        consent: params.consent,
        quoteVersion: params.quoteVersion,
        sessionId: params.creds.sessionId,
        customerName: params.customerName,
        customerPhone: params.customerPhone,
        comment: params.comment,
      }),
    });
  } catch {
    throw new ApiClientError("Ответ сервера не получен. Повторите отправку с теми же данными: если заявка уже сохранена, вы получите её номер.", 0, "NETWORK_ERROR");
  }

  if (!res.ok) {
    throw await parseError(res);
  }

  return (await res.json()) as { created: boolean; application: ApplicationRecord };
}

export async function submitCoverageRequest(params: {
  creds: StoredSessionCreds;
  idempotencyKey: string;
  consent: boolean;
  addressId?: string | null;
  addressText: string;
  originalAddressText?: string;
  reason: "address_not_in_db" | "no_available_offers" | "unknown_coverage";
  customerName: string;
  customerPhone: string;
  comment?: string;
}): Promise<{ created: boolean; coverageRequest: CoverageRequestRecord }> {
  let res: Response;
  try {
    res = await fetch("/api/coverage-requests", {
      method: "POST",
      signal: requestTimeout(),
      headers: {
        "Content-Type": "application/json",
        "X-Session-Token": params.creds.sessionToken,
      },
      body: JSON.stringify({
        idempotencyKey: params.idempotencyKey,
        consent: params.consent,
        sessionId: params.creds.sessionId,
        addressId: params.addressId ?? null,
        addressText: params.addressText,
        originalAddressText: params.originalAddressText,
        reason: params.reason,
        customerName: params.customerName,
        customerPhone: params.customerPhone,
        comment: params.comment,
      }),
    });
  } catch {
    throw new ApiClientError("Ответ сервера не получен. Повторите отправку с теми же данными, чтобы получить номер запроса.", 0, "NETWORK_ERROR");
  }

  if (!res.ok) {
    throw await parseError(res);
  }

  return (await res.json()) as { created: boolean; coverageRequest: CoverageRequestRecord };
}

export async function requestOperatorHandoff(
  creds: StoredSessionCreds,
  reason?: string
): Promise<{ ok: boolean; ticket: { id: string; status: string }; summary: HandoffSummary }> {
  let res: Response;
  try {
    res = await fetch("/api/handoff", {
      method: "POST",
      signal: requestTimeout(),
      headers: {
        "Content-Type": "application/json",
        "X-Session-Token": creds.sessionToken,
      },
      body: JSON.stringify({ sessionId: creds.sessionId, reason }),
    });
  } catch {
    throw new ApiClientError("Не удалось подготовить сводку для оператора.", 0, "NETWORK_ERROR");
  }

  if (!res.ok) {
    throw await parseError(res);
  }

  return (await res.json()) as { ok: boolean; ticket: { id: string; status: string }; summary: HandoffSummary };
}
