// Read only the current assistant reply, using a Russian voice provided by this device.
(() => {
  'use strict';
  const log = document.getElementById('messages');
  const controls = document.getElementById('reply-audio');
  const button = document.getElementById('listen-reply');
  const status = document.getElementById('reply-audio-status');
  if (!log || !controls || !button || !status) return;

  const speech = window.speechSynthesis;
  const supported = Boolean(speech && typeof speech.getVoices === 'function' &&
    typeof window.SpeechSynthesisUtterance === 'function');
  const plural = new Intl.PluralRules('ru');
  let latest = null;
  let reading = null;
  let waiting = null;

  function localVoice() {
    if (!supported) return null;
    let available;
    try { available = speech.getVoices(); } catch { return null; }
    const voices = available.filter(voice =>
      voice.localService === true && /^ru(?:[-_]|$)/i.test(voice.lang));
    return voices.find(voice => /pavel|павел/i.test(voice.name)) ||
      voices.find(voice => voice.default) || voices[0] || null;
  }

  function refresh() {
    controls.hidden = !latest || latest.dataset?.welcome === '1';
    button.textContent = reading || waiting ? 'Остановить озвучку' : 'Прослушать ответ';
    button.disabled = !supported || !latest;
    const voice = localVoice();
    button.title = voice ? 'Прочитать последний ответ Ская на этом устройстве' : 'Проверить доступность русского голоса на этом устройстве';
    if (!supported) status.textContent = 'Браузер не поддерживает озвучку.';
    else if (voice && !reading && !waiting) status.textContent = '';
  }

  function stop() {
    if (waiting) clearTimeout(waiting);
    waiting = null;
    const hadSpeech = Boolean(reading);
    reading = null;
    if (hadSpeech) speech.cancel();
    status.textContent = '';
    refresh();
  }

  function speechText(bubble) {
    // The answer is text directly inside the bubble. Links, sender labels and quick actions are elements.
    const answer = Array.from(bubble.childNodes)
      .filter(node => node.nodeType === Node.TEXT_NODE)
      .map(node => node.textContent).join(' ').trim();
    return answer
      .replace(/(\d)[\u00a0\u202f ]+(?=\d{3}(?!\d))/gu, '$1')
      .replace(/(\d+(?:[,.]\d+)?)\s*₽/gu, (_, number) => {
        const form = plural.select(Number(number.replace(',', '.')));
        return number + ' ' + ({one:'рубль', few:'рубля', many:'рублей', other:'рубля'}[form]);
      })
      .replace(/Мбит\s*\/\s*с/gu, 'мегабит в секунду')
      .replace(/Wi[‑–-]?Fi/gi, 'вай фай')
      .replace(/TP[‑–-]?Link/gi, 'Ти Пи Линк')
      .replace(/Archer/gi, 'Арчер')
      .replace(/\bC(?=\d{2}\b)/g, 'цэ ')
      .replace(/SkyNet/gi, 'Скайнет');
  }

  function segments(text) {
    const parts = [];
    let part = '';
    for (const word of text.split(/\s+/u)) {
      if (part && (part.length + word.length > 165 || (part.length > 65 && /[.!?…]$/u.test(part)))) {
        parts.push(part);
        part = '';
      }
      part = part ? part + ' ' + word : word;
    }
    if (part) parts.push(part);
    return parts;
  }

  function begin(voice) {
    if (waiting) clearTimeout(waiting);
    waiting = null;
    if (!latest || !voice || voice.localService !== true) return;
    const parts = segments(speechText(latest));
    if (!parts.length) return;
    const job = {index: 0, utterance: null};
    reading = job;
    status.textContent = '';
    refresh();
    function speakNext() {
      if (reading !== job) return;
      if (job.index === parts.length) {
        reading = null;
        refresh();
        return;
      }
      const line = new SpeechSynthesisUtterance(parts[job.index++]);
      line.voice = voice;
      line.lang = voice.lang;
      job.utterance = line;
      line.onend = speakNext;
      const failed = () => {
        if (reading !== job) return;
        reading = null;
        refresh();
        status.textContent = 'Не удалось воспроизвести ответ на этом устройстве.';
      };
      line.onerror = failed;
      try { speech.speak(line); } catch { failed(); }
    }
    speakNext();
  }

  button.addEventListener('click', () => {
    if (reading || waiting) { stop(); return; }
    const voice = localVoice();
    if (voice) { begin(voice); return; }
    status.textContent = 'Ищу установленный русский голос…';
    waiting = setTimeout(() => {
      waiting = null;
      const loaded = localVoice();
      if (loaded) begin(loaded);
      else {
        refresh();
        status.textContent = 'Для озвучки нужен русский голос в настройках устройства.';
      }
    }, 1000);
    refresh();
  });

  if (supported) speech.addEventListener('voiceschanged', () => {
    const voice = localVoice();
    if (waiting && voice) begin(voice);
    else refresh();
  });
  function changed() {
    const replies = log.querySelectorAll('.bubble:not(.user)');
    const next = replies.length ? replies[replies.length - 1] : null;
    if (next === latest) return;
    latest = next;
    stop();
  }
  new MutationObserver(changed).observe(log, {childList:true});
  changed();
  window.addEventListener('pagehide', stop);
  window.addEventListener('sky:show-summary', stop);
  document.getElementById('chat-form')?.addEventListener('submit', stop);
  document.getElementById('reset')?.addEventListener('click', stop);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  if (window.parent !== window) {
    new MutationObserver(() => {
      if ((reading || waiting) && document.body.classList.contains('view-summary')) stop();
    }).observe(document.body, {attributes:true, attributeFilter:['class']});
    try { window.parent.addEventListener('sky:widget-close', stop); } catch { /* Cross-origin embedding can still use the stop button. */ }
    window.addEventListener('pagehide', () => {
      try { window.parent.removeEventListener('sky:widget-close', stop); } catch { /* Parent is cross-origin. */ }
    }, {once:true});
  }
})();
