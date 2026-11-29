import { deviceVariant } from "./router-model.ts";
import type { PeriodDays, TariffRecord } from "../types.ts";

const nameToken = /(?<![a-zа-я0-9])(?:[tтmм][\s-]*\d{2,4}(?:\s*(?:pro|про))?|хочу\s+скай\s*н[еэ]т\s+\d{2,4}|промо\s+кантри\s+\d{2,4}|кантри(?:\s+(?:pro|про))?)(?![a-zа-я0-9])/gu;

export function normalizeTariff(value: string): string {
  return value.toLowerCase().replace(/^т/u, "t").replace(/^м/u, "m").replace(/\sпро$/u, " pro")
    .replace(/скай\s*н[еэ]т/u, "скайнет").replace(/[\s-]/gu, "");
}
// Distinguish reading a tariff card from committing to one exact catalogue name.
export function namedTariffs(text: string): string[] {
  return [...new Set([...text.matchAll(nameToken)].filter(match => {
    if (match[0] !== "m3000") return true;
    const prefix = text.slice(0, match.index);
    return /(?:^|\s)тариф[а-я]*\s*$/u.test(prefix);
  }).map(match => {
    const remainder = text.slice(match.index + match[0].length);
    const extra = remainder.match(/^\s+(plus|ultra|max|плюс|ультра|макс(?:имум)?|премиум)(?![a-zа-я])/u)?.[1];
    return normalizeTariff(match[0] + (extra || ""));
  }))];
}

