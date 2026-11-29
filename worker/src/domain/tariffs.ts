import type {
  AddressResolutionResult,
  CatalogFeature,
  EvaluatedTariff,
  NeedsProfile,
  OffersResult,
  PeriodDays,
  TariffRecord,
  ZoneRecord,
} from "../types.ts";
import { isPromoExpired, validCatalogDate } from "./date.ts";
import { publishedRubles } from "./money.ts";

interface TariffRow {
  raw_json: string;
}

export const featureNames: Record<CatalogFeature, string> = { tv: "ТВ", ivi: "Иви", external_ip: "внешний IP", static_ip: "статический IP" };

export function tariffIncludesFeature(tariff: TariffRecord, feature: CatalogFeature): boolean {
  // The published catalogue records whether an address is external; it does not establish permanence.
  return feature !== "static_ip" && tariff[feature] === true;
}

export function getPaymentForPeriod(
  tariff: TariffRecord,
  periodDays: PeriodDays
): number | null {
  const key = `days_${periodDays}` as keyof TariffRecord["payments_rub"];
  const val = tariff.payments_rub?.[key];
  return publishedRubles(val);
}

export function fitsMonthlyBudget(tariff: TariffRecord, period: PeriodDays, limit?: number | null): boolean {
  if (limit == null) return true;
  if (tariff.type === "promo") return tariff.promotion != null && tariff.promotion.monthly_price_rub <= limit;
  const charge = getPaymentForPeriod(tariff, period);
  const months = { 30: 1, 90: 3, 180: 6, 365: 12 }[period];
  return charge != null && charge <= limit * months;
}

export function getConnectionFeeRub(
  zone: ZoneRecord | null,
  periodDays: PeriodDays
): number | null {
  if (!zone || zone.connection_fee_rub === null || zone.connection_fee_rub === undefined) {
    return null;
  }
  if (typeof zone.connection_fee_rub === "number") {
    return publishedRubles(zone.connection_fee_rub);
  }
  const key = `days_${periodDays}`;
  const val = zone.connection_fee_rub[key];
  return publishedRubles(val);
}

function collectUnknownConditions(
  tariff: TariffRecord,
  periodDays: PeriodDays,
  resolution: AddressResolutionResult | null
): string[] {
  const unknown: string[] = [];

  if (resolution && resolution.coverageStatus !== "demo_confirmed") {
    unknown.push("Покрытие и технология подключения по адресу требуют проверки.");
  }
  if (tariff.status === "announced") {
    unknown.push("Тариф имеет статус announced: сетка платежей и точные условия не опубликованы.");
  }
  if (tariff.type === "standard" && getPaymentForPeriod(tariff, periodDays) === null) {
    unknown.push(`Платёж за ${periodDays} дней для этого тарифа не опубликован (null).`);
  }
  if (tariff.type === "promo" && tariff.promotion) {
    if (!validCatalogDate(tariff.promotion.connect_by)) unknown.push("Крайнюю дату подключения по акции нужно уточнить.");
    if (publishedRubles(tariff.promotion.monthly_price_rub) === null ||
        publishedRubles(tariff.promotion.activation_topup_rub) === null)
      unknown.push("Точный платёж за активацию и ежемесячную стоимость акции нужно уточнить.");
    const duration = tariff.promotion.duration_months;
    if (typeof duration !== "number" || !Number.isSafeInteger(duration) || duration < 1) {
      unknown.push(duration == null ? "Длительность промопериода не опубликована (null)." : "Длительность промопериода нужно уточнить.");
    }
    if (publishedRubles(tariff.promotion.after_promo_price_rub) === null) {
      unknown.push("Цена и тариф после окончания промопериода не опубликованы (null).");
    }
    if (tariff.promotion.new_subscriber_required === true) {
      unknown.push("Требуется подтверждение статуса нового абонента по адресу.");
    } else if (tariff.promotion.new_subscriber_required !== false) {
      unknown.push("Нужно уточнить, доступна ли акция действующим абонентам.");
    }
    if (tariff.promotion.promo_code_required === true) {
      unknown.push("Для подключения требуется действующий промокод.");
    } else if (tariff.promotion.promo_code_required !== false) {
      unknown.push("Нужно уточнить, требуется ли промокод.");
    }
    if (resolution && resolution.promoEligibility === "unknown") {
      unknown.push("Применимость акции к конкретному дому требует проверки.");
    }
  }
  return unknown;
}

