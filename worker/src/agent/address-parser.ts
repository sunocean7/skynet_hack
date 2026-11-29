import type { AddressInput, SessionState } from "../types.ts";

const NUMERALS: Record<string, number> = {
  один: 1, два: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9,
  десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14,
  пятнадцать: 15, шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19,
  двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60,
  семьдесят: 70, восемьдесят: 80, девяносто: 90, сто: 100, двести: 200, триста: 300,
  четыреста: 400, пятьсот: 500, шестьсот: 600, семьсот: 700, восемьсот: 800, девятьсот: 900,
};

const numberWords = Object.keys(NUMERALS).sort((a, b) => b.length - a.length).join("|");
const spokenNumber = new RegExp(
  "(?<![а-я])(дом(?:е)?|корпус(?:е)?|строение|дробь)\\s+((?:" + numberWords +
  ")(?:\\s+(?:" + numberWords + ")){0,2})(?![а-я])", "g",
);

function numberAfterLabel(_: string, label: string, words: string): string {
  const values: number[] = [];
  for (const token of words.split(" ")) {
    const current = NUMERALS[token];
    const previous = values.at(-1);
    if (previous !== undefined && !(
      (previous >= 100 && current < 100) ||
      (previous >= 20 && previous < 100 && current < 10)
    )) return label + " " + words;
    values.push(current);
  }
  return label + " " + values.reduce((sum, n) => sum + n, 0);
}

function normalizeNumbers(text: string) {
  return text
    .replace(/(?:№|(?:^|\s)no)\s*(?=\d)/gi, " ")
    .replace(/(?<![а-я])номер(?:ом)? дома\s+/g, "дом ")
    .replace(/(?<![а-я])(дом(?:е)?|корпус(?:е)?)\s+номер\s+/g, "$1 ")
    .replace(spokenNumber, numberAfterLabel)
    .replace(/(\d+)\s+дробь\s+(\d+)/g, "$1/$2")
    .replace(/(\d+(?:\/\d+)?)[,\s]+(?:лит(?:ера|ер|\.?)|буква|буквой)\s*[«"]?([а-яa-z])(?=$|[\s»,.!?"])/g, "$1$2");
}

// Customer text may name a delivery address or a former home alongside the installation site.
// Keep one explicit destination; clearing ambiguous input also invalidates the previous quote.
function destination(text: string): string | null {
  const invalidated = /(?:отмен|забуд|убер|удал)[а-я]*\s+(?:(?:мой|наш|этот|пожалуйста)\s+)?(?:прежн|стар|указан|предыдущ)[а-я]*\s+адрес|(?:на|по)\s+(?:стар|прежн)[а-я]*\s+(?:адрес[а-я]*|дом[а-я]*)[^.!?]{0,28}(?:не надо|не нуж|нельзя|отмен)|адрес[^.!?]{0,18}(?:новой|нового|новый|будущей)[^.!?]{0,15}не знаю/.test(text);
  const withdrawn = /(?:старый|прежний|указанный|этот)\s+адрес\s+(?:уже\s+)?(?:неактуален|ошибочн|неверн|не\s+(?:подходит|актуален|мой|нужен))|(?:адрес (?:изменился|поменялся)|переезжа[юе])[.!,: ]{0,6}[^.!?]{0,30}(?:нов[а-я]*.{0,15}(?:не знаю|неизвест)|еще не знаю)/.test(text);
  const alternateSite = /(?:павильон|киоск|гараж|отдельно стоящ[а-я]* (?:здани|домик))/.test(text) &&
    /для ориентира|во дворе|отдельно стоящ|рядом с|своего адреса|у него своего адреса/.test(text);
  if (alternateSite) return null;
  const targets = /(?:новый адрес|адрес (?:для )?подключения|(?:а\s+)?(?:интернет\s+)?подключ(?:ать|айте|ить)\s+(?:надо|нужно|мне|по адресу|по новому)|подключение (?:нужно|по адресу)|переехал[аи]?\s+(?:на|в))\s*[:—-]?\s*/g;
  let focus = text;
  for (const match of text.matchAll(targets)) {
    const preceding = text.slice(0, match.index);
    const following = text.slice(match.index! + match[0].length);
    if (/(?:улиц|алле|дом|адрес|переул|проспект)/.test(preceding) &&
        /(?:улиц|алле|проспект|переул|дом\s+\d|ул\.)/.test(following)) focus = following;
  }
  if ((invalidated || withdrawn) && focus === text) return null;
  const streets = focus.replace(/(?:улиц[аеуы]\s+|ул\.\s*)?липовых\s+аллей|демо[- ]улиц[а-я]*/g, "•");
  const streetMentions = streets.match(/•|(?<![а-я-])(?:улиц[аеуы]|ул\.|проспект[еу]?|пр-т|переулок|набережная|шоссе)(?![а-я-])/g);
  const houseMentions = [...streets.matchAll(/(?:•\s*,?\s*(?:(?:дом(?:е)?|д\.)\s*)?|(?<![а-я])(?:дом(?:е)?|д\.)\s*)(\d+(?:[/-]\d+)?[а-я]?)/g)];
  if (new Set(houseMentions.map(m => m[1])).size > 1 || (streetMentions?.length ?? 0) > 1) return null;
  return focus;
}

