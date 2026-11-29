import { getCurrentDateIso, isPromoExpired, validCatalogDate } from "../domain/date.ts";
import { getRouterOffers, getRouterSpecs } from "../domain/routers.ts";
import { evaluateTariffForAddress, featureNames, fitsMonthlyBudget, getConnectionFeeRub, getPaymentForPeriod, tariffIncludesFeature } from "../domain/tariffs.ts";
import type {
  CatalogDiscussion, CatalogEstimate, CatalogFeature, ChatSourceRef, Env, SessionState, TariffRecord, ZoneRecord,
} from "../types.ts";
import { billingIntent, deviceMentions, namedTariffs, normalizeTariff, selectsTariff } from "./commercial-intents.ts";
import { readAddress, readTariffBudget } from "./language.ts";
import { addressQuestion, nextAddressField } from "./address-parser.ts";
import { interpretUtterance, type Utterance } from "./utterance.ts";
import { planTvAnswer, tvCatalogAnswer } from "./tv-catalog.ts";
import { separateTvPreference, tvContinuationIds, tvIntent, tvTerritory } from "./tv-intent.ts";
import { productFactAnswer } from "./product-facts.ts";
import { catalogFacts, equipmentFact } from "../rag/catalog-facts.ts";
import { serviceCatalogAnswer } from "./service-catalog.ts";
import { asksServiceEstimate, serviceEstimateAnswer } from "./quote-question.ts";
import { ambiguousDistrict, asksConnectionFee, asksRegionalPrice, compareTariffs, connectionFeeAnswer, featureDetail, placeReply, promotionTerms, regionalPrice, requestedTerritories,
  tariffLine, territories, type PublicTariff } from "./tariff-consultation.ts";

type CatalogAnswer = { reply: string; sources: ChatSourceRef[]; discussion: CatalogDiscussion; asksForAddress?: boolean };

const features: Record<CatalogFeature, RegExp> = {
  tv: /(?<![а-яa-z])(?:тв|tv|iptv)(?![а-яa-z])|телевидени|телеканал|(?<!радио)канал(?:ы|ов|ами|а)?(?![а-я])/u,
  ivi: /(?<![а-яa-z])(?:иви|ivi)(?![а-яa-z])/u,
  external_ip: /(?:внешн|бел|публичн)[а-я]*\s+(?:ip|айпи|ип)(?![а-яa-z])/u,
  static_ip: /(?:статическ|постоянн)[а-я]*\s+(?:ip|айпи|ип)(?![а-яa-z])/u,
};
const featureKeys = Object.keys(features) as CatalogFeature[];

const purchase = /(?:^|\s)(?:беру|выбираю|оформляю|оформи(?:те)?|согласен|подключите|добавьте|замените|оставляю)\s|(?:хочу|давайте)\s+(?:оформить|взять|подключиться)|отправ[а-я]* заявк/u;
const catalogList = /(?:каки[еех]|какой|назовите|перечисли|покаж[иате]*|список|каталог|ассортимент).{0,32}(?:тариф|пакет|предложени|вариант|акци|план)|(?:тариф|вариант|пакет|предложени)[а-я ]{0,20}(?:есть|бывают|предлагаете)|(?:расскажи[а-я]*|хочу узнать|интересу[а-я]*) (?:о |про )?(?:ваш[а-я]* )?тариф/u;
const equipmentList = /(?:каки[еех]|какой|покаж[иате]*|список|каталог|цен[аы]|стоимост|сколько сто[яи]т|продаете).{0,28}(?:роутер|маршрутизатор)|(?:роутер|маршрутизатор)[а-я\s]{0,24}(?:у вас есть|продаете|предлагаете|в продаже|в каталоге)/u;
const refersBack = /(?:^|\s)(?:из них|для них|у них|на них|он|она|они|его|него|них|эти|этих|там|такой|таких|этот|этом|другие|остальн[а-я]+|еще|перв[а-я]+|втор[а-я]+|трет[а-я]+|последн[а-я]+)(?=$|[\s.,?!])|а сколько|что входит|какая цена|какая скорость|подробнее|что дешевле/u;
const infoRequest = /\?|(?:^|\s)(?:есть ли|входит|включ[еа]н|сколько|каки[еех]|какой|какая|нужен|нужны|хочу|интересу[а-я]+|можно ли|покаж[а-я]*|расскаж[а-я]*|подскаж[а-я]*|доступен|доступна)(?:\s|$)/u;

