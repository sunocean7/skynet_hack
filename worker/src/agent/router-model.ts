/** Keep unmatched hardware variants out of catalogue lookups, including in shopping requests. */
const suffixPattern = /^(?:\s*(?:[+/_]\s*[a-z0-9-]*|-[a-z0-9][a-z0-9-]*|\(([^)]{1,28})\))|\s+([a-z0-9][a-z0-9_-]*|плюс|ультра|про|макс|лайт)(?![а-яa-z0-9-]))/i;
const technicalField = /^(?:wi-?fi|wan|lan|ethernet|mesh|ssid|mac|sn|pin|password|model|hw|rev(?:ision)?|ver(?:sion)?|v\d+(?:\.\d+)?|(?:ac|ax|be)\d{3,5})$/i;

export function deviceVariant(textAfterModel: string, forOrder = false): string {
  const pack = /^\s*\(?\s*(\d{1,3})[- ]pack\b/i.exec(textAfterModel);
  if (pack) return " (" + pack[1] + "-Pack)";
  // A catalogue sale covers a specific SKU. A request for an exact revision must be verified.
  if (forOrder && (/^\s*[, (]*\s*(?:v(?:er(?:sion)?)?|rev(?:ision)?|h\/?w|верс(?:ия|ии)|ревиз(?:ия|ии))\.?\s*[:=]?\s*\d/i.test(textAfterModel) ||
      /^\s+\d+\.\d+(?:[\s,.;?!)]|$)/u.test(textAfterModel) && !/^\s+\d+\.\d+\s*(?:гбит|мбит|ghz|gbps|mbps|ггц)/iu.test(textAfterModel)))
    return " (конкретная ревизия)";
  const match = textAfterModel.match(suffixPattern);
  if (!match) return "";
  const token = (match[1] ?? match[2] ?? match[0]).trim();
  if (technicalField.test(token) || /^\s+\d+\.\d+(?:[\s,.;?!)]|$)/u.test(textAfterModel)) return "";
  // A port rating, human word count or tariff price following a model is not part of its SKU.
  if (/^\d+$/.test(token) && /^\s*(?:₽|руб|мбит|гбит|mbps|gbps|ггц|ghz|порт)/i.test(textAfterModel.slice(match[0].length))) return "";
  return " (неподтверждённая модификация)";
}

/** The part describing an actual device before a hypothetical replacement or a catalogue question. */
export function currentDeviceStatement(text: string): string {
  const question = /(?:^|[\s,;.!?])(?:если (?:бы |потом |в будущем )?(?:у меня|у нас|купить|взять|поставить|заменить|заказать|возьму|я куплю|мы купим)|(?:собираюсь|думаю|хочу|планирую|стоит ли|можно ли)(?: мне| нам)? (?:купить|брать|взять|поменять|заказать)|покупаю|выбираю между|присматриваюсь|рассматриваю|сколько (?:будет )?сто[ия]|сравни(?:ть|те)?\s|чем (?:лучше|отличается))/.exec(text);
  if (!question && /\?|(?:^|\s)(?:подойдет|потянет|выдержит|какой|какие|проверьте|расскажите|подскажите)\s/u.test(text) &&
      !/у меня|у нас|мо[ейя] (?:роутер|маршрутизатор|модель)|наш[аи]? (?:роутер|модель)|на (?:моей )?наклейке|ошибся|перепутал|уточняю модель/u.test(text)) return "";
  return question ? text.slice(0, question.index) : text;
}

/** A model suggested by a salesperson or seen on a shelf is not evidence of ownership. */
export function installedDeviceEvidence(text: string): string {
  return currentDeviceStatement(text).split(/(?<=[.!?;])[\s,]+|,\s*(?=(?:а |но )?(?:у меня|дома|с моей|переписал|на моей))/u)
    .filter(part => !/(?:в|из) магазин[еа]|на витрине|у продавца|продавец|предложили|советуют купить|у (?:коллеги|соседа|друга)/u.test(part) ||
      /у меня (?:уже |дома )?(?:есть|стоит)|на мо[еий]|с моей (?:коробки|наклейки)|уже купил/u.test(part))
    .join(", ");
}

/** A named device in a later question takes precedence over a statement about one's own router. */
export function equipmentQuestionText(text: string): string {
  const owned = currentDeviceStatement(text);
  if (owned && owned.length < text.length && readRouterModel(owned)) return text.slice(owned.length).trim();
  const clauses = text.split(/[;!?]\s*|\.\s+|,\s*(?=(?:а |но |како|сколько|если|помож|подойд|потян|стоит))/u).filter(Boolean);
  if (clauses.length > 1 && readRouterModel(clauses[0]) && /у меня|у нас|мой |наш /u.test(clauses[0]) &&
      clauses.slice(1).some(clause => readRouterModel(clause))) return clauses.slice(1).join(" ").trim();
  return text;
}

export function asksAboutProviderDevice(text: string): boolean {
  return /(?<![а-я])ваш[а-я]*\s+(?:(?:нов[а-я]*|оптическ[а-я]*|домашн[а-я]*)\s+)?(?:роутер|маршрутизатор|модел|оборудован|терминал)|(?:роутер|модел|маршрутизатор|оборудован)[а-я]*\s+(?:оператора|провайдера|skynet|скайнет)/u.test(text);
}

export function readDeviceRevision(text: string): string | undefined {
  const explicit = /(?<![а-яa-z0-9])(?:rev(?:ision)?|ver(?:sion)?|ревизи[яию]|верси[яию]|h\/?w|v)\.?\s*[:=]?\s*([0-9]+(?:\.[a-z0-9]+)*[a-z0-9-]*)/iu.exec(text);
  return explicit?.[1] ?? /(?:wr3000|tl[- ]?wr740n)\s+(\d+\.\d+)(?=[\s,.?!;)]|$)(?!\s*(?:гбит|мбит|ghz|gbps|mbps|ггц))/iu.exec(text)?.[1];
}

/** Full model and revision suffix, never guessed from a brand or photograph alone. */
export function readRouterModel(deviceText: string): string | undefined {
  const match = deviceText.match(
    /(?<![а-яa-z0-9])(?:(?:tp[- ]?link\s+)?archer\s+[acx]{1,3}[- ]?\d{1,4}[a-z0-9]*|(?:tp[- ]?link\s+)?tl[- ]?wr\d{3,4}[a-z0-9]*|(?:cudy\s+)?(?:wr3000[a-z0-9]*|m3000[a-z0-9]*)|(?:tp[- ]?link\s+)?deco\s+m\d{1,2}[a-z0-9]*|c(?:50|54|64)[a-z0-9]*|wr(?:740n|850n)[a-z0-9]*|(?:tp[- ]?link|cudy|keenetic|d[- ]?link|xiaomi|asus|huawei|tenda|кинетик|тп[- ]?линк)(?:\s+[a-z][a-z0-9-]{0,28})?)(?![а-яa-z0-9])/i,
  );
  if (match) {
    const model = match[0];
    const base = /^(?:cudy )?wr3000$/.test(model) ? "Cudy WR3000" : model;
    return base + deviceVariant(deviceText.slice(match.index! + model.length));
  }
  // An unfamiliar label is significant too. Never look up a previously named router in its place.
  return /(?:роутер[а-я]*|маршрутизатор[а-я]*|модель|model)\s*[:—-]?\s+([a-z]{1,16}[- ]?[a-z0-9-]*\d[a-z0-9-]*)/iu.exec(deviceText)?.[1];
}
