import type { AddressInput, AddressResolutionResult, SessionState } from "../types.ts";
import { topicSignals } from "./topics.ts";

type AddressField = NonNullable<SessionState["pendingAddressField"]>;

export function nextAddressField(resolution: AddressResolutionResult | null): AddressField | null {
  if (!resolution) return null;
  if (resolution.status === "multiple_matches") return "locality";
  const priority: AddressField[] = ["street_confirmation", "street_spelling", "building", "street", "house", "locality", "property_type"];
  return priority.find(field => resolution.missingFields.includes(field)) ?? null;
}

function bareStreetName(text: string): string | null {
  // A short noun phrase is informative only after an explicit street question. Don't consume a new topic.
  if (topicSignals(text).length || /(?:^|\s)(?:я|мы|мне|уже|хочу|хотим|можно|давай\S*|подскажи\S*|скажите|есть|нет|да|пока|не|это|како\S*|каки\S*|сколько|что|как|где|почему|зачем|спасибо|привет|здравств\S*|понятно|хорошо|окей|позже|человек\S*|вдвоем|один|фильм\S*|игр\S*|кино|звонк\S*|работа\S*|интернет\S*|дом|улица)(?:\s|[.!?,]|$)/u.test(text))
    return null;
  const name = text.replace(/[.]$/, "").trim();
  return /^[а-я][а-я-]{1,32}(?:\s+[а-я][а-я-]{1,32}){0,3}$/u.test(name) ? name : null;
}

const NUMERALS: Record<string, number> = {
  один: 1, два: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9,
  десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14,
  пятнадцать: 15, шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19,
  двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60,
  семьдесят: 70, восемьдесят: 80, девяносто: 90, сто: 100, двести: 200, триста: 300,
  четыреста: 400, пятьсот: 500, шестьсот: 600, семьсот: 700, восемьсот: 800, девятьсот: 900,
};

const numberWords = Object.keys(NUMERALS).sort((a, b) => b.length - a.length).join("|");
const spokenNumber = new RegExp(
  "(?<![а-я])(дом(?:е)?|корпус(?:е)?|строение|дробь)\\s+((?:" + numberWords +
  ")(?:\\s+(?:" + numberWords + ")){0,2})(?![а-я])", "g",
);

function numberAfterLabel(_: string, label: string, words: string): string {
  const values: number[] = [];
  for (const token of words.split(" ")) {
    const current = NUMERALS[token];
    const previous = values.at(-1);
    if (previous !== undefined && !(
      (previous >= 100 && current < 100) ||
      (previous >= 20 && previous < 100 && current < 10)
    )) return label + " " + words;
    values.push(current);
  }
  return label + " " + values.reduce((sum, n) => sum + n, 0);
}

function normalizeNumbers(text: string) {
  return text
    .replace(/(?:№|(?:^|\s)no)\s*(?=\d)/gi, " ")
    .replace(/(?<![а-я])номер(?:ом)? дома\s+/g, "дом ")
    .replace(/(?<![а-я])(дом(?:е)?|корпус(?:е)?)\s+номер\s+/g, "$1 ")
    .replace(spokenNumber, numberAfterLabel)
    .replace(/(\d+)\s+дробь\s+(\d+)/g, "$1/$2")
    .replace(/(\d+(?:\/\d+)?)[,\s]+(?:лит(?:ера|ер|\.?)|буква|буквой)\s*[«"]?([а-яa-z])(?=$|[\s»,.!?"])/g, "$1$2");
}

