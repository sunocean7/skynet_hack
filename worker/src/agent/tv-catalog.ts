import { billingIntent } from "./commercial-intents.ts";
import { catalogFacts } from "../rag/catalog-facts.ts";
import type { CatalogDiscussion, ChatSourceRef, Env } from "../types.ts";

interface TvEntry {
  id: string;
  name: string;
  details: Record<string, unknown>;
  source: ChatSourceRef;
}

async function loadTvServices(env: Env): Promise<TvEntry[]> {
  const rows = await catalogFacts(env, "service_id", "tv-", true);
  return rows.map(({ data: details, source }) => ({
    id: String(details.service_id), name: String(details["Название"] ?? details["Дополнительный пакет ТВ"]), details, source,
  }));
}

function serviceLine(service: TvEntry, periods: number[], channelCount: boolean, territory?: "city" | "region"): string {
  const d = service.details;
  if (d["Дополнительный пакет ТВ"]) {
    const price = "«" + service.name + "» — " + d["₽/мес."] + " ₽/мес.";
    if (!channelCount) return price;
    const city = d["Каналов в городской витрине"];
    const regional = d["Каналов в витрине частного сектора и Выборгского района"];
    if (territory === "city") return price + " В городской витрине число каналов — " + (city ?? "не указано") + ".";
    if (territory === "region") return price + " В витрине частного сектора и Выборгского района число каналов — " + (regional ?? "не указано") + ".";
    return price + " Число каналов в городе — " + (city ?? "не указано") +
      ", в частном секторе и Выборгском районе Ленобласти — " + (regional ?? "не указано") + ".";
  }
  const payment = periods.map(period => {
    const price = d[period + " дней, ₽"];
    return typeof price === "number" ? price + " ₽ за " + period + " дней" : "платёж за " + period + " дней не опубликован";
  }).join(", ");
  const composition = String(d["Состав"]).split(" Для 365 дней")[0];
  return "«" + service.name + "» — " + payment + ". " + composition;
}

export async function planTvAnswer(env: Env, ids: string[], text: string) {
  const asksIvi = /иви|ivi/u.test(text), asksChannels = /канал/u.test(text);
  const asksTv = !asksIvi || /(?<![а-я])тв(?![а-я])|телевиде|канал/u.test(text);
  const discussion: CatalogDiscussion = { kind: "tariffs",
    features: [...(asksTv ? ["tv" as const] : []), ...(asksIvi ? ["ivi" as const] : [])], shownIds: ids,
    ...(!ids.length ? { awaitingTvTariffName: true } : {}) };
  if (!ids.length) return { reply: "Как называется ваш интернет-тариф? По его названию проверю, указаны ли в составе ТВ и Иви.", sources: [], discussion };
  const rows = (await Promise.all(ids.map(id => catalogFacts(env, "tariff_id", id)))).flat();
  if (!rows.length) return { reply: "Для этого интернет-тарифа подтверждённого описания ТВ и Иви в каталоге нет.", sources: [], discussion };
  const lines = rows.map(({data}) => {
    const parts = ["Интернет-тариф «" + data["Название"] + "»."];
    if (asksTv) parts.push(data["ТВ"] === true ? "Телевидение включено." : "Включение ТВ не подтверждено.");
    if (asksIvi) parts.push(data["Иви"] === true ? "Подписка Иви включена." : "Включение Иви на тарифе «" + data["Название"] + "» не подтверждено.");
    if (asksChannels) {
      const count = String(data["Уточнения"] ?? "").match(/\d+ канал[а-я]*(?:, в том числе \d+ HD)?/iu);
      parts.push(count ? "В описании — " + count[0] + "." : "Число и список каналов для этого тарифа не опубликованы в справочнике.");
    }
    return parts.join(" ");
  });
  return { reply: lines.join("\n"), sources: rows.map(row => row.source), discussion };
}

