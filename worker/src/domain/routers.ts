import type {
  RouterCheckInput,
  RouterComparisonRow,
  RouterCompatibilityResult,
  RouterRecord,
  RouterRequiredSpecs,
  SessionState,
  Technology,
} from "../types.ts";

interface RouterRow {
  raw_json: string;
}

/** Recheck the installed device for the actual quoted speed, also for sessions without a cached check. */
export async function installedRouterPorts(db: D1Database, state: SessionState) {
  const own = state.clientRouter;
  if (!own || own.no_router || own.skipped) return null;
  const device = own.model ? await getRouterSpecs(db, own.model, own.hardware_revision) : null;
  const wan = device?.wan_port_mbps ?? own.reported_wan_mbps;
  const lan = device?.max_lan_port_mbps ?? own.reported_lan_mbps;
  const unspecified = wan && lan ? null : own.reported_port_mbps;
  if (!wan && !lan && !unspecified) return null;
  const limit = Math.min(wan ?? Infinity, lan ?? Infinity, unspecified ?? Infinity);
  return { label: device?.model ?? own.model ?? "вашего роутера", wan, lan, unspecified, limit };
}

export function installedRouterWarning(ports: NonNullable<Awaited<ReturnType<typeof installedRouterPorts>>>, speed: number): string {
  if (ports.unspecified && ports.limit === ports.unspecified && !ports.lan && !ports.wan)
    return `Вы указали порты ${ports.label} на ${ports.unspecified} Мбит/с. При тарифе до ${speed} Мбит/с соединение через такой порт ограничено его номиналом. Для оценки интернета по Wi-Fi уточните скорость входа WAN.`;
  return "При тарифе до " + speed + " Мбит/с порты " + ports.label + " (" +
    [ports.wan ? "WAN " + ports.wan + " Мбит/с" : "", ports.lan ? "LAN " + ports.lan + " Мбит/с" : "",
      ports.unspecified ? "указанные порты " + ports.unspecified + " Мбит/с" : ""].filter(Boolean).join(", ") +
    ") ограничат соединение компьютера по кабелю до " + ports.limit + " Мбит/с по номиналу." +
    (ports.wan && ports.wan < speed ? " Вход WAN также ограничит суммарный интернет по Wi-Fi до " + ports.wan + " Мбит/с." : "");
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

export function buildRequiredRouterSpecs(
  tariffSpeedMbps: number,
  technology?: Technology | null
): RouterRequiredSpecs {
  const needsGigabit = tariffSpeedMbps > 100;
  const minWanMbps = needsGigabit ? 1000 : 100;
  const minLanMbps = needsGigabit ? 1000 : 100;
  const recommendedWifi =
    tariffSpeedMbps >= 400
      ? "Wi-Fi 6 (802.11ax, 5 ГГц, ширина канала 80/160 МГц)"
      : needsGigabit
        ? "Wi-Fi 5/6 (802.11ac/ax, 5 ГГц)"
        : "Wi-Fi 4/5 (лучше с диапазоном 5 ГГц)";
  const requiresOnt = technology === "PON";
  const notes = requiresOnt
    ? `Для тарифа ${tariffSpeedMbps} Мбит/с по PON требуется гигабитный Ethernet-выход от ONT на WAN роутера${needsGigabit ? " и кабель Cat 5e+" : ""}.`
    : `Для тарифа ${tariffSpeedMbps} Мбит/с по Ethernet нужны порты WAN/LAN от ${minWanMbps} Мбит/с${needsGigabit ? " и кабель Cat 5e+" : ""}.`;

  return {
    minWanMbps,
    minLanMbps,
    recommendedWifi,
    requiresOnt,
    notes,
  };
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
  const matches = routers.filter((router) => {
    // A brand or a partial model does not identify its ports. Pack size describes an offer.
    const base = router.model.replace(/\s*\(\d+[- ]pack\)\s*$/i, "");
    const withoutBrand = base.slice(base.indexOf(" ") + 1);
    const modelCode = withoutBrand.replace(/^(?:Archer\s+|TL-)/i, "");
    const variants = [base, withoutBrand, modelCode];
    const pack = router.model.slice(base.length);
    const aliases = [router.id, ...variants, ...(pack ? variants.map((variant) => variant + pack) : [])];
    return aliases.some((alias) => normalizeModelQuery(alias).replace(/\s+/g, "") === compactQuery);
  });
  if (matches.length !== 1) return null;
  const match = matches[0];
  const revision = hardwareRevision?.trim().replace(/^v(?:er)?\.?\s*/i, "");
  if (match.hardware_revision && revision !== match.hardware_revision) return null;
  if (revision && match.id === "cudy-wr3000") {
    if (!["1", "1.0", "2", "2.0"].includes(revision)) return null;
    return { ...match, hardware_revision: revision.includes(".") ? revision : revision + ".0" };
  }
  if (revision && revision !== match.hardware_revision) return null;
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

function buildComparisonRows(params: {
  requiredSpecs: RouterRequiredSpecs;
  technology?: Technology | null;
  wanMbps: number | null;
  lanMbps: number | null;
  wifiStandard: string | null;
  noRouter?: boolean;
}): RouterComparisonRow[] {
  const { requiredSpecs, technology, wanMbps, lanMbps, wifiStandard, noRouter } = params;

  const wanMatch: RouterComparisonRow["match"] = noRouter
    ? "limited"
    : wanMbps === null
      ? "unknown"
      : wanMbps >= requiredSpecs.minWanMbps
        ? "ok"
        : "limited";
  const lanMatch: RouterComparisonRow["match"] = noRouter
    ? "limited"
    : lanMbps === null
      ? "unknown"
      : lanMbps >= requiredSpecs.minLanMbps
        ? "ok"
        : "limited";

  const wifiNorm = (wifiStandard ?? "").toLowerCase();
  const wifiMatch: RouterComparisonRow["match"] = noRouter
    ? "limited"
    : !wifiStandard
      ? "unknown"
      : wifiNorm.includes("wi-fi 6") || wifiNorm.includes("802.11ax") || wifiNorm.includes("wi-fi 5") || wifiNorm.includes("802.11ac") || wifiNorm.includes("5 ггц")
        ? "ok"
        : wifiNorm.includes("2.4") || wifiNorm.includes("2,4") || wifiNorm.includes("wi-fi 4") || wifiNorm.includes("802.11n")
          ? requiredSpecs.minWanMbps >= 1000
            ? "limited"
            : "unknown"
          : "unknown";

  return [
    {
      label: "WAN-порт",
      required: `от ${requiredSpecs.minWanMbps} Мбит/с`,
      current: noRouter ? "Роутера нет" : wanMbps !== null ? `${wanMbps} Мбит/с` : "не подтверждён",
      match: wanMatch,
    },
    {
      label: "LAN-порты",
      required: `от ${requiredSpecs.minLanMbps} Мбит/с`,
      current: noRouter ? "Роутера нет" : lanMbps !== null ? `${lanMbps} Мбит/с` : "не подтверждён",
      match: lanMatch,
    },
    {
      label: "Wi-Fi",
      required: requiredSpecs.recommendedWifi,
      current: noRouter ? "Роутера нет" : wifiStandard || "не подтверждён",
      match: wifiMatch,
    },
    {
      label: "Оптика / ONT",
      required: technology === "PON" ? "Терминал ONT (гигабитный порт)" : "Не требуется (Ethernet)",
      current:
        technology === "PON"
          ? "Нужен внешний ONT (или совместимый порт)"
          : "Прямое подключение по кабелю",
      match: technology === "PON" ? "unknown" : "ok",
    },
  ];
}

export async function checkRouterCompatibility(
  db: D1Database,
  input: RouterCheckInput
): Promise<RouterCompatibilityResult> {
  const {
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
  } = input;

  const requiredSpecs = buildRequiredRouterSpecs(tariffSpeedMbps, technology);
  const recommendedRouters = await getRouterOffers(db, tariffSpeedMbps);
  const ontDevice = technology === "PON" ? await getOntDevice(db) : null;
  const ontDescription = ontDevice
    ? [ontDevice.model, ontDevice.offer?.price_rub != null ? `покупка ${ontDevice.offer.price_rub} ₽` : null,
        ontDevice.offer?.monthly_rent_rub != null ? `аренда ${ontDevice.offer.monthly_rent_rub} ₽/мес` : null].filter(Boolean).join(", ")
    : "совместимый оптический терминал";

  if (noRouter) {
    const unknownConditions: string[] = [
      "У клиента нет своего роутера — без маршрутизатора беспроводной доступ и раздача на несколько устройств невозможны.",
    ];
    if (technology === "PON") {
      unknownConditions.push(
        `Для линии PON дополнительно потребуется оптический терминал ONT (${ontDescription}).`
      );
    }
    return {
      status: "limited",
      router: null,
      routerModelInput: "Без роутера",
      hardwareRevision: null,
      cableStatus: "unknown",
      cableLimitMbps: null,
      wifiStatus: "unknown",
      wifiStandard: null,
      requiresOnt: technology === "PON",
      requiredSpecs,
      comparisonRows: buildComparisonRows({
        requiredSpecs,
        technology,
        wanMbps: null,
        lanMbps: null,
        wifiStandard: null,
        noRouter: true,
      }),
      recommendedOnt: technology === "PON" ? ontDevice : null,
      recommendedRouters,
      unknownConditions,
      explanation: `Для тарифа ${tariffSpeedMbps} Мбит/с рекомендуются порты от ${requiredSpecs.minWanMbps} Мбит/с и ${requiredSpecs.recommendedWifi}. Вы можете выбрать подходящий роутер из каталога SkyNet или подключить собственный позже.`,
    };
  }

  const device = modelQuery ? await getRouterSpecs(db, modelQuery, hardwareRevision) : null;
  const router = device?.device_role === "router" ? device : null;

  if (!router) {
    const wan = typeof reportedWanMbps === "number" ? reportedWanMbps : null;
    const lan = typeof reportedLanMbps === "number" ? reportedLanMbps : null;
    const unspecified = wan !== null && lan !== null ? null : reportedPortMbps;
    const knownLimits = [wan, lan, unspecified].filter((v): v is number => typeof v === "number");
    const cableLimitMbps = knownLimits.length > 0 ? Math.min(...knownLimits) : null;

    let cableStatus: "ok" | "limited" | "unknown" = "unknown";
    if (cableLimitMbps !== null && cableLimitMbps < tariffSpeedMbps) {
      cableStatus = "limited";
    } else if (wan !== null && lan !== null && wan >= tariffSpeedMbps && lan >= tariffSpeedMbps) {
      cableStatus = "ok";
    }

    const unknownConditions: string[] = [];
    if (cableStatus === "unknown") {
      unknownConditions.push(
        modelQuery
          ? `Модель «${modelQuery}» или её ревизия не подтверждена. Сверьте строку Model на наклейке.`
          : "Точная модель и характеристики портов роутера не указаны — совместимость не подтверждена."
      );
    } else {
      unknownConditions.push(
        "Оценка выполнена по характеристикам, названным клиентом; фактическая скорость зависит от модели и кабеля Cat 5e+."
      );
    }

    if (technology === "PON") {
      unknownConditions.push(
        "Для линии PON требуется оптический терминал ONT с гигабитным Ethernet-выходом (при отсутствии — Eltex NTU-1L)."
      );
    }

    const status: RouterCompatibilityResult["status"] =
      cableStatus === "limited" ? "limited" : cableStatus === "ok" ? "compatible" : "unknown";

    const wifiStatus: RouterCompatibilityResult["wifiStatus"] =
      wan !== null && wan < tariffSpeedMbps ? "limited_by_wan" : "unknown";

    const yearHint =
      typeof purchaseYear === "number"
        ? ` Примерный год покупки — ${purchaseYear}. У устройств одного года встречаются разные порты; скорость можно проверить по модели или маркировке WAN и LAN.`
        : "";

    const baseExplanation =
      cableStatus === "limited" && cableLimitMbps !== null
        ? `При тарифе ${tariffSpeedMbps} Мбит/с соединение по кабелю через указанный порт ограничено его номиналом ${cableLimitMbps} Мбит/с. ${wan !== null && wan < tariffSpeedMbps ? "Вход WAN также ограничит интернет по Wi-Fi до " + wan + " Мбит/с." : lan !== null ? "По скорости LAN нельзя определить предел Wi-Fi." : "Для оценки интернета по Wi-Fi уточните скорость входа WAN."} Текущий роутер можно оставить.`
        : cableStatus === "ok"
          ? `По названным параметрам портов (${wan} Мбит/с) ваш текущий роутер подходит для тарифа ${tariffSpeedMbps} Мбит/с.`
          : `Совместимость текущего роутера не подтверждена. Для тарифа ${tariffSpeedMbps} Мбит/с рекомендуются порты от ${requiredSpecs.minWanMbps} Мбит/с и ${requiredSpecs.recommendedWifi}.${yearHint} Вы можете использовать текущий роутер как есть или сравнить его с моделью из каталога.`;

    return {
      status,
      router: null,
      routerModelInput: modelQuery ?? null,
      hardwareRevision: hardwareRevision ?? null,
      cableStatus,
      cableLimitMbps,
      wifiStatus,
      wifiStandard: reportedWifi ?? null,
      requiresOnt: technology === "PON",
      requiredSpecs,
      comparisonRows: buildComparisonRows({
        requiredSpecs,
        technology,
        wanMbps: wan,
        lanMbps: lan,
        wifiStandard: reportedWifi ?? null,
      }),
      recommendedOnt: technology === "PON" ? ontDevice : null,
      recommendedRouters: status === "compatible" ? [] : recommendedRouters,
      unknownConditions,
      explanation: baseExplanation,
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
      `Линия PON требует отдельного терминала ONT с гигабитным Ethernet-портом (${ontDescription}).`
    );
  }

  const wifiStatus: "unknown" | "limited_by_wan" =
    wan !== null && wan < tariffSpeedMbps ? "limited_by_wan" : "unknown";

  const status: RouterCompatibilityResult["status"] =
    cableStatus === "limited" ? "limited" : cableStatus === "ok" ? "compatible" : "unknown";

  const parts: string[] = [];
  if (cableStatus === "limited" && cableLimitMbps !== null) {
    parts.push(
      `У ${router.model} порты WAN: ${wan ?? "?"} Мбит/с, LAN: ${lan ?? "?"} Мбит/с. На тарифе до ${tariffSpeedMbps} Мбит/с один компьютер по кабелю будет ограничен номиналом ${cableLimitMbps} Мбит/с.` +
        (wan !== null && wan < tariffSpeedMbps ? " Вход WAN также ограничит суммарную скорость интернета по Wi-Fi до " + wan + " Мбит/с." : "")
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
      `Стандарт Wi-Fi: ${router.wifi_standard}. Фактическая скорость зависит от клиентского устройства, расстояния и стен (номиналы диапазонов не суммируются).`
    );
  }
  if (requiresOnt && ontDevice) {
    parts.push(
      `Для PON-линии ${router.model} подключается к Ethernet-выходу терминала ONT (${ontDescription}).`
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
    requiredSpecs,
    comparisonRows: buildComparisonRows({
      requiredSpecs,
      technology,
      wanMbps: wan,
      lanMbps: lan,
      wifiStandard: router.wifi_standard,
    }),
    recommendedOnt: requiresOnt ? ontDevice : null,
    recommendedRouters: status === "compatible" ? [] : recommendedRouters,
    unknownConditions,
    explanation: parts.join(" "),
  };
}
