import type {
  AddressInput,
  AddressResolutionResult,
  ApplicationEquipmentItem,
  ApplicationRecord,
  ApplicationSnapshot,
  CoverageRequestRecord,
  PeriodDays,
  PreparedApplication,
  RouterRecord,
  SessionState,
} from "../types.ts";
import { evaluateTariffForAddress, getTariffById } from "./tariffs.ts";

interface RouterRow {
  raw_json: string;
}

interface ApplicationRow {
  id: string;
  idempotency_key: string;
  session_id: string | null;
  address_id: string | null;
  address_text: string;
  tariff_id: string;
  period_days: PeriodDays | null;
  total_payment_rub: number | null;
  router_model: string | null;
  selected_equipment_json: string | null;
  snapshot_json: string;
  customer_name: string;
  customer_phone: string;
  comment: string | null;
  status: string;
  created_at: string;
}

interface CoverageRequestRow {
  id: string;
  idempotency_key: string;
  session_id: string | null;
  address_id: string | null;
  address_text: string;
  reason: "address_not_in_db" | "no_available_offers" | "unknown_coverage";
  customer_name: string;
  customer_phone: string;
  comment: string | null;
  status: string;
  created_at: string;
}

export function createInitialSessionState(): SessionState {
  return {
    stage: "greeting",
    addressInput: null,
    resolvedAddress: null,
    needs: {
      usersCount: null,
      simultaneousCalls: null,
      highResVideo: null,
      largeDownloads: null,
      gaming: null,
      wantsPromo: null,
      notes: null,
    },
    selectedTariffId: null,
    selectedPeriodDays: null,
    clientRouter: null,
    routerCheck: null,
    keepCurrentRouter: false,
    selectedEquipmentIds: [],
    ontMode: null,
    confirmed: false,
    lastApplicationId: null,
    lastCoverageRequestId: null,
  };
}

/**
 * Updates address in SessionState and resets/invalidates dependent selections
 * when zone, coverage, or technology changed.
 */
export function applyAddressToSessionState(
  state: SessionState,
  addressInput: AddressInput,
  resolution: AddressResolutionResult
): SessionState {
  const prevZone = state.resolvedAddress?.zoneId ?? null;
  const prevAddrId = state.resolvedAddress?.address?.id ?? null;
  const prevTech = state.resolvedAddress?.technology ?? null;
  const zoneChanged = prevZone !== resolution.zoneId;
  const houseChanged =
    prevAddrId !== (resolution.address?.id ?? null) ||
    prevTech !== resolution.technology ||
    state.resolvedAddress?.formattedAddress !== resolution.formattedAddress;

  return {
    ...state,
    stage:
      resolution.status === "resolved" || resolution.status === "zone_only_unknown_house"
        ? "needs"
        : "address",
    addressInput,
    resolvedAddress: resolution,
    selectedTariffId: zoneChanged || houseChanged ? null : state.selectedTariffId,
    routerCheck: zoneChanged || houseChanged ? null : state.routerCheck,
    keepCurrentRouter: zoneChanged || houseChanged ? false : state.keepCurrentRouter,
    selectedEquipmentIds: zoneChanged ? [] : state.selectedEquipmentIds,
    ontMode: zoneChanged || houseChanged ? null : state.ontMode,
    confirmed: false,
  };
}

/**
 * Updates selected tariff and period in SessionState, resetting dependent router compatibility
 * when the tariff changes.
 */
export function applyTariffToSessionState(
  state: SessionState,
  tariffId: string,
  periodDays: PeriodDays = 30
): SessionState {
  const tariffChanged = state.selectedTariffId !== tariffId;
  return {
    ...state,
    stage: "router",
    selectedTariffId: tariffId,
    selectedPeriodDays: periodDays,
    routerCheck: tariffChanged ? null : state.routerCheck,
    keepCurrentRouter: tariffChanged ? false : state.keepCurrentRouter,
    confirmed: false,
  };
}

/**
 * Updates needs and client router info in SessionState, invalidating dependent
 * tariff selection or router compatibility checks whenever relevant inputs change.
 */
