import type { CatalogDiscussion, SessionState } from "../types.ts";

const ivi = /(?<![а-яa-z])(?:иви|ivi)(?![а-яa-z])/u;
const tv = /(?<![а-яa-z])(?:тв|tv|iptv)(?![а-яa-z])|телевидени|телеканал|(?:список|сколько|какие) канал/u;
const namedTv = /(?<![а-яa-z])медиа(?![а-яa-z])|хочу\s*тв\s*(?:hd|ашди)|стрим\s+(?:тв|tv)\s*hd|(?:детск[а-я]*|базов[а-я]*|дикий) (?:тв[- ]?)?пакет|(?:пакет|каналы) для (?:детей|взрослых)|пакет[а-я]*[ «"]+(?:кино|детский|базовый|дикий|снг|для взрослых)/u;
const standAlone = /(?:только|отдельно|отдельн[а-я]* (?:подписк[а-я]*|пакет[а-я]*|услуг[а-я]*))\s+(?:на |с )?(?:тв|телевидени|иви|ivi)|(?:тв|телевидени[а-я]*|иви|ivi).{0,15}(?:отдельно|сам[оа] по себе)|без (?:домашнего |пакета |подключения )?интернет|(?:интернет[а-я]*.{0,12}не (?:нужен|интересует|требуется)|не (?:нужен|интересует) (?:домашний )?интернет)|(?:отдельн[а-я]*|сама) подписк[а-я]*.{0,12}(?:иви|ivi)/u;
const other = /(?:роутер|терминал|антенн|сим-карт|телефония|антивирус|kaspersky|кас[пб]ерск|мастер|оператор|заявк|корпус|квитанци|адрес доставк)/u;
const tariffName = /(?<![а-яa-z\d])(?:[тмtm][ -]?\d{2,4}|кантри|хочу\s+скай)/u;
const specificTariff = /(?:в|на|у|к|по) (?:[а-я]+ ){0,2}(?:мо[йеия][а-я]*|выбранн[а-я]*|текущ[а-я]*|действующ[а-я]*|наш[а-я]*) (?:[а-я]+ ){0,2}тариф|(?:мо[йеия][а-я]*|выбранн[а-я]*|текущ[а-я]*|наш[а-я]*) тариф|(?:у меня|у нас).{0,16}в тарифе|входит ли.{0,24}в тариф(?![а-я])/u;
const periodOrDetails = /(?:^|[\s,])(?:сколько|а если|у него|в нем|там|у первого|у второго|в первом|во втором|перв[а-я]*|втор[а-я]*|дешевле|подороже|дороже|больше|еще|оба|эти|остальные|состав|подробнее|что входит|как смотреть|цена|на год|за год|на полгода|за полгода|на квартал|за квартал|(?:на|за) \d+ дней)(?=$|[\s,.!?])/u;

export function separateTvPreference(text: string): boolean {
  return (standAlone.test(text) || namedTv.test(text)) && !tariffName.test(text);
}

export function tvCatalogText(full: string, question: string): string {
  if (!question || question === full || other.test(question) || tariffName.test(question)) return question;
  const subject = tv.test(full) || namedTv.test(full) || ivi.test(full);
  const concernsTV = tv.test(question) || ivi.test(question) || namedTv.test(question) || periodOrDetails.test(question) ||
    /какие (?:есть|подписки|пакеты)|на месяц|что выбрать/u.test(question);
  return subject && concernsTV ? full : question;
}

export function tvIntent(text: string, state: SessionState) {
  const previous = state.catalogDiscussion;
  const follow = previous?.kind === "tv" && !other.test(text) && !tariffName.test(text) &&
    (periodOrDetails.test(text) || /пакет|подписк|канал|за \d+|подешевле|отлич|сравн/u.test(text));
  const direct = tv.test(text) || ivi.test(text) || namedTv.test(text);
  const personalPlan = !tariffName.test(text) && !namedTv.test(text) && (direct || follow) && specificTariff.test(text);
  const separate = separateTvPreference(text);
  const internet = tariffName.test(text) || personalPlan || !separate &&
    /интернет|в одном тарифе|единый тариф|вместе с |комплект|тариф[а-я]* (?:с |включа)|в (?:этом |таком )?тарифе|в стоимость тарифа/u.test(text);
  const replyToChoice = previous?.askedBundleChoice && /^(?:вместе|второе|общий тариф)[.! ]*$/u.test(text);
  const tariffFollow = previous?.kind === "tariffs" && /у них|из них|на них|в них|у него|там|котор[а-я]* из|в этом тарифе|^(?:а |и |тогда )?(?:с|без) (?:иви|ivi|тв|телевидения)[ .!?]*$/u.test(text);
  const subscription = !internet && !replyToChoice && !other.test(text) && (direct || follow) && !(tariffFollow && !separate);
  return { subscription, personalPlan, internet: internet || !!replyToChoice, direct, follow: !!follow, wantsIvi: ivi.test(text), separate };
}

export function tvTerritory(text: string, state: SessionState): "city" | "region" | undefined {
  if (/выборгск[а-я]* район.{0,12}(?:петербург|спб)/u.test(text)) return "city";
  if (/выборг|ленобласт|ленинградск[а-я]* област|частн[а-я]* (?:дом|сектор)/u.test(text)) return "region";
  if (/спб|петербург|питер/u.test(text)) return "city";
  const zone = state.resolvedAddress?.zoneId;
  return zone ? zone === "spb-apartment" ? "city" : "region" : undefined;
}

export function tvContinuationIds(text: string, previous: CatalogDiscussion, positions: string[]): string[] | undefined {
  if (positions.length !== previous.shownIds.length || /перв[а-я]*|втор[а-я]*|трет[а-я]*|последн[а-я]*/u.test(text)) return positions;
  // A request for other options reopens the catalogue. A short price/composition question retains the last products.
  return /еще|другие|остальн|все пакет|какие (?:бывают|есть|пакет)|список пакет|из чего выбрать/u.test(text) ? undefined : previous.shownIds;
}
