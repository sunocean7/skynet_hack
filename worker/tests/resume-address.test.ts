import assert from "node:assert/strict";
import test from "node:test";
import { handleApiRequest } from "../src/routes/api.ts";
import type { ChatTurnResult, Env, SessionState } from "../src/types.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

test("Correcting the building after a confirmed house cancels confirmed coverage at the old entrance", async () => {
  const client = await session();
  const start = await client.chat("Санкт-Петербург, Демо-улица 20, корпус 1");
  assert.equal(start.state.resolvedAddress?.coverageStatus, "demo_confirmed");
  const moved = await client.chat("Я ошиблась с корпусом. Дом остался прежний, корпус 2.");
  assert.equal(moved.state.addressInput?.house, "20");
  assert.equal(moved.state.addressInput?.building, "2");
  assert.equal(moved.state.resolvedAddress?.coverageStatus, "unknown");
  assert.equal(moved.state.selectedTariffId, null);
});

async function session(db = createApiTestDb()) {
  const env: Env = { DB: db };
  async function request(route: string, body: unknown, token = "") {
    const response = await handleApiRequest(new Request("https://fixture.test/api/" + route, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Session-Token": token },
      body: JSON.stringify(body),
    }), env);
    assert.ok(response.ok, "Unexpected HTTP status " + response.status);
    return response;
  }
  const { sessionId, sessionToken } = await (await request("session", {})).json() as {
    sessionId: string; sessionToken: string;
  };
  type Draft = { input: NonNullable<SessionState["addressInput"]>; formattedAddress: string };
  async function chat(message: string, addressDraft?: Draft | null) {
    const res = await request("chat", { sessionId, message, addressDraft }, sessionToken);
    return await res.json() as Pick<ChatTurnResult, "reply" | "state" | "cards" | "actionRequired"> & { addressDraft: Draft | null };
  }
  return {
    chat,
    async submitCoverage(addressText: string) {
      const res = await request("coverage-requests", {
        sessionId, addressText, consent: true, customerName: "Тест", customerPhone: "+70000000001", idempotencyKey: "coverage-form",
      }, sessionToken);
      return (await res.json() as { coverageRequest: { id: string } }).coverageRequest;
    },
    async say(message: string) {
      return (await chat(message)).state;
    },
    async resume() {
      const res = await request("session", { sessionId }, sessionToken);
      return (await res.json() as {state: SessionState}).state;
    },
    async persisted() {
      return env.DB.prepare("SELECT state_json FROM sessions WHERE id=?").bind(sessionId).first<string>("state_json");
    },
    async installLegacy(state: SessionState) {
      await env.DB.prepare("UPDATE sessions SET state_json=? WHERE id=?").bind(JSON.stringify(state), sessionId).run();
    },
  };
}

test("Покрытие известного дома и уточнение после вопроса о тарифе зависят от корпуса в D1", async () => {
  for (const [response, id, coverage] of [
    ["первый", "address-02", "demo_confirmed"], ["Вернёмся к дому, второй", "address-03", "unknown"],
  ]) {
    const p = await session();
    const area = await p.chat("Вы сможете интернет у нас провести?");
    assert.equal(area.actionRequired, "clarify_address");
    const addr = await p.chat("Петербург, Демо-улица д.20");
    assert.match(addr.reply, /корпус[а-я]* 1, 2/iu);
    const price = await p.chat("Сколько за Т-100?");
    assert.match(price.reply, /850/);
    assert.match(price.reply, /корпус/iu);
    assert.doesNotMatch(price.reply, /напишите город/iu);
    const finished = await p.chat(response);
    assert.equal(finished.state.resolvedAddress?.address?.id, id);
    assert.equal(finished.state.resolvedAddress?.coverageStatus, coverage);
    assert.equal(finished.state.needs.usersCount, null);
    const recall = await p.chat("По этому адресу есть интернет?");
    if (coverage === "demo_confirmed") {
      assert.match(recall.reply, /подтверждено.*20.*1/iu);
    } else assert.equal(recall.actionRequired, "open_coverage_form");
  }
});