const cityWord = /(?<![а-я])(?:(?:санкт[- ]?)?петербург[ае]?|питер[ае]?|спб|выборг[ае]?)(?![а-я])/gu;
const canonicalCity = (city: string) => /выборг/u.test(city) ? "Выборг" : "Санкт-Петербург";
const addressNoun = "(?:адрес[аеу]?|дом[еау]?|город[аеу]?|улиц[еуая])";
// Determine the object and polarity separately. Visitors can put the object
// before or after a verb, qualify it, or refer to the earlier entry as «там».
function rejectsInstallationLocation(text: string): boolean {
  for (const clause of text.split(/[.!?;]|\s+но\s+|,\s*а\s+/u)) {
    if (/(?:а что|что будет|а можно) если|если бы|в случае/u.test(clause)) continue;
    const identifiedPlace = /адрес|место подключени|место жительства|(?:^|\s)(?:дом[аеу]?|улиц[уаеы]|там|туда)(?=$|\s|,)/u.test(clause);
    if (!identifiedPlace) continue;
    const removal = /(?<![а-я])(?:забы[а-я]*|забуд[а-я]*|игнорир[а-я]*|аннулир[а-я]*|отозв[а-я]*|отзыва[а-я]*|сбрасыва[а-я]*|сброс[а-я]*|удал[а-я]*|стереть|убрать|отброс[а-я]*|не\s+(?:учитыва[а-я]*|использова[а-я]*|брать в расчет|считать (?:верн|актуальн)[а-я]*))/u;
    if (removal.test(clause) && !/(?:не надо|не нужно|не стоит|нельзя|не прошу|не хочу)\s+(?:его\s+)?(?:забы|забуд|удал|сброс|стер|убра|отмен)|не\s+(?:удаля|забыва|забуд|сбрасыва|стира|убира)|(?:как|можно ли).{0,12}(?:забыть|стереть|удалить)/u.test(clause)) return true;
    const withdraw = /(?:я |мы )?(?:отказыва[юе]|отзыва[юе])|не\s+(?:подтвержда[юе]|используй|учитывай|сохраняй|оформляй|подключай|жив[уёе]|прожива[юе])|(?:ввел|сообщил|написал|назвал|указал)[а-я]*.{0,26}(?:по ошибке|случайно|чуж|друг[а-я]* человек)|(?:вымышлен|ошибоч|ненастоящ|некоррект|недостовер|неверен|перепута|принадлежит другому)|(?:адрес|дом).{0,30}(?:заменить|исправить|стереть|исключить)|(?:заменить|исправить|стереть|исключить).{0,24}(?:адрес|дом)|(?:прежн|стар|предыдущ|друг[а-я]* человек).{0,22}(?:дом|адрес).{0,18}(?:сня|убра|отмен|забу|исключ)/u.test(clause);
    if (withdraw) return true;
  }
  return false;
}
const withdrawal = new RegExp([
  "(?:забуд|отмен|сброс|удал|убер|отзыва|отозв|аннулир)[а-я]*\\s+(?:\\S+\\s+){0,3}" + addressNoun,
  addressNoun + "(?:\\s+(?:этот|тот|уже|больше|теперь|был|совсем|просто|точно|пока|на самом деле)){0,4}\\s+(?:не\\s+(?:мой|наш|то[тм]|подходит|актуал|действител|верен|нужен|подключ|жив|для подключ)|невер|неправил|ошибоч|неактуал|изменил|поменял|устарел|отзыва|отменя|друг(?:ой|ая))",
  "(?:ошибся|ошиблась|ошибка|перепутал[аи]?)\\s+(?:с |в |при вводе )?(?:адрес[а-я]*|город[а-я]*|домом|улицей)",
  "(?<![а-я])не\\s+(?:по|на|в)\\s+(?:этому|этом|этой|указанн[а-я]*|прежн[а-я]*|стар[а-я]*|том|моем|нашем)\\s+" + addressNoun,
  "(?:не\\s+мой|не\\s+наш|неправильный|ошибочный|указал[аи]?\\s+не\\s+тот)\\s+(?:адрес|город|дом)",
  "(?:неверн|неточн|неподтвержденн)[а-я]*\\s+" + addressNoun,
  addressNoun + "\\s+(?:(?:указал|назвал|ввел|написал|продиктовал)[а-я]*\\s+)?(?:неверно|неточно|наугад|под вопросом|пока под вопросом|не тот|не этот|не [0-9]+)",
  "(?<![а-я])не\\s+(?:(?:этот|та|эта|тот|на)\\s+)?(?:улица|ул\\.|дом|корпус|проспект|переулок)(?![а-я])",
  "(?:для примера|пример)\\s+(?:адреса|дома)|(?:по другому|на другой|в другом)\\s+(?:адресу|улице|доме|городе)",
  "(?:переехал[аи]?|сменил[аи]?\\s+(?:место жительства|адрес)|съехал[аи]?)(?![а-я])",
  "в другом (?:месте|городе|доме)|на другой улице",
].join("|"), "u");

