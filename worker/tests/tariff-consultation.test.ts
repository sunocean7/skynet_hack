import assert from "node:assert/strict";
import test from "node:test";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { createInitialSessionState } from "../src/domain/applications.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

function chat(today = "2026-11-29") {
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: today };
  let state = createInitialSessionState();
  return async (userMessage: string) => {
    const turn = await runChatTurn({ env, state, userMessage, history: [] });
    state = turn.state;
    assert.equal(state.selectedTariffId, null);
    return turn;
  };
}

test("Цена монтажа в частном секторе вне Выборгского района зависит от предоплаты", async () => {
  const r = await chat()("В частном доме Ленобласти, кроме Выборгского района, подключение бесплатно?");
  assert.match(r.reply, /3000 ₽/u);
  assert.match(r.reply, /1000 ₽/u);
  assert.doesNotMatch(r.reply, /5000 ₽/u);
  assert.ok(r.sources.some(s => s.headings.includes("Условия подключения и акций")));
});

test("В Выборге справка о монтаже относится к самому дому и не добавляет абонплату", async () => {
  const r = await chat()("Сколько берут за подключение частного дома в Выборге?");
  assert.match(r.reply, /5000 ₽/u);
  assert.match(r.reply, /разов|один раз/iu);
  assert.doesNotMatch(r.reply, /3000 ₽|1000 ₽/u);
});

test("Для городской квартиры отсутствие расценки не превращается в бесплатный монтаж", async () => {
  const r = await chat()("А подключение квартиры в Петербурге бесплатно?");
  assert.match(r.reply, /подключен|монтаж/iu);
  assert.match(r.reply, /не (?:подтвержден|опубликован|указан)|нет (?:отдельной |подтвержденной )?(?:цен|сумм|стоимост)/iu);
  assert.doesNotMatch(r.reply, /\d+ ₽/u);
});

test("Одинаковое название М-100 не скрывает две разные карточки в Выборге", async () => {
  const r = await chat()("Входит ли белый IP в М-100 в квартире в Выборге?");
  assert.match(r.reply, /600 ₽[^\n]*не подтвержден/iu);
  assert.match(r.reply, /700 ₽[^\n]*(?:включ|входит)/iu);
  assert.deepEqual(r.sources.map(s => s.id).sort(), ["TARIFS_RAG.md::tariff_id:vy-m100-100", "TARIFS_RAG.md::tariff_id:vy-m50-100"]);
});

test("Вопрос о составе двух тарифов сверяется для каждой позиции в отдельности", async () => {
  const r = await chat()("Сравни Т-400 и Хочу СкайНэт 100 в Петербурге. В обоих есть Иви и внешний IP?");
  const standard = r.reply.split("\n").find(s => s.includes("T-400"));
  const promo = r.reply.split("\n").find(s => s.includes("Хочу СкайНэт 100"));
  assert.ok(standard && /Иви[^.]*не подтвержден/iu.test(standard) && /внешний IP[^.]*(?:включ|входит)/iu.test(standard), r.reply);
  assert.ok(promo && /Иви[^.]*(?:входит|включ)/iu.test(promo) && /внешний IP[^.]*не подтвержден/iu.test(promo), r.reply);
});

test("Сравнение в одной квартире объясняет переплату и когда заметна разница в скорости", async () => {
  const r = await chat()("Сравни Т-100 и Т-400 в Петербурге. Есть смысл переплачивать, если часто скачиваю большие игры?");
  assert.match(r.reply, /850 ₽/u);
  assert.match(r.reply, /1700 ₽/u);
  assert.match(r.reply, /(?:дороже|разница|доплат)[^.\n]*850 ₽/iu);
  assert.match(r.reply, /скач|загруз/iu);
});

test("Названная территория и обязательная услуга действуют в следующем поиске", async () => {
  const say = chat();
  const first = await say("Нужен внешний IP в квартире в Выборге. Какие тарифы подходят?");
  assert.deepEqual(first.state.needs.requiredFeatures, ["external_ip"]);
  const second = await say("А какие есть недорогие тарифы?");
  assert.match(second.reply, /М-100[^\n]*700 ₽|М-200[^\n]*700 ₽/u);
  assert.doesNotMatch(second.reply, /325 ₽|600 ₽|Санкт-Петербург/u);
});