export function selectsTariff(statement: string): boolean {
  if (!statement || /(?:^|[\s,])(?:если|или)(?:\s|$)|не\s+(?:хочу\s+)?(?:бер[уеё]|возьм|выб[еи]|выбира|оформ|подключ|зака[зж])|сравни|разниц/u.test(statement)) return false;
  const directWish = [...statement.matchAll(nameToken)].some(match =>
    /(?:^|[\s,])(?:хочу|хотим)\s+(?:тариф\s+)?[«"]?$/u.test(statement.slice(0, match.index)) &&
    !/не\s+(?:хочу|хотим)\s+(?:тариф\s+)?[«"]?$/u.test(statement.slice(0, match.index)));
  if (directWish) return true;
  return /(?:^|[\s,])(?:беру|бер[её]м|возьму|возьм[её]м|выбира(?:ю|ем)|выберу|выберем|оформляю|оформ(?:и|ите|ляем|йте|ляй(?:те)?|им)|заказываю|заказываем|подключи(?:те)?|останов(?:люсь|имся) на|останавливаюсь на|(?:хочу|давайте) (?:взять|оформить|подключить)|давайте(?: тариф)?)\s/u.test(statement);
}

/** Resolve a correction only when the positive and the discarded options have distinct roles. */
export function replacementTariff(statement: string): string | null {
  if (!statement || /(?:^|\s)(?:если|или|либо)(?:\s|$)|сравн|что будет|можно ли|не (?:меня|замен|перевод|переключ)/u.test(statement)) return null;
  const mentions = [...statement.matchAll(nameToken)];
  const names = namedTariffs(statement);
  if (mentions.length !== 2 || names.length !== 2) return null;
  const [first, second] = mentions;
  const before = statement.slice(0, first.index);
  const between = statement.slice(first.index + first[0].length, second.index);
  const prefer = (part: string) => selectsTariff(part + " тариф") ||
    /(?:^|\s)(?:пере[йх][а-я]*|переключ[а-я]*|перевед[а-я]*|замен[а-я]*|меня[а-я]*)\s/u.test(part);
  if (/вместо\s*(?:тарифа\s*)?$/u.test(between) && prefer(before)) return names[0];
  if (/вместо\s*(?:тарифа\s*)?$/u.test(before) && prefer(between)) return names[1];
  if (/(?:не|отказыва[а-я]* от|откажусь от)\s+(?:тарифа?\s+)?$/u.test(before) &&
      /^(?:\s*[,;-]?\s*а\s+(?:тариф\s+)?|.*(?:выбираю|бер[уеё]м?|возьм[а-я]*|оформите)\s+(?:тариф\s+)?)$/u.test(between))
    return names[1];
  if (prefer(before) && /^\s*(?:[,;-]\s*)?(?:лучше\s+)?на\s+(?:тариф\s+)?$/u.test(between))
    return names[1];
  return null;
}

/** An amount tied to a plan, distinct from a router price, a budget and a billing period. */
export function quotedTariffPrice(statement: string): number | null {
  const amount = /^\s*(?:за|по цене|стоимостью)\s+(\d{1,3}(?:[ \u00a0]\d{3})+|\d{1,7})(?![\d.,])\s*(?!\s*(?:дн|ден|сут|месяц|год|мбит|гбит|мегабит|гигабит))/u;
  const references = [...statement.matchAll(nameToken), ...statement.matchAll(/(?:вариант|тариф|план)(?:ом|а|у)?(?![а-я])/gu)];
  for (const reference of references) {
    const cost = amount.exec(statement.slice(reference.index + reference[0].length));
    if (cost) return Number(cost[1].replace(/\s/gu, ""));
  }
  return null;
}

type Mention<T> = { value: T; start: number; end: number };

function periodMentions(text: string): Mention<PeriodDays>[] {
  // "Т-400", currency amounts and the age of a router are not billing periods.
  const tokens =
    /(?<![а-яa-z0-9])(?:(30|90|180|365)\s*(?:дн[а-я.]*|ден[а-я]*|сут[а-я]*)|(?:по|на|за)\s+(30|90|180|365)(?![\dа-я]|[\s-]*(?:₽|руб|мбит))|(1|3|6|12|один|три|шесть|двенадцать)\s+месяц[а-я]*|(?:раз в |еже)?квартал[а-я]*|пол(?:года|угод[а-я]*)|(?:еже)?год(?:овой|овая|овых|овую)?(?![а-я])|(?:еже)?месячн[а-я]*|месяц(?![а-я]))/gu;
  const months: Record<string, PeriodDays> = { "1": 30, один: 30, "3": 90, три: 90, "6": 180, шесть: 180, "12": 365, двенадцать: 365 };
  return [...text.matchAll(tokens)].map(m => {
    let value: PeriodDays = 30;
    if (m[1] || m[2]) value = Number(m[1] || m[2]) as PeriodDays;
    else if (m[3]) value = months[m[3]];
    else if (m[0].includes("квартал")) value = 90;
    else if (m[0].startsWith("пол")) value = 180;
    else if (m[0].includes("год")) value = 365;
    return { value, start: m.index + (m[2] ? m[0].lastIndexOf(m[2]) : 0), end: m.index + m[0].length };
  });
}

export function asksForUnlistedPeriod(text: string): boolean {
  if (!/сколько|тариф|оплат|предоплат|плат[иеяж]|цен[ау]|стоимост|оформ|подключ/u.test(text)) return false;
  for (const match of text.matchAll(/(?:на|за|сразу за|раз в|оплатить)\s+(\d{1,3}|два|четыре|пять|семь|восемь|девять|десять|одиннадцать)\s*(месяц|дн|сут|недел|год[а-я]*)/gu)) {
    const amount = Number(match[1]);
    if (match[2] === "месяц" && ![1, 3, 6, 12].includes(amount)) return true;
    if ((match[2] === "дн" || match[2] === "сут") && ![30, 90, 180, 365].includes(amount)) return true;
    if (match[2].startsWith("год") && amount !== 1 || match[2] === "недел") return true;
  }
  return false;
}

export function billingIntent(text: string) {
  const all = periodMentions(text);
  const declines = (mention: Mention<PeriodDays>) => {
    const left = text.slice(0, mention.start).split(/[.!?;,]|\s+(?:а|но)\s+/u).at(-1) ?? "";
    const right = text.slice(mention.end).split(/[.!?;,]|\s+(?:а|но)\s+/u)[0];
    return /(?:не (?:могу|буду|хочу|готов[аы]?|потяну)|не получается|нет возможности|не по карману)\s*(?:(?:сразу|оплатить|платить|брать|вносить|за|на|вперед)\s*)*$/u.test(left) ||
      /^(?:\s+(?:предоплат[а-я]*|оплат[а-я]*|плат[её]ж[а-я]*|пока|для меня|сразу|сейчас|мне|нам|впер[её]д)){0,5}\s+(?:недоступ|не (?:подход|потян|могу|смог|готов|хочу|рассматрива|по карману)|дороговат)/u.test(right);
  };
  const rejected = all.filter(declines).map(mention => mention.value);
  const mentions = all.filter(mention => !declines(mention));
  const periods = [...new Set(mentions.map((m) => m.value))];
  const compare =
    periods.length === 2 &&
    /сэконом|сравн|сравнени|разниц|выгодн|экономи|переплач|дороже|дешевле/.test(
      text,
    );
  const hypothetical =
    /\?|если (?:бы|я (?:бы|возьму)|взять|вдруг)|что (?:будет|если)|сколько|хочу (?:узнать|сравнить)|пока (?:оставь|сохраняем)|не (?:надо |нужно |хочу )?(?:меня|поменя|замен|оформля|перевод)/.test(
      text,
    );
  const change =
    !compare &&
    !hypothetical &&
    /(?:меня[еюй]|меняем|поменя|измен[ия]|замен[ия]|перевед|оформляйте|оформите|(?:можно|готов[аы]?) оформ(?:лять|ить|иться)|переходим|перейду|беру|выбираю|возьму|оплачу|хочу (?:оплатить|оформить)|вместо|не .{0,18},? а )/.test(
      text,
    );
  let target: PeriodDays | undefined;
  if (change && periods.length === 1) target = periods[0];
  if (change && periods.length === 2) {
    const marker = text.indexOf("вместо");
    if (marker >= 0) {
      // In "90 вместо 30" the rejected period follows "вместо"; in
      // "вместо 30 оформите на 90" the replacement follows both.
      const rejected = mentions.find((m) => m.start > marker);
      if (rejected) target = periods.find((p) => p !== rejected.value);
    } else {
      const first = mentions[0],
        last = mentions.at(-1)!;
      if (
        /(?:^|[\s,])(?:на|а|беру|выбираю|оставляем|теперь)\s*(?:только\s+)?$/.test(
          text.slice(first.end, last.start),
        )
      )
        target = last.value;
    }
  }
  const bare =
    /^(?:на |за )?(?:30|90|180|365)\s*(?:дн[а-я.]*|ден[а-я]*|сут[а-я]*)\s*[.!]?$/.test(
      text,
    );
  if (bare && periods.length === 1) target = periods[0];
  return { periods, compare, target, hypothetical, rejected };
}

export function comparePrepayment(
  tariff: TariffRecord,
  periods: PeriodDays[],
): string | null {
  if (periods.length !== 2) return null;
  const [short, long] = [...periods].sort((a, b) => a - b);
  const small =
    tariff.payments_rub[
      ("days_" + short) as keyof TariffRecord["payments_rub"]
    ];
  const large =
    tariff.payments_rub[("days_" + long) as keyof TariffRecord["payments_rub"]];
  if (small == null || large == null)
    return "В каталоге нет подтверждённых платежей за оба срока. Точную экономию посчитать не могу.";
  const complete = Math.floor(long / short);
  const unit = "«" + tariff.name + "»: ";
  const split =
    complete +
    " × " +
    small +
    " ₽ = " +
    complete * small +
    " ₽ за " +
    complete * short +
    " дней.";
  if (long % short !== 0)
    return (
      unit +
      large +
      " ₽ за " +
      long +
      " дней. При короткой оплате " +
      split +
      " Периоды разной длительности."
    );
  const diff = complete * small - large;
  const delta =
    diff > 0
      ? "Экономия за тот же срок — " + diff + " ₽."
      : diff < 0
        ? "Доплата за тот же срок — " + -diff + " ₽."
        : "Общая стоимость одинакова.";
  return (
    unit +
    "одним платежом за " +
    long +
    " дней — " +
    large +
    " ₽. При короткой оплате " +
    split +
    " " +
    delta
  );
}

export function deviceMentions(text: string): Mention<string>[] {
  const pattern =
    /(?<![а-яa-z0-9])(?:(?:archer\s+)?[acx]{1,3}[- ]?\d{1,4}[a-z0-9-]*|(?:tl[- ]?)?wr[- ]?\d{3,4}[a-z0-9-]*|(?:deco\s+)?m\d{1,4}[a-z0-9-]*)(?![а-яa-z0-9])/gu;
  return [...text.matchAll(pattern)].map((m) => ({
    value: m[0] + deviceVariant(text.slice(m.index + m[0].length), true),
    start: m.index,
    end: m.index + m[0].length,
  }));
}

/** Only an affirmative purchase clause can add paid hardware to a tariff selection. */
export function requestedHardware(text: string): { router?: string; terminal?: "buy" | "rent" } {
  const result: { router?: string; terminal?: "buy" | "rent" } = {};
  const clauses = text.split(/[,.!?;]|\s+(?:но|зато)\s+|\s+и\s+(?=(?:не |добав|куп|возьм|беру|аренд|у меня|свой))/u);
  for (const clause of clauses) {
    if (/(?:^|\s)(?:не|без|если|ли|сколько|как|можно|возможно|наверное|вместо)(?=\s|$)|передума|необязател/u.test(clause)) continue;
    const buy = /(?:^|\s)(?:беру|возьму|покуп[а-я]+|куплю|купить|добав[а-я]+)(?:\s|$)/u.test(clause);
    const rent = /(?:беру|возьму|давайте|оформ[а-я]+|хочу).{0,30}в аренду|арендую/u.test(clause);
    if (/\bont\b|(?<![а-я])онт(?![а-я])|терминал/u.test(clause)) {
      if (rent) result.terminal = "rent";
      else if (/покуп[а-я]*|куплю|купить|в собственность|в покупку/u.test(clause)) result.terminal = "buy";
    }
    if (!buy || /у меня|уже есть|мо[йеия]|сво[йеия]|собственный/u.test(clause)) continue;
    const mentions = deviceMentions(clause);
    if (mentions.length === 1) result.router = mentions[0].value;
  }
  return result;
}

export function uncertainDevice(text: string): boolean {
  const models = new Set(
    deviceMentions(text).map((m) =>
      m.value.replace(/(?:archer|deco)\s+|tl[- ]?|[- ]/g, ""),
    ),
  );
  const doubt = /то ли|не (?:знаю|помню|уверен)|какой мой|может быть/.test(
    text,
  );
  return (
    models.size > 1 &&
    (doubt ||
      (/или|либо/.test(text) && /у меня|мой|на чеке|на наклейке/.test(text)))
  );
}

/** Return undefined for ordinary product enquiries; null means a requested change needs clarification. */
export function replacementModel(
  text: string,
  pending: boolean,
): string | null | false | undefined {
  const mentions = deviceMentions(text);
  const command =
    /вместо|(?:замен[ия]|меняйте|поменя|смен[иья]).{0,70}(?:роутер|модел|комплект|покупк|устройств|cudy|archer|deco|wr\d|m\d)|(?:убери|удали|уберите|удалите).{0,90}(?:и\s+)?(?:добав|куп|бер[уе]|возьм)/.test(
      text,
    );
  if (!command && !(pending && mentions.length > 0)) return undefined;
  if (!mentions.length && !/роутер|модел|комплект|покупк|устройств/.test(text))
    return undefined;
  if (
    /\?|если |можно ли|что лучше|сколько|чем отлича|не (?:надо |нужно |хочу )?(?:меня|поменя|замен|смен|куп|покуп|бери|берите)/.test(
      text,
    )
  )
    return false;
  if (uncertainDevice(text)) return null;
  if (mentions.length === 1) {
    const only = mentions[0];
    // Only the old model is named: replacing it with an unspecified model must not order it again.
    if (
      /вместо\s*(?:старого\s+)?(?:роутера\s+)?(?:cudy\s*)?$/.test(
        text.slice(0, only.start),
      ) ||
      (/^\s+(?:на|друг[а-я]*|вместо)\s+/.test(text.slice(only.end)) &&
        !/вместо (?:него|старого|прежнего)/.test(text.slice(only.end)))
    )
      return null;
    return only.value;
  }
  if (mentions.length !== 2) return null;
  const [first, second] = mentions;
  const instead = text.indexOf("вместо");
  if (instead >= 0) {
    if (/^вместо\s+(?:него|этого|старого|прежнего)/.test(text.slice(instead)))
      return second.value;
    return instead < first.start ? second.value : first.value;
  }
  return /(?:(?:^|[\s,])на |добав|бер[уе]|возьм|куп|хочу)/.test(
    text.slice(first.end, second.start),
  )
    ? second.value
    : null;
}
