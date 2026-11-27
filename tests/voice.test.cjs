const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '../static/voice.js'), 'utf8');
const russian = {name: 'Installed Russian', lang: 'ru-RU', localService: true};
const remote = {name: 'Russian online', lang: 'ru-RU', localService: false};
const english = {name: 'Installed English', lang: 'en-US', localService: true};

function fixture(voices, supported = true) {
  const window = new EventTarget();
  window.parent = window;
  const doc = new EventTarget();
  const elements = Object.fromEntries(['messages','reply-audio','listen-reply','reply-audio-status']
    .map(id => [id, Object.assign(new EventTarget(), {textContent: ''})]));
  doc.getElementById = id => elements[id];
  const calls = [];
  let cancels = 0;
  const speech = Object.assign(new EventTarget(), {
    getVoices: () => voices,
    speak: utterance => calls.push(utterance),
    cancel: () => { cancels++; },
  });
  class Utterance { constructor(text) { this.text = text; } }
  window.speechSynthesis = supported ? speech : undefined;
  window.SpeechSynthesisUtterance = Utterance;
  let observed;
  class Observer {
    constructor(action) { this.action = action; }
    observe() { observed = this.action; }
  }
  let answers = [];
  elements.messages.querySelectorAll = selector => {
    assert.equal(selector, '.bubble:not(.user)');
    return answers;
  };
  vm.runInNewContext(source, {window, document:doc, Node:{TEXT_NODE:3}, MutationObserver:Observer,
    SpeechSynthesisUtterance:Utterance, Intl, setTimeout, clearTimeout});
  function answer(text) {
    answers = [...answers, {childNodes:[{nodeType:1, textContent:'Скай'},
      {nodeType:3, textContent:text}, {nodeType:1, textContent:'Ссылка на источник'}]}];
    observed();
  }
  const button = elements['listen-reply'];
  return {answer, button, calls, speech, status:elements['reply-audio-status'],
    click:() => button.dispatchEvent(new Event('click')), cancelled:() => cancels};
}

test('reads just assistant text on request and preserves monetary meaning', () => {
  const app = fixture([remote, english, russian]);
  app.answer('Archer C64 подходит. Первый платёж 1 800 ₽, предел 100 Мбит/с.');
  assert.equal(app.calls.length, 0);
  app.click();
  assert.equal(app.calls.length, 1);
  const spoken = app.calls[0];
  assert.equal(spoken.voice, russian);
  assert.equal(spoken.text, 'Арчер цэ 64 подходит. Первый платёж 1800 рублей, предел 100 мегабит в секунду.');
  assert.equal(app.button.textContent, 'Остановить озвучку');
  spoken.onend();
  assert.equal(app.button.textContent, 'Прослушать ответ');
});

test('a new reply or manual stop cancels playback and invalidates queued chunks', () => {
  const app = fixture([russian]);
  app.answer('Длинное предложение для проверки очереди озвучки. '.repeat(9));
  app.click();
  const old = app.calls[0];
  app.answer('Ответ на уточнение.');
  old.onend();
  assert.equal(app.cancelled(), 1);
  assert.equal(app.calls.length, 1);
  app.click();
  app.click();
  assert.equal(app.cancelled(), 2);
  assert.equal(app.button.textContent, 'Прослушать ответ');
});

test('an online Russian voice and local non-Russian voice cannot be used', async () => {
  const app = fixture([remote, english]);
  app.answer('Уточните дом.');
  app.click();
  await new Promise(resolve => setTimeout(resolve, 1040));
  assert.equal(app.calls.length, 0);
  assert.match(app.status.textContent, /нужен русский голос/);
});

test('a local voice that arrives after a click can start that pending request', () => {
  const voices = [];
  const app = fixture(voices);
  app.answer('Готово.');
  app.click();
  voices.push(russian);
  app.speech.dispatchEvent(new Event('voiceschanged'));
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].voice, russian);
  app.calls[0].onerror();
  assert.equal(app.button.textContent, 'Прослушать ответ');
  assert.match(app.status.textContent, /Не удалось воспроизвести/);
});

test('browsers without speech synthesis retain text and explain availability', () => {
  const app = fixture([], false);
  app.answer('Текст ответа.');
  assert.equal(app.button.disabled, true);
  assert.match(app.status.textContent, /не поддерживает/);
});
