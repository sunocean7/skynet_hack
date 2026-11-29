import assert from "node:assert/strict";
import test from "node:test";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { createInitialSessionState } from "../src/domain/applications.ts";
import type { Env, SessionState } from "../src/types.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

const env = { DB: createApiTestDb() } as Env;
function chat(start: Partial<SessionState> = {}) {
  let state = { ...createInitialSessionState(), ...start };
  return async (userMessage: string) => {
    const turn = await runChatTurn({ env, state, userMessage, history: [] });
    state = turn.state;
    return turn;
  };
}

test("a period follow-up uses the discussed TV subscription and never changes an internet order", async () => {
  const say = chat({ selectedTariffId: "spb-t100", selectedPeriodDays: 90 });
  assert.match((await say("Сколько стоит Медиа?")).reply, /250 ₽ за 30 дней/u);
  const change = await say("А если на полгода?");
  assert.match(change.reply, /1260 ₽ за 180 дней/u);
  assert.deepEqual(change.sources.map(s => s.id), ["TARIFS_RAG.md::service_id:tv-media"]);
  assert.equal(change.state.selectedTariffId, "spb-t100");
  assert.equal(change.state.selectedPeriodDays, 90);
});

test("compare subscriptions, then answer for the second package and its unknown year price", async () => {
  const say = chat();
  const comparison = await say("Чем отличаются Медиа и ХочуТВ HD?");
  assert.match(comparison.reply, /дороже на 50 ₽/u);
  assert.match(comparison.reply, /на 65 каналов больше/u);
  const next = await say("У второго есть Иви? И сколько за год?");
  assert.match(next.reply, /365 дней не опубликован/u);
  assert.match(next.reply, /без Иви/u);
  assert.deepEqual(next.sources.map(s => s.id), ["TARIFS_RAG.md::service_id:tv-hd"]);
  assert.equal(next.state.selectedTariffId, null);
});

test("the Media component in HD does not acquire the standalone Media subscription", async () => {
  const turn = await chat()("ХочуТВ HD — там есть пакет Медиа. Там тоже есть Иви?");
  assert.match(turn.reply, /135 каналов/u);
  assert.match(turn.reply, /без Иви/u);
  assert.doesNotMatch(turn.reply, /250 ₽|70 каналов/u);
});

test("questions about an existing internet tariff read its own feature fields", async () => {
  const say = chat();
  assert.match((await say("В моём действующем тарифе уже есть Иви?")).reply, /называется ваш интернет-тариф/u);
  const own = await say("Т-100");
  assert.match(own.reply, /Иви.*не подтверждено/u);
  assert.equal(own.state.selectedTariffId, null);
  const named = await say("Что входит в тариф T-400 из ТВ и Иви?");
  assert.match(named.reply, /Телевидение включено/u);
  assert.match(named.reply, /Иви.*не подтверждено/u);
  assert.deepEqual(named.sources.map(s => s.id), ["TARIFS_RAG.md::tariff_id:spb-t400"]);
});

test("add-ons use the territory's published channel counts", async () => {
  const region = await chat()("Интересуют телеканалы для детей, Выборгский район Ленобласти. Какие есть?");
  assert.match(region.reply, /Детский.*100 ₽\/мес/u);
  assert.match(region.reply, /число каналов — 6/u);
  const city = await chat()("Сколько каналов в детском пакете ТВ в Петербурге?");
  assert.match(city.reply, /число каналов — 7/u);
  const limited = await chat()("Сколько стоит отдельный пакет Медиа в Выборге?");
  assert.match(limited.reply, /опубликованы для Санкт-Петербурга/u);
});

test("separate ivi pricing, TV without internet and a conversation about bundles keep their scopes", async () => {
  const say = chat();
  const tv = await say("Не нужен интернет, интересует только телевидение. Какие подписки есть?");
  assert.deepEqual(tv.sources.map(s => s.id), ["TARIFS_RAG.md::service_id:tv-media", "TARIFS_RAG.md::service_id:tv-hd"]);
  const ivi = await say("Для телевизора отдельная подписка Иви, сколько в месяц?");
  assert.match(ivi.reply, /отдельной подписки на Иви.*не указана/u);
  const without = await chat()("Какие есть пакеты ТВ без Иви?");
  assert.match(without.reply, /ХочуТВ HD/u);
  assert.doesNotMatch(without.reply, /включение Иви подтверждено/u);
  const together = await say("А если вместе с интернетом?");
  assert.ok(together.sources.every(s => s.id.includes("::tariff_id:")));
  assert.ok(together.sources.length > 0);
  assert.equal(together.state.selectedTariffId, null);
});
