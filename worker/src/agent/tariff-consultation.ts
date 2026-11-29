import { fitsMonthlyBudget, getConnectionFeeRub, getPaymentForPeriod, featureNames, tariffIncludesFeature } from "../domain/tariffs.ts";
import { catalogFacts } from "../rag/catalog-facts.ts";
import type { CatalogDiscussion, CatalogFeature, ChatSourceRef, Env, PeriodDays, SessionState, TariffRecord, ZoneRecord } from "../types.ts";
import { billingIntent, namedTariffs, normalizeTariff } from "./commercial-intents.ts";

export interface PublicTariff extends TariffRecord { source: ChatSourceRef | null; zone: ZoneRecord }

export const territories: Record<string, string> = {
  "spb-apartment": "Квартиры в Санкт-Петербурге",
  "vyborg-apartment": "Квартиры в Выборге и Выборгском районе Ленобласти",
  "lo-private": "Частные дома Ленобласти вне Выборгского района",
  "vyborg-private": "Частные дома в Выборгском районе Ленобласти",
};
const allZones = Object.keys(territories);
const city = /петербург|питер|(?<![а-я])спб(?![а-я])/u;
const oblast = /ленобласт|ленинградск[а-я]* област/u;
const excludeVyborg = /(?:кроме|вне|исключая|за (?:пределами|исключением)|не (?:относится|относится ли) к|(?<!или )не(?: (?:в|из|под))?)\s+выборг(?![а-я]*(?: район)?\s+ли)|выборг[а-я]*(?: район[а-я]*)?\s+(?:исключ[а-я]+|не рассматрива[а-я]+)/u;
const house = /частн[а-я]* (?:дом|сектор)|коттедж|дач[еау]|за городом/u;
const flat = /квартир/u;

export function asksRegionalPrice(text: string): boolean {
  const region = city.test(text) || oblast.test(text) || /выборг/u.test(text);
  const price = /прайс|бюджет|цен[ауые]|сколько|стоит|стоимость|деш[её]в|недорог/u.test(text);
  return region && price && /интернет|тариф|мбит|мегабит|гигабит|кантри/u.test(text) &&
    /деш[её]в|недорог|\d+\s*(?:мбит|мегабит|гбит|гигабит)/u.test(text) &&
    !/роутер|оборудован|акци|промо|скидк|сравн|монтаж|только тв|подписк|иви|внешн[а-я]+ ip/u.test(text);
}

export function regionalPrice(text: string, zoneId: string, catalog: PublicTariff[], budget: number | null | undefined) {
  const periods = billingIntent(text).periods;
  if (!periods.length) periods.push(30);
  const speeds = [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*(гигабит|гбит|мегабит|мбит)/gu)]
    .map(match => Number(match[1].replace(",", ".")) * (match[2].startsWith("г") ? 1000 : 1));
  if (new Set(speeds).size > 1) return null;
  const names = namedTariffs(text);
  const plans = catalog.filter(plan => plan.zone_id === zoneId && plan.status === "published" && plan.type === "standard" &&
    (!speeds.length || plan.download_mbps === speeds[0]) && (!names.length || names.includes(normalizeTariff(plan.name))));
  const sources: ChatSourceRef[] = [];
  const shownIds = new Set<string>();
  const lines = [territories[zoneId] + ". Опубликованные цены обычных тарифов:"];
  for (const period of periods) {
    const priced = plans.flatMap(plan => {
      const charge = getPaymentForPeriod(plan, period);
      return charge == null ? [] : [{plan, charge}];
    }).sort((a, b) => a.charge - b.charge || a.plan.download_mbps - b.plan.download_mbps);
    if (!priced.length) return null;
    const {plan, charge} = priced[0];
    if (budget != null && !fitsMonthlyBudget(plan, period, budget))
      lines.push("При оплате за " + period + " дней обычного тарифа с такими условиями в пределах " + budget + " ₽ в месяц нет. Минимум по каталогу:");
    const fee = getConnectionFeeRub(plan.zone, period);
    lines.push("«" + plan.name + "», до " + plan.download_mbps + " Мбит/с — " + charge + " ₽ за " + period + " дней." +
      (fee != null ? " Подключение дома при таком сроке — ещё " + fee + " ₽ разово." : ""));
    if (plan.source && !shownIds.has(plan.id)) sources.push(plan.source);
    shownIds.add(plan.id);
  }
  lines.push("Доступность тарифа уточняется по улице и номеру дома.");
  const discussion: CatalogDiscussion = {kind: "tariffs", features: [], shownIds: [...shownIds], territoryIds: [zoneId]};
  return { reply: lines.join("\n"), sources, discussion };
}

