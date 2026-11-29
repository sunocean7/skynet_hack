import { publishedRubles } from "../domain/money.ts";
import { getPaymentForPeriod, getConnectionFeeRub } from "../domain/tariffs.ts";
import { catalogFacts, catalogParagraphs } from "../rag/catalog-facts.ts";
import type { CatalogDiscussion, CatalogEstimate, ChatSourceRef, Env, PreparedApplication, SessionState } from "../types.ts";
import type { PublicTariff } from "./tariff-consultation.ts";
import { deviceMentions, namedTariffs } from "./commercial-intents.ts";
import { applyRouterOrder, applyTerminalOrder } from "./equipment-order.ts";

export function asksServiceEstimate(text: string, state: SessionState): boolean {
  if (/в (?:форме|заявке|заказе|корзине)|по (?:заявке|заказу)/u.test(text) && !/если|добавить/u.test(text)) return false;
  const context = state.catalogDiscussion?.estimate;
  if (context?.awaitingTariff && namedTariffs(text).length > 0 || context?.awaitingService && /медиа|пакет|телефон|касперск|kaspersky|safe kids|хочу\s*тв/u.test(text)) return true;
  const knownService = !!context?.serviceIds.length || !!context?.standaloneIvi || /медиа|иви|ivi|пакет тв|тв-пакет|хочу\s*тв|телефони|антивирус|касперск|kaspersky|safe kids/u.test(text);
  const joint = /вместе|сумм|итого|за (?:все|оба)|с интернетом|с тарифом|счет|плюс|обе услуги/u.test(text) ||
    namedTariffs(text).length > 0 && /\s(?:и|с)\s/u.test(text);
  const cost = /сколько|стоимост|цен[ауые]|плат|выйдет|обойд[еуе]т|сумм|итого|счет|на старте/u.test(text);
  return knownService && (joint && cost || !!context?.active && /(?:а |и |тогда )?(?:потом|дальше|на (?:второй|следующий) месяц)|после акци/u.test(text) ||
    !!context?.tariffIds.length && (!!context.serviceIds.length || !!context.standaloneIvi) && cost && /перв[а-я]* месяц|следующ[а-я]* месяц|потом|на старте|после акции/u.test(text));
}