function informationalLocation(text: string): boolean {
  if (/(?:если(?: бы)?|в случае|при переезде).{0,34}(?:переед|переез|смен[юи]|изменю)|не (?:переехал|переезжаю|собираюсь переезжать|меняю адрес|хочу менять адрес)/u.test(text)) return true;
  if (withdrawal.test(text) || rejectsInstallationLocation(text)) return false;
  return /(?:у\s+(?:сестр|друз|знаком|родител|сосед)|у них).{0,45}(?:роутер|тариф|скорость)/u.test(text)
    || /(?:какие|какая|сколько|какова|есть ли|сравни\S*)\s+.{0,40}(?:тариф|услуг|пакет|цен|услови|акци)/u.test(text) &&
       !/(?:по моему адресу|живу|переех|улиц[аеу]|(?:дом|д\.)\s*\d)/u.test(text);
}

// undefined: ordinary turn; null: previous destination withdrawn; string: the explicitly intended destination.
export function serviceAddressUpdate(text: string): string | null | undefined {
  if (informationalLocation(text)) return undefined;
  const deniedCity = /(?<![а-я])не\s+(?:(?:из|в)\s+)?(?:(?:город[еа]?|поселк[еа])\s+|(?:санкт[- ]?)?петербург|питер|спб|выборг)|не\s+в\s+[а-я-]{2,},?\s+а\s+в\s+/u.exec(text);
  if (deniedCity) {
    const clause = text.slice(deniedCity.index);
    const after = clause.match(/^[^,.;!]{1,64}(?:,?\s+(?:а|но)\s+|[.!;]\s*(?:а\s+)?(?:живу\s+|подключить\s+)?в\s+)(.+)$/u);
    if (after) return after[1];
    const before = text.slice(0, deniedCity.index).replace(/[,;\s]+(?:а\s*)?$/u, "").trim();
    // «Нужен Выборг, а не Петербург». Without an affirmative location ask again.
    const rest = clause.match(/^[^,;.!]+[,;.!]+\s*(.+)$/u)?.[1];
    return [...before.matchAll(cityWord)].length === 1 ? [before, rest].filter(Boolean).join(", ") : null;
  }
  const transition = text.match(/(?:раньше|прежде|до этого|ранее|старый адрес|был[аи]? прописан[а-я]*|по прописке).{0,100}?(?:сейчас|но живу|теперь|фактически(?: живу)?|подключать (?:надо|нужно))\s+(?:в|на)\s+(.+)$/u);
  if (transition) return transition[1];
  const intended = /(?:по\s+)?(?:нов(?:ый|ому)|фактическ(?:ий|ому)|правильн(?:ый|ому)|актуальн(?:ый|ому)|друг(?:ой|ому))\s+адрес[у]?\s*[:=-]\s*|(?:нужен|правильный|фактический)\s+город\s*[:=-]?\s+|(?:меняю|сменил[аи]?|поменял[аи]?|измени[лт][а-я]*)\s+(?:город|адрес)\s+на\s+|(?:подключать|подключить)\s+(?:надо|нужно)\s+в\s+|(?:переехал[аи]?|переезжа[юе]м?)\s+в\s+/gu;
  const last = [...text.matchAll(intended)].at(-1);
  if (last) return text.slice(last.index! + last[0].length).trim() || null;
  const givenAsExample = /адрес|улиц|(?:^|\s)дом(?:[аеау]|\s|$)|город/u.test(text) &&
    /(?:для примера|был[аи]? примером|а не сво[йю]|не адрес подключения|нов(?:ый|ого) пока не знаю|забуд[ьт][а-я]* (?:его|ее))/u.test(text);
  if (withdrawal.test(text) || givenAsExample || rejectsInstallationLocation(text)) {
    const correction = text.match(/(?:[.!;,:]\s*(?:(?:а\s+)?(?:теперь|сейчас|на самом деле|правильн[оы]й?)\s+|(?:подключение|интернет)\s+(?:надо|нужно)\s+)|(?:я\s+)?(?:переехал[аи]?|живу)\s+(?:в|на)\s+)(.+)$/u);
    return correction?.[1] ?? null;
  }
  // Never select either city by parser ordering when the visitor has mentioned alternative sites.
  const cities = new Set([...text.matchAll(cityWord)].map(match => canonicalCity(match[0])));
  if (cities.size > 1) return null;
  return undefined;
}

