import type {
  RouterCheckInput,
  RouterCompatibilityResult,
  RouterRecord,
} from "../types.ts";

interface RouterRow {
  raw_json: string;
}

function normalizeModelQuery(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[-_\s]+/g, " ")
    .trim();
}

function mapRouterRow(row: RouterRow): RouterRecord {
  return JSON.parse(row.raw_json) as RouterRecord;
}

export async function getRouterSpecs(
  db: D1Database,
  modelQuery: string,
  hardwareRevision?: string | null
): Promise<RouterRecord | null> {
  const norm = normalizeModelQuery(modelQuery);
  if (!norm) return null;

  const rows = await db.prepare("SELECT raw_json FROM routers").all<RouterRow>();
  const routers = (rows.results ?? []).map(mapRouterRow);

  const compactQuery = norm.replace(/\s+/g, "");
  const match = routers.find((router) => {
    const modelNorm = normalizeModelQuery(router.model);
    const idNorm = normalizeModelQuery(router.id);
    const compactModel = modelNorm.replace(/\s+/g, "");
    const compactId = idNorm.replace(/\s+/g, "");

    if (
      modelNorm === norm ||
      idNorm === norm ||
      compactModel === compactQuery ||
      compactId === compactQuery
    ) {
      return true;
    }
    if (compactQuery.length >= 4 && (compactModel.includes(compactQuery) || compactId.includes(compactQuery))) {
      return true;
    }
    return false;
  });

  if (!match) return null;

  if (hardwareRevision && match.id === "cudy-wr3000") {
    const rev = hardwareRevision.trim();
    if (rev === "1.0" || rev === "2.0") {
      return {
        ...match,
        hardware_revision: rev,
      };
    }
  }

  return match;
}

export async function getRouterOffers(
  db: D1Database,
  minSpeedMbps: number
): Promise<RouterRecord[]> {
  const rows = await db
    .prepare(
      "SELECT raw_json FROM routers WHERE device_role = 'router' AND offer_type IS NOT NULL ORDER BY offer_price_rub ASC"
    )
    .all<RouterRow>();

  return (rows.results ?? [])
    .map(mapRouterRow)
    .filter(
      (router) =>
        router.offer !== null &&
        (router.wan_port_mbps ?? 0) >= minSpeedMbps &&
        (router.max_lan_port_mbps ?? 0) >= minSpeedMbps
    );
}

export async function getOntDevice(db: D1Database): Promise<RouterRecord | null> {
  const row = await db
    .prepare("SELECT raw_json FROM routers WHERE device_role = 'ont' LIMIT 1")
    .first<RouterRow>();
  return row ? mapRouterRow(row) : null;
}

