import { publishedRubles } from "./money.ts";
import { normalizePhone } from "../../../shared/contact-phone.ts";
export { normalizePhone } from "../../../shared/contact-phone.ts";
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
import { resolveAddress, sameServiceLocation } from "./address.ts";
import { holdsSessionLease } from "./session-write.ts";
import { evaluateTariffForAddress, getTariffById } from "./tariffs.ts";
import { installedRouterPorts, installedRouterWarning } from "./routers.ts";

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

export class QuoteConflictError extends Error {
  readonly code: "quote_changed" | "request_conflict";
  constructor(message: string, code: "quote_changed" | "request_conflict" = "request_conflict") {
    super(message);
    this.code = code;
  }
}

async function hashPayload(data: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function quoteFingerprint(snapshot: ApplicationSnapshot): Promise<string> {
  // Previously issued receipts used a dated fingerprint. Preserve exact-key replay for them.
  if (!snapshot.tariff.services) return hashPayload(snapshot);
  const { snapshotDate, ...terms } = snapshot;
  return hashPayload(terms);
}

// The existing schema has a unique key across all sessions. Namespace new keys
// without rewriting legacy rows; their original receipts remain readable by ID.
async function scopedKey(sessionId: string, key: string): Promise<string> {
  if (!sessionId || !key.trim() || key.trim().length > 160) throw new Error("Не указан идентификатор запроса.");
  return hashPayload([sessionId, key.trim()]);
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
  const sameProperty = (prevAddrId && prevAddrId === resolution.address?.id) ||
    (!prevAddrId && !resolution.address && sameServiceLocation(state.addressInput, addressInput));
  const moved = !sameProperty && (houseChanged || zoneChanged);
  const previousTarget = state.addressInput;
  const changedPurchaseAddress = !!previousTarget && (prevAddrId !== null && moved ||
    (["locality", "street", "house", "building"] as const).some(key =>
      previousTarget[key] && addressInput[key] && String(previousTarget[key]).toLowerCase() !== String(addressInput[key]).toLowerCase()));

  return {
    ...state,
    stage:
      resolution.status === "resolved" && resolution.coverageStatus === "demo_confirmed"
        ? "needs"
        : "address",
    addressInput,
    resolvedAddress: resolution,
    previousReceiptId: moved ? state.lastApplicationId ?? state.lastCoverageRequestId ?? state.previousReceiptId : state.previousReceiptId,
    lastApplicationId: moved ? null : state.lastApplicationId,
    lastCoverageRequestId: moved ? null : state.lastCoverageRequestId,
    displayedOffers: zoneChanged || houseChanged ? undefined : state.displayedOffers,
    speedComparison: moved ? undefined : state.speedComparison,
    generalConsultation: false,
    selectedTariffId: zoneChanged || houseChanged ? null : state.selectedTariffId,
    requiresTariffConfirmation: moved ? false : state.requiresTariffConfirmation,
    routerCheck: zoneChanged || houseChanged ? null : state.routerCheck,
    keepCurrentRouter: zoneChanged || houseChanged ? false : state.keepCurrentRouter,
    selectedEquipmentIds: zoneChanged || houseChanged ? [] : state.selectedEquipmentIds,
    chosenRouterPurchaseId: changedPurchaseAddress ? undefined : state.chosenRouterPurchaseId,
    pendingFormForOnt: moved ? false : state.pendingFormForOnt,
    equipmentChangePending: changedPurchaseAddress ? false : state.equipmentChangePending,
    pendingTerminalOrder: changedPurchaseAddress ? undefined : state.pendingTerminalOrder,
    selectedPeriodDays: zoneChanged || houseChanged ? null : state.selectedPeriodDays,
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
    speedComparison: undefined,
    requiresTariffConfirmation: false,
    pendingFormForOnt: tariffChanged || periodDays !== state.selectedPeriodDays ? false : state.pendingFormForOnt,
    selectedPeriodDays: periodDays,
    routerCheck: tariffChanged ? null : state.routerCheck,
    keepCurrentRouter: tariffChanged ? false : state.keepCurrentRouter,
    selectedEquipmentIds: state.chosenRouterPurchaseId && !state.equipmentChangePending
      ? [state.chosenRouterPurchaseId, ...state.selectedEquipmentIds.filter(id => id === "eltex-ntu-1l")]
      : tariffChanged ? state.selectedEquipmentIds.filter(id => id === "eltex-ntu-1l") : state.selectedEquipmentIds,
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
    (state.needs.monthlyBudgetRub ?? null) !== (nextNeeds.monthlyBudgetRub ?? null) ||
    (state.needs.simultaneousCallsCount ?? null) !== (nextNeeds.simultaneousCallsCount ?? null) ||
    (state.needs.wantsPromo ?? null) !== (nextNeeds.wantsPromo ?? null);

  return {
    ...state,
    needs: nextNeeds,
    displayedOffers: needsChanged ? undefined : state.displayedOffers,
    clientRouter: nextClientRouter,
    selectedTariffId: needsChanged ? null : state.selectedTariffId,
    pendingFormForOnt: needsChanged || routerReplacedOrCleared ? false : state.pendingFormForOnt,
    routerCheck: needsChanged || routerReplacedOrCleared ? null : state.routerCheck,
    keepCurrentRouter: needsChanged || routerReplacedOrCleared ? false : state.keepCurrentRouter,
    selectedEquipmentIds: needsChanged || routerReplacedOrCleared && !state.chosenRouterPurchaseId ? keepOntOnlyIds : state.selectedEquipmentIds,
    confirmed: false,
    stage: state.stage === "greeting" ? "needs" : needsChanged ? "needs" : state.stage,
  };
}

export async function prepareApplication(
  db: D1Database,
  state: SessionState,
  currentDateIso: string
): Promise<PreparedApplication> {
  const missingFields: string[] = [];
  const warnings: string[] = [];
  if (state.requiresTariffConfirmation) missingFields.push("tariff_confirmation");
  if (state.pendingTerminalOrder) missingFields.push(state.resolvedAddress?.technology === "PON" ? "ont_mode" : "equipment_choice");
  if (state.equipmentChangePending || state.chosenRouterPurchaseId && !state.selectedEquipmentIds.includes(state.chosenRouterPurchaseId))
    missingFields.push("equipment_choice");

  // Re-read house facts, as coverage or technology may have changed since selection.
  const resolution = state.addressInput ? await resolveAddress(db, state.addressInput) : null;
  if (!resolution || resolution.status !== "resolved" || !resolution.address ||
      resolution.coverageStatus !== "demo_confirmed" || resolution.address.id !== state.resolvedAddress?.address?.id) {
    missingFields.push("address_confirmation");
  }

  if (!state.selectedTariffId) {
    missingFields.push("tariff");
  }

  if (missingFields.length > 0 || !resolution || !state.selectedTariffId) {
    return { ready: false, missingFields, warnings, quoteVersion: null, snapshot: null };
  }

  const tariff = await getTariffById(db, state.selectedTariffId);
  if (!tariff) {
    return {
      ready: false,
      missingFields: ["tariff"],
      warnings: ["Выбранный тариф не найден в справочнике."],
      quoteVersion: null,
      snapshot: null,
    };
  }

  if (tariff.zone_id !== resolution.zoneId) {
    return {
      ready: false,
      missingFields: ["tariff"],
      warnings: ["Тариф не относится к территориальной зоне выбранного адреса."],
      quoteVersion: null,
      snapshot: null,
    };
  }

  const periodDays: PeriodDays = state.selectedPeriodDays ?? 30;
  const evaluated = evaluateTariffForAddress({
    tariff,
    requiredFeatures: state.needs.requiredFeatures,
    monthlyBudgetRub: state.needs.monthlyBudgetRub,
    zone: resolution.zone,
    resolution,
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

  const installedPorts = await installedRouterPorts(db, state);
  const wiredLimit = installedPorts ? installedPorts.limit < tariff.download_mbps : state.routerCheck?.cableStatus === "limited";
  if (installedPorts && wiredLimit && !state.selectedEquipmentIds.some(id => id !== "eltex-ntu-1l"))
    warnings.push(installedRouterWarning(installedPorts, tariff.download_mbps));
  else if (!installedPorts && state.keepCurrentRouter && state.routerCheck?.cableStatus === "limited") {
    warnings.push(
      `Клиент выбрал оставить текущий роутер (${state.routerCheck.routerModelInput ?? "текущий"}) — скорость будет ограничена до ~${state.routerCheck.cableLimitMbps ?? 100} Мбит/с.`
    );
  }

  // Load selected equipment
  const equipmentItems: ApplicationEquipmentItem[] = [];
  let totalEquipmentPurchaseRub = 0;
  let totalEquipmentMonthlyRub = 0;

  for (const eqId of [...new Set(state.selectedEquipmentIds)].sort()) {
    const row = await db
      .prepare("SELECT raw_json FROM routers WHERE id = ?")
      .bind(eqId)
      .first<RouterRow>();
    const device = row ? JSON.parse(row.raw_json) as RouterRecord : null;
    if (!device?.offer) {
      missingFields.push("equipment");
      continue;
    }

    const rent = device.device_role === "ont" && state.ontMode === "rent";
    const offerType = device.offer.type;
    if (offerType !== "purchase_or_rent" && offerType !== (rent ? "rent" : "purchase")) {
      missingFields.push("equipment");
      warnings.push(`Для ${device.model} нужно повторно выбрать доступный способ получения.`);
      continue;
    }

    if (device.device_role === "ont") {
      if (resolution.technology !== "PON" || (state.ontMode !== "buy" && state.ontMode !== "rent")) {
        missingFields.push("ont_mode");
        continue;
      }
      const mode = state.ontMode === "rent" ? "rent" : "purchase";
      const price =
        publishedRubles(mode === "rent" ? device.offer.monthly_rent_rub : device.offer.price_rub);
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
      const price = publishedRubles(device.offer.price_rub);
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

  if (resolution.technology === "PON" && state.ontMode !== "client_has_ont" && !equipmentItems.some((item) => item.role === "ont")) {
    missingFields.push("ont_mode");
    warnings.push("Для оптики укажите свой терминал или выберите аренду либо покупку.");
  }
  const selectedRouters = equipmentItems.filter((item) => item.role === "router");
  if (equipmentItems.some((item) => item.priceRub === null) || selectedRouters.length > 1 ||
      (state.keepCurrentRouter && selectedRouters.length > 0)) {
    missingFields.push("equipment");
  }
  const routerDecisionNeeded = state.clientRouter?.no_router || wiredLimit;
  if (routerDecisionNeeded && !state.clientRouter?.skipped && !state.keepCurrentRouter && selectedRouters.length === 0) {
    missingFields.push("router_decision");
    warnings.push(state.clientRouter?.no_router
      ? "Выберите роутер или укажите, что подключите свой позже."
      : "Подтвердите, что оставляете свой роутер с ограничением скорости, или выберите другой.");
  }

  const snapshot: ApplicationSnapshot = {
    snapshotDate: currentDateIso,
    address: {
      id: resolution.address?.id ?? null,
      text: resolution.formattedAddress,
      zoneId: resolution.zoneId,
      technology: resolution.technology,
      coverageStatus: resolution.coverageStatus,
      promoEligibility: resolution.promoEligibility,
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
      services: { tv: tariff.tv, ivi: tariff.ivi, externalIp: tariff.external_ip },
      promotion: tariff.promotion,
      unknownConditions: evaluated.unknownConditions,
    },
    router: {
      clientModel: state.clientRouter?.model ?? null,
      hardwareRevision: state.clientRouter?.hardware_revision ?? null,
      cableStatus: installedPorts ? (wiredLimit ? "limited" : installedPorts.wan && installedPorts.lan ? "ok" : "unknown") : state.routerCheck?.cableStatus ?? "unknown",
      cableLimitMbps: installedPorts?.limit ?? state.routerCheck?.cableLimitMbps ?? null,
      wifiStatus: installedPorts
        ? installedPorts.wan && installedPorts.wan < tariff.download_mbps ? "limited_by_wan" : "unknown"
        : state.routerCheck?.wifiStatus ?? "unknown",
      requiresOnt: state.routerCheck?.requiresOnt ?? resolution.technology === "PON",
      keepCurrentRouter: state.keepCurrentRouter,
      ...(state.clientRouter?.no_router && state.clientRouter.skipped && selectedRouters.length === 0
        ? { customerProvidesLater: true } : {}),
      ontMode: state.ontMode,
    },
    equipment: equipmentItems,
    totalEquipmentPurchaseRub,
    totalEquipmentMonthlyRub,
    totalDueNowRub: (evaluated.selectedPaymentRub ?? 0) + (evaluated.connectionFeeRub ?? 0) + totalEquipmentPurchaseRub + totalEquipmentMonthlyRub,
  };

  return {
    ready: missingFields.length === 0,
    quoteVersion: missingFields.length === 0 ? await quoteFingerprint(snapshot) : null,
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

/** The receipt, the pointer in chat and its business metric have a single commit point. */
async function writeReceipt(
  db: D1Database, insert: D1PreparedStatement, kind: "application" | "coverage",
  sessionId: string, receiptId: string, createdAt: string, leaseOwner?: string,
) {
  if (!leaseOwner) {
    await insert.run();
    return;
  }
  // A replay uses a new candidate ID. Only the request that inserted it advances the session.
  const application = kind === "application";
  const table = application ? "applications" : "coverage_requests";
  const inserted = `EXISTS (SELECT 1 FROM ${table} WHERE id=? AND session_id=?)`;
  const updates = application
    ? "'$.lastApplicationId', ?, '$.stage', 'submitted', '$.confirmed', json('true')"
    : "'$.lastCoverageRequestId', ?";
  await db.batch([
    insert,
    db.prepare(`UPDATE sessions SET state_json=json_set(state_json,${updates}), updated_at=?
      WHERE id=? AND ${inserted}`).bind(receiptId, createdAt, sessionId, receiptId, sessionId),
    db.prepare(`INSERT OR IGNORE INTO funnel_stages(session_id,stage) SELECT ?,? WHERE ${inserted}`)
      .bind(sessionId, application ? "application_submitted" : "coverage_requested", receiptId, sessionId),
  ]);
}

export async function submitApplication(
  db: D1Database,
  params: {
    idempotencyKey: string;
    sessionId: string;
    state: SessionState;
    expectedQuoteVersion: string;
    leaseOwner?: string;
    customerName: string;
    customerPhone: string;
    comment?: string | null;
  },
  currentDateIso: string
): Promise<{ created: boolean; application: ApplicationRecord }> {
  const idempotencyKey = await scopedKey(params.sessionId, params.idempotencyKey);
  const customerName = params.customerName.trim();
  if (customerName.length < 2) {
    throw new Error("Укажите имя (минимум 2 символа).");
  }

  const normalizedPhone = normalizePhone(params.customerPhone);
  if (!normalizedPhone) {
    throw new Error("Укажите корректный номер телефона.");
  }

  const comment = params.comment?.trim() || null;
  const loadReceipt = () => db.prepare("SELECT * FROM applications WHERE idempotency_key = ? AND session_id = ?")
    .bind(idempotencyKey, params.sessionId).first<ApplicationRow>();
  const sameRequest = async (row: ApplicationRow) => {
    if (row.customer_name !== customerName || row.customer_phone !== normalizedPhone || row.comment !== comment ||
        await quoteFingerprint(JSON.parse(row.snapshot_json)) !== params.expectedQuoteVersion) {
      throw new QuoteConflictError("Этот номер запроса уже использован для другой заявки.");
    }
    return mapApplicationRow(row);
  };
  const previous = await loadReceipt();
  if (previous) return { created: false, application: await sameRequest(previous) };

  // A catalogue publish can commit while the house, tariff and equipment are being read.
  // The guarded INSERT below is the final authority on which revision can be sold.
  const revisionQuery = "SELECT revision FROM checkout_catalog_revision WHERE id=1";
  const revision = await db.prepare(revisionQuery).first<number>("revision");
  if (revision === null) throw new Error("Не удалось проверить версию каталога.");
  const prepared = await prepareApplication(db, params.state, currentDateIso);
  if (!prepared.ready || !prepared.snapshot) {
    throw new QuoteConflictError(
      `Заявка не готова к отправке: отсутствуют или не подтверждены (${prepared.missingFields.join(", ")}). ${prepared.warnings.join(" ")}`, "quote_changed"
    );
  }

  if (params.expectedQuoteVersion !== prepared.quoteVersion) {
    throw new QuoteConflictError("Расчёт изменился. Проверьте обновлённую сумму и подтвердите заявку ещё раз.", "quote_changed");
  }

  const id = `app-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const snap = prepared.snapshot;
  const snapshotJson = JSON.stringify(snap);
  // Older builds generated a new request key whenever a form reopened. Identity includes
  // the whole accepted quote and contact so an actual change can still create a new order.
  const equivalent = `SELECT * FROM applications WHERE session_id=? AND customer_phone=?
    AND customer_name=? AND comment IS ?
    AND json_remove(snapshot_json,'$.snapshotDate')=json_remove(?,'$.snapshotDate') LIMIT 1`;
  const identity = [params.sessionId, normalizedPhone, customerName, comment, snapshotJson];

  const guard = params.leaseOwner ? `AND ${holdsSessionLease}` : "";
  const insert = db
    .prepare(
      `INSERT INTO applications (
        id, idempotency_key, session_id, address_id, address_text, tariff_id,
        period_days, total_payment_rub, router_model, selected_equipment_json,
        snapshot_json, customer_name, customer_phone, comment, status, created_at
      ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (${equivalent}) AND (${revisionQuery})=? ${guard} ON CONFLICT(idempotency_key) DO NOTHING`
    )
    .bind(
      id,
      idempotencyKey,
      params.sessionId,
      snap.address.id,
      snap.address.text,
      snap.tariff.id,
      snap.tariff.periodDays,
      snap.totalDueNowRub,
      snap.router.clientModel,
      JSON.stringify(snap.equipment),
      snapshotJson,
      customerName,
      normalizedPhone,
      comment,
      "demo_saved",
      now,
      ...identity, revision, ...(params.leaseOwner ? [params.sessionId, params.leaseOwner] : [])
    );
  await writeReceipt(db, insert, "application", params.sessionId, id, now, params.leaseOwner);

  const row = await loadReceipt() ?? await db.prepare(equivalent).bind(...identity).first<ApplicationRow>();
  if (!row) throw new QuoteConflictError("Условия обновились. Проверьте расчёт и повторите отправку.", "quote_changed");
  return { created: row.id === id, application: await sameRequest(row) };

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

export async function replayCoverageRequest(db: D1Database, params: {
  sessionId: string; idempotencyKey: string; addressText: string;
  customerName: string; customerPhone: string; comment?: string | null;
}) {
  const key = await scopedKey(params.sessionId, params.idempotencyKey);
  const row = await db.prepare("SELECT * FROM coverage_requests WHERE session_id=? AND idempotency_key=?")
    .bind(params.sessionId, key).first<CoverageRequestRow>();
  if (!row) return null;
  if (row.address_text !== params.addressText.trim() || row.customer_name !== params.customerName.trim() ||
      row.customer_phone !== normalizePhone(params.customerPhone) || row.comment !== (params.comment?.trim() || null))
    throw new QuoteConflictError("Этот номер запроса уже использован для другого адреса или контакта.");
  return { id: row.id, status: row.status };
}

export async function requestCoverageCheck(
  db: D1Database,
  params: {
    idempotencyKey: string;
    sessionId: string;
    addressId?: string | null;
    addressText: string;
    location?: AddressInput;
    leaseOwner?: string;
    reason: "address_not_in_db" | "no_available_offers" | "unknown_coverage";
    customerName: string;
    customerPhone: string;
    comment?: string | null;
  }
): Promise<{ created: boolean; coverageRequest: CoverageRequestRecord }> {
  const idempotencyKey = await scopedKey(params.sessionId, params.idempotencyKey);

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

  const id = `cov-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const snapshot = {
    addressId: params.addressId ?? null,
    addressText,
    location: params.location,
    reason: params.reason,
    createdAt: now,
  };
  const comment = params.comment?.trim() || null;
  const equivalent = `SELECT * FROM coverage_requests WHERE session_id=? AND customer_phone=?
    AND customer_name=? AND comment IS ? AND address_text=? AND address_id IS ? AND reason=?
    AND status='pending_technical_check' LIMIT 1`;
  const identity = [params.sessionId, normalizedPhone, customerName, comment, addressText, params.addressId ?? null, params.reason];

  const guard = params.leaseOwner ? `AND ${holdsSessionLease}` : "";
  const insert = db
    .prepare(
      `INSERT INTO coverage_requests (
        id, idempotency_key, session_id, address_id, address_text, reason,
        customer_name, customer_phone, comment, snapshot_json, status, created_at
      ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (${equivalent}) ${guard} ON CONFLICT(idempotency_key) DO NOTHING`
    )
    .bind(
      id,
      idempotencyKey,
      params.sessionId,
      params.addressId ?? null,
      addressText,
      params.reason,
      customerName,
      normalizedPhone,
      comment,
      JSON.stringify(snapshot),
      "pending_technical_check",
      now,
      ...identity, ...(params.leaseOwner ? [params.sessionId, params.leaseOwner] : [])
    );
  await writeReceipt(db, insert, "coverage", params.sessionId, id, now, params.leaseOwner);

  const row = await db
    .prepare("SELECT * FROM coverage_requests WHERE idempotency_key = ? AND session_id = ?")
    .bind(idempotencyKey, params.sessionId)
    .first<CoverageRequestRow>() ?? await db.prepare(equivalent).bind(...identity).first<CoverageRequestRow>();
  if (!row) throw new QuoteConflictError("Диалог обновился. Проверьте адрес и повторите отправку.");
  if (row.address_text !== addressText || row.reason !== params.reason || row.address_id !== (params.addressId ?? null) ||
      row.customer_name !== customerName || row.customer_phone !== normalizedPhone || row.comment !== (params.comment?.trim() || null)) {
    throw new QuoteConflictError("Этот номер запроса уже использован для другого адреса или контакта.");
  }
  return { created: row.id === id, coverageRequest: mapCoverageRow(row) };
}
