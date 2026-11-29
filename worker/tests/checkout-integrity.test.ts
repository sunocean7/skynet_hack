import assert from "node:assert/strict";
import test from "node:test";
import { checkoutKey } from "../../shared/checkout-key.ts";
import { handleApiRequest } from "../src/routes/api.ts";
import type { ApplicationSnapshot, ChatCard, ChatClientAction, SessionState } from "../src/types.ts";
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

async function submitCurrentSelection(chat: Awaited<ReturnType<typeof openChat>>) {
  const quote = await chat.quote();
  assert.ok(quote.ready, quote.missingFields.join(", "));
  const res = await chat.post("applications", {
    consent: true, customerName: "Гость", customerPhone: "+70000000005",
    quoteVersion: quote.quoteVersion, idempotencyKey: "submit-current-selection",
  });
  assert.equal(res.status, 201);
  const json = await chat.db.prepare("SELECT snapshot_json FROM applications").first<string>("snapshot_json");
  return JSON.parse(json!) as ApplicationSnapshot;
}

test("Решение купить роутер сохраняется между консультацией и выбором модели с тарифом", async () => {
  const chat = await openChat();
  await chat.say("Хочу интернет родителям, адрес Санкт-Петербург, улица Липовых Аллей, дом 10.");
  const intent = await chat.say("Они вдвоём, только телек и мессенджеры. Роутер покупаем у вас.");
  assert.equal(intent.state.equipmentChangePending, true);
  const price = await chat.say("Если я куплю Cudy M3000, сколько он будет стоить?");
  assert.equal(price.state.chosenRouterPurchaseId, undefined);
  assert.equal(price.state.equipmentChangePending, true);
  await chat.say("Подтверждаю обычный Т-100 на 90 дней и Cudy WR3000. Давайте оформляться.");
  const saved = await submitCurrentSelection(chat);
  assert.equal(saved.router.clientModel, null);
  assert.equal(saved.tariff.id, "spb-t100");
  assert.equal(saved.tariff.periodDays, 90);
  assert.deepEqual(saved.equipment.map(item => [item.id, item.priceRub]), [["cudy-wr3000", 3500]]);
  assert.equal(saved.totalDueNowRub, 5900);
});

test("Два устройства с разными ценами относятся к одной заявке на PON", async () => {
  const chat = await openChat();
  await chat.say("Санкт-Петербург, Демо-улица, дом 20, корпус 1.");
  await chat.say("Пятеро, игры и работа, хотим гигабит. Пустая квартира, оборудования нет.");
  await chat.say("Т-1000 на 90 дней. Берём ваш Cudy за 3500 и терминал Eltex за 1800. Готовы оформляться.");
  const saved = await submitCurrentSelection(chat);
  assert.equal(saved.router.clientModel, null);
  assert.equal(saved.tariff.id, "spb-t1000");
  assert.equal(saved.tariff.periodDays, 90);
  assert.deepEqual(saved.equipment.map(item => [item.id, item.acquisitionType, item.priceRub]).sort(), [
    ["cudy-wr3000", "purchase", 3500], ["eltex-ntu-1l", "purchase", 1800],
  ]);
  assert.equal(saved.totalDueNowRub, 8600);
});

test("Совпадение цены у двух роутеров бренда требует явной модели даже с подтверждённым терминалом", async () => {
  const chat = await openChat();
  await chat.db.prepare("UPDATE routers SET raw_json=json_set(raw_json,'$.offer.price_rub',3500), offer_price_rub=3500 WHERE id='cudy-m3000'").run();
  await chat.say("СПб, Демо-улица 20, корпус 1. Беру Т-1000 на 90 дней.");
  await chat.say({type:"set_ont_mode", ontMode:"buy"});
  const old = await chat.quote();
  const choice = await chat.say("Берем Cudy за 3500 и терминал в аренду за 100 рублей.");
  assert.equal(choice.state.equipmentChangePending, true);
  assert.equal(choice.state.ontMode, "rent");
  assert.deepEqual(choice.state.selectedEquipmentIds, ["eltex-ntu-1l"]);
  const incomplete = await chat.quote();
  assert.equal(incomplete.ready, false);
  const fail = await chat.post("applications", {consent: true, customerName:"Гость", customerPhone:"+70000000001",
    idempotencyKey: "two-routers", quoteVersion: old.quoteVersion});
  assert.equal(fail.status, 409);
  assert.equal(await chat.db.prepare("SELECT count(*) AS n FROM applications").first("n"), 0);
  await chat.say("Выбираем Cudy M3000.");
  const saved = await submitCurrentSelection(chat);
  assert.equal(saved.totalDueNowRub, 6900);
  assert.deepEqual(saved.equipment.map(item => item.id).sort(), ["cudy-m3000", "eltex-ntu-1l"]);
});

