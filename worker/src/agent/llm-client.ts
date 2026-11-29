import type { Env } from "../types.ts";
import type { ToolDefinition } from "./tools.ts";
import { isClassifierInput } from "./topics.ts";

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}
export type LlmConversationMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
};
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
    this.status = status;
  }
}

// The UI can continue locally on the same turn when the provider is busy.
const unavailable = () =>
  new LlmUnavailableError("Сервис уточнения вопроса сейчас занят.");
let retryPrimaryAfter = 0;

function cooldown(response: Response): number {
  const header = response.headers.get("Retry-After");
  const seconds = header && /^\d+(\.\d+)?$/.test(header) ? Number(header) : NaN;
  const until = Number.isFinite(seconds)
    ? Date.now() + seconds * 1000
    : Date.parse(header ?? "");
  return Number.isFinite(until) && until > Date.now()
    ? until
    : Date.now() + 60000;
}

async function workersTopic(
  env: Env,
  model: string,
  messages: LlmConversationMessage[],
): Promise<LlmTurnOutput> {
  if (!env.AI) throw unavailable();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = (await Promise.race([
      env.AI.run(model as keyof AiModels, {
        messages,
        temperature: 0,
        max_tokens: 24,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(unavailable()), 2500);
      }),
    ])) as {
      response?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    return {
      content:
        response.response ?? response.choices?.[0]?.message?.content ?? "",
      toolCalls: [],
      provider: "workers-ai",
      model,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function generateLlmTurn(
  env: Env,
  messages: LlmConversationMessage[],
  tools: ToolDefinition[],
): Promise<LlmTurnOutput> {
  if (tools.length || !isClassifierInput(messages)) throw unavailable();
  const provider = (env.LLM_PROVIDER ?? "workers-ai").trim().toLowerCase();
  const model = env.LLM_MODEL?.trim();
  if (provider === "offline") throw unavailable();
  if (provider === "workers-ai")
    return workersTopic(
      env,
      model || "@cf/qwen/qwen2.5-7b-instruct-fp8-fast",
      messages,
    );

  if (model && env.LLM_API_KEY && Date.now() >= retryPrimaryAfter) {
    const gemini = provider === "gemini";
    const endpoint = gemini
      ? "https://generativelanguage.googleapis.com/v1beta/models/" +
        encodeURIComponent(model) +
        ":generateContent"
      : (env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "") +
        "/chat/completions";
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (gemini) headers["x-goog-api-key"] = env.LLM_API_KEY;
    else headers.Authorization = "Bearer " + env.LLM_API_KEY;
    const body = gemini
      ? {
          systemInstruction: { parts: [{ text: messages[0].content }] },
          contents: [{ role: "user", parts: [{ text: messages[1].content }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 24 },
        }
      : { model, messages, temperature: 0, max_tokens: 40 };
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(3500),
      });
      if (response.status === 429) retryPrimaryAfter = cooldown(response);
      if (response.ok) {
        const data = (await response.json()) as {
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string }> };
          }>;
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = gemini
          ? data.candidates?.[0]?.content?.parts?.[0]?.text
          : data.choices?.[0]?.message?.content;
        if (typeof content === "string" && content.trim())
          return { content: content.trim(), toolCalls: [], provider, model };
      }
    } catch {
      /* A deadline or a provider error falls through to the same privacy boundary. */
    }
  }
  return workersTopic(
    env,
    env.LLM_FALLBACK_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    messages,
  );
}
