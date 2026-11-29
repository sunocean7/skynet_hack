import assert from "node:assert/strict";
import test from "node:test";
import { checkoutKey } from "../../shared/checkout-key.ts";
import { handleApiRequest } from "../src/routes/api.ts";
import type { ChatCard, ChatClientAction, SessionState } from "../src/types.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

async function openChat() {
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: "2026-11-29" };
  const sessionResponse = await handleApiRequest(
    new Request("https://example.test/api/session", { method: "POST", body: "{}" }), env,
  );
  assert.equal(sessionResponse.status, 201);
  const { sessionId, sessionToken } = await sessionResponse.json() as { sessionId: string; sessionToken: string };

  async function post(route: string, body: Record<string, unknown>) {
    return handleApiRequest(new Request("https://example.test/api/" + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Session-Token": sessionToken },
      body: JSON.stringify({ sessionId, ...body }),
    }), env);
  }
  return {
    db: env.DB,
    async say(message: string | ChatClientAction) {
      const res = await post("chat", typeof message === "string" ? { message } : { clientAction: message });
      assert.ok(res.ok);
      return await res.json() as { state: SessionState; cards: ChatCard[]; reply: string; actionRequired: string };
    },
    async quote() {
      const res = await post("chat", { clientAction: { type: "prepare_application" } });
      const { cards } = await res.json() as { cards: ChatCard[] };
      const summary = cards.find(c => c.type === "application_summary");
      assert.ok(summary?.type === "application_summary");
      return summary;
    },
    post,
  };
}

test("Исправленный номер сохраняется в снимке техпроверки, формы от двух прежних домов отклоняются", async () => {
  const c = await openChat();
  await c.say("Санкт-Петербург, Демо-улица, дом 10.");
  await c.say({ type: "select_tariff", tariffId: "spb-t100" });
  const previousQuote = await c.quote();
  assert.ok(previousQuote.ready);
  const contact = { consent: true, customerName: "Гость", customerPhone: "+70000000005" };
  const eleven = await c.say("Сверил договор: дом 11, не 10. На той же улице.");
  assert.equal(eleven.state.addressInput?.street, "Демо-улица");
  assert.equal(eleven.state.addressInput?.house, "11");
  assert.equal(eleven.actionRequired, "open_coverage_form");
  const oldOrder = await c.post("applications", { ...contact, quoteVersion: previousQuote.quoteVersion, idempotencyKey: "old-order" });
  assert.equal(oldOrder.status, 409);
  const fourteen = await c.say("Ошибся с номером дома: не 11, а 14. Улица та же.");
  assert.equal(fourteen.state.addressInput?.house, "14");
  assert.equal(fourteen.state.addressInput?.street, "Демо-улица");
  const stale = await c.post("coverage-requests", { ...contact, idempotencyKey: "old-house", addressText: eleven.state.resolvedAddress!.formattedAddress });
  assert.equal(stale.status, 409);
  assert.equal(await c.db.prepare("SELECT COUNT(*) AS n FROM coverage_requests").first("n"), 0);
  const fresh = await c.post("coverage-requests", { ...contact, idempotencyKey: "current-house", addressText: fourteen.state.resolvedAddress!.formattedAddress });
  assert.equal(fresh.status, 201);
  const snapshot = await c.db.prepare("SELECT snapshot_json FROM coverage_requests").first<string>("snapshot_json");
  assert.deepEqual(JSON.parse(snapshot!).location, { locality: "Санкт-Петербург", street: "Демо-улица", house: "14", building: null });
});

test("Исправление только корпуса сохраняет город и дом и исключает отправку техформы предыдущего корпуса", async () => {
  const c = await openChat();
  const unknown = await c.say("СПб, Демо-улица, дом 20, корпус 2.");
  assert.equal(unknown.actionRequired, "open_coverage_form");
  const corrected = await c.say("Сверился с договором, уточняю: корпус 1. Номер дома прежний.");
  assert.equal(corrected.state.resolvedAddress?.address?.id, "address-02");
  const contact = { consent: true, customerName: "Гость", customerPhone: "+70000000005" };
  const oldForm = await c.post("coverage-requests", { ...contact, addressText: unknown.state.resolvedAddress!.formattedAddress, idempotencyKey: "wrong-building" });
  assert.equal(oldForm.status, 409);
  await c.say({ type: "select_tariff", tariffId: "spb-t500" });
  await c.say({ type: "set_ont_mode", ontMode: "client_has_ont" });
  const quote = await c.quote();
  assert.equal(quote.snapshot?.address.id, "address-02");
  assert.match(quote.snapshot?.address.text ?? "", /20.*корп\. 1/u);
  assert.ok(quote.ready);
  const order = await c.post("applications", { ...contact, quoteVersion: quote.quoteVersion, idempotencyKey: "corrected-building" });
  assert.equal(order.status, 201);
  const snapshot = await c.db.prepare("SELECT snapshot_json FROM applications").first<string>("snapshot_json");
  assert.equal(JSON.parse(snapshot!).address.id, "address-02");
});

test("Одинаковый дом в двух населённых пунктах ожидает город и сохраняет остальные адресные поля", async () => {
  const c = await openChat();
  const partial = await c.say("Нужен интернет, дом 1 на Демо-улице.");
  assert.equal(partial.actionRequired, "clarify_address");
  assert.match(partial.reply, /город|насел[её]нный пункт/iu);
  assert.equal(partial.state.addressInput?.locality, null);
  assert.equal(partial.state.resolvedAddress?.address, null);
  const complete = await c.say("В Выборге, квартира.");
  assert.equal(complete.state.resolvedAddress?.address?.id, "address-04");
  const receipt = await c.post("coverage-requests", { consent: true, idempotencyKey: "identified-town", customerName: "Гость",
    customerPhone: "+70000000005", addressText: complete.state.resolvedAddress!.formattedAddress });
  assert.equal(receipt.status, 201);
});

