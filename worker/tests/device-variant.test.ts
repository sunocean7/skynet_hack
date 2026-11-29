import assert from "node:assert/strict";
import test from "node:test";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { createInitialSessionState } from "../src/domain/applications.ts";
import { createApiTestDb } from "./sqlite-d1.ts";
import type { ChatClientAction } from "../src/types.ts";

function session() {
  const env = {DB:createApiTestDb()};
  let state = createInitialSessionState();
  return async (input: string | ChatClientAction) => {
    const turn = await runChatTurn({
      env, state, history: [],
      ...(typeof input === "string" ? {userMessage:input} : {clientAction:input}),
    });
    state = turn.state;
    return turn;
  };
}

test("A suffix on a corrected label cannot inherit the base SKU's approval", async () => {
  const say = session();
  await say("СПб, Демо-улица, 10. Живу один, смотрю фильмы. Мой роутер Cudy WR3000.");
  await say({type:"select_tariff",tariffId:"spb-t400",periodDays:30});
  await say({type:"keep_current_router"});
  const changed = await say("Перепутал, на наклейке TP-Link Archer C64 Xtreme. Всё ещё подходит?");
  assert.equal(changed.state.routerCheck?.router, null);
  assert.equal(changed.state.keepCurrentRouter, false);
  assert.match(changed.reply, /маркировк|наклейк/);
  const basic = await say("У меня C64, можно оставить?");
  assert.equal(basic.state.routerCheck?.router?.id, "tp-link-archer-c64");
  const hypothetical = await say("Если у меня окажется Cudy WR3000 V7, станет быстрее?");
  assert.equal(hypothetical.state.routerCheck?.router?.id, "tp-link-archer-c64");
});

test("A quotation for a different SKU or revision does not approve a replacement", async () => {
  const say = session();
  await say("СПб, Липовых Аллей, дом 10. Нас двое, фильмы и игры. Мой роутер Cudy WR3000.");
  await say({type:"select_tariff",tariffId:"spb-t400",periodDays:30});
  await say({type:"toggle_equipment",equipmentId:"cudy-wr3000"});
  const change = await say("Замените роутер на Cudy M3000 Special.");
  assert.equal(change.state.equipmentChangePending,true);
  assert.ok(!change.state.selectedEquipmentIds.includes("cudy-m3000"));
  assert.equal((await say({type:"prepare_application"})).actionRequired !== "open_application_form",true);
});

test("Paid equipment must match an explicitly requested pack or revision", async () => {
  const say = session();
  await say("СПб, Демо-улица, 10. Нас двое, фильмы и игры.");
  await say({ type: "select_tariff", tariffId: "spb-t400", periodDays: 30 });
  for (const request of ["Замените роутер на Cudy M3000 (2-Pack).", "Замените роутер на Cudy WR3000 v8."]) {
    const changed = await say(request);
    assert.equal(changed.state.equipmentChangePending, true);
    assert.deepEqual(changed.state.selectedEquipmentIds, []);
  }
  const known = await say("Замените роутер на Cudy M3000 (1-Pack).");
  assert.deepEqual(known.state.selectedEquipmentIds, ["cudy-m3000"]);
});