test("Плата за услугу Kaspersky не превращается в описание включённого пакета", async () => {
  const r = await chat()("Входит ли Safe Kids в Т-100 или за него платят отдельно?");
  assert.match(r.reply, /T-100[^.\n]*не подтвержден|не подтвержден[^.\n]*T-100/iu);
  assert.match(r.reply, /отдельн[^.\n]*подписк|подписк[^.\n]*отдельн/iu);
  assert.ok(r.sources.some(s => s.id.includes("spb-t100")));
  assert.ok(r.sources.some(s => s.id.includes("kaspersky")));
});

test("У условий промо есть срок и неизвестные величины, датой задаётся применимость", async () => {
  const r = await chat()("Какие есть тарифы с Иви и интернетом в Петербурге?");
  assert.match(r.reply, /30[. ]11[. ]2026|30 ноября|2026-11-30/u);
  assert.match(r.reply, /после акции[^.]*не (?:указан|опубликован|подтвержден|извест)|не (?:указан|опубликован|подтвержден|извест)[^.]*после акции/iu);
  const expired = await chat("2026-12-01")("Какие есть тарифы с Иви и интернетом в Петербурге?");
  assert.deepEqual(expired.state.catalogDiscussion?.shownIds, []);
});

test("Название Кантри Pro даёт местные характеристики с учётом исключённого района", async () => {
  const r = await chat()("Что входит в Кантри Pro для частного дома в Ленобласти, кроме Выборгского района?");
  assert.match(r.reply, /600 Мбит/u);
  assert.match(r.reply, /внешний IP/iu);
  assert.doesNotMatch(r.reply, /500 Мбит|5000 ₽/u);
});

test("Вопрос об акции в другой зоне не зачитывает её цену", async () => {
  const r = await chat()("Какие условия у акции Хочу СкайНэт 100 в Выборге?");
  assert.match(r.reply, /территории.*не подтверждён/u);
  assert.match(r.reply, /Санкт-Петербурге/u);
  assert.doesNotMatch(r.reply, /325 ₽|1300 ₽/u);
});

test("Для квартиры вне подтверждённой зоны нет переноса цен из Выборга", async () => {
  const r = await chat()("Какие тарифы в Ленобласти для квартиры, город Гатчина?");
  assert.match(r.reply, /нет подтверждённой тарифной зоны/u);
  assert.doesNotMatch(r.reply, /\d+ ₽|М-100/u);
});

test("Место в коротком ответе разрешает выбор городского или областного района", async () => {
  const say = chat();
  const first = await say("Какие тарифы в квартире в Выборгском районе?");
  assert.match(first.reply, /Петербурга или Ленинградской области/u);
  const second = await say("Ленобласти");
  assert.match(second.reply, /М-50/u);
  assert.doesNotMatch(second.reply, /T-100|Кантри/u);
});

test("Ссылка «в нём» проверяет услугу только у обсуждаемого тарифа", async () => {
  const say = chat();
  await say("Расскажите про Т-100");
  const second = await say("А в нём есть внешний IP?");
  assert.match(second.reply, /внешний IP.*не подтверждено/iu);
  assert.deepEqual(second.state.catalogDiscussion?.shownIds, ["spb-t100"]);
});

test("Отказ от Иви не отменяет обязательный внешний IP и не фильтрует по Иви", async () => {
  const r = await chat()("В квартире в Выборге нужен внешний IP, а Иви не нужна. Какие есть тарифы?");
  assert.deepEqual(r.state.needs.requiredFeatures, ["external_ip"]);
  assert.ok(r.state.catalogDiscussion?.shownIds.includes("vy-m100-200"), r.reply);
  assert.ok(!r.state.catalogDiscussion?.shownIds.includes("vy-m50-100"), r.reply);
});

test("Дата подключения сравнивается со сроком акции при чтении её карточки", async () => {
  const r = await chat()("Если подключусь 1 декабря, будут действовать условия Хочу СкайНэт 100 в Петербурге?");
  assert.match(r.reply, /дата подключения позже срока акции|срок.*истек/iu);
  assert.match(r.reply, /30.11.2026/u);
});
