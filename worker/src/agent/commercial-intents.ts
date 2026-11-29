import { deviceVariant } from "./router-model.ts";
import type { PeriodDays, TariffRecord } from "../types.ts";

type Mention<T> = { value: T; start: number; end: number };

function periodMentions(text: string): Mention<PeriodDays>[] {
  // "Т-400", currency amounts and the age of a router are not billing periods.
  const tokens =
    /(?<![а-яa-z0-9])(?:(30|90|180|365)\s*(?:дн[а-я.]*|ден[а-я]*|сут[а-я]*)|(?:по|на|за)\s+(30|90|180|365)(?![\dа-я]|[\s-]*(?:₽|руб|мбит))|полгод[а-я]*|квартал[а-я]*|месяц(?![а-я])|год(?![а-я]))/gu;
  return [...text.matchAll(tokens)].map((m) => ({
    value: (m[1] || m[2]
      ? Number(m[1] || m[2])
      : m[0].startsWith("полгод")
        ? 180
        : m[0].startsWith("квартал")
          ? 90
          : m[0] === "год"
            ? 365
            : 30) as PeriodDays,
    start: m.index + (m[2] ? m[0].lastIndexOf(m[2]) : 0),
    end: m.index + m[0].length,
  }));
}

export function billingIntent(text: string) {
  const mentions = periodMentions(text);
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
    /(?:меня[еюй]|меняем|поменя|измен[ия]|замен[ия]|перевед|оформляйте|оформите|переходим|перейду|беру|выбираю|возьму|оплачу|хочу (?:оплатить|оформить)|вместо|не .{0,18},? а )/.test(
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
  return { periods, compare, target, hypothetical };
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
