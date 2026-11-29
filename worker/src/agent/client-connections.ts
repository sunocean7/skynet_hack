import type { Env, RouterRecord, SessionState } from "../types.ts";
import { catalogFacts, equipmentFact } from "../rag/catalog-facts.ts";
import { getTariffById } from "../domain/tariffs.ts";
import { readReportedPorts } from "./router-ports.ts";
import { routerDiscussion } from "./product-facts.ts";
import { namedTariffs, normalizeTariff } from "./commercial-intents.ts";

const wired = /кабел|(?<!бес)провод(?!н[а-я]* (?:интернет|оператор))|ethernet|\blan\b|вит[а-я]+ пар|сетев[а-я]* (?:карт|адаптер)/u;
const radio = /wi[ -]?fi|вай[ -]?фа|беспровод|по воздуху/u;
const clients = /компьютер|ноутбук|телефон|смартфон|планшет|телевизор|приставк|консол|устройств|клиент|сетев[а-я]* карт|(?<![а-яa-z])(?:пк|тв|nas)(?![а-яa-z])/u;
const capacity = /сколько.{0,32}(?:подключ|устройств|компьютер)|хватит.{0,24}(?:разъем|гнезд|порт|мест)|(?:свитч|коммутатор)|(?:сразу|одновременно|напрямую|на прямую).{0,18}подключ|подключ.{0,20}(?:напрямую|одновременно)/u;
const numbers: Record<string, number> = { один: 1, одно: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8 };
const quantity = /(?<![а-я\d])(\d{1,2}|один|одно|два|две|три|четыре|пять|шесть|семь|восемь)\s+(?:проводн[а-я]*\s+)?(?:компьютер|ноутбук|приставк|телевизор|консол|устройств|пк|nas)/u;

function endpointClauses(text: string) {
  return text.split(/[,;!?](?!\d)|\.\s+|\s+(?:а|но|и)\s+(?=(?:на |по )?(?:ноутбук|компьютер|пк|смартфон|телефон|планшет|телевизор|приставк|консол|nas|wi-fi))/u);
}

function endpointNames(text: string, connection: "wire" | "radio"): string {
  const kinds: [RegExp, string][] = [[/ноутбук/u, "ноутбук"], [/компьютер|(?<![а-я])пк(?![а-я])/u, "компьютер"],
    [/смартфон|телефон/u, "телефон"], [/планшет/u, "планшет"], [/телевизор|(?<![а-я])тв(?![а-я])/u, "телевизор"],
    [/приставк|консол|playstation|xbox|\bps[45]\b/u, "приставка"], [/\bnas\b/u, "NAS"]];
  const names = new Set<string>();
  for (const clause of endpointClauses(text)) {
    const cable = wired.test(clause), air = radio.test(clause);
    if (cable === air || (connection === "wire" ? !cable : !air)) continue;
    for (const [pattern, label] of kinds) if (pattern.test(clause)) names.add(label);
  }
  return [...names].join(", ");
}

export function asksClientConnections(text: string): boolean {
  // Radio link measurements and product specifications have their own sourced answers.
  return clients.test(text) && (wired.test(text) && (radio.test(text) || capacity.test(text) || quantity.test(text) ||
    /скорост|огранич|предел|получ|потянет|како[ейю]|хватит|гигабит|узк[а-я]* мест|мбит/u.test(text)) ||
    radio.test(text) && /\b(?:wan|lan)\b|всем|кажд|дел[ия]|общ[а-я]* скорост|огранич|(?:больше|выше|меньше|свыше)\s+\d|выключен|отключен/u.test(text));
}

function rate(text: string): number | null {
  const match = /(\d+(?:[.,]\d+)?)\s*(гбит|гигабит|gbps|мбит|мегабит|mbps)/u.exec(text);
  return match ? Number(match[1].replace(",", ".")) * (/^[гg]/u.test(match[2]) ? 1000 : 1) : null;
}

function minimum(...values: (number | null | undefined)[]): number | null {
  const rates = values.filter((v): v is number => typeof v === "number" && v > 0);
  return rates.length ? Math.min(...rates) : null;
}

