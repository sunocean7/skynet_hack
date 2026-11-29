import type { ChatCard, Env, NeedsProfile, SessionState } from "../types.ts";
import { getAvailableOffers } from "../domain/tariffs.ts";
import { namedTariffs, normalizeTariff } from "./commercial-intents.ts";
import { readWorkload } from "./language.ts";
import { evaluatedTariffToCard } from "./tools.ts";

const activities = /почт|сообщени|новост|сайт|мессендж|видеозвон|созвон|зум|zoom|удал[её]н|видео|сериал|фильм|кино|4[кk]|ютуб|игр|скач|закач|выгру|архив|гигабайт|обновлен|простаив|подключен[а-я]* устройст|радио/u;
const suitability = /хватит|достаточ|есть (?:ли )?смысл|нуж[а-я]* ли|стоит ли|зачем|переплат|переплач|замечу|почувств|ускор|что (?:изменится|даст)|имеет ли значение|какая скорость|сколько (?:мне |нам )?(?:нужно|надо) (?:мбит|мегабит)|подойд[её]т|потянет|за (?:какое|сколько) (?:время|минут)|сколько (?:времени |будет )?(?:скач|займ[её]т)|узк[а-я]* мест|снизит.{0,10}пинг/u;
const hardwareQuestion = /роутер|маршрутизатор|модем|антенн|(?:^|\s)(?:wan|lan|ont|gpon|archer|cudy|deco)(?=\s|$)|wi[ -]?fi|вай[ -]?фа/u;
const uploading = /выгру[зж]|исходящ|скорост[ьи] (?:на )?отдач|апло[ау]д|upload|(?:отправ|переда|залив|залить|загруз)[^.!?]{0,45}(?:в облако|на (?:сервер|диск|хостинг)|заказчику|коллеге)|отправ.{0,24}(?:архив|файл|гигабайт)/u;

function transferSize(text: string): { amount: number; unit: string; gigabytes: number } | null {
  const match = text.match(/(?<![\d.,])(\d{1,6}(?:[.,]\d+)?)\s*(тб|tb|терабайт[а-я]*|гб|gb|гигабайт[а-я]*|мб|mb|мегабайт[а-я]*)(?![а-яa-z/])/u);
  if (!match) return null;
  const amount = Number(match[1].replace(",", "."));
  if (!amount) return null;
  if (/^[тt]/u.test(match[2])) return { amount, unit: "ТБ", gigabytes: amount * 1000 };
  if (/^[мm]/u.test(match[2])) return { amount, unit: "МБ", gigabytes: amount / 1000 };
  return { amount, unit: "ГБ", gigabytes: amount };
}

function minutes(gigabytes: number, mbps: number): string {
  const seconds = Math.ceil(gigabytes * 8000 / mbps);
  if (seconds < 60) return seconds + " с";
  const mins = Math.ceil(seconds / 60);
  return mins >= 120 ? Math.floor(mins / 60) + " ч " + mins % 60 + " мин" : mins + " мин";
}

function explain(needs: NeedsProfile, text: string): string {
  const reasons: string[] = [];
  if (needs.simultaneousCalls) reasons.push("Для созвона важна стабильная связь. Нескольким звонкам одновременно нужен запас скорости.");
  if (needs.highResVideo) reasons.push("Скорость для кино зависит от числа экранов, на которых смотрят одновременно.");
  if (needs.gaming || /пинг|задержк/u.test(text)) reasons.push("Более быстрый тариф сам по себе не уменьшает пинг в игре.");
  if (needs.largeDownloads) reasons.push("При большой загрузке прибавка скорости сокращает ожидание, если сервер и домашняя сеть успевают передавать данные.");
  if (uploading.test(text)) reasons.push("В каталоге указана входящая скорость. Для выгрузки на сервер нужно уточнить скорость отдачи.");
  if (/простаив|бездейств|ничего не (?:делают|качают)|в режиме ожидания/u.test(text))
    reasons.push("Количество подключённых устройств само по себе мало о чём говорит. Важна нагрузка тех, которые сейчас передают данные.");
  return reasons.join(" ") || "Для почты, новостей и переписки базовой скорости обычно достаточно.";
}