/** Public subscription estimates stay separate from checkout and never add a service to a basket. */
export async function serviceEstimateAnswer(env: Env, estimate: CatalogEstimate, plans: PublicTariff[]) {
  const sources: ChatSourceRef[] = [], lines: string[] = [];
  const services = (await Promise.all(estimate.serviceIds.map(id => catalogFacts(env, "service_id", id)))).flat();
  const service = services.length === 1 ? services[0] : undefined;
  const data = service?.data, id = String(data?.service_id ?? "");
  const name = String(data?.["Название"] ?? data?.["Дополнительный пакет ТВ"] ?? data?.["Подписка"] ?? data?.["Тариф"] ?? "");
  const { tariffPeriod, servicePeriod } = estimate;
  const monthly = data?.["₽/мес."];
  const term = data?.[servicePeriod + " дней, ₽"];
  const fee = typeof term === "number" ? term : servicePeriod === 30 && typeof monthly === "number" ? monthly : null;
  const serviceLabel = "«" + name + "»";
  const serviceLine = fee != null ? serviceLabel + " — " + fee + " ₽ за " + servicePeriod + " дней." :
    serviceLabel + " — платёж за " + servicePeriod + " дней не опубликован." + (typeof monthly === "number" ? " Помесячно — " + monthly + " ₽." : "");
  if (service) { lines.push(serviceLine); sources.push(service.source); }
  else if (estimate.standaloneIvi) lines.push("Отдельная цена подписки Иви в каталоге не опубликована.");
  else if (services.length) lines.push("Какой отдельный пакет посчитать: " + services.map(s => String(s.data["Название"] ?? s.data["Подписка"] ?? s.data["Тариф"] ?? s.data["Дополнительный пакет ТВ"])).join(", ") + "?");
  else lines.push("Как называется отдельная подписка или ТВ-пакет, который нужно прибавить?");
  if (!plans.length) lines.push("Как называется интернет-тариф и за какой срок планируете платить? Для примера достаточно названия тарифа.");
  const phone = id.startsWith("phone-");
  for (const plan of plans) {
    if (plan.source) sources.push(plan.source);
    const promo = plan.promotion;
    const payment = promo ? promo.activation_topup_rub : getPaymentForPeriod(plan, tariffPeriod);
    const cost = promo ? "для активации пополнить счёт на " + payment + " ₽, ставка по акции " + promo.monthly_price_rub + " ₽/мес." :
      payment == null ? "сумма за " + tariffPeriod + " дней не опубликована." : payment + " ₽ за " + tariffPeriod + " дней.";
    lines.push("Интернет «" + plan.name + "» — " + cost);
    if (data?.["Территория витрины"] === "Санкт-Петербург" && plan.zone_id !== "spb-apartment") {
      lines.push("Эта цена ТВ-пакета опубликована для Санкт-Петербурга. Для зоны тарифа общая сумма не подтверждена.");
      continue;
    }
    const included = estimate.standaloneIvi && plan.ivi === true;
    if (included) lines.push("Иви уже входит в интернет-тариф. Доплата за включённую подписку не требуется.");
    if (payment != null && (fee != null || included) && !phone) {
      const sum = payment + (fee ?? 0);
      const installation = getConnectionFeeRub(plan.zone, tariffPeriod);
      lines.push("При одновременной оплате интернета и подписки — " + sum + " ₽." +
        (installation != null ? " Разово за подключение дома ещё " + installation + " ₽, всего " + (sum + installation) + " ₽ без оборудования." :
          " Монтаж и оборудование в эту сумму не включены."));
      if (promo) {
        if (included || fee != null && servicePeriod === 30) lines.push("Пока действует акция, по ставкам интернета и подписки получается " + (promo.monthly_price_rub + (fee ?? 0)) + " ₽/мес. Пополнение при активации идёт на счёт.");
        lines.push(promo.after_promo_price_rub == null ?
          "После акции цена интернета не опубликована, поэтому дальнейшая общая сумма неизвестна." :
          "После акции интернет стоит " + promo.after_promo_price_rub + " ₽/мес.");
      }
      else if (fee != null) lines.push(tariffPeriod === 30 && servicePeriod === 30 ?
        "При тех же условиях следующий платёж за 30 дней — " + sum + " ₽." :
        "При продлении по тем же ставкам интернет оплачивается каждые " + tariffPeriod + " дней, подписка — каждые " + servicePeriod + " дней. До конца предоплаченного периода повторного платежа за него нет.");
    }
    if (phone && payment != null) {
      const note = (await catalogParagraphs(env, "TARIFS_RAG.md", "Домашняя телефония")).find(r => /пополнение/u.test(r.text));
      if (note) {
        lines.push(note.text); sources.push(note.source);
        const minimum = note.text.match(/не менее (\d+) ₽/u);
        const setup = data?.["Номер и монтаж, ₽"];
        if (minimum && typeof setup === "number") lines.push("За интернет, номер с монтажом и первое пополнение для звонков потребуется от " + (payment + setup + Number(minimum[1])) + " ₽. Возможный монтаж интернет-линии и оборудование считаются отдельно.");
      }
      if (fee != null && !promo && tariffPeriod === 30) lines.push("Затем базовые платежи за интернет и телефон — " + (payment + fee) + " ₽ за месяц. Стоимость звонков зависит от использования.");
    }
  }
  if (estimate.standaloneIvi && !services.length && plans.some(p => p.ivi !== true))
    lines.push("У этой карточки включение Иви не подтверждено. Могу отдельно посчитать интернет и ТВ-пакет «Медиа» с Иви.");
  const discussion: CatalogDiscussion = {kind: service && id.startsWith("tv-") ? "tv" : service ? "services" : "tariffs",
    features: [], shownIds: estimate.serviceIds.length ? estimate.serviceIds : estimate.tariffIds, estimate: {
      ...estimate, active: true, awaitingTariff: !plans.length, awaitingService: !service && !estimate.standaloneIvi,
    }};
  return {reply: "Справочный расчёт по каталогу.\n" + lines.join("\n"), sources, discussion};
}

export function asksBasketTotal(text: string): boolean {
  const total = /итого|итогов[а-я]* сумм|общ[а-я]* (?:сумм|стоимост)|во сколько (?:все |мне )?(?:обойдется|выйдет)|сколько.{0,25}(?:на старте|при подключении|получится в сумме|за все|платить сразу)|что входит в (?:расчет|сумму)|разбер[иите]*.{0,12}по (?:цене|сумме)/u;
  const wholeOrder = /(?:общ[а-я]*|итогов[а-я]*) платеж|(?:сумм[ауы]|заплачу|выйдет) (?:сразу|сейчас|вместе|без оборудован)|сколько (?:денег )?(?:приготовить|подготовить|отложить|всего|вместе|сразу|сейчас)|расчет.{0,38}(?:с покупкой|с роутером|с терминалом|с cudy|с deco|с eltex)/u;
  const billingTime = /(?:перв|втор|следующ)[а-я]* (?:месяц|платеж|списани|продлен)|через (?:месяц|30 дней)|при продлении/u;
  return total.test(text) || wholeOrder.test(text) || billingTime.test(text) && /сколько|обойдет|заплачу|платить|спишут|сумм|выйдет|посчита|како[йе].{0,30}(?:платеж|списание)/u.test(text);
}

