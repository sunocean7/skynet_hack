import { getCurrentDateIso, isPromoExpired } from "../domain/date.ts";
import { getRouterOffers, getRouterSpecs } from "../domain/routers.ts";
import { evaluateTariffForAddress, featureNames, fitsMonthlyBudget, getConnectionFeeRub, getPaymentForPeriod, tariffIncludesFeature } from "../domain/tariffs.ts";
import type {
  CatalogDiscussion, CatalogFeature, ChatSourceRef, Env, PeriodDays, SessionState, TariffRecord, ZoneRecord,
} from "../types.ts";
import { billingIntent, deviceMentions, namedTariffs, normalizeTariff, selectsTariff } from "./commercial-intents.ts";
import { readAddress, readTariffBudget } from "./language.ts";
import { addressQuestion, nextAddressField } from "./address-parser.ts";
import { interpretUtterance, type Utterance } from "./utterance.ts";
import { planTvAnswer, tvCatalogAnswer } from "./tv-catalog.ts";
import { separateTvPreference, tvContinuationIds, tvIntent, tvTerritory } from "./tv-intent.ts";
import { productFactAnswer } from "./product-facts.ts";
import { equipmentFact } from "../rag/catalog-facts.ts";
import { serviceCatalogAnswer } from "./service-catalog.ts";

type CatalogAnswer = { reply: string; sources: ChatSourceRef[]; discussion: CatalogDiscussion; asksForAddress?: boolean };

const features: Record<CatalogFeature, RegExp> = {
  tv: /(?<![а-яa-z])(?:тв|tv|iptv)(?![а-яa-z])|телевидени|телеканал|(?<!радио)канал(?:ы|ов|ами|а)?(?![а-я])/u,
  ivi: /(?<![а-яa-z])(?:иви|ivi)(?![а-яa-z])/u,
  external_ip: /(?:внешн|бел|публичн)[а-я]*\s+(?:ip|айпи|ип)(?![а-яa-z])/u,
  static_ip: /(?:статическ|постоянн)[а-я]*\s+(?:ip|айпи|ип)(?![а-яa-z])/u,
};
const featureKeys = Object.keys(features) as CatalogFeature[];
const territories: Record<string, string> = {
  "spb-apartment": "Квартиры в Санкт-Петербурге",
  "vyborg-apartment": "Квартиры в Выборге и Выборгском районе Ленобласти",
  "lo-private": "Частные дома в Ленобласти",
  "vyborg-private": "Частные дома в Выборгском районе Ленобласти",
};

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
    const withdraw = /не\s*(?:обязател|нуж|важн|требуется)|без\s+(?:тв|телевидения|иви|ivi|(?:внешнего|статического) ip)|откажусь|(?:можно|обой[дт]|готов).{0,12}без/u.test(clause);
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

function requestedTerritories(text: string, state: SessionState): string[] {
  const inSpb = /петербург|питер|(?<![а-я])спб(?![а-я])/u.test(text);
  const inVyborg = /выборг/u.test(text) && !inSpb;
  const inRegion = /ленобласт|ленинградск[а-я]* област/u.test(text);
  const privateHouse = /частн[а-я]* (?:дом|сектор)|коттедж|за городом/u.test(text);
  const flat = /квартир/u.test(text);
  if (inSpb) return privateHouse ? [] : ["spb-apartment"];
  if (inVyborg) return privateHouse ? ["vyborg-private"] : flat ? ["vyborg-apartment"] : ["vyborg-apartment", "vyborg-private"];
  if (privateHouse) return ["lo-private", "vyborg-private"];
  if (inRegion) return flat ? ["vyborg-apartment"] : ["lo-private", "vyborg-apartment", "vyborg-private"];
  if (state.resolvedAddress?.zoneId) return [state.resolvedAddress.zoneId];
  if (state.addressInput?.locality === "Санкт-Петербург") return ["spb-apartment"];
  if (state.addressInput?.locality === "Выборг") return ["vyborg-apartment", "vyborg-private"];
  return Object.keys(territories);
}

interface PublicTariff extends TariffRecord { source: ChatSourceRef | null; zone: ZoneRecord }

