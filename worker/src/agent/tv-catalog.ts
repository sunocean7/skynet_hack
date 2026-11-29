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

function serviceLine(service: TvEntry, period: number, channelCount: boolean): string {
  const d = service.details;
  if (d["Дополнительный пакет ТВ"]) {
    const price = "«" + service.name + "» — " + d["₽/мес."] + " ₽/мес.";
    if (!channelCount) return price;
    const city = d["Каналов в городской витрине"];
    const regional = d["Каналов в витрине частного сектора и Выборгского района"];
    return price + " Число каналов в городе — " + (city ?? "не указано") +
      ", в частном секторе и Выборгском районе Ленобласти — " + (regional ?? "не указано") + ".";
  }
  const price = d[period + " дней, ₽"];
  const payment = typeof price === "number" ? price + " ₽ за " + period + " дней" : "платёж за " + period + " дней не опубликован";
  const composition = String(d["Состав"]).split(" Для 365 дней")[0];
  return "«" + service.name + "» — " + payment + ". " + composition;
}

/** TV subscriptions use a different RAG table from internet tariffs with bundled TV. */
export async function tvCatalogAnswer(env: Env, text: string, options: {
  scopedIds?: string[];
  list: boolean;
  wantsIvi: boolean;
  ambiguousBundle?: boolean;
  previouslyAsked?: boolean;
}) {
  const catalog = await loadTvServices(env);
  const named = catalog.filter(service => {
    const name = service.name.toLowerCase();
    // «ТВ и кино» is the name of a service category, not an explicit order for the «Кино» pack.
    if (service.id === "tv-cinema") return /пакет[а-я]*\s+[«"]?кино|[«"]кино[»"]/u.test(text);
    if (service.id === "tv-kids") return /детск[а-я]+/u.test(text);
    if (service.id === "tv-base") return /базов[а-я]+/u.test(text);
    return text.includes(name) || (service.id === "tv-hd" && /хочу\s*тв\s*(?:hd|ашди)/u.test(text));
  });
  const additional = /дополнительн[а-я ]*пакет|детск[а-я]* (?:канал|пакет)|(?:список|все|какие) пакет/u.test(text);
  let choices = named.length ? named : options.scopedIds ?
    options.scopedIds.flatMap(id => catalog.filter(s => s.id === id)) :
    catalog.filter(s => additional || Boolean(s.details["Состав"]));
  if (!named.length && !options.scopedIds) {
    if (/без (?:иви|ivi)/u.test(text)) choices = choices.filter(s => /без иви/iu.test(String(s.details["Состав"])));
    else if (options.wantsIvi || /(?:с |включ[а-я ]+)(?:иви|ivi)/u.test(text)) choices = choices.filter(s => {
      const description = String(s.details["Состав"]);
      return /иви/iu.test(description) && !/без иви/iu.test(description);
    });
  }
  const setup = /как (?:по)?смотрет|как настроить|как смотреть|как установить/u.test(text);
  const wantsChannelNames = /какие (?:именно )?(?:телеканал|канал)|названия каналов|список каналов|матч\s*тв|первый канал|(?:есть|входит|показыва[а-я]*).{0,14}(?:телеканал|канал) [а-яa-z]/u.test(text);
  const wantsComposition = /сколько.{0,12}канал|что входит|состав|что включ|без иви|и[вv]и (?:есть|входит)/u.test(text);
  const overview = !options.list && !named.length && !additional && !options.scopedIds && !wantsComposition && !wantsChannelNames && !setup;
  if (overview) choices = choices.slice(0, 1);
  if (!choices.length) return {
    reply: "С такими условиями не нашёл подтверждённого ТВ-пакета. Могу перечислить пакеты из каталога.",
    sources: [], discussion: { kind: "tv", features: options.wantsIvi ? ["tv", "ivi"] : ["tv"], shownIds: [] } as CatalogDiscussion,
  };
  const period = billingIntent(text).periods[0] ?? 30;
  const title = choices.some(s => s.details["Территория витрины"] === "Санкт-Петербург") ? "В петербургском каталоге ТВ" : "Дополнительные пакеты ТВ";
  const separateIvi = options.wantsIvi && /отдельно|отдельн[а-я]* подписк|только (?:иви|ivi)|без (?:телевидения|тв)/u.test(text);
  const lines = [separateIvi ? "Цена отдельной подписки на Иви в справочнике SkyNet не указана. В составе ТВ-пакета:" : title + ":",
    ...choices.map(s => "• " + serviceLine(s, period, wantsComposition || wantsChannelNames))];
  if (wantsChannelNames)
    lines.push("В справочнике есть число каналов. Для состава по названиям нужен актуальный список выбранного пакета.");
  if (setup)
    lines.push("На сайте откройте «ТВ и Кино» → «Как смотреть ТВ». Там можно выбрать способ просмотра для вашего устройства.");
  if (options.ambiguousBundle && !options.previouslyAsked)
    lines.push("Вы ищете только ТВ с Иви или один тариф вместе с домашним интернетом?");
  else if (options.wantsIvi && options.list && choices.length === 1 && !named.length && !options.scopedIds)
    lines.push("Среди отдельных ТВ-пакетов включение Иви подтверждено только для этого варианта.");
  if (period === 365 && choices.some(s => s.id === "tv-media"))
    lines.push("Перед оплатой «Медиа» на год сверьте итог в личном кабинете: в карточке также указана другая месячная цена.");
  const discussion: CatalogDiscussion = {
    kind: "tv", features: options.wantsIvi ? ["tv", "ivi"] : ["tv"], shownIds: choices.map(s => s.id),
    askedBundleChoice: Boolean(options.ambiguousBundle || options.previouslyAsked),
  };
  return { reply: lines.join("\n"), sources: choices.map(s => s.source), discussion };
}
