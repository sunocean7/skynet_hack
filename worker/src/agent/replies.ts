import type { ChatCard, ChatSourceRef, Env, SessionState } from "../types.ts";
import { searchKnowledge } from "../rag/search.ts";
import { evaluateTariffForAddress, getTariffById } from "../domain/tariffs.ts";
import { getCurrentDateIso } from "../domain/date.ts";
import { TOPICS, intentHints, type Topic } from "./topics.ts";

type TariffCard = Extract<ChatCard, { type: "tariff" }>;

export function offerReply(cards: ChatCard[], state: SessionState): string {
  const tariffs = cards.filter(
    (card): card is TariffCard =>
      card.type === "tariff" && card.isAvailableForAddress,
  );
  const primary = tariffs.find((card) => card.recommended) ?? tariffs[0];
  if (!primary)
    return "Подходящего предложения с этими условиями не нашёл. Можем изменить пожелания или передать вопрос оператору.";
  const cost =
    primary.tariffType === "promo" && primary.promotion
      ? primary.promotion.monthly_price_rub +
        " ₽/мес. по акции, при активации нужно пополнить счёт на " +
        primary.promotion.activation_topup_rub +
        " ₽"
      : primary.paymentRub != null
        ? primary.paymentRub + " ₽ за " + primary.periodDays + " дней"
        : "стоимость нужно уточнить";
  const needs = state.needs;
  const motivation = needs.largeDownloads
    ? "Такая скорость сократит ожидание при загрузке больших файлов."
    : needs.simultaneousCalls || (needs.usersCount ?? 0) >= 3
      ? "Скорость подобрана с учётом одновременной работы домашних устройств."
      : "Для обычных домашних задач можно начать с этой скорости.";
  const pieces = [
    "Подойдёт «" +
      primary.name +
      "»: до " +
      primary.downloadMbps +
      " Мбит/с, " +
      cost +
      ".",
    motivation,
  ];
  const alt = tariffs.find((card) => card.tariffId !== primary.tariffId);
  if (
    alt &&
    alt.paymentRub != null &&
    primary.paymentRub != null &&
    alt.periodDays === primary.periodDays &&
    alt.downloadMbps !== primary.downloadMbps
  ) {
    const faster = alt.downloadMbps > primary.downloadMbps ? alt : primary;
    const slower = faster === alt ? primary : alt;
    const delta = faster.paymentRub! - slower.paymentRub!;
    if (delta > 0)
      pieces.push(
        "За " +
          delta +
          " ₽ доплаты за тот же период «" +
          faster.name +
          "» поднимет предел скорости с " +
          slower.downloadMbps +
          " до " +
          faster.downloadMbps +
          " Мбит/с. Это особенно заметно при больших загрузках.",
      );
  }
  const blocked = cards.find(
    (c): c is TariffCard =>
      c.type === "tariff" &&
      !c.isAvailableForAddress &&
      c.tariffType === "promo",
  );
  if (blocked) pieces.push(blocked.availabilityReason);
  return pieces.join(" ");
}

export async function promotionAnswer(
  env: Env,
  state: SessionState,
  text: string,
): Promise<{ reply: string; sources: ChatSourceRef[] } | null> {
  const speed = text.match(
    /(?:хочу\s+скай[н]?[еэ]т|промо(?:тариф)?)\s*(1000|400|100)(?!\d)/,
  )?.[1];
  if (!speed) return null;
  const tariff = await getTariffById(env.DB, "spb-promo-" + speed);
  if (!tariff?.promotion) return null;
  const promo = tariff.promotion;
  const lookup = await searchKnowledge({ DB: env.DB }, tariff.id, 3);
  const source = lookup.hits.find(
    (hit) => hit.chunk.data?.tariff_id === tariff.id,
  )?.chunk;
  const evaluated = evaluateTariffForAddress({
    tariff,
    zone: state.resolvedAddress?.zone ?? null,
    resolution: state.resolvedAddress,
    periodDays: 30,
    currentDateIso: getCurrentDateIso(env),
  });
  const parts = [
    "«" +
      tariff.name +
      "» — " +
      promo.monthly_price_rub +
      " ₽/мес. в период акции. Для активации нужно пополнить счёт на " +
      promo.activation_topup_rub +
      " ₽.",
  ];
  if (promo.after_promo_price_rub == null)
    parts.push("Цена после акции в опубликованных условиях не указана.");
  else parts.push("После акции — " + promo.after_promo_price_rub + " ₽/мес.");
  if (
    state.resolvedAddress?.status === "resolved" ||
    evaluated.promoStatus === "expired"
  )
    parts.push(evaluated.availabilityReason);
  else parts.push("Доступность проверяется по конкретному дому.");
  return {
    reply: parts.join(" "),
    sources: source
      ? [
          {
            id: source.id,
            ...source.source,
            snapshot_date: source.snapshot_date,
          },
        ]
      : [],
  };
}

