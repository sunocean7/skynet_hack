export type PropertyType = "apartment" | "private_house";
export type Technology = "Ethernet" | "PON";
export type CoverageStatus = "demo_confirmed" | "unknown" | "unavailable";
export type PromoEligibility = "demo_eligible" | "demo_ineligible" | "unknown";
export type PeriodDays = 30 | 90 | 180 | 365;

export interface ZoneRecord {
  id: string;
  region: string;
  municipal_area: string | null;
  property_type: PropertyType;
  catalog: string;
  connection_fee_rub: number | Record<string, number> | null;
}

export interface AddressRecord {
  id: string;
  region: string;
  locality: string;
  municipal_area: string | null;
  street: string;
  house: string;
  building: string | null;
  property_type: PropertyType;
  technology: Technology | null;
  coverage_status: CoverageStatus;
  promo_eligibility: PromoEligibility;
  zone_id: string | null;
}

export interface AddressResolutionResult {
  status:
    | "resolved"
    | "ambiguous_building"
    | "multiple_matches"
    | "zone_only_unknown_house"
    | "zone_uncertain"
    | "needs_clarification";
  zoneId: string | null;
  zone: ZoneRecord | null;
  address: AddressRecord | null;
  formattedAddress: string;
  candidates: AddressRecord[];
  needsUrbanShowcaseConfirmation: boolean;
  coverageStatus: CoverageStatus;
  promoEligibility: PromoEligibility;
  technology: Technology | null;
  missingFields: string[];
  message: string;
}

export interface TariffPromotion {
  monthly_price_rub: number;
  activation_topup_rub: number;
  connect_by: string;
  duration_months: number | null;
  after_promo_tariff_id: string | null;
  after_promo_price_rub: number | null;
  new_subscriber_required: boolean | null;
  promo_code_required: boolean;
}

export interface RouterOffer {
  type: "purchase" | "purchase_or_rent" | "rent";
  price_rub: number | null;
  monthly_rent_rub?: number | null;
}

export interface RouterRecord {
  id: string;
  model: string;
  hardware_revision: string | null;
  wan_port_mbps: number | null;
  max_lan_port_mbps: number | null;
  wifi_standard: string | null;
  measured_routing_mbps: number | null;
  measured_wifi_mbps: number | null;
  offer: RouterOffer | null;
  requires_ont_for_pon: boolean;
  device_role: "router" | "ont";
  source: string;
  snapshot_date: string;
}

export interface RouterRequiredSpecs {
  minWanMbps: number;
  minLanMbps: number;
  recommendedWifi: string;
  requiresOnt: boolean;
  notes: string;
}

export interface RouterComparisonRow {
  label: string;
  required: string;
  current: string;
  match: "ok" | "limited" | "unknown";
}

export interface RouterCompatibilityResult {
  status: "compatible" | "limited" | "unknown";
  router: RouterRecord | null;
  routerModelInput: string | null;
  hardwareRevision: string | null;
  cableStatus: "ok" | "limited" | "unknown";
  cableLimitMbps: number | null;
  wifiStatus: "unknown" | "limited_by_wan";
  wifiStandard: string | null;
  requiresOnt: boolean;
  requiredSpecs: RouterRequiredSpecs;
  comparisonRows: RouterComparisonRow[];
  recommendedOnt: RouterRecord | null;
  recommendedRouters: RouterRecord[];
  unknownConditions: string[];
  explanation: string;
}

export interface ApplicationEquipmentItem {
  id: string;
  model: string;
  role: "router" | "ont";
  acquisitionType: "purchase" | "rent";
  priceRub: number | null;
}

export interface ApplicationSnapshot {
  snapshotDate: string;
  address: {
    id: string | null;
    text: string;
    zoneId: string | null;
    technology: Technology | null;
    coverageStatus: CoverageStatus;
    promoEligibility: PromoEligibility;
  };
  tariff: {
    id: string;
    name: string;
    type: "standard" | "promo";
    downloadMbps: number;
    periodDays: PeriodDays | null;
    paymentRub: number | null;
    advertisedFromMonthlyRub: number | null;
    connectionFeeRub: number | null;
    promotion: TariffPromotion | null;
    unknownConditions: string[];
  };
  router: {
    clientModel: string | null;
    hardwareRevision: string | null;
    cableStatus: "ok" | "limited" | "unknown";
    cableLimitMbps: number | null;
    wifiStatus: "unknown" | "limited_by_wan";
    requiresOnt: boolean;
    keepCurrentRouter?: boolean;
    customerProvidesLater?: boolean;
    ontMode: "buy" | "rent" | "client_has_ont" | null;
  };
  equipment: ApplicationEquipmentItem[];
  totalDueNowRub: number | null;
  totalEquipmentPurchaseRub: number;
  totalEquipmentMonthlyRub: number;
}

