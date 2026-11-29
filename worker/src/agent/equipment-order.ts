import { getOntDevice, getRouterOffers, getRouterSpecs } from "../domain/routers.ts";
import type { Env, SessionState } from "../types.ts";
import { deviceMentions, namedTariffs, replacementModel, selectsTariff } from "./commercial-intents.ts";
import { readRouterModel } from "./router-model.ts";
import { interpretUtterance } from "./utterance.ts";

const device = /роутер|маршрутизатор|cudy|deco|archer|wr\d|m3000|оборудован/u;
const ownDevice = /у меня (?:дома )?(?:уже )?(?:есть |стоит )?|у нас (?:уже )?(?:есть |стоит )?|со своим|(?:мо[йеия]|наш|сво[йияе])[а-я]*\s+(?:стар[а-я]* |домашн[а-я]* )?(?:роутер|маршрутизатор|модел)|на (?:моей )?наклейке|пользуюсь|уже купил|уже имеется/u;
const buying = /(?:^|\s)(?:беру|берем|возьму|возьмем|куплю|купим|покупа(?:ю|ем)|заказыва(?:ю|ем)|добав[ьи][а-я]*|добавьте|включите|доложите|оформите|оформляй(?:те)?|положите|выбира(?:ю|ем)|хо(?:чу|тим) (?:купить|взять)|в покупку)(?=$|[\s,.:])/u;
const decline = /(?:не (?:буду |хочу |надо |нужно )?(?:покупать|брать|беру|возьму|добав[а-я]*|оформля[а-я]*)|(?:покупать|брать) не (?:буду|хочу)|не нужен|не нужна|без (?:покупки|нового роутера)|убер[иу][а-я]*|убира[а-я]*|убрать|удал[иья][а-я]*|исключ[иу][а-я]*|откажусь от|отмен[ияи][а-я]* покупк|обойдусь своим|остав[а-я]* (?:свой|старый|текущий))/u;
const tentative = /(?:^|\s)(?:если|может быть|может,?|возможно|наверное|кажется|присматриваюсь|думаю|сомневаюсь|пока не уверен[а]?|не уверен[а]?|не знаю|сравни[а-я]*|сколько|стоит ли|можно ли|а что|интересуюсь)(?=$|[\s,.?])/u;
const purchaseHardware = /(?:нов[а-я]* (?:роутер|маршрутизатор)|(?:роутер|маршрутизатор) (?:из каталога|от вас)|в комплект|за\s+\d|с покупкой|в покупку)/u;
const keepPurchase = /не (?:надо |нужно |хочу )?(?:отмен|убир|убер|удал|исключ)/u;
const withdrawPurchase = /(?:убира[а-я]*|убер[а-я]*|исключ[а-я]*|отмен[а-я]*)\s+(?:эту\s+)?покупку(?=$|[,.!;]|\s+(?:пока|совсем|полностью)(?=$|[.\s]))/u;
const asksForm = /(?:откр[а-я]*|покаж[иа-т]*|подготов[а-я]*|заполн[а-я]*|перей[а-я]*|давай[а-я]*|готов[а-я]*|оформ[а-я]*)\s+(?:уже |к |в )?(?:форм[ауе]|заявк[ауе]|оформлени[ею])|(?:к оформлению|оформляем заявку)/u;

export function requestsOrderForm(text: string): boolean {
  const instruction = interpretUtterance(text).statements;
  return (asksForm.test(instruction) || /(?:хочу|хотим|дайте|пришлите|можно сразу|мне|нам) (?:уже |сразу )?(?:форму|оформиться)|(?:можно|давайте|готов[аы]?) (?:уже |сразу )?оформ(?:ляться|лять|ить|иться)(?=$|[\s,.!])/u.test(instruction)) &&
    !/не (?:нужно |надо |хочу )?(?:откр|оформ|отправ)|не (?:хочу|надо) форму|как (?:открыть|оформить|заполнить)|можно ли/u.test(instruction);
}

