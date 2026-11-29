import assert from "node:assert/strict";
import test from "node:test";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { createInitialSessionState, prepareApplication } from "../src/domain/applications.ts";
import type { ChatClientAction, Env } from "../src/types.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

const env = { DB: createApiTestDb() } as Env;
const house = "Санкт-Петербург, Демо-улица, дом 10";
const choose: ChatClientAction = { type: "select_tariff", tariffId: "spb-t800", periodDays: 30 };
function session() {
  let state = createInitialSessionState();
  return async (input: string | ChatClientAction) => {
    const turn = await runChatTurn({ env, state, history: [],
      ...(typeof input === "string" ? { userMessage: input } : { clientAction: input }) });
    state = turn.state;
    return turn;
  };
}

test("a combined plan, paid router and form instruction includes exactly one catalog purchase", async () => {
  const say = session();
  await say(house);
  const turn = await say("Беру Т-800 и новый роутер Cudy WR3000 за 3500 рублей, откройте форму");
  assert.equal(turn.state.clientRouter?.model ?? null, null);
  assert.equal(turn.actionRequired, "open_application_form");
  assert.deepEqual(turn.state.selectedEquipmentIds, ["cudy-wr3000"]);
  assert.match(turn.reply, /3500 ₽/);
  const quote = turn.cards.find(c => c.type === "application_summary");
  assert.equal(quote?.snapshot?.totalEquipmentPurchaseRub, 3500);
  assert.equal(quote?.snapshot?.totalDueNowRub, 5500);
});

test("the explicit purchase survives initial address capture and a tariff button, then can be withdrawn", async () => {
  const say = session();
  const pending = await say("Добавьте роутер Cudy WR3000 за 3 500 ₽");
  assert.equal(pending.state.chosenRouterPurchaseId, "cudy-wr3000");
  assert.deepEqual(pending.state.selectedEquipmentIds, []);
  await say(house);
  await say(choose);
  const first = await say({ type: "prepare_application" });
  assert.equal(first.cards.find(c => c.type === "application_summary")?.snapshot?.totalDueNowRub, 5500);
  const declined = await say("Передумал, не добавляйте роутер Cudy WR3000.");
  assert.deepEqual(declined.state.selectedEquipmentIds, []);
  assert.equal(declined.state.chosenRouterPurchaseId, undefined);
  const last = await say({type:"prepare_application"});
  assert.equal(last.cards.find(c => c.type === "application_summary")?.snapshot?.totalEquipmentPurchaseRub, 0);
});

test("a question, an alternative list and the decision to use one's own router never buy a model", async () => {
  const say = session();
  await say(house);
  const inclusion = await say("Входит ли покупка роутера в Т-400?");
  assert.match(inclusion.reply, /отдельно от платежа за интернет-тариф/u);
  for (const text of ["Беру Cudy WR3000?", "Рассматриваю Cudy WR3000 за 3500 ₽", "Можно добавить Cudy WR3000?"]) {
    const turn = await say(text);
    assert.deepEqual(turn.state.selectedEquipmentIds, []);
    assert.equal(turn.state.clientRouter?.model ?? null, null);
    assert.equal(turn.state.chosenRouterPurchaseId, undefined);
  }
  const uncertain = await say("Беру Т-800 и Cudy WR3000 или Cudy M3000, откройте форму");
  assert.equal(uncertain.state.equipmentChangePending, true);
  await say("Добавьте Cudy WR3000 за 3500 рублей");
  const own = await say("Беру Т-800 со своим Archer C54, откройте форму");
  assert.deepEqual(own.state.selectedEquipmentIds, []);
  assert.equal(own.state.chosenRouterPurchaseId, undefined);
  assert.match(own.state.clientRouter?.model ?? "", /c54/i);
  assert.match(own.reply, /WAN.*100 Мбит\/с/u);
});

test("buying, owning, asking about another model and quoted price confirmation are independent", async () => {
  const say = session();
  await say(house);
  await say("Мой роутер Archer C54");
  const inquiry = await say("Можно добавить Cudy WR3000?");
  assert.deepEqual(inquiry.state.selectedEquipmentIds, []);
  assert.match(inquiry.state.clientRouter?.model ?? "", /c54/i);
  const disagreement = await say("Беру Т-800, добавьте Cudy WR3000 за 3,2 тысячи рублей и откройте форму");
  assert.match(disagreement.reply, /3500 ₽/);
  assert.equal(disagreement.state.equipmentChangePending, true);
  assert.notEqual(disagreement.actionRequired, "open_application_form");
  assert.deepEqual(disagreement.state.selectedEquipmentIds, []);
  await say("Сколько антенн у Cudy WR3000?");
  const blocked = await say({type:"prepare_application"});
  assert.notEqual(blocked.actionRequired, "open_application_form");
  const accepted = await say("Да, подтверждаю за 3500 рублей");
  assert.deepEqual(accepted.state.selectedEquipmentIds, ["cudy-wr3000"]);
  assert.match(accepted.state.clientRouter?.model ?? "", /c54/i);
});

