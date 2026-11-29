import type { AddressInput, SessionState } from "../types.ts";

export function normalizePhrase(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[\u200b-\u200f\ufeff]/g, "")
    .replace(/[‑–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export function readAddress(
  text: string,
  state: SessionState,
): AddressInput | null {
  const previous = state.addressInput;
  const explicitCity = text.match(
    /(?:^|[,; ])(?:г\.|город(?:е)?|пос[её]лок|пос\.)\s*([а-я][а-я-]{2,30})(?=[,; ]|$)/,
  )?.[1];
  const leadCity = text.match(
    /^([а-я][а-я-]{2,30}(?: [а-я-]{2,30})?)\s*,\s*(?:ул\.?|проспект|пр-т|демо-улиц|липовых алле)/,
  )?.[1];
  const cityName =
    explicitCity ??
    (leadCity &&
    !/^(адрес|вот адрес|мой адрес|улица|квартира|привет|дом|добрый|добрый день|хорошо|давайте|здравствуйте)$/.test(
      leadCity,
    )
      ? leadCity
      : null);
  const locality =
    cityName &&
    !/^(спб|санкт-петербург|петербург|питер|выборг|учебный)$/.test(cityName)
      ? cityName
      : /санкт[- ]петербург|петербург|(?:^|\W)спб(?:\W|$)|питер/.test(text)
        ? "Санкт-Петербург"
        : /выборг(?:е|,|\s|$)/.test(text)
          ? "Выборг"
          : /учебн[а-я]* посел/.test(text)
            ? "Учебный посёлок"
            : null;
  const property = /частн[а-я]* дом|частный сектор|коттедж/.test(text)
    ? "private_house"
    : /квартир|многоквартир/.test(text)
      ? "apartment"
      : null;
  const building = text.match(
    /(?:корп(?:ус)?\.?\s*|(?<=\d)\s*к\.?\s*|(?:^|[ ,])к\.?\s*)(\d{1,3}[а-я]?)(?!\d)/,
  )?.[1];
  const structure = text.match(
    /(?:^|[ ,])(?:строение|стр\.)\s*(\d{1,3}[а-я]?)/,
  )?.[1];
  const buildingValue = structure ? "стр. " + structure : building;
  const houseWord = text.match(
    /(?:^|[\s,])(?:дом(?:а)?|д\.)\s*(\d{1,4}(?:[\/-]\d+)?(?:[а-яa-z](?!\d))?)(?=$|[\s,.!?]|к\.?\s*\d)/,
  )?.[1];
  let street: string | undefined;
  let house: string | undefined;
  const alias = text.match(
    /(?:липовых\s+аллей|демо[- ]улиц[аеуы]?)(?![а-яa-z-])/,
  );
  const aliasPrefix = alias ? text.slice(0, alias.index).trimEnd() : "";
  const prefixWord = aliasPrefix.match(/([а-я-]+)\.?$/)?.[1];
  // An extra part of a street name must stay in the actual lookup, e.g. «Новыми Липовыми Аллеями».
  const known =
    alias &&
    (!prefixWord ||
      /^(?:ул|улиц[аеуы]|на|адрес|адресу|проспект[е]?|пр-т|пр-кт|пр|пер|переулок|переулке|бульвар[е]?|б-р|наб|набережная|набережной|шоссе|проверить|проверьте|проверь)$/.test(
        prefixWord,
      ))
      ? alias
      : null;
  if (known) {
    const prefix = text
      .slice(0, known.index)
      .match(
        /(?:^|[ ,])((?:проспект(?:е)?|пр-т|пр-кт|пр\.|переул(?:ок|ке)|пер\.|бульвар(?:е)?|б-р|набережн(?:ая|ой)|наб\.|шоссе))\s*$/,
      )?.[1];
    street = known[0].startsWith("демо")
      ? "Демо-улица"
      : (prefix ?? "улица") + " Липовых Аллей";
    const rest = text.slice((known.index ?? 0) + known[0].length);
    house =
      rest.match(
        /^[ ,]*(?:(?:д(?:ом)?\.?)\s*)?(\d{1,4}(?:[\/-]\d+)?(?:[а-яa-z](?!\d))?)(?=$|[\s,.!?]|к\.?\s*\d)/,
      )?.[1] ?? houseWord;
  } else {
    const marked = text.match(
      /(?:^|[\s,])((?:ул(?:ица|ице|ицу)?\.?|проспект(?:е)?|пр-т|переулок|набережная|шоссе)\s+[а-яa-z][а-яa-z -]{1,64}?)\s*,?\s*(?:д(?:ом)?\.?\s*)?(\d{1,4}(?:[\/-]\d+)?(?:[а-яa-z](?!\d))?)(?=$|[\s,.!?]|к\.?\s*\d)/,
    );
    const correction =
      !!previous &&
      !!houseWord &&
      /(?:ошиб|перепут|поправ|исправ|имел[аи]? в виду|измен|тот же|та же|не тот дом)/.test(
        text,
      );
    const plain =
      !marked &&
      !correction &&
      !/(тариф|роутер|сколько|скорост|порт|бюджет|скидк|акци|скай[нmеэ]+т|модель|оплат|подписк)/.test(
        text,
      ) &&
      text.match(
        /(?:^|[,;]|(?:живу|переехал[аи]?|адрес)\s+(?:на\s+)?)([а-я][а-я -]{1,45}?)\s*,?\s*(?:дом\s+|д\.\s*|,\s*|\s+)(\d{1,4}[абв]?)(?=$|[\s,.])/,
      );
    const found = marked ?? plain;
    if (
      found &&
      !/^(нас|скорость|роутер|тариф|хочу|нужно|нужен|порт|семья|корпус|на|дом|человек|мне|бюджет)(?:\s|$)/.test(
        found[1].trim(),
      ) &&
      !/\d+\s*(?:мбит|мегабит|руб|чел|дн|лет)/.test(
        found[0] +
          text.slice(
            (found.index ?? 0) + found[0].length,
            (found.index ?? 0) + found[0].length + 8,
          ),
      )
    ) {
      street = found[1].trim();
      house = found[2];
    }
  }
  if (!street) {
    const streetOnly = text.match(
      /(?:^|[,;])\s*((?:ул(?:ица|ице|ицу)?\.?|проспект|переулок|шоссе)\s+[а-я][а-я -]{1,50})[.!]?$/,
    );
    if (streetOnly) street = streetOnly[1].trim();
  }
  if (street)
    return {
      street,
      house: house ?? null,
      building: buildingValue ?? null,
      locality:
        locality ?? previous?.locality ?? (known ? "Санкт-Петербург" : null),
      property_type: property,
    };
  if (!previous)
    return locality || property ? { locality, property_type: property } : null;
  const bare = /^\d{1,3}[абв]?$/.test(text) ? text : null;
  const clarifying = state.resolvedAddress?.missingFields ?? [];
  const houseUpdate = houseWord ?? (clarifying.includes("house") ? bare : null);
  const buildingUpdate =
    buildingValue ?? (clarifying.includes("building") ? bare : null);
  if (buildingUpdate || houseUpdate || locality || property)
    return {
      ...previous,
      locality: locality ?? previous.locality,
      property_type:
        property ??
        previous.property_type ??
        state.resolvedAddress?.address?.property_type,
      house: houseUpdate ?? previous.house,
      building: buildingUpdate ?? (houseUpdate ? null : previous.building),
    };
  return null;
}

const PEOPLE_WORDS: Record<string, number> = {
  один: 1,
  одна: 1,
  одиноко: 1,
  двое: 2,
  вдвоем: 2,
  два: 2,
  две: 2,
  трое: 3,
  втроем: 3,
  три: 3,
  четверо: 4,
  вчетвером: 4,
  четыре: 4,
  пятеро: 5,
  пять: 5,
  шестеро: 6,
  шесть: 6,
  семеро: 7,
  семь: 7,
};

function readCount(text: string, awaiting: boolean): number | undefined {
  const numeric = text.match(
    /(?:нас|семья из|живет|живут|пользуются)\s+(?:дома\s+)?(\d{1,2})(?!\d)|(?:^|[,\s])(\d{1,2})\s*(?:чел|пользоват|взросл|люд)/,
  );
  if (numeric) return Number(numeric[1] ?? numeric[2]) || undefined;
  if (awaiting && /^\d{1,2}$/.test(text)) return Number(text) || undefined;
  const words = text.split(/[^а-я]+/).filter(Boolean);
  for (const [i, word] of words.entries()) {
    if (!PEOPLE_WORDS[word]) continue;
    if (
      words.length === 1 ||
      /вдвоем|втроем|вчетвером/.test(word) ||
      /живу|нас|дома|из|мы/.test(words[i - 1] ?? "!") ||
      /человек|пользовател|взросл/.test(words[i + 1] ?? "!")
    )
      return PEOPLE_WORDS[word];
  }
  if (/мы с (?:мужем|женой|супруг|партнер)|я с (?:мужем|женой)/.test(text))
    return 2;
  return undefined;
}

export function readProfile(
  text: string,
  state: SessionState,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const count = readCount(
    text,
    state.stage === "needs" && !state.needs.usersCount,
  );
  if (count) out.usersCount = count;
  const budget = text.match(
    /(?:бюджет(?:ом)?(?: до)?|(?:до|максимум|не дороже))\s*(\d{2,5})\s*(?:₽|руб|р\.|в месяц)/,
  );
  if (budget) out.monthlyBudgetRub = Number(budget[1]);
  const callCount = text.match(
    /(\d{1,2}|два|три|четыре)\s+(?:одновременн[а-я]*\s+)?(?:созвона|созвонов|видеозвонка|видеозвонков)/,
  );
  if (callCount)
    out.simultaneousCallsCount =
      PEOPLE_WORDS[callCount[1]] ?? Number(callCount[1]);
  const topics = {
    simultaneousCalls:
      /созвон|зум|zoom|видеозвон|видеосвяз|конференц|работ[а-я]* (?:иногда |часто )?(?:из дом|удален)|удаленк|трансляц/,
    highResVideo: /4[кk]|кино|фильм|сериал|стрим|видео|телевиз|ютуб|youtube/,
    largeDownloads:
      /скачива|загру[зж]|файл[а-я]* (?:по|весом)|гигабайт|торрент/,
    gaming: /игр[аыуео]|игра|гейм|приставк|консол/,
  };
  for (const [key, expression] of Object.entries(topics)) {
    const match = expression.exec(text);
    if (match) {
      const start = match.index;
      const around = text.slice(
        Math.max(0, start - 12),
        start + match[0].length + 12,
      );
      out[key] =
        !/(?:без|не)\s+[а-яa-z-]*$/.test(
          text.slice(Math.max(0, start - 15), start),
        ) &&
        !/(?:игр[а-я]*|звонк[а-я]*|загруз[а-я]*|созвон[а-я]*)\s+(?:нет|не нужны)/.test(
          around,
        );
    }
  }
  if (
    (/только|исключительно/.test(text) &&
      Object.keys(topics).some((key) => key in out)) ||
    /почт|новост|соцсет|мессендж|форум|браузер/.test(text)
  ) {
    for (const key of Object.keys(topics)) if (!(key in out)) out[key] = false;
  }
  if (
    /хочу акци|интересу[а-я]* акци|хочу скидк|без акци|не хочу акци/.test(text)
  )
    out.wantsPromo = !/без акци|не хочу акци/.test(text);
  const model = text.match(
    /(?:tp[- ]?link\s+)?archer\s+[acx]{1,3}\d{1,4}[a-z]*|(?:tp[- ]?link\s+)?tl[- ]?wr\d{3,4}[a-z]*|(?:cudy\s+)?(?:wr3000[a-z0-9]*|m3000)|(?:tp[- ]?link\s+)?deco\s+m\d{1,2}|(?:tp[- ]?link|keenetic|d[- ]?link|xiaomi|asus|кинетик|тп[- ]?линк)(?:\s+[a-z]{1,5}[- ][a-z0-9-]{2,15}|\s+[a-z]{1,6}\d[a-z0-9-]{1,12})?/i,
  )?.[0];
  const shortCode = text.match(
    /(?:^|наклейк[а-я ]{0,15}|модель[а-я -]{0,12}|(?:^|[ ,])мой роутер [ -]{0,4})(c(?:50|54|64)|wr(?:740n|850n))(?=$|[^a-z0-9])/i,
  )?.[1];
  if (!model && shortCode) out.routerModel = shortCode.toUpperCase();
  if (model)
    out.routerModel = /^(?:cudy )?wr3000$/.test(model) ? "Cudy WR3000" : model;
  const year = text.match(
    /(?:купил[аи]?|куплен|покупал[аи]?|покупк[аи]|роутер)[а-я, ]{0,14}(20[012]\d)/,
  )?.[1];
  if (year) out.routerPurchaseYear = Number(year);
  const port = text.match(
    /(?:порт[а-я]*|wan|кабел[а-я]*)[\s:а-я-]{0,18}(\d{2,4})\s*(?:мбит|мегабит)/,
  )?.[1];
  if (port) out.routerReportedWanMbps = Number(port);
  if (
    /без роутера|нет (?:своего |пока )?роутер|роутер[а-я]* (?:пока )?нет|нету роутер/.test(
      text,
    )
  )
    out.noRouter = true;
  else if (
    /пропус[тщ]|пропустим|провер[а-я]* позже|пока без проверки/.test(text) &&
    /роутер|провер|^пропус/.test(text)
  )
    out.routerSkipped = true;
  return out;
}

export const ROUTER_QUESTION =
  "Как называется ваш роутер? Можно сфотографировать наклейку, ввести модель или пропустить проверку.";
export function profileQuestion(missing: string[]): string {
  if (missing.includes("address"))
    return "В каком городе, на какой улице и в каком доме нужно подключение?";
  if (missing.includes("usersCount"))
    return "Сколько человек будут пользоваться интернетом одновременно?";
  if (missing.includes("workload"))
    return "Для чего нужен интернет — звонки по работе, фильмы, игры или обычный просмотр сайтов?";
  if (missing.includes("router")) return ROUTER_QUESTION;
  return "Что хотите уточнить о подключении?";
}