function featurePreferences(text: string): Map<CatalogFeature, boolean> {
  const changes = new Map<CatalogFeature, boolean>();
  for (const clause of text.split(/[.;!]|\s+но\s+|,\s*(?=(?:а |но |зато |мне |теперь |больше |можно |не нужно|можем |готов|сколько |како|каки))/u)) {
    if (/\?|(?:^|\s)(?:если|ли|сколько|какие|какой|на каких)(?:\s|$)/u.test(clause)) continue;
    const positive = /обязател|нуж(?:ен|на|но|ны)|важн[оаы]|требуется|хочу (?:тариф|интернет|иви|тв)|только (?:тариф.{0,15})?с /u.test(clause);
    const withdraw = /(?<![а-я])не\s*(?:обязател|нуж|важн|требуется)|без\s+(?:тв|телевидения|иви|ivi|(?:внешнего|статического) ip)|откажусь|(?:можно|обой[дт]|готов).{0,12}без/u.test(clause);
    const notWithout = /без .{0,32}(?:не подходит|не подойдет|не рассматриваю|не устроит)|(?:не хочу|не подбирайте|не рассматриваю).{0,25}без/u.test(clause);
    if (!positive && !withdraw && !notWithout) continue;
    for (const key of featureKeys) {
      if (!features[key].test(clause)) continue;
      changes.set(key, !withdraw || notWithout);
    }
  }
  return changes;
}

/** A catalogue inquiry is read-only. Store a requirement only when the customer expresses a firm preference. */
export function withCatalogRequirements(state: SessionState, utterance: string | Utterance): SessionState {
  const { statements: text } = typeof utterance === "string" ? interpretUtterance(utterance) : utterance;
  if (separateTvPreference(text)) return state;
  const namedBudget = readTariffBudget(text);
  if (namedBudget === undefined && !featureKeys.some(key => features[key].test(text))) return state;
  const old = state.needs.requiredFeatures ?? [];
  const required = new Set(old);
  for (const [key, include] of featurePreferences(text)) {
    if (include) required.add(key);
    else required.delete(key);
  }
  if ((namedBudget === undefined || namedBudget === state.needs.monthlyBudgetRub) &&
      old.length === required.size && old.every(feature => required.has(feature))) return state;
  return { ...state, needs: { ...state.needs, ...(namedBudget !== undefined ? { monthlyBudgetRub: namedBudget } : {}),
    requiredFeatures: featureKeys.filter(f => required.has(f)) },
    confirmed: false, displayedOffers: undefined };
}



function positionInList(text: string): number | "last" | undefined {
  const word = text.match(/(?:^|\s)(перв|втор|трет|последн)[а-я]*(?=$|[\s.,?!])/u)?.[1];
  return word === "последн" ? "last" : word ? ["перв", "втор", "трет"].indexOf(word) : undefined;
}

function referencedIds(discussion: CatalogDiscussion, text: string): string[] {
  const pos = positionInList(text);
  if (pos === undefined) return discussion.shownIds;
  const id = discussion.shownIds.at(pos === "last" ? -1 : pos);
  return id ? [id] : [];
}

export async function publicTariffs(env: Env): Promise<PublicTariff[]> {
  const rows = await env.DB.prepare(
    "SELECT t.raw_json, z.raw_json AS zone_json, c.id, c.source_path AS path, c.headings_json, c.line_start, c.line_end, c.snapshot_date " +
    "FROM tariffs t JOIN zones z ON z.id=t.zone_id LEFT JOIN rag_chunks c ON c.source_path='TARIFS_RAG.md' AND json_extract(c.data_json, '$.tariff_id')=t.id " +
    "ORDER BY t.zone_id, t.type DESC, t.download_mbps, t.id",
  ).all<Omit<ChatSourceRef, "headings"> & { raw_json: string; zone_json: string; headings_json: string }>();
  return rows.results.map(({ raw_json, zone_json, headings_json, ...source }) => ({
    ...JSON.parse(raw_json) as TariffRecord,
    zone: JSON.parse(zone_json) as ZoneRecord,
    source: source.id ? { ...source, headings: JSON.parse(headings_json) as string[] } : null,
  }));
}

// Show at least one example for each applicable territory before filling the remaining space.
function samplePlans(plans: PublicTariff[], limit: number): PublicTariff[] {
  const seen = new Set<string>();
  const first: PublicTariff[] = [], rest: PublicTariff[] = [];
  for (const plan of plans) {
    (seen.has(plan.zone_id) ? rest : first).push(plan);
    seen.add(plan.zone_id);
  }
  return [...first, ...rest].slice(0, limit);
}