test("Характеристики устройств и числа домашней нагрузки сохраняют проверенный дом и выбор тарифа", async () => {
  const p = await session();
  await p.chat("СПб, улица Липовых Аллей 10. Работаю из дома.");
  await p.chat("Беру Т-100");
  for (const message of [
    "Списал наклейку буквально: TP-Link TL-WR740N, версия 5. Ставили родителям. Проверите?",
    "Дома Cudy M3000 (1-Pack). На коробке 2.5G. У него именно выход для компьютера на 2500 Мбит/с или такой только вход?",
    "Планирую обновление, ревизия 4, разъёмов 3. Как понять маркировку?",
    "В квартире телевизор, приставка 2 штуки. По вечерам смотрим фильмы.",
    "Дом 120 квадратов, в гостиной 2 телевизора. Потянет мой старый Wi-Fi?",
    "Привёз из Выборга усилитель, версия 3. Как его установить?",
    "В характеристиках написано: корпус 2 килограмма, защёлки 4. На полку его можно поставить?",
  ]) {
    const turn = await p.chat(message);
    assert.equal(turn.state.resolvedAddress?.address?.id, "address-film-10", message);
    if (message.startsWith("Списал") || message.startsWith("Дома Cudy") || message.startsWith("Планирую"))
      assert.equal(turn.state.selectedTariffId, "spb-t100", message);
    assert.notEqual(turn.actionRequired, "open_coverage_form", message);
    if (message.startsWith("Списал")) assert.match(turn.reply, /TL-WR740N.*WAN.*100 Мбит/iu);
    if (message.startsWith("Дома Cudy")) assert.match(turn.reply, /WAN.*2500 Мбит.*LAN.*1000 Мбит/iu);
  }
  const moved = await p.chat("Переехал в Выборг, Демо-улица, дом 1. Версия роутера 5.");
  assert.equal(moved.state.resolvedAddress?.address?.id, "address-04");
  assert.equal(moved.state.selectedTariffId, null);
});

test("Неизвестная улица из открытого чата доходит до формы без повторного ввода и записи в сессию", async () => {
  const db = createApiTestDb();
  const p = await session(db);
  const street = await p.chat("Питер, наб. Мартовских Снегов");
  assert.match(street.reply, /не наш[её]л.*номер дома/iu);
  assert.ok(street.addressDraft);
  assert.equal(street.state.addressInput?.street, null);
  assert.doesNotMatch((await p.persisted())!, /мартовских/iu);
  const household = await p.chat("Дом сорок, корпуса нет", street.addressDraft);
  assert.equal(household.actionRequired, "open_coverage_form");
  assert.match(household.addressDraft!.formattedAddress, /Санкт-Петербург.*набережная мартовских снегов.*40.*без корпуса/iu);
  assert.doesNotMatch((await p.persisted())!, /мартовских/iu);
  const receipt = await p.submitCoverage(household.addressDraft!.formattedAddress);
  const submitted = await db.prepare("SELECT address_text FROM coverage_requests WHERE id=?").bind(receipt.id).first<string>("address_text");
  assert.equal(submitted, household.addressDraft!.formattedAddress);
});

test("Исправленный, чужой и устаревший браузерный черновик не восстанавливает адрес", async () => {
  const db = createApiTestDb();
  const p = await session(db), other = await session(db);
  const unknown = await p.chat("СПб, б-р Семи Колодцев");
  assert.ok(unknown.addressDraft);
  const modified = structuredClone(unknown.addressDraft);
  modified.input.street = "Демо-улица";
  const cross = await other.chat("дом 10", unknown.addressDraft);
  assert.equal(cross.state.addressInput?.street, null);
  const forged = await p.chat("дом 10", modified);
  assert.notEqual(forged.state.resolvedAddress?.coverageStatus, "demo_confirmed");
  const known = await p.chat("СПб, Демо-улица 10");
  assert.equal(known.addressDraft, null);
  const stale = await p.chat("По этому адресу есть интернет?", unknown.addressDraft);
  assert.equal(stale.state.resolvedAddress?.address?.id, "address-01");
  assert.equal(stale.addressDraft, null);
});