test("После выявленного ограничения по кабелю нужно явное решение по роутеру", async () => {
  const c = await openChat();
  await c.say("Санкт-Петербург, улица Липовых Аллей, дом 10. Живу один, смотрю фильмы. Мой роутер TP-Link Archer C50.");
  const turn = await c.say({ type: "select_tariff", tariffId: "spb-t400" });
  assert.equal(turn.state.routerCheck?.cableStatus, "limited");
  const pending = await c.quote();
  assert.equal(pending.ready, false);
  assert.ok(pending.missingFields.includes("router_decision"));
  await c.say({ type: "keep_current_router" });
  const keep = await c.quote();
  assert.equal(keep.ready, true);
  assert.equal(keep.snapshot?.router.cableLimitMbps, 100);
  assert.match(keep.warnings.join(" "), /100/);
  await c.say({ type: "toggle_equipment", equipmentId: "cudy-wr3000" });
  const buy = await c.quote();
  assert.equal(buy.ready, true);
  assert.equal(buy.snapshot?.totalEquipmentPurchaseRub, 3500);
  assert.notEqual(buy.quoteVersion, keep.quoteVersion);
});

test("Если роутера нет, можно самостоятельно выбрать покупку или подключение своего позже", async () => {
  const c = await openChat();
  await c.say("Санкт-Петербург, улица Липовых Аллей, дом 10. Живу один. Роутера нет.");
  await c.say({ type: "select_tariff", tariffId: "spb-t100" });
  assert.ok((await c.quote()).missingFields.includes("router_decision"));
  await c.say({ type: "provide_router_later" });
  const own = await c.quote();
  assert.ok(own.ready);
  assert.equal(own.snapshot?.router.customerProvidesLater, true);
  assert.equal(own.snapshot?.totalEquipmentPurchaseRub, 0);
  await c.say({ type: "toggle_equipment", equipmentId: "cudy-wr3000" });
  const buy = await c.quote();
  assert.ok(buy.ready);
  assert.equal(buy.snapshot?.router.customerProvidesLater, undefined);
  assert.equal(buy.snapshot?.totalEquipmentPurchaseRub, 3500);
});

test("Повтор формы со старым клиентским ключом возвращает первую квитанцию", async () => {
  const c = await openChat();
  await c.say("Санкт-Петербург, улица Липовых Аллей, дом 10.");
  await c.say({ type: "select_tariff", tariffId: "spb-t100" });
  const quoteVersion = (await c.quote()).quoteVersion;
  const form = { quoteVersion, customerName: "Гость", customerPhone: "+70000001234", consent: true };
  async function submit(key: string, changes: Record<string, unknown> = {}) {
    const res = await c.post("applications", { ...form, ...changes, idempotencyKey: key });
    assert.ok(res.ok);
    return (await res.json() as { created: boolean; application: { id: string } });
  }
  const first = await submit("old-ui-first-mount");
  const retried = await submit("old-ui-second-mount", { customerPhone: "8 (000) 000-12-34" });
  assert.equal(retried.created, false);
  assert.equal(retried.application.id, first.application.id);
  assert.equal((await submit("changed-contact", { customerPhone: "+70000001235" })).created, true);
  await c.say({ type: "select_tariff", tariffId: "spb-t400" });
  const newQuote = await c.quote();
  assert.equal((await submit("changed-offer", { quoteVersion: newQuote.quoteVersion })).created, true);
});

test("Повтор технического запроса при повторном открытии формы не удваивает очередь", async () => {
  const c = await openChat();
  const address = "Санкт-Петербург, улица Липовых Аллей, дом 99, квартира.";
  await c.say(address);
  const form = { addressText: address, customerName: "Гость", customerPhone: "+70000001234", consent: true };
  const first = await c.post("coverage-requests", { ...form, idempotencyKey: "one" });
  const again = await c.post("coverage-requests", { ...form, idempotencyKey: "two" });
  assert.equal(first.status, 201);
  assert.equal(again.status, 200);
  const a = await first.json() as { coverageRequest: { id: string } };
  const b = await again.json() as { coverageRequest: { id: string } };
  assert.equal(a.coverageRequest.id, b.coverageRequest.id);
  assert.equal((await c.post("coverage-requests", { ...form, customerPhone: "+70000000002", idempotencyKey: "three" })).status, 201);
});

test("После перезагрузки формы ключ одинаков только для тех же условий, сессии и контакта", async () => {
  const key = await checkoutKey("session-secret", "application", "q1", "Гость", "+70000000000");
  assert.equal(key, await checkoutKey("session-secret", "application", "q1", " Гость ", "+70000000000"));
  assert.notEqual(key, await checkoutKey("other-session", "application", "q1", "Гость", "+70000000000"));
  assert.notEqual(key, await checkoutKey("session-secret", "application", "q2", "Гость", "+70000000000"));
  assert.notEqual(key, await checkoutKey("session-secret", "application", "q1", "Гость", "+70000000001"));
  assert.notEqual(key, await checkoutKey("session-secret", "coverage", "q1", "Гость", "+70000000000"));
});
