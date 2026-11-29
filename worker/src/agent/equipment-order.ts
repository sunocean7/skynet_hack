import { getRouterSpecs } from "../domain/routers.ts";
import type { Env, SessionState } from "../types.ts";
import { deviceMentions, namedTariffs, replacementModel, selectsTariff } from "./commercial-intents.ts";
import { readRouterModel } from "./router-model.ts";
import { interpretUtterance } from "./utterance.ts";

const device = /роутер|маршрутизатор|cudy|deco|archer|wr\d|m3000|оборудован/u;
const ownDevice = /у меня (?:дома )?(?:уже )?(?:есть |стоит )?|у нас (?:уже )?(?:есть |стоит )?|со своим|(?:мо[йеия]|наш|сво[йияе])[а-я]*\s+(?:стар[а-я]* |домашн[а-я]* )?(?:роутер|маршрутизатор|модел)|на (?:моей )?наклейке|пользуюсь|уже купил|уже имеется/u;
const buying = /(?:^|\s)(?:беру|возьму|возьмем|куплю|покупаю|заказываю|добав[ьи][а-я]*|добавьте|включите|доложите|оформите|оформляй(?:те)?|положите|выбираю|хочу купить|хочу взять|в покупку)(?=$|[\s,.:])/u;
const decline = /(?:не (?:буду |хочу |надо |нужно )?(?:покупать|брать|беру|возьму|добав[а-я]*|оформля[а-я]*)|(?:покупать|брать) не (?:буду|хочу)|не нужен|не нужна|без (?:покупки|нового роутера)|убер[иу][а-я]*|убира[а-я]*|убрать|удал[иья][а-я]*|исключ[иу][а-я]*|откажусь от|отмен[ияи][а-я]* покупк|обойдусь своим|остав[а-я]* (?:свой|старый|текущий))/u;
const tentative = /(?:^|\s)(?:если|может быть|может,?|возможно|наверное|кажется|присматриваюсь|думаю|сомневаюсь|пока не уверен[а]?|не уверен[а]?|не знаю|сравни[а-я]*|сколько|стоит ли|можно ли|а что|интересуюсь)(?=$|[\s,.?])/u;
const purchaseHardware = /(?:нов[а-я]* (?:роутер|маршрутизатор)|(?:роутер|маршрутизатор) (?:из каталога|от вас)|в комплект|за\s+\d|с покупкой|в покупку)/u;
const keepPurchase = /не (?:надо |нужно |хочу )?(?:отмен|убир|убер|удал|исключ)/u;
const withdrawPurchase = /(?:убира[а-я]*|убер[а-я]*|исключ[а-я]*|отмен[а-я]*)\s+(?:эту\s+)?покупку(?=$|[,.!;]|\s+(?:пока|совсем|полностью)(?=$|[.\s]))/u;
const asksForm = /(?:откр[а-я]*|покаж[иа-т]*|заполн[а-я]*|перей[а-я]*|давай[а-я]*|готов[а-я]*|оформ[а-я]*)\s+(?:уже |к |в )?(?:форм[ауе]|заявк[ауе]|оформлени[ею])|(?:к оформлению|оформляем заявку)/u;

export function requestsOrderForm(text: string): boolean {
  const instruction = interpretUtterance(text).statements;
  return (asksForm.test(instruction) || /(?:хочу|хотим|дайте|пришлите|можно сразу) (?:уже |сразу )?(?:форму|оформиться)|(?:можно|готов[аы]?) (?:уже |сразу )?оформ(?:лять|ить|иться)(?=$|[\s,.!])/u.test(instruction)) &&
    !/не (?:нужно |надо |хочу )?(?:откр|оформ|отправ)|не (?:хочу|надо) форму|как (?:открыть|оформить|заполнить)|можно ли/u.test(instruction);
}

export function keepsOwnRouter(statement: string): boolean {
  if (!statement || /(?:не (?:буду |хочу )?(?:остав|сохран)|передумал[аи]? остав|сомневаюсь|не уверен)/u.test(statement)) return false;
  if (/(?:^|[,;.!]\s*)со своим(?:\s+(?:роутером|маршрутизатором))?(?=$|[,;.!])/u.test(statement)) return true;
  return /(?:оставля[юе]|оставлю|оставим|оставьте|сохраня[юе]|сохраню|сохраним|сохраните|подключу|использую|буду использовать|продолжу использовать|хочу оставить)[а-я]*\s+(?:пока |все же )?(?:свой|мой|наш|старый|текущий)(?:\s+(?:(?:старый|домашний|текущий) )?(?:роутер|маршрутизатор)|(?=$|[,!.]|\s+и\s))|(?:свой|мой)\s+(?:роутер|маршрутизатор)[а-я]*\s+(?:оставляю|оставлю|сохраняю)|обойдусь своим|останусь со своим/u.test(statement);
}

