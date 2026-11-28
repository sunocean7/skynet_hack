import type { Env } from "../types.ts";
import type { ToolDefinition } from "./tools.ts";

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type LlmConversationMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: LlmToolCall[] }
  | { role: "tool"; tool_call_id: string; name: string; content: string };

export interface LlmTurnOutput {
  content: string;
  toolCalls: LlmToolCall[];
  provider: string;
  model: string;
}

export class LlmUnavailableError extends Error {
  status: number;
  constructor(message: string, status = 503) {
    super(message);
    this.name = "LlmUnavailableError";
    this.status = status;
  }
}

function safeParseJsonObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

async function callWorkersAi(
  env: Env,
  model: string,
  messages: LlmConversationMessage[],
  tools: ToolDefinition[]
): Promise<LlmTurnOutput> {
  if (!env.AI) {
    throw new LlmUnavailableError(
      "Cloudflare Workers AI (env.AI) недоступен в текущем окружении. Настройте LLM_PROVIDER=gemini или openai-compatible с LLM_API_KEY в .dev.vars, либо запустите на Cloudflare.",
      503
    );
  }

  const aiMessages = messages.map((msg) => {
    if (msg.role === "assistant" && msg.tool_calls?.length) {
      return {
        role: "assistant",
        content: msg.content || "",
        tool_calls: msg.tool_calls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
        })),
      };
    }
    if (msg.role === "tool") {
      return {
        role: "tool",
        tool_call_id: msg.tool_call_id,
        name: msg.name,
        content: msg.content,
      };
    }
    return { role: msg.role, content: msg.content };
  });

  try {
    const body: Record<string, unknown> = {
      messages: aiMessages,
      temperature: 0.2,
      max_tokens: 900,
    };
    if (tools.length > 0) {
      body.tools = tools;
    }

    const raw = (await env.AI.run(model as keyof AiModels, body)) as {
      response?: string;
      tool_calls?: Array<{
        id?: string;
        name?: string;
        arguments?: unknown;
        function?: { name?: string; arguments?: unknown };
      }>;
      choices?: Array<{
        message?: {
          content?: string;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: unknown };
          }>;
        };
      }>;
    };

    const choiceMsg = raw?.choices?.[0]?.message;
    const rawCalls = choiceMsg?.tool_calls ?? raw?.tool_calls ?? [];
    const toolCalls: LlmToolCall[] = rawCalls
      .map((tc, idx) => {
        const fnName = tc.function?.name ?? ("name" in tc ? tc.name : undefined);
        const fnArgs = tc.function?.arguments ?? ("arguments" in tc ? tc.arguments : {});
        if (!fnName) return null;
        return {
          id: tc.id || `call_${idx}_${Date.now()}`,
          name: fnName,
          arguments: safeParseJsonObject(fnArgs),
        };
      })
      .filter((x): x is LlmToolCall => x !== null);

    const content = (choiceMsg?.content ?? raw?.response ?? "").trim();
    return { content, toolCalls, provider: "workers-ai", model };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("needs to be run remotely")) {
      throw new LlmUnavailableError(
        "Workers AI недоступен в локальном режиме (--local). Запустите на Cloudflare или укажите LLM_API_KEY в .dev.vars.",
        503
      );
    }
    console.error("Workers AI error:", message.slice(0, 200));
    throw new LlmUnavailableError(
      "Сервис ИИ временно не смог обработать запрос. Нажмите «Повторить» или обратитесь к оператору.",
      503
    );
  }
}

