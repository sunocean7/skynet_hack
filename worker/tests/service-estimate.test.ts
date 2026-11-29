import assert from "node:assert/strict";
import test from "node:test";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { createInitialSessionState, prepareApplication } from "../src/domain/applications.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

function dialogue() {
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: "2026-11-29" };
  let state = createInitialSessionState();
  return async (userMessage: string) => {
    const result = await runChatTurn({env, state, userMessage, history: []});
    state = result.state;
    return result;
  };
}

test("Месячный интернет и подписка ТВ образуют справочный расчёт по двум карточкам", async () => {
  const say = dialogue();
  await say("Расскажите про Т-100 в Петербурге");
  await say("Сколько стоит ТВ-пакет Медиа?");
  const total = await say("Сколько я заплачу за всё вместе с интернетом в первый месяц и потом?");
  assert.match(total.reply, /1100 ₽/u);
  assert.match(total.reply, /850 ₽/u);
  assert.match(total.reply, /250 ₽/u);
  assert.equal(total.state.selectedTariffId, null);
  assert.ok(total.sources.some(s => s.id.includes("tv-media")) && total.sources.some(s => s.id.includes("spb-t100")));
});

test("Справка сохраняет отдельные сроки авансов за интернет и за услугу", async () => {
  const say = dialogue();
  await say("Сколько стоит Т-400 за 90 дней в СПб?");
  await say("Сколько стоит Safe Kids на год?");
  const r = await say("А сразу вместе с интернетом сколько выйдет, и что потом?");
  assert.match(r.reply, /4249 ₽/u);
  assert.match(r.reply, /2850 ₽[^\n]*90 дней/u);
  assert.match(r.reply, /1399 ₽[^\n]*365 дней/u);
  assert.doesNotMatch(r.reply, /в месяц — 4249|4249 ₽\/мес/u);
});

test("Неизвестный интернет уточняется без адреса, после ответа расчёт продолжается", async () => {
  const say = dialogue();
  await say("Сколько стоит Медиа на 90 дней?");
  const clarify = await say("И сколько вместе с интернетом?");
  assert.match(clarify.reply, /690 ₽/u);
  assert.match(clarify.reply, /назван|какой.*тариф|называется/iu);
  const total = await say("Т-100");
  assert.match(total.reply, /1540 ₽/u);
});

test("При неопубликованной годовой цене услуги нет придуманного итога", async () => {
  const say = dialogue();
  await say("Сколько стоит Т-100 за 30 дней?");
  await say("Сколько стоит ХочуТВ HD за год?");
  const r = await say("Сколько за оба вместе в первый месяц?");
  assert.match(r.reply, /850 ₽/u);
  assert.match(r.reply, /365 дней[^.]*не (?:указан|опубликован)/u);
  assert.doesNotMatch(r.reply, /1150 ₽|3600 ₽/u);
});

test("Справка для малоэтажной застройки в Выборге различает квартиру и частный дом", async () => {
  const r = await dialogue()("Сколько стоит М-100 в Выборге для квартиры и в малоэтажной застройке?");
  assert.match(r.reply, /М-100[^\n]*600 ₽/u);
  assert.match(r.reply, /М-100[^\n]*700 ₽/u);
  assert.match(r.reply, /частн[а-я]* дом[а-я]*[^.]*Кантри|Кантри[^.]*частн[а-я]* дом/iu);
  assert.match(r.reply, /5000 ₽/u);
});

test("Включённая Иви не создаёт второго платежа на промо и не продлевает скидку", async () => {
  const say = dialogue();
  await say("Входит ли Иви в Хочу СкайНэт 100 в Петербурге?");
  const r = await say("Сколько вместе с интернетом в первый месяц и после акции?");
  assert.match(r.reply, /1300 ₽/u);
  assert.match(r.reply, /325 ₽\/мес/u);
  assert.match(r.reply, /Иви уже входит/u);
  assert.match(r.reply, /После акции цена интернета не опубликована/u);
  assert.doesNotMatch(r.reply, /1550 ₽|1625 ₽|575 ₽/u);
});

test("Тариф телефона и минимальное пополнение не суммируются дважды", async () => {
  const say = dialogue();
  await say("Расскажите про Т-100");
  await say("Сколько стоит домашняя телефония, тариф Повременный?");
  const r = await say("Сколько на старте вместе с интернетом и сколько потом?");
  assert.match(r.reply, /от 4350 ₽/u);
  assert.match(r.reply, /1100 ₽ за месяц/u);
  assert.match(r.reply, /звонков зависит/u);
  assert.equal(r.state.selectedTariffId, null);
});

test("Городской ТВ-пакет не прибавляется к тарифу другой территории", async () => {
  const say = dialogue();
  await say("Сколько стоит М-200 в квартире в Выборге?");
  await say("Сколько стоит Медиа?");
  const r = await say("А сколько выйдет вместе с интернетом?");
  assert.match(r.reply, /700 ₽/u);
  assert.match(r.reply, /Для зоны тарифа общая сумма не подтверждена/u);
  assert.doesNotMatch(r.reply, /950 ₽/u);
});

test("Два названных периода относятся к своим позициям в одном вопросе", async () => {
  const r = await dialogue()("Сколько вместе стоят Т-100 на 90 дней и пакет Медиа на год в Петербурге?");
  assert.match(r.reply, /4680 ₽/u);
  assert.match(r.reply, /2280 ₽ за 365 дней/u);
  assert.match(r.reply, /2400 ₽ за 90 дней/u);
});

test("После общего вопроса расчёт помнит услугу, а серверная форма содержит только выбранные позиции", async () => {
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: "2026-11-29" };
  let state = createInitialSessionState();
  const say = async (userMessage: string) => {
    const r = await runChatTurn({env, state, userMessage, history: []});
    state = r.state;
    return r.reply;
  };
  await say("Липовых Аллей, 10. Работаю из дома.");
  await say("Беру Т-100");
  await say("Какая цена пакета Медиа?");
  await say("Как оплатить интернет?");
  const reply = await say("А сколько вместе с интернетом в первый месяц?");
  assert.match(reply, /1100 ₽/u);
  const actual = await prepareApplication(env.DB, state, "2026-11-29");
  assert.equal(actual.snapshot?.totalDueNowRub, 850);
});