type RouterOrder =
  | { kind: "purchase"; model: string; price?: number }
  | { kind: "unclear" | "cancel" | "enquiry" };

function statedPurchasePrice(afterModel: string): number | undefined {
  const clause = afterModel.split(/\s+(?:и|плюс|вместе с)\s+/u)[0];
  if (namedTariffs(clause).length) return undefined;
  const amount = /(?:за\s+|по цене\s+)?(\d{1,3}(?:[ \u00a0]\d{3})+|\d+(?:[.,]\d+)?)\s*(тыс(?:яч[а-я]*)?\.?)?\s*(?:₽|руб[а-я]*|р\.(?=$|\s|,))/u.exec(clause) ??
    /(?:^|\s)за\s+(\d{2,6})(?=\s*(?:$|[,.;!]))/u.exec(clause);
  if (!amount) return undefined;
  return Number(amount[1].replace(/\s/g, "").replace(",", ".")) * (amount[2] ? 1000 : 1);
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
  const clauses = text.split(/[,;!?](?!\d)|\.(?=\s+[а-я])|\s+(?:но|а|зато)\s+|\s+и\s+(?=(?:не |у меня|мой |со своим|возьму|беру|новый |роутер |маршрутизатор |добав|куп|откр|оформ|откажусь))/u);
  const all: { model: string; price?: number }[] = [];
  let owner: string | undefined, enquiry = false, rejected = false, ambiguous = false;
  let tariffOrder = false;
  for (const clause of clauses) {
    const mentions = deviceMentions(clause).filter(m => !/^m\d+$/u.test(m.value) || /cudy|deco|роутер|(?:^|\s)m3000/u.test(clause));
    const model = readRouterModel(clause);
    // The action can govern a second object: “оформите тариф и покупку …”.
    const knownBuy = buying.test(clause) || tariffOrder && /^\s*(?:с\s+)?покупк(?:у|ой)\s/u.test(clause);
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
    const owned = (ownDevice.test(clause) || modelOwned) && !/если|у меня будет|у меня нет|для (?:моего|своего)/u.test(clause);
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
      if (state.chosenRouterPurchaseId && /со своим/u.test(clause) && (tariffOrder || /останусь|подключ[а-я]*|продолж[а-я]*/u.test(clause))) {
        rejected = true; all.length = 0;
      }
      continue;
    }
    const wantsModel = /(?:хочу|нужен|рассматриваю|смотрю на|интересует|понравился).{0,32}(?:роутер|маршрутизатор|cudy|archer|deco|wr\d|m3000)/u.test(clause);
    const orderContext = knownBuy || wantsModel && /(?:хочу|нужен)/u.test(clause) && /(?:за \d|в заказ|к заявке|в покупку)/u.test(clause) ||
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
    all.push({ model: code, ...(price !== undefined ? { price } : {}) });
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

export async function applyRouterOrder(env: Env, state: SessionState, order: RouterOrder): Promise<{ state: SessionState; reply: string; blocked?: boolean }> {
  if (order.kind === "enquiry") return { state, reply: "" };
  const retained = state.selectedEquipmentIds.filter(id => id === "eltex-ntu-1l");
  if (order.kind === "cancel") return { state: { ...state, selectedEquipmentIds: retained,
    chosenRouterPurchaseId: undefined, equipmentChangePending: false, pendingFormForOnt: false, confirmed: false }, reply: "Покупка роутера исключена из комплекта." };
  const spec = order.kind === "purchase" ? await getRouterSpecs(env.DB, order.model) : null;
  if (spec?.device_role !== "router" || spec.offer?.price_rub == null) return {
    state: { ...state, chosenRouterPurchaseId: undefined, equipmentChangePending: true, pendingFormForOnt: false, confirmed: false },
    reply: "Какую одну модель из каталога добавить к заявке? Пока покупка не согласована, оформление приостановлено.", blocked: true };
  const price = spec.offer.price_rub;
  if (order.kind === "purchase" && order.price !== undefined && order.price !== price) return {
    state: { ...state, chosenRouterPurchaseId: spec.id, selectedEquipmentIds: retained, equipmentChangePending: true, pendingFormForOnt: false, confirmed: false },
    reply: "В каталоге «" + spec.model + "» стоит " + price + " ₽ за покупку. Подтвердите покупку этой модели за " + price +
      " ₽ или продолжите без неё. До подтверждения её стоимость не включена.", blocked: true };
  return { state: { ...state, chosenRouterPurchaseId: spec.id, equipmentChangePending: false, pendingFormForOnt: false, keepCurrentRouter: false,
    confirmed: false, selectedEquipmentIds: state.selectedTariffId ? [...retained, spec.id] : retained },
    reply: "Вы выбрали «" + spec.model + "» за " + price + " ₽ разово. " +
      (state.selectedTariffId ? "Покупка включена в комплект." : "Добавлю эту позицию к смете после выбора доступного тарифа.") };
}