export function readAddress(
  text: string,
  state: SessionState,
): AddressInput | null {
  const previous = state.addressInput;
  const focus = destination(normalizeNumbers(text));
  if (focus === null) return {};
  text = focus;
  const explicitCity = text.match(
    /(?:^|[,; ])(?:г\.|город(?:е)?|пос[её]лок|пос\.)\s*([а-я][а-я-]{2,30})(?=[.,:;!? ]|$)/,
  )?.[1];
  const localBeforeStreet = text.match(
    /(?:^|[\s,])в\s+([а-я][а-я-]{2,35})\s*,?\s+(?:на\s+)?(?=(?:демо[- ]улиц|улиц[еа]\s+|ул\.\s+|липовых алле|проспект|шоссе))/,
  )?.[1];
  const leadCity = text.match(
    /^([а-я][а-я-]{2,30}(?: [а-я-]{2,30})?)\s*,\s*(?:ул\.?|проспект|пр-т|демо-улиц|липовых алле)/,
  )?.[1];
  const cityName =
    explicitCity ??
    (localBeforeStreet && !/^(квартире|доме|здании|офисе|договоре|заявке|корпусе|объявлении|чате|адресе|городе)$/.test(localBeforeStreet) ? localBeforeStreet : null) ??
    (leadCity &&
    !/^(адрес|вот адрес|мой адрес|улица|квартира|привет|дом|добрый|добрый день|хорошо|давайте|здравствуйте)$/.test(
      leadCity,
    )
      ? leadCity
      : null);
  const locality =
    cityName &&
    !/^(спб|(?:санкт-)?петербург(?:е|а)?|питер(?:е|а)?|выборг(?:е|а)?|учебный)$/.test(cityName)
      ? cityName
      : /санкт[- ]петербург|петербург|(?:^|\W)спб(?:\W|$)|питер/.test(text)
        ? "Санкт-Петербург"
        : /(?:^|[,\s])выборг(?:е|а)?(?=$|[\s.,;:!?])/.test(text)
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
    /(?:^|[\s,])(?:дом(?:е)?|д\.)\s*(\d{1,4}(?:[\/-]\d+)?(?:[а-яa-z](?!\d))?)(?=$|[\s,.!?]|к\.?\s*\d)/,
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
      ? (prefix ? prefix + " " : "") + "Демо-улица"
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
    // Common Russian adjective + street noun, including oblique cases ("на Кленовой улице").
    const suffixName = text.match(/(?:^|[\s,:-])([а-я-]{2,}(?:ая|яя|ой|ей|ую|ый|ий|ом|ем))\s+(улиц[аеыу]|переул(?:ок|ке|ку)|проспект[еу]?)(?=$|[\s,.;!?])/);
    if (suffixName && !/^(?:другая|другой|ту же|такая|какая|какой|новая|новой|старая|старой|прежняя|прежней)$/.test(suffixName[1])) {
      street = suffixName[1] + " " + suffixName[2];
      house = houseWord;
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
    return locality || property || houseWord ? { locality, property_type: property, house: houseWord } : null;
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
