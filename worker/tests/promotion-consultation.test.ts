import test from "node:test";
import assert from "node:assert/strict";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { createInitialSessionState } from "../src/domain/applications.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

function visitor(date = "2026-11-29") {
  let state = createInitialSessionState();
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: date };
  return async (userMessage: string) => {
    const r = await runChatTurn({env, state, userMessage, history: []});
    state = r.state;
    return r;
  };
}

test("Рекламная цена однозначно находит акцию и объясняет разницу между взносом, ставкой и дедлайном", async () => {
  const r = await visitor()("В рекламе видел интернет за 325 рублей. Мне столько принести при подключении или это за месяц?");
  assert.match(r.reply, /Хочу СкайНэт 100/u);
  assert.match(r.reply, /325 ₽\/мес/u);
  assert.match(r.reply, /1300 ₽/u);
  assert.match(r.reply, /30\.11\.2026/u);
  assert.match(r.reply, /длительность|сколько месяцев/iu);
  assert.match(r.reply, /после акции.*не (?:указана|опубликована)/iu);
});

test("Гигабитный вариант определяют по скорости, срок въезда сопоставляют с датой подключения", async () => {
  const r = await visitor()("Смотрю акцию на гигабит. Переезжаю 2 декабря, есть ли оптика и Иви и сколько вносить сразу?");
  assert.match(r.reply, /1800 ₽/u);
  assert.match(r.reply, /540 ₽\/мес/u);
  assert.match(r.reply, /PON|оптик/u);
  assert.match(r.reply, /Иви/u);
  assert.match(r.reply, /позже|не успе|истеч/u);
});

test("Справка помнит именно обсуждаемую акцию и объясняет, прибавляется ли ставка к пополнению", async () => {
  const say = visitor();
  await say("Подскажите условия Хочу СкайНэт 400");
  const r = await say("Так 575 рублей ещё плюсом к тому, что сразу внесу? И что потом?");
  assert.match(r.reply, /2300 ₽/u);
  assert.match(r.reply, /575 ₽\/мес/u);
  assert.match(r.reply, /(?:прибавлять|складывать).{0,35}не нужно|не (?:нужно )?(?:прибавля|складыва)/iu);
  assert.match(r.reply, /после акции.*не (?:указана|опубликована)/iu);
  assert.equal(r.state.selectedTariffId, null);
});

test("Действующий абонент получает ответ о своей возможности, а не справку о личном кабинете", async () => {
  const say = visitor();
  await say("На каких условиях Хочу СкайНэт 100?");
  const r = await say("Я уже абонент SkyNet, эта цена и для меня?");
  assert.match(r.reply, /действующ[а-я]* абонент|уже (?:являетесь )?абонент/u);
  assert.match(r.reply, /нов[а-я]* абонент/u);
  assert.match(r.reply, /не примен|не (?:подходит|распространяется|доступна)|недоступ/u);
});

test("При адресном отказе у альтернативы есть реальная цена и собственный состав", async () => {
  const say = visitor();
  await say("Липовых Аллей, 10. Работаю из дома.");
  await say("Беру Т-100");
  const r = await say("А на моём доме возможна акция Хочу СкайНэт 100 и если нет, чем заменить?");
  assert.match(r.reply, /по (?:вашему|этому) (?:дому|адресу)[^.!?\n]*(?:не действует|недоступна|не применяется)/iu);
  assert.match(r.reply, /T-100[^\n]*850 ₽/u);
  assert.match(r.reply, /Иви[^\n]*не подтвержден/iu);
  assert.equal(r.state.selectedTariffId, "spb-t100");
  assert.equal(r.state.selectedPeriodDays, 30);
});

test("Тридцатое ноября включено, первого декабря у точной карточки виден истёкший срок", async () => {
  const last = await visitor("2026-11-30")("Акция за 325 рублей ещё действует сегодня?");
  assert.match(last.reply, /30\.11\.2026.*включительно/u);
  assert.doesNotMatch(last.reply, /срок ист[её]к/u);
  const expired = await visitor("2026-12-01")("Видел акцию за 325 рублей, её ещё подключают?");
  assert.match(expired.reply, /ист[её]к|завершил/u);
  assert.match(expired.reply, /30\.11\.2026/u);
});

test("Годовая ставка «от» сопоставляется с реальной предоплатой и платой за 30 дней", async () => {
  const r = await visitor()("У Т-400 написано от 850 рублей. Я смогу пополнять ровно на 850 каждый месяц или платёж другой?");
  assert.match(r.reply, /10200 ₽/u);
  assert.match(r.reply, /365 дней/u);
  assert.match(r.reply, /1700 ₽/u);
  assert.match(r.reply, /30 дней/u);
});

test("Сначала акция, затем адрес: последняя обсуждаемая карточка проверяется именно на новом доме", async () => {
  const say = visitor();
  await say("Расскажите про Хочу СкайНэт 400");
  const r = await say("улица Липовых Аллей, дом 10");
  assert.match(r.reply, /не действует/u);
  assert.match(r.reply, /T-400[^\n]*1700 ₽/u);
  assert.equal(r.state.resolvedAddress?.address?.id, "address-film-10");
  assert.equal(r.state.selectedTariffId, null);
});

test("Срок подключения сохраняется в уточнении без слова «акция», включая дату через точку", async () => {
  const say = visitor();
  await say("Хочу SkyNet 1000 в Петербурге — сколько в месяц?");
  const r = await say("А если я подключаюсь 01.12?");
  assert.match(r.reply, /позже срока акции/u);
  assert.match(r.reply, /540 ₽\/мес/u);
});

test("Рекламная акция и цена «от» одноимённой скорости не подменяют друг друга", async () => {
  const r = await visitor()("В рекламе видел 325, а в карточке Т-100 написано от 700. Что платить сразу и потом?");
  assert.match(r.reply, /1300 ₽/u);
  assert.match(r.reply, /8400 ₽/u);
  assert.match(r.reply, /30 дней счёт — 850 ₽/u);
  assert.match(r.reply, /после акции не указана/u);
});

test("Статус из предыдущего сообщения сохраняется, а условный пример его не меняет", async () => {
  const say = visitor();
  await say("Я уже клиент, тариф мне подходит?");
  assert.match((await say("На каких условиях Хочу СкайНэт 400?")).reply, /действующего абонента эта цена не применяется/u);
  const other = visitor();
  await other("А если я уже абонент?");
  const r = await other("Какова цена промо на гигабит?");
  assert.equal(r.state.promotionSubscriber, undefined);
  assert.doesNotMatch(r.reply, /Для действующего абонента эта цена не применяется/u);
});

test("Общий вопрос об акции по проверенному адресу не обещает недоступную скидку", async () => {
  const say = visitor();
  await say("Липовых Аллей, дом 10. Работаю из дома.");
  const r = await say("По моему адресу акции действуют или мне только обычный тариф?");
  assert.match(r.reply, /По вашему адресу эти акции не действуют/u);
  assert.match(r.reply, /T-100[^\n]*850 ₽/u);
  assert.deepEqual(r.state.catalogDiscussion?.shownIds, []);
});