export interface SessionState {
  stage: "greeting" | "address" | "needs" | "tariff" | "router" | "summary" | "submitted";
  addressInput: Record<string, unknown> | null;
  resolvedAddress: AddressResolutionResult | null;
  needs: {
    usersCount: number | null;
    simultaneousCalls: boolean | null;
    highResVideo: boolean | null;
    largeDownloads: boolean | null;
    gaming: boolean | null;
    wantsPromo?: boolean | null;
    notes?: string | null;
  };
  selectedTariffId: string | null;
  selectedPeriodDays: PeriodDays | null;
  clientRouter: {
    model: string | null;
    hardware_revision: string | null;
    purchase_year: number | null;
    no_router?: boolean;
    skipped: boolean;
  } | null;
  routerCheck: RouterCompatibilityResult | null;
  keepCurrentRouter?: boolean;
  selectedEquipmentIds: string[];
  ontMode: "buy" | "rent" | "client_has_ont" | null;
  confirmed: boolean;
  lastApplicationId: string | null;
  lastCoverageRequestId: string | null;
}

export interface ChatSourceRef {
  id: string;
  path: string;
  headings: string[];
  line_start: number;
  line_end: number;
  snapshot_date: string;
}

export type ChatCard =
  | {
      type: "tariff";
      tariffId: string;
      name: string;
      tariffType: "standard" | "promo";
      status: "published" | "announced";
      downloadMbps: number;
      technology: Technology | null;
      periodDays: PeriodDays;
      paymentRub: number | null;
      paymentsRub: {
        days_30: number | null;
        days_90: number | null;
        days_180: number | null;
        days_365: number | null;
      };
      advertisedFromMonthlyRub: number | null;
      connectionFeeRub: number | null;
      promotion: TariffPromotion | null;
      promoStatus: "not_promo" | "applicable" | "ineligible_address" | "expired" | "requires_check";
      isAvailableForAddress: boolean;
      availabilityReason: string;
      unknownConditions: string[];
      tv: boolean | null;
      ivi: boolean | null;
      externalIp: boolean | null;
      recommended?: boolean;
    }
  | {
      type: "router_check";
      status: RouterCompatibilityResult["status"];
      routerModel: string | null;
      hardwareRevision: string | null;
      cableStatus: RouterCompatibilityResult["cableStatus"];
      cableLimitMbps: number | null;
      wifiStatus: RouterCompatibilityResult["wifiStatus"];
      wifiStandard: string | null;
      requiresOnt: boolean;
      requiredSpecs?: RouterRequiredSpecs;
      comparisonRows?: RouterComparisonRow[];
      recommendedOnt: RouterRecord | null;
      recommendedRouters: RouterRecord[];
      unknownConditions: string[];
      explanation: string;
    }
  | {
      type: "router_offer";
      routerId: string;
      model: string;
      deviceRole: "router" | "ont";
      wanPortMbps: number | null;
      maxLanPortMbps: number | null;
      wifiStandard: string | null;
      offer: RouterOffer | null;
      requiresOntForPon: boolean;
      source: string;
    }
  | {
      type: "application_summary";
      ontOffer?: RouterRecord | null;
      quoteVersion?: string | null;
      ready: boolean;
      missingFields: string[];
      warnings: string[];
      snapshot: ApplicationSnapshot | null;
    };

export interface ChatClientAction {
  type:
    | "select_tariff"
    | "select_period"
    | "toggle_equipment"
    | "set_ont_mode"
    | "keep_current_router"
    | "provide_router_later"
    | "prepare_application";
  tariffId?: string;
  periodDays?: PeriodDays;
  equipmentId?: string;
  selected?: boolean;
  ontMode?: "buy" | "rent" | "client_has_ont";
}

export interface ChatMessageRecord {
  id: string;
  role: "user" | "assistant";
  content: string;
  cards?: ChatCard[];
  sources?: ChatSourceRef[];
  actionRequired?: "none" | "open_application_form" | "open_coverage_form" | "clarify_address";
  created_at: string;
}

export interface ChatApiResponse {
  chatRevision?: string;
  recovery?: "applied" | "changed";
  addressDraft?: { input: Record<string, unknown>; formattedAddress: string } | null;
  degraded?: boolean;
  sessionId: string;
  reply: string;
  state: SessionState;
  cards: ChatCard[];
  sources: ChatSourceRef[];
  actionRequired: "none" | "open_application_form" | "open_coverage_form" | "clarify_address";
}

export interface Receipt {
  id: string;
  status: string;
}

export type ApplicationRecord = Receipt;
export type CoverageRequestRecord = Receipt;

export interface HandoffSummary {
  coverageStatus: CoverageStatus | null;
  technology: Technology | null;
  selectedTariffId: string | null;
  selectedPeriodDays: number | null;
  routerModel: string | null;
  routerStatus: string | null;
}
