/** Keep unmatched hardware variants out of catalogue lookups, including in shopping requests. */
const suffixPattern = /^(?:\s*(?:[+/_]\s*[a-z0-9-]*|-[a-z0-9][a-z0-9-]*|\(([^)]{1,28})\))|\s+([a-z0-9][a-z0-9_-]*|плюс|ультра|про|макс|лайт)(?![а-яa-z0-9-]))/i;
const technicalField = /^(?:wi-?fi|wan|lan|ethernet|mesh|ssid|mac|sn|pin|password|model|hw|rev(?:ision)?|ver(?:sion)?|v\d+(?:\.\d+)?|(?:ac|ax|be)\d{3,5})$/i;

export function deviceVariant(textAfterModel: string, forOrder = false): string {
  const pack = /^\s*\(?\s*(\d{1,3})[- ]pack\b/i.exec(textAfterModel);
  if (pack) return " (" + pack[1] + "-Pack)";
  // A catalogue sale covers a specific SKU. A request for an exact revision must be verified.
  if (forOrder && /^\s*[, (]*\s*(?:v(?:er(?:sion)?)?|rev(?:ision)?|h\/?w|верс(?:ия|ии)|ревиз(?:ия|ии))\.?\s*[:=]?\s*\d/i.test(textAfterModel))
    return " (конкретная ревизия)";
  const match = textAfterModel.match(suffixPattern);
  if (!match) return "";
  const token = (match[1] ?? match[2] ?? match[0]).trim();
  if (technicalField.test(token)) return "";
  // A port rating, human word count or tariff price following a model is not part of its SKU.
  if (/^\d+$/.test(token) && /^\s*(?:₽|руб|мбит|гбит|mbps|gbps|ггц|ghz|порт)/i.test(textAfterModel.slice(match[0].length))) return "";
  return " (неподтверждённая модификация)";
}

/** The part describing an actual device before a hypothetical replacement or a catalogue question. */
export function currentDeviceStatement(text: string): string {
  const question = /(?:^|[\s,;.!?])(?:если (?:бы |потом |в будущем )?(?:у меня(?: окажется| будет)?|у нас(?: окажется| будет)?|купить|взять|поставить|заменить|заказать|я куплю|мы купим)|сколько (?:будет )?сто[ия]|(?:можно|стоит|выгодно) ли (?:мне |нам )?(?:купить|взять|поменять|заказать)|сравни(?:ть|те)?\s|чем (?:лучше|отличается)|присматриваюсь к|думаю (?:купить|взять))/.exec(text);
  return question ? text.slice(0, question.index) : text;
}

/** Full model and revision suffix, never guessed from a brand or photograph alone. */
export function readRouterModel(deviceText: string): string | undefined {
  const match = deviceText.match(
    /(?<![а-яa-z0-9])(?:(?:tp[- ]?link\s+)?archer\s+[acx]{1,3}[- ]?\d{1,4}[a-z0-9]*|(?:tp[- ]?link\s+)?tl[- ]?wr\d{3,4}[a-z0-9]*|(?:cudy\s+)?(?:wr3000[a-z0-9]*|m3000[a-z0-9]*)|(?:tp[- ]?link\s+)?deco\s+m\d{1,2}[a-z0-9]*|c(?:50|54|64)[a-z0-9]*|wr(?:740n|850n)[a-z0-9]*|(?:tp[- ]?link|keenetic|d[- ]?link|xiaomi|asus|кинетик|тп[- ]?линк)(?:\s+[a-z]{1,5}[- ][a-z0-9-]{2,15}|\s+[a-z]{1,6}\d[a-z0-9-]{1,12})?)(?![а-яa-z0-9])/i,
  );
  if (match) {
    const model = match[0];
    const base = /^(?:cudy )?wr3000$/.test(model) ? "Cudy WR3000" : model;
    return base + deviceVariant(deviceText.slice(match.index! + model.length));
  }
  return undefined;
}
