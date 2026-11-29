import type { ChatCard, Env, NeedsProfile, SessionState } from "../types.ts";
import { getAvailableOffers, getTariffById } from "../domain/tariffs.ts";
import { billingIntent, namedTariffs, normalizeTariff } from "./commercial-intents.ts";
import { fileUpload, readWorkload } from "./language.ts";
import { workloadReason } from "../domain/workload.ts";
import { evaluatedTariffToCard } from "./tools.ts";

const activities = /почт|сообщени|новост|сайт|мессендж|видеозвон|созвон|зум|zoom|удал[её]н|видео|сериал|фильм|кино|4[кk]|ютуб|игр|скач|закач|выгру|архив|гигабайт|обновлен|простаив|подключен[а-я]* устройст|радио/u;
const suitability = /хватит|достаточ|есть (?:ли )?смысл|нуж[а-я]* ли|стоит ли|зачем|переплат|переплач|замечу|почувств|ускор|что (?:изменится|даст)|имеет ли значение|какая скорость|сколько (?:мне |нам )?(?:нужно|надо) (?:мбит|мегабит)|подойд[её]т|потянет|за (?:какое|сколько) (?:время|минут)|сколько (?:времени |будет )?(?:скач|займ[её]т)|узк[а-я]* мест|снизит.{0,10}пинг/u;
const hardwareQuestion = /роутер|маршрутизатор|модем|антенн|(?:^|\s)(?:wan|lan|ont|gpon|archer|cudy|deco)(?=\s|$)|wi[ -]?fi|вай[ -]?фа/u;
function isUpload(text: string): boolean {
  return fileUpload.test(text) || /исходящ|скорост[ьи] (?:на )?отдач|апло[ау]д|upload/u.test(text);
}

function uploadTransfer(text: string, needs: Partial<NeedsProfile>): boolean {
  return isUpload(text) || Boolean(needs.fileUploads && !/скач|из облака|с сервера/u.test(text));
}

function asksRecommendationReason(text: string): boolean {
  return /(?:почему|чем|зачем|из-за чего|по какой причине).{0,60}(?:подход|подойд|хватит|достаточ|рекоменд|совету|предложил|выбрали|именно (?:он|этот тариф|так[а-я]* скорост))|объясни[а-я]* (?:свой |этот )?выбор/u.test(text);
}

export function asksPracticalSpeed(text: string): boolean {
  return asksRecommendationReason(text) || (suitability.test(text) || /быстрее|медленнее/u.test(text)) &&
    (activities.test(text) || /скорост|пинг|мбит|гигабит/u.test(text));
}

async function explainDiscussedPlan(env: Env, state: SessionState, text: string): Promise<SpeedAdvice | null> {
  if (!asksRecommendationReason(text) || hardwareQuestion.test(text)) return null;
  const last = state.catalogDiscussion;
  const selected = state.selectedTariffId ? [state.selectedTariffId] : [];
  const shown = last?.kind === "tariffs" && last.shownIds.length ? last.shownIds :
    state.displayedOffers?.tariffIds ?? last?.estimate?.tariffIds ?? selected;
  const names = namedTariffs(text);
  const ids = /выбранн[а-я]* тариф|мой тариф/u.test(text) && selected.length ? selected : names.length ? [...new Set([...shown, ...selected])] : shown;
  const records = await Promise.all(ids.map(id => getTariffById(env.DB, id)));
  const choices = records.filter(p => p && (!names.length || names.includes(normalizeTariff(p.name))));
  if (!choices.length) return null;
  if (choices.length > 1) return {reply: "Какой из этих тарифов разобрать — " + choices.map(p => "«" + p!.name + "»").join(" или ") + "?", cards: []};
  const plan = choices[0]!;
  const current = readWorkload(text, state);
  const needs = {...state.needs, ...current};
  let reason = explain(needs, text, current);
  if (needs.largeDownloads && !needs.fileUploads && !workloadReason(current)) reason += " Например, 10 ГБ на скорости " + plan.download_mbps +
    " Мбит/с можно скачать примерно за " + minutes(10, plan.download_mbps) + " в идеальных условиях.";
  return {reply: "У «" + plan.name + "» скорость до " + plan.download_mbps + " Мбит/с. " + reason, cards: []};
}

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

const mbpsPair = /(?:между|сравни[а-я]*|скорости?|варианты|тарифы)\s+(?:тарифами\s+|планами\s+)?(?:до\s+)?(\d{2,4})\s*(?:мбит(?:\/с)?|мегабит[а-я]*|mbps)?\s*(?:и|или|либо|с|против|\/)\s*(?:до\s+)?(\d{2,4})(?!\d)(?!\s*(?:₽|руб|дн|ден|сут|месяц|год|гб|тыс))/u;