test("Срок и роутер не скрывают неизвестный терминал или неверную цену терминала", async () => {
  const chat = await openChat();
  await chat.say("СПб, Демо-улица, дом 20, корпус 1. Беру Т-1000 на 90 дней.");
  await chat.say("Куплю Cudy WR3000 и терминал Eltex за 1800.");
  const old = await chat.quote();
  assert.equal(old.snapshot?.totalDueNowRub, 8600);
  for (const unresolved of ["Куплю терминал Eltex за 900 рублей.", "Куплю терминал Huawei за 1800."]) {
    await chat.say(unresolved);
    assert.equal((await chat.quote()).ready, false);
    const res = await chat.post("applications", {consent: true, customerName:"Гость", customerPhone:"+70000000001",
      idempotencyKey: "unknown-terminal", quoteVersion: old.quoteVersion});
    assert.equal(res.status, 409);
  }
  await chat.say({type:"set_ont_mode", ontMode:"rent"});
  const saved = await submitCurrentSelection(chat);
  assert.equal(saved.totalDueNowRub, 6900);
});

test("Подготовка формы с двумя предметами сделки не создаёт заявку без отправки", async () => {
  const chat = await openChat();
  await chat.say("Санкт-Петербург, Демо-улица, дом 20, корпус 1.");
  await chat.say("Нужен недорогой тариф на квартал. Не имею ни роутера, ни оптической коробочки.");
  const turn = await chat.say("Подготовьте форму на Т-250 на 90 дней, купить терминал и купить WR3000. Контакт внесу позже.");
  assert.equal(turn.actionRequired, "open_application_form");
  const quote = await chat.quote();
  assert.equal(quote.snapshot?.totalDueNowRub, 7700);
  assert.deepEqual(quote.snapshot?.equipment.map(item => item.id).sort(), ["cudy-wr3000", "eltex-ntu-1l"]);
  assert.equal(await chat.db.prepare("SELECT count(*) AS n FROM applications").first("n"), 0);
});

test("Упоминание домашней модели и справка об аренде не оплачивают оборудование", async () => {
  const chat = await openChat();
  await chat.say("СПб, Демо-улица, 20 корпус 1. Беру Т-1000 на 90 дней.");
  await chat.say("Роутер купим у вас.");
  await chat.say("Дома сейчас стоит Cudy M3000.");
  const information = await chat.say("А сколько будет стоить аренда терминала?");
  assert.equal(information.state.ontMode, null);
  assert.deepEqual(information.state.selectedEquipmentIds, []);
  const blocked = await chat.quote();
  assert.equal(blocked.ready, false);
  assert.ok(blocked.missingFields.includes("equipment_choice"));
  await chat.say("Оставлю свой роутер.");
  await chat.say({type:"set_ont_mode", ontMode:"client_has_ont"});
  const saved = await submitCurrentSelection(chat);
  assert.equal(saved.totalDueNowRub, 3300);
  assert.deepEqual(saved.equipment, []);
});

test("Терминал, заказанный до проверки адреса, доходит до сметы с выбранным способом получения", async () => {
  const chat = await openChat();
  await chat.say("Купим терминал Eltex NTU-1L за 1800 рублей.");
  await chat.say("Санкт-Петербург, Демо-улица, дом 20, корпус 1.");
  await chat.say("Оформите Т-1000 на 90 дней.");
  const saved = await submitCurrentSelection(chat);
  assert.equal(saved.totalDueNowRub, 5100);
  assert.deepEqual(saved.equipment.map(item => item.id), ["eltex-ntu-1l"]);
});