export function keepsOwnRouter(statement: string): boolean {
  if (!statement || /(?:не (?:буду |хочу )?(?:остав|сохран)|передумал[аи]? остав|сомневаюсь|не уверен)/u.test(statement)) return false;
  if (/(?:со своим|с моим|с нашим)\s+(?:(?:новым|домашним|старым)\s+)?(?:роутером|маршрутизатором|cudy|archer|deco|tp-link|wr\d)/u.test(statement) &&
      (namedTariffs(statement).length || requestsOrderForm(statement) || selectsTariff(statement))) return true;
  if (/(?:^|[,;.!]\s*)со своим(?:\s+(?:роутером|маршрутизатором))?(?=$|[,;.!])/u.test(statement)) return true;
  return /(?:оставля[юе]|оставлю|оставим|оставьте|сохраня[юе]|сохраню|сохраним|сохраните|подключу|использую|буду использовать|продолжу использовать|хочу оставить)[а-я]*\s+(?:пока |все же )?(?:свой|мой|наш|старый|текущий)(?:\s+(?:(?:старый|домашний|текущий) )?(?:роутер|маршрутизатор)|(?=$|[,!.]|\s+и\s))|(?:свой|мой)\s+(?:роутер|маршрутизатор)[а-я]*\s+(?:оставляю|оставлю|сохраняю)|обойдусь своим|останусь со своим/u.test(statement);
}

type RouterOrder =
  | { kind: "purchase"; model: string; price?: number; differentModel?: boolean }
  | { kind: "unclear" | "cancel" | "enquiry" };

function statedPurchasePrice(afterModel: string): number | undefined {
  const clause = afterModel.split(/\s+(?:и|плюс|вместе с)\s+/u)[0];
  if (namedTariffs(clause).length) return undefined;
  const amount = /(?:за\s+|по цене\s+)?(\d{1,3}(?:[ \u00a0]\d{3})+|\d+(?:[.,]\d+)?)\s*(тыс(?:яч[а-я]*)?\.?)?\s*(?:₽|руб[а-я]*|р\.(?=$|\s|,))/u.exec(clause) ??
    /(?:^|\s)за\s+(\d{2,6})(?=\s*(?:$|[,.;!]))/u.exec(clause);
  if (!amount) return undefined;
  return Number(amount[1].replace(/\s/g, "").replace(",", ".")) * (amount[2] ? 1000 : 1);
}

/** Identify the provider's side of an equipment request, independently of whether it is an order or an estimate. */
export function providerRouterChoice(text: string): RouterOrder | undefined {
  const choices: RouterOrder[] = [];
  for (const part of text.split(/[,;!?]|\.(?=\s|$)|\s+(?:но|а)\s+|\s+и\s+(?=(?:куп|приобрет|терминал|ont|eltex))/u)) {
    if (!device.test(part) || /(?:со?\s+сво[еия]|(?:мой|наш)\s+(?:новый |старый )?(?:роутер|cudy)|без (?:нового |покупки )?роутера|у (?:нас|меня) (?:он |уже )?есть)|не\s+(?:(?:буду|хочу|надо|нужно)\s+)?(?:купи|покуп|беру|добав|приобрет)|не нужен/u.test(part)) continue;
    const seller = /(?:с|со)\s+(?:ваш[а-я]*|нов[а-я]*\s+от вас)|(?:роутер|маршрутизатор|cudy|deco)[^,.!?]{0,23}(?:у вас|от вас|провайдера|из каталога)/u.test(part);
    const acquisition = /(?<![а-я])(?:купить|куплю|купим|покупа(?:ю|ем)|покупк[уойа]+|приобрести|приобрет[уе]м?|заказать у вас|взять у вас)(?![а-я])/u.test(part);
    if (!seller && !acquisition) continue;
    const mentions = deviceMentions(part);
    const model = mentions[0]?.value ?? readRouterModel(part);
    if (!model || mentions.length > 1 || /\s(?:или|либо)\s/u.test(part)) {
      choices.push({kind: "unclear"});
      continue;
    }
    const after = mentions[0]?.end ?? part.indexOf(model.toLowerCase()) + model.length;
    const price = statedPurchasePrice(part.slice(after));
    choices.push({kind: "purchase", model, ...(price === undefined ? {} : {price}),
      ...(/друг(?:ой|им|ую|ого|ая)|вместо ранее выбран/u.test(part) ? {differentModel:true} : {})});
  }
  if (choices.length > 1) return {kind: "unclear"};
  return choices[0];
}

