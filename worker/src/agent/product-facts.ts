import type { CatalogDiscussion, ChatSourceRef, Env, SessionState } from "../types.ts";
import { getRouterSpecs } from "../domain/routers.ts";
import { catalogFacts, equipmentFact } from "../rag/catalog-facts.ts";
import { deviceMentions } from "./commercial-intents.ts";
import { readRouterModel } from "./router-model.ts";

const properties: { match: RegExp; field: string; label: string }[] = [
  { match: /гаранти/u, field: "Остатки, срок гарантии и доставка", label: "срок гарантии" },
  { match: /доставк|доставят|привезут|самовывоз/u, field: "Остатки, срок гарантии и доставка", label: "условия доставки" },
  { match: /на складе|в наличии|остатк/u, field: "Остатки, срок гарантии и доставка", label: "наличие на складе" },
  { match: /рассрочк|в кредит/u, field: "Аренда и рассрочка WR3000", label: "рассрочка" },
  { match: /аренд|напрокат|прокат/u, field: "Аренда и рассрочка WR3000", label: "аренда" },
  { match: /антенн/u, field: "Антенны", label: "антенны" },
  { match: /габарит|размер[а-я]* (?:корпус|роутер|устройств)|размер[а-я]* у/u, field: "Размеры основного корпуса, мм", label: "размеры корпуса, мм" },
  { match: /комплектаци|что (?:есть |идет |входит )?в комплект|кабел[ья] в комплект/u, field: "Комплектация поставки SkyNet", label: "комплектация поставки SkyNet" },
  { match: /блок питания|напряжени|какое питание/u, field: "Питание", label: "питание" },
  { match: /индикатор/u, field: "Индикаторы", label: "индикаторы" },
];

type ProductFactAnswer = { reply: string; sources: ChatSourceRef[]; discussion: CatalogDiscussion };

export async function productFactAnswer(env: Env, state: SessionState, text: string): Promise<ProductFactAnswer | null> {
  const property = properties.find(p => p.match.test(text));
  const terminal = /(?:eltex\s*)?ntu[- ]?1l|(?:gpon|ont)(?![a-z])|(?<![а-я])онт(?![а-я])|(?:оптическ[а-я]* )?терминал/u.test(text);
  const terminalPrice = terminal && /цен[ауы]|сколько (?:будет )?стои[ть]|стоимость/u.test(text);
  if (!property && !terminalPrice) return null;
  const previous = state.catalogDiscussion;
  const named = readRouterModel(text);
  const hardware = named || terminal || /роутер|маршрутизатор|устройств|оборудован|eltex|cudy|deco|archer/u.test(text) || previous?.kind === "routers";
  if (!hardware) return null;
  const blank: CatalogDiscussion = { kind: "routers", features: [], shownIds: [] };
  if (new Set(deviceMentions(text).map(m => m.value)).size > 1 || terminal && named)
    return { reply: "Условия различаются по моделям. Об устройстве с какой маркировкой вы спрашиваете?", sources: [], discussion: blank };

  const terminalModel = /(?:eltex\s+)?(ntu|ntp|nvg)[- ][a-z0-9-]+/u.exec(text)?.[0];
  const item = named ?? terminalModel ?? (terminal ? "Eltex NTU-1L" : null) ??
    (previous?.kind === "routers" && previous.shownIds.length === 1 ? previous.shownIds[0] : null) ??
    state.clientRouter?.model;
  if (!item) return {
    reply: "Уточните модель с наклейки. Аренда, гарантия и характеристики зависят от конкретного устройства.",
    sources: [], discussion: blank,
  };
  const router = await getRouterSpecs(env.DB, item);
  if (!router) return {
    reply: "Для этой модели или модификации у меня нет подтверждённых условий. Уточните полную маркировку или обратитесь к оператору.",
    sources: [], discussion: blank,
  };
  const discussion = { ...blank, shownIds: [router.id] };
  const product = await equipmentFact(env, router.id);
  if (terminalPrice || property?.label === "аренда") {
    const rent = product?.data["Цена в месяц, ₽"];
    const purchase = product?.data["Цена покупки, ₽"];
    if (typeof rent === "number" && typeof purchase === "number")
      return { reply: router.model + " — оптический терминал. Аренда " + rent + " ₽/мес., покупка " + purchase + " ₽.",
        sources: [product!.source], discussion };
  }
  if (!property) return null;
  const ownRow = product?.data[property.field] != null ? product : undefined;
  const fact = ownRow ?? (router.id === "cudy-wr3000"
    ? (await catalogFacts(env, "Параметр", property.field)).find(r => r.source.path === "PRODUCT_RAG.md") : undefined);
  const value = ownRow ? ownRow.data[property.field] : fact?.data["Значение"];
  const reply = typeof value === "string" || typeof value === "number"
    ? router.model + ", " + property.label + " — " + String(value).replace(/[.]$/u, "") + "."
    : "Для " + router.model + " в каталоге SkyNet нет подтверждённых сведений по этому вопросу (" + property.label + "). Уточнить условия можно у оператора.";
  return { reply, sources: fact ? [fact.source] : [], discussion };
}