test("Разговорная смена скорости и периода сохраняет аренду и подходящий собственный роутер в SQLite", async () => {
  const chat = await openChat();
  await chat.say("Санкт-Петербург, Демо-улица, дом 20, корпус 1. Мой роутер Archer C64.");
  await chat.say({type:"select_tariff", tariffId:"spb-t250", periodDays:90});
  await chat.say({type:"keep_current_router"});
  await chat.say("Выбираю 250 на 90 дней и терминал в аренду.");
  const old = await chat.quote();
  await chat.say("Приехал сосед, он монтирует видео. Меняем на тысячу на 30 дней, аренда остаётся. Готов оформить.");
  const stale = await chat.post("applications", {consent:true, customerName:"Гость", customerPhone:"+70000000001",
    idempotencyKey:"old-speed", quoteVersion:old.quoteVersion});
  assert.equal(stale.status, 409);
  const saved = await submitCurrentSelection(chat);
  assert.deepEqual([saved.tariff.id,saved.tariff.periodDays,saved.tariff.paymentRub,saved.totalDueNowRub], ["spb-t1000",30,2000,2100]);
  assert.deepEqual(saved.equipment.map(x=>[x.id,x.acquisitionType,x.priceRub]), [["eltex-ntu-1l","rent",100]]);
  assert.equal(saved.router.keepCurrentRouter, true);
  assert.match(saved.router.clientModel ?? "", /c64/iu);
});

test("Неоднозначная или отсутствующая скорость блокирует старую форму; мысли вслух и вопрос её не изменяют", async () => {
  const chat = await openChat();
  await chat.say("Санкт-Петербург, Демо-улица, дом 20, корпус 1.");
  await chat.say({type:"select_tariff", tariffId:"spb-t250", periodDays:90});
  await chat.say({type:"set_ont_mode", ontMode:"rent"});
  const old = await chat.quote();
  for (const question of ["Если перейду на гигабит на 30 дней, сколько выйдет?", "Пока думаю, перейду на 500 на 30 дней."]) {
    await chat.say(question);
    assert.equal((await chat.quote()).quoteVersion, old.quoteVersion);
  }
  for (const instruction of ["Переключите на 500 или 1000 на месяц.", "Меняем на 750 Мбит на 30 дней."]) {
    const turn = await chat.say(instruction);
    assert.equal(turn.state.selectedPeriodDays, 90);
    assert.equal(turn.state.selectedTariffId, "spb-t250");
    assert.equal((await chat.quote()).ready, false);
    const res = await chat.post("applications", {consent:true, customerName:"Гость", customerPhone:"+70000000001",
      idempotencyKey:"ambiguous-speed", quoteVersion:old.quoteVersion});
    assert.equal(res.status, 409);
    await chat.say({type:"select_tariff", tariffId:"spb-t250", periodDays:90});
  }
  assert.equal(await chat.db.prepare("SELECT count(*) AS n FROM applications").first("n"), 0);
});

test("Срок, указанный словами рядом с названием тарифа, доходит до базы; непубликуемый срок блокирует прежнюю форму", async () => {
  const chat = await openChat();
  await chat.say("СПб, Демо-улица, дом 20 корпус 1.");
  await chat.say({type:"select_tariff",tariffId:"spb-t250",periodDays:30});
  await chat.say({type:"set_ont_mode",ontMode:"client_has_ont"});
  for (const [term, days] of [["один месяц",30],["шесть месяцев",180],["двенадцать месяцев",365],["год",365],["три месяца",90]] as const) {
    const turn = await chat.say("Хочу Т-500 на " + term + ".");
    assert.equal(turn.state.selectedPeriodDays, days);
  }
  const old = await chat.quote();
  for (const term of ["два месяца","четыре месяца","пять месяцев"]) {
    await chat.say("Хочу Т-500 на " + term + ".");
    assert.equal((await chat.quote()).ready, false);
    const res = await chat.post("applications", {consent:true, customerName:"Гость", customerPhone:"+70000000001",
      idempotencyKey:"unknown-period", quoteVersion:old.quoteVersion});
    assert.equal(res.status,409);
  }
  await chat.say("Хочу Т-500 на три месяца.");
  const saved = await submitCurrentSelection(chat);
  assert.deepEqual([saved.tariff.id,saved.tariff.periodDays,saved.totalDueNowRub], ["spb-t500",90,2850]);
});

