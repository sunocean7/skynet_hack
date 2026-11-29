import test from "node:test";
import assert from "node:assert/strict";
import { createApiTestDb } from "./sqlite-d1.ts";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { createInitialSessionState } from "../src/domain/applications.ts";

function chat() {
  const env = {DB: createApiTestDb(), DEMO_DATE_OVERRIDE: "2026-11-29"};
  let state = createInitialSessionState();
  return async (userMessage: string) => {
    const turn = await runChatTurn({env, state, userMessage, history: []});
    state = turn.state;
    return turn;
  };
}

test("Собственная модель становится предметом вопроса. Ссылку на цену можно вернуть после осмотра устройства", async () => {
  const say = chat();
  await say("Расскажите про Хочу СкайНэт 400");
  const device = await say("У меня дома Cudy WR3000. Сколько у него LAN-портов для подключения компьютеров?");
  assert.match(device.reply, /(?:три|3).{0,20}(?:LAN|устройств)|LAN.{0,18}(?:три|3)/iu);
  assert.doesNotMatch(device.reply, /2300 ₽|Длительность скидки/u);
  const cost = await say("А какая цена интернета будет после окончания скидки?");
  assert.match(cost.reply, /Хочу СкайНэт 400/u);
  assert.match(cost.reply, /после акции не указана/u);
});

test("Название акции в вопросе о совместимости задаёт скорость для проверки роутера", async () => {
  const say = chat();
  await say("Почему у Хочу СкайНэт 400 две разные суммы?");
  const device = await say("Мой WR3000 потянет Хочу СкайНэт 400 по кабелю?");
  assert.match(device.reply, /WR3000/iu);
  assert.match(device.reply, /гигабит|1000 Мбит|WAN|LAN/iu);
  assert.doesNotMatch(device.reply, /пополнить счёт на 2300/u);
});

test("Почему подходит единственный обсуждаемый тариф: объяснение учитывает нагрузку", async () => {
  const say = chat();
  await say("Часто скачиваю большие игры. Расскажите про Хочу СкайНэт 400.");
  const why = await say("Почему именно он мне подходит?");
  assert.match(why.reply, /Хочу СкайНэт 400/u);
  assert.match(why.reply, /загруз|скач/iu);
  assert.doesNotMatch(why.reply, /активаци|2300 ₽/u);
});

test("Если тарифов несколько, вопрос «почему он подходит?» требует выбрать предмет", async () => {
  const say = chat();
  const choices = await say("Какие акции есть для новых абонентов в Петербурге?");
  assert.ok((choices.state.catalogDiscussion?.shownIds.length ?? 0) > 1);
  const why = await say("А почему этот вариант мне подходит?");
  assert.match(why.reply, /(?:какой|который|о каком|каком из)[^.?]*тариф|какой[^.?]*вариант/iu);
  assert.doesNotMatch(why.reply, /активаци/u);
});

test("Названное фоном оборудование не отменяет явный вопрос о цене интернета", async () => {
  const say = chat();
  await say("Смотрю Хочу СкайНэт 100, сколько вносить?");
  for (const question of ["Мой WR3000 уже есть, а сколько за сам интернет после акции?", "Эта цена останется потом?", "А к первому взносу ещё добавить эту сумму?"]) {
    const price = await say(question);
    assert.match(price.reply, /1300 ₽/u);
    assert.match(price.reply, /после акции не указана/u);
  }
});

test("После смены адреса возврат к устройству не воскрешает прежнюю акцию", async () => {
  const say = chat();
  await say("Расскажите про Хочу СкайНэт 400");
  await say("Сколько антенн у Cudy WR3000?");
  const newAddress = await say("Переехал. Новый адрес — улица Липовых Аллей, дом 10");
  assert.equal(newAddress.state.resolvedAddress?.address?.id, "address-film-10");
  const device = await say("Сколько антенн у Cudy WR3000?");
  assert.ok(!device.state.catalogDiscussion?.estimate?.tariffIds.includes("spb-promo-400"));
  assert.doesNotMatch(device.reply, /2300 ₽/u);
});

test("Почему акция не подходит действующему клиенту остаётся вопросом об условиях", async () => {
  const say = chat();
  await say("Сколько стоит Хочу СкайНэт 400?");
  const terms = await say("Почему эта цена не подходит действующему абоненту?");
  assert.match(terms.reply, /новых абонентов/u);
  assert.doesNotMatch(terms.reply, /что дома происходит одновременно/u);
});
