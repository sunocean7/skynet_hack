import { words } from "./lexicon.mjs";

const endpoint = "https://api.xkiro.com/v1/chat/completions";
const model = "qwen/qwen3.8-max:free";
const stateValues = {
  home: ["known"],
  router: ["C50", "C54", "C64", "CUDY_WR3000", "DECO_M4", "CUDY_M3000", "WR850N", "WR740N", "NONE", "UNKNOWN"],
  usage: ["basic", "work", "downloads", "family"],
  offer: ["H100", "H400", "H1000", "T100", "T250", "T400", "T500", "T800", "T1000"],
  equipment: ["keep", "add"],
};
const topics = {
  BASIC: "личное использование: переписка, видео, новости",
  WORK: "пользователь работает по видеосвязи или проводит занятия",
  DOWNLOADS: "скачивает крупные файлы, игры или обновления",
  FAMILY: "несколько людей одновременно используют интернет",
  PRICE: "вопрос о цене или составе платежа",
  BUDGET: "нужен более дешёвый вариант",
  ROUTER: "устройство, совместимость или модель роутера",
  COMPARE: "сравнение вариантов",
  DISCOUNT: "скидки, бонусы, акции",
  COVERAGE: "проверка подключения дома",
  USAGE: "вопрос о том, какая скорость подойдёт",
  HOLD: "просьба подождать с оформлением",
  OTHER: "явно посторонняя тема",
  UNKNOWN: "приветствие, неясная просьба или недостаточно данных",
};
const focusTopics = {
  usage: "USAGE", equipment: "ROUTER", coverage: "COVERAGE", price: "PRICE", handoff: "UNKNOWN",
};
const instructions = [
  "Определи смысл одного сообщения гостя в чате интернет-провайдера.",
  "Верни только JSON с полями label и clarification.",
  ...Object.entries(topics).map(([code, meaning]) => code + " — " + meaning + "."),
  "Учитывай порядок слов, чьё действие описано, отрицание и исправление.",
  "Вопрос о чужом или возможном сценарии не подтверждает потребность гостя.",
  "Последняя явная поправка важнее предыдущей. Предыдущая тема не заменяет смысл нового сообщения.",
  "clarification обычно null. Для COVERAGE допускается home, если дом не установлен.",
  "Для ROUTER допускается router, если требуется уточнить модель устройства.",
  "Не оформляй заказы, не исправляй тариф, цену или состояние. Не повторяй сообщение.",
].join("\n");

function json(status, data) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function exactKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

async function readJson(body, byteLimit) {
  if (!body) throw new Error("missing_body");
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let contents = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > byteLimit) {
        void reader.cancel().catch(() => {});
        throw new Error("body_too_large");
      }
      contents += decoder.decode(value, { stream: true });
    }
    return JSON.parse(contents + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

function consultation(input) {
  const withFocus = input != null && Object.hasOwn(input, "focus");
  if (!exactKeys(input, withFocus ? ["terms", "state", "focus"] : ["terms", "state"])) return null;
  const { terms, state, focus } = input;
  if (withFocus && (typeof focus !== "string" || !Object.hasOwn(focusTopics, focus))) return null;
  if (!Array.isArray(terms) || !terms.length || terms.length > 96
      || !terms.every(i => Number.isInteger(i) && i >= 0 && i < words.length)) return null;
  if (!exactKeys(state, Object.keys(stateValues))
      || !Object.entries(stateValues).every(([key, options]) => state[key] === null || options.includes(state[key]))) return null;
  const message = terms.map(i => words[i]).join(" ");
  if (!/[а-яa-z]/u.test(message)) return null;
  return {
    message,
    context: {
      home: state.home,
      router: state.router, usage: state.usage, offer: state.offer, equipment: state.equipment,
      ...(withFocus ? { previousTopic: focusTopics[focus] } : {}),
    },
  };
}

function interpretResult(reply) {
  // Some compatible providers return the underlying name without the billing alias.
  if (reply?.model && ![model, "qwen/qwen3.8-max", "qwen3.8-max"].includes(reply.model)) return null;
  const choice = reply?.choices?.[0];
  if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") return null;
  let value;
  try {
    value = JSON.parse(choice.message.content);
  } catch {
    return null;
  }
  if (!exactKeys(value, ["label", "clarification"])
      || typeof value.label !== "string" || !Object.hasOwn(topics, value.label)) return null;
  if (value.clarification !== null
      && !(value.label === "COVERAGE" && value.clarification === "home")
      && !(value.label === "ROUTER" && value.clarification === "router")) return null;
  return { label: value.label, clarification: value.clarification, model };
}

export async function handleConsultation(request, env, fetchImpl = fetch) {
  const { pathname } = new URL(request.url);
  const key = typeof env?.XKIRO_API_KEY === "string" ? env.XKIRO_API_KEY.trim() : "";
  if (pathname === "/api/demo-ai/status") {
    if (request.method !== "GET") return json(405, { error: "method" });
    return json(200, { enabled: Boolean(key), model });
  }
  if (pathname !== "/api/demo-ai/interpret") return json(404, { error: "route" });
  if (request.method !== "POST") return json(405, { error: "method" });
  if (!key) return json(503, { error: "unavailable" });
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return json(415, { error: "content_type" });
  }
  let message;
  try {
    message = consultation(await readJson(request.body, 4096));
  } catch {
    return json(400, { error: "invalid_input" });
  }
  if (!message) return json(400, { error: "invalid_input" });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const upstream = await fetchImpl(endpoint, {
      method: "POST", redirect: "error", signal: controller.signal,
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        model, max_tokens: 160, stream: false, temperature: 0,
        reasoning_effort: "none", response_format: { type: "json_object" },
        messages: [
          { role: "system", content: instructions },
          { role: "user", content: JSON.stringify(message) },
        ],
      }),
    });
    if (!upstream.ok) {
      if (upstream.body) void upstream.body.cancel().catch(() => {});
      return json(upstream.status === 429 ? 429 : 503, { error: "unavailable" });
    }
    const result = interpretResult(await readJson(upstream.body, 16384));
    return result ? json(200, result) : json(503, { error: "unavailable" });
  } catch {
    return json(503, { error: "unavailable" });
  } finally {
    clearTimeout(timeout);
  }
}