// Customer text may name a delivery address or a former home alongside the installation site.
// Keep one explicit destination; clearing ambiguous input also invalidates the previous quote.
function destination(text: string): string | null {
  const invalidated = /(?:отмен|забуд|убер|удал)[а-я]*\s+(?:(?:мой|наш|этот|пожалуйста)\s+)?(?:прежн|стар|указан|предыдущ)[а-я]*\s+адрес|(?:на|по)\s+(?:стар|прежн)[а-я]*\s+(?:адрес[а-я]*|дом[а-я]*)[^.!?]{0,28}(?:не надо|не нуж|нельзя|отмен)|адрес[^.!?]{0,18}(?:новой|нового|новый|будущей)[^.!?]{0,15}не знаю/.test(text);
  const withdrawn = /(?:старый|прежний|указанный|этот)\s+адрес\s+(?:уже\s+)?(?:неактуален|ошибочн|неверн|не\s+(?:подходит|актуален|мой|нужен))|(?:адрес (?:изменился|поменялся)|переезжа[юе])[.!,: ]{0,6}[^.!?]{0,30}(?:нов[а-я]*.{0,15}(?:не знаю|неизвест)|еще не знаю)/.test(text);
  const alternateSite = /(?:павильон|киоск|гараж|отдельно стоящ[а-я]* (?:здани|домик))/.test(text) &&
    /для ориентира|во дворе|отдельно стоящ|рядом с|своего адреса|у него своего адреса/.test(text);
  if (alternateSite) return null;
  const targets = /(?:новый адрес|адрес (?:для )?подключения|(?:а\s+)?(?:интернет\s+)?подключ(?:ать|айте|ить)\s+(?:надо|нужно|мне|по адресу|по новому)|подключение (?:нужно|по адресу)|переехал[аи]?\s+(?:на|в))\s*[:—-]?\s*/g;
  let focus = text;
  for (const match of text.matchAll(targets)) {
    const preceding = text.slice(0, match.index);
    const following = text.slice(match.index! + match[0].length);
    if (/(?:улиц|алле|дом|адрес|переул|проспект)/.test(preceding) &&
        /(?:улиц|алле|проспект|переул|дом\s+\d|ул\.)/.test(following)) focus = following;
  }
  if ((invalidated || withdrawn) && focus === text) return null;
  const streets = focus.replace(/(?:улиц[аеуы]\s+|ул\.\s*)?липовых\s+аллей|демо[- ]улиц[а-я]*/g, "•");
  const streetMentions = streets.match(/•|(?<![а-я-])(?:улиц[аеуы]|ул\.|проспект[еу]?|пр-т|переулок|набережная|шоссе)(?![а-я-])/g);
  const houseMentions = [...streets.matchAll(/(?:•\s*,?\s*(?:(?:дом(?:е)?|д\.)\s*)?|(?<![а-я])(?:дом(?:е)?|д\.)\s*)(\d+(?:[/-]\d+)?[а-я]?)/g)];
  if (new Set(houseMentions.map(m => m[1])).size > 1 || (streetMentions?.length ?? 0) > 1) return null;
  return focus;
}