test("Отдельный номер переживает уточнение улицы, а повтор номера в другом адресе не наследует прежний дом", async () => {
  const p = await session();
  await p.chat("Дом 10");
  await p.resume();
  const full = await p.chat("СПб, ул.Липовых Аллей");
  assert.equal(full.state.resolvedAddress?.address?.id, "address-film-10");
  for (const other of ["А какой тариф на Невском, дом 10?", "А в доме 10 на Строительной, тариф какой?", "А в доме 10 в Омске?",
    "А с покрытием на Вишнёвой 10 как?", "А по адресу Омск, улица Липовых Аллей, дом 10?", "СПб, пр. Липовых Аллей, д.10"]) {
    await p.chat("СПб, ул.Липовых Аллей, 10");
    const changed = await p.chat(other);
    assert.notEqual(changed.state.resolvedAddress?.coverageStatus, "demo_confirmed", other);
  }
});

test("После слова «улица» Скай уточняет адрес и отвечает на отдельный вопрос о покрытии", async () => {
  const person = await session();
  const replies = new Set<string>();
  for (const message of ["адрес: улица", "улица"]) {
    const turn = await person.chat(message);
    replies.add(turn.reply);
    assert.match(turn.reply, /названи[ея] улицы|как называется.*улиц/iu);
    assert.match(turn.reply, /дом/iu);
    assert.ok(!turn.state.addressInput?.street);
    assert.notEqual(turn.state.resolvedAddress?.coverageStatus, "demo_confirmed");
  }
  assert.equal(replies.size, 2, "После повторного ввода нужна более конкретная подсказка");
  const coverage = await person.chat("а какие адреса доступны?");
  assert.match(coverage.reply, /покрыти|доступност|возможность подключ|провер[яьи]|зависит от дома/iu);
  assert.match(coverage.reply, /дом/iu);
  assert.doesNotMatch(coverage.reply, /липовых аллей|демо[- ]улиц/iu);
  assert.equal(coverage.cards.length, 0);
  assert.notEqual(coverage.state.resolvedAddress?.coverageStatus, "demo_confirmed");
  const address = await person.say("Санкт-Петербург, улица Липовых Аллей, дом 10, квартира.");
  assert.equal(address.resolvedAddress?.address?.id, "address-film-10");
  assert.match(address.resolvedAddress.message, /подтверж|подключ|доступ/iu);
  assert.doesNotMatch(address.resolvedAddress.message, /учебн|демо|вымышлен|стенд/iu);
});

test("Общий вопрос о зоне покрытия сохраняет проверенный дом и выбранный тариф", async () => {
  const person = await session();
  await person.say("Санкт-Петербург, улица Липовых Аллей, дом 10, квартира. Работаю из дома.");
  const selected = await person.say("Беру Т-100");
  assert.equal(selected.selectedTariffId, "spb-t100");
  const coverage = await person.chat("А какие адреса доступны?");
  assert.equal(coverage.state.resolvedAddress?.address?.id, "address-film-10");
  assert.equal(coverage.state.selectedTariffId, "spb-t100");
  assert.match(coverage.reply, /покрыти|подключ|провер/iu);
  assert.match(coverage.reply, /дом(?:[аеу]|ам|ов)?(?![а-яё])|адрес/iu);
  assert.doesNotMatch(coverage.reply, /демо[- ]улиц|в каком городе|на какой улице/iu);
});

test("Если клиент уже написал адрес вместе с вопросом о покрытии, Скай проверяет его за один ход", async () => {
  const person = await session();
  const result = await person.say("Какие адреса доступны? Мой адрес: Санкт-Петербург, улица Липовых Аллей, дом 10, квартира.");
  assert.equal(result.resolvedAddress?.address?.id, "address-film-10");
});

