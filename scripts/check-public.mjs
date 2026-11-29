import assert from "node:assert/strict";

// Exercises the published service as a visitor, stopping before the contact form.
const base = new URL(process.env.BASE_URL || "https://skynet-assistant.skynet-assistant-workspace.workers.dev");

async function fetchPublic(path, init) {
  const url = new URL(path, base);
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(25_000) });
  } catch (error) {
    const connected = error.cause?.code !== "UND_ERR_CONNECT_TIMEOUT";
    if (init.method === "POST" && connected) throw error;
    console.error("Проверка повторяет подключение к " + path);
    return fetch(url, { ...init, signal: AbortSignal.timeout(25_000) });
  }
}

async function request(path, body, session) {
  const response = await fetchPublic(path, {
    method: body ? "POST" : "GET",
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(session ? { "X-Session-Token": session.sessionToken } : {}),
    },
    body: body ? JSON.stringify(session ? { ...body, sessionId: session.sessionId } : body) : undefined,
  });
  assert.equal(response.status, path === "/api/session" ? 201 : 200, path + " returned HTTP " + response.status);
  return response.json();
}

async function visitor() {
  const session = await request("/api/session", {});
  return {
    say(message) { return request("/api/chat", { message }, session); },
    click(clientAction) { return request("/api/chat", { clientAction }, session); },
  };
}

const health = await request("/api/health");
assert.equal(health.ok, true);
for (const path of ["/", "/internet/tarify/", "/video/skay.mp4"]) {
  const response = await fetchPublic(path, { method: "HEAD" });
  assert.equal(response.status, 200, path);
  assert.match(response.headers.get("content-type") || "", path.endsWith(".mp4") ? /video\/mp4/ : /text\/html/);
}
console.log("Сайт, каталог, база и видеодемо доступны");

const dialog = await visitor();
const tv = await dialog.say("Есть ли у SkyNet ТВ и Иви?");
assert.match(tv.reply, /телеви|канал|медиа|иви/iu);
const offers = await dialog.say("А какие тарифы для них есть?");
assert.match(offers.reply, /Медиа/iu);
assert.match(offers.reply, /С домашним интернетом ТВ и Иви также есть в тарифах|Среди подходящих интернет-тарифов включение Иви сейчас не подтверждено/u);
assert.notEqual(offers.reply, tv.reply);
await dialog.say("питер");
const typo = await dialog.say("липовых русов");
assert.match(typo.reply, /Липовых Аллей/iu);
assert.notEqual(typo.state.resolvedAddress?.coverageStatus, "demo_confirmed");
await dialog.say("да");
const home = await dialog.say("10");
assert.equal(home.state.resolvedAddress?.address?.id, "address-film-10");
assert.equal(home.state.resolvedAddress.coverageStatus, "demo_confirmed");
console.log("Вопрос про ТВ, уточнение улицы и проверка дома прошли в одной сессии");

const checkout = await visitor();
await checkout.say("Санкт-Петербург, улица Липовых Аллей, дом 10. Живу один, смотрю кино. Мой роутер Cudy WR3000.");
await checkout.click({ type: "select_tariff", tariffId: "spb-t100", periodDays: 90 });
await checkout.click({ type: "keep_current_router" });
const result = await checkout.click({ type: "prepare_application" });
const quote = result.cards.find(card => card.type === "application_summary");
assert.equal(result.actionRequired, "open_application_form");
assert.equal(quote?.ready, true);
assert.ok(quote.quoteVersion);
assert.equal(quote.snapshot.tariff.id, "spb-t100");
assert.equal(quote.snapshot.tariff.paymentRub, 2400);
assert.equal(quote.snapshot.totalDueNowRub, 2400);
assert.equal(result.state.lastApplicationId, null);
console.log("В форме Т-100 на 90 дней, свой роутер, к оплате 2 400 ₽");