test("a change of house and an unresolved choice cannot silently add equipment", async () => {
  const say = session();
  await say(house);
  await say("Беру Т-800 и Cudy WR3000 за 3500 рублей");
  const undecided = await say("Не уверен, брать ли роутер Cudy WR3000");
  assert.notEqual((await prepareApplication(env.DB, undecided.state, "2026-11-29")).ready, true);
  const move = await say("Переезжаю на другой адрес: Санкт-Петербург, улица Липовых Аллей, дом 10.");
  assert.equal(move.state.chosenRouterPurchaseId, undefined);
  assert.deepEqual(move.state.selectedEquipmentIds, []);
  assert.equal(move.state.equipmentChangePending, false);
});

test("an installed slow router is disclosed both in the offered card and at checkout, even without a cached check", async () => {
  const say = session();
  await say(house);
  await say("Мой домашний роутер Archer C50");
  const preview = await say("Покажите тариф Т-800, я думаю над ним");
  assert.match(preview.reply, /WAN 100 Мбит\/с/);
  assert.ok(preview.cards.some(c => c.type === "tariff" && c.unknownConditions.some(w => /LAN 100 Мбит\/с/.test(w))));
  const chosen = await say(choose);
  assert.match(chosen.reply, /огранич/u);
  assert.ok(chosen.cards.some(c => c.type === "router_check" && c.cableLimitMbps === 100));
  const quote = await prepareApplication(env.DB, {...chosen.state, routerCheck: null}, "2026-11-29");
  assert.equal(quote.ready, false);
  assert.ok(quote.missingFields.includes("router_decision"));
  assert.equal(quote.snapshot?.router.cableLimitMbps, 100);
  assert.ok(quote.warnings.some(w => w.includes("WAN") && w.includes("LAN")));
});

test("keeping a 100 Mbps WAN recommends a cheaper eligible tariff without removing the fast option", async () => {
  const say = session();
  await say(house);
  await say("Мой роутер Archer C54, оставлю свой.");
  const preview = await say("Покажите тариф Т-800");
  const cards = preview.cards.filter(c => c.type === "tariff");
  assert.equal(cards.find(c => c.tariffId === "spb-t800")?.recommended, false);
  assert.equal(cards.find(c => c.tariffId === "spb-t100")?.recommended, true);
  assert.equal(preview.state.selectedTariffId, null);
  assert.deepEqual(preview.state.displayedOffers?.tariffIds, cards.map(c => c.tariffId));
  assert.match(preview.reply, /1150 ₽ дешевле/u);
  const chosen = await say(choose);
  assert.equal(chosen.state.selectedTariffId, "spb-t800");
});

test("a wired bottleneck never recommends a cheaper plan missing a required service", async () => {
  const say = session();
  await say(house);
  await say("Мой роутер Archer C50");
  const need = await say("Мне обязательно нужен внешний IP.");
  assert.ok(need.state.needs.requiredFeatures?.includes("external_ip"));
  const preview = await say("Покажите Т-800");
  const cheap = preview.cards.find(c => c.type === "tariff" && c.recommended);
  assert.equal(cheap?.type === "tariff" && cheap.tariffId, "spb-t400");
  assert.ok(preview.cards.some(c => c.type === "tariff" && c.tariffId === "spb-t800" && !c.recommended));
});

test("PON keeps the purchased router through manual tariff selection and prices the terminal mode separately", async () => {
  for (const fixture of [
    { router: "Cudy WR3000", price: 3500, id: "cudy-wr3000", mode: "rent", due: 5600 },
    { router: "Cudy M3000", price: 4500, id: "cudy-m3000", mode: "buy", due: 8300 },
    { router: "Cudy WR3000", price: 3500, id: "cudy-wr3000", mode: "client_has_ont", due: 5500 },
  ] as const) {
    const say = session();
    await say("Санкт-Петербург, Демо-улица, дом 20 корпус 1");
    const request = await say("Хочу Т-1000 и новый " + fixture.router + " за " + fixture.price + ". Откройте оформление с ними.");
    assert.equal(request.state.selectedTariffId, "spb-t1000");
    assert.deepEqual(request.state.selectedEquipmentIds, [fixture.id]);
    assert.equal(request.state.clientRouter?.model ?? null, null);
    const summary = request.cards.find(c => c.type === "application_summary");
    assert.deepEqual(summary?.missingFields, ["ont_mode"]);
    assert.equal(summary?.ontOffer?.offer?.price_rub, 1800);
    assert.equal(summary?.ontOffer?.offer?.monthly_rent_rub, 100);
    assert.equal(request.actionRequired, "none");
    await say({ type: "select_tariff", tariffId: "spb-t1000", periodDays: 30 });
    const complete = await say({ type: "set_ont_mode", ontMode: fixture.mode });
    assert.equal(complete.actionRequired, "open_application_form");
    const quote = complete.cards.find(c => c.type === "application_summary")?.snapshot;
    assert.equal(quote?.equipment.find(e => e.role === "router")?.priceRub, fixture.price);
    assert.equal(quote?.totalDueNowRub, fixture.due);
  }
});