export function applyNeedsUpdateToSessionState(
  state: SessionState,
  params: {
    nextNeeds: SessionState["needs"];
    nextClientRouter: SessionState["clientRouter"];
    routerReplacedOrCleared: boolean;
    keepOntOnlyIds: string[];
  }
): SessionState {
  const { nextNeeds, nextClientRouter, routerReplacedOrCleared, keepOntOnlyIds } = params;

  const needsChanged =
    state.needs.usersCount !== nextNeeds.usersCount ||
    state.needs.simultaneousCalls !== nextNeeds.simultaneousCalls ||
    state.needs.highResVideo !== nextNeeds.highResVideo ||
    state.needs.largeDownloads !== nextNeeds.largeDownloads ||
    state.needs.gaming !== nextNeeds.gaming ||
    (state.needs.wantsPromo ?? null) !== (nextNeeds.wantsPromo ?? null);

  return {
    ...state,
    needs: nextNeeds,
    clientRouter: nextClientRouter,
    selectedTariffId: needsChanged ? null : state.selectedTariffId,
    routerCheck: needsChanged || routerReplacedOrCleared ? null : state.routerCheck,
    keepCurrentRouter: needsChanged || routerReplacedOrCleared ? false : state.keepCurrentRouter,
    selectedEquipmentIds: routerReplacedOrCleared ? keepOntOnlyIds : state.selectedEquipmentIds,
    confirmed: false,
    stage: state.stage === "greeting" ? "needs" : needsChanged ? "needs" : state.stage,
  };
}

export function normalizePhone(phone: string): string | null {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return `+7${digits}`;
  if (digits.length === 11 && (digits.startsWith("7") || digits.startsWith("8"))) {
    return `+7${digits.slice(1)}`;
  }
  if (digits.length >= 10 && digits.length <= 15) {
    return `+${digits}`;
  }
  return null;
}

