import type { AddressInput, AddressResolutionResult, SessionState } from "../types.ts";
import { topicSignals } from "./topics.ts";
import { readRouterModel } from "./router-model.ts";

type AddressField = NonNullable<SessionState["pendingAddressField"]>;

export function nextAddressField(resolution: AddressResolutionResult | null): AddressField | null {
  if (!resolution) return null;
  const priority: AddressField[] = ["street_confirmation", "street_spelling", "building", "street", "house", "locality", "property_type"];
  return priority.find(field => resolution.missingFields.includes(field)) ?? null;
}

export function asksAboutHouseCoverage(text: string): boolean {
  const place = /(?<![а-я])(?:адрес[ауе]?|дом(?:[аеу]|ом)?|улиц[аеуы]|сюда|здесь|тут|у меня|у нас)(?![а-я])/u;
  const availability = /покрыти|техвозмож|подключ|проведен|провести|доступен|доступност|обслужива|провер(?:ь|я|и|ен)|есть.{0,18}интернет|интернет.{0,18}есть/u;
  const recalls = /(?:адрес|дом).{0,18}(?:уже (?:называл|указывал|писал|давал)|помните|сохранился)|(?:уже (?:называл|указывал|писал|давал)|помните).{0,16}адрес/u.test(text);
  if (/покрыти|техвозмож/u.test(text) && !/wi-?fi|вай.?фай|сигнал|беспровод|роутер|mesh|антенн|мобильн|тариф|акци/u.test(text)) return true;
  return recalls || (place.test(text) && availability.test(text) && !/тариф|акци|роутер|цен[ауые]|стоимост|переподключ|оплат/u.test(text) &&
    (!readRouterModel(text) || /адрес|улиц|корпус|дом\s+\d/u.test(text))) ||
    /(?:проверь[а-я]*|проверить|узнать|интересует)\s+(?:(?:техническ[а-я]*|ваше|вашу)\s+)?(?:покрыти|техвозмож|возможность подключ)/u.test(text);
}

export function addressQuestion(state: SessionState): string {
  const resolution = state.resolvedAddress;
  const field = nextAddressField(resolution);
  if (!resolution || !field) return "В каком населённом пункте, на какой улице и в каком доме нужно подключение?";
  if (field === "street_confirmation" || field === "street_spelling") return resolution.message;
  if (field === "building") {
    const options = [...new Set(resolution.candidates.flatMap(row => row.building ? [row.building] : []))];
    const house = state.addressInput?.house;
    const where = house ? "дома " + house : "этого дома";
    return options.length > 1 && options.length <= 5
      ? "Для " + where + " в справочнике есть корпуса " + options.join(", ") + ". Какой корпус у вас?"
      : "Для проверки " + where + " нужен номер корпуса. Как он указан в адресе?";
  }
  if (field === "house" && resolution.canonicalStreet) return "Какой номер дома? Улица в справочнике — «" + resolution.canonicalStreet + "».";
  if (field === "house") return state.addressInput?.locality && state.addressInput.street
    ? resolution.message : "Какой номер дома?";
  if (field === "street") return state.addressInput?.house ? "Как называется улица?" : "Как называется улица и какой номер дома?";
  if (field === "locality") return "В каком городе или посёлке находится дом?";
  return "Это квартира или частный дом?";
}