export function evaluateTariffForAddress(params: {
  tariff: TariffRecord;
  requiredFeatures?: CatalogFeature[];
  monthlyBudgetRub?: number | null;
  zone: ZoneRecord | null;
  resolution: AddressResolutionResult | null;
  periodDays: PeriodDays;
  currentDateIso: string;
}): EvaluatedTariff {
  const { tariff, zone, resolution, periodDays, currentDateIso } = params;
  const unknownConditions = collectUnknownConditions(tariff, periodDays, resolution);
  const connectionFeeRub = getConnectionFeeRub(zone, periodDays);
  const selectedPaymentRub =
    tariff.type === "standard" ? getPaymentForPeriod(tariff, periodDays) : publishedRubles(tariff.promotion?.activation_topup_rub);

  let isAvailableForAddress = true;
  let canOrderDirectly = tariff.status === "published";
  let availabilityReason = "Доступен в каталоге вашей зоны.";
  let promoStatus: EvaluatedTariff["promoStatus"] = "not_promo";

  if (tariff.status === "announced") {
    isAvailableForAddress = false;
    canOrderDirectly = false;
    availabilityReason =
      "Тариф анонсирован (announced), но полная сетка платежей и доступность не подтверждены.";
  } else if (
    resolution?.technology &&
    tariff.technology &&
    tariff.technology !== resolution.technology
  ) {
    isAvailableForAddress = false;
    canOrderDirectly = false;
    availabilityReason = `Технология тарифа (${tariff.technology}) не совпадает с технологией дома (${resolution.technology}).`;
  }

  if (tariff.type === "promo") {
    const expired = isPromoExpired(tariff.promotion?.connect_by, currentDateIso);
    if (expired) {
      promoStatus = "expired";
      isAvailableForAddress = false;
      canOrderDirectly = false;
      availabilityReason = `Срок подключения по акции (до ${tariff.promotion?.connect_by}) истёк на дату ${currentDateIso}. Требуется обновление условий.`;
    } else if (resolution?.promoEligibility === "demo_ineligible") {
      promoStatus = "ineligible_address";
      isAvailableForAddress = false;
      canOrderDirectly = false;
      availabilityReason = "По этому адресу акция неприменима по условиям проверки.";
    } else if (isAvailableForAddress) {
      promoStatus =
        resolution?.promoEligibility === "demo_eligible" ? "applicable" : "requires_check";
      availabilityReason =
        promoStatus === "applicable"
          ? "Акция доступна по адресу."
          : "Акция действует в зоне до " +
            (tariff.promotion?.connect_by ?? "указанной даты") +
            ", но применимость к адресу и условия после промо требуют уточнения.";
    }
  }

  if (resolution?.status !== "resolved" || !resolution.address || resolution.coverageStatus !== "demo_confirmed") {
    isAvailableForAddress = false;
    canOrderDirectly = false;
    availabilityReason = resolution?.coverageStatus === "unavailable"
      ? "Этот дом вне зоны покрытия."
      : "Покрытие дома ещё не подтверждено.";
  } else if (tariff.zone_id !== resolution.zoneId || (tariff.technology && !resolution.technology)) {
    isAvailableForAddress = false;
    canOrderDirectly = false;
    availabilityReason = "Тариф не подтверждён для зоны и технологии этого дома.";
  } else if (zone?.property_type === "private_house" &&
      (connectionFeeRub === null || !Number.isFinite(connectionFeeRub) || connectionFeeRub < 0)) {
    isAvailableForAddress = false;
    canOrderDirectly = false;
    availabilityReason = "Нужно уточнить разовую стоимость подключения дома для выбранного срока.";
    unknownConditions.push(availabilityReason);
  } else if (selectedPaymentRub === null || (tariff.type === "promo" && unknownConditions.length > 0)) {
    canOrderDirectly = false;
    if (isAvailableForAddress) availabilityReason = unknownConditions.join(" ") || "Условия оплаты требуют уточнения.";
  }

  const missingFeatures = (params.requiredFeatures ?? []).filter(feature => !tariffIncludesFeature(tariff, feature));
  if (canOrderDirectly && !fitsMonthlyBudget(tariff, periodDays, params.monthlyBudgetRub)) {
    canOrderDirectly = false;
    availabilityReason = "Платёж за тариф превышает ваш бюджет " + params.monthlyBudgetRub + " ₽ в месяц. Можно изменить бюджет или выбрать другой тариф.";
  }
  if (isAvailableForAddress && missingFeatures.length) {
    canOrderDirectly = false;
    availabilityReason = "В составе тарифа не подтверждены нужные услуги: " + missingFeatures.map(f => featureNames[f]).join(", ") + ".";
  }
  const bullets: string[] = [
    `Скорость до ${tariff.download_mbps} Мбит/с${tariff.technology ? ` (${tariff.technology})` : ""}.`,
  ];

  if (tariff.type === "standard") {
    if (selectedPaymentRub !== null) {
      bullets.push(`Оплата за ${periodDays} дн.: ${selectedPaymentRub} ₽.`);
    }
    if (tariff.advertised_from_monthly_rub !== null) {
      bullets.push(`Витринная цена «от»: ${tariff.advertised_from_monthly_rub} ₽/мес. (при годовой предоплате).`);
    }
  } else if (tariff.promotion) {
    bullets.push(
      `Промоцена: ${tariff.promotion.monthly_price_rub} ₽/мес., пополнение для активации: ${tariff.promotion.activation_topup_rub} ₽ (подключить до ${tariff.promotion.connect_by}).`
    );
    bullets.push(...unknownConditions);
  }

  if (connectionFeeRub !== null) {
    bullets.push(`Разовое подключение частного дома: ${connectionFeeRub} ₽ (отдельно от тарифа).`);
  }

  return {
    tariff,
    isAvailableForAddress,
    canOrderDirectly,
    availabilityReason,
    promoStatus,
    selectedPeriodDays: periodDays,
    selectedPaymentRub,
    connectionFeeRub,
    unknownConditions,
    explanationBullets: bullets,
  };
}

