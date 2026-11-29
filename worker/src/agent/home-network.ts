import type { CatalogDiscussion, ChatSourceRef, Env, RouterRecord, SessionState } from "../types.ts";
import { getRouterSpecs } from "../domain/routers.ts";
import { getTariffById } from "../domain/tariffs.ts";
import { catalogFacts, equipmentFact } from "../rag/catalog-facts.ts";
import { productFactAnswer } from "./product-facts.ts";
import { equipmentQuestionText, readDeviceRevision, readRouterModel } from "./router-model.ts";

type EquipmentAnswer = { reply: string; sources: ChatSourceRef[]; discussion?: CatalogDiscussion };
const wifi = /wi[\s‑-]?fi|вай[ -]?фа[йюе]|беспровод|по воздуху/iu;
const room = /(?:сквозь|через|за|толст[а-я]*|бетон[а-я]*|кирпич[а-я]*)\s+.{0,18}стен|перекрыти|планировк|этаж|дальн[а-я ]{0,16}комнат|ловит|мертв[а-я]* зон|слаб[а-я]* сигнал/u;
const optical = /(?<![a-zа-я])(?:g?pon|xgs-pon|ont|onu|онт|пон)(?![a-zа-я])|оптик|оптоволок|оптическ|терминал|eltex|ntu[ -]?1l/u;
const cablePorts = /\b(?:wan|lan|ethernet)\b|по (?:кабелю|проводу)|проводн[а-я]* (?:порт|соединени)|(?:вход|выход|порт)[а-я]* (?:для |у |на )?(?:компьютер|ноутбук|роутер)/u;
const hardwareNoun = /роутер|маршрутизатор|точк[ауеи] доступ|сетев[а-я ]*(?:карт|адаптер)/u;
const technical = /потянет|тянет|хватит|вытянет|подойдет|провер[ьи]|проверь|выдержит|совместим|справится|характеристик|поддержива|стандарт|порт[а-я]*|огранич|пропускн|какую скорость|сколько (?:выдаст|даст)|скорост[а-я]* (?:выдаст|даст)|гигабит|\d\s*(?:мбит|мегабит|гбит|[mg]bps)|прошивк/u;
const question = /\?|потянет|хватит|совместим|справится|стоит ли|можно ли|како[йеяюв]|каки[ех]|какова|что (?:нужно|делать|проверить)|проверь|сравни|объясни|подскаж|помог|расскаж|почему|хочу узнать/u;
const buyingTerms = /(?:сколько|во сколько).{0,16}сто[ия]|стоимост|цен[ауые]|доставк|аренд|рассрочк|гаранти|за сколько|в наличии|как заказать|на складе|доплат/u;
const chosenAction = /(?:^|[\s,])(?:оформи(?:те)?|добав(?:ьте|ь)|замени(?:те)?|беру|выбираю|покупаю)\s/u;
const own = /(?:сво[ийеюя]|мо[йяе]|моего|моем|наш(?:его|ем)?)[а-я]*\s+(?:роутер|модел|маршрутизатор)|у меня|у нас/u;
const devicePronoun = /(?<![а-я])(?:он|его|у него|мой|наш|моя|мое|этом|этот|такой|такого)(?![а-я])/u;
const labelRequest = "Уточните полную маркировку устройства и аппаратную версию из строк Model и Ver. на наклейке. Можно ввести их вручную или прислать фото наклейки.";

function lastRouter(state: SessionState): string | undefined {
  const catalog = state.catalogDiscussion;
  return catalog?.kind === "routers" && catalog.shownIds.length === 1 ? catalog.shownIds[0] : undefined;
}

function mbps(text: string): number | null {
  const match = /(\d{1,4}(?:[.,]\d+)?)\s*(гбит|гигабит|gbps|мбит|мегабит|mbps)/u.exec(text);
  return match ? Number(match[1].replace(",", ".")) * (/^[гg]/u.test(match[2]) ? 1000 : 1) : null;
}

function portLimit(text: string, name: "wan" | "lan"): number | null {
  const match = new RegExp("\\b" + name + "\\b[- :а-я]{0,18}(\\d+(?:[.,]\\d+)?\\s*(?:[гм]бит|[мг]егабит|гигабит|[mg]bps))", "u").exec(text);
  return match ? mbps(match[1]) : null;
}

