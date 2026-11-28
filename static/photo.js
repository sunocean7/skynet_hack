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
  const guide = el('p', 'Переверните роутер и найдите строку ');
  guide.append(el('mark', 'Model'), '. Сфотографируйте её вместе с версией (Ver.). Закройте пароль Wi-Fi.');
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
  const leftLine = slider('Слева', 0);
  const rightLine = slider('Справа', 100);
  const run = el('button', 'Прочитать модель', { type: 'button', hidden: true });
  const cancel = el('button', 'Убрать фото', { type: 'button', hidden: true });
  const status = el('p', 'Фото останется в вашем браузере.');
  status.setAttribute('aria-live', 'polite');
  const accept = el('button', '', { type: 'button', hidden: true });
  const alternatives = el('div', '', { className: 'photo-examples', hidden: true });
  const manual = el('button', 'Ввести модель вручную', { type: 'button' });
  const manualForm = el('form', '', { hidden: true, id: 'photo-manual-entry' });
  manual.setAttribute('aria-expanded', 'false');
  manual.setAttribute('aria-controls', manualForm.id);
  const manualInput = el('input', '', { type: 'text', maxLength: 64, placeholder: 'Например, Archer C64', autocomplete: 'off', ariaLabel: 'Модель роутера с наклейки' });
  manualInput.setAttribute('list', 'photo-models');
  const modelList = el('datalist', '', { id: 'photo-models' });
  const manualSubmit = el('button', 'Подтвердить модель', { type: 'submit' });
  const manualNote = el('p', '');
  manualNote.setAttribute('role', 'status');
  manualForm.append(manualInput, modelList, manualSubmit, manualNote);
  panel.append(guide, input, examples, manual, manualForm, preview, crop, run, cancel, status, alternatives, accept);
  let source = null;
  let currentId = 0;
  let detected = null;
  let library;
  let pending = false;
  let applying = false;
  const names = { C50:'TP-Link Archer C50', C54:'TP-Link Archer C54', C64:'TP-Link Archer C64', CUDY_WR3000:'Cudy WR3000',
    CUDY_M3000:'Cudy M3000 (1.0)', DECO_M4:'TP-Link Deco M4', WR850N:'TP-Link TL-WR850N', WR740N:'TP-Link TL-WR740N (V5)' };
  for (const name of Object.values(names)) modelList.append(el('option', '', { value: name }));

  const modelField = /\bMODEL(?:\s+(?:NO|NUMBER|NAME)\.?)?\s*[:;.-]?\s*/;
  const privateField = /\b(?:SSID|PASSWORD|PASSW(?:OR)?D|PIN|NETWORK\s+KEY|WI-?FI\s+(?:NAME|KEY)|MAC|S\s*\/\s*N)\b/;
  const nextField = /\s+(?=(?:VER(?:SION)?[.:]?\s*\d|V\d|POWER\s*[:.]|INPUT\s*[:.]|MADE\s+IN\b|SSID\s*[:.]|PASSWORD\s*[:.]|S\s*\/\s*N\s*:|MAC\s*[:.]|FCC\s+ID\b))/;

  function catalogModel(value, revision) {
    const candidate = value.trim().replace(/^[|\\_~"']+\s*|\s*[|\\_~"']+$/g, '').trim()
      .replace(/\s*\((?:EU|US|RU|UK|UN|\d+\.\d+)\)\s*$/, '').trim();
    const archer = /^(?:(?:TP[ -]?LINK\s+)?ARCHER[\s-]+)?C\s?(50|54|64)$/.exec(candidate);
    if (archer) return 'C' + archer[1];
    if (/^(?:CUDY[\s-]+)?WR\s?3000$/.test(candidate)) return 'CUDY_WR3000';
    if (/^(?:CUDY[\s-]+)?M\s?3000$/.test(candidate) && revision === 1) return 'CUDY_M3000';
    if (/^(?:TP[ -]?LINK\s+)?DECO[\s-]+M4R?$/.test(candidate) &&
        (revision === null || [1, 2, 3, 4].includes(Math.floor(revision)))) return 'DECO_M4';
    if (/^(?:TP[ -]?LINK\s+)?TL[\s-]?WR850N$/.test(candidate) &&
        (revision === null || Math.floor(revision) === 2)) return 'WR850N';
    if (/^(?:TP[ -]?LINK\s+)?TL[\s-]?WR740N$/.test(candidate) && revision === 5) return 'WR740N';
    return null;
  }

  function readModel(data) {
    const lines = (data.blocks || []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines));
    const normalized = lines.map(line => line.text.normalize('NFKC').toUpperCase().trim());
    const versions = new Set();
    for (const value of normalized) {
      // A default password or network name containing "V5" is not a hardware version.
      const safe = value.split(privateField, 1)[0];
      const field = safe.match(/\bVER(?:SION)?\.?\s*[:.]?\s*(\d+(?:\.\d+)?)(?![.\d])/) ||
        ((modelField.test(safe) || /^V\d/.test(safe)) && safe.match(/\bV(\d+(?:\.\d+)?)(?![.\d])/)) ||
        safe.match(/\b(?:M\s?3000|TL[\s-]?WR740N)\s+\((\d+\.\d+)\)/);
      if (field) versions.add(Number(field[1]));
    }
    if (versions.size > 1) return { model: null, blocked: true };
    const revision = versions.size ? [...versions][0] : null;
    const seen = new Set();
    const strongModels = new Set();
    const legible = new Set();
    let precedingPrivateField = false;
    for (const line of lines) {
      const value = line.text.normalize('NFKC').toUpperCase().trim();
      const field = modelField.exec(value);
      const privatePrefix = privateField.test(field ? value.slice(0, field.index) : value);
      const bare = !field && !privatePrefix && !precedingPrivateField &&
        /^(?:(?:TP[ -]?LINK\s+)?(?:ARCHER\s+C|DECO[\s-]+M|TL[\s-]?WR)|CUDY\s+(?:WR|M))/.test(value);
      precedingPrivateField = privatePrefix;
      if ((!field || privatePrefix) && !bare) continue;
      const after = field ? value.slice(field.index + field[0].length) : value;
      // A frame edge can become a pipe or slash. Letters and SKU suffixes must still match exactly.
      const model = catalogModel(after.split(nextField, 1)[0], revision);
      if (model) {
        seen.add(model);
        if (line.confidence >= 40) legible.add(model);
        if (line.confidence >= 65) strongModels.add(model);
      } else if (field && line.confidence >= 65) {
        // A second explicit but unsupported model (or revision) must prevent guessing.
        return { model: null, blocked: true };
      }
    }
    return { model: seen.size === 1 && strongModels.size === 1 ? [...strongModels][0] : null,
      candidates: [...legible], blocked: seen.size > 1 };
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
  function resetReading() {
    detected = null;
    alternatives.replaceChildren();
    alternatives.hidden = true;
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
    const bounds = selection(preview.width, preview.height);
    ctx.fillStyle = 'rgba(12,35,31,0.63)';
    ctx.beginPath();
    ctx.rect(0, 0, preview.width, preview.height);
    ctx.rect(bounds.x, bounds.y, bounds.width, bounds.height);
    ctx.fill('evenodd');
    ctx.strokeStyle = '#6be9a1';
    ctx.lineWidth = 2;
    ctx.strokeRect(bounds.x + 1, bounds.y + 1, Math.max(1, bounds.width - 2), Math.max(1, bounds.height - 2));
  }
  function selection(width, height) {
    const x = Math.floor(width * Number(leftLine.value) / 100);
    const y = Math.floor(height * Number(topLine.value) / 100);
    return { x, y, width: Math.max(1, Math.round(width * Number(rightLine.value) / 100) - x),
      height: Math.max(1, Math.round(height * Number(bottomLine.value) / 100) - y) };
  }
  function changeCrop(event) {
    const vertical = event.target === topLine || event.target === bottomLine;
    const [start, end] = vertical ? [topLine, bottomLine] : [leftLine, rightLine];
    if (Number(end.value) - Number(start.value) < 4) {
      if (event.target === start) start.value = Math.max(0, Number(end.value) - 4);
      else end.value = Math.min(100, Number(start.value) + 4);
    }
    resetReading(); controls(); draw();
  }
  for (const range of [topLine, bottomLine, leftLine, rightLine]) range.oninput = changeCrop;
  async function loadPhoto(getBlob) {
    const id = ++currentId;
    release(); resetReading(); pending = false; controls();
    try {
      const blob = await getBlob();
      if (!blob || blob.size > 15 * 1024 * 1024) throw new Error();
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      if (id !== currentId) { bitmap.close(); return; }
      source = bitmap;
      topLine.value = 0; bottomLine.value = 100; leftLine.value = 0; rightLine.value = 100;
      draw(); controls();
      status.textContent = 'Нажмите «Прочитать модель». Выделите строку с моделью, если полную наклейку прочитать не удалось.';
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
    resetReading(); pending = false; controls();
    manualForm.hidden = true; manual.setAttribute('aria-expanded', 'false');
    manualInput.value = ''; manualNote.textContent = '';
    status.textContent = message;
  }
  cancel.onclick = () => clear('Фото убрано. Можно выбрать другое или указать модель в чате.');
  panel.closest('details').addEventListener('toggle', event => {
    if (event.target.open) runtime().catch(() => {});
  });
  run.onclick = async () => {
    if (!source || pending) return;
    const id = currentId;
    pending = true; resetReading(); controls();
    status.textContent = 'Читаю надпись на этом устройстве…';
    let worker, deadline, expired = false;
    const slowNotice = setTimeout(() => {
      if (id === currentId && pending) status.textContent = 'Первое чтение может занять время. Можно уже ввести модель вручную.';
    }, 6000);
    try {
      const bounds = selection(source.width, source.height);
      const scale = Math.min(2, 1600 / bounds.width, 1000 / bounds.height);
      const canvas = el('canvas', '');
      canvas.width = Math.max(1, Math.round(bounds.width * scale));
      canvas.height = Math.max(1, Math.round(bounds.height * scale));
      canvas.getContext('2d').drawImage(source, bounds.x, bounds.y, bounds.width, bounds.height,
        0, 0, canvas.width, canvas.height);
      // A separate timeout also resolves worker bootstrap failures in older browsers.
      const recognize = async (onWorkerError) => {
        const api = await runtime();
        if (id !== currentId || expired) return;
        worker = await api.createWorker('eng', 1, { workerPath:'/ocr-assets/worker.min.js',
          corePath:'/ocr-assets', langPath:'/ocr-assets', workerBlobURL:false, errorHandler: onWorkerError });
        if (id !== currentId || expired) { await worker.terminate(); return; }
        // Trust the confidence of the model line. Barcodes and certification marks degrade the page average.
        const singleLine = canvas.width / canvas.height > 8;
        const modes = singleLine ? ['7'] : ['6', canvas.width / canvas.height > 3 ? '7' : '11'];
        const candidates = new Set();
        for (const mode of modes) {
          await worker.setParameters({ tessedit_pageseg_mode: mode });
          const {data} = await worker.recognize(canvas, {}, { blocks: true });
          if (id !== currentId || expired) return;
          const reading = readModel(data);
          if (reading.blocked && !reading.candidates) {
            candidates.clear();
            break;
          }
          for (const model of reading.candidates) candidates.add(model);
          if (reading.model && candidates.size === 1) detected = reading.model;
          if (detected || reading.blocked || candidates.size > 1) break;
        }
        if (candidates.size === 2) {
          for (const model of candidates) {
            const choice = el('button', 'У меня ' + names[model], { type: 'button' });
            choice.onclick = () => applyModel(model);
            alternatives.append(choice);
          }
          alternatives.hidden = false;
        }
        if (detected) {
          status.textContent = 'Похоже на ' + names[detected] + '. Сверьте с наклейкой.';
          accept.textContent = 'Подтвердить ' + names[detected];
        } else if (!alternatives.hidden) {
          status.textContent = 'Не удалось уверенно выбрать одну модель. Сверьте цифры в строке Model и нажмите своё название.';
        } else {
          status.textContent = 'Не удалось уверенно прочитать одну известную модель. Выделите строку крупнее или укажите модель вручную.';
        }
      };
      await new Promise((resolve, reject) => {
        deadline = setTimeout(() => reject(new Error('OCR timeout')), 75000);
        recognize(reject).then(resolve, reject);
      });
    } catch {
      if (id === currentId) status.textContent = 'Локальное распознавание недоступно. Укажите модель вручную или попросите оператора проверить оборудование.';
    } finally {
      expired = true;
      clearTimeout(deadline); clearTimeout(slowNotice);
      if (id === currentId) { pending = false; controls(); }
      if (worker) await worker.terminate().catch(() => {});
    }
  };
  async function applyModel(model) {
    if (!Object.hasOwn(names, model) || applying || typeof window.acceptRouterPhotoModel !== 'function') return;
    const id = currentId;
    const hadPhoto = !!source;
    applying = true; accept.disabled = manualSubmit.disabled = true;
    try {
      const result = await window.acceptRouterPhotoModel(model);
      if (result === false) throw new Error();
      if (id === currentId) {
        const details = document.getElementById('photo-details');
        const returnFocus = details.open && details.contains(document.activeElement);
        clear('Модель в подборе: ' + names[model] + '.' + (hadPhoto ? ' Фото убрано.' : ''));
        details.open = false;
        if (returnFocus) details.querySelector('summary').focus();
      }
    } catch {
      if (id === currentId) status.textContent = 'Не удалось обновить подбор. Проверьте связь и повторите подтверждение.';
    } finally { applying = false; accept.disabled = manualSubmit.disabled = false; }
  }
  accept.onclick = () => applyModel(detected);
  manual.onclick = () => {
    manualForm.hidden = !manualForm.hidden;
    manual.setAttribute('aria-expanded', String(!manualForm.hidden));
    if (!manualForm.hidden) manualInput.focus();
  };
  manualForm.onsubmit = async event => {
    event.preventDefault();
    const value = manualInput.value.normalize('NFKC').trim().toUpperCase();
    if (!value || applying) return;
    const name = value.replace(/^MODEL(?:\s+(?:NO\.?|NUMBER|NAME))?\s*:\s*/, '');
    const revision = name.match(/(?:\s+(?:VER(?:SION)?\.?\s*[:.]?\s*|V\s*)|\s*\(V?)(\d+(?:\.\d+)?)\)?$/);
    const model = catalogModel(revision ? name.slice(0, revision.index) : name, revision ? Number(revision[1]) : null);
    if (model) { await applyModel(model); return; }
    applying = true;
    manualSubmit.disabled = true;
    try {
      const saved = await window.acceptRouterPhotoModel('UNKNOWN');
      manualNote.textContent = saved
        ? 'Этой модели или версии пока нет в справочнике. В подборе модель отмечена как неизвестная. Сверьте надпись или уточните её у специалиста.'
        : 'Не удалось обновить подбор. Повторите подтверждение модели.';
    } finally { applying = false; manualSubmit.disabled = false; }
  };
  manualInput.oninput = () => { manualNote.textContent = ''; };
  window.addEventListener('sky-reset-photo', () => clear('Можно выбрать новую наклейку.'));
  controls();
})();