type SpeedAdvice = { reply: string; cards: ChatCard[]; comparison?: SessionState["speedComparison"] };

async function comparePlans(env: Env, state: SessionState, text: string, date: string): Promise<SpeedAdvice | null> {
  const home = state.resolvedAddress;
  if (!home?.address || !home.zoneId || home.coverageStatus !== "demo_confirmed") return null;
  const pair = mbpsPair.exec(text);
  const saved = state.speedComparison?.addressId === home.address.id ? state.speedComparison.tariffIds : [];
  const size = transferSize(text);
  const followsPair = /доплач|доплат|на сколько дороже|разниц[ауы]|следующ[а-я]+ тариф|из этих|между ними|у обоих|из двух/u.test(text) ||
    size && /минут|скач|оценить|забирать|забираем|час[а-я]*|врем[яе]/u.test(text);
  if ((!pair && !(saved.length === 2 && followsPair)) || namedTariffs(text).length ||
      /(?:роутер|гаранти|аренд|акци|телевид|иви|пакет|установ|монтаж|подключение стоит)/u.test(text)) return null;
  const billing = billingIntent(text);
  const period = billing.periods.length === 1 ? billing.periods[0] : state.selectedPeriodDays ?? 30;
  const offers = await getAvailableOffers({ db: env.DB, zoneId: home.zoneId, resolution: home, needs: state.needs, periodDays: period, currentDateIso: date });
  const available = offers.availableTariffs.filter(item => item.canOrderDirectly && item.tariff.type === "standard" && item.selectedPaymentRub != null);
  const target = pair ? [Number(pair[1]), Number(pair[2])] : null;
  const rows = target
    ? target.map(rate => available.find(row => row.tariff.download_mbps === rate))
    : saved.map(id => available.find(row => row.tariff.id === id));
  if (!rows[0] || !rows[1] || rows[0].tariff.id === rows[1].tariff.id) {
    if (!pair) return null;
    return { reply: "По вашему адресу не могу подтвердить два тарифа с указанными скоростями на этот срок. Могу показать доступные варианты.", cards: [] };
  }
  const choices = [rows[0], rows[1]];
  const cards = choices.map(row => evaluatedTariffToCard(row));
  const labels = choices.map(row => "«" + row.tariff.name + "» — до " + row.tariff.download_mbps + " Мбит/с за " + row.selectedPaymentRub + " ₽");
  let reply = labels.join(", ") + ". Оба платежа за " + period + " дней.";
  const [slow, fast] = [...choices].sort((a,b) => a.tariff.download_mbps - b.tariff.download_mbps);
  const difference = fast.selectedPaymentRub! - slow.selectedPaymentRub!;
  reply += difference > 0 ? " Доплата за «" + fast.tariff.name + "» — " + difference + " ₽ за тот же срок."
    : difference < 0 ? " Более быстрый вариант дешевле на " + Math.abs(difference) + " ₽ за тот же срок." : " Стоимость одинакова.";
  if (size && !uploadTransfer(text, state.needs)) reply += " Для скачивания " + size.amount + " " + size.unit + " при полной скорости: " +
    choices.map(row => row.tariff.name + " — около " + minutes(size.gigabytes, row.tariff.download_mbps)).join(", ") +
    ". Время увеличится, если сервер, кабель или устройство медленнее.";
  else if (size) reply += " Скорость отдачи в каталоге не опубликована. Время передачи на сервер по этим входящим скоростям рассчитать нельзя.";
  return { reply, cards, comparison: { addressId: home.address.id, tariffIds: choices.map(row => row.tariff.id) } };
}

function explain(needs: NeedsProfile, text: string, current: Partial<NeedsProfile>): string {
  if (/простаив|бездейств|ничего не (?:делают|качают)|в режиме ожидания/u.test(text))
    return "На скорость влияет то, сколько устройств сейчас передают данные. Устройства в режиме ожидания почти не занимают канал.";
  if (isUpload(text) && current.fileUploads !== false) return workloadReason({ fileUploads: true })!;
  if (/пинг|задержк/u.test(text)) return workloadReason({ gaming: true })!;
  if (/при скачивании|врем[яени].{0,40}скач|быстрее.{0,24}скач/u.test(text) && !needs.occasionalLargeDownloads)
    return workloadReason({ largeDownloads: true })!;
  return workloadReason(current) ?? workloadReason(needs) ?? "Какие задачи дома идут одновременно? Это поможет понять, стоит ли доплачивать за скорость.";
}

