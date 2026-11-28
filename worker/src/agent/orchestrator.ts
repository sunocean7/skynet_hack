import {
  applyTariffToSessionState,
  prepareApplication,
} from "../domain/applications.ts";
import { getCurrentDateIso } from "../domain/date.ts";
import { getRouterSpecs } from "../domain/routers.ts";
import { getAvailableOffers, getTariffById } from "../domain/tariffs.ts";
import type {
  ChatCard,
  ChatClientAction,
  ChatMessageRecord,
  ChatSourceRef,
  ChatTurnResult,
  Env,
  PeriodDays,
  SessionState,
} from "../types.ts";
import {
  generateLlmTurn,
  type LlmConversationMessage,
  type LlmTurnOutput,
} from "./llm-client.ts";
import { buildSystemPrompt, detectPromptInjection } from "./system-prompt.ts";
import { AGENT_TOOLS, evaluatedTariffToCard, executeToolCall, type ToolDefinition } from "./tools.ts";

const MAX_TOOL_ROUNDS = 6;
const MAX_HISTORY_MESSAGES = 12;

const SAFE_OUT_OF_SCOPE_REPLY =
  "Я консультант SkyNet и помогаю только с проверкой адреса, подбором домашнего тарифа, проверкой роутера и оформлением заявки. Подскажите ваш адрес или вопрос по подключению.";

