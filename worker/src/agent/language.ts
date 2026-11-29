import { installedDeviceEvidence, readRouterModel } from "./router-model.ts";
import { readReportedPorts } from "./router-ports.ts";
import { interpretUtterance, type Utterance } from "./utterance.ts";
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

/** A hardware purchase, installation fee or total yearly payment is not a monthly internet budget. */
export function readTariffBudget(text: string): number | null | undefined {
  for (const clause of text.split(/[;!?]|,\s*(?:а |но |зато )|,\s*(?=(?:мой |наш |общий )?(?:бюджет|лимит|кошелек)(?:\s|:))|\.\s+/u)) {
    if (/роутер|маршрутизатор|оборудован|терминал|монтаж|за подключение|за (?:год|квартал|полгода|\d+ дн)/u.test(clause) &&
        !/(?:тариф|интернет)[^,;]{0,28}(?:бюджет|не дороже|до \d)|(?:бюджет|рубл[а-я]*|₽).{0,12}(?:на тариф|за интернет|на интернет)/u.test(clause)) continue;
    if (/(?:сними[а-я]*|убери[а-я]*|снимаю) (?:ограничение по |лимит )?бюджет|без ограничени[яй] (?:по |в )?бюджет|бюджет (?:больше )?не ограничен/u.test(clause)) return null;
    const amount = clause.match(/(?:(?:бюджет(?:ом)?|кошелек|лимит|потолок)(?:\s+(?:на интернет|на тариф|в месяц|до|максимум)){0,2}|до|максимум|не дороже|не больше|не более|готов[аы]? платить)\s*[:—-]?\s*(\d{1,3}(?: \d{3})+|\d{1,6})\s*(?:₽|руб|р\.|в месяц|\/мес)/u);
    if (amount) return Number(amount[1].replace(/ /g, ""));
  }
  return undefined;
}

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
  восемь: 8,
  девять: 9,
  десять: 10,
};

function readCount(text: string, awaiting: boolean): number | undefined {
  // Composition adds residents only when both groups are explicitly people.
  const family = /(\d|два|двое|три|трое|один|одна)\s+взросл[а-я]*\s+(?:и|плюс)\s+(\d|два|двое|три|трое|один|одна)\s+(?:реб[её]н|реб[яе]т|дет)/u.exec(text);
  if (family) return (PEOPLE_WORDS[family[1]] ?? Number(family[1])) + (PEOPLE_WORDS[family[2]] ?? Number(family[2]));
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
  utterance: string | Utterance,
  state: SessionState,
  currentYear = new Date().getUTCFullYear(),
): Record<string, unknown> {
  const { statements: text } = typeof utterance === "string" ? interpretUtterance(normalizePhrase(utterance)) : utterance;
  const out: Record<string, unknown> = {};
  const count = readCount(
    text,
    state.stage === "needs" && !state.needs.usersCount,
  );
  if (count) out.usersCount = count;
  const budget = readTariffBudget(text);
  if (budget !== undefined) out.monthlyBudgetRub = budget;
  Object.assign(out, readWorkload(text, state));
  if (
    /хочу акци|интересу[а-я]* акци|хочу скидк|без акци|не хочу акци/.test(text)
  )
    out.wantsPromo = !/без акци|не хочу акци/.test(text);
  const deviceStatement = installedDeviceEvidence(text);
  const model = readRouterModel(deviceStatement);
  if (model) out.routerModel = model;
  const deviceContext = /роутер|маршрутизатор|коробочк|аппарат|купил|куплен|покупали|покупал/u.test(text) || state.stage === "router" || state.awaitingRouterAge;
  if (deviceContext) {
    const year = /(?:купил[аи]?|куплен|покупал[аи]?|покупк[аи]|роутер)[а-я, ]{0,18}(20\d\d)/u.exec(text)?.[1] ??
      (state.awaitingRouterAge ? /^(?:кажется,? |примерно |в )*(20\d\d)(?:[- ]м| году)?[.!]?$/u.exec(text)?.[1] : undefined);
    const age = /(?:ему|роутеру|маршрутизатору|около|примерно)\s+(\d{1,2}|три|четыре|пять|шесть|семь|десять)\s+(?:год|лет)|(?:купил[аи]?|куплен|покупал[аи]?)[а-я, ]{0,18}?(\d{1,2}|три|четыре|пять|шесть|семь|десять)\s+(?:год[а-я]*|лет) назад/u.exec(text);
    const shortAge = state.awaitingRouterAge
      ? /^(?:ему |около |примерно |лет )*(\d{1,2}|три|четыре|пять|шесть|семь|десять)(?: лет| года?| назад|, наверное)*[.!]?$/u.exec(text)?.[1] : undefined;
    const ageWord = age?.[1] ?? age?.[2] ?? shortAge;
    const ageYears = ageWord === "десять" ? 10 : ageWord ? PEOPLE_WORDS[ageWord] ?? Number(ageWord) : null;
    const estimate = year ? Number(year) : ageYears !== null ? currentYear - ageYears : null;
    if (estimate !== null && estimate >= 1995 && estimate <= currentYear) out.routerPurchaseYear = estimate;
  }
  Object.assign(out, readReportedPorts(deviceStatement, Boolean(model || state.clientRouter?.model) || state.stage === "router"));
  if (
    /без роутера|нет (?:своего |пока )?роутер|роутер[а-я]* (?:пока )?нет|нету роутер/.test(text)
  )
    out.noRouter = true;
  else if (
    /пропус[тщ]|пропустим|провер[а-я]* позже|пока без проверки/.test(text) &&
    /роутер|провер|^пропус/.test(text)
  )
    out.routerSkipped = true;
  return out;
}