async function publicTariffs(env: Env): Promise<PublicTariff[]> {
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

function tariffLine(plan: TariffRecord, period: PeriodDays): string {
  const label = "«" + plan.name + "» — до " + plan.download_mbps + " Мбит/с";
  if (plan.promotion)
    return label + ", " + plan.promotion.monthly_price_rub + " ₽/мес. по акции, для активации пополнить счёт на " + plan.promotion.activation_topup_rub + " ₽";
  const amount = getPaymentForPeriod(plan, period);
  return label + (amount === null ? ", платёж за " + period + " дней не опубликован" : ", " + amount + " ₽ за " + period + " дней");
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
  const previous = state.catalogDiscussion;
  const otherSubject = /сто[ия]т подключение|цен[ауы] подключени|стоимость подключени|(?:оплат|платеж).{0,16}(?:карт|списа)|как оформ|мастер|заявк|растор|отключ|оператор/u.test(text);
  const follow = Boolean(previous && !otherSubject && refersBack.test(text) && (infoRequest.test(text) || text.split(" ").length <= 6));
  if (selectsTariff(text) || purchase.test(text) || /(?<![а-я])(?:дом|корпус|д\.)\s*\d|(?:живу|переехал[аи]?) (?:по|на|в) /u.test(text)) return null;
  const destination = readAddress(text, { ...state, addressInput: null });
  if (destination?.street && destination.house) return null;
  if (/(?:wi-?fi|вай-?фай|роутер).{0,20}канал|канал.{0,20}(?:wi-?fi|вай-?фай|роутер)/u.test(text)) return null;
  const specification = await productFactAnswer(env, state, text);
  if (specification) return specification;
  const service = await serviceCatalogAnswer(env, text, previous);
  if (service) return service;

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

  const requested = featureKeys.filter(key => features[key].test(text));
  const tv = tvIntent(text, state);
  const preferences = requested.length && !tv.separate ? featurePreferences(interpretUtterance(text).statements) : new Map<CatalogFeature, boolean>();
  if (preferences.size && [...preferences.values()].every(include => !include)) {
    const withdrawn = [...preferences.keys()].map(key => featureNames[key]).join(" и ");
    return { reply: withdrawn + " больше не является обязательным условием подбора. Могу подобрать тариф по скорости и цене.",
      sources: [], discussion: { kind: "tariffs", features: state.needs.requiredFeatures ?? [], shownIds: [] } };
  }
  const list = catalogList.test(text);
  const personal = /по (?:нашему|моему) адресу|для (?:нашего|моего) дома|у меня дома/u.test(text);
  const wantsFeatures = requested.length > 0 && (infoRequest.test(text) || list ||
    text.split(" ").length <= 5 || /тариф|пакет|включ|вход/u.test(text));
  const named = namedTariffs(text);
  const givesTvPlanName = previous?.awaitingTvTariffName && named.length > 0 && !/сколько|цен[уаы]|плат[еиж]|сравн|перейти|подключ|оформ/u.test(text);
  if (givesTvPlanName) {
    const zoneIds = requestedTerritories(text, state);
    const records = (await publicTariffs(env)).filter(p => zoneIds.includes(p.zone_id) && named.includes(normalizeTariff(p.name)));
    if (records.length) return planTvAnswer(env, records.map(p => p.id), previous.features.map(key => featureNames[key].toLowerCase()).join(" и "));
  }
  const bundle = tv.internet || named.length > 0;
  // Detailed promotion terms use the existing per-tariff handler (activation, post-promo payment, expiration).
  if (!requested.length && /хочу\s+скай\s*н[еэ]т\s+\d/u.test(text)) return null;
  if (tv.personalPlan && !requested.includes("external_ip")) return planTvAnswer(env, state.selectedTariffId ? [state.selectedTariffId] : [], text);
  const nextTv = previous?.kind === "tv" && !otherSubject && (follow || tv.follow || list);
  if (!bundle && (tv.subscription || nextTv && !tv.direct) && (!personal || tv.separate) && !requested.includes("external_ip")) {
    const scopedIds = nextTv ? tvContinuationIds(text, previous!, referencedIds(previous!, text)) : undefined;
    return tvCatalogAnswer(env, text, { scopedIds, list: list || !!nextTv || /пакеты|подписки|варианты|сравни|разниц|отлич/u.test(text),
      wantsIvi: requested.includes("ivi") || !!nextTv && previous!.features.includes("ivi"),
      territory: tvTerritory(text, state),
      ambiguousBundle: !!nextTv && list && !requested.length && !/тв|телев|пакет/u.test(text),
      previouslyAsked: nextTv ? previous?.askedBundleChoice : false });
  }
  const tariffFollow = follow && previous?.kind === "tariffs";
  const zones = requestedTerritories(text, state);
  const covered = state.resolvedAddress?.coverageStatus === "demo_confirmed" &&
    zones.includes(state.resolvedAddress.zoneId ?? "");
  const switchToBundle = bundle && previous?.kind === "tv" && /вместе|второе|общий тариф|в одном|комплект|(?:а )?с интернетом/u.test(text);
  const namedInquiry = !covered && !personal && named.length > 0 && infoRequest.test(text) &&
    /цен|стоим|стоит|сравн|отлич|разниц|плат[еи]|сколько|скорост|входит|расскаж/u.test(text);
  if (!wantsFeatures && !tariffFollow && !switchToBundle && !namedInquiry && (!list || covered || personal)) return null;
  if (!wantsFeatures && /тариф.{0,12}роутер|роутер|переплач|растор|отключ|оператор/u.test(text)) return null;
  if (!wantsFeatures && (state.selectedTariffId && /предоплат|взнос|за год|за квартал|на год|на квартал/u.test(text))) return null;
  if (/выборгск[а-я]* район/u.test(text) && !/петербург|питер|спб|ленинградск[а-я]* област|ленобласт/u.test(text) && !covered)
    return { reply: "Вы имеете в виду Выборгский район Петербурга или Ленинградской области? Для них действуют разные тарифы.",
      sources: [], discussion: { kind: "tariffs", features: requested, shownIds: [] } };
  if (!zones.length) return { reply: "По такому сочетанию территории и типа дома в каталоге нет подтверждённой тарифной зоны. Могу проверить по адресу.",
    sources: [], discussion: { kind: "tariffs", features: requested, shownIds: [] } };

  const filters = requested.length ? requested : (tariffFollow || switchToBundle ? previous!.features : []);
  const scopedIds = tariffFollow && !named.length && !requested.length && (!list || positionInList(text) !== undefined) ? referencedIds(previous, text) : null;
  const today = getCurrentDateIso(env);
  const period = billingIntent(text).periods[0] ?? state.selectedPeriodDays ?? 30;
  const budget = readTariffBudget(text) ?? (named.length ? null : state.needs.monthlyBudgetRub);
  const catalog = (await publicTariffs(env)).filter(plan =>
    zones.includes(plan.zone_id) && plan.status === "published" && !isPromoExpired(plan.promotion?.connect_by, today));
  let pool = catalog.filter(plan => (!named.length || named.includes(normalizeTariff(plan.name))) && (!scopedIds || scopedIds.includes(plan.id)));
  if (covered && zones.includes(state.resolvedAddress!.zoneId!)) {
    pool = pool.filter(plan => {
      const quote = evaluateTariffForAddress({ tariff: plan, zone: state.resolvedAddress!.zone, resolution: state.resolvedAddress,
        periodDays: period, currentDateIso: today });
      return quote.isAvailableForAddress && (plan.type === "standard" || quote.promoStatus === "applicable");
    });
  }
  const featureLabel = filters.map(f => featureNames[f]).join(" и ");
  if (pool.length && named.length && requested.includes("tv") && requested.includes("ivi") && requested.length === 2 &&
      pool.every(plan => tariffIncludesFeature(plan, "tv") && !tariffIncludesFeature(plan, "ivi")) &&
      /вход[яи]т|включ[еа]н|в состав|есть ли|(?:есть|будет) (?:ли )?(?:тв|иви|ivi)|сколько.{0,14}канал/u.test(text) &&
      !/цен[ауые]|руб|сто[ия]т|плат|дороже|дешевле|подобрать|подберите|сколько(?![^?]{0,15}канал)|\d+\s*(?:дней|дня|мес)/u.test(text))
    return planTvAnswer(env, pool.map(plan => plan.id), text);
  if (/без (?:телевидения|тв|иви|ivi|внешнего ip)|(?:тв|телевидение|иви).{0,9}не нуж/u.test(text))
    return { reply: "Отдельная скидка за отказ от ТВ или Иви в каталоге не указана. Можно подобрать интернет по скорости и цене.",
      sources: [], discussion: { kind: "tariffs", features: [], shownIds: [] } };
  const excludePromos = /без (?:акци|скид|промо)|обычн[а-я]* тариф/u.test(text);
  const onlyPromos = !excludePromos && /акци|скидк|промо/u.test(text);
  const matches = pool.filter(plan => filters.every(key => tariffIncludesFeature(plan, key)) &&
    fitsMonthlyBudget(plan, period, budget) &&
    (!onlyPromos || plan.type === "promo") && (!excludePromos || plan.type === "standard"));
  matches.sort((a, b) => zones.indexOf(a.zone_id) - zones.indexOf(b.zone_id));
  const cheapest = /недорог|дешев|минимальн[а-я]* цен/u.test(text);
  const months = { 30: 1, 90: 3, 180: 6, 365: 12 }[period];
  const compareCost = (plan: TariffRecord) => plan.promotion?.monthly_price_rub ??
    (getPaymentForPeriod(plan, period) ?? Infinity) / months;
  if (cheapest) matches.sort((a, b) => compareCost(a) - compareCost(b));
  const selected = cheapest ? matches.slice(0, 1) : samplePlans(matches, 4);
  const displayOrder = zones.flatMap(zone => selected.filter(plan => plan.zone_id === zone));
  const discussion: CatalogDiscussion = { kind: "tariffs", features: filters, shownIds: displayOrder.map(plan => plan.id) };
  if (!selected.length) {
    const scope = named.length && pool.length ? " на тарифе «" + pool[0].name + "»" : covered ? " среди предложений для вашего дома" : " в подходящих тарифах каталога";
    return { reply: budget != null ? "В каталоге не нашёл тариф с этими условиями в пределах " + budget + " ₽/мес. за выбранный срок." :
      featureLabel ? "Включение " + featureLabel + scope + " не подтверждено. Могу проверить другой тариф." :
      "В подходящих тарифах каталога такого варианта не нашёл. Уточните название тарифа.",
    sources: named.length ? pool.flatMap(plan => plan.source ? [plan.source] : []).slice(0, 2) : [], discussion };
  }
  const lines = [featureLabel ? "Тарифы, где в составе указаны " + featureLabel + ":" : "Примеры из каталога SkyNet:"];
  for (const zone of zones) {
    const plans = displayOrder.filter(plan => plan.zone_id === zone);
    if (plans.length) {
      lines.push(territories[zone] + ":\n" + plans.map(plan => "• " + tariffLine(plan, period)).join("\n"));
      const fee = getConnectionFeeRub(plans[0].zone, period);
      if (fee != null) lines.push("Разово за подключение дома — " + fee + " ₽ сверх тарифа.");
    }
  }
  if (selected.some(plan => plan.promotion)) {
    const code = selected.some(plan => plan.promotion?.promo_code_required);
    lines.push("Для акции нужно проверить условия подключения." + (code ? " Для «Промо Кантри 250» нужен промокод." : ""));
  }
  const asksForAddress = !covered && (!state.resolvedAddress || !!nextAddressField(state.resolvedAddress));
  if (asksForAddress) lines.push(state.resolvedAddress ? addressQuestion(state) : "Для проверки по вашему дому напишите город, улицу и номер дома.");
  if (filters.includes("external_ip") && /статическ/u.test(text)) lines.push("Каталог подтверждает внешний IP. Условие о постоянном адресе нужно уточнить отдельно.");
  return { reply: lines.join("\n"), sources: selected.flatMap(plan => plan.source ? [plan.source] : []), discussion, asksForAddress };
}