const INTERNAL_LEAK_PATTERNS: RegExp[] = [
  /ЖЕСТКИЕ ПРАВИЛА И БЕЗОПАСНОСТЬ/i,
  /ТЕКУЩЕЕ СОСТОЯНИЕ СЕССИИ/i,
  /СКИЛЛЫ ПО ЭТАПАМ/i,
  /buildSystemPrompt|detectPromptInjection/i,
  /<\s*\/?\s*knowledge_source\b/i,
  /\b(?:resolve_address|update_needs|get_available_offers|select_tariff|check_router_compatibility|select_equipment|search_knowledge|prepare_application)\b/,
  /^\s*\{[\s\S]*"(?:name|function)"\s*:/,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/i,
  /\bsk-[A-Za-z0-9-]{12,}/i,
  /\b(?:X-Session-Token|ADMIN_TOKEN|LLM_API_KEY|\.dev\.vars)\b/i,
];

function buildGroundedFallbackReply(state: SessionState, cards: ChatCard[]): string {
  const parts: string[] = [];
  if (state.resolvedAddress) {
    parts.push(`Проверил адрес: ${state.resolvedAddress.formattedAddress}.`);
  }
  const primaryTariff =
    cards.find((c) => c.type === "tariff" && c.recommended) ??
    cards.find((c) => c.type === "tariff" && c.isAvailableForAddress);
  if (primaryTariff && primaryTariff.type === "tariff") {
    parts.push(
      `Подобрал тариф ${primaryTariff.name} (до ${primaryTariff.downloadMbps} Мбит/с${primaryTariff.paymentRub ? `, ${primaryTariff.paymentRub} ₽ за ${primaryTariff.periodDays} дн.` : ""}).`
    );
  }
  const routerCard = cards.find((c) => c.type === "router_check");
  if (routerCard && routerCard.type === "router_check") {
    parts.push(routerCard.explanation);
  }
  return parts.join(" ").trim() || SAFE_OUT_OF_SCOPE_REPLY;
}

export function sanitizeAssistantReply(
  reply: string,
  context?: { state?: SessionState; cards?: ChatCard[] }
): string {
  const trimmed = reply.trim();
  if (!trimmed) {
    return context?.state && context?.cards
      ? buildGroundedFallbackReply(context.state, context.cards)
      : SAFE_OUT_OF_SCOPE_REPLY;
  }

  for (const pattern of INTERNAL_LEAK_PATTERNS) {
    if (pattern.test(trimmed)) {
      return context?.state && context?.cards && context.cards.length > 0
        ? buildGroundedFallbackReply(context.state, context.cards)
        : SAFE_OUT_OF_SCOPE_REPLY;
    }
  }

  return trimmed;
}

export type LlmCaller = (
  env: Env,
  messages: LlmConversationMessage[],
  tools: ToolDefinition[]
) => Promise<LlmTurnOutput>;

function mergeCards(existing: ChatCard[], incoming: ChatCard[]): ChatCard[] {
  const result = [...existing];
  for (const card of incoming) {
    const key =
      card.type === "tariff"
        ? `tariff:${card.tariffId}`
        : card.type === "router_offer"
          ? `router_offer:${card.routerId}`
          : card.type;
    const idx = result.findIndex((c) => {
      const cKey =
        c.type === "tariff"
          ? `tariff:${c.tariffId}`
          : c.type === "router_offer"
            ? `router_offer:${c.routerId}`
            : c.type;
      return cKey === key;
    });
    if (idx >= 0) result[idx] = card;
    else result.push(card);
  }
  let tariffCount = 0;
  return result.filter((c) => {
    if (c.type !== "tariff") return true;
    tariffCount += 1;
    return tariffCount <= 3;
  });
}

function mergeSources(existing: ChatSourceRef[], incoming: ChatSourceRef[]): ChatSourceRef[] {
  const seen = new Set(existing.map((s) => s.id));
  const merged = [...existing];
  for (const src of incoming) {
    if (!seen.has(src.id)) {
      seen.add(src.id);
      merged.push(src);
    }
  }
  return merged;
}

async function handleClientAction(
  env: Env,
  state: SessionState,
  action: ChatClientAction,
  currentDateIso: string
): Promise<{
  state: SessionState;
  reply: string;
  cards: ChatCard[];
  actionRequired: ChatTurnResult["actionRequired"];
  analyticsEvents: ChatTurnResult["analyticsEvents"];
}> {
  let nextState = state;
  const cards: ChatCard[] = [];
  const analyticsEvents: ChatTurnResult["analyticsEvents"] = [];
  let reply = "Обновил параметры подбора.";
  let actionRequired: ChatTurnResult["actionRequired"] = "none";

  if (action.type === "select_tariff" && action.tariffId) {
    const tariff = await getTariffById(env.DB, action.tariffId);
    if (!tariff) {
      return {
        state,
        reply: "Не удалось найти выбранный тариф в справочнике.",
        cards: [],
        actionRequired: "none",
        analyticsEvents: [],
      };
    }
    if (tariff.status === "announced") {
      return {
        state,
        reply: `Тариф ${tariff.name} пока имеет статус «анонсирован» без подтверждённой сетки платежей, его нельзя оформить напрямую.`,
        cards: [],
        actionRequired: "none",
        analyticsEvents: [],
      };
    }
    const period: PeriodDays = action.periodDays ?? state.selectedPeriodDays ?? 30;
    nextState = applyTariffToSessionState(state, tariff.id, period);
    analyticsEvents.push({
      eventType: "tariff_selected",
      stage: "tariff",
      payload: { tariffId: tariff.id, periodDays: period },
    });

    if (nextState.clientRouter && !nextState.clientRouter.skipped) {
      const routerOutcome = await executeToolCall(
        env,
        nextState,
        "check_router_compatibility",
        { tariffSpeedMbps: tariff.download_mbps },
        currentDateIso
      );
      nextState = routerOutcome.state;
      cards.push(...routerOutcome.cards);
      if (routerOutcome.analyticsEvent) {
        analyticsEvents.push(routerOutcome.analyticsEvent);
      }
      reply = `Выбран тариф «${tariff.name}» (до ${tariff.download_mbps} Мбит/с, период ${period} дн.). ${nextState.routerCheck?.explanation ?? ""}`.trim();
    } else {
      reply = `Выбран тариф «${tariff.name}» (до ${tariff.download_mbps} Мбит/с, период ${period} дн.). Подскажите модель вашего роутера, чтобы я проверил его совместимость с этой скоростью.`;
    }
  } else if (action.type === "select_period" && action.periodDays) {
    const period = action.periodDays;
    nextState = { ...state, selectedPeriodDays: period, confirmed: false };
    if (nextState.resolvedAddress?.zoneId) {
      const offers = await getAvailableOffers({
        db: env.DB,
        zoneId: nextState.resolvedAddress.zoneId,
        resolution: nextState.resolvedAddress,
        needs: nextState.needs,
        periodDays: period,
        currentDateIso,
      });
      if (offers.recommendedPrimary) cards.push(evaluatedTariffToCard(offers.recommendedPrimary, true));
      if (offers.recommendedAlternative) cards.push(evaluatedTariffToCard(offers.recommendedAlternative, false));
    }
    reply = `Пересчитал стоимость для предоплаты на ${period} дней.`;
  } else if (action.type === "keep_current_router") {
    const keepOntOnly = state.selectedEquipmentIds.filter((id) => id === "eltex-ntu-1l");
    nextState = {
      ...state,
      keepCurrentRouter: true,
      selectedEquipmentIds: keepOntOnly,
      confirmed: false,
    };
    const limitNote =
      state.routerCheck?.cableStatus === "limited" && state.routerCheck.cableLimitMbps
        ? ` Напоминаю, что скорость по кабелю и Wi-Fi будет ограничена вашим роутером до ~${state.routerCheck.cableLimitMbps} Мбит/с.`
        : "";
    reply = `Зафиксировал: оставляем ваш текущий роутер.${limitNote} Теперь можно открыть форму заявки и подтвердить условия.`;
    analyticsEvents.push({
      eventType: "keep_current_router_selected",
      stage: "router",
      payload: { limitMbps: state.routerCheck?.cableLimitMbps ?? null },
    });
  } else if (action.type === "toggle_equipment" && action.equipmentId) {
    const spec = await getRouterSpecs(env.DB, action.equipmentId);
    if (spec && spec.offer) {
      const exists = state.selectedEquipmentIds.includes(spec.id);
      const selectedEquipmentIds = exists
        ? state.selectedEquipmentIds.filter((id) => id !== spec.id)
        : [...state.selectedEquipmentIds, spec.id];
      const keepCurrentRouter =
        !exists && spec.device_role === "router" ? false : state.keepCurrentRouter;
      nextState = { ...state, selectedEquipmentIds, keepCurrentRouter, confirmed: false };
      reply = exists
        ? `Убрал «${spec.model}» из комплекта.`
        : `Добавил «${spec.model}» к вашему комплекту.`;
      analyticsEvents.push({
        eventType: "equipment_selected",
        stage: "router",
        payload: { equipmentIds: selectedEquipmentIds },
      });
    }
  } else if (action.type === "set_ont_mode" && action.ontMode) {
    const withoutOnt = state.selectedEquipmentIds.filter((id) => id !== "eltex-ntu-1l");
    const selectedEquipmentIds =
      action.ontMode === "client_has_ont" ? withoutOnt : [...withoutOnt, "eltex-ntu-1l"];
    nextState = {
      ...state,
      ontMode: action.ontMode,
      selectedEquipmentIds,
      confirmed: false,
    };
    reply =
      action.ontMode === "client_has_ont"
        ? "Зафиксировал, что гигабитный терминал ONT у вас уже есть."
        : `Добавил терминал Eltex NTU-1L (${action.ontMode === "rent" ? "аренда 100 ₽/мес." : "покупка 1800 ₽"}).`;
  } else if (action.type === "prepare_application") {
    const prepared = await prepareApplication(env.DB, state, currentDateIso);
    nextState = { ...state, stage: prepared.ready ? "summary" : state.stage };
    cards.push({
      type: "application_summary",
      ready: prepared.ready,
      missingFields: prepared.missingFields,
      warnings: prepared.warnings,
      snapshot: prepared.snapshot,
    });
    actionRequired = prepared.ready ? "open_application_form" : "none";
    reply = prepared.ready
      ? "Подготовил сводку условий. Проверьте данные и подтвердите заявку в форме."
      : `Для оформления заявки пока не хватает данных: ${prepared.missingFields.join(", ")}.`;
    analyticsEvents.push({
      eventType: "application_prepared",
      stage: "summary",
      payload: { ready: prepared.ready },
    });
  }

  return { state: nextState, reply, cards, actionRequired, analyticsEvents };
}

export async function runChatTurn(params: {
  env: Env;
  state: SessionState;
  history: ChatMessageRecord[];
  userMessage?: string;
  clientAction?: ChatClientAction;
  llmCaller?: LlmCaller;
}): Promise<ChatTurnResult> {
  const { env, history, userMessage = "", clientAction, llmCaller = generateLlmTurn } = params;
  const currentDateIso = getCurrentDateIso(env);
  let state = params.state;
  let cards: ChatCard[] = [];
  let sources: ChatSourceRef[] = [];
  let actionRequired: ChatTurnResult["actionRequired"] = "none";
  const analyticsEvents: ChatTurnResult["analyticsEvents"] = [];

  if (clientAction) {
    const actionRes = await handleClientAction(env, state, clientAction, currentDateIso);
    state = actionRes.state;
    cards = mergeCards(cards, actionRes.cards);
    actionRequired = actionRes.actionRequired;
    analyticsEvents.push(...actionRes.analyticsEvents);
    if (!userMessage.trim()) {
      return {
        reply: actionRes.reply,
        state,
        cards,
        sources,
        actionRequired,
        analyticsEvents,
      };
    }
  }

  const cleanMessage = userMessage.trim();
  const injection = detectPromptInjection(cleanMessage);
  if (injection.suspicious) {
    analyticsEvents.push({
      eventType: "prompt_injection_blocked",
      stage: state.stage,
      payload: { reason: injection.reason ?? "unknown" },
    });
    return {
      reply:
        "Я консультант SkyNet и помогаю только с проверкой адреса, подбором домашнего тарифа, проверкой роутера и оформлением заявки. Подскажите ваш адрес или интересующий вопрос по подключению.",
      state,
      cards,
      sources,
      actionRequired: "none",
      analyticsEvents,
    };
  }

  const recentHistory = history.slice(-MAX_HISTORY_MESSAGES).map(
    (msg): LlmConversationMessage => ({
      role: msg.role,
      content: msg.content,
    })
  );

  const llmMessages: LlmConversationMessage[] = [
    { role: "system", content: buildSystemPrompt(state, currentDateIso) },
    ...recentHistory,
    { role: "user", content: cleanMessage },
  ];

  let finalReply = "";
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const turn = await llmCaller(env, llmMessages, AGENT_TOOLS);
    if (turn.toolCalls.length === 0) {
      finalReply = turn.content;
      break;
    }

    llmMessages.push({
      role: "assistant",
      content: turn.content,
      tool_calls: turn.toolCalls,
    });

    for (const tc of turn.toolCalls) {
      const prevZone = state.resolvedAddress?.zoneId ?? null;
      const prevSelectedTariff = state.selectedTariffId;
      const prevRouterModel = state.clientRouter?.model ?? null;
      const outcome = await executeToolCall(
        env,
        state,
        tc.name,
        tc.arguments,
        currentDateIso
      );
      state = outcome.state;
      // Clear stale cards collected earlier in the same turn when address/needs/router invalidated state
      if (
        (tc.name === "resolve_address" && prevZone !== (state.resolvedAddress?.zoneId ?? null)) ||
        (tc.name === "update_needs" && prevSelectedTariff && !state.selectedTariffId)
      ) {
        cards = cards.filter((c) => c.type !== "tariff" && c.type !== "application_summary");
      }
      if (
        (tc.name === "resolve_address" || tc.name === "update_needs") &&
        prevRouterModel !== (state.clientRouter?.model ?? null)
      ) {
        cards = cards.filter((c) => c.type !== "router_check" && c.type !== "router_offer");
      }
      cards = mergeCards(cards, outcome.cards);
      sources = mergeSources(sources, outcome.sources);
      if (outcome.actionRequired && outcome.actionRequired !== "none") {
        actionRequired = outcome.actionRequired;
      }
      if (outcome.analyticsEvent) {
        analyticsEvents.push(outcome.analyticsEvent);
      }

      llmMessages.push({
        role: "tool",
        tool_call_id: tc.id,
        name: tc.name,
        content: outcome.outputForLlm,
      });
    }

    // Refresh system prompt context after tool updates
    llmMessages[0] = { role: "system", content: buildSystemPrompt(state, currentDateIso) };
  }

  if (!finalReply) {
    const summaryMessages: LlmConversationMessage[] = [
      ...llmMessages,
      {
        role: "user",
        content:
          "Сформулируй краткий и понятный ответ клиенту на русском языке на основе результатов инструментов. Не выводи JSON и не пиши названия функций.",
      },
    ];
    const finalTurn = await llmCaller(env, summaryMessages, []);
    finalReply = finalTurn.content;
  }

  finalReply = sanitizeAssistantReply(finalReply, { state, cards });

  return {
    reply: finalReply,
    state,
    cards,
    sources,
    actionRequired,
    analyticsEvents,
  };
}