function computerAdapter(text: string): string | null {
  const adapter = /сетев[а-я]+ (?:карт[а-я]*|адаптер[а-я]*)|(?:порт|разъем) (?:на |у )?(?:ноутбук[а-я]*|компьютер[а-я]*|пк)/u.exec(text);
  if (!adapter || !question.test(text) && !technical.test(text)) return null;
  const rate = /^[: (а-я-]{0,25}(\d+(?:[.,]\d+)?\s*(?:мбит|мегабит|гбит|гигабит|[mg]bps))/u.exec(text.slice(adapter.index + adapter[0].length));
  const limit = rate && mbps(rate[1]);
  return limit ? "Сетевая карта этого компьютера допускает до " + limit + " Мбит/с по кабелю. Другие устройства делят оставшуюся пропускную способность линии. Скорость компьютера зависит также от кабеля и порта LAN."
    : "Скорость компьютера по кабелю ограничивают его сетевая карта, кабель и порт LAN роутера. Какую скорость соединения показывает компьютер?";
}

function wifiAdvice(text: string): string {
  const placement = room.test(text) || /располож|размест|поставить|покрыт/u.test(text);
  return (placement ? "Поставьте роутер открыто, ближе к центру квартиры. Стены и перекрытия ослабляют сигнал. " : "Скорость Wi-Fi зависит от устройства, диапазона, расстояния и помех. ") +
    "Сравните замер по кабелю с Wi-Fi рядом с роутером и в нужной комнате." +
    (placement ? " Если связь ухудшается только в дальней комнате, туда можно провести кабель и подключить дополнительную точку доступа или узел Mesh." : "");
}

/** General answers remain useful without an address, a confirmed router model or a tariff. */
export function adviceForHomeNetwork(text: string, state: SessionState): string | null {
  if (buyingTerms.test(text) || chosenAction.test(text)) return null;
  const adapter = computerAdapter(text);
  if (adapter) return adapter;
  const wlan = wifi.test(text);
  if (!question.test(text) && !technical.test(text) && !(wlan && room.test(text))) return null;
  if (/точк[аиуе] доступ/u.test(text) && !room.test(text))
    return "Точка доступа раздаёт Wi-Fi от уже работающей сети. Обычно её подключают кабелем к LAN основного роутера. Для прямого подключения к линии нужен маршрутизатор или терминал с функцией маршрутизации. Какая у вас схема подключения?";
  if (optical.test(text)) {
    if (/ntu[ -]?1l(?![a-z0-9-])/u.test(text))
      return "Eltex NTU-1L принимает оптоволокно и имеет один гигабитный выход Ethernet. Встроенного Wi-Fi у этой модели нет. Подключите выход терминала к WAN своего Wi-Fi роутера.";
    return "Для PON оптоволокно входит в оптический терминал ONT. Если на нём только Ethernet, подключите этот выход к WAN своего Wi-Fi роутера. У некоторых ONT уже есть роутер и Wi-Fi. Какая модель указана на вашем терминале?";
  }
  const wan = portLimit(text, "wan"), lan = portLimit(text, "lan");
  if (wan || lan) {
    return [wan ? "По указанному WAN интернет на всех устройствах вместе ограничен " + wan + " Мбит/с, включая Wi-Fi." : "",
      lan ? "Через указанный LAN один компьютер получит по кабелю до " + lan + " Мбит/с. Для Wi-Fi предел LAN сам по себе значения не имеет." : "",
      "Фактическая скорость также зависит от тарифа и остальных участков соединения."].filter(Boolean).join(" ");
  }
  if (room.test(text) || wlan && /скорост|мбит|мегабит|гигабит|точно|получу|медлен|стен|замер|измер|покупать|хуже|сигнал|лагает/u.test(text)) return wifiAdvice(text);
  if (cablePorts.test(text)) {
    const router = state.routerCheck?.router;
    return (router ? portDescription(router) + " " : "") +
      "WAN принимает линию провайдера, а к LAN подключают компьютер. Скорость по кабелю ограничена самым медленным звеном, включая сетевую карту и сам кабель." +
      (router ? "" : " " + labelRequest);
  }
  return null;
}

function portDescription(router: RouterRecord): string {
  const wan = router.wan_port_mbps, lan = router.max_lan_port_mbps;
  return "У " + router.model + " вход WAN " + (wan ? "до " + wan + " Мбит/с" : "не подтверждён") +
    ", выход LAN для компьютера " + (lan ? "до " + lan + " Мбит/с" : "не подтверждён") + ".";
}

export async function answerEquipmentQuestion(env: Env, state: SessionState, message: string): Promise<EquipmentAnswer | null> {
  const text = equipmentQuestionText(message);
  if (buyingTerms.test(text) || chosenAction.test(text) || /оставлю (?:свой|старый)|оставляем (?:свой|старый)|без проверки|пропус(?:к|т)/u.test(text)) return null;
  const named = readRouterModel(text);
  const explicitlyOwn = own.test(text);
  const contextual = devicePronoun.test(text) || cablePorts.test(text) || wifi.test(text) || technical.test(text);
  const recent = lastRouter(state);
  const hardware = named || hardwareNoun.test(text) || optical.test(text) || wifi.test(text) || cablePorts.test(text) ||
    (recent || state.clientRouter?.model) && contextual;
  if (!hardware) return null;
  // Leave unknown-age/photo, catalogue lists and transactional turns to their respective flows.
  if (/не (?:знаю|помню).{0,22}(?:модель|роутер)|как (?:узнать модель|сфотографировать)|фото|наклейк/u.test(text) && !named ||
      /(?:какие|покаж[а-я]*|каталог).{0,24}(?:роутеры|маршрутизаторы)|(?:роутеры|маршрутизаторы).{0,16}(?:продаете|есть у вас)/u.test(text)) return null;
  const assertedOwn = !!named && explicitlyOwn && !state.resolvedAddress?.address && !state.selectedTariffId;
  if (!question.test(text) && !technical.test(text) && !assertedOwn && !(wifi.test(text) && room.test(text))) return null;
  const specific = await productFactAnswer(env, state, text);
  if (specific) return specific;
  const adapter = computerAdapter(text);
  if (adapter) return { reply: adapter, sources: [] };
  if (/(?:обязател|нужно|придется|заставят|можно|разреш).{0,35}(?:покупать|выкупать|купить|использовать свой|со своим|оставить свой)|(?:свои[мй]|моим|собственным) роутером/u.test(text) &&
      !named && !technical.test(text)) {
    const fact = (await catalogFacts(env, "Параметр", "Совместимый роутер абонента")).find(row => row.source.path === "PRODUCT_RAG.md");
    return { reply: "Можно подключиться со своим совместимым роутером. SkyNet указывает, что настроит его бесплатно. Чтобы сверить скорость портов с тарифом, напишите модель с наклейки.", sources: fact ? [fact.source] : [] };
  }
  const usePrevious = explicitlyOwn ? state.clientRouter?.model : recent ?? state.clientRouter?.model;
  const model = named ?? (contextual && !optical.test(text) ? usePrevious : undefined);
  if (!model) {
    const reply = adviceForHomeNetwork(text, state) ??
      (hardwareNoun.test(text) && technical.test(text) ? "Для предварительной проверки нужны скорости входа WAN и выхода LAN. " + labelRequest : null);
    if (!reply) return null;
    const fact = /ntu[ -]?1l(?![a-z0-9-])/u.test(text) ? await equipmentFact(env, "eltex-ntu-1l") : undefined;
    return { reply, sources: fact ? [fact.source] : [] };
  }
  const revision = readDeviceRevision(text) ?? (model === state.clientRouter?.model ? state.clientRouter.hardware_revision : null);
  const router = await getRouterSpecs(env.DB, model, revision);
  if (!router) return { reply: "Для этой модели или ревизии у меня нет подтверждённых характеристик. " + labelRequest, sources: [],
    discussion: { kind: "routers", features: [], shownIds: [] } };
  const product = await equipmentFact(env, router.id);
  const sources = product ? [product.source] : [];
  const discussion: CatalogDiscussion = { kind: "routers", features: [], shownIds: [router.id] };
  if (router.device_role === "ont") return { reply: adviceForHomeNetwork("у " + router.model.toLowerCase() + " есть wi-fi?", state)!, sources, discussion };
  let speed = /(?:тариф|интернет|линия|подключение)[^.,?!]{0,12}\d/u.test(text)
    ? mbps(text.slice(text.search(/(?:тариф|интернет|линия|подключение)[^.,?!]{0,12}\d/u))) : mbps(text);
  if (!speed && /гигабит/u.test(text)) speed = 1000;
  if (!speed && state.selectedTariffId) speed = (await getTariffById(env.DB, state.selectedTariffId))?.download_mbps ?? null;
  const parts = [portDescription(router)];
  if (speed && router.wan_port_mbps && router.max_lan_port_mbps) {
    const ceiling = Math.min(router.wan_port_mbps, router.max_lan_port_mbps);
    if (speed > ceiling) {
      parts.push("При тарифе до " + speed + " Мбит/с один компьютер по кабелю получит максимум " + ceiling + " Мбит/с по номиналу портов.");
      if (speed > router.wan_port_mbps) parts.push("Вход WAN также ограничит суммарную скорость интернета по Wi-Fi до " + router.wan_port_mbps + " Мбит/с.");
      if (explicitlyOwn || !named && model === state.clientRouter?.model) parts.push("Если этого хватает, свой роутер можно оставить.");
    } else parts.push("Для " + speed + " Мбит/с номинала этих портов достаточно. Фактическая скорость по кабелю зависит также от тарифа, кабеля и сетевой карты.");
  }
  if (optical.test(text) || state.resolvedAddress?.technology === "PON")
    parts.push("Оптоволокно подключают к отдельному терминалу ONT. Его выход Ethernet идёт в WAN роутера. Для гигабита выход терминала тоже должен быть гигабитным.");
  if (router.wifi_standard) parts.push(router.wifi_standard + ". " + (room.test(text) || wifi.test(text) ? wifiAdvice(text) :
    "Скорость по Wi-Fi зависит от устройства, расстояния и стен."));
  if (!product && /^https:\/\//u.test(router.source)) parts.push("Спецификация производителя: " + router.source);
  return { reply: parts.join(" "), sources, discussion };
}