export function requestedTerritories(text: string, state: SessionState): string[] {
  const except = excludeVyborg.test(text);
  const inVyborg = /выборг/u.test(text) && !except;
  const mixedHousing = /малоэтаж/u.test(text) || house.test(text) && flat.test(text);
  const property = mixedHousing ? null : house.test(text) ? "private" : flat.test(text) ? "apartment" : null;
  const previous = state.catalogDiscussion;
  const districtReply = previous?.placeQuestion?.endsWith("district") && oblast.test(text);
  const statedLocality = /(?:город(?:е)?|посел(?:ке|ок)|деревн[ея])\s+([а-я][а-я-]{2,})/u.exec(text)?.[1];
  const otherLocality = statedLocality && !city.test(statedLocality) && !/выборг|ленобласт|район|квартир/u.test(statedLocality);
  let zones: string[];
  if (city.test(text) && inVyborg && /выборг(?:е|а)?(?![а-я])/u.test(text)) zones = ["spb-apartment", "vyborg-apartment", "vyborg-private"];
  else if (city.test(text)) zones = ["spb-apartment"];
  else if (inVyborg || districtReply) zones = ["vyborg-apartment", "vyborg-private"];
  else if (except) zones = ["lo-private"];
  else if (oblast.test(text) || /(?:в|по) области/u.test(text)) {
    zones = ["lo-private", "vyborg-private"];
    // An oblast apartment has no general tariff line. Vyborg is only one district.
    if (!property && !otherLocality) zones.push("vyborg-apartment");
  }
  else if (otherLocality) zones = [];
  else if (state.catalogDiscussion?.territoryIds?.length) zones = state.catalogDiscussion.territoryIds;
  else if (state.resolvedAddress?.zoneId) zones = [state.resolvedAddress.zoneId];
  else if (state.addressInput?.locality === "Санкт-Петербург") zones = ["spb-apartment"];
  else if (state.addressInput?.locality === "Выборг") zones = ["vyborg-apartment", "vyborg-private"];
  else zones = allZones;
  return zones.filter(id => id in territories && (!property || id.endsWith(property)) &&
    (!previous?.placeQuestion?.endsWith("district") || !previous.territoryIds || previous.territoryIds.includes(id)));
}

export function placeReply(text: string, previous?: CatalogDiscussion): boolean {
  return !!previous?.placeQuestion && text.length < 100 && (city.test(text) || oblast.test(text) || /выборг/u.test(text) || house.test(text) || flat.test(text));
}

export function ambiguousDistrict(text: string): boolean {
  return /выборгск[а-я]* район/u.test(text) && !excludeVyborg.test(text) && !city.test(text) && !oblast.test(text);
}

export function asksConnectionFee(text: string): boolean {
  const connection = /подключени|подключить|монтаж|провести интернет/u;
  const charge = /бесплатн|платно|платн[а-я]* (?:монтаж|подключ)|сколько|стоит|стоимост|цен[ауые]|платить за|плата за|берут за|разов[а-я]* плат/u;
  return connection.test(text) && charge.test(text) &&
    !/при подключении|для подключени[яй].{0,18}(?:роутер|терминал)|активаци|пополн|когда|сколько (?:времени|дней)|монтаж.{0,12}телефон|подключени[ея] (?:услуг|подписк|акци|иви|тв)|подключить (?:тариф|акци|подписк|тв)|сколько.{0,18}(?:за |на )?(?:месяц|дней|год).{0,18}тариф/u.test(text);
}

