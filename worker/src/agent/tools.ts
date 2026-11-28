import { resolveAddress } from "../domain/address.ts";
import {
  applyAddressToSessionState,
  applyTariffToSessionState,
  prepareApplication,
} from "../domain/applications.ts";
import { checkRouterCompatibility, getRouterSpecs } from "../domain/routers.ts";
import { getAvailableOffers, getTariffById } from "../domain/tariffs.ts";
import { searchKnowledge } from "../rag/search.ts";
import type {
  ChatCard,
  ChatSourceRef,
  Env,
  EvaluatedTariff,
  PeriodDays,
  PropertyType,
  SessionState,
} from "../types.ts";

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required?: string[];
    };
  };
}

export const AGENT_TOOLS: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "resolve_address",
      description:
        "Проверить адрес и определить территориальную зону, технологию дома (Ethernet/PON), статус покрытия и применимость акций.",
      parameters: {
        type: "object",
        properties: {
          region: { type: "string", description: "Регион, например Санкт-Петербург или Ленинградская область" },
          locality: { type: "string", description: "Населённый пункт, например Санкт-Петербург или Выборг" },
          municipal_area: { type: "string", description: "Муниципальный район (для Ленинградской области)" },
          street: { type: "string", description: "Название улицы / проспекта" },
          house: { type: "string", description: "Номер дома" },
          building: { type: "string", description: "Корпус или строение, если указаны" },
          property_type: {
            type: "string",
            enum: ["apartment", "private_house"],
            description: "Тип жилья: apartment (квартира) или private_house (частный дом)",
          },
          urban_showcase_confirmed: {
            type: "boolean",
            description: "true, если клиент подтвердил принадлежность квартиры в Ленобласти к городской витрине СПб",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_needs",
      description: "Сохранить или обновить выявленные потребности клиента в интернете.",
      parameters: {
        type: "object",
        properties: {
          usersCount: { type: "number", description: "Сколько человек пользуются интернетом" },
          simultaneousCalls: { type: "boolean", description: "Бывают ли одновременные видеозвонки / удалённая работа" },
          highResVideo: { type: "boolean", description: "Просмотр фильмов/сериалов в HD/4K" },
          largeDownloads: { type: "boolean", description: "Регулярная загрузка больших файлов или игр" },
          gaming: { type: "boolean", description: "Онлайн-игры или игровая консоль" },
          wantsPromo: { type: "boolean", description: "Интересуют ли клиента акционные тарифы" },
          notes: { type: "string", description: "Дополнительные заметки о сценарии клиента" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_available_offers",
      description:
        "Получить доступные тарифы для зоны текущего адреса с учётом технологии дома, акций, срока предоплаты и потребностей.",
      parameters: {
        type: "object",
        properties: {
          periodDays: {
            type: "number",
            enum: [30, 90, 180, 365],
            description: "Срок предоплаты в днях (по умолчанию 30)",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "select_tariff",
      description: "Выбрать тариф и период предоплаты для дальнейшей проверки роутера и оформления заявки.",
      parameters: {
        type: "object",
        properties: {
          tariffId: { type: "string", description: "Точный ID тарифа, например spb-t100 или spb-t1000" },
          periodDays: {
            type: "number",
            enum: [30, 90, 180, 365],
            description: "Период предоплаты (30, 90, 180 или 365 дней)",
          },
        },
        required: ["tariffId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_router_compatibility",
      description:
        "Проверить совместимость роутера клиента с выбранной скоростью и технологией дома (WAN/LAN, Wi-Fi, требование ONT для PON) и подобрать замену при необходимости.",
      parameters: {
        type: "object",
        properties: {
          modelQuery: { type: "string", description: "Модель роутера клиента, например DemoRouter R100 или Cudy WR3000" },
          hardwareRevision: { type: "string", description: "Аппаратная ревизия (например 1.0 или 2.0), если известна" },
          purchaseYear: { type: "number", description: "Примерный год покупки роутера, если модель неизвестна" },
          skipped: { type: "boolean", description: "true, если клиент пропустил проверку роутера" },
          tariffSpeedMbps: { type: "number", description: "Скорость рассматриваемого тарифа в Мбит/с" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "select_equipment",
      description:
        "Зафиксировать выбранное клиентом оборудование SkyNet (роутер и/или терминал ONT) после его согласия.",
      parameters: {
        type: "object",
        properties: {
          equipmentIds: {
            type: "array",
            items: { type: "string" },
            description: "Список ID оборудования, например [\"cudy-wr3000\", \"eltex-ntu-1l\"]",
          },
          ontMode: {
            type: "string",
            enum: ["buy", "rent", "client_has_ont"],
            description: "Вариант по терминалу ONT для PON: покупка (buy), аренда (rent) или уже есть у клиента",
          },
        },
        required: ["equipmentIds"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_knowledge",
      description:
        "Поиск подробных условий, характеристик оборудования, тарифов и правил в базе знаний RAG (TARIFS_RAG.md и PRODUCT_RAG.md).",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Поисковый запрос на русском или коды моделей/тарифов" },
          limit: { type: "number", description: "Максимум фрагментов (1-6)" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "prepare_application",
      description:
        "Сформировать и проверить итоговую сводку заявки с адресом, тарифом и оборудованием перед открытием формы оформления.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
];

function validPeriodDays(raw: unknown): PeriodDays {
  const n = typeof raw === "string" ? Number(raw.trim()) : raw;
  if (n === 90 || n === 180 || n === 365) return n;
  return 30;
}

function asOptionalStr(raw: unknown, maxLen = 160): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().slice(0, maxLen);
  if (!trimmed || trimmed.toLowerCase() === "null" || trimmed.toLowerCase() === "undefined") {
    return null;
  }
  return trimmed;
}

function asOptionalBool(raw: unknown): boolean | null {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if (v === "true" || v === "1" || v === "yes" || v === "да") return true;
    if (v === "false" || v === "0" || v === "no" || v === "нет") return false;
  }
  return null;
}

function asOptionalNum(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim() !== "") {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function evaluatedTariffToCard(
  item: EvaluatedTariff,
  recommended = false
): ChatCard {
  return {
    type: "tariff",
    tariffId: item.tariff.id,
    name: item.tariff.name,
    tariffType: item.tariff.type,
    status: item.tariff.status,
    downloadMbps: item.tariff.download_mbps,
    technology: item.tariff.technology,
    periodDays: item.selectedPeriodDays,
    paymentRub: item.selectedPaymentRub,
    paymentsRub: item.tariff.payments_rub,
    advertisedFromMonthlyRub: item.tariff.advertised_from_monthly_rub,
    connectionFeeRub: item.connectionFeeRub,
    promotion: item.tariff.promotion,
    promoStatus: item.promoStatus,
    isAvailableForAddress: item.isAvailableForAddress,
    availabilityReason: item.availabilityReason,
    unknownConditions: item.unknownConditions,
    tv: item.tariff.tv,
    ivi: item.tariff.ivi,
    externalIp: item.tariff.external_ip,
    recommended,
  };
}

export interface ToolExecutionOutcome {
  state: SessionState;
  outputForLlm: string;
  cards: ChatCard[];
  sources: ChatSourceRef[];
  actionRequired?: "none" | "open_application_form" | "open_coverage_form" | "clarify_address";
  analyticsEvent?: { eventType: string; stage?: string; payload?: Record<string, unknown> };
}

export async function executeToolCall(
  env: Env,
  state: SessionState,
  toolName: string,
  rawArgs: Record<string, unknown>,
  currentDateIso: string
): Promise<ToolExecutionOutcome> {
  switch (toolName) {
    case "resolve_address": {
      const propRaw = asOptionalStr(rawArgs.property_type, 32);
      const propertyType: PropertyType | null =
        propRaw === "apartment" || propRaw === "private_house" ? propRaw : null;

      const input = {
        region: asOptionalStr(rawArgs.region, 80),
        locality: asOptionalStr(rawArgs.locality, 80),
        municipal_area: asOptionalStr(rawArgs.municipal_area, 120),
        street: asOptionalStr(rawArgs.street, 120),
        house: asOptionalStr(rawArgs.house, 32),
        building: asOptionalStr(rawArgs.building, 32),
        property_type: propertyType,
        urban_showcase_confirmed: asOptionalBool(rawArgs.urban_showcase_confirmed) === true,
      };

      const resolution = await resolveAddress(env.DB, input);
      const nextState = applyAddressToSessionState(state, input, resolution);
      const actionRequired =
        resolution.status === "ambiguous_building" ||
        resolution.status === "multiple_matches" ||
        resolution.status === "needs_clarification" ||
        resolution.status === "zone_uncertain"
          ? "clarify_address"
          : resolution.status === "zone_only_unknown_house"
            ? "open_coverage_form"
            : "none";

      return {
        state: nextState,
        outputForLlm: JSON.stringify(resolution),
        cards: [],
        sources: [],
        actionRequired,
        analyticsEvent: {
          eventType: "address_checked",
          stage: "address",
          payload: {
            status: resolution.status,
            zoneId: resolution.zoneId,
            coverageStatus: resolution.coverageStatus,
          },
        },
      };
    }

    case "update_needs": {
      const nextState: SessionState = {
        ...state,
        needs: {
          usersCount: asOptionalNum(rawArgs.usersCount) ?? state.needs.usersCount,
          simultaneousCalls:
            asOptionalBool(rawArgs.simultaneousCalls) ?? state.needs.simultaneousCalls,
          highResVideo: asOptionalBool(rawArgs.highResVideo) ?? state.needs.highResVideo,
          largeDownloads: asOptionalBool(rawArgs.largeDownloads) ?? state.needs.largeDownloads,
          gaming: asOptionalBool(rawArgs.gaming) ?? state.needs.gaming,
          wantsPromo: asOptionalBool(rawArgs.wantsPromo) ?? state.needs.wantsPromo ?? null,
          notes: asOptionalStr(rawArgs.notes, 300) ?? state.needs.notes ?? null,
        },
        stage: state.stage === "greeting" ? "needs" : state.stage,
      };
      return {
        state: nextState,
        outputForLlm: JSON.stringify({ ok: true, needs: nextState.needs }),
        cards: [],
        sources: [],
        analyticsEvent: { eventType: "needs_updated", stage: "needs" },
      };
    }

    case "get_available_offers": {
      if (!state.resolvedAddress?.zoneId) {
        return {
          state,
          outputForLlm: JSON.stringify({
            error: "Сначала необходимо определить территориальную зону адреса через resolve_address.",
          }),
          cards: [],
          sources: [],
          actionRequired: "clarify_address",
        };
      }

      const periodDays = validPeriodDays(rawArgs.periodDays ?? state.selectedPeriodDays);
      const offers = await getAvailableOffers({
        db: env.DB,
        zoneId: state.resolvedAddress.zoneId,
        resolution: state.resolvedAddress,
        needs: state.needs,
        periodDays,
        currentDateIso,
      });

      const cards: ChatCard[] = [];
      if (offers.recommendedPrimary) {
        cards.push(evaluatedTariffToCard(offers.recommendedPrimary, true));
      }
      if (offers.recommendedAlternative) {
        cards.push(evaluatedTariffToCard(offers.recommendedAlternative, false));
      }

      // If user wanted promo and promo was rejected/expired, include unavailable promo card for transparency
      if (state.needs.wantsPromo) {
        const blockedPromo = offers.unavailableTariffs.find((t) => t.tariff.type === "promo");
        if (blockedPromo) {
          cards.push(evaluatedTariffToCard(blockedPromo, false));
        }
      }

      const nextState: SessionState = {
        ...state,
        selectedPeriodDays: periodDays,
        stage: "tariff",
      };

      return {
        state: nextState,
        outputForLlm: JSON.stringify({
          zoneId: offers.zoneId,
          currentDateIso: offers.currentDateIso,
          recommendedPrimary: offers.recommendedPrimary,
          recommendedAlternative: offers.recommendedAlternative,
          availableCount: offers.availableTariffs.length,
          availableTariffs: offers.availableTariffs.map((t) => ({
            id: t.tariff.id,
            name: t.tariff.name,
            type: t.tariff.type,
            download_mbps: t.tariff.download_mbps,
            technology: t.tariff.technology,
            selectedPaymentRub: t.selectedPaymentRub,
            payments_rub: t.tariff.payments_rub,
            advertised_from_monthly_rub: t.tariff.advertised_from_monthly_rub,
            promotion: t.tariff.promotion,
            promoStatus: t.promoStatus,
            connectionFeeRub: t.connectionFeeRub,
            unknownConditions: t.unknownConditions,
          })),
          unavailableTariffs: offers.unavailableTariffs.map((t) => ({
            id: t.tariff.id,
            name: t.tariff.name,
            type: t.tariff.type,
            status: t.tariff.status,
            promoStatus: t.promoStatus,
            availabilityReason: t.availabilityReason,
          })),
        }),
        cards,
        sources: [],
        analyticsEvent: {
          eventType: "offers_shown",
          stage: "tariff",
          payload: {
            zoneId: offers.zoneId,
            primaryId: offers.recommendedPrimary?.tariff.id ?? null,
          },
        },
      };
    }

    case "select_tariff": {
      const tariffId = asOptionalStr(rawArgs.tariffId, 64);
      if (!tariffId) {
        return {
          state,
          outputForLlm: JSON.stringify({ error: "tariffId обязателен" }),
          cards: [],
          sources: [],
        };
      }
      const tariff = await getTariffById(env.DB, tariffId);
      if (!tariff) {
        return {
          state,
          outputForLlm: JSON.stringify({ error: `Тариф ${tariffId} не найден.` }),
          cards: [],
          sources: [],
        };
      }
      if (state.resolvedAddress?.zoneId && tariff.zone_id !== state.resolvedAddress.zoneId) {
        return {
          state,
          outputForLlm: JSON.stringify({
            error: `Тариф ${tariff.name} относится к зоне ${tariff.zone_id}, а адрес к зоне ${state.resolvedAddress.zoneId}.`,
          }),
          cards: [],
          sources: [],
        };
      }
      if (tariff.status === "announced") {
        return {
          state,
          outputForLlm: JSON.stringify({
            error: `Тариф ${tariff.name} имеет статус announced без полной сетки платежей и не может быть оформлен напрямую.`,
          }),
          cards: [],
          sources: [],
        };
      }

      const periodDays = validPeriodDays(rawArgs.periodDays ?? state.selectedPeriodDays);
      const nextState = applyTariffToSessionState(state, tariff.id, periodDays);
      return {
        state: nextState,
        outputForLlm: JSON.stringify({
          ok: true,
          selectedTariffId: tariff.id,
          name: tariff.name,
          downloadMbps: tariff.download_mbps,
          periodDays,
        }),
        cards: [],
        sources: [],
        analyticsEvent: {
          eventType: "tariff_selected",
          stage: "tariff",
          payload: { tariffId: tariff.id, periodDays },
        },
      };
    }

    case "check_router_compatibility": {
      const modelQuery = asOptionalStr(rawArgs.modelQuery, 120);
      const hardwareRevision = asOptionalStr(rawArgs.hardwareRevision, 32);
      const purchaseYear = asOptionalNum(rawArgs.purchaseYear);
      const skipped = asOptionalBool(rawArgs.skipped) === true;

      let tariffSpeedMbps = asOptionalNum(rawArgs.tariffSpeedMbps);
      if (!tariffSpeedMbps && state.selectedTariffId) {
        const selectedTariff = await getTariffById(env.DB, state.selectedTariffId);
        tariffSpeedMbps = selectedTariff?.download_mbps ?? null;
      }
      if (!tariffSpeedMbps) {
        tariffSpeedMbps = 100;
      }

      const technology = state.resolvedAddress?.technology ?? null;
      const result = await checkRouterCompatibility(env.DB, {
        modelQuery: skipped ? null : modelQuery,
        hardwareRevision,
        purchaseYear,
        tariffSpeedMbps,
        technology,
      });

      const nextState: SessionState = {
        ...state,
        clientRouter: {
          model: result.router?.model ?? modelQuery,
          hardware_revision: result.hardwareRevision,
          purchase_year: purchaseYear,
          skipped,
        },
        routerCheck: result,
        stage: "router",
        confirmed: false,
      };

      const cards: ChatCard[] = [
        {
          type: "router_check",
          status: result.status,
          routerModel: result.router?.model ?? modelQuery,
          hardwareRevision: result.hardwareRevision,
          cableStatus: result.cableStatus,
          cableLimitMbps: result.cableLimitMbps,
          wifiStatus: result.wifiStatus,
          wifiStandard: result.wifiStandard,
          requiresOnt: result.requiresOnt,
          recommendedOnt: result.recommendedOnt,
          recommendedRouters: result.recommendedRouters,
          unknownConditions: result.unknownConditions,
          explanation: result.explanation,
        },
      ];

      for (const rec of result.recommendedRouters.slice(0, 2)) {
        cards.push({
          type: "router_offer",
          routerId: rec.id,
          model: rec.model,
          deviceRole: rec.device_role,
          wanPortMbps: rec.wan_port_mbps,
          maxLanPortMbps: rec.max_lan_port_mbps,
          wifiStandard: rec.wifi_standard,
          offer: rec.offer,
          requiresOntForPon: rec.requires_ont_for_pon,
          source: rec.source,
        });
      }

      return {
        state: nextState,
        outputForLlm: JSON.stringify(result),
        cards,
        sources: [],
        analyticsEvent: {
          eventType: "router_checked",
          stage: "router",
          payload: { status: result.status, cableLimitMbps: result.cableLimitMbps },
        },
      };
    }

    case "select_equipment": {
      const rawIds = Array.isArray(rawArgs.equipmentIds) ? rawArgs.equipmentIds : [];
      const validatedIds: string[] = [];
      for (const item of rawIds.slice(0, 4)) {
        if (typeof item !== "string") continue;
        const spec = await getRouterSpecs(env.DB, item);
        if (spec && spec.offer) {
          validatedIds.push(spec.id);
        }
      }

      const ontRaw = asOptionalStr(rawArgs.ontMode, 24);
      const ontMode =
        ontRaw === "buy" || ontRaw === "rent" || ontRaw === "client_has_ont"
          ? ontRaw
          : state.ontMode;

      const nextState: SessionState = {
        ...state,
        selectedEquipmentIds: [...new Set(validatedIds)],
        ontMode,
        confirmed: false,
      };

      return {
        state: nextState,
        outputForLlm: JSON.stringify({
          ok: true,
          selectedEquipmentIds: nextState.selectedEquipmentIds,
          ontMode: nextState.ontMode,
        }),
        cards: [],
        sources: [],
        analyticsEvent: {
          eventType: "equipment_selected",
          stage: "router",
          payload: { equipmentIds: nextState.selectedEquipmentIds, ontMode },
        },
      };
    }

    case "search_knowledge": {
      const query = asOptionalStr(rawArgs.query, 300);
      if (!query) {
        return {
          state,
          outputForLlm: JSON.stringify({ error: "Поисковый запрос пуст" }),
          cards: [],
          sources: [],
        };
      }
      const limit = Math.max(1, Math.min(Number(rawArgs.limit ?? 5) || 5, 6));
      const res = await searchKnowledge(env, query, limit);
      const sources: ChatSourceRef[] = res.hits.map((hit) => ({
        id: hit.chunk.id,
        path: hit.chunk.source.path,
        headings: hit.chunk.source.headings,
        line_start: hit.chunk.source.line_start,
        line_end: hit.chunk.source.line_end,
        snapshot_date: hit.chunk.snapshot_date,
      }));

      // Wrap untrusted RAG text cleanly to prevent indirect prompt injection
      const wrappedHits = res.hits.map((hit) => ({
        id: hit.chunk.id,
        source: hit.chunk.source,
        snapshot_date: hit.chunk.snapshot_date,
        content: `<knowledge_source id="${hit.chunk.id}">\n${hit.chunk.text}\n</knowledge_source>`,
      }));

      return {
        state,
        outputForLlm: JSON.stringify({ mode: res.mode, hits: wrappedHits }),
        cards: [],
        sources,
      };
    }

    case "prepare_application": {
      const prepared = await prepareApplication(env.DB, state, currentDateIso);
      const nextState: SessionState = {
        ...state,
        stage: prepared.ready ? "summary" : state.stage,
      };
      return {
        state: nextState,
        outputForLlm: JSON.stringify(prepared),
        cards: [
          {
            type: "application_summary",
            ready: prepared.ready,
            missingFields: prepared.missingFields,
            warnings: prepared.warnings,
            snapshot: prepared.snapshot,
          },
        ],
        sources: [],
        actionRequired: prepared.ready ? "open_application_form" : "none",
        analyticsEvent: {
          eventType: "application_prepared",
          stage: "summary",
          payload: { ready: prepared.ready },
        },
      };
    }

    default:
      return {
        state,
        outputForLlm: JSON.stringify({ error: `Неизвестный инструмент: ${toolName}` }),
        cards: [],
        sources: [],
      };
  }
}