export function readAddress(
  text: string,
  state: SessionState,
): AddressInput | null {
  if (informationalLocation(text)) return null;
  const changed = serviceAddressUpdate(text);
  if (changed === null) return {};
  const previous = changed === undefined ? state.addressInput : null;
  const pending = state.pendingAddressField === undefined
    ? nextAddressField(state.resolvedAddress)
    : state.pendingAddressField;
  const focus = destination(normalizeNumbers(changed ?? text));
  if (focus === null) return {};
  text = focus;
  if (pending === "street_confirmation" && state.resolvedAddress?.suggestedStreet) {
    const yes = text.match(/^(?:да(?:[, ]+верно)?|верно|точно|именно|все верно|она)[.! ]*(?:,?\s*(?:дом\s+)?(\d{1,4}(?:[/-]\d+)?[а-я]?))?[.!]?$/u);
    if (yes) return { ...previous, street: state.resolvedAddress.suggestedStreet, house: yes[1] ?? null, building: null };
    if (/^(?:нет|не она|другая улица)[.!]?$/u.test(text)) return { ...previous, street: null, house: null, building: null };
  }
  const explicitCity = text.match(
    /(?:^|[,; ])(?:г\.|город(?:е)?|пос[её]лок|пос\.)\s*([а-я][а-я-]{2,30})(?=[.,:;!? ]|$)/,
  )?.[1];
  const localBeforeStreet = text.match(
    /(?:^|[\s,])в\s+([а-я][а-я-]{2,35})\s*,?\s+(?:(?:на|по(?: адресу)?)\s+)?(?=(?:демо[- ]улиц|улиц[еа]\s+|ул\.\s+|липовых алле|проспект|шоссе))/,
  )?.[1];
  const afterStreet = text.match(/(?:улиц[аеыу]|ул\.|проспект[еу]?|переул(?:ок|ке)|аллей|шоссе)\s*[^.?!,;]{0,64}?\s+в\s+([а-я][а-я-]{2,35})(?=[,;.!?]|$)/u)?.[1];
  const place = localBeforeStreet ?? afterStreet;
  const leadCity = text.match(
    /^([а-я][а-я-]{2,30}(?: [а-я-]{2,30})?)\s*,\s*(?:ул\.?|проспект|пр-т|демо-улиц|липовых алле)/,
  )?.[1];
  const replacementCity = changed !== undefined ? text.match(/^(?:в\s+)?([а-я][а-я-]{2,35})(?:[,;.!?]|$)/u)?.[1] : null;
  const cityReply = pending === "locality" && changed === undefined ? bareStreetName(text) : null;
  const cityName =
    explicitCity ??
    (replacementCity && !/^(?:улиц[аеу]|проспект|переулок|квартира|дом)$/u.test(replacementCity) ? replacementCity : null) ??
    cityReply ??
    (place && !/^(квартире|доме|здании|офисе|договоре|заявке|корпусе|объявлении|чате|адресе|городе)$/.test(place) ? place : null) ??
    (leadCity &&
    !/^(адрес|вот адрес|мой адрес|улица|квартира|привет|дом|добрый|добрый день|хорошо|давайте|здравствуйте)$/.test(
      leadCity,
    )
      ? leadCity
      : null);
  const locality =
    cityName &&
    !/^(спб|(?:санкт-)?петербург(?:е|а)?|питер(?:е|а)?|выборг(?:е|а)?|учебный)$/.test(cityName)
      ? cityName
      : /(?<![а-яa-z])(?:(?:санкт[- ]?)?петербург[ае]?|спб|питер[ае]?)(?![а-яa-z])/.test(text)
        ? "Санкт-Петербург"
        : /(?:^|[,\s])выборг(?:е|а)?(?=$|[\s.,;:!?])/.test(text)
          ? "Выборг"
          : /учебн[а-я]* посел/.test(text)
            ? "Учебный посёлок"
            : null;
  const property = /частн[а-я]* дом|частный сектор|коттедж/.test(text)
    ? "private_house"
    : /квартир|многоквартир/.test(text)
      ? "apartment"
      : null;
  const building = text.match(
    /(?:корп(?:ус)?\.?\s*|(?<=\d)\s*к\.?\s*|(?:^|[ ,])к\.?\s*)(\d{1,3}[а-я]?)(?!\d)/,
  )?.[1];
  const structure = text.match(
    /(?:^|[ ,])(?:строение|стр\.)\s*(\d{1,3}[а-я]?)/,
  )?.[1];
  const buildingValue = structure ? "стр. " + structure : building;
  const houseWord = text.match(
    /(?:^|[\s,])(?:дом(?:е)?|д\.)\s*(\d{1,4}(?:[\/-]\d+)?(?:[а-яa-z](?!\d))?)(?=$|[\s,.!?]|к\.?\s*\d)/,
  )?.[1];
  let street: string | undefined;
  let house: string | undefined;
  const alias = text.match(
    /(?:липовых\s+аллей|демо[- ]улиц[аеуы]?)(?![а-яa-z-])/,
  );
  const aliasPrefix = alias ? text.slice(0, alias.index).trimEnd() : "";
  const aliasTail = alias ? text.slice(alias.index! + alias[0].length) : "";
  // Do not trim distinguishing suffixes from a longer street name («Липовых Аллей Северная»).
  const completeAlias = /^(?:$|\s*$|\s*[,;.!?\d]|\s+(?:дом(?:е)?|д\.|корпус|строение|квартира|в|г\.|город|рядом|около|возле)(?=\s|\d|$))/u.test(aliasTail);
  const prefixWord = aliasPrefix.match(/([а-я-]+)\.?$/)?.[1];
  // An extra part of a street name must stay in the actual lookup, e.g. «Новыми Липовыми Аллеями».
  const known =
    alias && completeAlias &&
    (!prefixWord ||
      /^(?:ул|улиц[аеуы]|на|адрес|адресу|проспект[е]?|пр-т|пр-кт|пр|пер|переулок|переулке|бульвар[е]?|б-р|наб|набережная|набережной|шоссе|проверить|проверьте|проверь)$/.test(
        prefixWord,
      ))
      ? alias
      : null;
  if (known) {
    const prefix = text
      .slice(0, known.index)
      .match(
        /(?:^|[ ,])((?:проспект(?:е)?|пр-т|пр-кт|пр\.|переул(?:ок|ке)|пер\.|бульвар(?:е)?|б-р|набережн(?:ая|ой)|наб\.|шоссе))\s*$/,
      )?.[1];
    street = known[0].startsWith("демо")
      ? (prefix ? prefix + " " : "") + "Демо-улица"
      : (prefix ?? "улица") + " Липовых Аллей";
    const rest = text.slice((known.index ?? 0) + known[0].length);
    house =
      rest.match(
        /^[ ,]*(?:(?:д(?:ом)?\.?)\s*)?(\d{1,4}(?:[\/-]\d+)?(?:[а-яa-z](?!\d))?)(?=$|[\s,.!?]|к\.?\s*\d)/,
      )?.[1] ?? houseWord;
  } else {
    const marked = text.match(
      /(?:^|[\s,])((?:ул(?:ица|ице|ицу)?\.?|проспект(?:е)?|пр-т|переулок|набережная|шоссе)\s+[а-яa-z][а-яa-z -]{1,64}?)\s*,?\s*(?:д(?:ом)?\.?\s*)?(\d{1,4}(?:[\/-]\d+)?(?:[а-яa-z](?!\d))?)(?=$|[\s,.!?]|к\.?\s*\d)/,
    );
    const correction =
      !!previous &&
      !!houseWord &&
      /(?:ошиб|перепут|поправ|исправ|имел[аи]? в виду|измен|тот же|та же|не тот дом)/.test(
        text,
      );
    const plain =
      !marked &&
      !correction &&
      !/(тариф|роутер|сколько|скорост|порт|бюджет|скидк|акци|скай[нmеэ]+т|модель|оплат|подписк)/.test(
        text,
      ) &&
      text.match(
        /(?:^|[,;]|(?:живу|переехал[аи]?|адрес)\s+(?:на\s+)?)([а-я][а-я -]{1,45}?)\s*,?\s*(?:дом\s+|д\.\s*|,\s*|\s+)(\d{1,4}[абв]?)(?=$|[\s,.])/,
      );
    const found = marked ?? plain;
    if (
      found &&
      !/^(нас|скорость|роутер|тариф|хочу|нужно|нужен|порт|семья|корпус|на|дом|человек|мне|бюджет)(?:\s|$)/.test(
        found[1].trim(),
      ) &&
      !/\d+\s*(?:мбит|мегабит|руб|чел|дн|лет)/.test(
        found[0] +
          text.slice(
            (found.index ?? 0) + found[0].length,
            (found.index ?? 0) + found[0].length + 8,
          ),
      )
    ) {
      street = found[1].trim();
      house = found[2];
    }
  }
  if (!street) {
    // Common Russian adjective + street noun, including oblique cases ("на Кленовой улице").
    const suffixName = text.match(/(?:^|[\s,:-])([а-я-]{2,}(?:ая|яя|ой|ей|ую|ый|ий|ом|ем))\s+(улиц[аеыу]|переул(?:ок|ке|ку)|проспект[еу]?)(?=$|[\s,.;!?])/);
    if (suffixName && !/^(?:другая|другой|ту же|такая|какая|какой|новая|новой|старая|старой|прежняя|прежней)$/.test(suffixName[1])) {
      street = suffixName[1] + " " + suffixName[2];
      house = houseWord;
    }
  }
  if (!street) {
    const streetOnly = text.match(
      /(?:^|[,;])\s*((?:ул(?:ица|ице|ицу)?\.?|проспект|переулок|шоссе)\s+[а-я][а-я -]{1,50})[.!]?$/,
    );
    if (streetOnly) street = streetOnly[1].trim();
  }
  if (!street && !locality && !property && !buildingValue && !houseWord &&
      (pending === "street" || pending === "street_spelling" || pending === "street_confirmation")) {
    const answer = text.replace(/^(?:нет,?\s+|точнее[, :]+|улица называется\s+)/u, "");
    street = bareStreetName(answer) ?? undefined;
  }
  if (street)
    return {
      street,
      house: house ?? null,
      building: buildingValue ?? null,
      locality:
        locality ?? previous?.locality ?? (known && !state.addressInput && state.stage === "greeting" ? "Санкт-Петербург" : null),
      property_type: property ?? (previous && !previous.street ? previous.property_type : null),
    };
  if (alias && !known) return { locality: locality ?? previous?.locality, property_type: property };
  if (!previous)
    return locality || property || houseWord ? { locality, property_type: property, house: houseWord } : changed !== undefined ? {} : null;
  if (locality && previous.locality && locality !== previous.locality)
    return { locality, house: houseWord, building: buildingValue, property_type: property };
  const numeric = text.replace(/[.!]$/, "");
  const spoken = numeric.split(" ").every(word => Object.hasOwn(NUMERALS, word))
    ? numberAfterLabel("", "дом", numeric).slice(4) : "";
  const numberReply = spoken || numeric;
  const bare = /^\d{1,4}(?:[/-]\d+)?[а-я]?$/.test(numberReply) ? numberReply : null;
  const houseUpdate = houseWord ?? (pending === "house" ? bare : null);
  const buildingUpdate =
    buildingValue ?? (pending === "building" ? bare : null);
  if (buildingUpdate || houseUpdate || locality || property)
    return {
      ...previous,
      locality: locality ?? previous.locality,
      property_type:
        property ??
        previous.property_type ??
        state.resolvedAddress?.address?.property_type,
      house: houseUpdate ?? previous.house,
      building: buildingUpdate ?? (houseUpdate ? null : previous.building),
    };
  return null;
}