export function routerOrder(text: string, state: SessionState): { order?: RouterOrder; owner?: string } {
  const speech = interpretUtterance(text);
  const askedAboutDevice = device.test(speech.enquiry) || !!readRouterModel(speech.enquiry);
  if ((state.chosenRouterPurchaseId || state.selectedEquipmentIds.some(id => id !== "eltex-ntu-1l")) && device.test(text) &&
      /сомневаюсь.{0,22}(?:в покупке|покупать|брать)|не уверен[а]?.{0,28}(?:брать|покупать|насчет покупки)|пока не решил[аи]?.{0,20}(?:покупать|брать)/u.test(text))
    return { order: { kind: "unclear" } };
  if (speech.enquiry && !speech.statements) return { order: askedAboutDevice ? { kind: "enquiry" } : undefined };
  if (speech.enquiry) text = speech.statements;
  // A genuine exchange has a separate source and destination (“replace A with B”).
  const swap = replacementModel(text, false);
  const clauses = text.split(/[,;!?](?!\d)|\.(?=\s+[а-я])|\s+(?:но|а|зато)\s+|\s+(?:и|\+)\s+(?=(?:не |у меня|мой |со своим|возьму|беру|новый |роутер |маршрутизатор |терминал|ont|онт|eltex|добав|куп|откр|оформ|откажусь))/u);
  const all: { model: string; price?: number; differentModel?: boolean }[] = [];
  let owner: string | undefined, enquiry = false, rejected = false, ambiguous = false;
  let tariffOrder = false;
  for (const clause of clauses) {
    if (/(?:терминал|(?<![a-zа-я])(?:eltex|ont|онт)(?![a-zа-я]))/u.test(clause) && !device.test(clause)) continue;
    const mentions = deviceMentions(clause).filter(m => !/^m\d+$/u.test(m.value) || /cudy|deco|роутер|(?:^|\s)m3000/u.test(clause));
    const model = readRouterModel(clause);
    // The action can govern a second object: “оформите тариф и покупку …”.
    const knownBuy = buying.test(clause) || /^\s*(?:купить|приобрести)\s/u.test(clause) ||
      tariffOrder && /^\s*(?:с\s+)?покупк(?:у|ой)\s/u.test(clause);
    const hasDevice = !!model || device.test(clause);
    if (keepPurchase.test(clause)) continue;
    const negative = decline.test(clause);
    const hypothetical = tentative.test(clause);
    if (!hypothetical && !negative && namedTariffs(clause).length && (selectsTariff(clause) || /хочу тариф|нужен тариф/u.test(clause))) tariffOrder = true;
    if (!hasDevice) {
      const routerInOrder = all.length || state.chosenRouterPurchaseId || state.equipmentChangePending ||
        state.selectedEquipmentIds.some(id => id !== "eltex-ntu-1l");
      if (!hypothetical && routerInOrder && (withdrawPurchase.test(clause) ||
          /не (?:добавляйте|покупайте|берите) (?:его|роутер)|без (?:него|покупки роутера)|обойдусь своим|(?:продолж[ау]|остаюсь|останусь) со своим/u.test(clause))) {
        rejected = true;
        all.length = 0;
      }
      continue;
    }
    const modelOwned = model && /(?:^|\s)(?:мой|наш|свой)\s+(?:старый |домашний )?[a-z]/u.test(clause);
    const inUse = /(?:дома|у родителей|на кухне) (?:сейчас |уже )?(?:стоит|установлен|лежит)|(?:стоит|установлен|лежит) (?:сейчас |уже )?(?:дома|у родителей|на кухне)/u.test(clause);
    const owned = (ownDevice.test(clause) || modelOwned || inUse) && !/если|у меня будет|у меня нет|для (?:моего|своего)/u.test(clause);
    if (negative && !hypothetical) {
      if (owned && model && /остав[а-я]* (?:свой|мой|старый)|со своим/u.test(clause)) owner = model;
      rejected = true; all.length = 0; continue;
    }
    if (hypothetical || /[?]/u.test(text) && !knownBuy && !tariffOrder && !owned) {
      enquiry = true;
      if ((state.chosenRouterPurchaseId || state.selectedEquipmentIds.some(id => id !== "eltex-ntu-1l")) &&
          /сомневаюсь|не уверен|пока не знаю|передумал/u.test(clause)) ambiguous = true;
      continue;
    }
    if (owned && model && (!knownBuy || /(?:со своим|мой роутер|мой старый|уже купил|уже есть)/u.test(clause))) {
      owner = model;
      if (state.chosenRouterPurchaseId && /со своим|с моим|с нашим/u.test(clause) && (tariffOrder || namedTariffs(clause).length || requestsOrderForm(text) || /останусь|подключ[а-я]*|продолж[а-я]*/u.test(clause))) {
        rejected = true; all.length = 0;
      }
      continue;
    }
    const wantsModel = /(?:хочу|нужен|рассматриваю|смотрю на|интересует|понравился).{0,32}(?:роутер|маршрутизатор|cudy|archer|deco|wr\d|m3000)/u.test(clause);
    const confirmsPending = !!state.equipmentChangePending && !state.chosenRouterPurchaseId && !!model &&
      !owned && /подтвержда[ею]|выбира[ею]|(?:оформ|бер[еу]м|беру)|давайте|(?:^|[,.])\s*(?:cudy|tp-link|archer|deco|wr\d|m3000)/u.test(text);
    const providerChoice = providerRouterChoice(clause);
    const orderContext = knownBuy || confirmsPending || !!providerChoice && (tariffOrder || requestsOrderForm(text) || selectsTariff(text) || namedTariffs(clause).length > 0) ||
      wantsModel && /(?:хочу|нужен)/u.test(clause) && /(?:за \d|в заказ|к заявке|в покупку)/u.test(clause) ||
      tariffOrder && (purchaseHardware.test(clause) || !!model && /\+|\sи\s|\sс\s/u.test(text)) ||
      requestsOrderForm(text) && purchaseHardware.test(clause);
    if (!orderContext) {
      enquiry ||= wantsModel || !owned && /в продаже|из каталога|по цене|за\s+\d|новый роутер|новый маршрутизатор/u.test(clause);
      continue;
    }
    if (/\s(?:или|либо)\s|подум[а-я]*|сравни[а-я]*/u.test(clause) || mentions.length > 1 || !model) { ambiguous = true; continue; }
    const code = mentions[0]?.value ?? model;
    const priceText = clause.slice(mentions[0]?.end ?? 0);
    const price = statedPurchasePrice(priceText) ?? (mentions[0] ? statedPurchasePrice(clause.slice(0, mentions[0].start)) : undefined);
    all.push({ model: code, ...(price !== undefined ? { price } : {}),
      ...(providerChoice?.kind === "purchase" && providerChoice.differentModel ? {differentModel:true} : {}) });
  }
  if (swap !== undefined && swap !== false) {
    if (!swap || ambiguous && all.length > 1) return { order: { kind: "unclear" }, owner };
    const marker = deviceMentions(text).reverse().find(m => m.value === swap);
    const quoted = marker ? statedPurchasePrice(text.slice(marker.end)) : undefined;
    return { order: { kind: "purchase", model: swap, ...(quoted !== undefined ? { price: quoted } : {}) }, owner };
  }
  if (ambiguous || all.length > 1 && new Set(all.map(x => x.model)).size > 1) return { order: { kind: "unclear" }, owner };
  if (all.length) return { order: { kind: "purchase", ...all[all.length - 1] }, owner };
  if (rejected) return { order: { kind: "cancel" }, owner };
  return { order: enquiry || askedAboutDevice ? { kind: "enquiry" } : undefined, owner };
}

