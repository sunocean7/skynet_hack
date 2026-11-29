import type {
  AddressInput,
  AddressRecord,
  AddressResolutionResult,
  PropertyType,
  ZoneRecord,
} from "../types.ts";

interface AddressRow {
  id: string;
  region: string;
  locality: string;
  municipal_area: string | null;
  street: string;
  house: string;
  building: string | null;
  property_type: PropertyType;
  technology: "Ethernet" | "PON" | null;
  coverage_status: "demo_confirmed" | "unknown" | "unavailable";
  promo_eligibility: "demo_eligible" | "demo_ineligible" | "unknown";
  zone_id: string | null;
}

interface ZoneRow {
  raw_json: string;
}

export function normalizeText(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const STREET_TYPES: Record<string, string> = {
  улица: "улица", ул: "улица", проспект: "проспект", "пр-кт": "проспект", "пр-т": "проспект", пр: "проспект",
  переулок: "переулок", пер: "переулок", шоссе: "шоссе", ш: "шоссе",
  бульвар: "бульвар", "б-р": "бульвар", набережная: "набережная", наб: "набережная",
  улице: "улица", улицу: "улица", проспекте: "проспект", переулке: "переулок",
  бульваре: "бульвар", набережной: "набережная",
};

function normalizeStreet(street: string | null | undefined): {name: string; type?: string} {
  const words = normalizeText(street).split(" ");
  const first = Object.hasOwn(STREET_TYPES, words[0]) ? STREET_TYPES[words[0]] : undefined;
  if (first) return {name: words.slice(1).join(" "), type: first};
  const suffix = words[words.length - 1];
  const last = Object.hasOwn(STREET_TYPES, suffix) ? STREET_TYPES[suffix] : undefined;
  if (last) return {name: words.slice(0, -1).join(" "), type: last};
  return {name: words.join(" "), type: suffix.endsWith("-улица") ? "улица" : undefined};
}

export function sameServiceLocation(left: AddressInput | null, right: AddressInput | null): boolean {
  if (!left?.street || !left.house || !right?.street || !right.house || !right.locality || !left.locality) return false;
  const a = normalizeStreet(left.street), b = normalizeStreet(right.street);
  return a.name === b.name && (!a.type || !b.type || a.type === b.type) &&
    (["locality", "house", "building"] as const).every(key => normalizeText(left[key]) === normalizeText(right[key])) &&
    (["region", "municipal_area", "property_type"] as const).every(key => !left[key] || !right[key] || normalizeText(left[key]) === normalizeText(right[key]));
}

/** The private session fingerprint binds a coverage form to a city, street, house and building. */
export function coverageLocationKey(input: AddressInput | null): string | null {
  if (!input?.locality || !input.street || !input.house) return null;
  const street = normalizeStreet(input.street);
  return JSON.stringify([normalizeText(input.locality), street.type ?? "", street.name,
    normalizeHouse(input.house), normalizeBuilding(input.building)]);
}

// Rank only names in the same locality. This score can prompt a question, never confirm coverage.
function streetSimilarity(left: string, right: string): number {
  if (left.length < 4 || right.length < 4) return 0;
  const pairs = (value: string) => {
    const chars = "^" + value + "$";
    return new Set(Array.from({ length: chars.length - 1 }, (_, i) => chars.slice(i, i + 2)));
  };
  const a = pairs(left);
  const b = pairs(right);
  const overlap = [...a].filter(pair => b.has(pair)).length;
  const dice = 2 * overlap / (a.size + b.size);
  // A partly remembered multiword name often has just one distinctive word in common.
  const words = left.split(" ");
  const other = right.split(" ");
  const sharedWord = words.length > 1 && other.length > 1 && words.some(word =>
    word.length >= 5 && other.includes(word) && !/^(?:больш|мал[а-я]|нов[а-я]|стар|верх|нижн)/u.test(word));
  return sharedWord && dice >= 0.43 ? Math.max(0.68, dice) : dice;
}

function matchPartialStreet(records: AddressRecord[], locality: string, query: ReturnType<typeof normalizeStreet>) {
  const names = new Set(records.filter(row => normalizeText(row.locality) === normalizeText(locality)).map(row => row.street));
  const ranked = [...names].map(street => ({ street, parsed: normalizeStreet(street) }))
    .filter(entry => !query.type || query.type === entry.parsed.type)
    .map(entry => ({ street: entry.street, exact: query.name === entry.parsed.name, score: streetSimilarity(query.name, entry.parsed.name) }))
    .sort((a, b) => b.score - a.score);
  const exact = ranked.filter(entry => entry.exact);
  if (exact.length === 1) return { canonicalStreet: exact[0].street };
  const [first, second] = ranked;
  if (!exact.length && first && first.score >= 0.66 && (!second || first.score - second.score >= 0.12))
    return { suggestedStreet: first.street };
  return {};
}

function normalizeHouse(house: string | null | undefined): string {
  return normalizeText(house).replace(/^(?:дом|д)\s*(?=\d)/i, "").trim();
}

function normalizeBuilding(building: string | null | undefined): string {
  const value = normalizeText(building);
  // The registry stores корпус numbers without a label. Строение 2 is a different object.
  if (/^(?:строение|стр)\s*\d/.test(value)) return value.replace(/^(?:строение|стр)\s*/, "строение ");
  return value.replace(/^(?:корпус|корп|к)\s*(?=\d)/i, "").trim();
}

function inferRegionAndLocality(input: AddressInput): {
  region: string | null;
  locality: string | null;
  municipalArea: string | null;
} {
  const rawLocality = input.locality?.trim() || null;
  const rawRegion = input.region?.trim() || null;
  const rawArea = input.municipal_area?.trim() || null;

  const locNorm = normalizeText(rawLocality);
  const regNorm = normalizeText(rawRegion);
  const areaNorm = normalizeText(rawArea);

  let locality = rawLocality;
  if (locNorm === "санкт-петербург" || locNorm === "спб" || locNorm === "питер" || locNorm === "петербург" || locNorm === "санкт петербург") {
    locality = "Санкт-Петербург";
  } else if (locNorm === "выборг") {
    locality = "Выборг";
  }

  let region = rawRegion;
  if (regNorm === "санкт-петербург" || regNorm === "спб" || regNorm === "санкт петербург") {
    region = "Санкт-Петербург";
  } else if (
    regNorm === "ло" ||
    regNorm === "ленобласть" ||
    regNorm === "ленинградская область"
  ) {
    region = "Ленинградская область";
  }

  // Distinguish Vyborgsky district of Saint Petersburg from Vyborgsky district of Leningrad Oblast
  if (!region) {
    if (locality === "Санкт-Петербург" || areaNorm.includes("санкт-петербург") || areaNorm.includes("санкт петербург")) {
      region = "Санкт-Петербург";
    } else if (
      locality === "Выборг" ||
      areaNorm.includes("ленинградской области") ||
      areaNorm.includes("учебный район") ||
      locality === "Учебный посёлок"
    ) {
      region = "Ленинградская область";
    }
  }

  let municipalArea = rawArea;
  if (!municipalArea && locality === "Выборг") {
    municipalArea = "Выборгский район Ленинградской области";
  } else if (
    areaNorm.includes("выборг") &&
    region === "Ленинградская область" &&
    !areaNorm.includes("санкт")
  ) {
    municipalArea = "Выборгский район Ленинградской области";
  }

  return { region, locality, municipalArea };
}

export function resolveZoneIdFromFields(params: {
  region: string | null;
  locality: string | null;
  municipalArea: string | null;
  propertyType: PropertyType | null;
  urbanShowcaseConfirmed?: boolean;
}): {
  zoneId: string | null;
  needsUrbanShowcaseConfirmation: boolean;
  missingFields: string[];
} {
  const { region, locality, municipalArea, propertyType, urbanShowcaseConfirmed } = params;
  const missing: string[] = [];
  if (!region && !locality) missing.push("locality");
  if (!propertyType) missing.push("property_type");

  if (!propertyType || !region) {
    return {
      zoneId: null,
      needsUrbanShowcaseConfirmation: false,
      missingFields: missing,
    };
  }

  if (region === "Санкт-Петербург" && propertyType === "apartment") {
    return {
      zoneId: "spb-apartment",
      needsUrbanShowcaseConfirmation: false,
      missingFields: [],
    };
  }

  const isVyborgLo =
    region === "Ленинградская область" &&
    (normalizeText(locality) === "выборг" ||
      normalizeText(municipalArea).includes("выборгский район"));

  if (isVyborgLo && propertyType === "private_house") {
    return {
      zoneId: "vyborg-private",
      needsUrbanShowcaseConfirmation: false,
      missingFields: [],
    };
  }

  if (isVyborgLo && propertyType === "apartment") {
    return {
      zoneId: "vyborg-apartment",
      needsUrbanShowcaseConfirmation: false,
      missingFields: [],
    };
  }

  if (region === "Ленинградская область" && propertyType === "private_house") {
    return {
      zoneId: "lo-private",
      needsUrbanShowcaseConfirmation: false,
      missingFields: [],
    };
  }

  if (region === "Ленинградская область" && propertyType === "apartment") {
    if (urbanShowcaseConfirmed) {
      return {
        zoneId: "spb-apartment",
        needsUrbanShowcaseConfirmation: false,
        missingFields: [],
      };
    }
    return {
      zoneId: null,
      needsUrbanShowcaseConfirmation: true,
      missingFields: !municipalArea ? ["municipal_area", "urban_showcase_confirmed"] : ["urban_showcase_confirmed"],
    };
  }

  return {
    zoneId: null,
    needsUrbanShowcaseConfirmation: false,
    missingFields: ["region", "property_type"],
  };
}

export function formatAddressText(input: {
  region?: string | null;
  locality?: string | null;
  municipal_area?: string | null;
  street?: string | null;
  house?: string | null;
  building?: string | null;
}): string {
  const parts: string[] = [];
  if (input.locality) parts.push(input.locality);
  else if (input.region) parts.push(input.region);
  if (input.municipal_area && input.municipal_area !== input.locality) {
    parts.push(input.municipal_area);
  }
  if (input.street) parts.push(input.street);
  if (input.house) parts.push(`д. ${input.house}`);
  if (input.building) parts.push(input.building === "без корпуса" || /^(?:строение|стр\.?)\s*\d/i.test(input.building) ? input.building : "корп. " + input.building);
  return parts.join(", ");
}

async function fetchZone(db: D1Database, zoneId: string | null): Promise<ZoneRecord | null> {
  if (!zoneId) return null;
  const row = await db
    .prepare("SELECT raw_json FROM zones WHERE id = ?")
    .bind(zoneId)
    .first<ZoneRow>();
  return row ? (JSON.parse(row.raw_json) as ZoneRecord) : null;
}

function mapAddressRow(row: AddressRow): AddressRecord {
  return {
    id: row.id,
    region: row.region,
    locality: row.locality,
    municipal_area: row.municipal_area,
    street: row.street,
    house: row.house,
    building: row.building,
    property_type: row.property_type,
    technology: row.technology,
    coverage_status: row.coverage_status,
    promo_eligibility: row.promo_eligibility,
    zone_id: row.zone_id,
  };
}

/**
 * Resolves a user-provided address against the demo address registry and territorial zone rules.
 */
export async function resolveAddress(
  db: D1Database,
  input: AddressInput
): Promise<AddressResolutionResult> {
  const streetQuery = normalizeStreet(input.street);
  const houseQuery = normalizeHouse(input.house);
  const buildingQuery = normalizeBuilding(input.building);

  const rowsResult = await db
    .prepare(
      "SELECT id, region, locality, municipal_area, street, house, building, property_type, technology, coverage_status, promo_eligibility, zone_id FROM addresses"
    )
    .all<AddressRow>();
  const allAddresses = (rowsResult.results ?? []).map(mapAddressRow);
  const sameStreet = allAddresses.filter(row => {
    const candidate = normalizeStreet(row.street);
    return streetQuery.name === candidate.name && (!streetQuery.type || streetQuery.type === candidate.type);
  });
  // Only an initial, fully identifiable directory house may supply the city.
  // If the street and house number occur in several towns, ask for the town
  // before using the property type or a building to narrow the result.
  const sameNumber = sameStreet.filter(row => normalizeHouse(row.house) === houseQuery);
  const inferCity = input.infer_unique_locality && !input.locality && !input.region && houseQuery &&
    new Set(sameNumber.map(row => row.locality)).size === 1;
  const { region, locality, municipalArea } = inferRegionAndLocality(inferCity ? { ...input, locality: sameNumber[0].locality } : input);
  const missingBase: string[] = [];
  if (!locality && region !== "Санкт-Петербург") missingBase.push("locality");
  if (!streetQuery.name) missingBase.push("street");
  if (!houseQuery) missingBase.push("house");

  // Filter candidate matches in addresses DB when street + house are given
  const matched =
    streetQuery.name && houseQuery
      ? sameNumber.filter((addr) => {
          if (locality && normalizeText(addr.locality) !== normalizeText(locality)) {
            return false;
          }
          if (region && normalizeText(addr.region) !== normalizeText(region)) return false;
          if (input.property_type && addr.property_type !== input.property_type) {
            return false;
          }
          return true;
        })
      : [];

  // Infer property_type if missing and DB matches uniquely share one property_type
  let effectivePropertyType = input.property_type ?? null;
  if (!effectivePropertyType && matched.length > 0) {
    const uniqueTypes = new Set(matched.map((m) => m.property_type));
    if (uniqueTypes.size === 1) {
      effectivePropertyType = matched[0].property_type;
    }
  }

  // Case: ambiguous building in known DB (e.g., Демо-улица, 20 without корпус)
  if (matched.length > 1 && !buildingQuery) {
    const sameHouse = matched.every(row => row.locality === matched[0].locality && row.street === matched[0].street);
    const hasBuildings = sameHouse && matched.some((m) => Boolean(m.building));
    const inferredZoneId = matched.every(row => row.zone_id === matched[0].zone_id) ? matched[0].zone_id : null;
    const zone = await fetchZone(db, inferredZoneId);
    return {
      status: hasBuildings ? "ambiguous_building" : "multiple_matches",
      zoneId: inferredZoneId,
      zone,
      address: null,
      formattedAddress: formatAddressText({
        region, locality, municipal_area: municipalArea, street: input.street, house: input.house,
      }),
      candidates: matched,
      needsUrbanShowcaseConfirmation: false,
      coverageStatus: "unknown",
      promoEligibility: "unknown",
      technology: null,
      missingFields: !locality && !sameHouse ? ["locality"] : hasBuildings ? ["building"] : sameHouse ? ["property_type"] : ["street"],
      message: hasBuildings
        ? "По этому адресу найдено несколько корпусов. Уточните, пожалуйста, номер корпуса."
        : "Найдено несколько совпадений адреса. Уточните, пожалуйста, вариант.",
    };
  }

  // Filter by building if provided
  const exactMatches = buildingQuery
    ? matched.filter((addr) => normalizeBuilding(addr.building) === (buildingQuery === "без корпуса" ? "" : buildingQuery))
    : matched;

  if (exactMatches.length === 1 && !missingBase.length) {
    const found = exactMatches[0];
    // If matched address had a building and user didn't specify one, still ask if needed;
    // when single row has null building or building matches, resolve directly.
    if (found.building && !buildingQuery) {
      const zone = await fetchZone(db, found.zone_id);
      return {
        status: "ambiguous_building",
        zoneId: found.zone_id,
        zone,
        address: null,
        formattedAddress: formatAddressText(found),
        candidates: [found],
        needsUrbanShowcaseConfirmation: false,
        coverageStatus: "unknown",
        promoEligibility: "unknown",
        technology: null,
        missingFields: ["building"],
        message: "Уточните, пожалуйста, номер корпуса для точной проверки дома.",
      };
    }

    const zone = await fetchZone(db, found.zone_id);
    return {
      status: "resolved",
      zoneId: found.zone_id,
      zone,
      address: found,
      formattedAddress: formatAddressText(found),
      candidates: [found],
      needsUrbanShowcaseConfirmation: false,
      coverageStatus: found.coverage_status,
      promoEligibility: found.promo_eligibility,
      technology: found.technology,
      missingFields: [],
      message:
        found.coverage_status === "demo_confirmed"
          ? "По этому адресу есть подключение."
          : found.coverage_status === "unavailable"
            ? "Этот дом вне зоны покрытия."
            : "Пока не удалось подтвердить покрытие дома. Могу передать адрес на проверку.",
    };
  }

  // Not found directly in addresses table -> resolve zone from territorial rules
  const zoneResolution = resolveZoneIdFromFields({
    region,
    locality,
    municipalArea,
    propertyType: effectivePropertyType,
    urbanShowcaseConfirmed: input.urban_showcase_confirmed,
  });

  const zone = await fetchZone(db, zoneResolution.zoneId);
  const formattedAddress = formatAddressText({
    region,
    locality,
    municipal_area: municipalArea,
    street: input.street,
    house: input.house,
    building: input.building,
  });

  // The house number is still missing. Resolve the spelling now so a later number cannot
  // accidentally turn an unknown (or merely similar) street into a confirmed address.
  if (streetQuery.name && !houseQuery && locality) {
    const street = matchPartialStreet(allAddresses, locality, streetQuery);
    const missing = street.suggestedStreet ? "street_confirmation" : "house";
    return {
      ...street, status: "needs_clarification", zoneId: zoneResolution.zoneId, zone,
      address: null, formattedAddress, candidates: [], needsUrbanShowcaseConfirmation: false,
      coverageStatus: "unknown", promoEligibility: "unknown", technology: null,
      missingFields: [missing, ...zoneResolution.missingFields.filter(field => field !== missing)],
      message: street.canonicalStreet ? "Какой номер дома?"
        : street.suggestedStreet ? `Вы имели в виду «${street.suggestedStreet}»?`
        : "Не нашёл эту улицу в справочнике. Какой номер дома передать на проверку? Если в названии опечатка, можно сразу его исправить.",
    };
  }

  if (zoneResolution.needsUrbanShowcaseConfirmation) {
    return {
      status: "zone_uncertain",
      zoneId: null,
      zone: null,
      address: null,
      formattedAddress,
      candidates: [],
      needsUrbanShowcaseConfirmation: true,
      coverageStatus: "unknown",
      promoEligibility: "unknown",
      technology: null,
      missingFields: [...new Set([...missingBase, ...zoneResolution.missingFields])],
      message:
        "Для квартиры в Ленинградской области вне Выборгского района нужно подтвердить, относится ли дом к городской витрине Санкт-Петербурга.",
    };
  }

  if (missingBase.length > 0 || (!zoneResolution.zoneId && !locality)) {
    return {
      status: "needs_clarification",
      zoneId: zoneResolution.zoneId,
      zone,
      address: null,
      formattedAddress,
      candidates: [],
      needsUrbanShowcaseConfirmation: false,
      coverageStatus: "unknown",
      promoEligibility: "unknown",
      technology: null,
      missingFields: [...new Set([...missingBase, ...zoneResolution.missingFields])],
      message:
        "Уточните, пожалуйста, населённый пункт, тип жилья (квартира или частный дом), улицу и номер дома.",
    };
  }

  return {
    status: "zone_only_unknown_house",
    zoneId: zoneResolution.zoneId,
    zone,
    address: null,
    formattedAddress,
    candidates: [],
    needsUrbanShowcaseConfirmation: false,
    coverageStatus: "unknown",
    promoEligibility: "unknown",
    technology: null,
    missingFields: [],
    message:
      "Пока не удалось подтвердить покрытие дома. Могу передать адрес на проверку.",
  };
}
