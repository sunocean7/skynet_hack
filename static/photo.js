(() => {
  'use strict';
  const panel = document.getElementById('router-photo');
  if (!panel) return;
  const el = (tag, text, attrs = {}) => {
    const node = document.createElement(tag);
    node.textContent = text;
    Object.assign(node, attrs);
    return node;
  };
  const input = el('input', '', { type: 'file', accept: 'image/jpeg,image/png,image/webp', ariaLabel: 'Выбрать фотографию наклейки' });
  const examples = el('div', '', { className: 'photo-examples' });
  const clearExample = el('button', 'Пример наклейки', { type: 'button' });
  const badExample = el('button', 'Стёртая модель', { type: 'button' });
  examples.append(clearExample, badExample);
  const preview = el('canvas', '', { hidden: true, ariaLabel: 'Предпросмотр выбранной наклейки' });
  const crop = el('fieldset', '', { hidden: true });
  crop.append(el('legend', 'Область со словом Model'));
  function slider(title, value) {
    const label = el('label', title);
    const range = el('input', '', { type: 'range', min: 0, max: 100, value });
    label.append(range);
    crop.append(label);
    return range;
  }
  const topLine = slider('Сверху', 0);
  const bottomLine = slider('Снизу', 100);
  const run = el('button', 'Прочитать модель', { type: 'button', hidden: true });
  const cancel = el('button', 'Убрать фото', { type: 'button', hidden: true });
  const status = el('p', 'Изображение обрабатывается в этом браузере. Можно выбрать учебный пример.');
  status.setAttribute('aria-live', 'polite');
  const accept = el('button', '', { type: 'button', hidden: true });
  panel.append(input, examples, preview, crop, run, cancel, status, accept);
  let source = null;
  let currentId = 0;
  let detected = null;
  let library;
  let pending = false;
  const names = { C50:'TP-Link Archer C50', C54:'TP-Link Archer C54', C64:'TP-Link Archer C64', CUDY_WR3000:'Cudy WR3000',
    CUDY_M3000:'Cudy M3000 (1.0)', DECO_M4:'TP-Link Deco M4', WR850N:'TP-Link TL-WR850N', WR740N:'TP-Link TL-WR740N (V5)' };

  function modelIn(text) {
    const matches = new Set();
    const normalized = text.normalize('NFKC').toUpperCase();
    const lines = normalized.split(/[\r\n]+/);
    const revision = normalized.match(/\b(?:VER(?:SION)?\.?\s*[:.]?\s*|V)(\d+(?:\.\d+)?)(?![.\d])/);
    for (const line of lines) {
      const prefix = /^\s*(?:(?:TP[ -]?LINK|CUDY)\s+)?MODEL(?:\s+(?:NO|NUMBER|NAME)\.?)?\s*[:;.-]?\s*/;
      const withLabel = prefix.test(line);
      const candidate = line.replace(prefix, '').trim();
      if (!withLabel && !/^(?:(?:TP[ -]?LINK\s+)?ARCHER\s+C\s?(?:50|54|64)|CUDY\s+WR\s?3000)\s*(?:\(\w+\))?\s*$/.test(candidate)) continue;
      const tp = /^(?:(?:TP[ -]?LINK\s+)?ARCHER[\s-]+)?C\s?(50|54|64)(?=$|\s|\()/.exec(candidate);
      if (tp) matches.add('C' + tp[1]);
      else if (/^(?:CUDY[\s-]+)?WR\s?3000(?=$|\s|\()/.test(candidate)) matches.add('CUDY_WR3000');
      else if (/^(?:CUDY[\s-]+)?M\s?3000(?=$|\s|\()/.test(candidate)) {
        if (revision && Number(revision[1]) !== 1) return null;
        matches.add('CUDY_M3000');
      }
      else if (/^(?:TP[ -]?LINK\s+)?DECO[\s-]+M4R?(?=$|\s|\()/.test(candidate)) matches.add('DECO_M4');
      else if (/^(?:TP[ -]?LINK\s+)?TL[\s-]?WR850N(?=$|\s|\()/.test(candidate)) matches.add('WR850N');
      else if (/^(?:TP[ -]?LINK\s+)?TL[\s-]?WR740N(?=$|\s|\()/.test(candidate) && revision && Number(revision[1]) === 5) matches.add('WR740N');
      else if (withLabel) return null;
    }
    return matches.size === 1 ? [...matches][0] : null;
  }
  function runtime() {
    if (!library) {
      library = new Promise((resolve, reject) => {
        if (window.Tesseract) return resolve(window.Tesseract);
        const script = document.createElement('script');
        script.src = '/ocr-assets/tesseract.min.js';
        script.onload = () => resolve(window.Tesseract);
        script.onerror = () => reject(new Error('OCR unavailable'));
        document.head.append(script);
      }).catch(error => { library = null; throw error; });
    }
    return library;
  }
  function release() {
    if (source) source.close();
    source = null;
  }
  function controls() {
    const available = !!source;
    for (const node of [preview, crop, run, cancel]) node.hidden = !available;
    run.disabled = pending;
    crop.disabled = pending;
    input.disabled = false;
    accept.hidden = !detected;
  }
  function draw() {
    if (!source) return;
    const scale = Math.min(1, 600 / source.width, 290 / source.height);
    preview.width = Math.max(1, Math.round(source.width * scale));
    preview.height = Math.max(1, Math.round(source.height * scale));
    const ctx = preview.getContext('2d');
    ctx.drawImage(source, 0, 0, preview.width, preview.height);
    const y = preview.height * Number(topLine.value) / 100;
    const bottom = preview.height * Number(bottomLine.value) / 100;
    ctx.fillStyle = 'rgba(12,35,31,0.63)';
    ctx.fillRect(0, 0, preview.width, y);
    ctx.fillRect(0, bottom, preview.width, preview.height - bottom);
    ctx.strokeStyle = '#6be9a1';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, y + 1, preview.width - 2, Math.max(1, bottom - y - 2));
  }
  function changeCrop(event) {
    let top = Number(topLine.value), bottom = Number(bottomLine.value);
    if (bottom - top < 4) {
      if (event.target === topLine) topLine.value = Math.max(0, bottom - 4);
      else bottomLine.value = Math.min(100, top + 4);
    }
    detected = null; controls(); draw();
  }
  topLine.oninput = bottomLine.oninput = changeCrop;
  async function loadPhoto(getBlob) {
    const id = ++currentId;
    release(); detected = null; pending = false; controls();
    try {
      const blob = await getBlob();
      if (!blob || blob.size > 15 * 1024 * 1024) throw new Error();
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      if (id !== currentId) { bitmap.close(); return; }
      source = bitmap;
      topLine.value = 0; bottomLine.value = 100;
      draw(); controls();
      status.textContent = 'Выделите строку с моделью и нажмите «Прочитать модель».';
    } catch {
      if (id === currentId) status.textContent = 'Не удалось открыть изображение. Подойдёт JPG, PNG или WebP до 15 МБ. Модель также можно выбрать вручную.';
    }
  }
  input.onchange = () => {
    if (input.files[0]) loadPhoto(() => Promise.resolve(input.files[0]));
  };
  function sample(file) {
    input.value = '';
    return loadPhoto(async () => {
      const response = await fetch('/static/' + file);
      if (!response.ok) throw new Error();
      return response.blob();
    });
  }
  clearExample.onclick = () => sample('demo-label.png');
  badExample.onclick = () => sample('demo-unreadable.png');
  function clear(message) {
    ++currentId; release();
    input.value = ''; preview.width = preview.height = 1;
    detected = null; pending = false; controls();
    status.textContent = message;
  }
  cancel.onclick = () => clear('Фото убрано. Можно выбрать другое или указать модель в чате.');
  run.onclick = async () => {
    if (!source || pending) return;
    const id = currentId;
    pending = true; detected = null; controls();
    status.textContent = 'Читаю надпись на этом устройстве…';
    let worker, deadline, expired = false;
    try {
      const y = Math.floor(source.height * Number(topLine.value) / 100);
      const sh = Math.max(1, Math.round(source.height * Number(bottomLine.value) / 100) - y);
      const scale = Math.min(2, 1600 / source.width, 1000 / sh);
      const canvas = el('canvas', '');
      canvas.width = Math.max(1, Math.round(source.width * scale));
      canvas.height = Math.max(1, Math.round(sh * scale));
      canvas.getContext('2d').drawImage(source, 0, y, source.width, sh, 0, 0, canvas.width, canvas.height);
      // A separate timeout also resolves worker bootstrap failures in older browsers.
      const recognize = async () => {
        const api = await runtime();
        if (id !== currentId || expired) return;
        worker = await api.createWorker('eng', 1, { workerPath:'/ocr-assets/worker.min.js',
          corePath:'/ocr-assets', langPath:'/ocr-assets', workerBlobURL:false, errorHandler: () => {} });
        if (id !== currentId || expired) { await worker.terminate(); return; }
        await worker.setParameters({ tessedit_pageseg_mode: canvas.width / canvas.height > 3.5 ? '7' : '6' });
        const {data} = await worker.recognize(canvas);
        if (id !== currentId || expired) return;
        detected = data.confidence >= 65 ? modelIn(data.text) : null;
        if (detected) {
          status.textContent = 'Похоже на ' + names[detected] + '. Сверьте с наклейкой.';
          accept.textContent = 'Подтвердить ' + names[detected];
        } else {
          status.textContent = 'Не удалось уверенно прочитать одну известную модель. Выделите строку крупнее или укажите модель вручную.';
        }
      };
      await Promise.race([recognize(), new Promise((_, reject) => {
        deadline = setTimeout(() => { expired = true; reject(new Error('OCR timeout')); }, 35000);
      })]);
    } catch {
      if (id === currentId) status.textContent = 'Локальное распознавание недоступно. Укажите модель вручную или попросите оператора проверить оборудование.';
    } finally {
      clearTimeout(deadline);
      if (worker) await worker.terminate().catch(() => {});
      if (id === currentId) { pending = false; controls(); }
    }
  };
  accept.onclick = async () => {
    const model = detected;
    if (!model || typeof window.acceptRouterPhotoModel !== 'function') return;
    accept.disabled = true;
    try {
      const result = await window.acceptRouterPhotoModel(model);
      if (result === false) throw new Error();
      clear('В расчёт передано подтверждённое название ' + names[model] + '. Фото убрано.');
    } catch {
      status.textContent = 'Расчёт изменился. Проверьте актуальный выбор и повторите подтверждение.';
    } finally { accept.disabled = false; }
  };
  window.addEventListener('sky-reset-photo', () => clear('Можно выбрать новую наклейку.'));
  controls();
})();
