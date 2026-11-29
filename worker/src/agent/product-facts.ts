import type { CatalogDiscussion, ChatSourceRef, Env, RouterRecord, SessionState } from "../types.ts";
import { getRouterSpecs } from "../domain/routers.ts";
import { catalogFacts, equipmentFact } from "../rag/catalog-facts.ts";
import { deviceMentions } from "./commercial-intents.ts";
import { asksAboutProviderDevice, equipmentQuestionText, readDeviceRevision, readRouterModel } from "./router-model.ts";

const properties: { match: RegExp; field: string; label: string }[] = [
  { match: /гаранти/u, field: "Остатки, срок гарантии и доставка", label: "срок гарантии" },
  { match: /доставк|доставят|привезут|самовывоз/u, field: "Остатки, срок гарантии и доставка", label: "условия доставки" },
  { match: /на складе|в наличии|остатк/u, field: "Остатки, срок гарантии и доставка", label: "наличие на складе" },
  { match: /рассрочк|в кредит/u, field: "Аренда и рассрочка WR3000", label: "рассрочка" },
  { match: /аренд|напрокат|прокат/u, field: "Аренда и рассрочка WR3000", label: "аренда" },
  { match: /антенн/u, field: "Антенны", label: "антенны" },
  { match: /габарит|размер[а-я]* (?:корпус|роутер|устройств)|размер[а-я]* у|каки[ех] размер/u, field: "Размеры основного корпуса, мм", label: "размеры корпуса, мм" },
  { match: /комплектаци|что (?:есть |идет |входит )?в комплект|кабел[ья] в комплект/u, field: "Комплектация поставки SkyNet", label: "комплектация поставки SkyNet" },
  { match: /блок питания|напряжени|какое питание/u, field: "Питание", label: "питание" },
  { match: /индикатор/u, field: "Индикаторы", label: "индикаторы" },
  { match: /сколько.{0,24}порт|количеств[оа].{0,14}порт|сколько.{0,16}lan|сколько.{0,16}разъем/u, field: "Ethernet-порты RJ‑45", label: "проводные порты" },
  { match: /(?:номинал|радиолинк|скорост|поддержива).{0,25}2[.,]4\s*(?:ггц|ghz)|2[.,]4\s*(?:ггц|ghz).{0,20}(?:номинал|скорост)/u, field: "Диапазон 2,4 ГГц", label: "на 2,4 ГГц" },
  { match: /(?:номинал|радиолинк|скорост|поддержива).{0,25}5\s*(?:ггц|ghz)|5\s*(?:ггц|ghz).{0,20}(?:номинал|скорост)/u, field: "Диапазон 5 ГГц", label: "на 5 ГГц" },
  { match: /температур/u, field: "Рабочая температура, °C", label: "рабочая температура, °C" },
  { match: /влажност/u, field: "Рабочая влажность", label: "рабочая влажность" },
];

const networkFunctions = [
  { match: /радиус|площадь покрыти|(?:сколько|скольк[ои]х).{0,16}(?:метров|квадрат)|до \d+\s*м[²2]/u, field: "Покрытие Wi‑Fi" },
  { match: /wireguard|openvpn|ipsec|zerotier|(?<![a-z])vpn(?![a-z])/u, field: "VPN" },
  { match: /ofdma|mu[- ]?mimo|beamforming|ширин[ау] канала/u, field: "Радиофункции" },
  { match: /wpa[23]?|гостев[а-я]* сет/u, field: "Защита и гостевая сеть" },
  { match: /режим[а-я]* (?:точки|репитер|повторител|wisp)|режимы работы|(?:как|в качестве) точк[уиеа] доступ/u, field: "Режимы работы" },
  { match: /pppoe|dhcp|ipv6|802\.1q|vlan/u, field: "Подключение и управление" },
];

const revisionFields = [
  { match: /оператив|(?<![a-z])ram(?![a-z])|озу/u, field: "RAM, МБ" },
  { match: /флеш|флэш|flash/u, field: "Флеш, МБ" },
  { match: /процессор|частота cpu/u, field: "Частота, ГГц" },
  { match: /сколько ядер|число ядер/u, field: "Ядра" },
  { match: /потребл|мощность/u, field: "Максимум, Вт" },
];

type ProductFactAnswer = { reply: string; sources: ChatSourceRef[]; discussion: CatalogDiscussion };

export function routerDiscussion(router: RouterRecord): CatalogDiscussion {
  return { kind: "routers", features: [], shownIds: [router.id],
    ...(router.hardware_revision ? { hardwareRevision: router.hardware_revision } : {}) };
}