function bareStreetName(text: string): string | null {
  // A short noun phrase is informative only after an explicit street question. Don't consume a new topic.
  if (topicSignals(text).length || /(?:^|\s)(?:я|мы|вы|мне|меня|нас|вас|там|тут|здесь|уже|хочу|хотим|можно|давай\S*|подскажи\S*|скажите|есть|нет|да|пока|не|это|како\S*|каки\S*|сколько|что|как|где|почему|зачем|спасибо|привет|здравств\S*|понятно|хорошо|окей|позже|человек\S*|вдвоем|один|фильм\S*|игр\S*|кино|звонк\S*|работа\S*|интернет\S*|дом|улица)(?:\s|[.!?,]|$)/u.test(text))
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
const ordinalNumbers: Record<string, number> = {
  перв: 1, втор: 2, трет: 3, четверт: 4, пят: 5, шест: 6, седьм: 7, восьм: 8, девят: 9, десят: 10,
  одиннадцат: 11, двенадцат: 12, тринадцат: 13, четырнадцат: 14, пятнадцат: 15, шестнадцат: 16,
  семнадцат: 17, восемнадцат: 18, девятнадцат: 19, двадцат: 20, тридцат: 30, сороков: 40, сот: 100,
};
const ordinalWord = "(" + Object.keys(ordinalNumbers).sort((a,b) => b.length - a.length).join("|") + ")(?:ый|ой|ий|ом|ем|ьем|ого|его|ьего)";
const ordinalPhrase = "((?:(?:" + numberWords + ")\\s+){0,2}" + ordinalWord + ")";
const ordinalLabel = "(дом(?:е)?|корпус(?:е)?)";
const ordinalBefore = new RegExp("(?<![а-я-])" + ordinalPhrase + "\\s+" + ordinalLabel + "(?![а-я-])", "gu");
const ordinalAfter = new RegExp("(?<![а-я-])" + ordinalLabel + "\\s+" + ordinalPhrase + "(?![а-я-])", "gu");
const choiceNumber = "(?:\\d{1,4}|" + ordinalWord + ")";
const componentChoice = new RegExp("(?<![а-я])(?:" + ordinalLabel + "\\s+" + choiceNumber + "\\s+(?:или|либо)\\s+(?:" + ordinalLabel + "\\s+)?" + choiceNumber + "|" + choiceNumber + "\\s+(?:или|либо)\\s+" + ordinalLabel + "\\s+" + choiceNumber + ")(?![а-я\\d])", "u");
const spokenNumber = new RegExp(
  "(?<![а-я])(дом(?:е)?|корпус(?:е)?|строение|дробь)\\s+((?:" + numberWords +
  ")(?:\\s+(?:" + numberWords + ")){0,2})(?![а-я])", "g",
);

const addressAbbreviations: Record<string, string> = {
  ул: "улица", пер: "переулок", "пр-кт": "проспект", "пр-т": "проспект", пр: "проспект",
  наб: "набережная", "б-р": "бульвар", ш: "шоссе", д: "дом", корп: "корпус", стр: "строение",
};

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
  const ordinalPart = (label: string, phrase: string, stem: string) => {
    const tokens = phrase.split(" ");
    tokens[tokens.length - 1] = Object.keys(NUMERALS).find(key => NUMERALS[key] === ordinalNumbers[stem])!;
    return numberAfterLabel("", label.startsWith("корпус") ? "корпус" : "дом", tokens.join(" "));
  };
  return text
    .replace(/(?<![а-я-])(ул|пер|пр-кт|пр-т|пр|наб|б-р|ш|д|корп|стр)(?:\.\s*|\s+(?=[а-я\d]))/gu,
      (_, label: string) => addressAbbreviations[label] + " ")
    .replace(/(?:№|(?:^|\s)no)\s*(?=\d)/gi, " ")
    .replace(/(?<![а-я])номер(?:ом)? дома\s+/g, "дом ")
    .replace(/(?<![а-я])(дом(?:е)?|корпус(?:е)?)\s+номер\s+/g, "$1 ")
    .replace(ordinalBefore, (_, phrase, stem, label) => ordinalPart(label, phrase, stem))
    .replace(ordinalAfter, (_, label, phrase, stem) => ordinalPart(label, phrase, stem))
    .replace(spokenNumber, numberAfterLabel)
    .replace(/(\d+)\s+дробь\s+(\d+)/g, "$1/$2")
    .replace(/(\d+(?:\/\d+)?)[,\s]+(?:лит(?:ера|ер|\.?)|буква|буквой)\s*[«"]?([а-яa-z])(?=$|[\s»,.!?"])/g, "$1$2");
}

const cityWord = /(?<![а-я])(?:(?:санкт[- ]?)?петербург[ае]?|питер[ае]?|спб|выборг[ае]?)(?![а-я])/gu;
const canonicalCity = (city: string) => /выборг/u.test(city) ? "Выборг" : "Санкт-Петербург";