export async function answerCatalogQuestion(env: Env, state: SessionState, text: string): Promise<CatalogAnswer | null> {
  const last = state.catalogDiscussion;
  const previous = last?.estimate;
  const estimate: CatalogEstimate = previous ? {...previous} : {
    tariffIds: state.selectedTariffId ? [state.selectedTariffId] : last?.kind === "tariffs" ? last.shownIds : [],
    serviceIds: last?.kind === "tv" || last?.kind === "services" ? last.shownIds : [],
    tariffPeriod: state.selectedPeriodDays ?? 30, servicePeriod: 30,
  };
  const named = namedTariffs(text);
  const periods = billingIntent(text).periods;
  const justIvi = /иви|ivi/u.test(text) && !/медиа|пакет|телевидени|телеканал|(?<![а-я])тв(?![а-я])/u.test(text);
  if (asksServiceEstimate(text, state)) {
    const zones = requestedTerritories(text, state);
    const plans = (await publicTariffs(env)).filter(p => zones.includes(p.zone_id) && p.status === "published" &&
      !isPromoExpired(p.promotion?.connect_by, getCurrentDateIso(env)) &&
      (named.length ? named.includes(normalizeTariff(p.name)) : estimate.tariffIds.includes(p.id)));
    estimate.tariffIds = plans.map(p => p.id);
    const facts = (await catalogFacts(env, "service_id", "", true)).filter(r => {
      const name = r.data["Название"] ?? r.data["Подписка"] ?? r.data["Тариф"] ?? r.data["Дополнительный пакет ТВ"];
      return typeof name === "string" && text.includes(name.toLowerCase()) && !String(r.data.service_id).startsWith("business");
    });
    if (facts.length) {
      estimate.serviceIds = facts.map(r => String(r.data.service_id));
      estimate.standaloneIvi = false;
    } else if (justIvi) {
      estimate.standaloneIvi = true;
      estimate.serviceIds = [];
    }
    if (state.catalogDiscussion?.estimate?.awaitingTariff && named.length)
      estimate.tariffPeriod = periods[0] ?? estimate.tariffPeriod;
    const termRequest = /(?:за|на) (?:\d+ (?:дн|ден|месяц)|год|квартал|полгода)/u;
    if (termRequest.test(text) && !previous?.awaitingTariff) {
      const serviceNames = facts.map(r => String(r.data["Название"] ?? r.data["Подписка"] ?? r.data["Тариф"] ?? r.data["Дополнительный пакет ТВ"]).toLowerCase());
      for (const part of text.split(/[,;+]|\s+(?:и|плюс|а)\s+/u)) {
        if (!termRequest.test(part)) continue;
        const term = billingIntent(part).periods[0];
        if (!term) continue;
        const serviceTerm = /пакет|подписк|антивирус|телефони/u.test(part) || serviceNames.some(n => part.includes(n));
        const internetTerm = namedTariffs(part).length > 0 || /интернет(?:[ау]?)(?=\s|$)/u.test(part);
        if (internetTerm || !serviceTerm) estimate.tariffPeriod = term;
        if (serviceTerm || !internetTerm) estimate.servicePeriod = term;
      }
    }
    return serviceEstimateAnswer(env, estimate, plans);
  }
  const answer = await answerCatalogItem(env, state, text);
  if (!answer || answer.discussion.kind === "routers") return answer;
  const discussion = answer.discussion;
  if (discussion.kind === "tariffs" && discussion.shownIds.length) {
    estimate.tariffPeriod = periods[0] ?? (discussion.shownIds.some(id => estimate.tariffIds.includes(id)) ? estimate.tariffPeriod : state.selectedPeriodDays ?? 30);
    estimate.tariffIds = discussion.shownIds;
    if (justIvi && !estimate.serviceIds.length) estimate.standaloneIvi = true;
  } else if (discussion.kind === "tv" || discussion.kind === "services") {
    estimate.servicePeriod = periods[0] ?? (discussion.shownIds.some(id => estimate.serviceIds.includes(id)) ? estimate.servicePeriod : 30);
    estimate.standaloneIvi = justIvi;
    estimate.serviceIds = estimate.standaloneIvi ? [] : discussion.shownIds;
    if (named.length) estimate.tariffIds = (await publicTariffs(env)).filter(p => named.includes(normalizeTariff(p.name)) && requestedTerritories(text, state).includes(p.zone_id)).map(p => p.id);
  }
  estimate.active = false;
  estimate.awaitingService = false;
  estimate.awaitingTariff = false;
  return {...answer, discussion: {...discussion, estimate}};
}