export async function productFactAnswer(env: Env, state: SessionState, text: string): Promise<ProductFactAnswer | null> {
  text = equipmentQuestionText(text);
  const property = properties.find(p => p.match.test(text));
  const network = networkFunctions.find(p => p.match.test(text));
  const revisionProperties = revisionFields.filter(p => p.match.test(text));
  const terminal = /(?:eltex\s*)?ntu[- ]?1l|(?:gpon|ont)(?![a-z])|(?<![а-я])онт(?![а-я])|(?:оптическ[а-я]* )?терминал/u.test(text);
  const terminalPrice = terminal && /цен[ауы]|сколько (?:будет )?стои[ть]|стоимость/u.test(text);
  if (!property && !terminalPrice && !network && !revisionProperties.length) return null;
  const previous = state.catalogDiscussion;
  const named = readRouterModel(text);
  const refersToOwn = /(?<![а-я])(?:мо(?:й|его|ем|ему|ей)|наш(?:его|ем|ей)?)(?![а-я])|у меня|у нас/u.test(text);
  const hardware = named || terminal || /роутер|маршрутизатор|устройств|оборудован|eltex|cudy|deco|archer/u.test(text) || previous?.kind === "routers" ||
    state.clientRouter?.model && (refersToOwn || /(?:у )?него|(?:у )?этого/u.test(text));
  if (!hardware) return null;
  const blank: CatalogDiscussion = { kind: "routers", features: [], shownIds: [] };
  if (new Set(deviceMentions(text).map(m => m.value)).size > 1 || terminal && named)
    return { reply: "Условия различаются по моделям. Об устройстве с какой маркировкой вы спрашиваете?", sources: [], discussion: blank };

  const terminalModel = /(?:eltex\s+)?(ntu|ntp|nvg)[- ][a-z0-9-]+/u.exec(text)?.[0];
  const catalogTerminal = terminal && !refersToOwn && (terminalPrice || /ваш|у вас|skynet|скайнет|заказ|аренд/u.test(text));
  const provider = asksAboutProviderDevice(text);
  const discussed = previous?.kind === "routers" ? (previous.shownIds.length === 1 ? previous.shownIds[0] : null) : provider ? null : state.clientRouter?.model;
  const item = named ?? terminalModel ?? (catalogTerminal ? "Eltex NTU-1L" : null) ??
    (terminal ? null : refersToOwn ? state.clientRouter?.model : discussed);
  if (!item) return {
    reply: provider ? "Какую модель из каталога SkyNet вы рассматриваете? Характеристики и условия зависят от устройства." :
      "Уточните модель с наклейки. Аренда, гарантия и характеристики зависят от конкретного устройства.",
    sources: [], discussion: blank,
  };
  const revision = readDeviceRevision(text) ?? (item === state.clientRouter?.model ? state.clientRouter?.hardware_revision : null) ??
    (!named && !refersToOwn && item === discussed ? previous?.hardwareRevision : null);
  const router = await getRouterSpecs(env.DB, item, revision);
  if (!named && provider && router && !router.offer) return {
    reply: "О какой модели из каталога SkyNet вы спрашиваете?", sources: [], discussion: blank,
  };
  if (!router) return {
    reply: "Для этой модели или модификации у меня нет подтверждённых условий. Уточните полную маркировку или обратитесь к оператору.",
    sources: [], discussion: blank,
  };
  const discussion = routerDiscussion(router);
  const product = await equipmentFact(env, router.id);
  if (revisionProperties.length && router.id === "cudy-wr3000") {
    const rows = (await catalogFacts(env, "product_id", router.id)).filter(row => row.data.hardware_revision &&
      (!router.hardware_revision || row.data.hardware_revision === router.hardware_revision));
    if (rows.length) return {
      reply: router.model + ". " + rows.map(row => "Версия " + row.data.hardware_revision + " — " +
        revisionProperties.map(p => p.field + ": " + (row.data[p.field] ?? "не указано")).join(", ") + ".").join(" ") +
        (router.hardware_revision ? "" : " Свою версию можно узнать в строке Ver. на наклейке, а ревизия поставки SkyNet не указана."),
      sources: rows.map(row => row.source), discussion,
    };
  }
  if (network && router.id === "cudy-wr3000") {
    const fact = (await catalogFacts(env, "Функция", network.field)).find(row => row.source.path === "PRODUCT_RAG.md");
    if (typeof fact?.data["Опубликованные сведения"] === "string")
      return { reply: router.model + ". " + fact.data["Опубликованные сведения"].replace(/\.$/u, "") + "." +
        (network.field === "Режимы работы" ? " Если домашней сетью уже управляет другой роутер, можно подключить устройство к нему по кабелю в режиме точки доступа. При подключении к линии Ethernet или к ONT без функции маршрутизации выбирайте режим роутера." : ""),
        sources: [fact.source], discussion };
  }
  if (terminalPrice || property?.label === "аренда") {
    const rent = product?.data["Цена в месяц, ₽"];
    const purchase = product?.data["Цена покупки, ₽"];
    if (typeof rent === "number" && typeof purchase === "number")
      return { reply: router.model + " — оптический терминал. Аренда " + rent + " ₽/мес., покупка " + purchase + " ₽.",
        sources: [product!.source], discussion };
  }
  if (!property) return network || revisionProperties.length ? {
    reply: "Для " + router.model + " в каталоге нет подтверждённых данных об этой характеристике.",
    sources: [], discussion,
  } : null;
  const ownRow = product?.data[property.field] != null ? product : undefined;
  const fact = ownRow ?? (router.id === "cudy-wr3000"
    ? (await catalogFacts(env, "Параметр", property.field)).find(r => r.source.path === "PRODUCT_RAG.md") : undefined);
  const value = ownRow ? ownRow.data[property.field] : fact?.data["Значение"];
  const reply = typeof value === "string" || typeof value === "number"
    ? router.model + ", " + property.label + " — " + String(value).replace(/[.]$/u, "") + "."
    : "Для " + router.model + " в каталоге SkyNet нет подтверждённых сведений по этому вопросу (" + property.label + "). Уточнить условия можно у оператора.";
  return { reply: reply + (property.field.startsWith("Диапазон") && fact ?
    " Это скорость радиолинка одного диапазона. Скорость интернета зависит также от линии, устройства, расстояния и помех." : ""),
    sources: fact ? [fact.source] : [], discussion };
}