// A comma before the street can follow a remark, the housing type or a locality.
// Only the last of those belongs in the structured address sent to the coverage desk.
function localityComponent(raw?: string | null): string | null {
  if (!raw) return null;
  const text = raw.trim().replace(/[.!?]+$/u, "");
  const known = [...text.matchAll(cityWord)];
  if (known.length === 1 && (known[0][0] === text ||
      /(?:^|\s)в\s+(?:(?:санкт[- ]?)?петербург[ае]?|питер[ае]?|спб|выборг[ае]?)(?:\s+(?:квартир[а-я]*|частн[а-я]* дом|дом))?$/u.test(text)))
    return canonicalCity(known[0][0]);
  const located = text.match(/(?:^|\s)(?:жив[уе]м?|прожива[юе]м?|у нас|у меня|квартира|частный дом) в ([а-я][а-я-]{2,35})(?:\s+(?:квартир[а-я]*|дом))?$/u)?.[1];
  const candidate = located ?? text;
  if (!/^[а-я][а-я-]{1,34}(?: [а-я][а-я-]{1,34})?$/u.test(candidate) ||
      /(?:^|\s)(?:квартир[а-я]*|дом[аеу]?|город[аеу]?|улиц[а-я]*|корпус[а-я]*|адрес[а-я]*|друг[а-я]*|проверь[а-я]*|подключ[а-я]*|интересуюсь|вариант|выбор|привет|здравствуйте|хорошо|сейчас|у|я|мы|в|мне|надо|пока|хочу|давайте|спасибо|нуж[а-я]*)($|\s)/u.test(candidate))
    return null;
  return candidate;
}
const addressNoun = "(?<![а-я])(?:адрес[аеу]?|дом[еау]?|город[аеу]?|улиц[еуая])(?![а-я])";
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
  "(?:забуд|отмен|сброс|удал|убер|отзыва|отозв|аннулир)[а-я]*\\s+(?:[а-яa-z0-9-]+\\s+){0,3}" + addressNoun,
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

// A contrasted number qualifies the same address component. Remove its rejected
// value before searching the sentence for street names or possible destinations.
const numberedPart = "(дом(?:е)?|корпус(?:е)?|строение)";
const partNumber = "(\\d{1,4}(?:[/-]\\d+)?[а-я]?)";
const rejectedFirst = new RegExp("(?<![а-я])не\\s+" + numberedPart + "\\s*" + partNumber + "\\s*,?\\s+а\\s+(?:\\1\\s*)?" + partNumber, "gu");
const rejectedInside = new RegExp("(?<![а-я])" + numberedPart + "\\s+не\\s+" + partNumber + "\\s*,?\\s+а\\s+(?:\\1\\s*)?" + partNumber, "gu");
const rejectedLast = new RegExp("(?<![а-я])" + numberedPart + "\\s*" + partNumber + "\\s*,?\\s+(?:(?:а\\s+)?не|вместо)\\s+(?:\\1[а]?\\s*)?" + partNumber, "gu");
const changedNumber = new RegExp("(?:замен[а-я]*|исправ[а-я]*|меня[а-я]*|поменя[а-я]*)\\s+(?:номер\\s+)?" + numberedPart +
  "а?\\s+(?:с\\s+)?" + partNumber + "\\s+на\\s+(?:\\1\\s*)?" + partNumber, "gu");
function normalizeAddressCorrection(value: string): string {
  const text = normalizeNumbers(value)
    .replace(/(?<![а-я])(?:(?:на|по|в)\s+)?(?:той же улице|та же улица|улиц[аеу]\s+(?:остается\s+)?(?:та же|той же|прежняя|без изменений))(?![а-я])/gu, " ")
    .replace(/(?:перепутал[аи]?|ошиб[а-я]*)\s+(?:с\s+)?(?:номером\s+)?(дом(?:а|ом)?|корпус(?:а|ом)?)\s*:\s*(?=не\s+\d|\d)/gu,
      (_, label: string) => label.startsWith("дом") ? "дом " : "корпус ");
  return text
    .replace(changedNumber, "$1 $3")
    .replace(rejectedFirst, "$1 $3")
    .replace(rejectedInside, "$1 $3")
    .replace(rejectedLast, "$1 $2");
}