export async function speedAdvice(env: Env, state: SessionState, text: string, date: string): Promise<SpeedAdvice | null> {
  const rationale = await explainDiscussedPlan(env, state, text);
  if (rationale) return rationale;
  const comparison = await comparePlans(env, state, text, date);
  if (comparison) return comparison;
  if (hardwareQuestion.test(text) || /период|скидк|промокод|сколько стоит|сколько платить|входит ли/u.test(text)) return null;
  const asksGuarantee = /гарант[а-я]*|минимальн[а-я]*|стабильно (?:будет|получу)|симметрич[а-я]*|в обе стороны/u.test(text);
  if (asksGuarantee && (isUpload(text) || /симметрич|в обе стороны/u.test(text)))
    return { reply: "У тарифов в каталоге указана скорость на скачивание «до». Отдельная гарантированная скорость отдачи не опубликована. Если хотите регулярно отправлять большие файлы или вести трансляции, оператор может уточнить исходящую скорость именно для вашего подключения.", cards: [] };
  if (asksGuarantee && /скорост|мбит|мегабит|гигабит/u.test(text))
    return { reply: "В карточке указана верхняя скорость тарифа. Гарантированный минимум в каталоге не указан. Фактическую скорость ограничивают линия, роутер, устройство и сервер, с которого идёт загрузка.", cards: [] };
  if (isUpload(text) && /какая|какую|сколько|указана|раскрыта|известна|подтвержден|так[а-я]* же|такая же/u.test(text) && !transferSize(text))
    return { reply: "В каталоге SkyNet указана скорость скачивания. Для отправки данных важна скорость отдачи. Её величину для вашего подключения может уточнить оператор.", cards: [] };
  const unit = /(?<!\d)(\d{1,4})\s*(?:мбит|мегабит|mbps)/gu;
  const speeds = [...new Set([...text.matchAll(unit)].map(match => Number(match[1])).filter(n => n > 0))];
  const names = namedTariffs(text);
  const activeProfile = [state.needs.simultaneousCalls, state.needs.highResVideo, state.needs.largeDownloads, state.needs.gaming].some(v => v != null);
  const size = transferSize(text);
  const asksTime = size && /как (?:долго|быстро)|сколько|дольш|быстрее|врем[яен]|минут|успе[ею]|ждать|жду|ожидан/u.test(text);
  if (!(suitability.test(text) || asksTime) ||
      !(size || activities.test(text) || activeProfile && (speeds.length || names.length || /скорост|пинг/u.test(text)))) return null;
  const current = readWorkload(text, state);
  const needs = { ...state.needs, ...current };
  const outbound = current.fileUploads !== false && (isUpload(text) || Boolean(size && uploadTransfer(text, needs)));
  const resolution = state.resolvedAddress;
  const cards: ChatCard[] = [];
  let reasons = explain(needs, text, current);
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
        (size && !outbound ? alternatives.filter(row => row.tariff.download_mbps > primary.tariff.download_mbps)
          .sort((a, b) => a.selectedPaymentRub! - b.selectedPaymentRub!)[0] : undefined);
      if (other && other.selectedPaymentRub != null && primary.selectedPaymentRub != null) {
        const diff = other.selectedPaymentRub - primary.selectedPaymentRub;
        cards.push(evaluatedTariffToCard(other));
        reply += "«" + other.tariff.name + "» за тот же срок " + (diff ? (diff > 0 ? "дороже" : "дешевле") + " на " + Math.abs(diff) + " ₽. " : "стоит столько же. ");
        if (!size && !outbound && /при скачивании|быстрее.{0,24}скач/u.test(text)) {
          const [slow, fast] = [primary.tariff, other.tariff].sort((a, b) => a.download_mbps - b.download_mbps);
          const savedPercent = Math.round(100 * (1 - slow.download_mbps / fast.download_mbps));
          if (savedPercent > 0)
            reasons = "На «" + fast.name + "» скачивание того же файла может занять примерно на " + savedPercent +
              "% меньше времени, если сервер и домашняя сеть позволяют использовать всю скорость.";
        }
      }
      if (!speeds.length) {
        speeds.push(primary.tariff.download_mbps);
        if (other && other.tariff.download_mbps !== primary.tariff.download_mbps) speeds.push(other.tariff.download_mbps);
      }
    }
  }
  reply += reasons;
  if (size && !outbound) {
    const examples = (speeds.length ? speeds : [100, 400]).slice(0, 2);
    reply += " Для скачивания " + size.amount + " " + size.unit + " расчётное время при полной скорости: " +
      examples.map(rate => rate + " Мбит/с — около " + minutes(size.gigabytes, rate)).join(", ") +
      ". В реальной сети загрузка может занять дольше.";
  }
  if (!cards.length && resolution?.coverageStatus !== "demo_confirmed") {
    if (!needs.largeDownloads && !needs.fileUploads && !isUpload(text) && (needs.usersCount ?? 1) <= 2)
      reply += " Для такого режима можно начать сравнение со 100 Мбит/с.";
    reply += " Доступные тарифы и цену можно проверить по улице и номеру дома.";
  }
  return { reply, cards };
}