test("Возобновление диалога не заменяет неизвестный город одноимённой петербургской улицей", async () => {
  const person = await session();
  const first = await person.say("Город Тихореченск, Демо-улица, дом 10. Проверяю квартиру.");
  assert.notEqual(first.resolvedAddress?.coverageStatus, "demo_confirmed");
  const stored = await person.persisted();
  assert.ok(stored);
  assert.doesNotMatch(stored, /тихореченск/iu);
  const resumed = await person.resume();
  assert.notEqual(resumed.addressInput?.locality, "Санкт-Петербург");
  const corrected = await person.say("Уточнение: всё тот же дом 10, там квартира.");
  assert.notEqual(corrected.resolvedAddress?.coverageStatus, "demo_confirmed");
  assert.equal(corrected.resolvedAddress?.address, null);
  const newAddress = await person.say("Меняю адрес. Санкт-Петербург, Демо-улица, дом 10, квартира.");
  assert.equal(newAddress.resolvedAddress?.address?.id, "address-01");
});

test("Заявка техпроверки хранит город и идентификатор дома отдельно от разговорного описания квартиры", async () => {
  const db = createApiTestDb();
  const person = await session(db);
  const info = await person.chat("У нас в Выборге квартира, Демо-улица, дом 1.");
  assert.equal(info.state.addressInput?.locality, "Выборг");
  assert.equal(info.state.resolvedAddress?.address?.id, "address-04");
  assert.equal(info.state.resolvedAddress?.coverageStatus, "unknown");
  const receipt = await person.submitCoverage(info.state.resolvedAddress!.formattedAddress);
  const row = await db.prepare("SELECT address_id, address_text, reason FROM coverage_requests WHERE id=?").bind(receipt.id).first<{address_id: string; address_text: string; reason: string}>();
  assert.equal(row?.address_id, "address-04");
  assert.equal(row.reason, "unknown_coverage");
  assert.match(row!.address_text, /Выборг/u);
  assert.doesNotMatch(row!.address_text, /у нас|квартира,/iu);
});

test("Именованная деревня, которой нет в каталоге, сохраняется для техпроверки", async () => {
  const db = createApiTestDb();
  const person = await session(db);
  const info = await person.chat("Проверим частный дом. Деревня Сосновая Роща, улица Берёзовая, дом 18.");
  const address = info.addressDraft?.formattedAddress;
  assert.ok(address);
  assert.match(address, /сосновая роща/iu);
  const receipt = await person.submitCoverage(address);
  const row = await db.prepare("SELECT address_id, address_text, reason FROM coverage_requests WHERE id=?").bind(receipt.id).first<{address_id: string | null; address_text: string; reason: string}>();
  assert.equal(row?.address_id, null);
  assert.equal(row.reason, "address_not_in_db");
  assert.match(row.address_text, /сосновая роща/iu);
});

test("Вводные слова и тип жилья перед улицей не становятся населённым пунктом", async () => {
  for (const description of ["Я пока только интересуюсь", "Проверяем другую квартиру", "Квартиру"]) {
    const person = await session();
    const info = await person.chat(description + ", улица Липовых Аллей, дом 10.");
    const place = info.state.addressInput?.locality;
    assert.ok(!place || place === "Санкт-Петербург", String(place));
    assert.doesNotMatch(info.state.resolvedAddress?.formattedAddress || "", /интересуюсь|квартиру/iu);
  }
});

