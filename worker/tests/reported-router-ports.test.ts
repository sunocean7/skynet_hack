import assert from "node:assert/strict";
import test from "node:test";
import { readProfile } from "../src/agent/language.ts";
import { createInitialSessionState } from "../src/domain/applications.ts";
import { handleApiRequest } from "../src/routes/api.ts";
import type { ChatClientAction, ChatTurnResult, Env } from "../src/types.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

async function chat() {
  const env: Env = { DB: createApiTestDb() };
  const res = await handleApiRequest(new Request("http://localhost/api/session", { method: "POST", body: "{}" }), env);
  assert.equal(res.status, 201);
  const { sessionId, sessionToken } = await res.json() as { sessionId: string; sessionToken: string };
  return async (input: string | ChatClientAction) => {
    const answer = await handleApiRequest(new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Session-Token": sessionToken },
      body: JSON.stringify({ sessionId, ...(typeof input === "string" ? { message: input } : { clientAction: input }) }),
    }), env);
    assert.equal(answer.status, 200);
    return await answer.json() as ChatTurnResult;
  };
}

test("the address, household and unspecified router port rating survive a separate tariff selection", async () => {
  const say = await chat();
  const first = await say("Демо-улица, 20, корпус 1, Санкт-Петербург, квартира — семья из 4 человек, двое работают удалённо, есть игровая консоль, старый роутер TP-Link с портами 100 Мбит/с");
  assert.equal(first.state.resolvedAddress?.address?.id, "address-02");
  assert.equal(first.state.needs.usersCount, 4);
  const turn = await say("Беру тариф T-1000");
  assert.equal(turn.state.selectedTariffId, "spb-t1000");
  assert.equal(turn.state.clientRouter?.reported_port_mbps, 100);
  assert.equal(turn.state.clientRouter?.reported_wan_mbps, null);
  assert.equal(turn.state.clientRouter?.reported_lan_mbps, null);
  const check = turn.cards.find(c => c.type === "router_check");
  assert.equal(check?.status, "limited");
  assert.equal(check?.cableLimitMbps, 100);
  assert.equal(check?.wifiStatus, "unknown");
  assert.equal(check?.requiresOnt, true);
  assert.ok(turn.cards.some(c => c.type === "router_offer" && c.routerId === "cudy-wr3000"));
  assert.deepEqual(turn.state.selectedEquipmentIds, []);
  await say({type: "keep_current_router"});
  await say({type: "set_ont_mode", ontMode: "buy"});
  const checkout = await say({type: "prepare_application"});
  const summary = checkout.cards.find(c => c.type === "application_summary");
  assert.equal(summary?.ready, true);
  assert.equal(summary.snapshot?.router.cableLimitMbps, 100);
  assert.equal(summary.snapshot?.router.wifiStatus, "unknown");
  assert.equal(summary.snapshot?.router.keepCurrentRouter, true);
  assert.ok(summary.warnings.some(w => /100 Мбит\/с/u.test(w)));
});

test("explicit LAN and WAN declarations in chat affect their own connections and can be corrected separately", async () => {
  const say = await chat();
  await say("Санкт-Петербург, Демо-улица, дом 10. У меня старый роутер TP-Link, WAN 1 Гбит/с и LAN 100 Мбит/с");
  let turn = await say("Беру тариф T-800");
  assert.equal(turn.state.clientRouter?.reported_wan_mbps, 1000);
  assert.equal(turn.state.clientRouter?.reported_lan_mbps, 100);
  assert.equal(turn.state.routerCheck?.cableLimitMbps, 100);
  assert.equal(turn.state.routerCheck?.wifiStatus, "unknown");
  turn = await say("Уточняю, WAN 100 Мбит/с");
  assert.equal(turn.state.clientRouter?.reported_lan_mbps, 100);
  assert.equal(turn.state.routerCheck?.wifiStatus, "limited_by_wan");
});

test("a router property is distinct from a wired endpoint, a tariff speed or a hypothetical device", () => {
  const state = createInitialSessionState();
  for (const text of ["У моего ноутбука порты по 100 Мбит/с", "Мой компьютер с LAN 100 Мбит/с",
    "У меня роутер TP-Link, хочу тариф до 800 Мбит/с", "Если купить роутер с портами 100 Мбит/с, хватит?",
    "Беру новый роутер Cudy WR3000, порты по 1 Гбит/с"]) {
    const facts = readProfile(text, state);
    assert.ok(!Object.keys(facts).some(k => k.startsWith("routerReported")), text);
  }
  const facts = readProfile("Мой роутер TP-Link, WAN и LAN по 1 Гбит/с", state);
  assert.equal(facts.routerReportedWanMbps, 1000);
  assert.equal(facts.routerReportedLanMbps, 1000);
});

test("a label reported by the owner refreshes the quote's compatibility through the chat API", async () => {
  for (const [tariff, message, model] of [
    ["Т-400", "Продавец обещал 1200. Переписала с моей коробки: TP-Link Archer C50, AC1200. Какую скорость даст кабель?", "tp-link-archer-c50"],
    ["Т-800", "Дома TP-Link TL-WR740N, версия 5. Ставили родителям. Проверите?", "tp-link-tl-wr740n"],
  ]) {
    const say = await chat();
    await say("Санкт-Петербург, Демо-улица, дом 10.");
    const before = await say("Беру " + tariff);
    const checked = await say(message);
    assert.equal(checked.state.resolvedAddress?.address?.id, "address-01");
    assert.equal(checked.state.selectedTariffId, before.state.selectedTariffId);
    assert.equal(checked.state.routerCheck?.router?.id, model);
    assert.equal(checked.state.routerCheck?.cableLimitMbps, 100);
    assert.ok(checked.cards.some(c => c.type === "router_check" && c.cableLimitMbps === 100));
    for (const hypothetical of ["Продавец рекомендовал Cudy WR3000. Какую скорость даст кабель?", "У коллеги Cudy M3000, что получит компьютер по кабелю?"]) {
      const shopping = await say(hypothetical);
      assert.equal(shopping.state.routerCheck?.router?.id, model);
      assert.equal(shopping.state.clientRouter?.model, checked.state.clientRouter?.model);
      assert.deepEqual(shopping.state.selectedEquipmentIds, []);
    }
    const prep = await say("Сохраняю свой роутер, хочу форму.");
    assert.equal(prep.actionRequired, "open_application_form");
    const summary = prep.cards.find(c => c.type === "application_summary");
    assert.equal(summary?.snapshot?.router.clientModel, checked.state.clientRouter?.model);
    assert.equal(summary?.snapshot?.router.cableLimitMbps, 100);
  }
});