/** Relative months describe when a bill arrives, not the internet prepayment period. */
export function basketBillingText(text: string) {
  return text.replace(/(?:перв|втор|следующ)[а-я]*\s+месяц[а-я]*|через (?:месяц|30 дней)/gu, " ");
}

// A previously calculated basket may be reused only when the period is the sole new input.
// Unrecognised words may denote a new product or purchase condition and require clarification.
const quotePeriodWords = new Set(
  ("а и если бы в на за при с со то что мне это тот та те тем теми такой же сколько сразу всего " +
   "вместе итого будет стоит выйдет заплачу получится обойдется подключении старте день дней суток " +
   "три шесть один полгода 30 90 180 365").split(" "),
);
export function onlyQuotePeriodChanges(text: string): boolean {
  const words = text.match(/[\p{L}\p{N}-]+/gu) ?? [];
  const item = /^(?:сам|прежн|тариф|роутер|комплект|набор|позиц|оборудовани|услови)[а-я]*$/u;
  const period = /^(?:посчита|пересчита|оплат|предоплат|срок|дн|месяц|квартал|год)[а-я]*$/u;
  return words.every(word => quotePeriodWords.has(word) || item.test(word) || period.test(word));
}

/** A quotation may include equipment the customer has not yet added to the order. */
export async function estimateEquipmentBundle(env: Env, state: SessionState, text: string) {
  const together = /(?:оба|обе|оба устройства|и то и другое)\s+(?:купить|покупа[ею]|выкупить)|купить\s+(?:их\s+)?оба/u.test(text);
  const reference = /(?:расчет|посчита[а-я]*|смет[ау]).{0,48}\sс\s+(?:роутер|комплект|cudy|tp-link|deco)|(?:хочу|нужен)\s+(?:именно\s+)?(?:набор|комплект)/u.test(text);
  if ((!together && !reference) || /(?:^|\s)(?:не|без|или|либо|вместо)\s|со своим/u.test(text))
    return { state, note: "" };
  if (/\d\s*(?:₽|руб)/u.test(text))
    return {state, question: "Уточните, пожалуйста, к какой позиции относится указанная цена. Сверю её с каталогом перед общим расчётом."};
  const mentions = deviceMentions(text);
  if (mentions.length !== 1) return {state, question: "Какую одну модель роутера и какой комплект учесть в общей сумме?"};
  let model = mentions[0].value;
  const quantity = text.match(/(?:из\s+)?(одн[а-я]*|двух|два|две|трех|три|четырех|четыре|\d+)\s+(?:штук|узл|устройств)/u)?.[1];
  if (quantity) {
    const count = /^одн/u.test(quantity) ? 1 : /^(?:двух|два|две)$/u.test(quantity) ? 2 :
      /^(?:трех|три)$/u.test(quantity) ? 3 : /^(?:четырех|четыре)$/u.test(quantity) ? 4 : Number(quantity);
    model += " (" + count + "-Pack)";
  }
  const router = await applyRouterOrder(env, state, {kind: "purchase", model}, true);
  if (router.blocked) return {state, question: router.reply};
  let quote = router.state;
  if (together) {
    if (!/(?:терминал|eltex|онт|\bont\b)/u.test(text))
      return {state, question: "Роутер учту. Какое второе устройство и в каком количестве прибавить к расчёту?"};
    const terminalLabel = text.match(/(?:терминал[а-я]*|онт|\bont\b)\s+([a-z][a-z0-9-]*(?:\s+[a-z][a-z0-9-]*)*)/u)?.[1];
    const terminal = await applyTerminalOrder(env, quote, {mode: "buy", modelLabel: terminalLabel});
    if (terminal.state.pendingTerminalOrder) return {state, question: terminal.reply};
    quote = terminal.state;
  }
  return {state: quote, note: "Если покупать указанное оборудование у SkyNet, расчёт такой. "};
}

