const names = { C50:'TP-Link Archer C50', C54:'TP-Link Archer C54', C64:'TP-Link Archer C64', CUDY_WR3000:'Cudy WR3000',
  CUDY_M3000:'Cudy M3000 (1.0)', DECO_M4:'TP-Link Deco M4', WR850N:'TP-Link TL-WR850N', WR740N:'TP-Link TL-WR740N (V5)' };

const modelField = /\bMODEL(?:\s+(?:NO|NUMBER|NAME)\.?)?\s*[:;.-]?\s*/;
const privateField = /\b(?:SSID|PASSWORD|PASSW(?:OR)?D|PIN|NETWORK\s+KEY|WI-?FI\s+(?:NAME|KEY)|MAC|S\s*\/\s*N)\b/;
const nextField = /\s+(?=(?:VER(?:SION)?[.:]?\s*\d|V\d|POWER\s*[:.]|INPUT\s*[:.]|MADE\s+IN\b|SSID\s*[:.]|PASSWORD\s*[:.]|S\s*\/\s*N\s*:|MAC\s*[:.]|FCC\s+ID\b))/;

function catalogModel(value, revision) {
  const candidate = value.trim().replace(/^[|\\_~"']+\s*|\s*[|\\_~"']+$/g, '').trim()
    .replace(/\s*\((?:EU|US|RU|UK|UN|\d+\.\d+)\)\s*$/, '').trim();
  const archer = /^(?:(?:TP[ -]?LINK\s+)?ARCHER[\s-]+)?C\s?(50|54|64)$/.exec(candidate);
  if (archer) return 'C' + archer[1];
  if (/^(?:CUDY[\s-]+)?WR\s?3000$/.test(candidate) &&
      (revision === null || ["1", "1.0", "2", "2.0"].includes(revision))) return 'CUDY_WR3000';
  if (/^(?:CUDY[\s-]+)?M\s?3000$/.test(candidate) && ["1", "1.0"].includes(revision)) return 'CUDY_M3000';
  if (/^(?:TP[ -]?LINK\s+)?DECO[\s-]+M4R?$/.test(candidate) &&
      (revision === null || [1, 2, 3, 4].includes(Math.floor(revision)))) return 'DECO_M4';
  if (/^(?:TP[ -]?LINK\s+)?TL[\s-]?WR850N$/.test(candidate) &&
      (revision === null || Math.floor(revision) === 2)) return 'WR850N';
  if (/^(?:TP[ -]?LINK\s+)?TL[\s-]?WR740N$/.test(candidate) && ["5", "5.0"].includes(revision)) return 'WR740N';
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
    if (field) versions.add(field[1]);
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
    candidates: [...legible], blocked: seen.size > 1, revision };
}

function modelName(model, revision) {
  if (!model) return null;
  const base = names[model];
  if (!revision || model === "CUDY_M3000" || model === "WR740N") return base;
  return base + " v" + revision;
}

let library;

function loadLibrary() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (!library) {
    library = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/ocr-assets/tesseract.min.js";
      script.onload = () => resolve(window.Tesseract);
      script.onerror = () => {
        script.remove();
        library = undefined;
        reject(new Error("Не удалось загрузить распознавание."));
      };
      document.head.append(script);
    });
  }
  return library;
}

export function manualRouterModel(text) {
  const name = text.normalize("NFKC").trim().toUpperCase()
    .replace(/^MODEL(?:\s+(?:NO\.?|NUMBER|NAME))?\s*:\s*/, "");
  const revision = name.match(/(?:\s+(?:VER(?:SION)?\.?\s*[:.]?\s*|V\s*)|\s*\(V?)(\d+(?:\.\d+)?)\)?$/);
  const version = revision?.[1] ?? null;
  const model = catalogModel(revision ? name.slice(0, revision.index) : name, version);
  return modelName(model, version);
}

export async function readRouterLabel(file, signal) {
  signal.throwIfAborted();
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 15 * 1024 * 1024) {
    throw new Error("Выберите JPG, PNG или WebP до 15 МБ.");
  }
  let worker;
  let finished = false;
  let deadline;
  let abort;
  const cancel = () => abort(new DOMException("Фото заменено", "AbortError"));

  async function recognize(fail) {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const canvas = document.createElement("canvas");
    try {
      if (finished || signal.aborted) return null;
      const scale = Math.min(2, 1600 / bitmap.width, 1000 / bitmap.height);
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    } finally {
      bitmap.close();
    }
    const api = await loadLibrary();
    if (finished || signal.aborted) return null;
    const created = await api.createWorker("eng", 1, {
      workerPath: "/ocr-assets/worker.min.js", corePath: "/ocr-assets", langPath: "/ocr-assets",
      workerBlobURL: false, errorHandler: fail,
    });
    if (finished || signal.aborted) {
      await created.terminate();
      return null;
    }
    worker = created;
    const ratio = canvas.width / canvas.height;
    const modes = ratio > 8 ? ["7"] : ["6", ratio > 3 ? "7" : "11"];
    const candidates = new Set();
    for (const mode of modes) {
      await created.setParameters({ tessedit_pageseg_mode: mode });
      if (finished || signal.aborted) return null;
      const { data } = await created.recognize(canvas, {}, { blocks: true });
      if (finished || signal.aborted) return null;
      const result = readModel(data);
      if (result.blocked) return null;
      for (const model of result.candidates) candidates.add(model);
      if (candidates.size > 1) return null;
      if (result.model) return modelName(result.model, result.revision);
    }
    return null;
  }

  try {
    return await new Promise((resolve, reject) => {
      abort = reject;
      signal.addEventListener("abort", cancel, { once: true });
      deadline = setTimeout(() => reject(new Error("Распознавание заняло слишком долго.")), 60000);
      recognize(reject).then(resolve, reject);
    });
  } finally {
    finished = true;
    clearTimeout(deadline);
    signal.removeEventListener("abort", cancel);
    if (worker) void worker.terminate().catch(() => {});
  }
}
