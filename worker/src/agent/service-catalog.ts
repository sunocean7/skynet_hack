import { catalogFacts, catalogParagraphs, type CatalogFact } from "../rag/catalog-facts.ts";
import type { CatalogDiscussion, Env } from "../types.ts";
import { billingIntent } from "./commercial-intents.ts";

type Service = "phone" | "kaspersky" | "business";

function serviceTopic(text: string): Service | undefined {
  if (/для бизнеса|для (?:моей )?(?:фирмы|организации)|офисный интернет|интернет в офис|юридическ[а-я]* лиц/u.test(text)) return "business";
  if (/kaspersky|касперск|антивирус|safe kids|who calls|родительский контроль/u.test(text)) return "kaspersky";
  if (/телефони[яюией]|домашн[а-я]* телефон|городск[а-я]* телефон|стационарн[а-я]* телефон/u.test(text)) return "phone";
}

function securityOptions(rows: CatalogFact[], text: string): CatalogFact[] {
  const count = /(?:на|для)\s+(одно|одного|три|трех|\d{1,2})\s+(?:устройств|компьютер|телефон)/u.exec(text)?.[1];
  const devices = count == null ? null : /три|трех/.test(count) ? 3 : /одн/.test(count) ? 1 : Number(count);
  const plan = /safe kids|сейф кидс|родительск/u.test(text) ? "Safe Kids" :
    /plus|плюс/u.test(text) ? "Plus + Who Calls" : /who calls|определитель номера/u.test(text) ? "Who Calls" :
      /mobile|мобайл|мобильн[а-я]* (?:защит|антивирус)/u.test(text) ? "Standard Mobile" : /standard|стандарт/u.test(text) ? "Standard" : null;
  return rows.filter(r => (devices == null || devices === r.data["Устройства"]) && (!plan || r.data["Подписка"] === plan));
}

export async function serviceCatalogAnswer(env: Env, text: string, previous?: CatalogDiscussion) {
  const direct = serviceTopic(text);
  const follow = previous?.kind === "services" && /^(?:а |и |тогда )?(?:сколько|что входит|какие|за |на (?:год|квартал)|у (?:перв|втор)|(?:перв|втор)[а-я]+ |какой из них)/u.test(text) &&
    !/роутер|подключени[ея] (?:дома|квартиры)|кабель|мастер|телевидени|(?:^| )тв(?: |$)/u.test(text);
  const service = direct ?? (follow ? previous.shownIds[0]?.split("-")[0] as Service | undefined : undefined);
  if (!service || !["phone", "kaspersky", "business"].includes(service)) return null;
  let rows = await catalogFacts(env, "service_id", service + "-", true);
  if (!direct && follow) {
    const slot = /(?:^| )перв[а-я]+/u.test(text) ? 0 : /(?:^| )втор[а-я]+/u.test(text) ? 1 : null;
    const ids = slot == null ? previous!.shownIds : [previous!.shownIds[slot]];
    rows = rows.filter(r => ids.includes(String(r.data.service_id)));
  }
  const period = billingIntent(text).periods[0] ?? 30;
  let lines: string[];
  const termSources = [];
  if (service === "phone") {
    if (/повременн/u.test(text)) rows = rows.filter(r => r.data.service_id === "phone-metered");
    else if (/(?:тариф[еа]?|план[еа]?) [«"]?городской/u.test(text)) rows = rows.filter(r => r.data.service_id === "phone-city");
    lines = ["Домашняя телефония SkyNet:", ...rows.map(({ data }) =>
      "• «" + data["Тариф"] + "» — " + data["₽/мес."] + " ₽/мес. Городские звонки — " + data["Городские звонки"] +
      ", мобильные — " + String(data["Мобильные звонки, ₽/мин"]).replace(".", ",") + " ₽/мин.")];
    const fee = (await catalogParagraphs(env, "TARIFS_RAG.md", "Домашняя телефония")).find(row => /пополнение на абонентскую плату/u.test(row.text));
    if (fee) {
      lines.push(fee.text);
      termSources.push(fee.source);
    } else if (rows.length) lines.push("Номер и монтаж — " + rows[0].data["Номер и монтаж, ₽"] + " ₽ отдельно.");
  } else if (service === "kaspersky") {
    rows = securityOptions(rows, text);
    lines = ["Подписки Kaspersky в каталоге SkyNet:", ...rows.map(({ data }) => {
      const price = data[period + " дней, ₽"];
      return "• " + data["Подписка"] + ", устройств — " + data["Устройства"] + ": " +
        (typeof price === "number" ? price + " ₽ за " + period + " дней" : "платёж за " + period + " дней не опубликован") + ".";
    })];
  } else {
    lines = rows.map(r => String(r.data["Условия"]) + ". Для расчёта обратитесь в отдел по работе с бизнесом.");
  }
  if (!rows.length) lines = ["Для этого варианта в справочнике SkyNet нет подтверждённых условий. Можно уточнить их у оператора."];
  const discussion: CatalogDiscussion = { kind: "services", features: [], shownIds: rows.map(r => String(r.data.service_id)) };
  return { reply: lines.join("\n"), sources: [...rows.map(r => r.source), ...termSources], discussion };
}