// An explicit destination identifies the direction even in shorthand like «архивы в облако».
export const fileUpload = /выгру[зж]|(?:отправ|пересыла|переда|зали(?:в|ть)|сохраня|копиру|загру[зж])[^.!?,;]{0,45}(?:в облако|на (?:сервер|диск|хостинг)|заказчику|коллеге)|(?:в облако|на сервер)[^.!?,;]{0,30}(?:отправ|пересыла|выгру[зж]|загру[зж]|копиру)|(?:архив[а-я]*|файл[а-я]*|копи[июя]|фото|видео)\s+в облако|(?:отправ|пересыла)[а-я]*\s+(?:(?:тяжел|больш|крупн|рабоч)[а-я]*\s+)?(?:архив|файл)/u;

export function readWorkload(text: string, state: SessionState): Partial<SessionState["needs"]> {
  const out: Partial<SessionState["needs"]> = {};
  const callCount = text.match(
    /(\d{1,2}|два|три|четыре|пять|шесть|семь|восемь|девять|десять)\s+(?:одновременн[а-я]*\s+)?(?:созвона|созвонов|видеозвонка|видеозвонков)/,
  );
  if (callCount)
    out.simultaneousCallsCount =
      PEOPLE_WORDS[callCount[1]] ?? Number(callCount[1]);
  const topics = {
    simultaneousCalls:
      /созвон|созванива|зум|zoom|(?:видео|аудио|интернет-?)звон|видеосвяз|звон(?:ки|ю|им|ить) (?:в мессенджер|через интернет|по (?:видео|интернет|скайп)|родител|родн|маме)|(?:обычн|прост)[а-я]* звонк|конференц|работ[а-я]* (?:иногда |часто )?(?:из дом|дома|на дому|(?:на )?удален)|удаленк|трансляц/,
    highResVideo: /4[кk]|кино|фильм|сериал|стрим|видео(?!звон|связ|конфер|монтаж|редактор|материал|камер|наблюден|домофон)|телевиз|ютуб|youtube|netflix|нетфликс/,
    largeDownloads:
      /скач(?:ив|ать|аю|аем)|кача|загру[зж]|файл[а-я]* (?:по|весом)|гигабайт|торрент|(?:архив|файл|исходник)[^.!?]{0,30}\d\s*(?:гб|gb|тб|tb)/,
    gaming: /игр(?:[аыуео]|(?![а-я]))|гейм|приставк|консол/,
    fileUploads: fileUpload,
    lightBrowsing: /почт[ауыеой](?![а-я]*\s+[^\s,;]*@)|новост|соцсет|мессендж|переписк|прогноз погод|форум|браузер|читать сайт|чита[юет]+ (?:в интернете|статьи)|заказыват[а-я]* (?:товары|продукты)/u,
  };
  // A correction in a later clause supersedes the old preference. A negative
  // in a different clause must never suppress an activity the household does use.
  for (const clause of text.split(/,(?!\d)|\.(?!\d)|[!?;]|\s+(?:но|зато|хотя|теперь)\s+|\s+и\s+(?=(?:не |смотр|скач|кача|игра[юе]|загру[зж]|отправ|выгру[зж]|созван))/u)) {
    for (const key of Object.keys(topics) as (keyof typeof topics)[]) {
      const expression = topics[key];
      const match = expression.exec(clause);
      if (!match) continue;
      const before = clause.slice(0, match.index);
      const after = clause.slice(match.index + match[0].length);
      // A game or a film mentioned as the file being downloaded describes one activity.
      if ((key === "gaming" || key === "highResVideo") && (topics.largeDownloads.test(before) || fileUpload.test(clause))) continue;
      if (key === "largeDownloads" && fileUpload.test(clause)) continue;
      const deniedBefore = /(?:^|\s)(?:без|никаких|ни|нет|перестал[аи]?|не(?:\s+(?:смотр[июяа][а-я]*|обожаю|люб[а-я]*|интересу[а-я]*|нуж[а-я]*|бывает|буд[а-я]*|планиру[а-я]*|использу[а-я]*))?)\s*(?:(?:больш[а-я]*|крупн[а-я]*|тяжел[а-я]*|онлайн)\s+)?$/u.test(before) ||
        /^\s*(?:без|никаких|ни)\s/u.test(clause);
      const deniedAfter = /^[а-яa-z]*\s+(?:(?:больш[а-я]*|крупн[а-я]*|тяжел[а-я]*|файл[а-я]*|игр[а-я]*|пока|больше|у нас|вообще|почти|мне|много|тоже)\s+)*(?:нет|никогда не|не\s+(?:нуж|интересу|планир|смотр|скачи|кача|игра|быва|использ|буд|отправ|выгру|чита))/u.test(after);
      if (key === "largeDownloads") {
        // A chat attachment, the occasional spreadsheet and a 90 GB game are different workloads.
        const modest = /(?:ничего|ничто) (?:тяжел|больш|крупн)|(?:без|никаких|нет) (?:больш|тяжел|крупн)|(?:небольш|маленьк|почти не|пару фото|табличк|текстов[а-я]* файл)/u.test(clause);
        const rare = /редк[оаи]|изредка|иногда|нечасто|раз в (?:месяц|квартал|год)|пару раз/u.test(clause);
        const bulk = /больш|много|крупн|тяжел|игр|кино|фильм|сериал|торрент|гигабайт|\d\s*(?:гб|gb|тб|tb)|рабочи[ех] архив/u.test(clause);
        const download = !deniedBefore && !deniedAfter && !modest;
        out[key] = download && !rare && (bulk || /часто|постоян|каждый день/u.test(clause) && !/документ/u.test(clause));
        out.occasionalLargeDownloads = download && bulk && rare;
      } else if (key === "fileUploads") {
        out[key] = !deniedBefore && !deniedAfter && !/не (?:отправ|пересыла|переда|выгру[зж]|загру[зж]|копиру|залива)/u.test(clause);
      } else {
        out[key] = !deniedBefore && !deniedAfter;
      }
    }
  }
  const exclusive = /(?<!не )только|исключительно/u.test(text);
  if (out.lightBrowsing || exclusive && Object.keys(out).length) {
    for (const key of Object.keys(topics) as (keyof typeof topics)[]) {
      if (!(key in out) && (exclusive || state.needs[key] == null)) out[key] = false;
    }
  }
  if (exclusive && out.largeDownloads === false && out.occasionalLargeDownloads == null)
    out.occasionalLargeDownloads = false;
  if (out.simultaneousCalls === false && (out.simultaneousCallsCount || state.needs.simultaneousCallsCount))
    out.simultaneousCallsCount = 0;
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