type TerminalOrder = (NonNullable<SessionState["pendingTerminalOrder"]> & { modelLabel?: string }) | "remove";

/** A shared verb can have two objects. A price belongs only to the item in its own clause. */
export function terminalOrder(text: string): TerminalOrder | undefined {
  const speech = interpretUtterance(text);
  if (!speech.statements) return;
  for (const sentence of speech.statements.split(/[.!?;](?=\s|$)/u)) {
    let ordering = false;
    let purchase = false;
    for (const clause of sentence.split(/,\s*|\s+и\s+|\s+(?:но|а)\s+/u)) {
      if (tentative.test(clause) || /(?:^|\s)не хо(?:чу|тим) (?:купить|приобрести)/u.test(clause)) { ordering = false; purchase = false; continue; }
      if (/(?:куплю|купим|покупа[ею][а-я]*|покупк[ау]|приобрета[юе][а-я]*|в собственность|выкупа[ею][а-я]*)/u.test(clause) ||
          /(?:^\s*|(?<![а-я])хо(?:чу|тим)\s+)(?:купить|приобрести)(?=$|[\s.!])/u.test(clause)) purchase = true;
      if (buying.test(clause) || purchase || /арендую|арендуем/u.test(clause)) ordering = true;
      const marker = /(?<![а-яa-z0-9])(?:терминал[а-я]*|оптическ[а-я]+\s+терминал[а-я]*|ont|онт|eltex)(?![а-яa-z0-9])/u.exec(clause);
      if (!marker || keepPurchase.test(clause)) continue;
      const broken = /сломал|неисправ|не работает|нет сво[еия]|без сво[еия]|нет (?:уже )?терминал/u.test(clause);
      if (!broken && /со своим|(?:оставл[яю]|возьм[еу]|использу[юе])\S* (?:свой|наш)|уже (?:стоит|есть)|у (?:меня|нас) (?:уже )?есть|свой (?:терминал|ont|онт) (?:есть|имеется)/u.test(clause)) return { mode: "client_has_ont" };
      if (decline.test(clause) || /без (?:терминала|ont|онт)/u.test(clause)) return "remove";
      if (/не\s+(?:в\s+)?аренд|аренд[а-я]*\s+не\s|не\s+(?:выкуп|покуп|берем)/u.test(clause)) return {mode: null};
      const rent = /аренд[а-я]*/u.test(clause);
      if (!ordering && !(rent && /^\s*(?:терминал|ont|онт)(?: eltex)?\s+в аренду[.!]?$/u.test(clause))) continue;
      const after = clause.slice(marker.index + marker[0].length);
      if (/\sили\s|\sлибо\s/u.test(clause)) return {mode: null};
      const label = (marker[0] === "eltex" ? "eltex" + after : after).trim().match(/^([a-z][a-z0-9-]*(?:\s+[a-z][a-z0-9-]*)*)/u)?.[1];
      const price = statedPurchasePrice(after);
      const mode = rent ? "rent" : purchase || price !== undefined ? "buy" : null;
      return {mode, ...(label && label !== "ont" ? {modelLabel: label} : {}), ...(price === undefined ? {} : {price})};
    }
  }
}