export function serviceAddressUpdate(text: string): string | null | undefined {
  return intendedLocation(normalizeAddressCorrection(text));
}

// undefined: ordinary turn; null: previous destination withdrawn; string: the explicitly intended destination.
function intendedLocation(text: string): string | null | undefined {
  if (informationalLocation(text)) return undefined;
  if (componentChoice.test(text)) return null;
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
  if (/(?:провер[ьи][а-я]*|подключ[а-я]*|въезжа[юе]м?|переезжа[юе]м?|теперь|мой|наш)\s+(?:в |по |на )?(?:нов[а-я]*|друг[а-я]*)\s+(?:дом|адрес|квартир)/u.test(text) &&
      !/той же улице|этом же доме/u.test(text)) return text;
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
  const streets = focus.replace(/(?:(?:улиц[аеуы]|проспект[е]?|переул(?:ок|ке)|бульвар[е]?|набережн(?:ая|ой)|шоссе)\s+)?(?:липовых\s+аллей|демо[- ]улиц[а-я]*)/g, "•");
  const streetMentions = streets.match(/•|(?<![а-я-])(?:улиц[аеуы]|ул\.|проспект[еу]?|пр-т|переулок|набережная|шоссе)(?![а-я-])/g);
  const houseMentions = [...streets.matchAll(/(?:•\s*,?\s*(?:(?:дом(?:е)?|д\.)\s*)?|(?<![а-я])(?:дом(?:е)?|д\.)\s*)(\d+(?:[/-]\d+)?[а-я]?)/g)];
  if (new Set(houseMentions.map(m => m[1])).size > 1 || (streetMentions?.length ?? 0) > 1) return null;
  return focus;
}

