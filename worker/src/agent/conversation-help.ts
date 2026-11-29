import type { ChatCard, SessionState } from "../types.ts";

export function wantsCoverageForm(text: string, state: SessionState): boolean {
  const address = state.resolvedAddress;
  if (!address || state.lastCoverageRequestId ||
      !["unknown", "unavailable"].includes(address.coverageStatus) ||
      ["needs_clarification", "ambiguous_building", "multiple_matches"].includes(address.status) ||
      !state.addressInput?.house || /роутер|модем|оборудован|гаранти|как (?:провер|оформ)|не (?:хочу |надо |нужно )?(?:проверять|отправлять|оформлять)/u.test(text)) return false;
  if (state.offeredCoverageForm && /^(?:да|давайте|соглас(?:ен|на|ны)|подтверждаю|хорошо)(?:[,.!]|$)/u.test(text) &&
      !/\?|(?:^|\s)но(?:\s|$)|(?:год|дом|корпус|номер) \d/u.test(text)) return true;
  return /(?:хочу|прошу|соглас[а-я]*|нужна|нужно|готов[а-я]*|давайте|оформ[а-я]*|откр[а-я]*|переда[а-я]*|закаж[а-я]*).{0,32}(?:техпровер|проверк[ау]|проверить (?:возможность|покрытие|подключение))|(?:адрес|дом) на (?:техническую )?проверку/u.test(text);
}

export function displayedOffers(state: SessionState, cards: ChatCard[]): SessionState["displayedOffers"] {
  const address = state.resolvedAddress?.address;
  if (!address || state.resolvedAddress?.coverageStatus !== "demo_confirmed") return undefined;
  const plans = cards.filter((c): c is Extract<ChatCard, { type: "tariff" }> =>
    c.type === "tariff" && c.isAvailableForAddress && c.status === "published");
  return plans.length ? { addressId: address.id, tariffIds: plans.map(c => c.tariffId), period: plans[0].periodDays,
    periodsById: Object.fromEntries(plans.map(card => [card.tariffId, card.periodDays])) } : undefined;
}

export function chosenOffer(text: string, state: SessionState): string | null {
  const shown = state.displayedOffers;
  if (!shown || shown.addressId !== state.resolvedAddress?.address?.id) return null;
  if (state.catalogDiscussion && state.catalogDiscussion.kind !== "tariffs" && !/тариф/u.test(text)) return null;
  const choice = /^(?:я\s+)?(?:беру|выбираю|возьму|давайте|подключите|хочу)\s+(?:тариф\s+|вариант\s+)?(?:№\s*)?(первый|второй|последний|[12])(?:\s+(?:тариф|вариант|из них))?\s*[.!]?$/u.exec(text);
  if (!choice) return null;
  const index = choice[1] === "последний" ? -1 : ["второй", "2"].includes(choice[1]) ? 1 : 0;
  return shown.tariffIds.at(index) ?? null;
}

export function wantsAdviceWithoutAddress(text: string): boolean {
  return /без адреса|адрес.{0,16}(?:пока не (?:знаю|выбрал)|говорить не хочу)|(?:не хочу|боюсь)\s+(?:называть|давать|сообщать|вводить)\s+(?:свой\s+)?адрес|еще (?:только )?(?:выбираю|ищу) квартиру/u.test(text);
}

export function generalAdvice(state: SessionState): string {
  const n = state.needs;
  if (n.largeDownloads)
    return "Если часто скачиваете большие игры или рабочие файлы, более быстрый тариф сократит ожидание. Для ориентира, файл 10 ГБ при 100 Мбит/с скачивается примерно за 13 минут в идеальных условиях, при 400 Мбит/с — примерно за 3–4 минуты. Доступную скорость и цену проверю, когда будете знать адрес.";
  if (n.simultaneousCalls || n.highResVideo || n.gaming)
    return "Для звонков, просмотра кино или онлайн-игры можно начать с ориентира в 100 Мбит/с. Более высокая скорость пригодится, если несколько человек одновременно смотрят видео и скачивают большие файлы. Когда знаете дом, я смогу назвать доступные тарифы и их цены.";
  return "Для переписки и просмотра сайтов обычно хватает начальной скорости. При выборе ещё имеет значение, сколько человек будет пользоваться интернетом одновременно. Стоимость и возможность подключения зависят от дома.";
}

// Short fragments like «зачем?» refer to the last question. All context here consists
// of product IDs and workflow fields. No names, contact details or transcripts are needed.
export function explanationForQuestion(text: string, state: SessionState): string | null {
  if (/^(?:(?:а|и)\s+)?(?:зачем|для чего|почему)\s*(?:вам\s+)?(?:(?:это|мой|нужно|указывать|спрашиваете|спрашивать|знать|нужен|называть|назвать|адрес|город|улицу|номер дома|роутер|модель|сколько человек)\s*)*[?!.,]*$/u.test(text)) {
    if (state.pendingAddressField || !state.resolvedAddress?.address)
      return "Даже у соседних домов могут быть разные линии связи и тарифы. Для проверки достаточно населённого пункта, улицы и дома. Номер квартиры и телефон здесь не нужны.";
    if (state.selectedTariffId)
      return "Сверяю скорость тарифа с портами вашего роутера. Если они подходят, можно оставить свой. Модель обычно написана снизу рядом со словом Model.";
    return "Чтобы предложить подходящую скорость, важно, что происходит одновременно: один человек смотрит сериал или несколько домашних ещё созваниваются и скачивают игры.";
  }
  if (wantsAdviceWithoutAddress(text))
    return "Можно начать с общего подбора. Что важнее дома — сэкономить, смотреть ТВ и кино или быстро скачивать большие файлы? Когда определитесь с домом, проверю доступность.";
  if (/^(?:ага|да|ок(?:ей)?|хорошо|понятно|ясно|ладно|спасибо|благодарю)(?:[ .,!]*(?:спасибо|понятно|все ясно))?[ .!]*$/u.test(text) && /спасибо|благодарю/u.test(text))
    return "Пожалуйста! Если появится вопрос о тарифе или роутере, продолжим здесь.";
  return null;
}

export function clarifyUnrecognizedTurn(state: SessionState, repeat: boolean): string {
  if (repeat)
    return "Похоже, я пока не понял вопрос. Можно написать его другими словами или нажать «Оператор» вверху чата и передать вопрос сотруднику.";
  const pending = state.pendingAddressField;
  if (pending === "building")
    return "Я запутался с корпусом. Как он указан в адресе дома?";
  if (pending === "house" || (state.addressInput?.street && !state.addressInput.house))
    return "Улицу я уже учёл. Напишите номер дома, а если есть корпус — укажите и его.";
  if (pending === "street" || (state.addressInput?.locality && !state.addressInput.street))
    return "Город уже указан. Для проверки напишите название улицы, как на карте. Можно сразу добавить номер дома.";
  if (state.selectedTariffId)
    return "Что уточнить по выбранному тарифу — платёж, скорость или подойдёт ли ваш роутер?";
  if (state.resolvedAddress?.coverageStatus === "demo_confirmed")
    return "Дом уже проверен. Что для вас важнее в тарифе — цена, ТВ или скорость для работы и загрузок?";
  return "Уточните, пожалуйста, что хотите узнать: подключён ли ваш дом, сколько стоит интернет или подойдёт ли ваш роутер?";
}