test("Две доступные карточки с одной скоростью требуют выбора конкретного тарифа", async () => {
  const chat = await openChat();
  await chat.say("СПб, Демо-улица, дом 20 корпус 1.");
  await chat.say({type:"select_tariff", tariffId:"spb-t250", periodDays:90});
  await chat.say({type:"set_ont_mode", ontMode:"rent"});
  const old = await chat.quote();
  await chat.db.prepare("UPDATE tariffs SET download_mbps=1000, raw_json=json_set(raw_json,'$.download_mbps',1000) WHERE id='spb-t500'").run();
  const choose = await chat.say("Переведите меня на 1 гигабит на месяц.");
  assert.deepEqual(choose.cards.filter(c => c.type === "tariff").map(c => c.tariffId).sort(), ["spb-t1000","spb-t500"]);
  assert.equal(choose.state.selectedPeriodDays,90);
  assert.equal((await chat.quote()).ready,false);
  assert.equal((await chat.post("applications", {consent:true, customerName:"Гость", customerPhone:"+70000000001",
    idempotencyKey:"two-gigabit-plans", quoteVersion:old.quoteVersion})).status,409);
  await chat.say({type:"select_tariff", tariffId:"spb-t1000", periodDays:30});
  assert.equal((await submitCurrentSelection(chat)).totalDueNowRub,2100);
});

test("«С вашим новым Cudy» блокирует заявку без модели и использует ранее выбранную покупку", async () => {
  const chat = await openChat();
  await chat.say("Санкт-Петербург, улица Липовых Аллей, дом 10. Оформите Т-400 на 30 дней.");
  const old = await chat.quote();
  const request = "Нам Т-400 на 30 дней с вашим новым Cudy. Готов заполнить заявку.";
  const pending = await chat.say(request);
  assert.equal(pending.state.equipmentChangePending, true);
  assert.equal((await chat.quote()).ready,false);
  assert.match(pending.reply,/WR3000.*3500.*M3000.*4500/u);
  const wrong = await chat.post("applications", {consent:true, customerName:"Гость", customerPhone:"+70000000001",
    idempotencyKey:"missing-cudy", quoteVersion:old.quoteVersion});
  assert.equal(wrong.status,409);
  assert.equal(await chat.db.prepare("SELECT count(*) AS n FROM applications").first("n"),0);
  await chat.say("Выбираю Cudy M3000.");
  await chat.say(request);
  const other = await chat.say("Нам Т-400 на 30 дней с вашим другим Cudy. Подготовьте форму.");
  assert.equal(other.state.equipmentChangePending,true);
  assert.equal((await chat.quote()).ready,false);
  await chat.say("Выбираю Cudy M3000.");
  const saved = await submitCurrentSelection(chat);
  assert.equal(saved.totalDueNowRub,6200);
  assert.deepEqual(saved.equipment.map(e=>[e.id,e.priceRub]),[["cudy-m3000",4500]]);
});

test("Условная смета с покупкой уточняет модель и рассчитывает полную сумму отдельно от заказа", async () => {
  const chat = await openChat();
  await chat.say("Санкт-Петербург, улица Липовых Аллей, дом 10. Беру Т-400 на 30 дней.");
  const old = await chat.quote();
  const question = "Санкт-Петербург, улица Липовых Аллей, дом 10. Если взять Т-100 и купить у вас Cudy, сколько заплачу за первый месяц вместе с роутером? И сколько потом без покупки?";
  const clarify = await chat.say(question);
  assert.match(clarify.reply,/модель.*WR3000.*3500.*M3000.*4500/u);
  assert.doesNotMatch(clarify.reply,/850\s*₽/u);
  const known = await chat.say(question.replace("купить у вас Cudy,", "купить у вас Cudy WR3000,"));
  assert.match(known.reply,/4350 ₽/u);
  assert.match(known.reply,/следующий месяц — 850 ₽/u);
  assert.equal((await chat.quote()).quoteVersion,old.quoteVersion);
  assert.equal(await chat.db.prepare("SELECT count(*) AS n FROM applications").first("n"),0);
});

test("Покупка поставщика и собственный новый роутер с таким же названием не сливаются", async () => {
  const chat = await openChat();
  await chat.say("СПб, улица Липовых Аллей, дом 10. Беру Т-400 и покупаю Cudy WR3000.");
  await chat.say("Нам Т-400 на 30 дней со своим новым Cudy WR3000. Готов заполнить заявку.");
  const saved = await submitCurrentSelection(chat);
  assert.equal(saved.totalDueNowRub,1700);
  assert.equal(saved.router.keepCurrentRouter,true);
  assert.deepEqual(saved.equipment,[]);
});

