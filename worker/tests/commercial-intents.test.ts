import assert from "node:assert/strict";
import test from "node:test";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { createInitialSessionState } from "../src/domain/applications.ts";
import type { ChatClientAction } from "../src/types.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

async function existingOrder() {
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: "2026-11-29" };
  let state = createInitialSessionState();
  const turn = async (input: string | ChatClientAction) => {
    const result = await runChatTurn({
      env,
      state,
      history: [],
      ...(typeof input === "string"
        ? { userMessage: input }
        : { clientAction: input }),
    });
    state = result.state;
    return result;
  };
  await turn(
    "Петербург, Демо-улица 10. Два человека, фильмы. Мой роутер Cudy WR3000.",
  );
  await turn({ type: "select_tariff", tariffId: "spb-t400", periodDays: 180 });
  return turn;
}

test("Биллинг различает замену срока и справочное сравнение двух предоплат", async () => {
  const turn = await existingOrder();
  const compare = await turn(
    "Сравните 180 дней и 90 дней по Т-400: сколько сэкономлю?",
  );
  assert.match(compare.reply, /300 ₽/);
  assert.equal(compare.state.selectedPeriodDays, 180);
  const shorter = await turn("Перейду с 180 дней на 90 дней.");
  assert.equal(shorter.state.selectedPeriodDays, 90);
  const shortest = await turn("Меняем на 30 дней вместо 90 дней.");
  assert.equal(shortest.state.selectedPeriodDays, 30);
  const inquiry = await turn("А если поменять 30 дней на 365 дней?");
  assert.equal(inquiry.state.selectedPeriodDays, 30);
  const discount = await turn(
    "Конкуренты предложили до 580 рублей. Дешевле сделаете?",
  );
  assert.equal(discount.state.selectedTariffId, "spb-t400");
  assert.equal(discount.state.selectedPeriodDays, 30);
});

test("Повтор одной просьбы заменяет ровно один роутер, вопрос о замене сохраняет корзину", async () => {
  const turn = await existingOrder();
  await turn({ type: "toggle_equipment", equipmentId: "cudy-wr3000" });
  for (const phrase of [
    "Поменяйте WR3000 на M3000.",
    "Нужен M3000 вместо WR3000.",
  ]) {
    const result = await turn(phrase);
    assert.deepEqual(result.state.selectedEquipmentIds, ["cudy-m3000"]);
  }
  const inquiry = await turn("Можно ли заменить M3000 на WR3000?");
  assert.deepEqual(inquiry.state.selectedEquipmentIds, ["cudy-m3000"]);
  const decline = await turn("Не заменяйте M3000 на WR3000.");
  assert.deepEqual(decline.state.selectedEquipmentIds, ["cudy-m3000"]);
  const unclear = await turn("Хочу заменить роутер в заказе, название забыл.");
  assert.ok(unclear.state.equipmentChangePending);
  const gated = await turn({ type: "prepare_application" });
  assert.equal(
    gated.cards.find((c) => c.type === "application_summary")?.ready,
    false,
  );
  const resolved = await turn("Cudy WR3000");
  assert.deepEqual(resolved.state.selectedEquipmentIds, ["cudy-wr3000"]);
  assert.equal(resolved.state.equipmentChangePending, false);
});

test("Известная модель остаётся при вопросе о фото, явное уточнение её отзывает", async () => {
  const turn = await existingOrder();
  await turn({ type: "keep_current_router" });
  let result = await turn("Как сфотографировать мой роутер?");
  assert.equal(result.state.routerCheck?.router?.id, "cudy-wr3000");
  assert.equal(result.state.keepCurrentRouter, true);
  result = await turn("Не помню модель роутера.");
  assert.equal(result.state.clientRouter, null);
  assert.equal(result.state.routerCheck, null);
  assert.equal(result.state.keepCurrentRouter, false);
  assert.equal(result.state.selectedTariffId, "spb-t400");
});