test("Похожее название после вопроса об улице становится предложением, а не подтверждением покрытия", async () => {
  const person = await session();
  const city = await person.chat("Питер");
  assert.match(city.reply, /улиц/iu);
  const typo = await person.chat("липовых русов");
  assert.match(typo.reply, /имели в виду.*Липовых Аллей/iu);
  assert.equal(typo.state.addressInput?.locality, "Санкт-Петербург");
  assert.equal(typo.state.addressInput?.street, null);
  assert.notEqual(typo.state.resolvedAddress?.coverageStatus, "demo_confirmed");
  assert.doesNotMatch((await person.persisted())!, /липов[а-я]* русов/iu);
  await person.resume();
  const confirmedStreet = await person.chat("Да, верно");
  assert.match(confirmedStreet.reply, /номер дома/iu);
  assert.equal(confirmedStreet.state.addressInput?.street, "улица Липовых Аллей");
  assert.notEqual(confirmedStreet.state.resolvedAddress?.coverageStatus, "demo_confirmed");
  const house = await person.say("десять");
  assert.equal(house.resolvedAddress?.address?.id, "address-film-10");
});

test("Совпадение без типа улицы берётся из текущего справочника, в том числе после перезапуска диалога", async () => {
  const db = createApiTestDb();
  await db.prepare(`INSERT INTO addresses(id, region, locality, street, house, property_type, technology, coverage_status, promo_eligibility, zone_id, normalized_key)
    SELECT ?, region, locality, ?, ?, property_type, technology, coverage_status, promo_eligibility, zone_id, 'fixture-extra-street-4' FROM addresses WHERE id=?`)
    .bind("fixture-extra-street", "бульвар Дальних Берегов", "4", "address-film-10").run();
  const person = await session(db);
  await person.say("Санкт-Петербург");
  const street = await person.chat("Дальних Берегов");
  assert.equal(street.state.addressInput?.street, "бульвар Дальних Берегов");
  assert.match(street.reply, /номер дома/iu);
  await person.resume();
  const house = await person.say("четыре");
  assert.equal(house.resolvedAddress?.address?.id, "fixture-extra-street");
  assert.equal(house.needs.usersCount, null);
});

test("Смена темы отменяет ожидаемое «да» и сохраняет введённый город", async () => {
  const person = await session();
  await person.say("Питер");
  await person.say("липовых аллеи");
  const question = await person.chat("Что такое Wi-Fi 6?");
  assert.equal(question.state.addressInput?.locality, "Санкт-Петербург");
  assert.equal(question.state.pendingAddressField, null);
  const ok = await person.say("Да");
  assert.ok(!ok.addressInput?.street);
  assert.notEqual(ok.resolvedAddress?.coverageStatus, "demo_confirmed");
});

test("Отказ от прежнего места подключения сбрасывает согласованные условия даже при смене темы", async () => {
  for (const correction of [
    "Этот адрес больше не мой, пока не хочу отправлять заявку.",
    "Я не в Петербурге, а в Выборге.",
    "Город подключения не Петербург. Хочу оператора.",
    "Уточняю адрес. Выборг или Петербург, еще выясняю.",
  ]) {
    const person = await session();
    await person.say("Санкт-Петербург, улица Липовых Аллей, дом 10, квартира.");
    const selected = await person.say("Беру Т-100");
    assert.equal(selected.selectedTariffId, "spb-t100");
    await person.say(correction);
    const fresh = await person.resume();
    assert.notEqual(fresh.resolvedAddress?.coverageStatus, "demo_confirmed", correction);
    assert.equal(fresh.selectedTariffId, null, correction);
    assert.equal(fresh.confirmed, false, correction);
    assert.equal(fresh.addressInput?.house ?? null, null, correction);
    if (correction.includes("а в Выборге")) assert.equal(fresh.addressInput?.locality, "Выборг");
  }
});

test("Вопрос о возможном переезде сохраняет текущий подбор; явный переезд проверяет новое место", async () => {
  const person = await session();
  await person.say("Санкт-Петербург, улица Липовых Аллей, дом 10, квартира.");
  await person.say("Беру Т-100");
  const later = await person.say("Если я перееду в Выборг, как изменится тариф?");
  assert.equal(later.selectedTariffId, "spb-t100");
  const moved = await person.say("Раньше жил в Петербурге, теперь в Выборге, Демо-улица, дом 1.");
  assert.equal(moved.addressInput?.locality, "Выборг");
  assert.equal(moved.resolvedAddress?.address?.id, "address-04");
  assert.equal(moved.selectedTariffId, null);
});

