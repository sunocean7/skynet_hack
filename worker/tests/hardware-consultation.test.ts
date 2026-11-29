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

test("Radio coverage and a product warranty lead to different advice", async () => {
  const say = conversation();
  const signal = await say("Cudy WR3000 точно покроет дальнюю комнату через две стены?");
  assert.match(signal.reply, /заранее гарантировать сигнал.*стены/iu);
  const warranty = await say("Какой срок гарантии у Cudy WR3000?");
  assert.match(warranty.reply, /гаранти/u);
  assert.doesNotMatch(warranty.reply, /гарантировать сигнал/u);
});

test("Equipment consultation distinguishes an optical terminal from wireless radio rates", async () => {
  const say = conversation();
  assert.match((await say("Eltex NTU-1L умеет раздавать вайфай?")).reply, /Ethernet.*отдельный роутер/u);
  assert.match((await say("AX3000 означает скорость 3000 Мбит у телефона с Cudy WR3000?")).reply,
    /суммарную.*телефон не получает.*WAN до 1000 Мбит/u);
});

test("A reported computer link caps that computer even when the named tariff and router support more", async () => {
  const say = conversation();
  await say("У меня Cudy WR3000. Санкт-Петербург, улица Липовых Аллей, дом 10");
  const answer = await say("В настройках ноутбука по кабелю указано 100 Мбит/с. Если взять Т-800, какая скорость будет на ноутбуке?");
  assert.match(answer.reply, /ноутбук[^.]*до 100 Мбит/u);
  assert.match(answer.reply, /тарифе до 800 Мбит/u);
  assert.doesNotMatch(answer.reply, /ноутбук[^.]*до 1000 Мбит/u);
});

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

test("the WAN bounds all clients, while a slow wired endpoint only bounds its own path", async () => {
  const say = conversation();
  await say("У меня роутер TP-Link, WAN 1 Гбит/с и LAN 100 Мбит/с.");
  const result = await say("Какую скорость получат ноутбук по кабелю и телефон по Wi-Fi при тарифе 600 Мбит/с?");
  assert.match(result.reply, /По кабелю \(ноутбук\).*?до 100 Мбит\/с/u);
  assert.match(result.reply, /По Wi-Fi \(телефон\).*?до 600 Мбит\/с на всех/u);
  assert.match(result.reply, /радиомодуля|расстояния/u);
  const alternate = await say("А если купить Cudy M3000 для линии 2,5 Гбит/с: сколько получат компьютер по проводу и планшет по Wi-Fi?");
  assert.match(alternate.reply, /LAN 1000 Мбит\/с/u);
  assert.match(alternate.reply, /по проводу|По кабелю \(компьютер\).*?до 1000 Мбит\/с/u);
  assert.match(alternate.reply, /По Wi-Fi \(планшет\).*?до 2500 Мбит\/с на всех/u);
  assert.doesNotMatch(alternate.reply, /до 100 Мбит\/с/u);
  assert.deepEqual(alternate.state.selectedEquipmentIds, []);
  assert.equal(alternate.state.clientRouter?.reported_lan_mbps, 100);
});

test("a device count consumes LAN sockets and a switch uplink, keeping WAN separate", async () => {
  const say = conversation();
  const result = await say("Можно ли к Cudy WR3000 подключить четыре компьютера по кабелю напрямую?");
  assert.match(result.reply, /подключить 3 устройства/u);
  assert.match(result.reply, /коммутатор/u);
  assert.ok(result.sources.some(s => s.path === "PRODUCT_RAG.md"));
  const smaller = await say("А к Cudy M3000 получится подключить два ноутбука по проводу одновременно?");
  assert.match(smaller.reply, /подключить 1 устройство/u);
  assert.match(smaller.reply, /коммутатор/u);
  assert.equal(smaller.sources[0]?.id, "PRODUCT_PEOPLE.md::product_id:cudy-m3000");
  const unknown = await say("А у роутера Fubot AX955 хватит портов для пяти компьютеров по кабелю?");
  assert.match(unknown.reply, /[Кк]оличество LAN уточните/u);
  assert.deepEqual(unknown.state.selectedEquipmentIds, []);
});

test("a slow WAN caps the wired and wireless clients together, even on a faster selected plan", async () => {
  const say = conversation();
  await say("Санкт-Петербург, Демо-улица, дом 10. Мой роутер Archer C54.");
  await say("Беру Т-800");
  const check = await say("Почему на приставке по кабелю и телефоне по Wi-Fi общая скорость будет меньше?");
  assert.match(check.reply, /всех устройств вместе ограничена 100 Мбит\/с/u);
  assert.match(check.reply, /По кабелю \(приставка\).*?до 100 Мбит\/с/u);
  assert.match(check.reply, /По Wi-Fi \(телефон\).*?до 100 Мбит\/с на всех/u);
  const enquiry = await say("Если оставлю свой роутер, можно открыть форму?");
  assert.equal(enquiry.state.keepCurrentRouter, false);
  const keep = await say("Сохраняю свой роутер и хочу форму");
  assert.equal(keep.actionRequired, "open_application_form");
  assert.equal(keep.state.keepCurrentRouter, true);
  const quote = keep.cards.find(c => c.type === "application_summary");
  assert.equal(quote?.snapshot?.router.keepCurrentRouter, true);
  assert.equal(quote?.snapshot?.totalEquipmentPurchaseRub, 0);
  assert.equal(quote?.snapshot?.router.cableLimitMbps, 100);
});

test("a list of wired devices and a declared number of free sockets work without a product purchase", async () => {
  const say = conversation();
  await say("Мой роутер Cudy WR3000");
  const list = await say("Хочу подключить по кабелю компьютер, телевизор, приставку и NAS. Хватит гнезд?");
  assert.match(list.reply, /подключить 3 устройства/u);
  assert.match(list.reply, /всех 4 по кабелю понадобится/u);
  await say("У меня роутер Fubot AX955, два свободных LAN порта.");
  const free = await say("Подключу ли 3 компьютера по кабелю к своему роутеру?");
  assert.match(free.reply, /подключить 2 устройства/u);
  assert.equal(free.sources.length, 0);
  assert.deepEqual(free.state.selectedEquipmentIds, []);
});

test("a negotiated endpoint link does not restrict the other wired client", async () => {
  const say = conversation();
  await say("Мой роутер Cudy WR3000.");
  const turn = await say("Ноутбук по кабелю согласовал 100 Мбит/с, компьютер по кабелю и телефон по Wi-Fi. При тарифе 800 Мбит/с что получит каждый?");
  assert.match(turn.reply, /По кабелю \(ноутбук\)[^.]*до 100 Мбит/u);
  assert.match(turn.reply, /По кабелю \(компьютер\)[^.]*до 800 Мбит/u);
  assert.match(turn.reply, /По Wi-Fi \(телефон\)[^.]*до 800 Мбит/u);
});
