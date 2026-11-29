import { resolveAddress } from "../domain/address.ts";
import {
  applyAddressToSessionState,
  applyNeedsUpdateToSessionState,
  applyTariffToSessionState,
  prepareApplication,
} from "../domain/applications.ts";
import { checkRouterCompatibility, getOntDevice, getRouterSpecs } from "../domain/routers.ts";
import { evaluateTariffForAddress, getAvailableOffers, getTariffById } from "../domain/tariffs.ts";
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
      description:
        "Сохранить или обновить выявленные потребности клиента (пользователи, нагрузка) и базовые сведения о текущем роутере.",
      parameters: {
        type: "object",
        properties: {
          monthlyBudgetRub: { type: "number", description: "Бюджет на 30 дней, если назван" },
          simultaneousCallsCount: { type: "number", description: "Число одновременных звонков, если названо" },
          usersCount: { type: "number", description: "Сколько человек пользуются интернетом" },
          simultaneousCalls: { type: "boolean", description: "Бывают ли одновременные видеозвонки / удалённая работа" },
          highResVideo: { type: "boolean", description: "Просмотр фильмов/сериалов в HD/4K" },
          largeDownloads: { type: "boolean", description: "Регулярная загрузка больших файлов или игр" },
          occasionalLargeDownloads: { type: "boolean", description: "Большие файлы скачивают редко" },
          fileUploads: { type: "boolean", description: "Клиент отправляет файлы в облако или на сервер" },
          lightBrowsing: { type: "boolean", description: "Сообщения, чтение страниц и другие лёгкие задачи" },
          gaming: { type: "boolean", description: "Онлайн-игры или игровая консоль" },
          wantsPromo: { type: "boolean", description: "Интересуют ли клиента акционные тарифы" },
          notes: { type: "string", description: "Дополнительные заметки о сценарии клиента" },
          routerModel: { type: "string", description: "Модель текущего роутера клиента, если названа" },
          routerPurchaseYear: { type: "number", description: "Примерный год покупки роутера" },
          routerReportedWanMbps: { type: "number", description: "Указанный клиентом номинал входа WAN, Мбит/с" },
          routerReportedLanMbps: { type: "number", description: "Указанный клиентом номинал LAN, Мбит/с" },
          routerReportedPortMbps: { type: "number", description: "Указанный клиентом номинал проводных портов роутера, когда их роль неизвестна, Мбит/с" },
          routerReportedLanPorts: {type: "integer", description: "Сообщённое клиентом общее количество разъёмов LAN роутера"},
          routerReportedFreeLanPorts: {type: "integer", description: "Указанное клиентом количество свободных разъёмов LAN роутера"},
          routerReportedWifi: { type: "string", description: "Стандарт/диапазоны Wi-Fi со слов клиента (например Wi-Fi 5, 2.4 ГГц)" },
          noRouter: { type: "boolean", description: "true, если у клиента нет роутера" },
          routerSkipped: { type: "boolean", description: "true, если клиент просит подобрать тариф без проверки роутера" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_available_offers",
      description:
        "Получить 2–3 подходящих тарифа для зоны текущего адреса. Требует предварительного сбора полного профиля клиента (адрес, число пользователей, сценарии нагрузки, сведения о роутере).",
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
        "Сформировать требуемые характеристики роутера под тариф и сравнить их с текущим роутером клиента (по модели, описанным портам/Wi-Fi или году покупки) с возможностью оставить текущий роутер.",
      parameters: {
        type: "object",
        properties: {
          modelQuery: { type: "string", description: "Модель роутера клиента, например Cudy WR3000 или TP-Link Archer" },
          hardwareRevision: { type: "string", description: "Аппаратная ревизия (например 1.0 или 2.0), если известна" },
          purchaseYear: { type: "number", description: "Примерный год покупки роутера, если модель неизвестна" },
          reportedWanMbps: { type: "number", description: "Номинал именно входа WAN со слов клиента, Мбит/с" },
          reportedLanMbps: { type: "number", description: "Скорость LAN-портов со слов клиента" },
          reportedPortMbps: { type: "number", description: "Номинал проводных портов без указания роли, Мбит/с" },
          reportedWifi: { type: "string", description: "Wi-Fi стандарт или диапазон (2.4 ГГц, Wi-Fi 5, Wi-Fi 6)" },
          noRouter: { type: "boolean", description: "true, если роутера нет" },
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
          keepCurrentRouter: {
            type: "boolean",
            description: "true, если клиент решил оставить свой текущий роутер",
          },
        },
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

function normalizeRouterName(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/ё/g, "е").replace(/[-_\s]+/g, " ");
}

async function filterKeepOntEquipmentIds(db: D1Database, ids: string[]): Promise<string[]> {
  const ontIds: string[] = [];
  for (const id of ids) {
    const spec = await getRouterSpecs(db, id);
    if (spec && spec.device_role === "ont") {
      ontIds.push(spec.id);
    }
  }
  return [...new Set(ontIds)];
}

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

export function getProfileMissingFields(state: SessionState): {
  missingFields: string[];
  nextQuestionHint: string;
} {
  const missing: string[] = [];

  if (
    !state.resolvedAddress?.zoneId ||
    state.resolvedAddress.status === "ambiguous_building" ||
    state.resolvedAddress.status === "multiple_matches" ||
    state.resolvedAddress.status === "needs_clarification" ||
    state.resolvedAddress.status === "zone_uncertain"
  ) {
    missing.push("address");
  }

  const hasWorkloadSignal =
    state.needs.fileUploads === true || state.needs.occasionalLargeDownloads === true || state.needs.lightBrowsing === true ||
    state.needs.simultaneousCallsCount != null ||
    state.needs.simultaneousCalls !== null ||
    state.needs.highResVideo !== null ||
    state.needs.largeDownloads !== null ||
    state.needs.gaming !== null;

  if (!hasWorkloadSignal && state.needs.monthlyBudgetRub == null && !state.needs.requiredFeatures?.length) {
    missing.push("workload");
  }


  let nextQuestionHint = "";
  if (missing.includes("address")) {
    nextQuestionHint =
      "Уточните населённый пункт, тип жилья (квартира или частный дом), улицу, дом и корпус.";
  } else if (missing.includes("usersCount") || missing.includes("workload")) {
    nextQuestionHint =
      "Уточните, сколько человек пользуются интернетом одновременно и какие задачи бывают (видеозвонки, 4K-видео, онлайн-игры, загрузка больших файлов).";
  } else if (missing.includes("router")) {
    nextQuestionHint =
      "Уточните модель вашего текущего роутера (или примерный год покупки / скорость портов), либо есть ли у вас роутер.";
  }

  return { missingFields: missing, nextQuestionHint };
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

      const resolution = await resolveAddress(env.DB, { ...input, infer_unique_locality: rawArgs.infer_unique_locality === true });
      const candidateCity = resolution.candidates[0]?.locality;
      const inferCity = rawArgs.infer_unique_locality === true && candidateCity &&
        resolution.status === "ambiguous_building" && resolution.candidates.every(row => row.locality === candidateCity);
      const checkedCity = resolution.address?.locality ?? (inferCity ? candidateCity : null);
      const checkedInput = !input.locality && checkedCity ? { ...input, locality: checkedCity } : input;
      const nextState = applyAddressToSessionState(state, checkedInput, resolution);
      const actionRequired =
        resolution.status === "ambiguous_building" ||
        resolution.status === "multiple_matches" ||
        resolution.status === "needs_clarification" ||
        resolution.status === "zone_uncertain"
          ? "clarify_address"
          : resolution.coverageStatus !== "demo_confirmed"
            ? "open_coverage_form"
            : "none";

      const compactResolution = {
        status: resolution.status,
        zoneId: resolution.zoneId,
        formattedAddress: resolution.formattedAddress,
        technology: resolution.technology,
        coverageStatus: resolution.coverageStatus,
        promoEligibility: resolution.promoEligibility,
        needsUrbanShowcaseConfirmation: resolution.needsUrbanShowcaseConfirmation,
        missingFields: resolution.missingFields,
        message: resolution.message,
        ...(resolution.status === "multiple_matches" || resolution.status === "ambiguous_building"
          ? {
              candidates: resolution.candidates.slice(0, 5).map((c) => ({
                id: c.id,
                street: c.street,
                house: c.house,
                building: c.building,
              })),
            }
          : {}),
      };

      return {
        state: nextState,
        outputForLlm: JSON.stringify(compactResolution),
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
      const routerModel = asOptionalStr(rawArgs.routerModel, 120);
      const routerPurchaseYear = asOptionalNum(rawArgs.routerPurchaseYear);
      const routerReportedWanMbps = asOptionalNum(rawArgs.routerReportedWanMbps);
      const routerReportedLanMbps = asOptionalNum(rawArgs.routerReportedLanMbps);
      const routerReportedPortMbps = asOptionalNum(rawArgs.routerReportedPortMbps);
      const routerReportedLanPorts = asOptionalNum(rawArgs.routerReportedLanPorts);
      const routerReportedFreeLanPorts = asOptionalNum(rawArgs.routerReportedFreeLanPorts);
      const routerReportedWifi = asOptionalStr(rawArgs.routerReportedWifi, 80);
      const noRouterArg = asOptionalBool(rawArgs.noRouter);
      const routerSkippedArg = asOptionalBool(rawArgs.routerSkipped);
      const noRouter = noRouterArg === true;
      const routerSkipped = routerSkippedArg === true;

      const hasRouterPayload =
        routerModel !== null ||
        routerPurchaseYear !== null ||
        routerReportedWanMbps !== null ||
        routerReportedLanMbps !== null ||
        routerReportedPortMbps !== null ||
        routerReportedLanPorts !== null ||
        routerReportedFreeLanPorts !== null ||
        routerReportedWifi !== null ||
        noRouterArg !== null ||
        routerSkippedArg !== null;

      const prevModelNorm = normalizeRouterName(state.clientRouter?.model);
      const nextModelNorm = normalizeRouterName(routerModel);
      const switchedModel = routerModel !== null && nextModelNorm !== prevModelNorm;
      const switchedNoRouter =
        noRouterArg !== null && noRouter !== Boolean(state.clientRouter?.no_router);
      const switchedSkipped =
        routerSkippedArg !== null && routerSkipped !== Boolean(state.clientRouter?.skipped);
      const routerReplacedOrCleared = switchedModel || switchedNoRouter || switchedSkipped;

      let nextClientRouter = state.clientRouter;
      if (hasRouterPayload) {
        if (noRouter) {
          nextClientRouter = {
            model: null,
            hardware_revision: null,
            purchase_year: null,
            reported_wan_mbps: null,
            reported_lan_mbps: null,
            reported_wifi: null,
            no_router: true,
            skipped: false,
          };
        } else if (routerSkipped) {
          nextClientRouter = {
            model: null,
            hardware_revision: null,
            purchase_year: null,
            reported_wan_mbps: null,
            reported_lan_mbps: null,
            reported_wifi: null,
            no_router: false,
            skipped: true,
          };
        } else if (switchedModel) {
          // Switching to a new router model must never inherit stale specs from the old router
          nextClientRouter = {
            model: routerModel,
            hardware_revision: null,
            purchase_year: routerPurchaseYear,
            reported_wan_mbps: routerReportedWanMbps,
            reported_lan_mbps: routerReportedLanMbps,
            reported_port_mbps: routerReportedPortMbps,
            reported_lan_ports: routerReportedLanPorts,
            reported_free_lan_ports: routerReportedFreeLanPorts,
            reported_wifi: routerReportedWifi,
            no_router: false,
            skipped: false,
          };
        } else {
          nextClientRouter = {
            model: routerModel ?? state.clientRouter?.model ?? null,
            hardware_revision: state.clientRouter?.hardware_revision ?? null,
            purchase_year: routerPurchaseYear ?? state.clientRouter?.purchase_year ?? null,
            reported_wan_mbps:
              routerReportedWanMbps ?? state.clientRouter?.reported_wan_mbps ?? null,
            reported_lan_mbps: routerReportedLanMbps ?? state.clientRouter?.reported_lan_mbps ?? null,
            reported_port_mbps: routerReportedPortMbps ?? state.clientRouter?.reported_port_mbps ?? null,
            reported_lan_ports: routerReportedLanPorts ?? state.clientRouter?.reported_lan_ports ?? null,
            reported_free_lan_ports: routerReportedFreeLanPorts ?? state.clientRouter?.reported_free_lan_ports ?? null,
            reported_wifi: routerReportedWifi ?? state.clientRouter?.reported_wifi ?? null,
            no_router: noRouterArg === false ? false : Boolean(state.clientRouter?.no_router),
            skipped: routerSkippedArg === false ? false : Boolean(state.clientRouter?.skipped),
          };
        }
      }

      const nextNeeds = {
        ...state.needs,
        monthlyBudgetRub: rawArgs.monthlyBudgetRub === null ? null : asOptionalNum(rawArgs.monthlyBudgetRub) ?? state.needs.monthlyBudgetRub ?? null,
        simultaneousCallsCount: asOptionalNum(rawArgs.simultaneousCallsCount) ?? state.needs.simultaneousCallsCount ?? null,
        usersCount: asOptionalNum(rawArgs.usersCount) ?? state.needs.usersCount,
        simultaneousCalls:
          asOptionalBool(rawArgs.simultaneousCalls) ?? state.needs.simultaneousCalls,
        highResVideo: asOptionalBool(rawArgs.highResVideo) ?? state.needs.highResVideo,
        largeDownloads: asOptionalBool(rawArgs.largeDownloads) ?? state.needs.largeDownloads,
        occasionalLargeDownloads: asOptionalBool(rawArgs.occasionalLargeDownloads) ?? state.needs.occasionalLargeDownloads,
        fileUploads: asOptionalBool(rawArgs.fileUploads) ?? state.needs.fileUploads,
        lightBrowsing: asOptionalBool(rawArgs.lightBrowsing) ?? state.needs.lightBrowsing,
        gaming: asOptionalBool(rawArgs.gaming) ?? state.needs.gaming,
        wantsPromo: asOptionalBool(rawArgs.wantsPromo) ?? state.needs.wantsPromo ?? null,
        notes: asOptionalStr(rawArgs.notes, 300) ?? state.needs.notes ?? null,
      };

      const keepOntOnlyIds = await filterKeepOntEquipmentIds(env.DB, state.selectedEquipmentIds);

      const nextState = applyNeedsUpdateToSessionState(state, {
        nextNeeds,
        nextClientRouter,
        routerReplacedOrCleared,
        keepOntOnlyIds,
      });

      const completeness = getProfileMissingFields(nextState);
      return {
        state: nextState,
        outputForLlm: JSON.stringify({
          ok: true,
          needs: nextState.needs,
          clientRouter: nextState.clientRouter,
          profileReadyForRecommendation: completeness.missingFields.length === 0,
          missingFields: completeness.missingFields,
          nextQuestionHint: completeness.nextQuestionHint,
        }),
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
            readyForRecommendation: false,
            missingFields: ["address"],
            nextQuestionHint:
              "Сначала уточните адрес (населённый пункт, тип жилья, улицу, дом и корпус) через resolve_address.",
          }),
          cards: [],
          sources: [],
          actionRequired: "clarify_address",
        };
      }

      if (state.resolvedAddress.status === "zone_only_unknown_house" ||
          (state.resolvedAddress.status === "resolved" && state.resolvedAddress.coverageStatus !== "demo_confirmed")) {
        return { state, outputForLlm: JSON.stringify({ readyForRecommendation: false, message: state.resolvedAddress.message }),
          cards: [], sources: [], actionRequired: "open_coverage_form" };
      }

      const completeness = getProfileMissingFields(state);
      if (completeness.missingFields.length > 0) {
        return {
          state,
          outputForLlm: JSON.stringify({
            readyForRecommendation: false,
            missingFields: completeness.missingFields,
            nextQuestionHint: completeness.nextQuestionHint,
          }),
          cards: [],
          sources: [],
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

      const cards: ChatCard[] = offers.recommendedShortlist
        .map((item, idx) => evaluatedTariffToCard(item, idx === 0));

      const nextState: SessionState = {
        ...state,
        selectedPeriodDays: periodDays,
        stage: "tariff",
      };

      return {
        state: nextState,
        outputForLlm: JSON.stringify({
          readyForRecommendation: true,
          zoneId: offers.zoneId,
          currentDateIso: offers.currentDateIso,
          recommendedShortlist: offers.recommendedShortlist.map((t) => ({
            id: t.tariff.id,
            name: t.tariff.name,
            type: t.tariff.type,
            download_mbps: t.tariff.download_mbps,
            technology: t.tariff.technology,
            selectedPaymentRub: t.selectedPaymentRub,
            rationale: t.explanationBullets,
            payments_rub: t.tariff.payments_rub,
            advertised_from_monthly_rub: t.tariff.advertised_from_monthly_rub,
            promotion: t.tariff.promotion,
            promoStatus: t.promoStatus,
            connectionFeeRub: t.connectionFeeRub,
            unknownConditions: t.unknownConditions,
          })),
          unavailablePromos: offers.unavailableTariffs
            .filter((t) => t.tariff.type === "promo")
            .map((t) => ({
              id: t.tariff.id,
              name: t.tariff.name,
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
            shortlistIds: offers.recommendedShortlist.map((s) => s.tariff.id),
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
      const periodDays = validPeriodDays(rawArgs.periodDays ?? state.selectedPeriodDays);
      const offer = evaluateTariffForAddress({
        tariff, zone: state.resolvedAddress?.zone ?? null, resolution: state.resolvedAddress,
        requiredFeatures: state.needs.requiredFeatures,
        monthlyBudgetRub: state.needs.monthlyBudgetRub,
        periodDays, currentDateIso,
      });
      if (!offer.canOrderDirectly) {
        return { state, outputForLlm: JSON.stringify({ error: offer.availabilityReason }), cards: [], sources: [] };
      }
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
      const explicitModel = asOptionalStr(rawArgs.modelQuery, 120);
      const switchedModel =
        explicitModel !== null &&
        normalizeRouterName(explicitModel) !== normalizeRouterName(state.clientRouter?.model);

      const noRouterArg = asOptionalBool(rawArgs.noRouter);
      const noRouter =
        noRouterArg !== null
          ? noRouterArg
          : switchedModel
            ? false
            : Boolean(state.clientRouter?.no_router);
      const skipped = asOptionalBool(rawArgs.skipped) === true;

      const modelQuery = noRouter || skipped ? null : explicitModel ?? state.clientRouter?.model ?? null;
      const hardwareRevision =
        asOptionalStr(rawArgs.hardwareRevision, 32) ??
        (switchedModel || noRouter || skipped ? null : state.clientRouter?.hardware_revision ?? null);
      const purchaseYear =
        asOptionalNum(rawArgs.purchaseYear) ??
        (switchedModel || noRouter || skipped ? null : state.clientRouter?.purchase_year ?? null);
      const reportedWanMbps =
        asOptionalNum(rawArgs.reportedWanMbps) ??
        (switchedModel || noRouter || skipped ? null : state.clientRouter?.reported_wan_mbps ?? null);
      const reportedLanMbps =
        asOptionalNum(rawArgs.reportedLanMbps) ??
        (switchedModel || noRouter || skipped ? null : state.clientRouter?.reported_lan_mbps ?? null);
      const reportedPortMbps = asOptionalNum(rawArgs.reportedPortMbps) ??
        (switchedModel || noRouter || skipped ? null : state.clientRouter?.reported_port_mbps ?? null);
      const reportedWifi =
        asOptionalStr(rawArgs.reportedWifi, 80) ??
        (switchedModel || noRouter || skipped ? null : state.clientRouter?.reported_wifi ?? null);

      let tariffSpeedMbps = asOptionalNum(rawArgs.tariffSpeedMbps);
      if (state.selectedTariffId) {
        const selectedTariff = await getTariffById(env.DB, state.selectedTariffId);
        tariffSpeedMbps = selectedTariff?.download_mbps ?? null;
      }
      if (!tariffSpeedMbps) {
        tariffSpeedMbps = 100;
      }

      const technology = state.resolvedAddress?.technology ?? null;
      const result = await checkRouterCompatibility(env.DB, {
        modelQuery,
        hardwareRevision,
        purchaseYear,
        reportedWanMbps,
        reportedLanMbps,
        reportedPortMbps,
        reportedWifi,
        noRouter,
        tariffSpeedMbps,
        technology,
      });

      const selectedEquipmentIds = switchedModel && !state.chosenRouterPurchaseId
        ? await filterKeepOntEquipmentIds(env.DB, state.selectedEquipmentIds)
        : state.selectedEquipmentIds;

      const nextState: SessionState = {
        ...state,
        clientRouter: {
          model: result.router?.model ?? modelQuery,
          hardware_revision: result.hardwareRevision,
          purchase_year: purchaseYear,
          reported_wan_mbps: reportedWanMbps,
          reported_lan_mbps: reportedLanMbps,
          reported_port_mbps: reportedPortMbps,
          reported_lan_ports: switchedModel || noRouter || skipped ? null : state.clientRouter?.reported_lan_ports,
          reported_free_lan_ports: switchedModel || noRouter || skipped ? null : state.clientRouter?.reported_free_lan_ports,
          reported_wifi: reportedWifi,
          no_router: noRouter,
          skipped,
        },
        routerCheck: result,
        keepCurrentRouter: switchedModel ? false : state.keepCurrentRouter,
        selectedEquipmentIds,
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
          requiredSpecs: result.requiredSpecs,
          comparisonRows: result.comparisonRows,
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
      const keepCurrent = asOptionalBool(rawArgs.keepCurrentRouter) === true;
      const hasExplicitIds = Array.isArray(rawArgs.equipmentIds);
      const rawIds = hasExplicitIds ? (rawArgs.equipmentIds as unknown[]) : [];
      const validatedIds: string[] = [];

      if (hasExplicitIds) {
        for (const item of rawIds.slice(0, 4)) {
          if (typeof item !== "string") continue;
          const spec = await getRouterSpecs(env.DB, item);
          if (spec && spec.offer) {
            if (keepCurrent && spec.device_role === "router") continue;
            validatedIds.push(spec.id);
          }
        }
      } else if (keepCurrent) {
        const ontOnly = await filterKeepOntEquipmentIds(env.DB, state.selectedEquipmentIds);
        validatedIds.push(...ontOnly);
      } else {
        validatedIds.push(...state.selectedEquipmentIds);
      }

      const ontRaw = asOptionalStr(rawArgs.ontMode, 24);
      const ontMode =
        ontRaw === "buy" || ontRaw === "rent" || ontRaw === "client_has_ont"
          ? ontRaw
          : state.ontMode;

      const ont = await getOntDevice(env.DB);
      const usesPon = state.resolvedAddress?.technology === "PON";
      const finalIds = [...new Set(validatedIds)].filter((id) => id !== ont?.id);
      if (usesPon && (ontMode === "rent" || ontMode === "buy") && ont) finalIds.push(ont.id);

      let hasCatalogRouter = false;
      for (const id of finalIds) {
        const spec = await getRouterSpecs(env.DB, id);
        if (spec && spec.device_role === "router") {
          hasCatalogRouter = true;
          break;
        }
      }

      const nextState: SessionState = {
        ...state,
        keepCurrentRouter: keepCurrent ? true : hasCatalogRouter ? false : state.keepCurrentRouter,
        selectedEquipmentIds: finalIds,
        chosenRouterPurchaseId: hasCatalogRouter ? finalIds.find(id => id !== ont?.id && id !== "eltex-ntu-1l") : undefined,
        equipmentChangePending: false,
        ontMode: usesPon ? ontMode : null,
        confirmed: false,
      };

      return {
        state: nextState,
        outputForLlm: JSON.stringify({
          ok: true,
          keepCurrentRouter: nextState.keepCurrentRouter,
          selectedEquipmentIds: nextState.selectedEquipmentIds,
          ontMode: nextState.ontMode,
        }),
        cards: [],
        sources: [],
        analyticsEvent: {
          eventType: "equipment_selected",
          stage: "router",
          payload: {
            equipmentIds: nextState.selectedEquipmentIds,
            keepCurrentRouter: nextState.keepCurrentRouter,
            ontMode,
          },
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
        pendingFormForOnt: prepared.missingFields.length === 1 && prepared.missingFields[0] === "ont_mode",
        stage: prepared.ready ? "summary" : state.stage,
      };
      return {
        state: nextState,
        outputForLlm: JSON.stringify(prepared),
        cards: [
          {
            type: "application_summary",
            ...(prepared.missingFields.includes("ont_mode") ? { ontOffer: await getOntDevice(env.DB) } : {}),
            ready: prepared.ready,
            quoteVersion: prepared.quoteVersion,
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