test("Название бренда в форме сохраняет точную модель, ранее согласованную кнопкой", async () => {
  const chat = await openChat();
  await chat.say("Санкт-Петербург, Демо-улица, дом 20, корпус 1");
  await chat.say("Своего роутера нет, выбираю полгигабита.");
  await chat.say({type:"select_tariff",tariffId:"spb-t500",periodDays:30});
  await chat.say({type:"toggle_equipment",equipmentId:"cudy-wr3000",selected:true});
  const turn = await chat.say("Мне форму на Т-500 с оплатой раз в месяц, купить Cudy и арендовать терминал. Подписать хочу чуть позже.");
  assert.equal(turn.actionRequired,"open_application_form");
  const bill = (await chat.quote()).snapshot;
  assert.equal(bill?.totalDueNowRub,5300);
  assert.deepEqual(bill?.equipment.map(e=>[e.id,e.acquisitionType,e.priceRub]), [["cudy-wr3000","purchase",3500],["eltex-ntu-1l","rent",100]]);
  assert.equal(await chat.db.prepare("SELECT count(*) AS n FROM applications").first("n"),0);
});

test("Тариф, срок и покупка из одного сообщения сохраняются вместе в заявке", async () => {
  const chat = await openChat();
  await chat.say("Санкт-Петербург, Демо-улица, дом 10. Интернет для мамы, никакого роутера у неё сейчас нет.");
  await chat.say("Оформляйте Т-100 на месяц и покупку Cudy WR3000 заодно.");
  const saved = await submitCurrentSelection(chat);
  assert.equal(saved.tariff.id, "spb-t100");
  assert.equal(saved.tariff.periodDays, 30);
  assert.deepEqual(saved.equipment.map(e => [e.id, e.priceRub]), [["cudy-wr3000", 3500]]);
  assert.equal(saved.totalDueNowRub, 4350);
});

test("Отказ от покупки, свой роутер и годовая оплата одновременно заменяют прежнюю смету", async () => {
  const chat = await openChat();
  const first = await chat.say("Санкт-Петербург, Демо-улица, дом 10. Хочу Т-100, новый Cudy положите к нему.");
  assert.equal(first.state.equipmentChangePending, true);
  assert.deepEqual(first.state.selectedEquipmentIds, []);
  await chat.say("Ой, жена нашла наш Cudy WR3000. Убираем покупку. На 365 дней, со своим, можно оформлять.");
  const saved = await submitCurrentSelection(chat);
  assert.equal(saved.tariff.periodDays, 365);
  assert.equal(saved.tariff.paymentRub, 8400);
  assert.deepEqual(saved.equipment, []);
  assert.equal(saved.router.keepCurrentRouter, true);
  assert.match(saved.router.clientModel ?? "", /wr3000/i);
  assert.equal(saved.totalDueNowRub, 8400);
});

test("Уже согласованный платный роутер отзывается вместе со старой формой, справочный вопрос покупку не возобновляет", async () => {
  const chat = await openChat();
  await chat.say("СПб, Демо-улица, дом 10. Подключите Т-100 на месяц с покупкой Cudy M3000.");
  const old = await chat.quote();
  assert.equal(old.snapshot?.totalDueNowRub, 5350);
  await chat.say("Отмените покупку. Наш домашний Archer C64 нашли. Оставлю свой роутер, меняем срок на год.");
  await chat.say("А сколько стоит новый Cudy WR3000?");
  const stale = await chat.post("applications", { consent: true, customerName: "Гость", customerPhone: "+70000000005",
    idempotencyKey: "stale-plan", quoteVersion: old.quoteVersion });
  assert.equal(stale.status, 409);
  assert.equal(await chat.db.prepare("SELECT count(*) AS n FROM applications").first("n"), 0);
  const saved = await submitCurrentSelection(chat);
  assert.equal(saved.totalDueNowRub, 8400);
  assert.equal(saved.router.keepCurrentRouter, true);
  assert.deepEqual(saved.equipment, []);
});

test("Старую форму нельзя подать, когда покупатель ещё не выбрал один из двух сроков", async () => {
  const chat = await openChat();
  await chat.say("СПб, Демо-улица, дом 10. Беру тариф Т-100 на месяц.");
  const old = await chat.quote();
  await chat.say("Оформите заявку на 90 или 365 дней.");
  assert.equal((await chat.quote()).ready, false);
  const res = await chat.post("applications", { consent: true, customerName: "Гость", customerPhone: "+70000000005",
    idempotencyKey: "unclear-period", quoteVersion: old.quoteVersion });
  assert.equal(res.status, 409);
  assert.equal(await chat.db.prepare("SELECT count(*) AS n FROM applications").first("n"), 0);
});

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
