import { currentDeviceStatement, deviceVariant } from "./router-model.ts";
import type { SessionState } from "../types.ts";

export function normalizePhrase(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[\u200b-\u200f\ufeff]/g, "")
    .replace(/[‑–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export { readAddress } from "./address-parser.ts";

export function isStreetPlaceholder(text: string): boolean {
  return /^(?:(?:мой\s+)?адрес\s*[:,-]?\s*)?(?:улица|ул\.?)\s*[.!?]?$/u.test(text);
}

export function isCoverageOverview(text: string): boolean {
  const places = /(?:какие|каким|каких)\s+(?:адреса(?:м|х)?|дома(?:м|х)?|улиц(?:ы|ам|ах)|район(?:ы|ам|ах)|города(?:м|х)?)(?![а-я])|список\s+(?:(?:подключенных|доступных)\s+)?(?:адресов|домов|улиц)|(?:адреса|дома|улицы)\s+(?:доступны|подключены)/u;
  const footprint = /где\s+(?:(?:у вас|вы|есть|можно)\s+)*(?:работаете|подключаете|подключиться|покрытие)|(?:какая|где|покажите)\s+(?:у вас\s+)?зона\s+покрытия/u;
  return places.test(text) || footprint.test(text);
}

const PEOPLE_WORDS: Record<string, number> = {
  один: 1,
  одна: 1,
  одиноко: 1,
  двое: 2,
  вдвоем: 2,
  два: 2,
  две: 2,
  трое: 3,
  втроем: 3,
  три: 3,
  четверо: 4,
  вчетвером: 4,
  четыре: 4,
  пятеро: 5,
  пять: 5,
  шестеро: 6,
  шесть: 6,
  семеро: 7,
  семь: 7,
};

function readCount(text: string, awaiting: boolean): number | undefined {
  const numeric = text.match(
    /(?:нас|семья из|живет|живут|пользуются)\s+(?:дома\s+)?(\d{1,2})(?!\d)|(?:^|[,\s])(\d{1,2})\s*(?:чел|пользоват|взросл|люд)/,
  );
  if (numeric) return Number(numeric[1] ?? numeric[2]) || undefined;
  if (awaiting && /^\d{1,2}$/.test(text)) return Number(text) || undefined;
  const words = text.split(/[^а-я]+/).filter(Boolean);
  for (const [i, word] of words.entries()) {
    if (!PEOPLE_WORDS[word]) continue;
    if (
      words.length === 1 ||
      /вдвоем|втроем|вчетвером/.test(word) ||
      /живу|нас|дома|из|мы/.test(words[i - 1] ?? "!") ||
      /человек|пользовател|взросл/.test(words[i + 1] ?? "!")
    )
      return PEOPLE_WORDS[word];
  }
  if (/мы с (?:мужем|женой|супруг|партнер)|я с (?:мужем|женой)/.test(text))
    return 2;
  return undefined;
}

export function readProfile(
  text: string,
  state: SessionState,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const count = readCount(
    text,
    state.stage === "needs" && !state.needs.usersCount,
  );
  if (count) out.usersCount = count;
  const budget = text.match(
    /(?:бюджет(?:ом)?(?: до)?|(?:до|максимум|не дороже))\s*(\d{2,5})\s*(?:₽|руб|р\.|в месяц)/,
  );
  if (budget) out.monthlyBudgetRub = Number(budget[1]);
  const callCount = text.match(
    /(\d{1,2}|два|три|четыре)\s+(?:одновременн[а-я]*\s+)?(?:созвона|созвонов|видеозвонка|видеозвонков)/,
  );
  if (callCount)
    out.simultaneousCallsCount =
      PEOPLE_WORDS[callCount[1]] ?? Number(callCount[1]);
  const topics = {
    simultaneousCalls:
      /созвон|зум|zoom|видеозвон|видеосвяз|конференц|работ[а-я]* (?:иногда |часто )?(?:из дом|удален)|удаленк|трансляц/,
    highResVideo: /4[кk]|кино|фильм|сериал|стрим|видео|телевиз|ютуб|youtube/,
    largeDownloads:
      /скачива|загру[зж]|файл[а-я]* (?:по|весом)|гигабайт|торрент/,
    gaming: /игр[аыуео]|игра|гейм|приставк|консол/,
  };
  for (const [key, expression] of Object.entries(topics)) {
    const match = expression.exec(text);
    if (match) {
      const start = match.index;
      const around = text.slice(
        Math.max(0, start - 12),
        start + match[0].length + 12,
      );
      out[key] =
        !/(?:без|не)\s+[а-яa-z-]*$/.test(
          text.slice(Math.max(0, start - 15), start),
        ) &&
        !/(?:игр[а-я]*|звонк[а-я]*|загруз[а-я]*|созвон[а-я]*)\s+(?:нет|не нужны)/.test(
          around,
        );
    }
  }
  if (
    (/только|исключительно/.test(text) &&
      Object.keys(topics).some((key) => key in out)) ||
    /почт|новост|соцсет|мессендж|форум|браузер/.test(text)
  ) {
    for (const key of Object.keys(topics)) if (!(key in out)) out[key] = false;
  }
  if (
    /хочу акци|интересу[а-я]* акци|хочу скидк|без акци|не хочу акци/.test(text)
  )
    out.wantsPromo = !/без акци|не хочу акци/.test(text);
  const deviceText = currentDeviceStatement(text);
  const match = deviceText.match(
    /(?<![а-яa-z0-9])(?:(?:tp[- ]?link\s+)?archer\s+[acx]{1,3}[- ]?\d{1,4}[a-z0-9]*|(?:tp[- ]?link\s+)?tl[- ]?wr\d{3,4}[a-z0-9]*|(?:cudy\s+)?(?:wr3000[a-z0-9]*|m3000[a-z0-9]*)|(?:tp[- ]?link\s+)?deco\s+m\d{1,2}[a-z0-9]*|c(?:50|54|64)[a-z0-9]*|wr(?:740n|850n)[a-z0-9]*|(?:tp[- ]?link|keenetic|d[- ]?link|xiaomi|asus|кинетик|тп[- ]?линк)(?:\s+[a-z]{1,5}[- ][a-z0-9-]{2,15}|\s+[a-z]{1,6}\d[a-z0-9-]{1,12})?)(?![а-яa-z0-9])/i,
  );
  if (match) {
    const model = match[0];
    const base = /^(?:cudy )?wr3000$/.test(model) ? "Cudy WR3000" : model;
    out.routerModel = base + deviceVariant(deviceText.slice(match.index! + model.length));
  }
  const year = text.match(
    /(?:купил[аи]?|куплен|покупал[аи]?|покупк[аи]|роутер)[а-я, ]{0,14}(20[012]\d)/,
  )?.[1];
  if (year) out.routerPurchaseYear = Number(year);
  const port = text.match(
    /(?:порт[а-я]*|wan|кабел[а-я]*)[\s:а-я-]{0,18}(\d{2,4})\s*(?:мбит|мегабит)/,
  )?.[1];
  if (port) out.routerReportedWanMbps = Number(port);
  if (
    /без роутера|нет (?:своего |пока )?роутер|роутер[а-я]* (?:пока )?нет|нету роутер/.test(
      text,
    )
  )
    out.noRouter = true;
  else if (
    /пропус[тщ]|пропустим|провер[а-я]* позже|пока без проверки/.test(text) &&
    /роутер|провер|^пропус/.test(text)
  )
    out.routerSkipped = true;
  return out;
}

export const ROUTER_QUESTION =
  "Как называется ваш роутер? Можно сфотографировать наклейку, ввести модель или пропустить проверку.";
export function profileQuestion(missing: string[]): string {
  if (missing.includes("address"))
    return "В каком городе, на какой улице и в каком доме нужно подключение?";
  if (missing.includes("usersCount"))
    return "Сколько человек будут пользоваться интернетом одновременно?";
  if (missing.includes("workload"))
    return "Для чего нужен интернет — звонки по работе, фильмы, игры или обычный просмотр сайтов?";
  if (missing.includes("router")) return ROUTER_QUESTION;
  return "Что хотите уточнить о подключении?";
}
