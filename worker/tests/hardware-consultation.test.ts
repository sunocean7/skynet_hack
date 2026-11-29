import assert from "node:assert/strict";
import test from "node:test";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { createInitialSessionState } from "../src/domain/applications.ts";
import type { Env } from "../src/types.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

const env = { DB: createApiTestDb() } as Env;
function conversation() {
  let state = createInitialSessionState();
  return async (userMessage: string) => {
    const turn = await runChatTurn({ env, state, history: [], userMessage });
    state = turn.state;
    return turn;
  };
}

test("a hypothetical model can have different WAN and LAN rates without replacing the customer's router", async () => {
  const say = conversation();
  const first = await say("Проверить мой роутер без адреса: у меня Archer C54, хватит ли его на 600 Мбит/с?");
  assert.match(first.reply, /WAN.{0,25}100 Мбит/);
  assert.equal(first.state.generalConsultation, true);
  const other = await say("А если купить Cudy M3000 для тарифа 2,5 Гбит/с, что получит компьютер по кабелю?");
  assert.match(other.reply, /WAN.{0,12}2500 Мбит/);
  assert.match(other.reply, /LAN.{0,25}1000 Мбит/);
  assert.doesNotMatch(other.reply, /Wi-Fi до 1000 Мбит/);
  assert.equal(other.sources[0]?.id, "PRODUCT_PEOPLE.md::product_id:cudy-m3000");
  const again = await say("А мой роутер потянет гигабит?");
  assert.match(again.reply, /Archer C54/);
  assert.match(again.reply, /по Wi-Fi до 100 Мбит/);
  assert.deepEqual(again.state.selectedEquipmentIds, []);
  assert.equal(again.state.selectedTariffId, null);
});

test("an owner statement and a catalogue inquiry in one turn use separate models", async () => {
  const turn = await conversation()("У меня Archer C50, а сколько стоит Cudy WR3000?");
  assert.match(turn.reply, /WR3000.{0,15}3500/);
  assert.match(turn.state.clientRouter?.model ?? "", /c50/i);
  assert.equal(turn.state.selectedEquipmentIds.length, 0);
});

test("equipment facts come from the matching revision or its shared specification", async () => {
  const say = conversation();
  const ram = await say("У меня WR3000 2.0. Сколько оперативной памяти?");
  assert.match(ram.reply, /2\.0.*128/);
  assert.doesNotMatch(ram.reply, /256/);
  assert.equal(ram.sources[0]?.id, "PRODUCT_RAG.md::product_id:cudy-wr3000:2.0");
  const ports = await say("Сколько у него LAN-портов?");
  assert.match(ports.reply, /один WAN и три LAN/i);
  assert.equal(ports.sources[0]?.path, "PRODUCT_RAG.md");
  const unknown = await say("А если купить Cudy WR3000 rev. 8.0, какой там объём RAM?");
  assert.doesNotMatch(unknown.reply, /128|256/);
  assert.equal(unknown.sources.length, 0);
  assert.equal(unknown.state.clientRouter?.hardware_revision, "2.0");
});

test("an unrecognised candidate never inherits the customer's confirmed ports", async () => {
  const say = conversation();
  await say("У меня Archer C50.");
  const other = await say("А если роутер Fubot A66 — потянет?");
  assert.match(other.reply, /ревизии|маркировку/u);
  const follow = await say("Какие у него порты?");
  assert.doesNotMatch(follow.reply, /Archer C50|100 Мбит/);
  assert.match(follow.state.clientRouter?.model ?? "", /c50/i);
});

test("optical terminals, access points and indoor Wi-Fi get distinct advice before address lookup", async () => {
  const eltex = await conversation()("Eltex NTU-1L даст Wi-Fi на планшете?");
  assert.match(eltex.reply, /выход Ethernet/);
  assert.match(eltex.reply, /Встроенного Wi-Fi.*нет/);
  assert.equal(eltex.sources[0]?.id, "PRODUCT_RAG.md::device_id:eltex-ntu-1l");
  const ap = await conversation()("У меня точка доступа. Могу ли использовать её вместо роутера?");
  assert.match(ap.reply, /Точка доступа.*LAN/u);
  const floor = await conversation()("В доме железобетонные стены, Wi-Fi на втором этаже слабый. Что сделать?");
  assert.match(floor.reply, /замер по кабелю/u);
  assert.match(floor.reply, /точку доступа|узел Mesh/u);
  assert.deepEqual(floor.state.selectedEquipmentIds, []);
});

test("catalogue recommendations check both ports and preserve the choice to order", async () => {
  const say = conversation();
  const one = await say("Какой роутер из каталога выбрать для 500 Мбит/с?");
  assert.match(one.reply, /Cudy WR3000/u);
  assert.deepEqual(one.state.selectedEquipmentIds, []);
  assert.equal(one.state.clientRouter, null);
  const faster = await say("Какой роутер стоит взять для 2,5 Гбит/с по кабелю?");
  assert.match(faster.reply, /не нашёл модели/u);
  const readings = await say("На телефоне по Wi-Fi 60, а по проводу 380, поможет более быстрый тариф?");
  assert.match(readings.reply, /по кабелю выходит 380 Мбит\/с, а по Wi-Fi — 60 Мбит\/с/u);
  assert.deepEqual(readings.state.selectedEquipmentIds, []);
});

test("the hardware revision of a discussed model remains available without claiming ownership", async () => {
  const say = conversation();
  await say("Если у меня будет WR3000 v1.0, потянет гигабит?");
  const turn = await say("А сколько у него RAM?");
  assert.match(turn.reply, /1\.0.*256/);
  assert.equal(turn.sources[0]?.id, "PRODUCT_RAG.md::product_id:cudy-wr3000:1.0");
  assert.equal(turn.state.clientRouter, null);
});
