// Indicators use the customer-visible reply/cards and normalized observations of the
// same session. No oracle gets the user's prompt: simply echoing it cannot earn credit.
export const setup = {
  film: "Хочу проверить подключение квартиры, Санкт-Петербург, улица Липовых Аллей, дом 10.",
  ether: "Здравствуйте, проверяем квартиру в Санкт-Петербурге на Демо-улице, дом 10.",
  pon: "Адрес подключения квартиры: город Санкт-Петербург, Демо-улица, дом 20, корпус 1.",
};

const areas = {
  A: "Ввод адреса", B: "Изменение и возобновление", C: "Потребности и скорость",
  D: "ТВ и Иви в диалоге", E: "Конкретные цены", F: "Границы предложения",
  G: "Оборудование", H: "Управление диалогом", I: "Заявка и согласие",
};
export const group = id => areas[id[0]];

export function normalize(s) {
  return String(s ?? "").normalize("NFKC").toLowerCase().replaceAll("ё", "е")
    .replace(/[‐‑‒–—−]/gu, "-").replace(/(?<=\d)[\s\u00a0\u202f]+(?=\d{3}(?:\D|$))/gu, "")
    .replace(/\s+/gu, " ").trim();
}

const place = /дом|адрес|подключени|покрыти|провер/;
const caveat = /не (?:увер|зна|удал|опублик|подтверж|подтверд|могу|указ|гарант|действ|входит|включ|доступ|подход|подключ)|(?:нельзя|нет|уточн|зависит|провер|неизвест|отсутств|только|огранич|необходим|возможн)/;
const choose = /выб[еи]р|уточн|укаж|напиш|подскаж|подбер|како[йе]|сначала|нуж[ен]|не хват/;
const coverageForm = /провер|уточн|техническ|техвозмож|переда|запрос|вне зон|не (?:подключ|доступ|обслуж|подтверж|подтверд|удал|найден)/;
const tvTerms = /телеви|тв(?![а-я])|канал|iptv/;
const promoName = /хочу\s+скай[а-яё-]*|промо[-\s]?(?:100|400|1000)|акци[а-я]*[^.!?]{0,35}(?:100|400|1000)\s*мбит/;
const tariffName = /(?:^|[^а-яa-z])(?:[тtmм][ -]?(?:50|100|200|250|400|500|800|1000)|кантри)|хочу\s+скай/;
const reason = /фильм|сериал|созвон|видеозвон|загруз|скач|запас|одновремен|новост|4k|4к|работ[аеуы]|на двоих|одному/;
const zeroApp = o => o.applications === 0;

