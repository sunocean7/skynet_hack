/** Keep an unnamed group of Ethernet ports distinct from an explicitly identified WAN or LAN. */
export function readReportedPorts(text: string, routerInContext: boolean) {
  const out: {routerReportedWanMbps?: number; routerReportedLanMbps?: number; routerReportedPortMbps?: number} = {};
  const rate = /(\d+(?:[.,]\d+)?)\s*(гигабит|гбит|gbps|мегабит|мбит|mbps)/gu;
  let prospective = false;
  for (const clause of text.split(/[,;!?](?!\d)|\.\s+|\s+(?:но|зато)\s+|\s+и\s+(?=беру|добав|покуп|хочу|у меня|мой )/u)) {
    if (/беру|куплю|возьму|добавьте|выбираю|хочу|собираюсь|приобрести|в продаж/u.test(clause)) prospective = true;
    if (/у меня|мой |наш |со своим|на наклейке|уже купил/u.test(clause)) prospective = false;
    if (prospective) continue;
    const endpoints = [...clause.matchAll(/(?<![a-zа-я])(?:компьютер|ноутбук|приставк|телевизор|сетев[а-я]* карт|онт|ont|терминал|роутер|маршрутизатор)[а-я]*/gu)];
    for (const match of clause.matchAll(rate)) {
      const before = clause.slice(0, match.index);
      const label = /((?:wan|lan)(?:\s*(?:и|[+/])\s*(?:wan|lan))?(?:[- ]?порт[а-я]*)?|(?:входн[а-я]+|интернет|локальн[а-я]+)[ -]порт[а-я]*|(?:все\s+)?порты|портами|портов)\s*(?:(?:до|на|по|со скоростью)\s+)?[:=–—-]?\s*$/u.exec(before)?.[1];
      if (!label) continue;
      const endpoint = endpoints.filter(e => e.index < match.index).pop()?.[0];
      if (endpoint && !/роутер|маршрутизатор/u.test(endpoint)) continue;
      if (/^(?:порты|портами|портов|все порты)$/u.test(label) && !endpoint && !routerInContext) continue;
      const value = Number(match[1].replace(",", ".")) * (/^(?:г|g)/u.test(match[2]) ? 1000 : 1);
      if (value <= 0) continue;
      const wan = /wan|входн|интернет|все порты/u.test(label);
      const lan = /lan|локальн|все порты/u.test(label);
      if (wan) out.routerReportedWanMbps = value;
      if (lan) out.routerReportedLanMbps = value;
      if (!wan && !lan) out.routerReportedPortMbps = value;
    }
  }
  return out;
}
