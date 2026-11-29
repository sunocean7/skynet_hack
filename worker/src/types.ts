export interface Env {
  DB: D1Database;
  AI?: Ai;
  VECTORIZE?: VectorizeIndex;
  ASSETS?: Fetcher;
  LLM_PROVIDER?: string;
  LLM_MODEL?: string;
  LLM_BASE_URL?: string;
  LLM_API_KEY?: string;
  LLM_FALLBACK_MODEL?: string;
  DEMO_DATE_OVERRIDE?: string;
  ADMIN_TOKEN?: string;
}

export interface DailyMetricItem {
  day: string;
  chatsOpened: number;
  chatsEngaged: number;
  /** Distinct sessions offered an application or coverage form. */
  chatsReachedForm: number;
  applicationsSubmitted: number;
  coverageRequestsSubmitted: number;
  injectionsBlocked: number;
  /** Percentage of opened sessions offered a form. */
  checkoutRatePct: number;
  applicationConversionPct: number;
}

export interface BusinessMetricsReport {
  days: number;
  totalSessions: number;
  startedSelectionSessions: number;
  applicationsCount: number;
  coverageRequestsCount: number;
  conversionRate: number;
  chatsOpened: number;
  chatsEngaged: number;
  /** Distinct sessions offered an application or coverage form. */
  chatsReachedForm: number;
  injectionsBlocked: number;
  /** Percentage of opened sessions offered a form. */
  checkoutRatePct: number;
  applicationConversionPct: number;
  dailyBreakdown: DailyMetricItem[];
  eventsByType: Record<string, number>;
}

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
  district_metro_residential_complex_affect_catalog?: boolean;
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