export async function applyTerminalOrder(env: Env, state: SessionState, order: TerminalOrder) {
  const selectedEquipmentIds = state.selectedEquipmentIds.filter(id => id !== "eltex-ntu-1l");
  const next = {...state, selectedEquipmentIds, ontMode: null, pendingTerminalOrder: undefined, pendingFormForOnt: false, confirmed: false};
  if (order === "remove") return {state: next, reply: "Убрал терминал из платного комплекта."};
  const ont = await getOntDevice(env.DB);
  const model = ont?.model.toLowerCase() ?? "";
  const known = !order.modelLabel || [model, ...model.split(/\s+/u)].includes(order.modelLabel);
  // Persist only catalogue-compatible choices and numeric prices; a typed label stays in this turn.
  if (!state.resolvedAddress?.address) return {state: {...next, pendingTerminalOrder: {mode: known ? order.mode : null, price: order.price}}, reply: "Проверю возможность установки терминала по адресу."};
  if (state.resolvedAddress.technology !== "PON") return {state: {...next, pendingTerminalOrder: {mode: null}}, reply: "Для этого дома в каталоге нет подключения с таким терминалом. Чтобы продолжить без него, напишите «без терминала»."};
  const price = order.mode === "rent" ? ont?.offer?.monthly_rent_rub : ont?.offer?.price_rub;
  const offered = ont?.offer?.type === "purchase_or_rent" || ont?.offer?.type === (order.mode === "rent" ? "rent" : "purchase");
  if (!ont || !known || !order.mode || order.mode !== "client_has_ont" && (!offered || price == null || order.price !== undefined && order.price !== price))
    return {state: {...next, pendingTerminalOrder: {mode: null}}, reply: "Уточните выбор оптического терминала. " +
      (ont?.offer ? ont.model + ": покупка " + ont.offer.price_rub + " ₽, аренда " + ont.offer.monthly_rent_rub + " ₽/мес. Можно указать свой терминал." : "Доступные условия проверит оператор.")};
  const own = order.mode === "client_has_ont";
  return {state: {...next, ontMode: order.mode, selectedEquipmentIds: own ? selectedEquipmentIds : [...selectedEquipmentIds, ont.id]},
    reply: own ? "Записал ваш собственный терминал." : ont.model + ": " + (order.mode === "rent" ? "аренда " + price + " ₽/мес." : "покупка " + price + " ₽.")};
}