test("Части похожего адреса не наследуют подтверждённую улицу или город", async () => {
  for (const message of [
    "Проверить дом 10 в Москве по улице Липовых Аллей",
    "Проверить улицу Липовых Аллей в Москве, дом 10",
    "СПб, улица Липовых Аллей Северная, дом 10",
    "СПб, Демо-улица Новая, дом 10",
    "Новый адрес: Липовых Аллей, дом 10",
  ]) {
    const person = await session();
    await person.say("Санкт-Петербург, улица Липовых Аллей, дом 10.");
    const state = await person.say(message);
    assert.notEqual(state.resolvedAddress?.coverageStatus, "demo_confirmed", message);
  }
});

test("Строение дома переживает возобновление и уточнение типа жилья", async () => {
  const person = await session();
  const first = await person.say("Санкт-Петербург, Демо-улица, дом 10, строение 6, квартира.");
  assert.notEqual(first.resolvedAddress?.coverageStatus, "demo_confirmed");
  const resumed = await person.resume();
  assert.match(resumed.addressInput?.building ?? "", /(?:стр|строение).*6/i);
  const updated = await person.say("Это точно квартира, живём вдвоём.");
  assert.notEqual(updated.resolvedAddress?.coverageStatus, "demo_confirmed");
  assert.equal(updated.resolvedAddress?.address, null);
});

test("К существующему названию улицы после возобновления можно добавить только номер дома", async () => {
  const person = await session();
  await person.say("Санкт-Петербург, улица Липовых Аллей, квартира.");
  const state = await person.resume();
  assert.equal(state.addressInput?.locality, "Санкт-Петербург");
  assert.equal(state.addressInput?.street, "улица Липовых Аллей");
  assert.notEqual(state.resolvedAddress?.coverageStatus, "demo_confirmed");
  const completed = await person.say("Дом 10.");
  assert.equal(completed.resolvedAddress?.address?.id, "address-film-10");
  assert.equal((await person.resume()).resolvedAddress?.coverageStatus, "demo_confirmed");
});

test("Для разных корпусов одного дома сохраняется необходимость уточнения корпуса", async () => {
  const person = await session();
  await person.say("Санкт-Петербург, Демо-улица, дом 20, квартира.");
  const state = await person.resume();
  assert.equal(state.resolvedAddress?.status, "ambiguous_building");
  assert.equal(state.addressInput?.building, null);
  const completed = await person.say("Нашёл в договоре: корпус 1.");
  assert.equal(completed.resolvedAddress?.address?.id, "address-02");
});

test("По неизвестному городу и улице сохраняется только безопасное состояние", async () => {
  const person = await session();
  await person.say("Город Студеногорск, улица Марципановая, дом 74, квартира.");
  await person.resume();
  const stored = await person.persisted();
  assert.ok(stored);
  assert.doesNotMatch(stored, /студеногорск|марципанов/iu);
});

test("Старую неподтверждённую запись с потерянной географией нельзя автоматически превратить в подтверждение", async () => {
  const person = await session();
  const state = await person.say("Город Белопрудск, Демо-улица, дом 10, квартира.");
  assert.notEqual(state.resolvedAddress?.coverageStatus, "demo_confirmed");
  // Previous deployments could store this apparent catalogue address even though coverage was unknown.
  state.addressInput = { locality: "Санкт-Петербург", street: "Демо-улица", house: "10", property_type: "apartment" };
  await person.installLegacy(state);
  const resumed = await person.resume();
  assert.notEqual(resumed.addressInput?.locality, "Санкт-Петербург");
  const next = await person.say("Там квартира, номер дома 10.");
  assert.notEqual(next.resolvedAddress?.coverageStatus, "demo_confirmed");
  const verified = await person.say("Новый адрес: город Санкт-Петербург, Демо-улица, дом 10, квартира.");
  assert.equal(verified.resolvedAddress?.address?.id, "address-01");
});