export async function checkRouterCompatibility(
  db: D1Database,
  input: RouterCheckInput
): Promise<RouterCompatibilityResult> {
  const { modelQuery, hardwareRevision, purchaseYear, tariffSpeedMbps, technology } = input;
  const recommendedRouters = await getRouterOffers(db, tariffSpeedMbps);
  const ontDevice = await getOntDevice(db);

  const router = modelQuery ? await getRouterSpecs(db, modelQuery, hardwareRevision) : null;

  if (!router) {
    const unknownConditions: string[] = [
      modelQuery
        ? `Модель «${modelQuery}» не найдена в справочнике — характеристики портов и Wi-Fi не подтверждены.`
        : "Точная модель роутера не указана — совместимость не подтверждена.",
    ];
    if (technology === "PON") {
      unknownConditions.push(
        "Для линии PON требуется оптический терминал ONT с гигабитным Ethernet-выходом (при его отсутствии — Eltex NTU-1L)."
      );
    }

    const yearHint =
      typeof purchaseYear === "number"
        ? purchaseYear <= 2019
          ? ` Роутеры выпуска ~${purchaseYear} года часто оснащались портами 100 Мбит/с и Wi-Fi 4/5, что ограничит тариф ${tariffSpeedMbps} Мбит/с.`
          : ` Предварительно роутер ~${purchaseYear} года может поддерживать гигабит, но без точной модели с наклейки на корпусе вывод остаётся неподтверждённым.`
        : " Посмотрите точную модель и аппаратную ревизию на наклейке снизу корпуса роутера.";

    return {
      status: "unknown",
      router: null,
      routerModelInput: modelQuery ?? null,
      hardwareRevision: hardwareRevision ?? null,
      cableStatus: "unknown",
      cableLimitMbps: null,
      wifiStatus: "unknown",
      wifiStandard: null,
      requiresOnt: technology === "PON",
      recommendedOnt: technology === "PON" ? ontDevice : null,
      recommendedRouters,
      unknownConditions,
      explanation: `Совместимость роутера не подтверждена.${yearHint} Вы можете уточнить модель позже или продолжить оформление без замены.`,
    };
  }

  const wan = router.wan_port_mbps;
  const lan = router.max_lan_port_mbps;
  const unknownConditions: string[] = [];

  if (router.measured_routing_mbps === null) {
    unknownConditions.push("Фактическая скорость маршрутизации (NAT/PPPoE) в сети SkyNet не замерена (null).");
  }
  if (router.measured_wifi_mbps === null) {
    unknownConditions.push("Фактическая скорость Wi-Fi зависит от устройства клиента, стен, расстояния и помех (null).");
  }
  if (router.id === "cudy-wr3000" && !router.hardware_revision) {
    unknownConditions.push("Ревизия Cudy WR3000 в поставке SkyNet не указана (возможны 1.0 или 2.0, порты у обеих 1000 Мбит/с).");
  }

  const knownLimits = [wan, lan].filter((v): v is number => typeof v === "number");
  const cableLimitMbps = knownLimits.length > 0 ? Math.min(...knownLimits) : null;

  let cableStatus: "ok" | "limited" | "unknown" = "unknown";
  if (cableLimitMbps !== null && cableLimitMbps < tariffSpeedMbps) {
    cableStatus = "limited";
  } else if (wan !== null && lan !== null && wan >= tariffSpeedMbps && lan >= tariffSpeedMbps) {
    cableStatus = "ok";
  }

  const requiresOnt = technology === "PON" && router.requires_ont_for_pon;
  if (requiresOnt) {
    unknownConditions.push(
      "Линия PON требует отдельного абонентского терминала ONT (например, Eltex NTU-1L: 1800 ₽ покупка или 100 ₽/мес аренда) с гигабитным Ethernet-портом."
    );
  }

  const wifiStatus: "unknown" | "limited_by_wan" =
    wan !== null && wan < tariffSpeedMbps ? "limited_by_wan" : "unknown";

  const status: RouterCompatibilityResult["status"] =
    cableStatus === "limited" ? "limited" : cableStatus === "ok" ? "compatible" : "unknown";

  const parts: string[] = [];
  if (cableStatus === "limited" && cableLimitMbps !== null) {
    parts.push(
      `У ${router.model} порты ограничены номиналом ${cableLimitMbps} Мбит/с (WAN: ${wan ?? "?"} Мбит/с, LAN: ${lan ?? "?"} Мбит/с). На тарифе ${tariffSpeedMbps} Мбит/с роутер обрежет как проводное подключение, так и Wi-Fi до ~${cableLimitMbps} Мбит/с.`
    );
  } else if (cableStatus === "ok") {
    parts.push(
      `Порты ${router.model} (WAN: ${wan} Мбит/с, LAN: ${lan} Мбит/с) подходят для тарифа ${tariffSpeedMbps} Мбит/с по номиналу.`
    );
  } else {
    parts.push(`Характеристики портов ${router.model} неполны — проверка кабеля не завершена.`);
  }

  if (router.wifi_standard) {
    parts.push(
      `Стандарт Wi-Fi: ${router.wifi_standard}. Фактическая беспроводная скорость зависит от клиентского устройства, расстояния и стен (номиналы разных диапазонов не суммируются).`
    );
  }
  if (requiresOnt && ontDevice) {
    parts.push(
      `Для PON-линии ${router.model} подключается к Ethernet-выходу терминала ONT (${ontDevice.model}: 1800 ₽ покупка или 100 ₽/мес).`
    );
  }

  return {
    status,
    router,
    routerModelInput: modelQuery ?? router.model,
    hardwareRevision: router.hardware_revision,
    cableStatus,
    cableLimitMbps,
    wifiStatus,
    wifiStandard: router.wifi_standard,
    requiresOnt,
    recommendedOnt: requiresOnt ? ontDevice : null,
    recommendedRouters: status === "compatible" ? [] : recommendedRouters,
    unknownConditions,
    explanation: parts.join(" "),
  };
}