async function mentionedPlanSpeed(env: Env, text: string): Promise<number | null> {
  const names = namedTariffs(text);
  if (names.length !== 1) return null;
  const rows = await env.DB.prepare("SELECT DISTINCT name, download_mbps FROM tariffs").all<{ name: string; download_mbps: number }>();
  const speeds = new Set(rows.results.filter(plan => normalizeTariff(plan.name) === names[0]).map(plan => plan.download_mbps));
  return speeds.size === 1 ? [...speeds][0] : null;
}

export async function answerClientConnections(env: Env, state: SessionState, text: string,
  router: RouterRecord | null, usesOwn: boolean) {
  const product = router ? await equipmentFact(env, router.id) : undefined;
  const sources = product ? [product.source] : [];
  const report = readReportedPorts(text, true);
  const previous = usesOwn ? state.clientRouter : null;
  const wan = minimum(router?.wan_port_mbps, report.routerReportedWanMbps ?? previous?.reported_wan_mbps);
  const lan = minimum(router?.max_lan_port_mbps, report.routerReportedLanMbps ?? previous?.reported_lan_mbps);
  const unspecified = wan && lan ? null : report.routerReportedPortMbps ?? previous?.reported_port_mbps;
  const scenarioRate = /(?:тариф[а-я]*|лини[а-я]+|канал[а-я]*)\s*(?:скорост[а-я]* |до |на |в )*(\d+(?:[.,]\d+)?\s*(?:[гм]бит|мегабит|гигабит|[mg]bps))/u.exec(text);
  const selected = state.selectedTariffId ? await getTariffById(env.DB, state.selectedTariffId) : null;
  const line = scenarioRate ? rate(scenarioRate[1]) : (await mentionedPlanSpeed(env, text)) ?? selected?.download_mbps;
  const shared = minimum(wan, line);
  const parts: string[] = [];
  if (router) parts.push(`У ${router.model} вход WAN ${router.wan_port_mbps ?? "не указан"}${router.wan_port_mbps ? " Мбит/с" : ""}, выход LAN ${router.max_lan_port_mbps ?? "не указан"}${router.max_lan_port_mbps ? " Мбит/с" : ""}.`);
  else if (wan || lan || unspecified) parts.push("Вы указали " + [wan && `WAN ${wan} Мбит/с`, lan && `LAN ${lan} Мбит/с`,
    unspecified && `порты ${unspecified} Мбит/с без указания их роли`].filter(Boolean).join(", ") + ".");
  if (capacity.test(text) || quantity.test(text)) {
    const fact = router?.id === "cudy-wr3000"
      ? (await catalogFacts(env, "Параметр", "Ethernet-порты RJ‑45")).find(r => r.source.path === "PRODUCT_RAG.md") : product;
    const countMatch = /(?<![а-я\d])(\d{1,2}|один|два|три|четыре|пять)\s+lan(?![a-z])/iu.exec(String(fact?.data["Значение"] ?? fact?.text ?? ""));
    const catalogCount = countMatch && (numbers[countMatch[1].toLowerCase()] ?? Number(countMatch[1]));
    const free = report.routerReportedFreeLanPorts ?? previous?.reported_free_lan_ports;
    const count = catalogCount || report.routerReportedLanPorts || previous?.reported_lan_ports;
    const needed = quantity.exec(text)?.[1];
    const listed = !needed && !radio.test(text) && /подключ/u.test(text)
      ? [...text.matchAll(/компьютер[а-я]*|ноутбук[а-я]*|приставк[а-я]*|телевизор[а-я]*|консол[а-я]*|(?<![а-яa-z])(?:пк|nas)(?![а-яa-z])/gu)] : [];
    const requested = needed ? numbers[needed] ?? Number(needed) : listed.length > 1 ? listed.length : undefined;
    if (count || free != null) {
      if (fact && !sources.some(s => s.id === fact.source.id)) sources.push(fact.source);
      const available = free == null ? count! : Math.min(free, count ?? Infinity);
      const sockets = available === 1 ? "устройство" : available > 1 && available < 5 ? "устройства" : "устройств";
      if (free != null) parts.push(`Вы указали свободных разъёмов LAN: ${free}.`);
      parts.push(`Напрямую по кабелю можно подключить ${available} ${sockets}. Каждому нужен свободный LAN. WAN занимает линия провайдера.`);
      if (requested !== undefined && requested > available) parts.push(`Для подключения всех ${requested} по кабелю понадобится дополнительный Ethernet-коммутатор. Подключите его к одному LAN. Его устройства делят скорость этого соединения.`);
      else if (requested === undefined) parts.push("Если свободных LAN не хватает, подключите Ethernet-коммутатор к одному LAN. Его устройства делят скорость этого соединения.");
    } else parts.push("Для прямого подключения каждому проводному устройству нужен свободный LAN. Количество LAN уточните по маркировке портов. Расширить их число можно Ethernet-коммутатором.");
  }
  parts.push((line ? `При тарифе до ${line} Мбит/с ` : "") + (shared
    ? `общая скорость интернета для всех устройств вместе ограничена ${shared} Мбит/с по номиналу тарифа или входа WAN.`
    : "Все устройства делят интернет-канал. Общий предел зависит от тарифа и входа WAN.").replace(/^общая/u, line ? "общая" : "Общая"));
  const limit = minimum(shared, lan, unspecified);
  const wiredNames = endpointNames(text, "wire"), radioNames = endpointNames(text, "radio");
  const perDevice = new Map<string, number | null>();
  for (const name of wiredNames.split(", ").filter(Boolean)) perDevice.set(name, limit);
  for (const clause of endpointClauses(text)) {
    const link = /(?:сетев[а-я]* (?:карт[а-я]*|адаптер[а-я]*)|согласова[а-я]*|(?:порт|линк|соединение) (?:на |у |с )?(?:пк|компьютер[а-я]*|ноутбук[а-я]*|приставк[а-я]*))\s*(?:(?:на|до|в|только|показывает|скорости|работает|согласовался|согласовалось|поддерживает)\s+)*[:—-]?\s*(\d+(?:[.,]\d+)?\s*(?:[гм]бит|мегабит|гигабит|[mg]bps))/u.exec(clause);
    const observed = clients.test(clause) && wired.test(clause) && !/если|долж[еа]н|обеща|возьм|тариф|хоч[уе]|нужна/u.test(clause) &&
      /в (?:свойствах|статусе|настройках)|показыва|указан|написан|замер|скорость (?:соединения|линка)|согласова/u.test(clause)
      ? rate(clause) : null;
    const deviceRate = link ? rate(link[1]) : observed;
    if (deviceRate && !radio.test(clause)) {
      const device = endpointNames(clause + " по кабелю", "wire");
      perDevice.set(device, minimum(limit, deviceRate));
    }
  }
  if (wired.test(text)) {
    if (!perDevice.size) perDevice.set("", limit);
    for (const [name, cap] of perDevice) parts.push("По кабелю" + (name ? " (" + name + ")" : "") +
      (cap ? ` верхняя граница по известным характеристикам — до ${cap} Мбит/с.` : " скорость зависит от всей цепочки."));
    parts.push("Проверьте LAN роутера, кабель и скорость соединения сетевой карты. Медленный участок ограничивает подключённое через него устройство.");
  }
  if (radio.test(text)) parts.push("По Wi-Fi" + (radioNames ? " (" + radioNames + ")" : "") + " " + (shared ? `верхняя граница интернета та же — до ${shared} Мбит/с на всех. ` : "также действуют тариф и вход WAN. ") +
    "Через LAN другого клиента этот трафик не проходит. Скорость зависит от радиомодуля, диапазона, помех и расстояния. При одновременной загрузке устройства делят доступную скорость.");
  if (!router && !wan && !lan && !unspecified) parts.push("Какая модель у роутера и какие скорости указаны для WAN и LAN?");
  if (!product && router?.source.startsWith("https://")) parts.push("Спецификация производителя: " + router.source);
  return {reply: parts.join(" "), sources, ...(router ? {discussion: routerDiscussion(router)} : {})};
}