// A sentence introducing the product or territory can precede the actual catalogue question.
export function tariffCatalogText(full: string, enquiry: string): string {
  if (!enquiry || full === enquiry) return full;
  if (/вместе|за (?:оба|все)|с интернетом/u.test(full) && /сколько|плат|стоимост|обойд|выйдет/u.test(full)) return full;
  const relevant = /тариф|скорост|мбит|подключени|монтаж|входит|включ|состав|сколько|цен[ауые]|прайс|стоимост|сравни|переплач|доплат|дешев|обоих/u.test(enquiry);
  if (!relevant) return enquiry;
  return namedTariffs(full).length || city.test(full) || oblast.test(full) || /выборг/u.test(full) || house.test(full) ||
    /(?:нужен|нужны|обязател)[^.?!]*(?:иви|тв|ip|айпи)/u.test(full) ? full : enquiry;
}

export async function connectionFeeAnswer(env: Env, zones: string[]) {
  const rows = await catalogFacts(env, "Параметр", "Разовый платёж за подключение частного дома");
  const lines: string[] = [], sources: ChatSourceRef[] = [];
  if (zones.some(id => id.endsWith("apartment"))) {
    lines.push("Для квартиры отдельная цена подключения в каталоге не указана. Бесплатный монтаж нужно подтвердить по адресу.");
  }
  for (const id of zones.filter(id => id.endsWith("private"))) {
    const terms = rows.find(row => row.data["Область применения"] === id);
    if (terms) {
      lines.push(territories[id] + " — разово за подключение: " + String(terms.data["Значение"]).replace(/\.?$/, "."));
      sources.push(terms.source);
    } else lines.push(territories[id] + " — отдельная цена монтажа не указана.");
  }
  if (zones.length > 1) lines.push("В каком населённом пункте нужно подключение и это квартира или частный дом?");
  else lines.push("По улице и номеру дома можно проверить возможность подключения.");
  const discussion: CatalogDiscussion = { kind: "tariffs", features: [], shownIds: [], territoryIds: zones,
    ...(zones.length > 1 ? { placeQuestion: "installation" as const } : {}) };
  return { reply: lines.join("\n"), sources, discussion };
}

export function tariffLine(plan: TariffRecord, period: PeriodDays): string {
  const label = "«" + plan.name + "» — до " + plan.download_mbps + " Мбит/с";
  if (plan.promotion)
    return label + ", " + plan.promotion.monthly_price_rub + " ₽/мес. по акции, для активации пополнить счёт на " + plan.promotion.activation_topup_rub + " ₽";
  const amount = getPaymentForPeriod(plan, period);
  return label + (amount === null ? ", платёж за " + period + " дней не опубликован" : ", " + amount + " ₽ за " + period + " дней");
}

export function featureDetail(plan: TariffRecord, feature: CatalogFeature): string {
  const label = featureNames[feature];
  return tariffIncludesFeature(plan, feature) ? label + " входит в тариф." :
    label + " — включение на тарифе «" + plan.name + "» не подтверждено.";
}

