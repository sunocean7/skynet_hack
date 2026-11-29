import { isPromoExpired, validCatalogDate } from "../domain/date.ts";
import { publishedRubles } from "../domain/money.ts";
import { evaluateTariffForAddress, getPaymentForPeriod, tariffIncludesFeature } from "../domain/tariffs.ts";
import { catalogFacts } from "../rag/catalog-facts.ts";
import type { CatalogDiscussion, ChatSourceRef, Env, SessionState } from "../types.ts";
import { publicTariffs } from "./catalog-dialog.ts";
import { billingIntent, namedTariffs, normalizeTariff } from "./commercial-intents.ts";
import { ambiguousDistrict, placeReply, plannedConnectionDate, promotionTerms, requestedTerritories, tariffLine, territories, type PublicTariff } from "./tariff-consultation.ts";
import { readRouterModel } from "./router-model.ts";
import { asksPracticalSpeed } from "./speed-advice.ts";
import { interpretUtterance } from "./utterance.ts";

const advertising = /акци|промо|реклам|льготн|скидк|витрин|баннер|на сайте/u;
const price = /\d[\d ]*\s*(?:₽|руб|р\.(?=\s|$))|ставк|плат[еия]|сколько|обойдется|цен[аеуы]|счет|взнос|сумм/u;
const feature = /телевиде|канал|(?<![а-я])тв(?![а-я])|иви|ivi|оптик|волокн|терминал|pon|ethernet|внешн[а-я]* ip/u;
const terms = /потом|дальше|затем|после|навсегда|период|истеч|законч|срок|когда|успе|въез|переез|подключ|действ|абонент|клиент|пополн|списан|спишут|плюсом|прибав|отдельно|дома|по адресу|условия/u;
const fromPrice = /(?:^|[«"\s])от\s*(?:[«" ]*\d|[»"])|цен[ауые] от|в пересчете|средн[а-я]* (?:цен|плат)|минимальн[а-я]* (?:цен|ставк)/u;
const extraService = /медиа|safe kids|касперск|kaspersky|телефони|хочу\s*тв|отдельн[а-я]* (?:пакет|подписк)/u;

export function promotionSubscriber(text: string): SessionState["promotionSubscriber"] {
  if (/(?:уже |давно |сейчас )?(?:не являюсь|не был[аи]?|еще не|пока не) (?:вашим |ваш[аи]? )?(?:абонент|клиент)|(?<![а-я])(?:я|мы) нов[а-я]* (?:абонент|клиент)/u.test(text)) return "new";
  if (/(?<![а-я])(?:я|мы|уже|давно)\s+(?:(?:уже|давно|ваш[а-я]*|действующ[а-я]*|нынешн[а-я]*|стар[а-я]*|явля[а-я]*)\s+)*(?:абонент|клиент)|(?:у меня|у нас) (?:уже |давно )?(?:ваш интернет|договор с (?:вами|скай|sky))|уже (?:пользуюсь|пользуемся) (?:ваш|скай|sky)/u.test(text) &&
      !/(?:у|от) (?:другого|прежнего|бывшего) провайдер/u.test(text)) return "existing";
}

function previousPromos(state: SessionState, text: string): string[] {
  const last = state.catalogDiscussion;
  if (last?.promotionIds?.length) return last.promotionIds;
  const ids = last?.kind === "tariffs" ? last.shownIds : [];
  if (ids.length && ids.every(id => id.includes("promo"))) return ids;
  if (last?.kind === "routers" && /акци|промо|скидк|цен[ауы] интернета|интернет-тариф/u.test(text)) {
    const quoted = last.estimate?.tariffIds ?? [];
    if (quoted.length && quoted.every(id => id.includes("promo"))) return quoted;
  }
  return state.selectedTariffId?.includes("promo") ? [state.selectedTariffId] : [];
}

/** The object being asked about takes precedence over a product mentioned as background. */
export function changesPromotionSubject(text: string): boolean {
  const question = interpretUtterance(text).enquiry || text;
  const tariffPayment = /после (?:окончания )?(?:скидки|акции|промо)|(?:за (?:сам )?(?:интернет|тариф)|на счет|абонентск[а-я]* плат|(?:цен[ауые]|стоимость) интернета|ставк[ау] тариф|длительность скидки|для активации)/u.test(question);
  const eligibility = /действующ[а-я]* (?:абонент|клиент)|(?:статус|для) нов[а-я]* абонент/u.test(question) || promotionSubscriber(question) !== undefined;
  const bundle = /(?:иви|ivi|телевидение|тв).{0,14}(?:входит|включен)|(?:входит|включен)[^?]{0,25}(?:иви|ivi|телевидение|тв)/u.test(question);
  const tariffTerms = tariffPayment || eligibility || bundle;
  const device = !!readRouterModel(text) || /роутер|маршрутизатор|модем|(?<![а-я])(?:порт|разъем)|wi[ -]?fi|вай[ -]?фа|\b(?:lan|wan)\b/u.test(text);
  if (device && (!tariffTerms || /совместим|потянет|у него.{0,20}порт|сколько.{0,20}(?:устройств|порт|компьютер)/u.test(question))) return true;
  return !tariffTerms && asksPracticalSpeed(question);
}

function cleanNames(text: string) {
  return namedTariffs(text.replace(/хочу\s*(?:sky\s*net|скай\s*н[еэ]т)[ -]*(?:на )?(гигабит|\d+)/gu,
    (_, speed: string) => "хочу скайнет " + (speed === "гигабит" ? "1000" : speed)));
}

function advertisedAmounts(text: string): number[] {
  const prices = [...text.matchAll(/(?:^|[^\d])([1-9]\d{0,2}(?: \d{3})+|[1-9]\d{1,5})\s*(?:₽|руб|р\.|в месяц|\/мес)/gu)];
  const shorthand = [...text.matchAll(/(?:^|\s)(?:за|цен[ае]й?|видел[аи]?|написано)\s+(\d{2,5})(?=$|[ ,?!.])(?!\s*(?:дн|месяц|мбит|год))/gu)];
  return [...new Set([...prices, ...shorthand].map(m => Number(m[1].replaceAll(" ", ""))))];
}

function advertisedSpeed(text: string): number | undefined {
  if (/(?<![а-я])(?:1\s*(?:гбит|гигабит)|гигабит[а-я]*)/u.test(text)) return 1000;
  const match = /(?:акци[а-я]*|промо(?:тариф)?|скидк[а-я]*)\s*(?:на |до )?(\d{2,4})(?!\d|\s*(?:₽|руб|р\.))|(\d{2,4})\s*(?:мбит|мегабит)/u.exec(text);
  return match ? Number(match[1] ?? match[2]) : undefined;
}

/** Route a specific price-card question before keywords like "ТВ", "счёт" or "оптика" can take it out of context. */
export function hasPromotionInquiry(text: string, state: SessionState): boolean {
  if (changesPromotionSubject(text)) return false;
  const names = cleanNames(text);
  if (names.length > 1 || extraService.test(text)) return false;
  if (state.catalogDiscussion?.promotionIds?.length && placeReply(text, state.catalogDiscussion)) return true;
  const estimate = state.catalogDiscussion?.estimate;
  if ((estimate?.serviceIds.length || estimate?.standaloneIvi) && /вместе|за все|оба|с пакетом|с подпиской/u.test(text)) return false;
  if (names.length === 1) return /^(?:хочу|промо)/u.test(names[0]) || fromPrice.test(text) ||
    /в пересчете|в среднем/u.test(text) || advertisedAmounts(text).length > 1 && /месяц|сразу|год/u.test(text);
  if (fromPrice.test(text) && (state.selectedTariffId || state.catalogDiscussion?.shownIds.length)) return true;
  const speed = advertisedSpeed(text);
  if (advertising.test(text) && state.resolvedAddress?.coverageStatus === "demo_confirmed" && /почему|по (?:моему|нашему|этому) адресу|для (?:моего|нашего) дома|можно ли|доступн[а-я]* (?:ли|акци)|действует ли/u.test(text)) return true;
  if (advertisedAmounts(text).length && /потом|после акции|это за (?:месяц|подключение)|активац|навсегда/u.test(text) && !/бюджет|до \d+ руб/u.test(text)) return true;
  if (advertising.test(text) && (advertisedAmounts(text).length > 0 || speed || /кантри|нов[а-я]* абонент|действующ[а-я]* абонент/u.test(text)) &&
      !/бюджет|дешевле|до \d+ руб|не дороже/u.test(text)) return true;
  if (previousPromos(state, text).length) return (terms.test(text) || price.test(text) || feature.test(text) || advertising.test(text) || /перв[а-я]*|втор[а-я]*|трет[а-я]*|последн[а-я]*/u.test(text)) &&
    !/роутер|маршрутизатор|телефон поддерж|мастер|друг[а-я]* тариф|обычн[а-я]* тариф|другие (?:пакеты|предложения)|сколько (?:мбит|скорости) нужно/u.test(text);
  return false;
}

function regularPrice(plan: PublicTariff, text: string): string {
  const monthly = getPaymentForPeriod(plan, 30), annual = getPaymentForPeriod(plan, 365);
  const intro = "«" + plan.name + "». ";
  if (annual == null || monthly == null) return intro + "Для этого варианта нет полной сетки платежей за 30 и 365 дней.";
  const other = billingIntent(text).periods.filter(d => d === 90 || d === 180).map(d => {
    const payment = getPaymentForPeriod(plan, d);
    return payment == null ? " За " + d + " дней платёж не опубликован." : " За " + d + " дней — " + payment + " ₽ сразу, в среднем " +
      (payment / (d / 30)).toLocaleString("ru-RU", {maximumFractionDigits: 2, useGrouping: false}) + " ₽/мес.";
  }).join("");
  return intro + "При оплате за 30 дней счёт — " + monthly + " ₽." + other + " За 365 дней вносите сразу " + annual + " ₽." +
    (plan.advertised_from_monthly_rub === annual / 12 ? " Цена «от " + plan.advertised_from_monthly_rub + " ₽/мес.» — средняя за месяц при годовой предоплате." : "");
}

function alternative(plans: PublicTariff[], target: PublicTariff, state: SessionState, today: string): PublicTariff | undefined {
  const home = state.resolvedAddress;
  if (home?.coverageStatus !== "demo_confirmed" || !home.zoneId) return;
  return plans.filter(p => p.type === "standard" && p.zone_id === home.zoneId && p.status === "published" &&
    (!home.technology || p.technology === home.technology) &&
    (state.needs.requiredFeatures ?? []).every(f => tariffIncludesFeature(p, f)) &&
    evaluateTariffForAddress({tariff: p, resolution: home, zone: home.zone, currentDateIso: today, periodDays: 30,
      monthlyBudgetRub: state.needs.monthlyBudgetRub}).canOrderDirectly)
    .sort((a, b) => Math.abs(a.download_mbps - target.download_mbps) - Math.abs(b.download_mbps - target.download_mbps) ||
      (getPaymentForPeriod(a, 30) ?? Infinity) - (getPaymentForPeriod(b, 30) ?? Infinity))[0];
}

export async function answerPromotionInquiry(env: Env, state: SessionState, text: string, today: string) {
  const plans = await publicTariffs(env);
  const names = cleanNames(text);
  const zones = requestedTerritories(text, state);
  const last = state.catalogDiscussion;
  const active = previousPromos(state, text), amounts = advertisedAmounts(text), speed = advertisedSpeed(text);
  const catalog = plans.filter(p => p.status === "published" && p.promotion);
  const matchingRate = catalog.filter(p => amounts.includes(p.promotion!.monthly_price_rub) || amounts.includes(p.promotion!.activation_topup_rub));
  let accompanying: PublicTariff[] = [];
  if (!names.some(n => /^(?:хочу|промо)/u.test(n)) && (fromPrice.test(text) || names.length > 0)) {
    const regular = plans.filter(p => p.type === "standard" && zones.includes(p.zone_id) && (names.length ?
      names.includes(normalizeTariff(p.name)) : (last?.shownIds ?? []).includes(p.id) || p.id === state.selectedTariffId));
    if (regular.length && matchingRate.length && advertising.test(text)) accompanying = regular;
    else if (regular.length) return {reply: regular.map(p => regularPrice(p, text)).join("\n"), sources: regular.flatMap(p => p.source ? [p.source] : []),
      discussion: {kind:"tariffs", features: [], shownIds: regular.map(p => p.id), territoryIds: zones,
        estimate: last?.estimate ? {...last.estimate, tariffIds: regular.map(p => p.id)} : undefined} as CatalogDiscussion};
    if (names.length && !accompanying.length) return null;
  }
  if (!names.length && amounts.length && !matchingRate.length && !speed && !active.length) return null;
  let choices = names.length && !accompanying.length ? catalog.filter(p => names.includes(normalizeTariff(p.name))) :
    matchingRate.length ? matchingRate : speed ? catalog.filter(p => p.download_mbps === speed) :
    active.length ? active.flatMap(id => catalog.filter(p => p.id === id)) : catalog.filter(p => zones.includes(p.zone_id));
  if (active.length > 1 && !names.length && !speed && !matchingRate.length) {
    const position = /(?:^|\s)(перв|втор|трет|последн)[а-я]*(?=$|[\s?!,.])(?!\s+(?:месяц|раз|платеж|недел|взнос|день|счет|оплат))/u.exec(text)?.[1];
    const index = ["перв", "втор", "трет"].indexOf(position ?? "");
    const item = position ? choices.at(index) : undefined;
    if (item) choices = [item];
  }
  if (!names.length && /кантри/u.test(text)) choices = choices.filter(p => p.zone.property_type === "private_house");
  if (!choices.length) return null;
  const selectedPeriod = billingIntent(text).periods[0] ?? state.selectedPeriodDays ?? 30;
  const sources: ChatSourceRef[] = choices.flatMap(p => p.source ? [p.source] : []);
  const discussion: CatalogDiscussion = {kind:"tariffs", features: [], shownIds: choices.map(p => p.id),
    promotionIds: choices.map(p => p.id), territoryIds: zones, estimate: {...last?.estimate, tariffIds: choices.map(p => p.id),
      tariffPeriod: selectedPeriod, serviceIds: last?.estimate?.serviceIds ?? [], servicePeriod: last?.estimate?.servicePeriod ?? 30,
      standaloneIvi: /иви|ivi/u.test(text) || last?.estimate?.standaloneIvi}};
  if (ambiguousDistrict(text) && !state.resolvedAddress?.zoneId) return {reply: "Вы имеете в виду Выборгский район Петербурга или Ленинградской области? Это разные зоны для акции.",
    sources: [], discussion: {...discussion, placeQuestion: "district" as const, territoryIds: ["spb-apartment","vyborg-apartment","vyborg-private"]}};
  if (!names.length && speed && matchingRate.length && matchingRate.every(p => p.download_mbps !== speed)) {
    const bySpeed = catalog.filter(p => p.download_mbps === speed && zones.includes(p.zone_id));
    const alternatives = [...matchingRate, ...bySpeed];
    return {reply: "В карточках эта сумма и названная скорость относятся к разным условиям. " +
      alternatives.map(p => tariffLine(p, 30)).join(". ") + ". Какой вариант вас интересует?",
      sources: alternatives.flatMap(p => p.source ? [p.source] : []), discussion: {...discussion, shownIds: alternatives.map(p => p.id), promotionIds: alternatives.map(p => p.id)}};
  }
  if (choices.length > 1) {
    const houseDenied = state.resolvedAddress?.coverageStatus === "demo_confirmed" && state.resolvedAddress.promoEligibility === "demo_ineligible";
    const existing = (promotionSubscriber(text) ?? state.promotionSubscriber) === "existing" && choices.every(p => p.promotion!.new_subscriber_required);
    const expired = choices.every(p => isPromoExpired(p.promotion!.connect_by, today));
    if (houseDenied || existing || expired) {
      const lines = [houseDenied ? "По вашему адресу эти акции не действуют." : existing ? "Действующим абонентам эти акции недоступны. Карточки предусматривают новое подключение." : "Срок подключения по этим акциям истёк."];
      const other = alternative(plans, choices[0], state, today);
      if (other) {
        lines.push("По вашему дому доступен обычный вариант: " + tariffLine(other, selectedPeriod) + ". " + (other.ivi ? "Иви включена." : "Иви в его составе не подтверждена."));
        if (other.source) sources.push(other.source);
      }
      return {reply: lines.join("\n"), sources, discussion: {...discussion, shownIds: []}};
    }
    return {reply: ["В каталоге есть несколько акций:", ...choices.map(p => "• " + tariffLine(p, 30)),
      ...promotionTerms(choices, text, today), "Какой вариант разобрать?"].join("\n"), sources, discussion};
  }
  const plan = choices[0], promo = plan.promotion!;
  if (!zones.includes(plan.zone_id)) return {reply: "Для указанной территории этот тариф не подтверждён. «" + plan.name + "» относится к зоне «" + territories[plan.zone_id] + "».", sources, discussion};
  const deadline = validCatalogDate(promo.connect_by) ? promo.connect_by.split("-").reverse().join(".") : null;
  const expired = isPromoExpired(promo.connect_by, today);
  const planned = plannedConnectionDate(text, today);
  const tooLate = !!planned && validCatalogDate(promo.connect_by) && planned > promo.connect_by;
  const existing = (promotionSubscriber(text) ?? state.promotionSubscriber) === "existing";
  const home = state.resolvedAddress?.coverageStatus === "demo_confirmed" ? state.resolvedAddress : null;
  const blockedHouse = home && (home.promoEligibility === "demo_ineligible" ||
    (home.technology && plan.technology && home.technology !== plan.technology));
  const lines: string[] = [];
  const activation = publishedRubles(promo.activation_topup_rub), rate = publishedRubles(promo.monthly_price_rub);
  if (expired) lines.push("Срок подключения по акции «" + plan.name + "» истёк " + deadline + ". Ниже условия завершившейся акции.");
  if (blockedHouse) lines.push("По вашему адресу акция «" + plan.name + "» не действует." +
    (home?.technology && plan.technology && home.technology !== plan.technology ? " Дом подключён по " + home.technology + ", тариф рассчитан на " + plan.technology + "." : ""));
  if (existing && promo.new_subscriber_required) lines.push("Для действующего абонента эта цена не применяется: «" + plan.name + "» предназначена для новых абонентов.");
  if (tooLate) lines.push("Ваша дата подключения позже срока акции. К моменту переезда оформить её по этим условиям уже не получится.");
  lines.push("«" + plan.name + "» — до " + plan.download_mbps + " Мбит/с" + (plan.technology ? " по " + plan.technology : "") + ". " +
    (rate == null ? "Акционную ставку нужно уточнить." : "По акции " + rate + " ₽/мес.") + " " +
    (activation == null ? "Размер пополнения нужно уточнить." : "Для активации нужно разово пополнить счёт на " + activation + " ₽.") +
    (activation != null && rate != null ? " Ещё " + rate + " ₽ к этому пополнению за первый месяц прибавлять не нужно." : ""));
  if (deadline) lines.push((expired ? "Подключиться можно было до " : "Подключиться можно до ") + deadline + " включительно. Это крайний день подключения.");
  lines.push(promo.duration_months == null ? "Длительность скидки не опубликована. Пополнение не определяет число льготных месяцев." : "Скидка действует " + promo.duration_months + " мес.");
  lines.push(publishedRubles(promo.after_promo_price_rub) == null ? "Цена после акции не указана." : "После акции — " + promo.after_promo_price_rub + " ₽/мес.");
  if (!promo.after_promo_tariff_id) lines.push("На какой тариф переведут после скидки, карточка также не сообщает.");
  const channelCount = plan.notes?.match(/\d+ канал[а-я]*(?:, в том числе \d+ HD)?/iu)?.[0];
  if (plan.tv || plan.ivi) lines.push((plan.tv ? "ТВ включено" + (channelCount ? " (" + channelCount + ")" : "") + ". " : "") +
    (plan.ivi ? "Иви уже входит в тариф." : "") + " Срок действия этих услуг после промо не указан.");
  if (/ip|айпи/u.test(text)) lines.push(plan.external_ip === true ? "Внешний IP входит в тариф." : "Включение внешнего IP в карточке этой акции не подтверждено.");
  if (plan.technology === "PON" && feature.test(text)) lines.push("Для подключения по оптике нужен абонентский терминал ONT.");
  if (promo.new_subscriber_required && !existing) lines.push("Предложение для новых абонентов.");
  if (promo.new_subscriber_required == null) lines.push("Условие о статусе нового абонента для этой акции нужно уточнить.");
  if (promo.promo_code_required) lines.push("Для подключения нужен промокод.");
  if (plan.zone.property_type === "private_house") {
    const terms = (await catalogFacts(env, "Область применения", plan.zone_id)).find(f => f.data["Параметр"] === "Разовый платёж за подключение частного дома");
    if (terms) {
      lines.push("Отдельно от пополнения для активации оплачивается подключение дома: " + String(terms.data["Значение"]).replace(/\.?$/, "."));
      sources.push(terms.source);
    }
  }
  if (accompanying.length) {
    lines.push("Обычные тарифы оплачиваются по другой сетке.", ...accompanying.map(p => regularPrice(p, text)));
    sources.push(...accompanying.flatMap(p => p.source ? [p.source] : []));
  }
  if (!home) lines.push("Акцию подключают по ограниченному списку адресов. Для проверки нужны город, улица, дом и при наличии корпус.");
  else if (!blockedHouse) lines.push(home.promoEligibility === "demo_eligible" ?
    "Дом участвует в акции. Индивидуальные условия подключения нужно подтвердить." :
    "Интернет в доме есть, но участие дома в акции ещё требует проверки.");
  if (blockedHouse || expired || tooLate || existing && promo.new_subscriber_required) {
    const other = alternative(plans, plan, state, today);
    if (other) {
      lines.push("Обычный вариант, доступный по дому: " + tariffLine(other, selectedPeriod) + ". " +
        (other.tv ? "ТВ включено. " : "") + (other.ivi ? "Иви включена." : "Иви в его составе не подтверждена.") +
        " Это отдельный вариант для выбора. Цена автоматического перехода на него после акции не подтверждена.");
      if (other.source) sources.push(other.source);
    }
  }
  sources.push(...(await catalogFacts(env, "Область применения", "Все четыре акции")).map(f => f.source));
  return {reply: lines.join("\n"), sources, discussion};
}