export async function prepareApplication(
  db: D1Database,
  state: SessionState,
  currentDateIso: string
): Promise<PreparedApplication> {
  const missingFields: string[] = [];
  const warnings: string[] = [];

  if (!state.resolvedAddress || !state.resolvedAddress.zoneId) {
    missingFields.push("address");
  } else if (
    state.resolvedAddress.status === "ambiguous_building" ||
    state.resolvedAddress.status === "multiple_matches" ||
    state.resolvedAddress.status === "needs_clarification" ||
    state.resolvedAddress.status === "zone_uncertain"
  ) {
    missingFields.push("address_confirmation");
  }

  if (!state.selectedTariffId) {
    missingFields.push("tariff");
  }

  if (missingFields.length > 0 || !state.resolvedAddress || !state.selectedTariffId) {
    return { ready: false, missingFields, warnings, snapshot: null };
  }

  const tariff = await getTariffById(db, state.selectedTariffId);
  if (!tariff) {
    return {
      ready: false,
      missingFields: ["tariff"],
      warnings: ["Выбранный тариф не найден в справочнике."],
      snapshot: null,
    };
  }

  if (tariff.zone_id !== state.resolvedAddress.zoneId) {
    return {
      ready: false,
      missingFields: ["tariff"],
      warnings: ["Тариф не относится к территориальной зоне выбранного адреса."],
      snapshot: null,
    };
  }

  const periodDays: PeriodDays = state.selectedPeriodDays ?? 30;
  const evaluated = evaluateTariffForAddress({
    tariff,
    zone: state.resolvedAddress.zone,
    resolution: state.resolvedAddress,
    periodDays,
    currentDateIso,
  });

  if (!evaluated.canOrderDirectly) {
    missingFields.push("valid_tariff");
    warnings.push(evaluated.availabilityReason);
  }

  if (evaluated.unknownConditions.length > 0) {
    warnings.push(...evaluated.unknownConditions);
  }

  if (state.keepCurrentRouter && state.routerCheck?.cableStatus === "limited") {
    warnings.push(
      `Клиент выбрал оставить текущий роутер (${state.routerCheck.routerModelInput ?? "текущий"}) — скорость будет ограничена до ~${state.routerCheck.cableLimitMbps ?? 100} Мбит/с.`
    );
  }

  // Load selected equipment
  const equipmentItems: ApplicationEquipmentItem[] = [];
  let totalEquipmentPurchaseRub = 0;
  let totalEquipmentMonthlyRub = 0;

  for (const eqId of state.selectedEquipmentIds) {
    const row = await db
      .prepare("SELECT raw_json FROM routers WHERE id = ?")
      .bind(eqId)
      .first<RouterRow>();
    if (!row) continue;
    const device = JSON.parse(row.raw_json) as RouterRecord;
    if (!device.offer) continue;

    if (device.device_role === "ont") {
      const mode = state.ontMode === "rent" ? "rent" : "purchase";
      const price =
        mode === "rent" ? (device.offer.monthly_rent_rub ?? null) : (device.offer.price_rub ?? null);
      equipmentItems.push({
        id: device.id,
        model: device.model,
        role: "ont",
        acquisitionType: mode,
        priceRub: price,
      });
      if (mode === "rent" && price !== null) totalEquipmentMonthlyRub += price;
      if (mode === "purchase" && price !== null) totalEquipmentPurchaseRub += price;
    } else {
      const price = device.offer.price_rub ?? null;
      equipmentItems.push({
        id: device.id,
        model: device.model,
        role: "router",
        acquisitionType: "purchase",
        priceRub: price,
      });
      if (price !== null) totalEquipmentPurchaseRub += price;
    }
  }

  const snapshot: ApplicationSnapshot = {
    snapshotDate: currentDateIso,
    address: {
      id: state.resolvedAddress.address?.id ?? null,
      text: state.resolvedAddress.formattedAddress,
      zoneId: state.resolvedAddress.zoneId,
      technology: state.resolvedAddress.technology,
      coverageStatus: state.resolvedAddress.coverageStatus,
      promoEligibility: state.resolvedAddress.promoEligibility,
    },
    tariff: {
      id: tariff.id,
      name: tariff.name,
      type: tariff.type,
      downloadMbps: tariff.download_mbps,
      periodDays: tariff.type === "standard" ? periodDays : null,
      paymentRub: evaluated.selectedPaymentRub,
      advertisedFromMonthlyRub: tariff.advertised_from_monthly_rub,
      connectionFeeRub: evaluated.connectionFeeRub,
      promotion: tariff.promotion,
      unknownConditions: evaluated.unknownConditions,
    },
    router: {
      clientModel: state.clientRouter?.model ?? null,
      hardwareRevision: state.clientRouter?.hardware_revision ?? null,
      cableStatus: state.routerCheck?.cableStatus ?? "unknown",
      cableLimitMbps: state.routerCheck?.cableLimitMbps ?? null,
      wifiStatus: state.routerCheck?.wifiStatus ?? "unknown",
      requiresOnt: state.routerCheck?.requiresOnt ?? state.resolvedAddress.technology === "PON",
      keepCurrentRouter: state.keepCurrentRouter,
      ontMode: state.ontMode,
    },
    equipment: equipmentItems,
    totalEquipmentPurchaseRub,
    totalEquipmentMonthlyRub,
  };

  return {
    ready: missingFields.length === 0,
    missingFields,
    warnings,
    snapshot,
  };
}

function mapApplicationRow(row: ApplicationRow): ApplicationRecord {
  return {
    id: row.id,
    idempotency_key: row.idempotency_key,
    session_id: row.session_id,
    address_id: row.address_id,
    address_text: row.address_text,
    tariff_id: row.tariff_id,
    period_days: row.period_days,
    total_payment_rub: row.total_payment_rub,
    router_model: row.router_model,
    selected_equipment: row.selected_equipment_json
      ? (JSON.parse(row.selected_equipment_json) as ApplicationEquipmentItem[])
      : [],
    snapshot: JSON.parse(row.snapshot_json) as ApplicationSnapshot,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    comment: row.comment,
    status: row.status,
    created_at: row.created_at,
  };
}

