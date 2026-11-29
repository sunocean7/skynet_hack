import type { ChatCard, ChatSourceRef, Env, SessionState } from "../types.ts";
import { searchKnowledge } from "../rag/search.ts";
import { catalogFacts, catalogParagraphs } from "../rag/catalog-facts.ts";
import { evaluateTariffForAddress, featureNames, getAvailableOffers, getTariffById } from "../domain/tariffs.ts";
import { getCurrentDateIso, isPromoExpired } from "../domain/date.ts";
import { intentHints, type Topic } from "./topics.ts";
import { addressQuestion } from "./address-parser.ts";

type TariffCard = Extract<ChatCard, { type: "tariff" }>;

export function offerReply(cards: ChatCard[], state: SessionState): string {
  const tariffs = cards.filter(
    (card): card is TariffCard =>
      card.type === "tariff" && card.isAvailableForAddress,
  );
  const primary = tariffs.find((card) => card.recommended) ?? tariffs[0];
  if (!primary)
    return state.needs.monthlyBudgetRub != null
      ? "По вашим условиям я не нашёл доступного тарифа в пределах " + state.needs.monthlyBudgetRub + " ₽ в месяц. Какой платёж вы готовы рассмотреть, если недорогих вариантов для этого дома нет?"
      : state.needs.requiredFeatures?.length
      ? "Среди тарифов для этого дома не нашёл предложения, которое можно оформить с выбранными условиями и услугами: " +
        state.needs.requiredFeatures.map(f => featureNames[f]).join(", ") + ". Могу проверить другие условия."
      : "Подходящего предложения с этими условиями не нашёл. Можем изменить пожелания или передать вопрос оператору.";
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
  let motivation = "Для переписки и просмотра сайтов такой скорости обычно достаточно.";
  if ([needs.largeDownloads, needs.simultaneousCalls, needs.highResVideo, needs.gaming].every(value => value == null)) {
    motivation = needs.monthlyBudgetRub != null
      ? "По стоимости вариант укладывается в ваш бюджет. Что будете делать чаще всего — смотреть видео, созваниваться или скачивать большие файлы?"
      : "Вариант подобран по выбранным услугам. Для какой нагрузки дома нужна связь?";
  } else if (needs.largeDownloads) {
    motivation = "Большие игры и рабочие файлы скачаются быстрее, если сервер и домашняя сеть поддерживают такую скорость.";
  } else if (needs.simultaneousCalls && needs.highResVideo) {
    motivation = "Можно созваниваться по работе, пока дома смотрят кино. Один звонок сам по себе редко требует более быстрого тарифа.";
  } else if (needs.simultaneousCalls) {
    motivation = "Для видеозвонков важна стабильная связь. Запас скорости пригодится, если несколько человек созваниваются или скачивают файлы одновременно.";
  } else if (needs.highResVideo) {
    motivation = (needs.usersCount ?? 1) > 1 ? "Такой скорости обычно хватает смотреть видео на нескольких экранах одновременно." : "Для кино на одном экране такой скорости обычно хватает. Доплата за более быстрый тариф сама по себе не улучшит изображение.";
  } else if (needs.gaming) {
    motivation = "Для самой игры важнее задержка. Более быстрый тариф сокращает ожидание при скачивании игр и обновлений.";
  }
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
  if (primary.promotion && primary.tariffType === "promo") {
    const later = primary.promotion.after_promo_price_rub;
    pieces.push(later == null ? "Цена после акции пока не опубликована." : "После акции — " + later + " ₽/мес.");
  }
  const alt = tariffs.find((card) => card.tariffId !== primary.tariffId);
  if (
    alt &&
    alt.tariffType === "standard" && primary.tariffType === "standard" &&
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
  const expired = isPromoExpired(promo.connect_by, getCurrentDateIso(env));
  const parts = [
    "«" +
      tariff.name +
      (expired ? "»: срок подключения по акции истёк " + promo.connect_by + ". В опубликованной карточке была цена " : "» — ") +
      promo.monthly_price_rub +
      " ₽/мес. в период акции. Для активации нужно пополнить счёт на " +
      promo.activation_topup_rub +
      " ₽.",
  ];
  if (promo.after_promo_price_rub == null)
    parts.push("Цена после акции в опубликованных условиях не указана.");
  else parts.push("После акции — " + promo.after_promo_price_rub + " ₽/мес.");
  if (
    !expired && state.resolvedAddress?.status === "resolved"
  )
    parts.push(evaluated.availabilityReason);
  else if (!expired) parts.push("Доступность проверяется по конкретному дому.");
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
  state?: SessionState,
): Promise<{ reply: string; sources: ChatSourceRef[] }> {
  if (topic === "receipt") {
    const receipt = state?.lastApplicationId ?? state?.lastCoverageRequestId;
    if (!receipt && state?.previousReceiptId)
      return { reply: "По предыдущему адресу сохранено обращение " + state.previousReceiptId + ". По новому адресу заявка пока не отправлена.", sources: [] };
    return { reply: receipt ? "В этом чате сохранено обращение " + receipt + ". Статус работы специалиста можно уточнить у оператора по этому номеру."
      : "В этом чате пока нет номера сохранённого обращения. Номер появится после подтверждения и отправки формы. Если оформляли в другом месте, статус может проверить оператор.", sources: [] };
  }
  if (topic === "visit")
    return { reply: "Дату и время подключения нужно согласовать со специалистом после проверки дома. Расписание мастеров мне недоступно. Могу проверить адрес или передать вопрос оператору.", sources: [] };
  if (topic === "subscriber")
    return { reply: "Баланс и сведения по договору можно проверить в личном кабинете SkyNet. Если войти не получается, вверху чата есть кнопка «Оператор». Пароль и коды в чат вводить не нужно.", sources: [] };
  const hints = intentHints(text);
  const home = state?.resolvedAddress;
  if (state && home && topic === "coverage") {
    if (home.address && home.coverageStatus === "demo_confirmed")
      return { reply: "Ваш дом уже проверен: " + home.formattedAddress + ". Подключение доступно." +
        (home.technology ? " Технология линии — " + home.technology + "." : ""), sources: [] };
    if (home.missingFields.length) return { reply: addressQuestion(state), sources: [] };
    if (home.coverageStatus === "unknown" || home.coverageStatus === "unavailable")
      return { reply: "По адресу «" + home.formattedAddress + "» подключение не подтверждено. Можно запросить проверку дома.", sources: [] };
  }
  if (state && home?.coverageStatus === "demo_confirmed" && home.zoneId && (topic === "price" || topic === "plans")) {
    const days = state.selectedPeriodDays ?? 30;
    const offers = await getAvailableOffers({ db: env.DB, resolution: home, zoneId: home.zoneId,
      currentDateIso: getCurrentDateIso(env), needs: state.needs, periodDays: days });
    const selected = state.selectedTariffId ? offers.availableTariffs.find(item => item.tariff.id === state.selectedTariffId) : null;
    if (state.selectedTariffId && !selected?.canOrderDirectly)
      return { reply: "Текущий выбор по этому дому нужно пересчитать. Могу показать доступные условия для вашего адреса.", sources: [] };
    if (selected?.tariff.promotion) {
      const promo = selected.tariff.promotion;
      return { reply: "Вы выбрали «" + selected.tariff.name + "». Акционная цена — " + promo.monthly_price_rub +
        " ₽/мес., для активации нужно пополнить счёт на " + promo.activation_topup_rub + " ₽. " +
        (promo.after_promo_price_rub == null ? "Цена после акции пока не опубликована." : "После акции — " + promo.after_promo_price_rub + " ₽/мес."), sources: [] };
    }
    const shown = state.displayedOffers?.addressId === home.address?.id ? state.displayedOffers?.tariffIds ?? [] : [];
    const relevantIds = [...new Set([state.selectedTariffId, ...shown, offers.recommendedPrimary?.tariff.id].filter(Boolean))];
    const choices = relevantIds.map(id => offers.availableTariffs.find(row => row.tariff.id === id && row.canOrderDirectly &&
      row.tariff.type === "standard" && row.selectedPaymentRub != null)).filter(row => row != null).slice(0, 2);
    if (choices.length) {
      let answer = choices.map(row => "«" + row.tariff.name + "» — " + row.selectedPaymentRub + " ₽ за " + days +
        " дней, до " + row.tariff.download_mbps + " Мбит/с.").join(" ");
      if (choices.length === 2) {
        const gap = Math.abs(choices[0].selectedPaymentRub! - choices[1].selectedPaymentRub!);
        if (gap) answer += " Разница за этот срок — " + gap + " ₽.";
      }
      if (topic === "price" && /сумм|итог|всего|доплат/u.test(text)) answer += " Это оплата интернета. Оборудование и подключение считаются отдельно.";
      return { reply: answer, sources: [] };
    }
  }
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
        "Проверьте скорость рядом с роутером и затем по кабелю. Если по кабелю быстрее, стоит проверить размещение роутера и Wi-Fi. " +
        (state?.routerCheck?.explanation ?? (state?.clientRouter?.model ? "Вы уже указали модель " + state.clientRouter.model + ". Можно сверить скорость её портов с тарифом." : "Напишите модель с наклейки — сверю её порты с тарифом.")),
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
  if (topic === "ont") {
    const [definition] = await catalogParagraphs(env, "PRODUCT_RAG.md", "Терминал для линии GPON");
    if (definition) return { reply: definition.text, sources: [definition.source] };
  }
  if (topic === "operator" || topic === "equipment" && /настро|сво[ией]|обязательн[а-я]* (?:покупать|купить)/u.test(text)) {
    const property = topic === "operator" ? "Как заказать" : "Совместимый роутер абонента";
    const [match] = await catalogFacts(env, "Параметр", property);
    const value = match?.data["Значение"];
    if (typeof value === "string") return { reply: value + (/[.!?]$/.test(value) ? "" : "."), sources: [match.source] };
  }
  const reply: Record<Exclude<Topic, "visit" | "receipt" | "subscriber">, string> = {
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
