import type {
  AddressResolutionResult,
  EvaluatedTariff,
  NeedsProfile,
  OffersResult,
  PeriodDays,
  TariffRecord,
  ZoneRecord,
} from "../types.ts";
import { isPromoExpired } from "./date.ts";

interface TariffRow {
  raw_json: string;
}

export function getPaymentForPeriod(
  tariff: TariffRecord,
  periodDays: PeriodDays
): number | null {
  const key = `days_${periodDays}` as keyof TariffRecord["payments_rub"];
  const val = tariff.payments_rub?.[key];
  return typeof val === "number" ? val : null;
}

export function getConnectionFeeRub(
  zone: ZoneRecord | null,
  periodDays: PeriodDays
): number | null {
  if (!zone || zone.connection_fee_rub === null || zone.connection_fee_rub === undefined) {
    return null;
  }
  if (typeof zone.connection_fee_rub === "number") {
    return zone.connection_fee_rub;
  }
  const key = `days_${periodDays}`;
  const val = zone.connection_fee_rub[key];
  return typeof val === "number" ? val : null;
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
    if (tariff.promotion.duration_months === null) {
      unknown.push("Длительность промопериода не опубликована (null).");
    }
    if (tariff.promotion.after_promo_price_rub === null) {
      unknown.push("Цена и тариф после окончания промопериода не опубликованы (null).");
    }
    if (tariff.promotion.new_subscriber_required === true) {
      unknown.push("Требуется подтверждение статуса нового абонента по адресу.");
    }
    if (tariff.promotion.promo_code_required) {
      unknown.push("Для подключения требуется действующий промокод.");
    }
    if (resolution && resolution.promoEligibility === "unknown") {
      unknown.push("Применимость акции к конкретному дому требует проверки.");
    }
  }
  return unknown;
}

export function evaluateTariffForAddress(params: {
  tariff: TariffRecord;
  zone: ZoneRecord | null;
  resolution: AddressResolutionResult | null;
  periodDays: PeriodDays;
  currentDateIso: string;
}): EvaluatedTariff {
  const { tariff, zone, resolution, periodDays, currentDateIso } = params;
  const unknownConditions = collectUnknownConditions(tariff, periodDays, resolution);
  const connectionFeeRub = getConnectionFeeRub(zone, periodDays);
  const selectedPaymentRub =
    tariff.type === "standard" ? getPaymentForPeriod(tariff, periodDays) : null;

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
    bullets.push(
      "Длительность промопериода и цена после него не опубликованы (требуют уточнения)."
    );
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

function isHighLoadNeeds(needs?: NeedsProfile | null): boolean {
  if (!needs) return false;
  if ((needs.usersCount ?? 1) >= 2) return true;
  if (needs.simultaneousCalls) return true;
  if (needs.largeDownloads) return true;
  if (needs.gaming) return true;
  return false;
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
      zone: resolution?.zone ?? null,
      resolution,
      periodDays,
      currentDateIso,
    })
  );

  const availableTariffs = evaluated.filter((item) => item.isAvailableForAddress);
  const unavailableTariffs = evaluated.filter((item) => !item.isAvailableForAddress);

  const standardAvailable = availableTariffs.filter((item) => item.tariff.type === "standard");
  const highLoad = isHighLoadNeeds(needs);

  let recommendedPrimary: EvaluatedTariff | null = null;
  let recommendedAlternative: EvaluatedTariff | null = null;

  if (standardAvailable.length > 0) {
    if (highLoad) {
      // Pick the fastest available standard tariff (e.g. T-1000 / T-800 / M-400 / Кантри Pro)
      const sortedDesc = [...standardAvailable].sort(
        (a, b) => b.tariff.download_mbps - a.tariff.download_mbps
      );
      recommendedPrimary = sortedDesc[0] ?? null;
      recommendedAlternative =
        sortedDesc.find((t) => t.tariff.id !== recommendedPrimary?.tariff.id) ?? null;
    } else {
      // Single user / standard needs: start with ~100 Mbps if available
      const sortedAsc = [...standardAvailable].sort(
        (a, b) => a.tariff.download_mbps - b.tariff.download_mbps
      );
      recommendedPrimary =
        sortedAsc.find((t) => t.tariff.download_mbps >= 100) ?? sortedAsc[0] ?? null;
      recommendedAlternative =
        sortedAsc.find(
          (t) =>
            t.tariff.id !== recommendedPrimary?.tariff.id &&
            t.tariff.download_mbps > (recommendedPrimary?.tariff.download_mbps ?? 0)
        ) ?? null;
    }
  }

  // If user explicitly asked for promo and an available promo exists, surface it as alternative or primary
  const promoAvailable = availableTariffs.filter((item) => item.tariff.type === "promo");
  if (needs?.wantsPromo && promoAvailable.length > 0) {
    const bestPromo = highLoad
      ? [...promoAvailable].sort((a, b) => b.tariff.download_mbps - a.tariff.download_mbps)[0]
      : promoAvailable[0];
    if (bestPromo && recommendedPrimary) {
      recommendedAlternative = recommendedPrimary;
      recommendedPrimary = bestPromo;
    } else if (bestPromo) {
      recommendedPrimary = bestPromo;
    }
  }

  const shortlist: EvaluatedTariff[] = [];
  const pushUnique = (item: EvaluatedTariff | null) => {
    if (!item || shortlist.some((x) => x.tariff.id === item.tariff.id)) return;
    if (shortlist.length < 3) shortlist.push(item);
  };

  pushUnique(recommendedPrimary);
  pushUnique(recommendedAlternative);

  // Add at most 1 extra relevant option (e.g. a standard alternative if primary was promo, or an applicable promo)
  if (shortlist.length < 3) {
    const extra =
      availableTariffs.find(
        (t) =>
          !shortlist.some((s) => s.tariff.id === t.tariff.id) &&
          (t.tariff.type === "standard" || t.promoStatus === "applicable")
      ) ?? null;
    pushUnique(extra);
  }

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