export async function applyRouterOrder(env: Env, state: SessionState, order: RouterOrder, forEstimate = false): Promise<{ state: SessionState; reply: string; blocked?: boolean }> {
  if (order.kind === "enquiry") return { state, reply: "" };
  const retained = state.selectedEquipmentIds.filter(id => id === "eltex-ntu-1l");
  if (order.kind === "cancel") return { state: { ...state, selectedEquipmentIds: retained,
    chosenRouterPurchaseId: undefined, equipmentChangePending: false, pendingFormForOnt: false, confirmed: false }, reply: "Покупка роутера исключена из комплекта." };
  let spec = order.kind === "purchase" ? await getRouterSpecs(env.DB, order.model) : null;
  const offers = !spec ? (await getRouterOffers(env.DB, 0)).filter(item =>
    item.offer?.price_rub != null && (item.offer.type === "purchase" || item.offer.type === "purchase_or_rent")) : [];
  let choices = offers;
  if (!spec && order.kind === "purchase" && /^[a-z]+(?:-[a-z]+)?$/iu.test(order.model)) {
    const brand = order.model.toLowerCase();
    const branded = offers.filter(item => item.model.split(/\s/u)[0].toLowerCase() === brand);
    const previouslyChosen = !order.differentModel && !state.equipmentChangePending ? state.chosenRouterPurchaseId : undefined;
    const matches = order.price === undefined ? branded.filter(item => item.id === previouslyChosen) :
      branded.filter(item => item.offer?.price_rub === order.price);
    if (matches.length === 1) spec = matches[0];
    else if (previouslyChosen) spec = matches.find(item => item.id === previouslyChosen) ?? null;
    choices = matches.length ? matches : branded.length ? branded : offers;
  }
  if (spec?.device_role !== "router" || spec.offer?.price_rub == null || !["purchase", "purchase_or_rent"].includes(spec.offer.type)) return {
    state: { ...state, chosenRouterPurchaseId: undefined, equipmentChangePending: true, pendingFormForOnt: false, confirmed: false },
    reply: (forEstimate ? "Какую модель учесть в расчёте с покупкой роутера? " : "Какую одну модель добавить к заявке? ") +
      choices.slice(0, 3).map(item => item.model + " — " + item.offer!.price_rub + " ₽").join(", ") +
      (choices.length ? ". " : "") + (forEstimate ? "Итог за первый месяц зависит от выбранной модели." : "До выбора покупка не согласована."), blocked: true };
  const price = spec.offer.price_rub;
  if (order.kind === "purchase" && order.price !== undefined && order.price !== price) return {
    state: { ...state, chosenRouterPurchaseId: spec.id, selectedEquipmentIds: retained, equipmentChangePending: true, pendingFormForOnt: false, confirmed: false },
    reply: "В каталоге «" + spec.model + "» стоит " + price + " ₽ за покупку. " + (forEstimate ? "Посчитать общую стоимость с этой ценой?" :
      "Подтвердите покупку этой модели за " + price + " ₽ или продолжите без неё. До подтверждения её стоимость не включена."), blocked: true };
  return { state: { ...state, chosenRouterPurchaseId: spec.id, equipmentChangePending: false, pendingFormForOnt: false, keepCurrentRouter: false,
    confirmed: false, selectedEquipmentIds: state.selectedTariffId ? [spec.id, ...retained] : retained },
    reply: "Вы выбрали «" + spec.model + "» за " + price + " ₽ разово. " +
      (state.selectedTariffId ? "Покупка включена в комплект." : "Добавлю эту позицию к смете после выбора доступного тарифа.") };
}
