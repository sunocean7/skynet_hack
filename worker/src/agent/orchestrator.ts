import { installedDeviceEvidence, readDeviceRevision } from "./router-model.ts";
import { consultationQuestions, interpretUtterance } from "./utterance.ts";
import { addressQuestion, asksAboutHouseCoverage, nextAddressField, serviceAddressUpdate } from "./address-parser.ts";
import {
  applyTariffToSessionState,
  prepareApplication,
} from "../domain/applications.ts";
import { getCurrentDateIso } from "../domain/date.ts";
import { getOntDevice, getRouterSpecs } from "../domain/routers.ts";
import {
  evaluateTariffForAddress,
  getAvailableOffers,
  getTariffById,
} from "../domain/tariffs.ts";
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
import { detectPromptInjection } from "./system-prompt.ts";
import {
  getProfileMissingFields,
  evaluatedTariffToCard,
  executeToolCall,
  type ToolDefinition,
} from "./tools.ts";

import {
  normalizePhrase,
  isCoverageOverview,
  isStreetPlaceholder,
  readAddress,
  readProfile,
  fileUpload,
  readWorkload,
  profileQuestion,
  ROUTER_QUESTION,
} from "./language.ts";
import { faqAnswer, offerReply, promotionAnswer } from "./replies.ts";
import { workloadReason } from "../domain/workload.ts";
import { CLASSIFIER_PROMPT, intentHints, topicSignals } from "./topics.ts";
import { localTopic, relatedTopics } from "./faq-router.ts";
import { reserveModelCall } from "../routes/quota.ts";
import {
  billingIntent,
  asksForUnlistedPeriod,
  comparePrepayment,
  namedTariffs,
  quotedTariffPrice,
  replacementTariff,
  normalizeTariff,
  selectsTariff,
  speedSelection,
  replacementModel,
  uncertainDevice,
} from "./commercial-intents.ts";
import { adviceForHomeNetwork, answerEquipmentQuestion, followsDeviceStatement, radioPerformanceQuestion } from "./home-network.ts";
import { asksClientConnections } from "./client-connections.ts";
import { applyRouterOrder, applyTerminalOrder, keepsOwnRouter, providerRouterChoice, requestsOrderForm, routerOrder, terminalOrder } from "./equipment-order.ts";
import { addTariffRouterWarning } from "./tariff-router-warning.ts";
import { asksBasketTotal, asksCurrentBasketTotal, asksServiceEstimate, basketBillingText, basketPaymentAnswer, estimateEquipmentBundle, onlyQuotePeriodChanges } from "./quote-question.ts";
import { speedAdvice } from "./speed-advice.ts";
import { answerCatalogQuestion, withCatalogRequirements } from "./catalog-dialog.ts";
import { answerPromotionInquiry, changesPromotionSubject, hasPromotionInquiry, promotionSubscriber } from "./promotion-consultation.ts";
import { resolveAddress } from "../domain/address.ts";
import { asksConnectionFee, plannedConnectionDate, tariffCatalogText } from "./tariff-consultation.ts";
import { tvCatalogText } from "./tv-intent.ts";
import { chosenOffer, clarifyUnrecognizedTurn, displayedOffers, explanationForQuestion, generalAdvice, wantsAdviceWithoutAddress, wantsCoverageForm } from "./conversation-help.ts";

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