// Service tiers are a recommendation policy, not measured bandwidth of a household.
function targetSpeed(needs?: NeedsProfile | null): number {
  const concurrentMedia = Boolean(needs?.simultaneousCalls && needs.highResVideo);
  if (needs?.largeDownloads && concurrentMedia && (needs.usersCount ?? 1) >= 4) return 800;
  if (needs?.largeDownloads || (needs?.simultaneousCallsCount ?? 0) >= 6) return 400;
  if (concurrentMedia && (needs?.usersCount ?? 1) >= 3) return 250;
  return 100;
}

export async function getTariffById(
  db: D1Database,
  tariffId: string
): Promise<TariffRecord | null> {
  const row = await db
    .prepare("SELECT raw_json FROM tariffs WHERE id = ?")
    .bind(tariffId)
    .first<TariffRow>();
  return row ? (JSON.parse(row.raw_json) as TariffRecord) : null;
}

export async function getAvailableOffers(params: {
  db: D1Database;
  zoneId: string;
  resolution: AddressResolutionResult | null;
  needs?: NeedsProfile | null;
  periodDays?: PeriodDays;
  currentDateIso: string;
}): Promise<OffersResult> {
  const { db, zoneId, resolution, needs, periodDays = 30, currentDateIso } = params;

  const rows = await db
    .prepare("SELECT raw_json FROM tariffs WHERE zone_id = ? ORDER BY download_mbps ASC, type DESC")
    .bind(zoneId)
    .all<TariffRow>();

  const tariffs = (rows.results ?? []).map((r) => JSON.parse(r.raw_json) as TariffRecord);
  const evaluated = tariffs.map((tariff) =>
    evaluateTariffForAddress({
      tariff,
      requiredFeatures: needs?.requiredFeatures,
      monthlyBudgetRub: needs?.monthlyBudgetRub,
      zone: resolution?.zone ?? null,
      resolution,
      periodDays,
      currentDateIso,
    })
  );

  const availableTariffs = evaluated.filter((item) => item.isAvailableForAddress);
  const unavailableTariffs = evaluated.filter((item) => !item.isAvailableForAddress);

  const target = targetSpeed(needs);
  const bookable = availableTariffs.filter(item => item.canOrderDirectly && item.selectedPaymentRub !== null);

  const standard = bookable.filter((item) => item.tariff.type === "standard");
  const sufficient = standard.filter((item) => item.tariff.download_mbps >= target);
  const byPrice = (a: EvaluatedTariff, b: EvaluatedTariff) =>
    a.selectedPaymentRub! - b.selectedPaymentRub! || a.tariff.download_mbps - b.tariff.download_mbps;
  const primary = sufficient.sort(byPrice)[0] ?? standard.at(-1) ?? null;
  let recommendedPrimary = primary;
  let recommendedAlternative: EvaluatedTariff | null = null;
  if (primary) {
    // Show the price/performance tradeoff only if the visitor described a reason for it.
    if (needs?.largeDownloads || target > 100) {
      recommendedAlternative = [...standard].reverse().find((item) =>
        item.tariff.download_mbps < primary.tariff.download_mbps &&
        item.selectedPaymentRub! < primary.selectedPaymentRub!) ?? null;
    } else if (needs?.highResVideo && needs.simultaneousCalls) {
      recommendedAlternative = standard.find((item) => item.tariff.download_mbps > primary.tariff.download_mbps) ?? null;
    }
    primary.explanationBullets.unshift(needs?.largeDownloads
      ? "Большие игры и файлы скачаются быстрее, даже когда домашние смотрят видео."
      : target > 100
        ? "Запас скорости нужен для нескольких видеозвонков и просмотров одновременно."
        : primary.tariff.download_mbps >= 100
          ? "Для обычных звонков и просмотра кино достаточно начальной скорости. Быстрее заметнее при скачивании больших файлов."
          : "Это наиболее быстрый доступный вариант в заданном бюджете.");
  }
  if (needs?.wantsPromo || !primary && needs?.requiredFeatures?.length) {
    const promo = bookable.find((item) => item.tariff.type === "promo" && item.tariff.download_mbps >= target);
    if (promo) {
      recommendedPrimary = promo;
      recommendedAlternative = primary;
    }
  }
  if (recommendedAlternative && primary && recommendedAlternative !== primary) {
    recommendedAlternative.explanationBullets.unshift(
      recommendedAlternative.tariff.download_mbps > primary.tariff.download_mbps
        ? "Доплата даст запас для одновременных загрузок, звонков и видео."
        : "Меньше платёж за тот же период, но большие загрузки займут больше времени."
    );
  }
  const shortlist = [recommendedPrimary, recommendedAlternative].filter((item): item is EvaluatedTariff => item !== null);

  return {
    zoneId,
    currentDateIso,
    availableTariffs,
    unavailableTariffs,
    recommendedPrimary,
    recommendedAlternative,
    recommendedShortlist: shortlist,
  };
}
