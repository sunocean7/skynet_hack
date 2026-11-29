import assert from "node:assert/strict";
import test from "node:test";
import { normalizePhrase, readAddress } from "../src/agent/language.ts";
import { resolveAddress } from "../src/domain/address.ts";
import { applyAddressToSessionState, createInitialSessionState } from "../src/domain/applications.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

test("Service location keeps compound house identifiers and distinguishes corpus from structure", async () => {
  const db = createApiTestDb();
  for (const [message, expectedHouse] of [
    ["СПб, Демо-улица, дом сорок два", "42"],
    ["СПб, Демо-улица, дом двадцать три дробь семь", "23/7"],
    ["СПб, Демо-улица, дом номер десять, лит. В", "10в"],
    ["СПб, Демо-улица, дом № 10", "10"],
  ]) {
    const input = readAddress(normalizePhrase(message), createInitialSessionState());
    assert.equal(input?.house, expectedHouse, message);
  }
  for (const message of [
    "В Мурманске на Демо-улице, дом 10",
    "Санкт-Петербург, Демо-улица, 20, строение 1",
    "Санкт-Петербург, Демо-улица, дом 10, литер Ж",
    "Санкт-Петербург, улица Липовых Аллей, 10 или Демо-улица, дом 10",
    "Санкт-Петербург, улица Липовых Аллей 10 или дом 71?",
  ]) {
    const input = readAddress(normalizePhrase(message), createInitialSessionState());
    assert.ok(input, message);
    assert.notEqual((await resolveAddress(db, input)).coverageStatus, "demo_confirmed", message);
  }
});

test("A withdrawn address invalidates a prior selection; household size alone is not a house number", async () => {
  const db = createApiTestDb();
  const old = readAddress(normalizePhrase("В городе Санкт-Петербурге на Демо-улице, в доме десять. Дома четыре человека."), createInitialSessionState());
  assert.ok(old);
  const found = await resolveAddress(db, old);
  assert.equal(found.address?.id, "address-01");
  const state = { ...applyAddressToSessionState(createInitialSessionState(), old, found), selectedTariffId:"spb-t100" };
  for (const message of [
    "Забудьте предыдущий адрес, я еще выбираю квартиру.",
    "Прежний адрес уже неактуален.",
    "Сначала указал Демо-улицу, дом 10. Новый адрес: Садовая улица, дом 13.",
  ]) {
    const input = readAddress(normalizePhrase(message), state);
    assert.ok(input, message);
    const fresh = applyAddressToSessionState(state, input, await resolveAddress(db, input));
    assert.notEqual(fresh.resolvedAddress?.coverageStatus, "demo_confirmed", message);
    assert.equal(fresh.selectedTariffId, null, message);
  }
});

test("An ordinal can specify a single building before a follow-up question; a choice cannot", async () => {
  const db = createApiTestDb();
  const initial = createInitialSessionState();
  const old = readAddress(normalizePhrase("СПб, Демо-улица, дом 20"), initial)!;
  const state = { ...applyAddressToSessionState(initial, old, await resolveAddress(db, old)), pendingAddressField: "building" as const };
  for (const [message, building] of [
    ["Второй корпус. Можно уже выбрать интернет?", "2"],
    ["Корпус первый, Санкт-Петербург", "1"],
    ["В третьем корпусе.", "3"],
  ]) {
    const next = readAddress(normalizePhrase(message), state);
    assert.equal(next?.house, "20", message);
    assert.equal(next?.building, building, message);
  }
  for (const message of ["Первый или второй корпус", "Корпус второй либо первый", "Не второй корпус"]) {
    assert.ok(!readAddress(normalizePhrase(message), state)?.building, message);
  }
  for (const [message, house] of [
    ["СПб, Демо-улица, двадцать первый дом.", "21"],
    ["СПб, на Демо-улице 10: нужен интернет.", "10"],
  ]) assert.equal(readAddress(normalizePhrase(message), initial)?.house, house, message);
});