export async function faqAnswer(
  env: Env,
  topic: Topic,
  text: string,
): Promise<{ reply: string; sources: ChatSourceRef[] }> {
  const requestedSpec =
    /(?:гаранти|доставк|остатк|антенн|питани|размер|индикатор|комплектаци|скидк|аренд|рассрочк|настройк|ревизи|размещен)[а-я]*/.exec(
      text,
    )?.[0];
  const search = await searchKnowledge(
    env,
    (requestedSpec || "") + " " + TOPICS[topic].query,
    5,
  );
  const hints = intentHints(text);
  if (topic === "promotion" && hints.includes("after_promotion")) {
    const conditions = await searchKnowledge(
      { DB: env.DB },
      "Длительность промо цена и тариф после промо",
      3,
    );
    const note = conditions.hits.find(
      (hit) => hit.chunk.data?.["Область применения"] === "Все четыре акции",
    );
    if (note)
      return {
        reply:
          "В опубликованных условиях SkyNet цена после акции и длительность скидки пока не указаны. Назовите акцию, и я проверю доступную цену и первый взнос.",
        sources: [
          {
            id: note.chunk.id,
            ...note.chunk.source,
            snapshot_date: note.chunk.snapshot_date,
          },
        ],
      };
  }
  if (topic === "equipment" && hints.includes("slow_connection")) {
    const docs = await searchKnowledge(
      { DB: env.DB },
      "расстояния и помех скорость по Wi-Fi",
      4,
    );
    const spec = docs.hits.find(
      (hit) =>
        hit.chunk.data?.["Входные данные"] === "Клиент подключается по Wi‑Fi",
    );
    return {
      reply:
        "Проверьте скорость рядом с роутером и затем по кабелю. Если по кабелю быстрее, стоит проверить размещение роутера и Wi-Fi. Напишите модель с наклейки — сверю её порты с тарифом.",
      sources: spec
        ? [
            {
              id: spec.chunk.id,
              ...spec.chunk.source,
              snapshot_date: spec.chunk.snapshot_date,
            },
          ]
        : [],
    };
  }
  if (
    topic === "price" &&
    hints.includes("premium_cost") &&
    hints.includes("compare")
  )
    return {
      reply:
        "Доплата за скорость заметнее всего при скачивании больших файлов. Назовите два интересующих тарифа и адрес: сравню стоимость и доступную скорость по вашему дому.",
      sources: [],
    };
  if (topic === "equipment" || topic === "ont" || topic === "operator") {
    const match = search.hits.find((hit) => {
      const property = hit.chunk.data?.["Параметр"];
      if (typeof property !== "string") return false;
      if (requestedSpec)
        return property.toLowerCase().includes(requestedSpec.slice(0, 5));
      return topic === "operator"
        ? property === "Как заказать"
        : topic === "equipment"
          ? property === "Совместимый роутер абонента"
          : /оптический вход/i.test(property);
    });
    if (match) {
      const value = match.chunk.data?.["Значение"];
      const prop = String(match.chunk.data?.["Параметр"]);
      const reply =
        typeof value === "string" && value.trim() && value !== "null"
          ? (topic === "equipment" && requestedSpec ? prop + ": " : "") +
            value +
            (/[.!?]$/.test(value) ? "" : ".")
          : "В справочнике SkyNet пока нет подтверждённых сведений по этому вопросу. Можно уточнить у оператора.";
      return {
        reply,
        sources: [
          {
            id: match.chunk.id,
            ...match.chunk.source,
            snapshot_date: match.chunk.snapshot_date,
          },
        ],
      };
    }
  }
  const reply: Record<Topic, string> = {
    coverage: "Для проверки напишите город, улицу, дом и корпус, если он есть.",
    plans:
      "Доступные тарифы зависят от дома. Напишите адрес и для чего нужен интернет.",
    price:
      "Полный платёж зависит от тарифа и числа дней предоплаты. Уточните тариф или адрес для подбора.",
    promotion:
      "Срок, размер скидки и условия после акции зависят от конкретного предложения и адреса. Какую акцию вы смотрите?",
    equipment:
      "Напишите точную модель роутера с наклейки или сфотографируйте её. Так можно проверить порты и совместимость.",
    ont: "Терминал ONT соединяет оптическую линию с вашим роутером. Необходимость терминала проверяется по технологии дома.",
    tv: "ТВ и Иви входят в отдельные тарифы. Уточните интересующий тариф или укажите адрес для подбора.",
    operator:
      "Откройте «Оператор» в чате: можно передать ему вопрос вместе с результатами подбора.",
  };
  return { reply: reply[topic], sources: [] };
}