export async function speedAdvice(env: Env, state: SessionState, text: string, date: string):
  Promise<{ reply: string; cards: ChatCard[] } | null> {
  if (hardwareQuestion.test(text) || /период|скидк|промокод|сколько стоит|сколько платить|входит ли/u.test(text)) return null;
  const asksGuarantee = /гарант[а-я]*|минимальн[а-я]*|стабильно (?:будет|получу)|симметрич[а-я]*|в обе стороны/u.test(text);
  if (asksGuarantee && (uploading.test(text) || /симметрич|в обе стороны/u.test(text)))
    return { reply: "У тарифов в каталоге указана скорость на скачивание «до». Отдельная гарантированная скорость отдачи не опубликована. Если хотите регулярно отправлять большие файлы или вести трансляции, оператор может уточнить исходящую скорость именно для вашего подключения.", cards: [] };
  if (asksGuarantee && /скорост|мбит|мегабит|гигабит/u.test(text))
    return { reply: "В карточке указана верхняя скорость тарифа. Гарантированный минимум в каталоге не указан. Фактическую скорость ограничивают линия, роутер, устройство и сервер, с которого идёт загрузка.", cards: [] };
  if (uploading.test(text) && /какая|какую|сколько|указана|раскрыта|известна|подтвержден|так[а-я]* же|такая же/u.test(text) && !transferSize(text))
    return { reply: "В каталоге SkyNet указана скорость скачивания. Для отправки данных важна скорость отдачи. Её величину для вашего подключения может уточнить оператор.", cards: [] };
  const unit = /(?<!\d)(\d{1,4})\s*(?:мбит|мегабит|mbps)/gu;
  const speeds = [...new Set([...text.matchAll(unit)].map(match => Number(match[1])).filter(n => n > 0))];
  const names = namedTariffs(text);
  const activeProfile = [state.needs.simultaneousCalls, state.needs.highResVideo, state.needs.largeDownloads, state.needs.gaming].some(v => v != null);
  const size = transferSize(text);
  const asksTime = size && /как (?:долго|быстро)|сколько|дольш|быстрее|врем[яен]|минут|успе[ею]|ждать|жду|ожидан/u.test(text);
  if (!(suitability.test(text) || asksTime) ||
      !(size || activities.test(text) || activeProfile && (speeds.length || names.length || /скорост|пинг/u.test(text)))) return null;
  const needs = { ...state.needs, ...readWorkload(text, state) };
  const resolution = state.resolvedAddress;
  const cards: ChatCard[] = [];
  const reasons = explain(needs, text);
  const period = state.selectedPeriodDays ?? 30;
  let reply = "";
  if (resolution?.coverageStatus === "demo_confirmed" && resolution.zoneId) {
    const offers = await getAvailableOffers({ db: env.DB, zoneId: resolution.zoneId, resolution, needs, currentDateIso: date, periodDays: period });
    const primary = offers.recommendedPrimary;
    if (primary && primary.tariff.type === "standard") {
      cards.push(evaluatedTariffToCard(primary, true));
      reply = "Для такой нагрузки по вашему адресу можно взять «" + primary.tariff.name + "»: до " + primary.tariff.download_mbps +
        " Мбит/с, " + primary.selectedPaymentRub + " ₽ за " + period + " дней. ";
      const alternatives = offers.availableTariffs.filter(row => row.canOrderDirectly && row.tariff.type === "standard" &&
        row.tariff.id !== primary.tariff.id && row.selectedPaymentRub != null);
      const other = alternatives.find(row => names.includes(normalizeTariff(row.tariff.name))) ??
        (size && !uploading.test(text) ? alternatives.filter(row => row.tariff.download_mbps > primary.tariff.download_mbps)
          .sort((a, b) => a.selectedPaymentRub! - b.selectedPaymentRub!)[0] : undefined);
      if (other && other.selectedPaymentRub != null && primary.selectedPaymentRub != null) {
        const diff = other.selectedPaymentRub - primary.selectedPaymentRub;
        cards.push(evaluatedTariffToCard(other));
        reply += "«" + other.tariff.name + "» за тот же срок " + (diff ? (diff > 0 ? "дороже" : "дешевле") + " на " + Math.abs(diff) + " ₽. " : "стоит столько же. ");
      }
      if (!speeds.length) {
        speeds.push(primary.tariff.download_mbps);
        if (other && other.tariff.download_mbps !== primary.tariff.download_mbps) speeds.push(other.tariff.download_mbps);
      }
    }
  }
  reply += reasons;
  if (size && !uploading.test(text)) {
    const examples = (speeds.length ? speeds : [100, 400]).slice(0, 2);
    reply += " Для скачивания " + size.amount + " " + size.unit + " расчётное время при полной скорости: " +
      examples.map(rate => rate + " Мбит/с — около " + minutes(size.gigabytes, rate)).join(", ") +
      ". В реальной сети загрузка может занять дольше.";
  }
  if (!cards.length && resolution?.coverageStatus !== "demo_confirmed") {
    if (!needs.largeDownloads && !uploading.test(text) && (needs.usersCount ?? 1) <= 2)
      reply += " Для такого режима можно начать сравнение со 100 Мбит/с.";
    reply += " Доступные тарифы и цену можно проверить по улице и номеру дома.";
  }
  return { reply, cards };
}