export async function submitApplication(
  db: D1Database,
  params: {
    idempotencyKey: string;
    sessionId?: string | null;
    state: SessionState;
    customerName: string;
    customerPhone: string;
    comment?: string | null;
  },
  currentDateIso: string
): Promise<{ created: boolean; application: ApplicationRecord }> {
  const idempotencyKey = params.idempotencyKey.trim();
  if (!idempotencyKey) {
    throw new Error("idempotencyKey is required");
  }

  const existing = await db
    .prepare("SELECT * FROM applications WHERE idempotency_key = ?")
    .bind(idempotencyKey)
    .first<ApplicationRow>();
  if (existing) {
    return { created: false, application: mapApplicationRow(existing) };
  }

  const customerName = params.customerName.trim();
  if (customerName.length < 2) {
    throw new Error("Укажите имя (минимум 2 символа).");
  }

  const normalizedPhone = normalizePhone(params.customerPhone);
  if (!normalizedPhone) {
    throw new Error("Укажите корректный номер телефона.");
  }

  const prepared = await prepareApplication(db, params.state, currentDateIso);
  if (!prepared.ready || !prepared.snapshot) {
    throw new Error(
      `Заявка не готова к отправке: отсутствуют или не подтверждены (${prepared.missingFields.join(", ")}). ${prepared.warnings.join(" ")}`
    );
  }

  const id = `app-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const snap = prepared.snapshot;

  await db
    .prepare(
      `INSERT INTO applications (
        id, idempotency_key, session_id, address_id, address_text, tariff_id,
        period_days, total_payment_rub, router_model, selected_equipment_json,
        snapshot_json, customer_name, customer_phone, comment, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      idempotencyKey,
      params.sessionId ?? null,
      snap.address.id,
      snap.address.text,
      snap.tariff.id,
      snap.tariff.periodDays,
      snap.tariff.paymentRub,
      snap.router.clientModel,
      JSON.stringify(snap.equipment),
      JSON.stringify(snap),
      customerName,
      normalizedPhone,
      params.comment?.trim() || null,
      "demo_saved",
      now
    )
    .run();

  const createdRow = await db
    .prepare("SELECT * FROM applications WHERE id = ?")
    .bind(id)
    .first<ApplicationRow>();
  if (!createdRow) {
    throw new Error("Failed to read back created application");
  }

  return { created: true, application: mapApplicationRow(createdRow) };
}

function mapCoverageRow(row: CoverageRequestRow): CoverageRequestRecord {
  return {
    id: row.id,
    idempotency_key: row.idempotency_key,
    session_id: row.session_id,
    address_id: row.address_id,
    address_text: row.address_text,
    reason: row.reason,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    comment: row.comment,
    status: row.status,
    created_at: row.created_at,
  };
}

export async function requestCoverageCheck(
  db: D1Database,
  params: {
    idempotencyKey: string;
    sessionId?: string | null;
    addressId?: string | null;
    addressText: string;
    reason: "address_not_in_db" | "no_available_offers" | "unknown_coverage";
    customerName: string;
    customerPhone: string;
    comment?: string | null;
  }
): Promise<{ created: boolean; coverageRequest: CoverageRequestRecord }> {
  const idempotencyKey = params.idempotencyKey.trim();
  if (!idempotencyKey) {
    throw new Error("idempotencyKey is required");
  }

  const existing = await db
    .prepare("SELECT * FROM coverage_requests WHERE idempotency_key = ?")
    .bind(idempotencyKey)
    .first<CoverageRequestRow>();
  if (existing) {
    return { created: false, coverageRequest: mapCoverageRow(existing) };
  }

  const addressText = params.addressText.trim();
  if (addressText.length < 4) {
    throw new Error("Укажите полный адрес для проверки технической возможности.");
  }

  const customerName = params.customerName.trim();
  if (customerName.length < 2) {
    throw new Error("Укажите имя (минимум 2 символа).");
  }

  const normalizedPhone = normalizePhone(params.customerPhone);
  if (!normalizedPhone) {
    throw new Error("Укажите корректный номер телефона.");
  }

  const id = `cov-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const snapshot = {
    addressId: params.addressId ?? null,
    addressText,
    reason: params.reason,
    createdAt: now,
  };

  await db
    .prepare(
      `INSERT INTO coverage_requests (
        id, idempotency_key, session_id, address_id, address_text, reason,
        customer_name, customer_phone, comment, snapshot_json, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      idempotencyKey,
      params.sessionId ?? null,
      params.addressId ?? null,
      addressText,
      params.reason,
      customerName,
      normalizedPhone,
      params.comment?.trim() || null,
      JSON.stringify(snapshot),
      "pending_technical_check",
      now
    )
    .run();

  const row = await db
    .prepare("SELECT * FROM coverage_requests WHERE id = ?")
    .bind(id)
    .first<CoverageRequestRow>();
  if (!row) {
    throw new Error("Failed to read back created coverage request");
  }

  return { created: true, coverageRequest: mapCoverageRow(row) };
}