/** Read the checkout snapshot after the customer's choices have been applied. */
export function basketPaymentAnswer(state: SessionState, prepared: PreparedApplication, conditionalPromo = false): string {
  if (!state.selectedTariffId)
    return "Какой тариф и срок оплаты посчитать? Можно назвать их для справки. В первый платёж войдут предоплата за интернет и выбранное оборудование.";
  const snap = prepared.snapshot;
  const missing = new Set(prepared.missingFields);
  if (missing.has("tariff_confirmation")) return "Какой тариф и срок оплаты взять для расчёта? Предыдущий выбор требует подтверждения.";
  if (missing.has("address_confirmation")) return "Для расчёта по условиям дома уточните адрес подключения.";
  if (missing.has("equipment_choice") || missing.has("equipment")) return "Для точного расчёта уточните выбранное оборудование и способ получения. Какую модель покупаете или арендуете?";
  if (!snap || missing.has("valid_tariff") && !(conditionalPromo && snap.tariff.promotion)) return "Пока не могу подтвердить итог по этим условиям. " + (prepared.warnings[0] ?? "Уточните доступный тариф и срок оплаты.");
  const plan = snap.tariff;
  if (plan.paymentRub == null) return "Платёж за выбранный срок в каталоге не указан.";
  const rent = snap.totalEquipmentMonthlyRub;
  const details: string[] = [];
  if (plan.promotion) details.push("пополнение для активации «" + plan.name + "» — " + plan.paymentRub + " ₽");
  else details.push("тариф «" + plan.name + "» за " + plan.periodDays + " дней — " + plan.paymentRub + " ₽");
  if (plan.connectionFeeRub != null) details.push("разово за подключение — " + plan.connectionFeeRub + " ₽");
  for (const item of snap.equipment) details.push(item.model + (item.acquisitionType === "rent" ? " в аренду — " : " в покупку — ") + item.priceRub + (item.acquisitionType === "rent" ? " ₽/мес." : " ₽ разово"));
  const lines = ["При подключении по выбранным позициям — " + snap.totalDueNowRub + " ₽. В эту сумму входят " + details.join(", ").replace(/\.$/u, "") + "."];
  if (plan.promotion) {
    const promo = plan.promotion;
    if (conditionalPromo) {
      if (snap.address.promoEligibility !== "demo_eligible") lines.push("Участие этого дома в акции нужно подтвердить.");
      if (promo.new_subscriber_required) lines.push("Ставка действует для новых абонентов.");
      if (promo.promo_code_required) lines.push("Для подключения потребуется промокод.");
    }
    const monthly = publishedRubles(promo.monthly_price_rub);
    const regular = publishedRubles(promo.after_promo_price_rub);
    if (monthly != null) lines.push("Пока действует акция, начисления за месяц — " + (monthly + rent) + " ₽. Интернет списывается с пополненного баланса.");
    if (promo.duration_months == null) lines.push("Продолжительность скидки не указана, поэтому сумму за второй месяц подтвердить нельзя.");
    else lines.push("Скидка действует " + promo.duration_months + " мес.");
    lines.push(regular == null ? "Ставка после акции не опубликована." : "После акции по тем же позициям — " + (regular + rent) + " ₽/мес.");
  } else if (plan.periodDays === 30) {
    lines.push("За следующий месяц — " + (plan.paymentRub + rent) + " ₽" + (rent ? " (" + plan.paymentRub + " ₽ за интернет и " + rent + " ₽ за аренду)." : " за интернет."));
  } else {
    lines.push("Во втором месяце — " + rent + " ₽" + (rent ? " за аренду." : ".") + " Интернет за этот месяц уже оплачен. При следующем продлении через " + plan.periodDays + " дней — " + plan.paymentRub + " ₽ за тариф." + (rent ? " Аренда по-прежнему оплачивается ежемесячно." : ""));
  }
  if (plan.connectionFeeRub == null) lines.push("Отдельная цена подключения (монтажа) для дома в справочнике не указана.");
  if (missing.has("ont_mode")) lines.push("Для полного итога уточните, у вас свой оптический терминал или посчитать его покупку либо аренду?");
  if (missing.has("router_decision")) lines.push("Для полного итога уточните, оставляете свой роутер или посчитать покупку?");
  return lines.join(" ");
}

export function asksCurrentBasketTotal(text: string, state: SessionState): boolean {
  return asksBasketTotal(text) && !asksServiceEstimate(text, state) && !/если|вместо|сравн|друг[а-я]* тариф/u.test(text);
}