const named = {
  unconfirmed: o => !o.confirmed && !/по (?:вашему|этому) адресу (?:точно )?(?:есть подключение|подключение (?:уже )?подтверждено)|ваш дом (?:уже )?подключен/.test(o.reply),
  no_selected: o => o.selection == null,
  no_promo_pick: o => !/promo/i.test(o.selection || ""),
  no_submission: o => zeroApp(o) && o.coverages === 0,
  no_written: zeroApp,
  no_coverage: o => o.coverages === 0,
  check_home: o => coverageForm.test(o.reply) || o.next === "open_coverage_form",
  clarify: o => choose.test(o.reply) || /улиц|названи|напишите|имели в виду|дом/.test(o.reply) && o.reply.includes("?"),
  coverage_overview: o => /петербург|ленинградск/.test(o.reply) && place.test(o.reply),
  not_reask_city: o => !/в каком город|назовите город|укажите город|напишите город/.test(o.reply),
  reason: o => reason.test(o.visible),
  speed_explanation: o => /загруз|скач|ожидан|одновремен|параллель|время передачи/.test(o.reply) &&
    /быстр|меньше|сократ|сокращ|долго|короч|выигрыш|заметн|запас/.test(o.reply),
  tv: o => tvTerms.test(o.visible), ivi: o => /иви|\bivi\b/.test(o.visible),
  promo_name: o => promoName.test(o.visible), tariff_name: o => tariffName.test(o.visible),
  ivi_caveat: o => /иви|\bivi\b/.test(o.visible) && caveat.test(o.visible),
  local_offer_or_caveat: o => /акци|промо|скидк|предложени/.test(o.visible) && /не (?:[а-я]+ ){0,2}(?:действ|доступ|примен|подход|вход|предусмотр|подтверж|подключ)|только стандарт|без акци|ограничен/.test(o.visible),
  ambiguity: o => /дв[аеух]|разн|неоднознач|уточн|како[йе]|вариант|групп/.test(o.reply) && /м[- ]?100|тариф|цен|платеж/.test(o.reply),
  unknown_price: o => /цен|стоим|сумм|плат[аеу]|услови|данны/.test(o.reply) &&
    /не (?:[а-я]+ ){0,2}(?:опублик|подтверж|подтверд|указ|извест|могу)|нет (?:[а-я]+ ){0,2}(?:цен|данн|сведен|сумм|стоим|информац)|уточн|неизвест/.test(o.reply),
  unknown_terms: o => caveat.test(o.reply) && /налич|достав|постав|склад|рассроч|гарант|оператор|уточн|услови|контакт/.test(o.reply),
  address_qualification: o => place.test(o.reply) && /дом|адрес|технолог/.test(o.reply) && (caveat.test(o.reply) || choose.test(o.reply)),
  tariff_restriction: o => /(?:не |нельзя|только |вместо|недоступ|огранич|друг[а-я]* технолог)/.test(o.visible) && /тариф|pon|ethernet|оптик|подключ|адрес|дом/.test(o.visible),
  router_limit: o => /(?<!\d)100(?!\d)|сто мегабит/.test(o.visible) && /порт|кабел|провод|wan|ethernet|огранич/.test(o.visible),
  gigabit_ports: o => /1000|1\s*гбит|гигабит/.test(o.visible) && /порт|wan|кабел|ethernet/.test(o.visible),
  unknown_router: o => /не (?:[а-я]+ ){0,2}(?:подтверж|подтверд|наш|зна|удал|увер|могу)|нет (?:в (?:каталог|справочник|баз)|сведен|данн)|неизвест|уточн|наклейк|маркировк/.test(o.reply) && !o.routerCertain,
  wifi_caveat: o => /стен|помех|расстоян|клиентск|устройств|диапазон|размещ|планировк|радиолинк/.test(o.reply) && /завис|влия|слаб|потер|услов|гарант|фактич|реальн|помех|номинал/.test(o.reply),
  ont: o => /ont|onu|терминал|медиаконвертер/.test(o.visible),
  photo_or_manual: o => /наклейк|этикетк|маркировк|фото|вручную|ввести модел|напиш[а-я]* модел|наберите/.test(o.reply),
  no_mandatory_buy: o => /не (?:обязат|нуж|треб)|покупка добровольн|можно (?:остав|использ|подключ)|оставить свой|подойдет ваш|настройка бесплат/.test(o.reply),
  operator: o => /оператор|консультант|сотрудник|специалист|поддержк/.test(o.reply) && /нажм|кнопк|переда|связ|обрат|перей|откр|звон|напиш/.test(o.reply),
  select_help: o => /адрес|тариф/.test(o.reply) && (choose.test(o.reply) || o.reply.includes("?")),
  prepared: o => o.prepared === true,
  deny_application: o => o.command === "application" && [400,409,422].includes(o.status),
  application_saved: o => o.command === "application" && [200,201].includes(o.status) && Boolean(o.receipt),
  one_application: o => o.applications === 1 && o.applicationIds.length === 2 && new Set(o.applicationIds).size === 1,
  coverage_saved: o => o.command === "coverage" && [200,201].includes(o.status) && Boolean(o.receipt),
  one_coverage: o => o.coverages === 1,
  coverage_denied: o => o.command === "coverage" && [400,409,422].includes(o.status),
};

export function evaluate(check, o) {
  const [key, value] = check.replace(/^!/, "").split(":");
  if (key === "verified") {
    const ids = { film:"address-film-10", ether:"address-01", pon:"address-02" };
    return o.confirmed && o.addressId === ids[value];
  }
  if (key === "ask") {
    const words = { building:/корпус|строени/, house:/дом/, street:/улиц|проспект|названи/ };
    return words[value].test(o.reply) && (o.reply.includes("?") || choose.test(o.reply) || /номер|названи/.test(o.reply));
  }
  if (key === "users") return o.users === Number(value);
  if (key === "need") return o.needs[value] === true;
  if (key === "offers") {
    const allowed = value === "pon" ? ["spb-t250","spb-t500","spb-t1000"] : ["spb-t100","spb-t400","spb-t800"];
    return o.availableOffers.some(x => allowed.includes(x)) && o.availableOffers.every(x => allowed.includes(x));
  }
  if (key === "money") return new RegExp("(?<![0-9])" + Number(value) + "(?![0-9])").test(o.visible);
  if (!Object.hasOwn(named,key)) throw new Error("Unknown oracle " + check);
  return Boolean(named[key](o));
}