export interface TariffRecord {
  id: string;
  zone_id: string;
  name: string;
  type: "standard" | "promo";
  status: "published" | "announced";
  download_mbps: number;
  technology: Technology | null;
  payments_rub: {
    days_30: number | null;
    days_90: number | null;
    days_180: number | null;
    days_365: number | null;
  };
  advertised_from_monthly_rub: number | null;
  promotion: TariffPromotion | null;
  tv: boolean | null;
  ivi: boolean | null;
  external_ip: boolean | null;
  availability_check: "address_check" | "promo_address_check";
  notes: string | null;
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

export interface KnowledgeSource {
  path: string;
  headings: string[];
  line_start: number;
  line_end: number;
}

export interface KnowledgeChunk {
  id: string;
  kind: "paragraph" | "table_row";
  snapshot_date: string;
  text: string;
  data: Record<string, unknown> | null;
  source: KnowledgeSource;
}

export interface KnowledgeSearchHit {
  chunk: KnowledgeChunk;
  score: number;
  matchedBy: "lexical" | "vector" | "hybrid";
}

export interface KnowledgeSearchResult {
  query: string;
  mode: "hybrid" | "lexical_fallback";
  hits: KnowledgeSearchHit[];
}

export interface AddressInput {
  infer_unique_locality?: boolean;
  region?: string | null;
  locality?: string | null;
  municipal_area?: string | null;
  street?: string | null;
  house?: string | null;
  building?: string | null;
  property_type?: PropertyType | null;
  urban_showcase_confirmed?: boolean;
}

export interface AddressResolutionResult {
  /** Names verified in the street directory. A suggestion needs an explicit reply from the customer. */
  canonicalStreet?: string;
  suggestedStreet?: string;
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

export interface NeedsProfile {
  requiredFeatures?: CatalogFeature[];
  usersCount: number | null;
  simultaneousCalls: boolean | null;
  highResVideo: boolean | null;
  largeDownloads: boolean | null;
  occasionalLargeDownloads?: boolean | null;
  fileUploads?: boolean | null;
  lightBrowsing?: boolean | null;
  gaming: boolean | null;
  wantsPromo?: boolean | null;
  notes?: string | null;
  monthlyBudgetRub?: number | null;
  simultaneousCallsCount?: number | null;
}

export interface EvaluatedTariff {
  tariff: TariffRecord;
  isAvailableForAddress: boolean;
  canOrderDirectly: boolean;
  availabilityReason: string;
  promoStatus: "not_promo" | "applicable" | "ineligible_address" | "expired" | "requires_check";
  selectedPeriodDays: PeriodDays;
  selectedPaymentRub: number | null;
  connectionFeeRub: number | null;
  unknownConditions: string[];
  explanationBullets: string[];
}

export interface OffersResult {
  zoneId: string;
  currentDateIso: string;
  availableTariffs: EvaluatedTariff[];
  unavailableTariffs: EvaluatedTariff[];
  recommendedPrimary: EvaluatedTariff | null;
  recommendedAlternative: EvaluatedTariff | null;
  recommendedShortlist: EvaluatedTariff[];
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

export interface RouterCheckInput {
  modelQuery?: string | null;
  hardwareRevision?: string | null;
  purchaseYear?: number | null;
  reportedWanMbps?: number | null;
  reportedLanMbps?: number | null;
  reportedPortMbps?: number | null;
  reportedWifi?: string | null;
  noRouter?: boolean;
  tariffSpeedMbps: number;
  technology?: Technology | null;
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

export interface ClientRouterInfo {
  model: string | null;
  hardware_revision: string | null;
  purchase_year: number | null;
  reported_wan_mbps?: number | null;
  reported_lan_mbps?: number | null;
  reported_port_mbps?: number | null;
  reported_lan_ports?: number | null;
  reported_free_lan_ports?: number | null;
  reported_wifi?: string | null;
  no_router?: boolean;
  skipped: boolean;
}

export type CatalogFeature = "tv" | "ivi" | "external_ip" | "static_ip";

/** Only public facets and catalogue identifiers; no customer text or contact details. */
export interface CatalogDiscussion {
  kind: "tariffs" | "routers" | "tv" | "services";
  features: CatalogFeature[];
  shownIds: string[];
  territoryIds?: string[];
  placeQuestion?: "district" | "installation" | "installation_district";
  hardwareRevision?: string;
  askedBundleChoice?: boolean;
  awaitingTvTariffName?: boolean;
  awaitingServiceTariffName?: boolean;
  estimate?: CatalogEstimate;
  promotionIds?: string[];
}

export interface CatalogEstimate {
  tariffIds: string[];
  serviceIds: string[];
  tariffPeriod: PeriodDays;
  servicePeriod: PeriodDays;
  standaloneIvi?: boolean;
  awaitingTariff?: boolean;
  awaitingService?: boolean;
  active?: boolean;
}

export interface SessionState {
  promotionSubscriber?: "existing" | "new";
  awaitingRephrase?: boolean;
  displayedOffers?: { addressId: string; tariffIds: string[]; period: PeriodDays; periodsById?: Record<string, PeriodDays> };
  speedComparison?: { addressId: string; tariffIds: string[] };
  lastBasketEstimate?: {
    addressId: string;
    tariffId: string;
    periodDays: PeriodDays;
    equipmentIds: string[];
    ontMode: "buy" | "rent" | "client_has_ont" | null;
  };
  generalConsultation?: boolean;
  awaitingRouterAge?: boolean;
  pendingAddressField?: "street" | "street_spelling" | "street_confirmation" | "house" | "building" | "locality" | "property_type" | null;
  catalogDiscussion?: CatalogDiscussion;
  equipmentChangePending?: boolean;
  requiresTariffConfirmation?: boolean;
  offeredCoverageForm?: boolean;
  /** Explicit router purchase, retained while choosing the internet tariff. Only a catalogue ID is stored. */
  chosenRouterPurchaseId?: string;
  pendingFormForOnt?: boolean;
  stage: "greeting" | "address" | "needs" | "tariff" | "router" | "summary" | "submitted";
  addressInput: AddressInput | null;
  resolvedAddress: AddressResolutionResult | null;
  needs: NeedsProfile;
  selectedTariffId: string | null;
  selectedPeriodDays: PeriodDays | null;
  clientRouter: ClientRouterInfo | null;
  routerCheck: RouterCompatibilityResult | null;
  keepCurrentRouter: boolean;
  selectedEquipmentIds: string[];
  ontMode: "buy" | "rent" | "client_has_ont" | null;
  pendingTerminalOrder?: { mode: "buy" | "rent" | "client_has_ont" | null; price?: number };
  confirmed: boolean;
  lastApplicationId: string | null;
  lastCoverageRequestId: string | null;
  previousReceiptId?: string | null;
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
    /** Receipts issued before the catalogue bundle was versioned do not have this field. */
    services?: { tv: boolean | null; ivi: boolean | null; externalIp: boolean | null };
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
    keepCurrentRouter: boolean;
    customerProvidesLater?: boolean;
    ontMode: "buy" | "rent" | "client_has_ont" | null;
  };
  equipment: ApplicationEquipmentItem[];
  totalEquipmentPurchaseRub: number;
  totalEquipmentMonthlyRub: number;
  totalDueNowRub: number | null;
}

export interface PreparedApplication {
  quoteVersion: string | null;
  ready: boolean;
  missingFields: string[];
  warnings: string[];
  snapshot: ApplicationSnapshot | null;
}

export interface ApplicationRecord {
  id: string;
  idempotency_key: string;
  session_id: string | null;
  address_id: string | null;
  address_text: string;
  tariff_id: string;
  period_days: PeriodDays | null;
  total_payment_rub: number | null;
  router_model: string | null;
  selected_equipment: ApplicationEquipmentItem[];
  snapshot: ApplicationSnapshot;
  customer_name: string;
  customer_phone: string;
  comment: string | null;
  status: string;
  created_at: string;
}

export interface CoverageRequestRecord {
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
      paymentsRub: TariffRecord["payments_rub"];
      advertisedFromMonthlyRub: number | null;
      connectionFeeRub: number | null;
      promotion: TariffPromotion | null;
      promoStatus: EvaluatedTariff["promoStatus"];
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
      requiredSpecs: RouterRequiredSpecs;
      comparisonRows: RouterComparisonRow[];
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
      quoteVersion: string | null;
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

export interface ChatTurnResult {
  modelDecision?: { provider: string; model: string; outcome: "accepted" | "invalid" | "unavailable" | "quota" };
  degraded?: boolean;
  reply: string;
  state: SessionState;
  cards: ChatCard[];
  sources: ChatSourceRef[];
  actionRequired: "none" | "open_application_form" | "open_coverage_form" | "clarify_address";
  analyticsEvents: Array<{ eventType: string; stage?: string; payload?: Record<string, unknown> }>;
}
