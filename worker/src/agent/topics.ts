export const TOPICS = {
  coverage: {
    match: /покрыти|техвозмож|подключен[а-я]* дом|провед[а-я]* интернет|район/,
    query: "территория адрес тип объекта подключение",
  },
  plans: {
    match: /тариф|тарифный план|мегабит|мбит|скорост/,
    query: "тариф скорость интернет",
  },
  price: {
    match:
      /цен[аеуы]|стоимост|плат[еёи]|сколько стоит|доплат|предоплат|месяц|дешевле|сэконом/,
    query: "платёж период предоплата стоимость",
  },
  promotion: {
    match: /акци|промо|скидк|первый взнос/,
    query: "акции срок подключения условия после акции",
  },
  equipment: {
    match:
      /роутер|маршрутизатор|коробоч|наклейк|антенн|модем|порт|[wв][iи][ -]?[fф][iи]|вай.?фа/,
    query: "совместимый роутер абонента бесплатная настройка",
  },
  ont: {
    match: /(?:^|[^a-z])(?:g?pon|ont)(?![a-z])|терминал|оптоволок|оптическ/,
    query: "Eltex NTU-1L GPON терминал",
  },
  tv: {
    match: /канал|телевиз|тв|иви|ivi|подписк/,
    query: "телевидение ТВ Иви подписка",
  },
  operator: {
    match: /оператор|сотрудник|телефон поддерж|человек из поддерж/,
    query: "контакт центр круглосуточно",
  },
  visit: {
    match: /(?:дат[ау]|врем[яени]|срок|когда|скоро|выходны[ех]).{0,30}(?:монтаж|мастер|установ|приед|визит)|(?:мастер|монтажник).{0,25}(?:прие[дз]|придет|когда)|(?:монтаж|установк[ау]|визит|подключ(?:ите|ить|ат|ат ли)).{0,25}(?:завтра|сегодня|на выходных|до (?:\d|десяти|обеда|вечера)|к (?:утру|вечеру|понедельнику|пятнице))|(?:завтра|сегодня|через сколько).{0,24}(?:подключ|установ|монтаж|мастер)/u,
    query: "согласование времени подключения монтаж",
  },
  receipt: {
    match: /(?:номер|статус|судьба) (?:мо[ейг]+ )?(?:заявк|обращени|заказ)|(?:заявк|обращени).{0,15}(?:отправлен|сохранил[а-я]*|принят)/u,
    query: "номер обращения подтверждение заявки",
  },
  subscriber: {
    match: /баланс|задолженност|личн[а-я]* кабинет|лицев[а-я]+ счет/u,
    query: "контакт центр личный кабинет договор",
  },
} as const;

export type Topic = keyof typeof TOPICS;
export function topicSignals(text: string): Topic[] {
  return (Object.keys(TOPICS) as Topic[]).filter((topic) =>
    TOPICS[topic].match.test(text),
  );
}

// The embedding service receives fixed, public catalogue words. Private query text stays in the Worker.
export function publicSearchQuery(text: string): string {
  const words = topicSignals(text.toLowerCase()).map((topic) =>
    String(TOPICS[topic].query),
  );
  for (const [pattern, term] of [
    [/wr3000/i, "Cudy WR3000"],
    [/ntu-1l/i, "Eltex NTU-1L"],
    [/deco m4/i, "TP-Link Deco M4"],
    [/кантри/i, "Кантри"],
  ] as const) {
    if (pattern.test(text)) words.push(term);
  }
  return words.join(" ");
}

const INTENT_HINTS = {
  lower_cost: /сэконом|подешев|дешевле|не переплач|меньше платить/,
  premium_cost: /доплат|дороже|переплат|дорог/,
  compare: /сравн|разниц|отлич|лучше|или/,
  definition: /что значит|что такое|расшифр|объясн|зачем нужен/,
  after_promotion:
    /после.{0,12}(?:акци|скидк|промо)|(?:акци|скидк).{0,12}(?:законч|истеч)/,
  initial_payment:
    /при подключении|активаци|перв[ыа-я ]{1,8}(?:платеж|взнос|оплат)/,
  existing_equipment: /сво[йеия]|свои|стар[а-я]* роутер|со старым|уже есть/,
  new_equipment: /нов[а-я]* (?:роутер|маршрутизатор)|купить|покупк|замен[аи]/,
  slow_connection:
    /тормоз|медлен|подвиса|обрыв|тянет плохо|лагает|падает скорость/,
  wireless: /wi.?fi|вай.?фа|без провод|по воздуху/,
  cable: /кабел|провод|ethernet/,
  scheduling: /приед|согласова|дата|выходн|монтажник|визит/,
  existing_account: /баланс|задолж|уже подключ|мой договор/,
  status_question: /статус|номер обращения|уже отправ|уже сохран/,
} as const;
export type IntentHint = keyof typeof INTENT_HINTS;

export function intentHints(text: string): IntentHint[] {
  return (Object.keys(INTENT_HINTS) as IntentHint[]).filter((hint) =>
    INTENT_HINTS[hint].test(text),
  );
}

export const CLASSIFIER_PROMPT =
  "Определи предмет вопроса клиента SkyNet. topics — допустимые темы, hints — признаки смысла, stage — этап диалога. Вопрос о медленной беспроводной связи на старом устройстве относится к equipment, о выгоде доплаты за скорость — к price, о платеже после акции — к promotion. Учитывай сочетание признаков. Верни один идентификатор из topics.";
export function isClassifierInput(
  messages: { role: string; content: string }[],
): boolean {
  if (
    messages.length !== 2 ||
    messages[0].role !== "system" ||
    messages[0].content !== CLASSIFIER_PROMPT ||
    messages[1].role !== "user"
  )
    return false;
  try {
    const input = JSON.parse(messages[1].content);
    return (
      Object.keys(input).sort().join(",") === "hints,stage,topics" &&
      [
        "greeting",
        "address",
        "needs",
        "tariff",
        "router",
        "summary",
        "submitted",
      ].includes(input.stage) &&
      Array.isArray(input.hints) &&
      input.hints.length <= Object.keys(INTENT_HINTS).length &&
      input.hints.every(
        (item: unknown) =>
          typeof item === "string" && Object.hasOwn(INTENT_HINTS, item),
      ) &&
      Array.isArray(input.topics) &&
      input.topics.length > 0 &&
      input.topics.length <= Object.keys(TOPICS).length &&
      input.topics.every(
        (item: unknown) =>
          typeof item === "string" && Object.hasOwn(TOPICS, item),
      )
    );
  } catch {
    return false;
  }
}