async function callOpenAiCompatible(
  env: Env,
  model: string,
  messages: LlmConversationMessage[],
  tools: ToolDefinition[]
): Promise<LlmTurnOutput> {
  const apiKey = env.LLM_API_KEY?.trim();
  if (!apiKey) {
    throw new LlmUnavailableError("Не задан LLM_API_KEY для openai-compatible провайдера.", 503);
  }
  const baseUrl = (env.LLM_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/+$/, "");

  const payloadMessages = messages.map((msg) => {
    if (msg.role === "assistant" && msg.tool_calls?.length) {
      return {
        role: "assistant",
        content: msg.content || null,
        tool_calls: msg.tool_calls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
        })),
      };
    }
    if (msg.role === "tool") {
      return {
        role: "tool",
        tool_call_id: msg.tool_call_id,
        content: msg.content,
      };
    }
    return { role: msg.role, content: msg.content };
  });

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        tools.length > 0
          ? {
              model,
              messages: payloadMessages,
              tools,
              tool_choice: "auto",
              temperature: 0.2,
            }
          : {
              model,
              messages: payloadMessages,
              temperature: 0.2,
            }
      ),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new LlmUnavailableError(
      `Сетевая ошибка при обращении к LLM API: ${err instanceof Error ? err.message : String(err)}`,
      502
    );
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new LlmUnavailableError(
      `LLM API вернул HTTP ${response.status}: ${errText.slice(0, 300)}`,
      502
    );
  }

  const data = (await response.json()) as {
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: unknown };
        }>;
      };
    }>;
  };

  const message = data.choices?.[0]?.message;
  const toolCalls: LlmToolCall[] = (message?.tool_calls ?? [])
    .map((tc, idx) => {
      if (!tc.function?.name) return null;
      return {
        id: tc.id || `call_${idx}_${Date.now()}`,
        name: tc.function.name,
        arguments: safeParseJsonObject(tc.function.arguments),
      };
    })
    .filter((x): x is LlmToolCall => x !== null);

  return {
    content: (message?.content ?? "").trim(),
    toolCalls,
    provider: "openai-compatible",
    model,
  };
}

async function callGemini(
  env: Env,
  model: string,
  messages: LlmConversationMessage[],
  tools: ToolDefinition[]
): Promise<LlmTurnOutput> {
  const apiKey = env.LLM_API_KEY?.trim();
  if (!apiKey) {
    throw new LlmUnavailableError("Не задан LLM_API_KEY для провайдера gemini.", 503);
  }

  const systemParts = messages
    .filter((m): m is { role: "system"; content: string } => m.role === "system")
    .map((m) => ({ text: m.content }));

  const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> = [];
  for (const msg of messages) {
    if (msg.role === "system") continue;
    if (msg.role === "user") {
      contents.push({ role: "user", parts: [{ text: msg.content }] });
    } else if (msg.role === "assistant") {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content) parts.push({ text: msg.content });
      for (const tc of msg.tool_calls ?? []) {
        parts.push({ functionCall: { name: tc.name, args: tc.arguments } });
      }
      if (parts.length > 0) contents.push({ role: "model", parts });
    } else if (msg.role === "tool") {
      contents.push({
        role: "user",
        parts: [
          {
            functionResponse: {
              name: msg.name,
              response: safeParseJsonObject(msg.content),
            },
          },
        ],
      });
    }
  }

  const functionDeclarations = tools.map((t) => ({
    name: t.function.name,
    description: t.function.description,
    parameters: t.function.parameters,
  }));

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: systemParts.length ? { parts: systemParts } : undefined,
        contents,
        ...(functionDeclarations.length > 0 ? { tools: [{ functionDeclarations }] } : {}),
        generationConfig: { temperature: 0.2 },
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new LlmUnavailableError(
      `Сетевая ошибка Gemini API: ${err instanceof Error ? err.message : String(err)}`,
      502
    );
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new LlmUnavailableError(
      `Gemini API вернул HTTP ${response.status}: ${errText.slice(0, 300)}`,
      502
    );
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string;
          functionCall?: { name?: string; args?: Record<string, unknown> };
        }>;
      };
    }>;
  };

  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const textParts: string[] = [];
  const toolCalls: LlmToolCall[] = [];

  parts.forEach((part, idx) => {
    if (typeof part.text === "string" && part.text.trim()) {
      textParts.push(part.text.trim());
    }
    if (part.functionCall?.name) {
      toolCalls.push({
        id: `gem_${idx}_${Date.now()}`,
        name: part.functionCall.name,
        arguments: safeParseJsonObject(part.functionCall.args),
      });
    }
  });

  return {
    content: textParts.join("\n").trim(),
    toolCalls,
    provider: "gemini",
    model,
  };
}

export async function generateLlmTurn(
  env: Env,
  messages: LlmConversationMessage[],
  tools: ToolDefinition[]
): Promise<LlmTurnOutput> {
  const provider = (env.LLM_PROVIDER?.trim() || "workers-ai").toLowerCase();
  const model =
    env.LLM_MODEL?.trim() ||
    (provider === "gemini"
      ? "gemini-2.5-flash"
      : provider === "openai-compatible"
        ? "gpt-4o-mini"
        : "@cf/qwen/qwen2.5-7b-instruct-fp8-fast");

  if (provider === "gemini") {
    return callGemini(env, model, messages, tools);
  }
  if (provider === "openai-compatible") {
    return callOpenAiCompatible(env, model, messages, tools);
  }
  return callWorkersAi(env, model, messages, tools);
}