export function plannedConnectionDate(text: string, today: string): string | undefined {
  if (/уже (?:подключил|переехал)|(?:подключилс[яь]|подключилась) в прошлом/u.test(text)) return;
  if (!/подключ|переез|переед|переезд|заед|заезд|въез|въед|въезд|засел|оформ|успев|успею|квартиру на/u.test(text)) return;
  const relative = /послезавтра|завтра|через неделю/u.exec(text)?.[0];
  if (relative) {
    const date = new Date(today + "T00:00:00Z");
    date.setUTCDate(date.getUTCDate() + (relative === "через неделю" ? 7 : relative === "послезавтра" ? 2 : 1));
    return date.toISOString().slice(0, 10);
  }
  const numeric = /(?<!\d)(\d{1,2})[./](\d{1,2})(?:[./](20\d\d))?(?!\d)/u.exec(text);
  if (numeric) {
    const iso = [numeric[3] ?? today.slice(0, 4), numeric[2].padStart(2, "0"), numeric[1].padStart(2, "0")].join("-");
    const date = new Date(iso + "T00:00:00Z");
    if (Number.isFinite(date.valueOf()) && date.toISOString().startsWith(iso)) return iso;
  }
  const match = /(?:^|\s)(?:(\d{1,2})|в|на|с)\s+(январ|феврал|март|апрел|ма[йяе]|июн|июл|август|сентябр|октябр|ноябр|декабр)[а-я]*(?:\s+(20\d\d))?/u.exec(text);
  if (!match) return;
  const month = ["январ", "феврал", "март", "апрел", "ма", "июн", "июл", "август", "сентябр", "октябр", "ноябр", "декабр"].findIndex(m => match[2].startsWith(m)) + 1;
  const year = match[3] ? Number(match[3]) : Number(today.slice(0, 4)) + (month < Number(today.slice(5, 7)) ? 1 : 0);
  // When only a month is given, even its first day can prove a promotion has ended.
  const iso = [String(year), String(month).padStart(2, "0"), (match[1] ?? "1").padStart(2, "0")].join("-");
  const date = new Date(iso + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(iso) ? iso : undefined;
}

export function promotionTerms(plans: TariffRecord[], text: string, today: string): string[] {
  const promos = plans.flatMap(plan => plan.promotion ? [plan] : []);
  if (!promos.length) return [];
  // Group identical terms only. Each differing condition must retain its own plan name.
  const groups = new Map<string, string[]>();
  const planned = plannedConnectionDate(text, today);
  for (const plan of promos) {
    const promo = plan.promotion!;
    const date = promo.connect_by?.split("-").reverse().join(".");
    const terms = [
      date ? "Крайний день подключения по акции — " + date + " включительно." : "",
      planned && planned > promo.connect_by ? "Ваша дата подключения позже срока акции." : "",
      promo.new_subscriber_required ? "Предложение для новых абонентов, доступность зависит от адреса." : "Доступность акции зависит от адреса.",
      promo.promo_code_required ? "Для подключения нужен промокод." : "",
      promo.duration_months == null ? "Длительность скидки не опубликована." : "Скидка действует " + promo.duration_months + " мес.",
      promo.after_promo_price_rub == null ? "Цена после акции не указана." : "После акции — " + promo.after_promo_price_rub + " ₽/мес.",
    ].filter(Boolean).join(" ");
    groups.set(terms, [...(groups.get(terms) ?? []), plan.name]);
  }
  return [...groups].map(([terms, names]) => groups.size === 1 ? terms : names.join(", ") + ": " + terms);
}

export function compareTariffs(plans: TariffRecord[], period: PeriodDays): string[] {
  if (plans.length !== 2 || plans[0].zone_id !== plans[1].zone_id) return [];
  const [slow, fast] = [...plans].sort((a, b) => a.download_mbps - b.download_mbps);
  const first = getPaymentForPeriod(slow, period), second = getPaymentForPeriod(fast, period);
  const details: string[] = [];
  if (first != null && second != null) {
    const delta = second - first;
    details.push(delta === 0 ? "Платёж за этот срок одинаковый." :
      "«" + fast.name + "» " + (delta > 0 ? "дороже" : "дешевле") + " на " + Math.abs(delta) + " ₽ за " + period + " дней.");
  }
  if (period === 30 && plans.some(p => p.promotion) && plans.some(p => p.type === "standard")) {
    const ordinary = plans.find(p => p.type === "standard")!;
    const promo = plans.find(p => p.promotion)!.promotion!;
    const monthly = getPaymentForPeriod(ordinary, 30);
    if (monthly != null && monthly > promo.monthly_price_rub)
      details.push("Промоцена ниже платежа за 30 дней на «" + ordinary.name + "» на " + (monthly - promo.monthly_price_rub) + " ₽, пока действует скидка.");
  }
  if (slow.download_mbps !== fast.download_mbps) {
    details.push("На «" + fast.name + "» большая игра или рабочий файл могут скачаться быстрее. Для переписки и одного видеозвонка разница обычно малозаметна.");
  }
  if (slow.technology && fast.technology && slow.technology !== fast.technology) {
    details.push("«" + slow.name + "» использует " + slow.technology + ", «" + fast.name + "» — " + fast.technology + ". Для оптики PON нужен абонентский терминал. Технология зависит от дома.");
  }
  return details;
}