export function readAddress(
  text: string,
  state: SessionState,
): AddressInput | null {
  text = normalizeAddressCorrection(text);
  if (informationalLocation(text)) return null;
  const changed = intendedLocation(text);
  if (changed === null) return {};
  const previous = changed === undefined ? state.addressInput : null;
  const pending = changed !== undefined ? null : state.pendingAddressField === undefined
    ? nextAddressField(state.resolvedAddress)
    : state.pendingAddressField;
  const focus = destination(changed ?? text);
  if (focus === null) return {};
  if (new Set([...focus.matchAll(cityWord)].map(match => canonicalCity(match[0]))).size > 1) return {};
  text = focus;
  // After a detour, resume an outstanding field only when the reply identifies it or
  // supplies a number on its own. An isolated «да» must never confirm an old suggestion.
  const outstanding = nextAddressField(state.resolvedAddress);
  const returnToAddress = /^(?:(?:а |теперь )?(?:вернемся|вернусь|возвращаюсь|возвращаясь) к (?:дому|адресу|корпусу)|(?:по поводу|насчет|по) (?:дома|адреса|корпуса|дому|адресу|корпусу))[,.: -]+/u;
  const field = pending ?? (previous && (returnToAddress.test(text) ||
    ((outstanding === "house" || outstanding === "building") &&
      (!state.catalogDiscussion?.shownIds.length || /^\d+[.!]?$/u.test(text) && Number.parseInt(text, 10) > state.catalogDiscussion.shownIds.length))) ? outstanding : null);
  text = text.replace(returnToAddress, "");
  if (previous && (field === "house" || field === "building")) {
    const value = text.replace(/^(?:(?:это|у нас|у меня)\s+)?(?:номер\s+)?/u, "").replace(/^(\d{1,3})-?(?:й|ый|ой)(?=[.!]?$)/u, "$1")
      .replace(/[.!]$/, "").trim();
    const ordinals: Record<string, string> = { первый: "1", второй: "2", третий: "3", четвертый: "4", пятый: "5" };
    const number = Object.hasOwn(ordinals, value) ? ordinals[value]
      : value.split(" ").every(word => Object.hasOwn(NUMERALS, word)) ? numberAfterLabel("", "дом", value).slice(4) : value;
    if (/^\d{1,4}(?:[/-]\d+)?[а-я]?$/.test(number))
      return field === "house" ? { ...previous, house: number, building: null } : { ...previous, building: number };
    if (field === "building" && /^(?:первый|второй|третий|четвертый|пятый)\s+(?:корпус|корп\.)[.!]?$/u.test(text))
      return { ...previous, building: ordinals[text.split(" ")[0]] };
  }
  if (pending === "street_confirmation" && state.resolvedAddress?.suggestedStreet) {
    const yes = text.match(/^(?:да(?:[, ]+верно)?|верно|точно|именно|все верно|она)[.! ]*(?:,?\s*(?:дом\s+)?(\d{1,4}(?:[/-]\d+)?[а-я]?))?[.!]?$/u);
    if (yes) return { ...previous, street: state.resolvedAddress.suggestedStreet, house: yes[1] ?? null, building: null };
    if (/^(?:нет|не она|другая улица)[.!]?$/u.test(text)) return { ...previous, street: null, house: null, building: null };
  }
  const namedSettlement = text.match(
    /(?:^|[ ,;.!?])(?:в\s+)?(?:деревн[ея]|сел[ое]|пос[её]л(?:ок|ке)|пос[её]лке городского типа)\s+([а-я][а-я-]{1,34}(?:\s+[а-я][а-я-]{1,34}){0,2})\s*(?=[,;.!?]|$)/u,
  )?.[1];
  const explicitCity = localityComponent(namedSettlement) ?? text.match(
    /(?:^|[,; ])(?:г\.|город(?:е)?|пос[её]лок|пос\.)\s*([а-я][а-я-]{2,30})(?=[.,:;!? ]|$)/,
  )?.[1];
  const localBeforeStreet = text.match(
    /(?:^|[\s,])в\s+([а-я][а-я-]{2,35})\s*,?\s+(?:(?:на|по(?: адресу)?)\s+)?(?=(?:демо[- ]улиц|улиц[еа]\s+|ул\.\s+|липовых алле|проспект|шоссе))/,
  )?.[1];
  const afterStreet = text.match(/(?:улиц[аеыу]|ул\.|проспект[еу]?|переул(?:ок|ке)|аллей|шоссе)\s*[^.?!,;]{0,64}?\s+в\s+([а-я][а-я-]{2,35})(?=[,;.!?]|$)/u)?.[1];
  const cityAfterHouse = text.match(/(?:дом(?:е|ом)?|д\.)\s*\d+[а-я]?(?:,?\s+корпус\s*\d+)?\s+в\s+([а-я][а-я-]{2,35})(?=[,;.!?]|$)/u)?.[1];
  const place = localBeforeStreet ?? afterStreet ?? cityAfterHouse;
  const addressStart = text.search(/(?<![а-я-])(?:демо[- ]улиц|улиц[аеуы](?![а-я])|липовых аллей|проспект|переул|бульвар|набережн|шоссе)/u);
  const preStreet = addressStart >= 0 ? text.slice(0, addressStart) : "";
  const cityComponent = preStreet.match(/(?:^|[,;.!?:])\s*([^,;.!?:]+?)\s*,\s*$/u)?.[1];
  const leadCity = cityComponent?.replace(/^.*(?:по адресу|адрес|жив[уе]м? в|нахожусь в|город подключения)\s+/u, "")
    .replace(/^(?:а )?(?:провер[ьи][а-я]*\s+)?(?:в\s+)?/u, "");
  const cityAtCoverage = asksAboutHouseCoverage(text)
    ? text.match(/(?:^|[,;!?]\s*)(?:а\s+)?в\s+([а-я][а-я-]{2,35})\s+(?:есть|работаете|вы|у вас|подключ|можно|возможно)/u)?.[1]
    : undefined;
  const replacementCity = changed !== undefined ? text.match(/^(?:в\s+)?([а-я][а-я-]{2,35})(?:[,;.!?]|$)/u)?.[1] : null;
  const cityReply = field === "locality" && changed === undefined ? bareStreetName(text) : null;
  const cityName =
    explicitCity ??
    (replacementCity && !/^(?:улиц[аеу]|проспект|переулок|квартира|дом)$/u.test(replacementCity) ? replacementCity : null) ??
    localityComponent(cityReply) ??
    (cityAtCoverage && !/^(?:доме|городе|квартире|корпусе|районе|деревне|поселке)$/u.test(cityAtCoverage) ? cityAtCoverage : null) ??
    (place && !/^(?:здании|офисе|договоре|заявке|объявлении|чате)$/.test(place) ? localityComponent(place) : null) ??
    (leadCity && !/район|област[ьи]|округ/u.test(leadCity) &&
    !/^(адрес|вот адрес|мой адрес|улица|квартира|привет|дом|добрый|добрый день|хорошо|давайте|здравствуйте)$/.test(
      leadCity,
    )
      ? localityComponent(leadCity)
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
  // A city in a shopping or hardware story is not necessarily the installation city.
  // Accept a locality as its own reply or as the leading component of an address.
  const firstComponent = text.split(/[,;:]/u, 1)[0].replace(/^(?:(?:я|мы)\s+)?(?:(?:живу|живем|проживаю|проживаем|нахожусь)\s+)?(?:в\s+)?(?:город(?:е)?\s+|г\.\s*)?/u, "").replace(/[.!?]$/u, "").trim();
  const localityReply = Boolean(locality && (firstComponent === locality.toLowerCase() || firstComponent.match(cityWord)?.[0] === firstComponent));
  const locationDeclared = changed !== undefined || !!explicitCity || !!cityAtCoverage || !!place || localityReply ||
    /(?:по адресу|(?:мой|наш|новый) адрес|адрес\s*:|(?:живу|проживаю|переезжаю) на)\s*/u.test(text);
  const building = text.match(
    /(?:корп(?:ус)?\.?\s*|(?<=\d)\s*к\.?\s*|(?:^|[ ,])к\.?\s*)(\d{1,3}[а-я]?)(?!\d)/,
  )?.[1];
  const structure = text.match(
    /(?:^|[ ,])(?:строение|стр\.)\s*(\d{1,3}[а-я]?)/,
  )?.[1];
  const noBuilding = /(?:без корпуса|корпуса нет|нет корпуса)(?![а-я])/u.test(text);
  const labelledHouse = text.match(
    /(?:^|[\s,])(?:дом(?:е|ом)?|д\.)\s*(\d{1,4}(?:[\/-]\d+)?(?:[а-яa-z](?!\d))?)(?=$|[\s,.:;!?]|к\.?\s*\d)/,
  );
  const houseTail = labelledHouse ? text.slice(labelledHouse.index! + labelledHouse[0].length) : "";
  const houseWord = labelledHouse && !/^\s*(?:[.,]\d|м(?:2|²)|кв\.?\s*м|квадрат|этаж|комнат|прибор|устройств|человек)/u.test(houseTail) ? labelledHouse[1] : undefined;
  const buildingOnly = /^(?:(?:это|у нас|у меня|наш|мой)\s+)?(?:(?:корпус|к\.?|строение)\s*\d{1,3}[а-я]?|без корпуса|корпуса нет|нет корпуса)[.!]?$/u.test(text);
  const correctingBuilding = previous?.street && previous.house &&
    /исправля|уточня|поправк|вместо|по документам|в документах|в договоре|по договору|правильн[а-я]* (?:номер|корпус)|перепутал|ошиб[а-я]* (?:с )?корпус|дом (?:остался |остается )?(?:тот же|прежний|без изменений)/u.test(text) &&
    /(?:корпус|строение|к\.)\s*\d{1,3}[а-я]?(?=[,;.!?]|$)/u.test(text);
  const explicitBuildingReply = field === "building" && /^(?:(?:это|у нас|наш)\s+)?(?:корпус|строение)\s+\d{1,3}[а-я]?(?=[,;.!?]|$)/u.test(text);
  const buildingInAddress = locationDeclared || !!houseWord || field === "house" || buildingOnly || explicitBuildingReply || correctingBuilding ||
    (field === "building" && !topicSignals(text).some(topic => topic !== "coverage")) ||
    /улиц[аеыу]|проспект|переулок|бульвар|набережн|шоссе|липовых аллей/u.test(text);
  const parsedBuilding = structure ? "стр. " + structure : building ?? (noBuilding ? "без корпуса" : undefined);
  const buildingValue = buildingInAddress ? parsedBuilding : undefined;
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
    (!prefixWord || /(?:^|\s)(?:для (?:квартиры|дома)|живу (?:в квартире|в доме)|мой дом|моя квартира)\s*$/u.test(aliasPrefix) ||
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
        /^[ ,]*(?:(?:д(?:ом)?\.?)\s*)?(\d{1,4}(?:[\/-]\d+)?(?:[а-яa-z](?!\d))?)(?=$|[\s,.:;!?]|к\.?\s*\d)/,
      )?.[1] ?? houseWord;
  } else {
    const marked = text.match(
      /(?:^|[\s,])((?:улиц[аеуы]|проспект(?:е)?|переул(?:ок|ке)|бульвар(?:е)?|набережн(?:ая|ой)|шоссе)\s+[а-яa-z][а-яa-z -]{1,64}?)\s*,?\s*(?:д(?:ом)?\.?\s*)?(\d{1,4}(?:[\/-]\d+)?(?:[а-яa-z](?!\d))?)(?=$|[\s,.:;!?]|к\.?\s*\d)/,
    );
    const correction =
      !!previous &&
      !!houseWord &&
      /(?:ошиб|перепут|поправ|исправ|имел[аи]? в виду|измен|тот же|та же|не тот дом)/.test(
        text,
      );
    // A noun plus a number is also a revision, a device count, or a room measurement.
    // Read an unlabelled street only in a location request or as an entire address reply.
    const locationIntent = locationDeclared || !!houseWord || asksAboutHouseCoverage(text);
    const streetReply = /^(?:на\s+)?([а-я][а-я-]*(?:\s+[а-я-]+){0,3}?)(\s*,\s*|\s+)(\d{1,4}(?:[/-]\d+)?[а-я]?)[.!]?$/u.exec(text);
    const standalone = streetReply && bareStreetName(streetReply[1]) &&
      (field === "street" || field === "street_spelling" || field === "street_confirmation" ||
        !state.resolvedAddress && streetReply[2].includes(","));
    const acceptsUnlabelledStreet = Boolean(locationIntent || standalone);
    const plain = !marked && !correction && acceptsUnlabelledStreet &&
      text.match(
        /(?:^|[,;]\s*|(?:живу|переехал[аи]?|адрес)\s+(?:на\s+)?)([а-я][а-я -]{1,45}?)\s*,?\s*(?:дом\s+|д\.\s*|,\s*|\s+)(\d{1,4}(?:[/-]\d+)?(?:[а-яa-z](?!\d))?)(?=$|[\s,.:;!?]|к\.?\s*\d)/,
      );
    // «А какой тариф на Невском, дом 10?» supplies a new street even in a tariff question.
    const locativeStreet = !marked && acceptsUnlabelledStreet && text.match(/(?:^|[\s,])на\s+([а-я][а-я-]*(?:\s+[а-я-]+){0,3}?)\s*,?\s+(?:дом\s*|д\.\s*)?(\d{1,4}(?:[/-]\d+)?(?:[а-яa-z](?!\d))?)(?=$|[\s,.:;!?]|к\.?\s*\d)/u);
    const found = marked ?? (locativeStreet && !/^(?:этом|этой|той|том|моей|нашей)(?:\s|$)/u.test(locativeStreet[1]) ? locativeStreet : null) ?? plain;
    if (
      found &&
      (!houseWord || found[2] === houseWord) &&
      !/^[.,]\d/u.test(text.slice(found.index! + found[0].length)) &&
      !/^(а|не|нет|я|мы|вы|это|теперь|провер[а-я]*|в|по|нас|скорость|роутер|тариф|хочу|нужно|нужен|порт|семья|корпус|на|дом[еу]?|человек|мне|бюджет)(?:\s|$)/.test(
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
  if (!street && houseWord) {
    const namedAfterHouse = text.match(/(?:дом(?:е)?|д\.)\s*\d+(?:[/-]\d+)?[а-я]?\s+на\s+([а-я][а-я-]*(?:\s+[а-я-]+){0,3})(?=\s*[,;.!?]|$)/u)?.[1];
    if (namedAfterHouse && !/^(?:этом|этой|той|том|моей|нашей)\s/u.test(namedAfterHouse)) {
      street = namedAfterHouse;
      house = houseWord;
    }
  }
  if (!street) {
    // Common Russian adjective + street noun, including oblique cases ("на Кленовой улице").
    const suffixName = text.match(/(?:^|[\s,:-])([а-я-]{2,}(?:ая|яя|ой|ей|ую|ый|ий|ом|ем))\s+(улиц[аеыу]|переул(?:ок|ке|ку)|проспект[еу]?)(?=$|[\s,.;!?])/);
    if (suffixName && !/^(?:моей|нашей|вашей|своей|соседней|данной|указанной|этой|другой|другая|ту же|такая|какая|какой|прежняя|прежней)$/.test(suffixName[1])) {
      street = suffixName[1] + " " + suffixName[2];
      house = houseWord;
    }
  }
  if (!street) {
    const streetOnly = text.match(
      /(?:^|[\s,:;])((?:улиц[аеуы]|проспект(?:е)?|переул(?:ок|ке)|бульвар(?:е)?|набережн(?:ая|ой)|шоссе)\s+[а-я][а-я -]{1,50}?)(?=\s*(?:[,;.!?]|$))/u,
    );
    if (streetOnly && !/\s(?:есть|подключ|доступ|покрыти|дом\s)/u.test(streetOnly[1])) street = streetOnly[1].trim();
  }
  if (!street && !locality && !property && !buildingValue && !houseWord &&
      (field === "street" || field === "street_spelling" || field === "street_confirmation")) {
    const answer = text.replace(/^(?:нет,?\s+|точнее[, :]+|улица называется\s+)/u, "");
    street = bareStreetName(answer) ?? undefined;
  }
  if (street)
    return {
      street,
      house: house ?? houseWord ?? (previous && !previous.street && outstanding === "street" && (!locality || !previous.locality || locality === previous.locality) ? previous.house : null),
      building: buildingValue ?? null,
      locality: locality ?? previous?.locality ?? null,
      ...(!locality && !state.addressInput && state.stage === "greeting" ? { infer_unique_locality: true } : {}),
      property_type: property ?? (previous && !previous.street ? previous.property_type : null),
    };
  if (alias && !known) return { locality: locality ?? previous?.locality, property_type: property };
  if (locality && !locationDeclared && !houseWord && !buildingValue && field !== "locality") return null;
  // A city plus a new, unparsed location is insufficient to identify a house. In particular,
  // matching the previous city's name or house number cannot establish the street.
  if (previous?.street && (houseWord || locality) && /(?:\sна\s+[а-я]|улиц[аеыу]|переул|алле[еяюи]|проезд|тупик|площад|дорог[аеуы]|проспект|бульвар|набережн)/u.test(text) &&
      !/(?:на|в|по) (?:этой|той же|моей|нашей) улице/u.test(text))
    return { locality: locality ?? previous.locality, house: houseWord, building: buildingValue, property_type: property };
  if (!previous)
    return locality || property || houseWord || buildingValue ? { locality, property_type: property, house: houseWord, building: buildingValue } : changed !== undefined ? {} : null;
  if (locality && previous.locality && locality !== previous.locality)
    return { locality, house: houseWord, building: buildingValue, property_type: property };
  const houseReplyWithBuilding = field === "house" && buildingValue
    ? text.match(/^(\d{1,4}(?:[/-]\d+)?[а-я]?)\s*,?\s*(?:к(?:\.|орпус)?|строение)\s*\d/u)?.[1] : null;
  const houseUpdate = houseWord ?? houseReplyWithBuilding;
  const buildingUpdate = buildingValue;
  if (buildingUpdate || houseUpdate || locality || property && property !== state.resolvedAddress?.address?.property_type)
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
