const assert = require("node:assert/strict");
const test = require("node:test");

const lexicon = import("../delivery/cloud/lexicon.mjs");

test("sends only fixed dictionary indices, preserving negation and who owns the router", async () => {
  const {encodeTerms, words} = await lexicon;
  for (const sentence of [
    "Я веду занятия онлайн и ученики видят мой экран.",
    "У устройства мигают огоньки",
    "Это не мой Archer С54, у меня C64!",
    "Хочу понять, сколько платить за интернет?",
    "Что уйдет из кошелька в первый день?",
  ]) {
    const values = encodeTerms(sentence);
    assert.ok(Array.isArray(values), sentence);
    assert.ok(values.every(i => Number.isInteger(i) && i >= 0 && i < words.length));
  }
  assert.equal(words[encodeTerms("С54")[0]], "c54");
  assert.deepEqual(encodeTerms("МОЁ"), encodeTerms("мое"));
  assert.notDeepEqual(encodeTerms("мой роутер"), encodeTerms("не мой роутер"));
});

test("a single unknown term, private identifier, number or unsupported character vetoes the entire turn", async () => {
  const {encodeTerms} = await lexicon;
  for (const input of [
    "Я веду занятия онлайн. Меня зовут Андрей", "Иванов Иван Иванович", "Мой адрес Литейный проспект",
    "Хочу интернет в квартире 38", "+7 (900) 555-01-08", "8 900 555 01 08", "9.0.0.5.5.5",
    "моя почта me@example.org", "мой @handle", "https://example.org", "мой паспорт",
    "хочу интернет 📸", "C540", "c54/64", "У меня C54. Еще взбодрите бурундука",
    "подключить 900", "мой роутер ОДИН два три четыре", "один, один, один", ".,!!!", null, {}, "",
  ]) assert.equal(encodeTerms(input), null, String(input));
});

test("the outgoing turn is bounded without silently truncating", async () => {
  const {encodeTerms} = await lexicon;
  assert.equal(encodeTerms("я ".repeat(96)).length, 96);
  assert.equal(encodeTerms("я ".repeat(97)), null);
  assert.equal(encodeTerms("а".repeat(601)), null);
});