/** TV subscriptions use a different RAG table from internet tariffs with bundled TV. */
export async function tvCatalogAnswer(env: Env, text: string, options: {
  scopedIds?: string[];
  list: boolean;
  wantsIvi: boolean;
  ambiguousBundle?: boolean;
  bundleExamples?: string[];
  previouslyAsked?: boolean;
  territory?: "city" | "region";
}) {
  const catalog = await loadTvServices(env);
  const comparing = /сравни|разниц|отлич|между|что (?:лучше|дешевле)|(?:или|против)\s/u.test(text);
  const hdIncludesMedia = /хочу\s*тв\s*(?:hd|ашди)[^?]{0,65}(?:включ|есть|входит|состав|с пакетом|в нем)[^?]{0,25}медиа/u.test(text) ||
    /медиа.{0,36}(?:в составе|входит в|внутри).{0,16}хочу\s*тв\s*hd/u.test(text);
  const named = catalog.filter(service => {
    const name = service.name.toLowerCase();
    // «ТВ и кино» is the name of a service category, not an explicit order for the «Кино» pack.
    if (service.id === "tv-cinema") return /пакет[а-я]*\s+[«"]?кино|[«"]кино[»"]/u.test(text);
    if (service.id === "tv-media") return /(?<![а-яa-z])медиа(?![а-яa-z])/u.test(text) && (!hdIncludesMedia || comparing);
    if (service.id === "tv-kids") return /детск[а-я]+|для детей|ребенк[ау]/u.test(text);
    if (service.id === "tv-base") return /базов[а-я]+/u.test(text);
    return text.includes(name) || (service.id === "tv-hd" && /хочу\s*тв\s*(?:hd|ашди)/u.test(text));
  });
  const additional = /дополнительн[а-я ]*пакет|детск[а-я]* (?:канал|пакет)|(?:список|все|какие) пакет/u.test(text);
  let choices = named.length ? named : options.scopedIds ?
    options.scopedIds.flatMap(id => catalog.filter(s => s.id === id)) :
    catalog.filter(s => additional || Boolean(s.details["Состав"]));
  const withoutIvi = /без (?:иви|ivi)|(?:иви|ivi).{0,8}не (?:нуж|интерес)/u.test(text) || options.wantsIvi && /без (?:него|нее)/u.test(text);
  if (!named.length && (withoutIvi || !options.scopedIds || /в каком|у кого|котор[а-я]* из|где (?:есть|будет|включ)/u.test(text))) {
    if (withoutIvi) choices = catalog.filter(s => /без иви/iu.test(String(s.details["Состав"])));
    else if (options.wantsIvi || /(?:с |включ[а-я ]+)(?:иви|ivi)/u.test(text)) choices = choices.filter(s => {
      const description = String(s.details["Состав"]);
      return /иви/iu.test(description) && !/без иви/iu.test(description);
    });
  }
  const setup = /как (?:по)?смотрет|как настроить|как смотреть|как установить/u.test(text);
  const wantsChannelNames = /(?:каки[ех]|какой) (?:именно )?(?:телеканал|канал)|названия каналов|список каналов|матч\s*тв|первый канал|(?:есть|входит|показыва[а-я]*).{0,14}(?:телеканал|канал) [а-яa-z]/u.test(text);
  const wantsComposition = /сколько.{0,12}канал|что входит|состав|что включ|без иви|и[вv]и (?:есть|входит)/u.test(text);
  if (!choices.length) return {
    reply: "С такими условиями не нашёл подтверждённого ТВ-пакета. Могу перечислить пакеты из каталога.",
    sources: [], discussion: { kind: "tv", features: options.wantsIvi ? ["tv", "ivi"] : ["tv"], shownIds: [] } as CatalogDiscussion,
  };
  const requestedPeriods = billingIntent(text).periods;
  const periods = requestedPeriods.length ? requestedPeriods : [30];
  const title = choices.some(s => s.details["Территория витрины"] === "Санкт-Петербург") ? "В петербургском каталоге ТВ" : "Дополнительные пакеты ТВ";
  const separateIvi = options.wantsIvi && /(?:иви|ivi) отдельно|отдельно (?:иви|ivi)|отдельн[а-я]* подписк[а-я]* (?:на )?(?:иви|ivi)|только (?:иви|ivi)|без (?:телевидения|тв)/u.test(text);
  const lines = [separateIvi ? "Цена отдельной подписки на Иви в справочнике SkyNet не указана. В составе ТВ-пакета:" : title + ":",
    ...choices.map(s => "• " + serviceLine(s, periods, wantsComposition || wantsChannelNames || named.some(n => n.details["Дополнительный пакет ТВ"]), options.territory))];
  const media = choices.find(s => s.id === "tv-media"), hd = choices.find(s => s.id === "tv-hd");
  if (media && hd && (comparing || /больше каналов|подешевле|дороже|дешевле|что выбрать/u.test(text))) {
    const mediaFee = media.details["30 дней, ₽"], hdFee = hd.details["30 дней, ₽"];
    const more = Number.parseInt(String(hd.details["Состав"])) - Number.parseInt(String(media.details["Состав"]));
    if (typeof mediaFee === "number" && typeof hdFee === "number" && hdFee > mediaFee && more > 0)
      lines.push("За 30 дней «ХочуТВ HD» дороже на " + (hdFee - mediaFee) + " ₽ и даёт на " + more + " каналов больше. Для фильмов по подписке Иви подходит отдельный пакет «Медиа». В «ХочуТВ HD» версия «Медиа» идёт без Иви.");
  }
  if (options.territory === "region" && choices.some(s => s.details["Территория витрины"] === "Санкт-Петербург"))
    lines.push("Эти условия опубликованы для Санкт-Петербурга. Доступность отдельной подписки в вашем населённом пункте нужно уточнить.");
  if (wantsChannelNames)
    lines.push("В справочнике есть число каналов. Для состава по названиям нужен актуальный список выбранного пакета.");
  if (setup)
    lines.push("На сайте откройте «ТВ и Кино» → «Как смотреть ТВ». Там можно выбрать способ просмотра для вашего устройства.");
  if (options.ambiguousBundle && !options.previouslyAsked) {
    if (options.bundleExamples?.length)
      lines.push("С домашним интернетом ТВ и Иви также есть в тарифах " + options.bundleExamples.join(" и ") + ". Условия подключения зависят от дома и статуса абонента.");
    else if (options.bundleExamples)
      lines.push("Среди подходящих интернет-тарифов включение Иви сейчас не подтверждено. Можно подобрать интернет отдельно.");
    lines.push("Вы ищете только ТВ с Иви или один тариф вместе с домашним интернетом?");
  } else if (options.wantsIvi && !withoutIvi && options.list && choices.length === 1 && !named.length && !options.scopedIds)
    lines.push("Среди отдельных ТВ-пакетов включение Иви подтверждено только для этого варианта.");
  if (periods.includes(365) && choices.some(s => s.id === "tv-media"))
    lines.push("Перед оплатой «Медиа» на год сверьте итог в личном кабинете: в карточке также указана другая месячная цена.");
  const discussion: CatalogDiscussion = {
    kind: "tv", features: options.wantsIvi && !withoutIvi ? ["tv", "ivi"] : ["tv"], shownIds: choices.map(s => s.id),
    askedBundleChoice: Boolean(options.ambiguousBundle || options.previouslyAsked),
  };
  return { reply: lines.join("\n"), sources: choices.map(s => s.source), discussion };
}