async function answerCatalogItem(env: Env, state: SessionState, text: string): Promise<CatalogAnswer | null> {
  const previous = state.catalogDiscussion;
  const otherSubject = /сто[ия]т подключение|цен[ауы] подключени|стоимость подключени|(?:оплат|платеж).{0,16}(?:карт|списа)|как оформ|мастер|заявк|растор|отключ|оператор/u.test(text);
  const place = placeReply(text, previous);
  const pointsToCards = /(?:в|на|у) (?:нем|них|обоих|него|эт[ои]х|этом)|(?:этот|эти) тариф|там|из них/u.test(text);
  const follow = Boolean(previous && (place || !otherSubject && (pointsToCards || refersBack.test(text)) && (infoRequest.test(text) || text.split(" ").length <= 6)));
  if (selectsTariff(text) || purchase.test(text) || /(?<![а-я])(?:дом|корпус|д\.)\s*\d/u.test(text)) return null;
  const destination = readAddress(text, { ...state, addressInput: null });
  if (destination?.street && destination.house) return null;
  if (/(?:wi-?fi|вай-?фай|роутер).{0,20}канал|канал.{0,20}(?:wi-?fi|вай-?фай|роутер)/u.test(text)) return null;
  const specification = await productFactAnswer(env, state, text);
  if (specification) return specification;
  const zones = requestedTerritories(text, state);
  const named = namedTariffs(text);
  if (zones.length === 1 && state.resolvedAddress?.coverageStatus !== "demo_confirmed" && asksRegionalPrice(text) && !ambiguousDistrict(text)) {
    const ceiling = readTariffBudget(text);
    const quote = regionalPrice(text, zones[0], await publicTariffs(env), ceiling === undefined ? state.needs.monthlyBudgetRub : ceiling);
    if (quote) return quote;
  }
  const service = await serviceCatalogAnswer(env, text, previous, async () => {
    const ids = named.length ? null : state.selectedTariffId ? [state.selectedTariffId] : previous?.kind === "tariffs" ? previous.shownIds : [];
    return (await publicTariffs(env)).filter(plan => zones.includes(plan.zone_id) && (ids ? ids.includes(plan.id) : named.includes(normalizeTariff(plan.name))));
  });
  if (service) return service;
  const fee = asksConnectionFee(text) && !/тв|телевиден|иви|роутер|терминал/u.test(text) || place && !!previous?.placeQuestion?.startsWith("installation");
  if (fee && zones.length && !ambiguousDistrict(text)) return connectionFeeAnswer(env, zones);

  const shopping = /(?:цен[ауые]|сколько стоит|прайс|в каталоге|в продаже|прода[еюст]|можно (?:у вас )?купить)/u.test(text);
  const devices = shopping ? deviceMentions(text).filter(m => !/^m\d+$/u.test(m.value) ||
    /cudy|deco|роутер|маршрутизатор|m3000|(?<![a-zа-я\d])m4(?!\d)/u.test(text)) : [];
  if (equipmentList.test(text) || devices.length || (follow && previous?.kind === "routers" && !/тариф|пакет/u.test(text))) {
    // Installation, compatibility and the customer's own equipment use the hardware flow.
    if (/поставить|разместить|установить|подойдет|потянет|мой роутер|моего роутера|по wi-?fi/u.test(text)) return null;
    const inventory = await getRouterOffers(env.DB, 0);
    const itemIds = devices.length
      ? (await Promise.all(devices.map(m => getRouterSpecs(env.DB, m.value)))).flatMap(r => r ? [r.id] : [])
      : follow && previous?.kind === "routers" ? referencedIds(previous, text) : null;
    let shown = inventory.filter(r => !itemIds || itemIds.includes(r.id));
    if (/дешевле|недорог|сам[а-я]* дешев/u.test(text)) shown = shown.slice(0, 1);
    const reply = shown.length ? "В каталоге SkyNet:\n" + shown.map(r => "• " + r.model +
      (r.offer?.price_rub != null ? " — " + r.offer.price_rub + " ₽" : "") + (shown.length === 1 && r.wan_port_mbps ? ", порт WAN до " + r.wan_port_mbps + " Мбит/с" : "")).join("\n") :
      "Для этой модели нет подтверждённой цены в каталоге роутеров SkyNet. Могу показать модели, которые там перечислены.";
    const rows = await Promise.all(shown.map(r => equipmentFact(env, r.id)));
    return { reply, sources: rows.flatMap((row, i) => row && row.data["Цена покупки, ₽"] === shown[i].offer?.price_rub ? [row.source] : []),
      discussion: { kind: "routers", features: [], shownIds: shown.map(r => r.id) } };
  }

  const composition = /что (?:именно |там |в нем |в них )*(?:входит|включено|есть)|состав тарифа/u.test(text);
  const staticFollow = previous?.features.includes("external_ip") && /^(?:а |он |а он )?(?:постоянный|статический)[?! .]*$/u.test(text);
  const referenced = featureKeys.filter(key => features[key].test(text) || key === "static_ip" && staticFollow);
  const tv = tvIntent(text, state);
  const speech = interpretUtterance(text);
  const preferences = referenced.length && !tv.separate ? featurePreferences(speech.statements) : new Map<CatalogFeature, boolean>();
  const requested = referenced.filter(key => preferences.get(key) !== false || features[key].test(speech.enquiry));
  if (!speech.enquiry && preferences.size && [...preferences.values()].every(include => !include)) {
    const withdrawn = [...preferences.keys()].map(key => featureNames[key]).join(" и ");
    return { reply: withdrawn + " больше не является обязательным условием подбора. Могу подобрать тариф по скорости и цене.",
      sources: [], discussion: { kind: "tariffs", features: state.needs.requiredFeatures ?? [], shownIds: [] } };
  }
  const list = catalogList.test(text);
  const personal = /по (?:нашему|моему) адресу|для (?:нашего|моего) дома|у меня дома/u.test(text);
  const wantsFeatures = requested.length > 0 && (infoRequest.test(text) || list ||
    text.split(" ").length <= 5 || /тариф|пакет|включ|вход/u.test(text));
  const givesTvPlanName = previous?.awaitingTvTariffName && named.length > 0 && !/сколько|цен[уаы]|плат[еиж]|сравн|перейти|подключ|оформ/u.test(text);
  if (givesTvPlanName) {
    const zoneIds = requestedTerritories(text, state);
    const records = (await publicTariffs(env)).filter(p => zoneIds.includes(p.zone_id) && named.includes(normalizeTariff(p.name)));
    if (records.length) return planTvAnswer(env, records.map(p => p.id), previous.features.map(key => featureNames[key].toLowerCase()).join(" и "));
  }
  const bundle = tv.internet || named.length > 0;
  const ipQuestion = requested.some(key => key === "static_ip" || key === "external_ip");
  const discussedPlans = previous?.kind === "tariffs" && previous.shownIds.length ? previous.shownIds : [];
  const pointsToInternet = discussedPlans.length > 0 && !list && (pointsToCards || composition || staticFollow || /^а (?:иви|ivi|тв|внешний ip|статический ip)[ ?!]*$/u.test(text));
  if (tv.personalPlan && !ipQuestion && !pointsToInternet) return planTvAnswer(env, state.selectedTariffId ? [state.selectedTariffId] : [], text);
  const nextTv = previous?.kind === "tv" && !otherSubject && (follow || tv.follow || list);
  if (!bundle && !pointsToInternet && (tv.subscription || nextTv && !tv.direct) && (!personal || tv.separate) && !ipQuestion) {
    const scopedIds = nextTv ? tvContinuationIds(text, previous!, referencedIds(previous!, text)) : undefined;
    const ambiguousBundle = !!nextTv && list && !requested.length && !/тв|телев|пакет/u.test(text);
    let bundleExamples: PublicTariff[] | undefined;
    if (ambiguousBundle && !previous?.askedBundleChoice && previous?.features.includes("ivi")) {
      const today = getCurrentDateIso(env);
      const home = state.resolvedAddress?.coverageStatus === "demo_confirmed" ? state.resolvedAddress : null;
      const plans = (await publicTariffs(env)).filter(plan => {
        if (plan.status !== "published" || !zones.includes(plan.zone_id) ||
            !tariffIncludesFeature(plan, "tv") || !tariffIncludesFeature(plan, "ivi")) return false;
        if (plan.type === "promo" && (!validCatalogDate(plan.promotion?.connect_by) ||
            isPromoExpired(plan.promotion.connect_by, today) ||
            (plan.promotion.new_subscriber_required && state.promotionSubscriber === "existing"))) return false;
        if (!home) return true;
        const quote = evaluateTariffForAddress({ tariff: plan, zone: home.zone, resolution: home, periodDays: 30, currentDateIso: today });
        return plan.zone_id === home.zoneId && quote.isAvailableForAddress && (plan.type === "standard" || quote.promoStatus === "applicable");
      });
      bundleExamples = samplePlans(plans, 2);
    }
    const answer = await tvCatalogAnswer(env, text, { scopedIds, list: list || !!nextTv || /пакеты|подписки|варианты|сравни|разниц|отлич/u.test(text),
      wantsIvi: requested.includes("ivi") || !!nextTv && previous!.features.includes("ivi"),
      territory: tvTerritory(text, state) ?? (zones.length && !zones.includes("spb-apartment") ? "region" : undefined),
      ambiguousBundle, bundleExamples: bundleExamples?.map(plan => "«" + plan.name + "» (" + territories[plan.zone_id].toLowerCase() + ")"),
      previouslyAsked: nextTv ? previous?.askedBundleChoice : false });
    return { ...answer, sources: [...answer.sources, ...(bundleExamples ?? []).flatMap(plan => plan.source ? [plan.source] : [])],
      discussion: { ...answer.discussion, territoryIds: zones } };
  }
  const tariffFollow = follow && previous?.kind === "tariffs";
  const covered = state.resolvedAddress?.coverageStatus === "demo_confirmed" &&
    zones.includes(state.resolvedAddress.zoneId ?? "");
  const switchToBundle = bundle && previous?.kind === "tv" && /вместе|второе|общий тариф|в одном|комплект|(?:а )?с интернетом/u.test(text);
  const comparing = named.length > 1 || /сравн|разниц|отлич|переплач|доплат|выгодн|что (?:лучше|дешевле)|между/u.test(text);
  const scopedPromo = named.some(id => /^(?:хочу|промо)/u.test(id));
  const asksSnapshot = /актуальн|на (?:какую|какой) (?:дату|день)|когда.{0,14}(?:обнов|провери)|дата (?:проверки|среза|обновления)/u.test(text);
  const namedInquiry = !personal && named.length > 0 && (!covered || named.length > 1 || scopedPromo || asksSnapshot) &&
    (comparing || composition || asksSnapshot || /цен|стоим|стоит|плат|сколько|скорост|входит|включ|состав|расскаж|лучше|услови|акци|подключ|промо/u.test(text));
  if (!fee && !pointsToInternet && !wantsFeatures && !tariffFollow && !switchToBundle && !namedInquiry && (!list || covered || personal)) return null;
  if (!wantsFeatures && /роутер|растор|отключ|оператор/u.test(text)) return null;
  if (!wantsFeatures && (state.selectedTariffId && /предоплат|взнос|за год|за квартал|на год|на квартал/u.test(text))) return null;
  if (ambiguousDistrict(text) && !covered)
    return { reply: "Вы имеете в виду Выборгский район Петербурга или Ленинградской области? Для них действуют разные тарифы.",
      sources: [], discussion: { kind: "tariffs", features: requested, shownIds: [], placeQuestion: fee ? "installation_district" : "district",
        territoryIds: [...new Set([...zones, ...(zones.includes("vyborg-apartment") ? ["spb-apartment"] : [])])] } };
  if (!zones.length) return { reply: "Для этой территории и типа жилья нет подтверждённой тарифной зоны. Для квартир областная М-серия опубликована для Выборга и Выборгского района Ленобласти. Какой населённый пункт, улицу и дом проверить?",
    sources: [], discussion: { kind: "tariffs", features: requested, shownIds: [] } };

  const interests = requested.length ? requested : tariffFollow || switchToBundle ? previous!.features : [];
  const filters = [...new Set([...interests, ...(named.length ? [] : state.needs.requiredFeatures ?? [])])];
  const position = positionInList(text);
  const scopedIds = !named.length && discussedPlans.length && (pointsToInternet || tariffFollow &&
    (position !== undefined || !requested.length && !list)) ? referencedIds(previous!, text) : null;
  const today = getCurrentDateIso(env);
  const requestedPeriod = billingIntent(text).periods[0];
  const period = requestedPeriod ?? state.selectedPeriodDays ?? 30;
  const budget = readTariffBudget(text) ?? (named.length ? null : state.needs.monthlyBudgetRub);
  const allPlans = await publicTariffs(env);
  const catalog = allPlans.filter(plan => zones.includes(plan.zone_id) && plan.status === "published" && !isPromoExpired(plan.promotion?.connect_by, today));
  let pool = catalog.filter(plan => (!named.length || named.includes(normalizeTariff(plan.name))) && (!scopedIds || scopedIds.includes(plan.id)));
  if (covered && zones.includes(state.resolvedAddress!.zoneId!)) {
    pool = pool.filter(plan => {
      const quote = evaluateTariffForAddress({ tariff: plan, zone: state.resolvedAddress!.zone, resolution: state.resolvedAddress,
        periodDays: period, currentDateIso: today });
      return quote.isAvailableForAddress && (plan.type === "standard" || quote.promoStatus === "applicable");
    });
  }
  const featureLabel = filters.map(f => featureNames[f]).join(" и ");
  if (pool.length && named.length === 1 && requested.includes("tv") && requested.includes("ivi") && requested.length === 2 &&
      pool.every(plan => tariffIncludesFeature(plan, "tv") && !tariffIncludesFeature(plan, "ivi")) &&
      /вход[яи]т|включ[еа]н|в состав|есть ли|(?:есть|будет) (?:ли )?(?:тв|иви|ivi)|сколько.{0,14}канал/u.test(text) &&
      !/цен[ауые]|руб|сто[ия]т|плат|дороже|дешевле|подобрать|подберите|сколько(?![^?]{0,15}канал)|\d+\s*(?:дней|дня|мес)/u.test(text))
    return planTvAnswer(env, pool.map(plan => plan.id), text);
  if (!requested.length && !list && /без (?:телевидения|тв|иви|ivi)|(?:тв|телевидение|иви).{0,9}не нуж/u.test(text))
    return { reply: "Отдельная скидка за отказ от ТВ или Иви в каталоге не указана. Можно подобрать интернет по скорости и цене.",
      sources: [], discussion: { kind: "tariffs", features: [], shownIds: [] } };
  const excludePromos = /без (?:акци|скид|промо)|обычн[а-я]* тариф/u.test(text);
  const onlyPromos = !excludePromos && /акци|скидк|промо/u.test(text);
  // An inquiry about named cards (including ambiguous names like М-100) needs evidence
  // for every candidate. Only a search for suitable plans should remove non-matches.
  const cardInquiry = named.length > 0 || !!scopedIds && (position !== undefined || !!pointsToInternet &&
    (requested.length > 0 || composition || comparing));
  const matches = cardInquiry ? pool : pool.filter(plan => filters.every(key => tariffIncludesFeature(plan, key)) &&
    fitsMonthlyBudget(plan, period, budget) &&
    (!onlyPromos || plan.type === "promo") && (!excludePromos || plan.type === "standard"));
  matches.sort((a, b) => zones.indexOf(a.zone_id) - zones.indexOf(b.zone_id));
  const cheapest = /недорог|дешев|минимальн[а-я]* цен/u.test(text);
  const months = { 30: 1, 90: 3, 180: 6, 365: 12 }[period];
  const compareCost = (plan: TariffRecord) => plan.promotion?.monthly_price_rub ??
    (getPaymentForPeriod(plan, period) ?? Infinity) / months;
  if (cheapest) matches.sort((a, b) => compareCost(a) - compareCost(b));
  const selected = cardInquiry ? matches : cheapest ? matches.slice(0, 1) : samplePlans(matches, 4);
  const displayOrder = zones.flatMap(zone => selected.filter(plan => plan.zone_id === zone));
  const territoryIds = named.length && displayOrder.length ? [...new Set(displayOrder.map(plan => plan.zone_id))] : zones;
  const discussion: CatalogDiscussion = { kind: "tariffs", features: filters, shownIds: displayOrder.map(plan => plan.id), territoryIds };
  if (!selected.length) {
    const nameMatches = allPlans.filter(p => named.includes(normalizeTariff(p.name)));
    const expired = nameMatches.filter(p => zones.includes(p.zone_id) && isPromoExpired(p.promotion?.connect_by, today));
    if (expired.length) return { reply: expired.map(p => "«" + p.name + "»: срок подключения по акции истёк " + p.promotion!.connect_by + ". Новых условий в каталоге нет.").join("\n"),
      sources: expired.flatMap(p => p.source ? [p.source] : []), discussion };
    if (nameMatches.length && !nameMatches.some(p => zones.includes(p.zone_id))) {
      const where = [...new Set(nameMatches.map(p => territories[p.zone_id]))].join(", ");
      return { reply: "Для указанной территории этот тариф не подтверждён. Карточка «" + nameMatches[0].name + "» относится к другой зоне: " + where + ".",
        sources: nameMatches.flatMap(p => p.source ? [p.source] : []), discussion };
    }
    const unavailable = covered && named.length ? catalog.filter(p => named.includes(normalizeTariff(p.name))) : [];
    if (unavailable.length) {
      const lines = ["По этому дому предложение не подтверждено. Справочно, в публичной карточке указано:"];
      lines.push(...unavailable.map(p => tariffLine(p, period)), ...promotionTerms(unavailable, text, today));
      return { reply: lines.join("\n"), sources: unavailable.flatMap(p => p.source ? [p.source] : []), discussion };
    }
    if (onlyPromos && !filters.length && budget == null) return { reply: "Для этой территории и типа дома в каталоге нет подтверждённой действующей акции. Можно сравнить обычные тарифы или проверить точный адрес.",
      sources: [], discussion };
    const scope = named.length && pool.length ? " на тарифе «" + pool[0].name + "»" : covered ? " среди предложений для вашего дома" : " в подходящих тарифах каталога";
    return { reply: budget != null ? "В каталоге не нашёл тариф с этими условиями в пределах " + budget + " ₽/мес. за выбранный срок." :
      featureLabel ? featureLabel + " — включение" + scope + " не подтверждено." + (filters.includes("static_ip") ? " Внешний IP и постоянный IP — разные условия. В карточках есть сведения о внешнем IP, постоянство адреса нужно уточнить отдельно." : " Могу проверить другой тариф.") :
      "В подходящих тарифах каталога такого варианта не нашёл. Уточните название тарифа.",
    sources: named.length ? pool.flatMap(plan => plan.source ? [plan.source] : []).slice(0, 2) : [], discussion };
  }
  const details: CatalogFeature[] = !cardInquiry ? [] : requested.length ? requested :
    composition || comparing ? ["tv", "ivi", "external_ip"] : [];
  const lines = [featureLabel && !cardInquiry ? "Тарифы, где в составе указаны " + featureLabel + ":" : "По карточкам тарифов SkyNet:"];
  const includeInstallation = displayOrder.length > 0 && (named.length > 0 || displayOrder.every(plan => plan.zone.property_type === "private_house"));
  const feeRows = includeInstallation && displayOrder.some(plan => plan.zone.property_type === "private_house") ?
    await catalogFacts(env, "Параметр", "Разовый платёж за подключение частного дома") : [];
  const sources = selected.flatMap(plan => plan.source ? [plan.source] : []);
  for (const zone of zones) {
    const plans = displayOrder.filter(plan => plan.zone_id === zone);
    if (plans.length) {
      lines.push(territories[zone] + ":\n" + plans.map(plan => "• " + tariffLine(plan, period) +
        (details.length ? ". " + details.map(f => featureDetail(plan, f)).join(" ") : "")).join("\n"));
      const fee = getConnectionFeeRub(plans[0].zone, period);
      if (fee != null && includeInstallation) {
        const term = feeRows.find(row => row.data["Область применения"] === zone);
        const perPeriod = typeof plans[0].zone.connection_fee_rub === "object";
        const termDetails = term && perPeriod && !requestedPeriod ? String(term.data["Значение"]) : null;
        lines.push("Разово за подключение дома — " + (termDetails ?? fee + " ₽ сверх тарифа."));
        if (term) sources.push(term.source);
      }
    }
  }
  if (named.some(name => !displayOrder.some(p => normalizeTariff(p.name) === name)))
    lines.push("В этом списке подтверждена только часть названных тарифов. Для полного сравнения нужна карточка каждого варианта.");
  if (zones.includes("vyborg-private") && zones.includes("vyborg-apartment") && /малоэтаж|частн[а-я]* дом/u.test(text) && named.length &&
      displayOrder.every(p => p.zone_id === "vyborg-apartment")) {
    const local = catalog.find(p => p.zone_id === "vyborg-private" && p.type === "standard");
    if (local) {
      lines.push("Если это квартира в малоэтажном многоквартирном доме, её проверяют по квартирной линейке. Для отдельного частного дома в Выборгском районе действует линейка «Кантри». Например, " + tariffLine(local, period) + ".");
      const fee = getConnectionFeeRub(local.zone, period);
      if (fee != null) lines.push("Разово за подключение частного дома — " + fee + " ₽ сверх тарифа.");
      if (local.source) sources.push(local.source);
    }
  }
  if (comparing) lines.push(...compareTariffs(displayOrder, period));
  lines.push(...promotionTerms(displayOrder, text, today));
  if (asksSnapshot) {
    const dates = [...new Set(sources.map(s => s.snapshot_date).filter(Boolean))];
    if (dates.length) lines.push("Дата проверки опубликованных условий: " + dates.join(", ") + ".");
  }
  const asksForAddress = !covered && (!state.resolvedAddress || !!nextAddressField(state.resolvedAddress));
  if (asksForAddress) lines.push(state.resolvedAddress ? addressQuestion(state) : "Для проверки по вашему дому напишите город, улицу и номер дома.");
  if (filters.includes("external_ip") && /статическ/u.test(text)) lines.push("Каталог подтверждает внешний IP. Условие о постоянном адресе нужно уточнить отдельно.");
  return { reply: lines.join("\n"), sources, discussion, asksForAddress };
}