function buildGroundedFallbackReply(
  state: SessionState,
  cards: ChatCard[],
): string {
  const parts: string[] = [];
  if (state.resolvedAddress) {
    parts.push(`Проверил адрес: ${state.resolvedAddress.formattedAddress}.`);
  }
  const primaryTariff =
    cards.find((c) => c.type === "tariff" && c.recommended) ??
    cards.find((c) => c.type === "tariff" && c.isAvailableForAddress);
  if (primaryTariff && primaryTariff.type === "tariff") {
    parts.push(
      `Подобрал тариф ${primaryTariff.name} (до ${primaryTariff.downloadMbps} Мбит/с${primaryTariff.paymentRub ? `, ${primaryTariff.paymentRub} ₽ за ${primaryTariff.periodDays} дн.` : ""}).`,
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
  context?: { state?: SessionState; cards?: ChatCard[] },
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
  tools: ToolDefinition[],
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

function mergeSources(
  existing: ChatSourceRef[],
  incoming: ChatSourceRef[],
): ChatSourceRef[] {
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
  currentDateIso: string,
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

  const invalid = (message: string) => ({
    state,
    reply: message,
    cards: [],
    actionRequired: "none" as const,
    analyticsEvents: [],
  });
  if (
    action.periodDays !== undefined &&
    ![30, 90, 180, 365].includes(action.periodDays)
  )
    return invalid("Выберите доступный период оплаты в карточке тарифа.");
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
    const period: PeriodDays =
      action.periodDays ?? state.selectedPeriodDays ?? 30;
    const evaluated = evaluateTariffForAddress({
      tariff,
      requiredFeatures: state.needs.requiredFeatures,
      monthlyBudgetRub: state.needs.monthlyBudgetRub,
      zone: state.resolvedAddress?.zone ?? null,
      resolution: state.resolvedAddress,
      periodDays: period,
      currentDateIso,
    });
    if (
      !state.resolvedAddress ||
      state.resolvedAddress.status !== "resolved" ||
      state.resolvedAddress.coverageStatus !== "demo_confirmed" ||
      tariff.zone_id !== state.resolvedAddress.zoneId ||
      !evaluated.canOrderDirectly
    ) {
      return {
        state,
        reply: evaluated.canOrderDirectly ? "Этот тариф нельзя оформить по этому адресу." : evaluated.availabilityReason,
        cards: [],
        actionRequired: "none",
        analyticsEvents: [],
      };
    }
    nextState = applyTariffToSessionState(state, tariff.id, period);
    analyticsEvents.push({
      eventType: "tariff_selected",
      stage: "tariff",
      payload: { tariffId: tariff.id, periodDays: period },
    });

    if (nextState.clientRouter && !nextState.clientRouter.skipped && !nextState.selectedEquipmentIds.some(id => id !== "eltex-ntu-1l")) {
      const routerOutcome = await executeToolCall(
        env,
        nextState,
        "check_router_compatibility",
        { tariffSpeedMbps: tariff.download_mbps },
        currentDateIso,
      );
      nextState = routerOutcome.state;
      cards.push(...routerOutcome.cards);
      if (routerOutcome.analyticsEvent) {
        analyticsEvents.push(routerOutcome.analyticsEvent);
      }
      reply =
        `Выбран тариф «${tariff.name}» (до ${tariff.download_mbps} Мбит/с, период ${period} дн.). ${nextState.routerCheck?.explanation ?? ""}`.trim();
    } else if (nextState.selectedEquipmentIds.some(id => id !== "eltex-ntu-1l")) {
      const selected = await getRouterSpecs(env.DB, nextState.selectedEquipmentIds.find(id => id !== "eltex-ntu-1l")!);
      reply = `Выбран тариф «${tariff.name}» до ${tariff.download_mbps} Мбит/с на ${period} дней.` +
        (selected?.offer?.price_rub != null ? ` В комплекте «${selected.model}» за ${selected.offer.price_rub} ₽ разово.` : "");
    } else {
      reply = `Выбран тариф «${tariff.name}» (до ${tariff.download_mbps} Мбит/с, период ${period} дн.). Можете сфотографировать наклейку роутера, назвать модель или пропустить проверку.`;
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
      if (offers.recommendedPrimary)
        cards.push(evaluatedTariffToCard(offers.recommendedPrimary, true));
      if (offers.recommendedAlternative)
        cards.push(evaluatedTariffToCard(offers.recommendedAlternative, false));
    }
    reply = `Пересчитал стоимость для предоплаты на ${period} дней.`;
  } else if (action.type === "provide_router_later") {
    if (!state.selectedTariffId || !state.clientRouter?.no_router) return invalid(ROUTER_QUESTION);
    nextState = {
      ...state, clientRouter: { ...state.clientRouter, skipped: true },
      keepCurrentRouter: false, equipmentChangePending: false, chosenRouterPurchaseId: undefined, confirmed: false,
      selectedEquipmentIds: state.selectedEquipmentIds.filter(id => id === "eltex-ntu-1l"),
    };
    reply = "Записал: вы подключите свой роутер позже. Покупку роутера в заявку не включаю.";
  } else if (action.type === "keep_current_router") {
    if (!state.clientRouter || state.clientRouter.no_router)
      return invalid(ROUTER_QUESTION);
    const keepOntOnly = state.selectedEquipmentIds.filter(
      (id) => id === "eltex-ntu-1l",
    );
    nextState = {
      ...state,
      keepCurrentRouter: true,
      chosenRouterPurchaseId: undefined,
      equipmentChangePending: false,
      selectedEquipmentIds: keepOntOnly,
      confirmed: false,
    };
    const limitNote =
      state.routerCheck?.cableStatus === "limited" &&
      state.routerCheck.cableLimitMbps
        ? ` Один компьютер по кабелю получит до ${state.routerCheck.cableLimitMbps} Мбит/с по номиналу портов.` +
          (state.routerCheck.wifiStatus === "limited_by_wan" ? " Вход WAN также ограничивает общую скорость интернета по Wi-Fi." : "")
        : "";
    const prepared = await prepareApplication(env.DB, nextState, currentDateIso);
    const nextStep = prepared.ready ? "Можно открыть форму заявки и проверить условия."
      : !state.selectedTariffId ? "Для оформления осталось выбрать доступный тариф."
      : "Перед оформлением уточним оставшиеся условия подключения.";
    reply = `Оставляем ваш текущий роутер.${limitNote} ${nextStep}`;
    analyticsEvents.push({
      eventType: "keep_current_router_selected",
      stage: "router",
      payload: { limitMbps: state.routerCheck?.cableLimitMbps ?? null },
    });
  } else if (action.type === "toggle_equipment" && action.equipmentId) {
    const spec = await getRouterSpecs(env.DB, action.equipmentId);
    if (!state.selectedTariffId)
      return invalid(
        "Сначала выберите тариф. Затем можно будет добавить оборудование.",
      );
    if (spec?.device_role === "ont")
      return invalid(
        "Для оптического терминала выберите покупку или аренду в его карточке.",
      );
    if (spec?.offer?.price_rub == null)
      return invalid("Не удалось найти это оборудование среди доступных позиций.");
    const exists = state.selectedEquipmentIds.includes(spec.id);
    if (action.selected === exists) {
      if (exists && state.equipmentChangePending) {
        nextState = { ...state, chosenRouterPurchaseId: spec.id, equipmentChangePending: false, confirmed: false };
        reply = `Подтверждена покупка «${spec.model}» за ${spec.offer.price_rub} ₽.`;
        return { state: nextState, reply, cards, actionRequired, analyticsEvents };
      }
      reply = exists ? `«${spec.model}» уже в комплекте.` : `«${spec.model}» не входит в комплект.`;
      return { state, reply, cards, actionRequired, analyticsEvents };
    }
    const selectedEquipmentIds = exists
      ? state.selectedEquipmentIds.filter((id) => id !== spec.id)
      : [
          ...(spec.device_role === "router"
            ? state.selectedEquipmentIds.filter((id) => id === "eltex-ntu-1l")
            : state.selectedEquipmentIds),
          spec.id,
        ];
    const keepCurrentRouter =
      !exists && spec.device_role === "router" ? false : state.keepCurrentRouter;
    nextState = {
      ...state,
      selectedEquipmentIds,
      chosenRouterPurchaseId: exists ? undefined : spec.id,
      equipmentChangePending: false,
      keepCurrentRouter,
      confirmed: false,
    };
    reply = exists
      ? `Убрал «${spec.model}» из комплекта.`
      : `Добавил «${spec.model}» к вашему комплекту за ${spec.offer.price_rub} ₽ разово.`;
    analyticsEvents.push({
      eventType: "equipment_selected",
      stage: "router",
      payload: { equipmentIds: selectedEquipmentIds },
    });
  } else if (action.type === "set_ont_mode" && action.ontMode) {
    if (
      !["buy", "rent", "client_has_ont"].includes(action.ontMode) ||
      state.resolvedAddress?.technology !== "PON" ||
      !state.selectedTariffId
    )
      return invalid(
        "Выбор терминала доступен для оптического подключения после выбора тарифа.",
      );
    const ont = await getOntDevice(env.DB);
    if (!ont?.offer)
      return invalid("Сейчас условия на терминал нужно уточнить у оператора.");
    const price =
      action.ontMode === "rent"
        ? ont.offer.monthly_rent_rub
        : ont.offer.price_rub;
    if (action.ontMode !== "client_has_ont" && price == null)
      return invalid("Стоимость терминала для этого варианта не опубликована.");
    const withoutOnt = state.selectedEquipmentIds.filter((id) => id !== ont.id);
    nextState = {
      ...state,
      ontMode: action.ontMode,
      pendingTerminalOrder: undefined,
      confirmed: false,
      selectedEquipmentIds:
        action.ontMode === "client_has_ont"
          ? withoutOnt
          : [...withoutOnt, ont.id],
    };
    reply =
      action.ontMode === "client_has_ont"
        ? "Отметил, что у вас есть свой терминал ONT."
        : "Добавил " +
          ont.model +
          ": " +
          (action.ontMode === "rent"
            ? "аренда " + price + " ₽/мес."
            : "покупка " + price + " ₽.");
    if (state.pendingFormForOnt) {
      const resumed = await handleClientAction(env, nextState, { type: "prepare_application" }, currentDateIso);
      return { ...resumed, reply: reply + " " + resumed.reply, analyticsEvents: [...analyticsEvents, ...resumed.analyticsEvents] };
    }
  } else if (action.type === "prepare_application") {
    const prepared = await prepareApplication(env.DB, state, currentDateIso);
    nextState = { ...state, pendingFormForOnt: prepared.missingFields.length === 1 && prepared.missingFields[0] === "ont_mode",
      stage: prepared.ready ? "summary" : state.stage };
    cards.push({
      type: "application_summary",
      ...(prepared.missingFields.includes("ont_mode") ? { ontOffer: await getOntDevice(env.DB) } : {}),
      ready: prepared.ready,
      missingFields: prepared.missingFields,
      warnings: prepared.warnings,
      snapshot: prepared.snapshot,
      quoteVersion: prepared.quoteVersion,
    });
    actionRequired = prepared.ready ? "open_application_form" : "none";
    const fields: Record<string, string> = {
      address: "адрес",
      address_confirmation: "подтверждение покрытия",
      tariff: "выбранный тариф",
      tariff_confirmation: "подтверждение тарифа по актуальной цене",
      valid_tariff: "доступный тариф",
      equipment: "комплект оборудования",
      equipment_choice: "подтверждённая модель для замены",
      router_decision: "решение по роутеру",
      ont_mode: "покупка, аренда или собственный терминал ONT",
    };
    reply = prepared.ready
      ? "Подготовил сводку условий. Проверьте данные и подтвердите заявку в форме."
      : `Для оформления заявки пока не хватает данных: ${prepared.missingFields.map((field) => fields[field] ?? "подтверждение условий").join(", ")}.`;
    if (prepared.snapshot && prepared.ready) {
      const router = prepared.snapshot.equipment.find(item => item.role === "router");
      if (router) reply += " В смете «" + router.model + "» — " + router.priceRub + " ₽ разово. Всего к оплате сейчас — " + prepared.snapshot.totalDueNowRub + " ₽.";
    } else if (prepared.missingFields.includes("router_decision")) {
      const limit = prepared.warnings.find(w => w.includes("WAN"));
      if (limit) reply += " " + limit;
    }
    analyticsEvents.push({
      eventType: "application_prepared",
      stage: "summary",
      payload: { ready: prepared.ready },
    });
  }

  return { state: nextState, reply, cards, actionRequired, analyticsEvents };
}

interface ChatParams {
  env: Env;
  state: SessionState;
  history: ChatMessageRecord[];
  userMessage?: string;
  clientAction?: ChatClientAction;
  llmCaller?: LlmCaller;
}

export async function runChatTurn(params: ChatParams): Promise<ChatTurnResult> {
  const text = normalizePhrase(params.userMessage ?? "");
  const questions = params.clientAction || !text.includes("?") || detectPromptInjection(text).suspicious
    ? [] : consultationQuestions(text);
  if (!questions.length) return answerSingleTurn(params);

  // The individual questions may refer back to one another. A read-only consultation
  // can carry forward the subject being discussed, but cannot change an order.
  let state = params.state;
  let modelDecision: ChatTurnResult["modelDecision"];
  let sources: ChatSourceRef[] = [];
  let cards: ChatCard[] = [];
  let degraded = false;
  const answers = new Set<string>();
  for (const question of questions) {
    const turn = await answerSingleTurn({ ...params, state, userMessage: question }, !modelDecision);
    answers.add(turn.reply);
    sources = mergeSources(sources, turn.sources);
    if (turn.cards.length) cards = turn.cards;
    modelDecision ??= turn.modelDecision;
    degraded ||= !!turn.degraded;
    state = { ...state, catalogDiscussion: turn.state.catalogDiscussion, awaitingRephrase: turn.state.awaitingRephrase,
      speedComparison: turn.state.speedComparison, displayedOffers: turn.state.displayedOffers,
      lastBasketEstimate: turn.state.lastBasketEstimate };
  }
  const shown = displayedOffers(state, cards);
  if (shown) state = { ...state, displayedOffers: shown };
  return { state, reply: [...answers].join("\n\n"), sources, cards, actionRequired: "none", modelDecision,
    degraded: degraded || undefined, analyticsEvents: degraded ? [{ eventType: "assistant_local_fallback", stage: state.stage }] : [] };
}

async function answerSingleTurn(params: ChatParams, allowModel = true): Promise<ChatTurnResult> {
  const { env, clientAction } = params;
  let routerOrderNote = "";
  let terminalOrderNote = "";
  const today = getCurrentDateIso(env);
  const result: ChatTurnResult = {
    state: { ...params.state, awaitingRephrase: false, lastBasketEstimate: undefined },
    cards: [],
    sources: [],
    actionRequired: "none",
    analyticsEvents: [],
    reply: "",
  };
  const finish = async (reply: string, equipmentConsultation = false) => {
    const draft = {
      ...result,
      state: { ...result.state, offeredCoverageForm: result.actionRequired === "open_coverage_form", pendingAddressField: result.actionRequired === "clarify_address"
        ? nextAddressField(result.state.resolvedAddress) ?? "street" : null },
      reply: [reply, routerOrderNote, terminalOrderNote].filter(Boolean).join(" "),
    };
    const turn = equipmentConsultation ? draft : await addTariffRouterWarning(env, draft);
    // Ordinals and follow-up questions refer to the cards the visitor actually
    // saw, including any change after accounting for the router's port speed.
    const shown = displayedOffers(turn.state, turn.cards);
    const addressChanged = turn.state.resolvedAddress?.address?.id !== params.state.resolvedAddress?.address?.id ||
      JSON.stringify(turn.state.addressInput) !== JSON.stringify(params.state.addressInput);
    const previousEstimate = addressChanged ? undefined : turn.state.catalogDiscussion?.estimate ?? params.state.catalogDiscussion?.estimate;
    if (shown) {
      turn.state = { ...turn.state, displayedOffers: shown, catalogDiscussion: { kind: "tariffs",
        features: turn.state.needs.requiredFeatures ?? [], shownIds: shown.tariffIds,
        estimate: previousEstimate ? {...previousEstimate, tariffIds: turn.state.selectedTariffId ? [turn.state.selectedTariffId] : shown.tariffIds,
          tariffPeriod: turn.state.selectedPeriodDays ?? shown.period, awaitingTariff: false} : undefined,
        territoryIds: turn.state.resolvedAddress?.zoneId ? [turn.state.resolvedAddress.zoneId] : undefined } };
    } else if (previousEstimate && turn.state.catalogDiscussion?.kind === "routers" && !turn.state.catalogDiscussion.estimate) {
      const chosen = turn.state.selectedTariffId;
      const estimate = chosen && chosen !== params.state.selectedTariffId ? {...previousEstimate,
        tariffIds: [chosen], tariffPeriod: turn.state.selectedPeriodDays ?? 30} : previousEstimate;
      turn.state = {...turn.state, catalogDiscussion: {...turn.state.catalogDiscussion, estimate}};
    } else if (addressChanged && turn.state.catalogDiscussion === params.state.catalogDiscussion) {
      turn.state = {...turn.state, catalogDiscussion: undefined};
    } else if (previousEstimate && !turn.state.catalogDiscussion && turn.state.selectedTariffId && turn.state.selectedTariffId !== params.state.selectedTariffId) {
      turn.state = {...turn.state, catalogDiscussion: {kind: "tariffs", features: [], shownIds: [turn.state.selectedTariffId],
        estimate: {...previousEstimate, tariffIds: [turn.state.selectedTariffId], tariffPeriod: turn.state.selectedPeriodDays ?? 30, awaitingTariff: false}}};
    }
    return turn;
  };
  const text = normalizePhrase(params.userMessage ?? "");
  const injection = detectPromptInjection(text);
  if (injection.suspicious) {
    result.analyticsEvents.push({
      eventType: "prompt_injection_blocked",
      stage: result.state.stage,
      payload: { reason: injection.reason },
    });
    return finish(SAFE_OUT_OF_SCOPE_REPLY);
  }

  const act = async (action: ChatClientAction) => {
    const output = await handleClientAction(env, result.state, action, today);
    result.state = { ...output.state, catalogDiscussion: undefined, displayedOffers: undefined };
    result.cards = mergeCards(result.cards, output.cards);
    result.analyticsEvents.push(...output.analyticsEvents);
    result.actionRequired = output.actionRequired;
    return output.reply;
  };
  const run = async (name: string, args: Record<string, unknown>) => {
    const output = await executeToolCall(env, result.state, name, args, today);
    result.state = output.state;
    result.cards = mergeCards(result.cards, output.cards);
    result.sources = mergeSources(result.sources, output.sources);
    if (output.analyticsEvent)
      result.analyticsEvents.push(output.analyticsEvent);
    if (output.actionRequired) result.actionRequired = output.actionRequired;
    return output;
  };
  if (clientAction) return finish(await act(clientAction));
  const speech = interpretUtterance(text);
  result.state = withCatalogRequirements(result.state, speech);
  const statedStatus = text.match(/^(?:я|мы|у меня|у нас)\s+[^,;!?]{1,75}(?=[,;.!])/u)?.[0];
  const subscriber = promotionSubscriber(speech.statements || statedStatus || "");
  if (subscriber) result.state = {...result.state, promotionSubscriber: subscriber};
  // Apply an explicit move or correction before answering another question or acting on an old quote.
  const suppliedAddress = readAddress(text, result.state);
  const previousAddress = result.state.addressInput;
  const correctedNumber = previousAddress?.house && suppliedAddress?.house && previousAddress.street &&
    suppliedAddress.street === previousAddress.street && suppliedAddress.locality === previousAddress.locality &&
    (suppliedAddress.house !== previousAddress.house || (suppliedAddress.building ?? null) !== (previousAddress.building ?? null)) &&
    !/у сосед|по сосед|(?:а что |а |что )?если|вдруг/u.test(text);
  const replacementAddress = serviceAddressUpdate(text) !== undefined || correctedNumber ? suppliedAddress : null;
  const locationChanged = replacementAddress !== null && result.state.addressInput !== null;
  if (locationChanged) await run("resolve_address", { ...replacementAddress });
  if (!suppliedAddress?.street && !requestsOrderForm(text)) {
    const radio = await radioPerformanceQuestion(env, text);
    if (radio) { result.sources = radio.sources; return finish(radio.reply, true); }
  }
  const choice = chosenOffer(text, result.state);
  if (choice)
    return finish(await act({ type: "select_tariff", tariffId: choice, periodDays: result.state.displayedOffers?.periodsById?.[choice] ?? result.state.displayedOffers?.period }));
  if (
    !text ||
    /пузырьком|javascript|python|питон|напиши код|сочини|стихотворени/.test(
      text,
    )
  )
    return finish(SAFE_OUT_OF_SCOPE_REPLY);
  if (
    /подумаю|все обдумать|пока (?:просто )?смотрю|вернусь (?:вечером|позже)/.test(text) ||
    /отлож/u.test(text) && !asksBasketTotal(text) ||
    text.split(/[.!?;]/u).some(clause => /не (?:надо |хочу )?отправл/u.test(clause) &&
      (!fileUpload.test(clause) || /заявк|заказ|форму|обращени/u.test(clause)))
  ) {
    return finish("Хорошо. Можно вернуться к подбору здесь, когда вам удобно.");
  }
  if (/^(?:оператор[ау]?|сотрудник[ау]?|живой человек)[!. ]*$|(?:позов|свяж|переда|перевед|переключ|связаться|поговорить|нужен|хочу|дайте|помощь).{0,35}(?:оператор|человек|консультант|сотрудник)/u.test(text))
    return finish(
      "Нажмите «Оператор» в чате. Там можно передать сотруднику вопрос и краткий итог подбора.",
    );
  const state = result.state;
  const asking = !!speech.enquiry;
  const correctedTariff = replacementTariff(speech.statements);
  const names = correctedTariff ? [correctedTariff] : namedTariffs(text);
  const speedOrder = speedSelection(speech.statements);
  if (speedOrder?.tentative) return finish("Оставил текущие условия. Когда определитесь со скоростью, назовите выбранный вариант.");
  const hardwareRole = routerOrder(text, state);
  const terminal = terminalOrder(text);
  const wantsKeep = keepsOwnRouter(speech.statements) && hardwareRole.order?.kind !== "purchase" &&
    hardwareRole.order?.kind !== "unclear";
  const keepRouter = async () => {
    if (!result.state.clientRouter || result.state.clientRouter.no_router || result.state.clientRouter.skipped)
      await run("update_needs", {noRouter: false, routerSkipped: false});
    return await act({ type: "keep_current_router" });
  };
  let order = hardwareRole.order;
  if (state.equipmentChangePending && state.chosenRouterPurchaseId && /^(?:да[, ]+)?(?:подтверждаю|согласен|согласна|беру|покупаю)[^?!]{0,25}?(\d[\d ]*)\s*(?:₽|руб)/u.test(text) && !order) {
    const amount = text.match(/(\d[\d ]*)\s*(?:₽|руб)/u)![1];
    order = { kind: "purchase", model: state.chosenRouterPurchaseId, price: Number(amount.replace(/ /g, "")) };
  }
  const commercialRouter = Boolean(order && order.kind !== "enquiry" || terminal);
  const quotedRouter = speech.enquiry ? providerRouterChoice(speech.enquiry) : undefined;
  const quotedBundle = !!quotedRouter && (names.length > 0 || !!state.selectedTariffId) &&
    /сколько|сумм|плат[её]ж|заплачу|итого|обойдется|выйдет|посчита/u.test(speech.enquiry);
  const basketQuestion = (asksBasketTotal(text) || quotedBundle) && (commercialRouter || !asksServiceEstimate(text, state));
  const declaredBasket = basketQuestion && commercialRouter && names.length === 1 &&
    namedTariffs(speech.statements).includes(names[0]) && billingIntent(speech.statements).periods.length === 1 &&
    !/если|сравн|вместо|(?:^|\s)(?:не|или|либо)\s/u.test(speech.statements);
  const namedForm = names.length === 1 && namedTariffs(speech.statements).includes(names[0]) && requestsOrderForm(text);
  const commit = (correctedTariff !== null || !!speedOrder || selectsTariff(speech.statements) || declaredBasket || namedForm ||
    order?.kind === "purchase" && requestsOrderForm(text)) && names.length <= 1;
  const billing = billingIntent(basketQuestion ? basketBillingText((commit || commercialRouter) && speech.statements ? speech.statements : text) : text);
  const finishBasket = async (quoteState = result.state, hypothetical = false, conditionalPromo = false) => {
    if (hypothetical && quotedRouter) {
      const estimate = await applyRouterOrder(env, quoteState, quotedRouter, true);
      if (estimate.blocked) return finish(estimate.reply);
      quoteState = estimate.state;
    }
    const bundle = await estimateEquipmentBundle(env, quoteState, text);
    if (bundle.question) return finish(bundle.question);
    const prepared = await prepareApplication(env.DB, bundle.state, today);
    const summary = (bundle.note ?? "") + basketPaymentAnswer(bundle.state, prepared, conditionalPromo);
    const snap = prepared.snapshot;
    if ((hypothetical || bundle.note) && prepared.ready && snap?.address.id && snap.tariff.periodDays &&
        snap.address.coverageStatus === "demo_confirmed" && !snap.tariff.promotion) {
      result.state = { ...result.state, lastBasketEstimate: {
        addressId: snap.address.id, tariffId: snap.tariff.id, periodDays: snap.tariff.periodDays,
        equipmentIds: snap.equipment.map(item => item.id), ontMode: snap.router.ontMode,
      } };
    }
    if (!quoteState.equipmentChangePending && !quoteState.pendingTerminalOrder && quoteState.selectedTariffId) {
      routerOrderNote = "";
      terminalOrderNote = "";
    }
    const prefix = conditionalPromo ? "Если условия акции подтвердятся, ориентир по корзине такой. " : hypothetical && !bundle.note ? "Если взять этот вариант, расчёт будет таким. " : "";
    return finish(prefix + summary);
  };
  const reference = params.state.lastBasketEstimate;
  const sameItems = /(?:тот|та|те|то|тем|теми|такой)\s+же\s+(?:сам[а-я]*\s+)?(?:роутер|тариф|комплект|набор|позиц|оборудован|услови)|прежн[а-я]*\s+комплект/u.test(text);
  const periodOnly = /^(?:а\s+)?(?:если\s+)?(?:посчитать\s+)?(?:на|за)\s+(?:30|90|180|365|квартал|полгода|год|месяц)(?:\s+(?:дней|дня|суток))?\s*[?!.]*$/u.test(text);
  if (!locationChanged && !suppliedAddress && !commit && !commercialRouter && !names.length &&
      billing.periods.length === 1 && (sameItems || reference && periodOnly) &&
      !/\b(?:cudy|eltex|tp-link|deco)\b|без\s|вместо|друг[а-я]*\s+(?:тариф|роутер)|добав|убра|исключ|оформ|подключите/u.test(text)) {
    if (!reference || reference.addressId !== state.resolvedAddress?.address?.id ||
        state.resolvedAddress.coverageStatus !== "demo_confirmed")
      return finish("Какой тариф и какое оборудование взять для справочного расчёта на другой срок?");
    if (!onlyQuotePeriodChanges(text))
      return finish("Какой тариф и какое оборудование учесть на новом сроке? Уточните, меняется ли ещё что-то в комплекте.");
    const purchase = reference.equipmentIds.find(id => id !== "eltex-ntu-1l");
    const estimate = applyTariffToSessionState(state, reference.tariffId, billing.periods[0]);
    return finishBasket({ ...estimate, selectedEquipmentIds: [...reference.equipmentIds],
      chosenRouterPurchaseId: purchase, equipmentChangePending: false, pendingTerminalOrder: undefined,
      ontMode: reference.ontMode, keepCurrentRouter: !purchase && state.keepCurrentRouter }, true);
  }
  if (quotedBundle && !commercialRouter && !commit && !names.length) return finishBasket(result.state, true);
  if (names.length > 1 && !asking && requestsOrderForm(text)) {
    result.state = { ...result.state, requiresTariffConfirmation: true, confirmed: false };
    return finish("Вы назвали несколько тарифов. Какой один указать в заявке? Можно написать название или нажать его карточку.");
  }
  // An installed model can answer the compatibility question while a shop choice is pending.
  const replacement = order || hardwareRole.owner || wantsKeep ? undefined : replacementModel(text, false);
  const cancelEquipmentChange = state.equipmentChangePending &&
    /остав[а-я]* (?:вс[её] )?как было|отмен[а-я]* замен[уы]|не (?:надо )?менять роутер/u.test(speech.statements);
  const uncertain = uncertainDevice(speech.statements);
  const profile = readProfile(speech, state, Number(today.slice(0, 4)));
  const addr = suppliedAddress;
  if (addr && (nextAddressField(state.resolvedAddress) === "house" || nextAddressField(state.resolvedAddress) === "building") &&
      !/человек|жител|живут|семь[еяи]|пользовател/u.test(text)) delete profile.usersCount;
  const ownerStatement = installedDeviceEvidence(speech.statements);
  if (order || replacement !== undefined || uncertain) {
    delete profile.routerModel;
    if (hardwareRole.owner && !uncertain) profile.routerModel = hardwareRole.owner;
  }
  if (state.selectedTariffId && /скидк|подешевле|дешевле|конкурент/u.test(text)) delete profile.wantsPromo;
  const revision = !order && replacement === undefined && !uncertain ? readDeviceRevision(ownerStatement) : undefined;
  const profileChanged = Object.keys(profile).length > 0;
  if (profileChanged) await run("update_needs", profile);
  if (revision && result.state.clientRouter?.model && revision !== result.state.clientRouter.hardware_revision) {
    result.state = { ...result.state, clientRouter: { ...result.state.clientRouter, hardware_revision: revision },
      routerCheck: null, keepCurrentRouter: false, confirmed: false };
  }
  if (profile.routerPurchaseYear || profile.routerModel || profile.noRouter || profile.routerSkipped)
    result.state = { ...result.state, awaitingRouterAge: false };
  const explanation = explanationForQuestion(text, result.state);
  const withoutAddress = wantsAdviceWithoutAddress(text);
  if (withoutAddress) result.state = { ...result.state, generalConsultation: true };
  if (explanation && !withoutAddress) return finish(explanation);
  const promoSubject = params.state.catalogDiscussion;
  const promoAddress = !!(promoSubject?.promotionIds?.length && addr?.street && addr.house && !names.length &&
    (!asking || /акци|промо|адрес|подключ/u.test(text)));
  if (!(commercialRouter && basketQuestion && names.length === 1) && (!commit || asking && !names.length && /провер(?:им|ить|ьте) адрес/u.test(text)) && (promoAddress && !changesPromotionSubject(text) || hasPromotionInquiry(text, result.state))) {
    let promoState = result.state;
    if (addr?.street && addr.house) {
      if (!locationChanged && !result.state.selectedTariffId && !/у сосед|если бы/u.test(text)) await run("resolve_address", {...addr});
      const home = result.state.resolvedAddress;
      const resolution = locationChanged || !result.state.selectedTariffId && !/у сосед|если бы/u.test(text) ?
        home : await resolveAddress(env.DB, addr);
      promoState = {...result.state, resolvedAddress: resolution, addressInput: addr, catalogDiscussion: promoSubject ?
        {...promoSubject, territoryIds: resolution?.zoneId ? [resolution.zoneId] : undefined} : undefined};
    }
    const promotion = await answerPromotionInquiry(env, promoState, text, today);
    if (promotion) {
      result.state = {...result.state, catalogDiscussion: promotion.discussion};
      result.sources = promotion.sources;
      return finish(promotion.reply);
    }
  }
  const serviceQuestion = topicSignals(text).find(topic => topic === "visit" || topic === "receipt" || topic === "subscriber");
  if (serviceQuestion === "visit" && asking && !commit && addr?.street && addr.house && !/у сосед|если бы/u.test(text)) {
    if (!locationChanged) await run("resolve_address", {...addr});
    const home = result.state.resolvedAddress;
    const availability = home?.coverageStatus === "demo_confirmed" ? "Дом в зоне подключения. " :
      home?.coverageStatus === "unavailable" ? "Этот дом вне зоны покрытия. " : "";
    return finish(availability + (await faqAnswer(env, "visit", text, result.state)).reply);
  }
  if (serviceQuestion && !/^(?:отправ|оформи|подай|проверь мой адрес)/u.test(text))
    return finish((await faqAnswer(env, serviceQuestion, text, result.state)).reply);
  if (asksForUnlistedPeriod(text)) {
    if (commit || requestsOrderForm(text) || !asking && state.selectedTariffId)
      result.state = { ...result.state, requiresTariffConfirmation: true, confirmed: false };
    return finish("Отдельная цена для такого срока в каталоге не указана. Могу сверить платёж за 30, 90, 180 или 365 дней, если такой период есть у вашего тарифа.");
  }
  if (!commercialRouter && /(?:входит|включена?|включается|оплачивается|отдельно|бесплатн[а-я]*).{0,32}(?:покупка |стоимость )?(?:роутер|оборудован)|(?:покупка |стоимость )?(?:роутер|оборудован)[а-я]*.{0,28}(?:входит|включен|за отдельн|оплачивается отдельно)/u.test(text) && (names.length || /тариф|стоимость интернета|абонентск/u.test(text)))
    return finish("Покупка роутера рассчитывается отдельно от платежа за интернет-тариф. В смете появится выбранная вами модель по цене каталога. Можно подключиться и со своим совместимым роутером.");
  if (!commercialRouter && !commit && !names.length && !billing.target && asksCurrentBasketTotal(text, result.state))
    return finishBasket();
  const consultSpeed = async () => {
    if (asksClientConnections(text)) return null;
    const advice = await speedAdvice(env, result.state, text, today);
    if (!advice) return null;
    if (advice.comparison) result.state = { ...result.state, speedComparison: advice.comparison };
    result.cards = mergeCards(result.cards, advice.cards);
    return finish(advice.reply);
  };
  if (!commercialRouter && !addr && !commit && (names.length < 2 || state.resolvedAddress?.coverageStatus === "demo_confirmed")) {
    const advice = await consultSpeed();
    if (advice) return advice;
  }
  // Consultations can use the customer's facts without treating a product in the enquiry as owned.
  const covered = state.resolvedAddress?.coverageStatus === "demo_confirmed";
  const ownRouterUpdate = profile.routerModel || profile.routerPurchaseYear || profile.routerReportedWanMbps ||
    profile.routerReportedLanMbps || profile.routerReportedPortMbps || revision;
  const asksHowToConnectDevices = asking && !names.length && asksClientConnections(text) && !requestsOrderForm(text);
  if (!commercialRouter && (replacement === undefined || replacement === false) && !uncertain && (!commit || asksHowToConnectDevices) &&
      (asking || !covered && profile.routerModel) && !addr &&
      (!covered || !ownRouterUpdate || followsDeviceStatement(speech.enquiry))) {
    const equipment = await answerEquipmentQuestion(env, result.state, text);
    if (equipment) {
      if (ownRouterUpdate && result.state.selectedTariffId && !result.state.clientRouter?.no_router &&
          result.state.resolvedAddress?.coverageStatus === "demo_confirmed") {
        const check = await executeToolCall(env, result.state, "check_router_compatibility", {hardwareRevision: revision}, today);
        result.state = check.state;
        // A consultation can mention both an installed router and an alternative from the shop.
        // Persist the installed check for checkout and only display its card when it is the subject.
        if (!equipment.discussion?.shownIds.length || equipment.discussion.shownIds.includes(check.state.routerCheck?.router?.id ?? ""))
          result.cards = mergeCards(result.cards, check.cards.filter(c => c.type === "router_check"));
        if (check.analyticsEvent) result.analyticsEvents.push(check.analyticsEvent);
      }
      result.sources = equipment.sources;
      if (equipment.discussion) result.state = { ...result.state, catalogDiscussion: equipment.discussion };
      return finish(equipment.reply, true);
    }
  }
  const catalogText = asking && speech.statements && !addr ? tariffCatalogText(text, tvCatalogText(text, speech.enquiry)) : text;
  const houseCoverage = asksAboutHouseCoverage(text) && !asksConnectionFee(text);
  const completingHouse = addr && (addr.house || addr.building) &&
    (nextAddressField(state.resolvedAddress) === "house" || nextAddressField(state.resolvedAddress) === "building");
  const catalogAnswer = !commercialRouter && !commit && !houseCoverage && !completingHouse && !(basketQuestion && covered && names.length === 1) ? await answerCatalogQuestion(env, result.state, catalogText) : null;
  if (catalogAnswer) {
    if (catalogAnswer.asksForAddress) result.actionRequired = "clarify_address";
    result.state = { ...result.state, catalogDiscussion: catalogAnswer.discussion,
      displayedOffers: catalogAnswer.discussion.kind === "tariffs" && catalogAnswer.discussion.shownIds.length
        ? undefined : result.state.displayedOffers };
    result.sources = catalogAnswer.sources;
    return finish(catalogAnswer.reply);
  }
  if (explanation) return finish(explanation);
  if (
    /(?:где|куда|как|лучше).{0,30}(?:постав|размест|располож|установ).{0,24}(?:роутер|маршрутизатор)|(?:роутер|маршрутизатор).{0,24}(?:лучше поставить|лучше разместить)/.test(
      text,
    )
  ) {
    return finish(
      "Поставьте роутер на открытую полку ближе к центру квартиры, подальше от металлического шкафа и микроволновки. Проверьте связь в комнате, где чаще работаете: через несколько стен сигнал обычно слабее.",
    );
  }
  const unknownOwnRouter =
    /(?:^|[.!?]\s*)(?:я |теперь |точно )?(?:не знаю|не помню|не уверен[а]?).{0,20}(?:модел|роутер)|(?:модель (?:моего )?роутера|мой роутер)[, —-]{0,4}(?:(?:я |пока |точно )?не (?:знаю|помню))/.test(
      text,
    );
  const askForPhoto =
    /не знаю.{0,14}(?:модель|роутер)|(?:роутер|модель).{0,12}не знаю|коробочк|мигает|фото.{0,12}роутер|проверить роутер/.test(
      text,
    ) && !/позже|пропус/.test(text);
  let tariffName = names.length === 1 ? names[0] : undefined;
  let tariffIdBySpeed: string | undefined;
  if (billing.rejected.includes(result.state.selectedPeriodDays ?? 30) && !billing.periods.length) {
    result.state = { ...result.state, selectedPeriodDays: null, confirmed: false,
      requiresTariffConfirmation: !!result.state.selectedTariffId || result.state.requiresTariffConfirmation };
    if (billing.rejected.includes(30))
      return finish("Понял, помесячная оплата вам не подходит. За какой срок проверить доступный платёж — 90, 180 или 365 дней?");
  }
  const period =
    billing.target ??
    (commit && !billing.hypothetical && billing.periods.length === 1 ? billing.periods[0] : undefined) ??
    (/оплат|сколько|стоимост|цен[ауы]|плат[еияё]|(?:на|за) (?:год|месяц|полгода|квартал)/.test(text)
      ? billing.periods[0]
      : undefined) ??
    (billing.rejected.length ? undefined : text.match(/(?:^|\D)(30|90|180|365)\s*(?:дн|ден|сут)/)?.[1]);
  if (isStreetPlaceholder(text)) {
    if (state.addressInput?.street) {
      if (state.resolvedAddress?.missingFields.includes("house")) result.actionRequired = "clarify_address";
      return finish(state.resolvedAddress?.missingFields.includes("house")
        ? "Какой номер дома на указанной улице?"
        : "Хотите проверить другой дом? Напишите название улицы и номер дома.");
    }
    result.actionRequired = "clarify_address";
    if (state.stage === "greeting") {
      result.state = { ...state, stage: "address" };
      return finish("Как называется ваша улица и какой номер дома?");
    }
    return finish("Напишите название улицы после слова «улица», затем номер дома. Номер квартиры не нужен.");
  }
  const overview = isCoverageOverview(text);
  if ((overview || houseCoverage) && !locationChanged) {
    // A general question can mention a city without changing the customer's installation address.
    const supplied = readAddress(text, { ...state, pendingAddressField: null, addressInput: null });
    const asksAboutCity = !!supplied?.locality && !supplied.street && !supplied.house && houseCoverage &&
      !/мой дом|наш дом|живу|проживаю|по моему адресу/u.test(text);
    if (!supplied?.street && !supplied?.house && !supplied?.building && !supplied?.property_type &&
        !(supplied?.locality && (!state.addressInput?.locality || !overview && !asksAboutCity))) {
      const intro = overview || asksAboutCity ? "SkyNet подключает дома в Санкт-Петербурге и Ленинградской области. Покрытие проверяется отдельно для каждого дома. " : "";
      if (supplied?.locality && state.addressInput?.locality && state.addressInput.locality !== supplied.locality)
        return finish(intro + "Если хотите проверить другой адрес, напишите город, улицу и номер дома.");
      const resolution = state.resolvedAddress;
      if (resolution?.address && resolution.coverageStatus === "demo_confirmed")
        return finish(intro + "Подключение подтверждено по адресу " + resolution.formattedAddress + ".");
      if (resolution && (resolution.status === "resolved" || resolution.status === "zone_only_unknown_house" || resolution.status === "zone_uncertain")) {
        result.actionRequired = "open_coverage_form";
        return finish(intro + (resolution.coverageStatus === "unavailable" ? "Дом вне зоны покрытия." : "Подключение дома пока не подтверждено.") + " Можно передать адрес на проверку через форму.");
      }
      result.actionRequired = "clarify_address";
      return finish(intro + addressQuestion(state));
    }
  }
  const retention =
    /дорог[оа]|дороговат|переплач|уйду|ухожу|конкурент|друг(?:ой|ого) провайдер/.test(
      text,
    );
  if (addr && !locationChanged && !/у сосед|по сосед/.test(text))
    await run("resolve_address", { ...addr });
  if (speedOrder) {
    const home = result.state.resolvedAddress;
    if (home?.coverageStatus !== "demo_confirmed" || !home.zoneId) {
      result.state = {...result.state, requiresTariffConfirmation: true, confirmed: false};
      result.actionRequired = "clarify_address";
      return finish("Напишите адрес подключения, чтобы проверить тариф с выбранной скоростью.");
    }
    const days = Number(period ?? result.state.selectedPeriodDays ?? 30) as PeriodDays;
    const catalogue = await getAvailableOffers({db: env.DB, zoneId: home.zoneId, resolution: home, needs: result.state.needs, periodDays: days, currentDateIso: today});
    const eligible = catalogue.availableTariffs.filter(candidate => candidate.canOrderDirectly &&
      speedOrder.speeds.includes(candidate.tariff.download_mbps) && (!tariffName || normalizeTariff(candidate.tariff.name) === tariffName));
    if (eligible.length !== 1 || speedOrder.ambiguous || speedOrder.speeds.length !== 1 || names.length > 1) {
      result.state = {...result.state, requiresTariffConfirmation: true, confirmed: false};
      result.cards.push(...eligible.slice(0, 3).map(item => evaluatedTariffToCard(item)));
      return finish(eligible.length ? "Уточните один тариф для оформления. Выберите карточку или напишите его точное название." :
        "По этому адресу не нашёл доступного тарифа с такой скоростью и сроком оплаты. Уточните выбранный тариф.");
    }
    tariffIdBySpeed = eligible[0].tariff.id;
    tariffName = normalizeTariff(eligible[0].tariff.name);
  }
  const pendingTerminal = terminal ?? (addr && result.state.pendingTerminalOrder?.mode ? result.state.pendingTerminalOrder : undefined);
  if (pendingTerminal) {
    const applied = await applyTerminalOrder(env, result.state, pendingTerminal);
    result.state = applied.state;
    terminalOrderNote = applied.reply;
  }
  if (order && order.kind !== "enquiry" && !cancelEquipmentChange) {
    const applied = await applyRouterOrder(env, result.state, order);
    result.state = applied.state;
    routerOrderNote = applied.reply;
    if (applied.blocked && !(tariffName && commit)) return finish("");
  }
  const resolution = result.state.resolvedAddress;
  if (!addr && !locationChanged && wantsCoverageForm(text, result.state)) {
    result.actionRequired = "open_coverage_form";
    return finish("Для адреса «" + resolution!.formattedAddress + "» можно запросить проверку. Нажмите «Оформить запрос проверки покрытия» и укажите контакт для ответа.");
  }
  const orderFormRequested = requestsOrderForm(text);
  const changingOrder = !!commercialRouter || wantsKeep || orderFormRequested || commit;
  if (changingOrder && !billing.hypothetical && !billing.compare && billing.periods.length > 1 && !billing.target) {
    result.state = { ...result.state, requiresTariffConfirmation: true, confirmed: false };
    return finish("Вы назвали несколько сроков. Выберите тариф с нужным сроком в карточке. До уточнения заявка приостановлена.");
  }
  // A single message may withdraw equipment, change the billing period and request checkout.
  // Apply the period to the active tariff before any equipment or form branch can return early.
  if (!tariffName && result.state.selectedTariffId && changingOrder && resolution?.coverageStatus === "demo_confirmed" && billing.target) {
    if (billing.target !== result.state.selectedPeriodDays) await act({ type: "select_period", periodDays: billing.target });
    if (wantsKeep && !orderFormRequested) {
      if (profile.routerModel) await run("check_router_compatibility", {});
      routerOrderNote = await keepRouter();
    }
  }
  const statedPayment = quotedTariffPrice(speech.statements);
  if ((commit || orderFormRequested) && statedPayment !== null && resolution?.coverageStatus === "demo_confirmed" && resolution.zoneId) {
    const days = Number(period ?? result.state.selectedPeriodDays ?? 30) as PeriodDays;
    const offers = await getAvailableOffers({ db: env.DB, zoneId: resolution.zoneId, resolution, needs: result.state.needs, periodDays: days, currentDateIso: today });
    const eligible = offers.availableTariffs.filter(item => item.canOrderDirectly && item.selectedPaymentRub === statedPayment &&
      (!tariffName || normalizeTariff(item.tariff.name) === tariffName));
    const match = eligible.find(item => item.tariff.id === result.state.selectedTariffId) ?? (eligible.length === 1 ? eligible[0] : null);
    if (!match) {
      result.state = { ...result.state, requiresTariffConfirmation: true, confirmed: false };
      if (eligible.length) result.cards.push(...eligible.slice(0, 3).map(item => evaluatedTariffToCard(item)));
      return finish(eligible.length
        ? "За " + statedPayment + " ₽ есть несколько тарифов. Выберите нужную карточку, чтобы я подготовил форму с верными условиями."
        : "Платёж " + statedPayment + " ₽ за " + days + " дней для такого выбора по адресу не подтверждён. Уточните тариф или выберите карточку с актуальной ценой.");
    }
    tariffName = normalizeTariff(match.tariff.name);
  }
  if (addr && !commit && resolution?.coverageStatus === "demo_confirmed") {
    const advice = await consultSpeed();
    if (advice) return advice;
  }
  if (
    resolution &&
    (addr ||
      profileChanged ||
      commit ||
      /провер.{0,12}(дом|адрес)|подобрать тариф|подключить/.test(text))
  ) {
    if (
      resolution.status === "ambiguous_building" ||
      resolution.status === "multiple_matches"
    ) {
      result.actionRequired = "clarify_address";
      return finish(addressQuestion(result.state));
    }
    if (resolution.coverageStatus === "unavailable") {
      result.actionRequired = "open_coverage_form";
      return finish(
        "Этот адрес вне зоны покрытия. Могу передать запрос на подключение.",
      );
    }
    if (
      resolution.status === "zone_only_unknown_house" ||
      (resolution.status === "zone_uncertain" && result.state.addressInput?.street && result.state.addressInput.house) ||
      (resolution.status === "resolved" &&
        resolution.coverageStatus !== "demo_confirmed")
    ) {
      result.actionRequired = "open_coverage_form";
      return finish(
        "Пока не могу подтвердить подключение по этому адресу. Передать адрес на проверку?",
      );
    }
    if (resolution.status !== "resolved") {
      result.actionRequired = "clarify_address";
      return finish(addressQuestion(result.state));
    }
  }
  if (cancelEquipmentChange) {
    result.state = { ...result.state, equipmentChangePending: false,
      chosenRouterPurchaseId: result.state.selectedEquipmentIds.find(id => id !== "eltex-ntu-1l") };
    return finish(
      "Оставил прежний комплект. Перед отправкой проверьте его в сводке.",
    );
  }
  if (!commercialRouter && replacement === false)
    return finish(
      "Состав заказа прежний. Если захотите заменить роутер, назовите выбранную модель.",
    );
  if (!commercialRouter && replacement !== undefined) {
    if (!result.state.selectedTariffId)
      return finish(
        "Сначала выберите тариф, затем я помогу подобрать комплект.",
      );
    const device = replacement
      ? await getRouterSpecs(env.DB, replacement)
      : null;
    if (!device?.offer || device.device_role !== "router") {
      result.state = {
        ...result.state,
        confirmed: false,
        equipmentChangePending: true,
      };
      return finish(
        "Какую конкретно модель добавить вместо прежней? Назовите модель из каталога или выберите её в карточке. До уточнения оформление приостановлено.",
      );
    }
    await run("select_equipment", { equipmentIds: [device.id] });
    result.state = { ...result.state, chosenRouterPurchaseId: device.id, equipmentChangePending: false };
    return finish(
      "В комплекте один роутер «" +
        device.model +
        "»" +
        (device.offer.price_rub != null
          ? " за " + device.offer.price_rub + " ₽."
          : ".") +
        " Обновлённые условия можно проверить перед отправкой.",
    );
  }
  if (uncertain) {
    result.state = {
      ...result.state,
      clientRouter: null,
      routerCheck: null,
      keepCurrentRouter: false,
      confirmed: false,
    };
    return finish(
      "На наклейке домашнего роутера найдите строку Model. Какая там модель? Можно приложить фото или пропустить проверку.",
    );
  }
  if (!commit && !(commercialRouter && basketQuestion && tariffName) && /акци|промо|хочу скай[н]?[еэ]т/.test(text)) {
    const answer = await promotionAnswer(env, result.state, text);
    if (answer) {
      result.sources = answer.sources;
      return finish(answer.reply);
    }
  }
  if (
    /мегабайт|мбайт|мб\/с|гигабайт.*скача|мегабит.*(?:много|мало)|100 или 1000/.test(
      text,
    ) &&
    /\?|сколько|разниц|чем|объясн|что такое/.test(text)
  ) {
    return finish(
      "Скорость тарифа указывают в мегабитах. В одном мегабайте восемь мегабит: 100 Мбит/с — это до 12,5 МБ/с, 1000 Мбит/с — до 125 МБ/с. На практике скорость ниже, особенно по Wi-Fi. Разница заметнее при больших скачиваниях; для одного фильма гигабит обычно избыточен.",
    );
  }
  if ((askForPhoto || unknownOwnRouter) && !profile.routerModel) {
    if (unknownOwnRouter) {
      result.state = {
        ...result.state,
        clientRouter: typeof profile.routerPurchaseYear === "number"
          ? { model: null, hardware_revision: null, purchase_year: profile.routerPurchaseYear, skipped: false }
          : null,
        routerCheck: null,
        keepCurrentRouter: false,
        confirmed: false,
      };
    }
    if (profile.routerPurchaseYear) {
      return finish("По году покупки нельзя определить скорость портов. На наклейке снизу найдите строку Model или пришлите её фото — сверю характеристики. Можно продолжить подбор со своим роутером.");
    }
    result.state = { ...result.state, awaitingRouterAge: true };
    return finish("Если модель неизвестна, примерно когда вы купили роутер? Можно сфотографировать наклейку, ввести модель вручную или пропустить проверку.");
  }
  if (state.awaitingRouterAge && profile.routerPurchaseYear && !addr)
    return finish("Понял, ориентировочный год покупки — " + profile.routerPurchaseYear + ". По возрасту нельзя уверенно назвать скорость. Посмотрите, есть ли на корпусе пометка Gigabit или 10/100, либо укажите модель с наклейки.");
  if (/(?:как|где|когда|зачем|можно ли).{0,32}(?:оформ|подат|подать|отправ|остав).{0,16}заявк/u.test(text))
    return finish("Выберите тариф для своего дома и нажмите «Оформить». В форме уже будут адрес, тариф и выбранное оборудование. После подтверждения вы увидите номер заявки.");
  if (
    (/заявк|оформим подключение|готов.{0,8}подключиться/.test(text) || requestsOrderForm(text)) &&
    !asking &&
    !tariffName
  ) {
    if (
      resolution &&
      resolution.coverageStatus !== "demo_confirmed" &&
      resolution.status !== "ambiguous_building"
    ) {
      result.actionRequired = "open_coverage_form";
      return finish("Можно передать запрос на проверку адреса через форму.");
    }
    if (wantsKeep) routerOrderNote = await keepRouter();
    return finish(await act({ type: "prepare_application" }));
  }
  if (commercialRouter && !tariffName && !addr && !wantsKeep)
    return basketQuestion ? finishBasket() : finish(result.state.selectedTariffId ? "" : result.state.resolvedAddress?.coverageStatus === "demo_confirmed"
      ? "Теперь выберите интернет-тариф для вашего дома." : "Для проверки доступных тарифов напишите город, улицу и дом.");
  const asksPlans =
    /под[бо][а-я]* тариф|подобрать тариф|какие тариф|что подключить|сравни.{0,16}тариф|(?:вариант|тариф) подешевле|чем отлича|что (?:получу|дает).{0,18}доплат/.test(
      text,
    );
  const hasCoverage =
    !!resolution &&
    resolution.status === "resolved" &&
    resolution.coverageStatus === "demo_confirmed";
  const pickedPeriod = period
    ? (Number(period) as PeriodDays)
    : (result.state.selectedPeriodDays ?? 30);
  const lowestPrice =
    /(?:отсортир|сортиров|по возрастанию|сам[а-я]* дешев|дешевле|дорого|дороговат|переплач|уйду)/.test(
      text,
    );
  const leaving = retention;
  if (leaving && !hasCoverage) {
    return finish(
      "Проверю, есть ли более недорогой тариф или действующая акция именно для вашего дома. Подскажите город, улицу и дом.",
    );
  }
  if (leaving && hasCoverage) {
    const options = await getAvailableOffers({
      db: env.DB,
      zoneId: resolution.zoneId!,
      resolution,
      needs: result.state.needs,
      periodDays: 30,
      currentDateIso: today,
    });
    const lowest = options.availableTariffs
      .filter(
        (item) =>
          item.canOrderDirectly &&
          item.selectedPaymentRub !== null &&
          (item.tariff.type === "standard" ||
            item.promoStatus === "applicable"),
      )
      .sort(
        (a, b) =>
          (a.tariff.promotion?.monthly_price_rub ?? a.selectedPaymentRub!) -
          (b.tariff.promotion?.monthly_price_rub ?? b.selectedPaymentRub!),
      )[0];
    if (lowest) {
      result.cards.push(evaluatedTariffToCard(lowest, true));
      if (lowest.tariff.promotion) {
        const promo = lowest.tariff.promotion;
        return finish(
          "По вашему адресу действует «" +
            lowest.tariff.name +
            "»: " +
            promo.monthly_price_rub +
            " ₽/мес. во время акции, пополнение для активации — " +
            promo.activation_topup_rub +
            " ₽. " +
            (promo.after_promo_price_rub == null
              ? "Цена после акции пока не опубликована."
              : "После акции — " + promo.after_promo_price_rub + " ₽/мес."),
        );
      }
      return finish(
        "Самый недорогой доступный базовый тариф для вашего дома — «" +
          lowest.tariff.name +
          "», до " + lowest.tariff.download_mbps + " Мбит/с, " +
          lowest.selectedPaymentRub +
          " ₽ за 30 дней. " + (workloadReason(result.state.needs) ?? "Могу проверить цену при более долгой предоплате."),
      );
    }
  }
  if (lowestPrice && hasCoverage && !billing.compare) {
    const options = await getAvailableOffers({
      db: env.DB,
      zoneId: resolution.zoneId!,
      resolution,
      needs: result.state.needs,
      periodDays: pickedPeriod,
      currentDateIso: today,
    });
    const closest = options.availableTariffs
      .filter(
        (item) =>
          item.canOrderDirectly &&
          item.selectedPaymentRub !== null &&
          item.tariff.type === "standard",
      )
      .sort(
        (a, b) =>
          a.selectedPaymentRub! - b.selectedPaymentRub! ||
          a.tariff.download_mbps - b.tariff.download_mbps,
      )[0];
    if (closest) {
      result.cards.push(evaluatedTariffToCard(closest, true));
      const reason = workloadReason(result.state.needs);
      return finish(
        "Самый недорогой базовый тариф для вашего дома при оплате за " +
          pickedPeriod +
          " дней — «" +
          closest.tariff.name +
          "», " +
          closest.selectedPaymentRub +
          " ₽. Скорость до " +
          closest.tariff.download_mbps +
          " Мбит/с." + (reason ? " " + reason : ""),
      );
    }
  }
  if (tariffName && hasCoverage) {
    const options = await getAvailableOffers({
      db: env.DB,
      zoneId: resolution.zoneId!,
      resolution,
      needs: result.state.needs,
      periodDays: pickedPeriod,
      currentDateIso: today,
    });
    const tariff = [...options.availableTariffs, ...options.unavailableTariffs]
      .find(item => tariffIdBySpeed ? item.tariff.id === tariffIdBySpeed : normalizeTariff(item.tariff.name) === tariffName);
    if (!tariff || !tariff.canOrderDirectly) {
      const promo = tariff?.tariff.promotion;
      if (basketQuestion && tariff?.isAvailableForAddress && promo && tariff.selectedPaymentRub != null &&
          (tariff.promoStatus === "applicable" || tariff.promoStatus === "requires_check") &&
          tariff.availabilityReason === tariff.unknownConditions.join(" ") &&
          !(result.state.promotionSubscriber === "existing" && promo.new_subscriber_required) &&
          (plannedConnectionDate(text, today) ?? today) <= promo.connect_by)
        return finishBasket(applyTariffToSessionState(result.state, tariff.tariff.id, pickedPeriod), true, true);
      if (commit || orderFormRequested) result.state = { ...result.state, requiresTariffConfirmation: true, confirmed: false };
      return finish(
        tariff?.availabilityReason ?? "Этот тариф нельзя оформить по вашему адресу. Могу показать доступные варианты.",
      );
    }
    if (billing.compare) {
      const comparison = comparePrepayment(tariff.tariff, billing.periods);
      if (comparison) return finish(comparison);
    }
    if (billing.periods.length > 1 && !billing.target && !billing.hypothetical)
      return finish(
        "Какой один срок оплаты выбрать? Предыдущие условия пока сохранены.",
      );
    if (
      ((commit || (orderFormRequested && statedPayment !== null)) && !(billing.periods.length && billing.hypothetical)) ||
      billing.target
    ) {
      const chosen = await act({
        type: "select_tariff",
        tariffId: tariff.tariff.id,
        periodDays: pickedPeriod,
      });
      const replies = [result.state.selectedTariffId === tariff.tariff.id && result.state.equipmentChangePending && routerOrderNote ?
        "Выбран тариф «" + tariff.tariff.name + "» на " + pickedPeriod + " дней." : chosen];
      if (result.state.selectedTariffId === tariff.tariff.id) {
        if (wantsKeep || tariffIdBySpeed && state.keepCurrentRouter && result.state.routerCheck?.cableStatus === "ok" &&
            !result.state.chosenRouterPurchaseId && !result.state.equipmentChangePending) routerOrderNote = await keepRouter();
        if (result.state.chosenRouterPurchaseId && !result.state.equipmentChangePending &&
            result.state.selectedEquipmentIds.includes(result.state.chosenRouterPurchaseId)) routerOrderNote = "";
        if (requestsOrderForm(text) && !result.state.equipmentChangePending) {
          replies.push(await act({ type: "prepare_application" }));
          if (result.actionRequired === "open_application_form" && result.state.chosenRouterPurchaseId)
            replies[0] = "Выбран тариф «" + tariff.tariff.name + "» до " + tariff.tariff.download_mbps + " Мбит/с на " + pickedPeriod + " дней.";
        }
      }
      return basketQuestion && !requestsOrderForm(text) && result.state.selectedTariffId === tariff.tariff.id ? finishBasket() : finish(replies.join(" "));
    }
    if (basketQuestion) return finishBasket(applyTariffToSessionState(result.state, tariff.tariff.id, pickedPeriod), true);
    result.cards.push(evaluatedTariffToCard(tariff, true));
    return finish(offerReply(result.cards, result.state));
  }
  if (
    (billing.compare || (period && !billing.target)) &&
    hasCoverage &&
    result.state.selectedTariffId
  ) {
    const current = await getTariffById(env.DB, result.state.selectedTariffId);
    if (current) {
      if (billing.compare) {
        const comparison = comparePrepayment(current, billing.periods);
        if (comparison) return finish(comparison);
      }
      const quote = evaluateTariffForAddress({
        tariff: current,
        requiredFeatures: result.state.needs.requiredFeatures,
        monthlyBudgetRub: result.state.needs.monthlyBudgetRub,
        zone: resolution.zone,
        resolution,
        periodDays: pickedPeriod,
        currentDateIso: today,
      });
      if (quote.canOrderDirectly && quote.selectedPaymentRub != null) {
        result.cards.push(evaluatedTariffToCard(quote));
        return finish(
          "За " +
            pickedPeriod +
            " дней тариф «" +
            current.name +
            "» стоит " +
            quote.selectedPaymentRub +
            " ₽. Этот период можно выбрать в карточке.",
        );
      }
      return finish(
        "Для этого тарифа платёж за " + pickedPeriod + " дней не подтверждён.",
      );
    }
  }
  if (billing.target && hasCoverage) {
    return finish(
      await act({ type: "select_period", periodDays: pickedPeriod }),
    );
  }
  const routerUpdate =
    profileChanged &&
    ("routerModel" in profile ||
      "routerPurchaseYear" in profile ||
      "routerReportedWanMbps" in profile ||
      "routerReportedLanMbps" in profile ||
      "routerReportedPortMbps" in profile ||
      "noRouter" in profile);
  const needs = getProfileMissingFields(result.state).missingFields;
  if (asking && !commit && !asksPlans && !tariffName) {
    const scenario = readWorkload(speech.enquiry, state);
    if (Object.keys(scenario).length) return finish(generalAdvice({ ...state, needs: { ...state.needs, ...scenario } }));
  }
  if (!addr && !hasCoverage && result.state.generalConsultation && (profileChanged || asksPlans))
    return finish(generalAdvice(result.state));
  if ((addr || profileChanged || asksPlans) && !hasCoverage)
    return finish(profileQuestion(["address"]));
  const wantOffers =
    hasCoverage && (profileChanged || !!addr || asksPlans) && !needs.length;
  if (wantOffers)
    await run("get_available_offers", { periodDays: pickedPeriod });
  const primary = result.cards.find(
    (card) =>
      card.type === "tariff" && card.recommended && card.isAvailableForAddress,
  );
  if (
    (routerUpdate ||
      revision ||
      (primary &&
        result.state.clientRouter &&
        !result.state.clientRouter.skipped)) &&
    hasCoverage &&
    (primary?.type === "tariff" || result.state.selectedTariffId)
  ) {
    const speed = result.state.selectedTariffId
      ? null
      : primary?.type === "tariff"
        ? primary.downloadMbps
        : null;
    await run("check_router_compatibility", {
      hardwareRevision: revision,
      tariffSpeedMbps: speed,
    });
    if ((profile.routerModel || revision) && !result.state.routerCheck?.router && result.state.routerCheck?.status === "unknown") {
      return finish("По этой модели или ревизии не могу подтвердить скорость портов. Какая полная маркировка указана в строках Model и Ver. на наклейке? Можно прислать её фото для чтения в браузере.");
    }
  }
  const advice =
    !commit && !billing.target
      ? adviceForHomeNetwork(text, result.state)
      : null;
  if (advice) return finish(advice);
  if (wantsKeep) {
    const kept = await keepRouter();
    return finish(
      wantOffers ? offerReply(result.cards, result.state) + " " + kept : kept,
    );
  }
  if (wantOffers) {
    let reply = offerReply(result.cards, result.state);
    if (
      result.state.needs.wantsPromo &&
      resolution?.promoEligibility === "demo_ineligible"
    )
      reply += " По этому адресу акция не действует.";
    return finish(reply);
  }
  if (addr || profileChanged) {
    const lead =
      addr && hasCoverage ? "По этому адресу есть подключение. " : "";
    return finish(lead + profileQuestion(needs));
  }
  if (result.cards.length)
    return finish(buildGroundedFallbackReply(result.state, result.cards));
  if (/привет|здравств|добрый (день|вечер)|^начнем|^поехали/.test(text))
    return finish(
      "Здравствуйте! Подскажу, какой интернет доступен у вас дома. В каком городе, на какой улице и в каком доме нужно подключение?",
    );
  const exactTopics = topicSignals(text);
  const signals = exactTopics.length ? exactTopics : relatedTopics(text);
  if (signals.length) {
    const hints = intentHints(text);
    let topic = signals.length === 1 ? signals[0] : localTopic(text, signals, hints);
    if (allowModel && signals.length > 1 && (params.llmCaller || env.AI || env.LLM_API_KEY)) {
      try {
        if (!params.llmCaller && !(await reserveModelCall(env.DB))) {
          result.modelDecision = { outcome: "quota", provider: "local", model: "" };
          throw new Error("quota");
        }
        const choice = await (params.llmCaller ?? generateLlmTurn)(
          env,
          [
            { role: "system", content: CLASSIFIER_PROMPT },
            {
              role: "user",
              content: JSON.stringify({
                stage: result.state.stage,
                topics: signals,
                hints,
              }),
            },
          ],
          [],
        );
        const valid = signals.find((label) => label === choice.content.trim());
        result.modelDecision = {
          outcome: valid && !choice.toolCalls.length ? "accepted" : "invalid",
          // These values come from the adapter configuration, never from model-generated text.
          provider: choice.provider, model: choice.model,
        };
        if (!valid || choice.toolCalls.length) throw new Error("invalid topic");
        topic = valid;
      } catch {
        result.modelDecision ??= { outcome: "unavailable", provider: "local", model: "" };
        result.degraded = true;
        result.analyticsEvents.push({
          eventType: "assistant_local_fallback",
          stage: result.state.stage,
        });
      }
    }
    const last = result.state.catalogDiscussion;
    result.state = { ...result.state, catalogDiscussion: last?.estimate ? {
      kind: "tariffs", features: [], shownIds: [], territoryIds: last.territoryIds, estimate: last.estimate,
    } : undefined };
    const answer = await faqAnswer(env, topic, text, result.state);
    result.sources = answer.sources;
    return finish(answer.reply);
  }
  result.state = { ...result.state, awaitingRephrase: true };
  return finish(clarifyUnrecognizedTurn(result.state, !!params.state.awaitingRephrase));
}
