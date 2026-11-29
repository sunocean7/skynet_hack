import type { SessionState } from "../types.ts";

/** Explain a limitation on the home side of the connection before suggesting a purchase. */
export function adviceForHomeNetwork(text: string, state: SessionState): string | null {
  const question = /\?|(?:можно ли|сколько даст|подскажите|получу ли|как ускорить|почему|что проверить)/i.test(text);
  // A price comparison needs the tariff catalogue as well as equipment advice.
  if (!question || /стоимост|доплат|сколько (?:стоит|стоят)|цен[ауые]/.test(text)) return null;

  const wireless = /wi[\s‑-]?fi|вай[ -]?фа[йюе]|беспровод|по воздуху/i.test(text);
  const terminal = /(?:^|[^а-я])онт(?:$|[^а-я])|\bont\b|терминал|eltex|ntu[ -]?1l/i.test(text);
  if (wireless && terminal) {
    if (/ntu[ -]?1l/i.test(text)) {
      return "У Eltex NTU-1L один проводной выход. Для Wi-Fi на телефоне подключите к нему свой Wi-Fi роутер или точку доступа. Сначала можно проверить уже имеющееся устройство.";
    }
    return "У оптических терминалов бывают разные возможности. Какая модель указана на наклейке? Если у терминала только проводной выход, к нему можно подключить свой Wi-Fi роутер.";
  }

  const adapter = /сетев(?:ая|ую|ой) карт|сетев(?:ой|ого) адаптер|(?:порт|разъ[её]м) (?:на |у )?(?:ноутбук|компьютер|пк)/.exec(text);
  if (adapter) {
    const rate = text.slice(adapter.index + adapter[0].length).match(/^[^,.?!\d]{0,40}(\d+(?:[.,]\d+)?)\s*(мбит|мегабит|гбит|гигабит)/);
    if (rate) {
      const mbps = Number(rate[1].replace(",", ".")) * (/^г/.test(rate[2]) ? 1000 : 1);
      if (mbps > 0) return "С указанной сетевой картой предел соединения этого компьютера — " + mbps + " Мбит/с по кабелю. Более быстрый тариф может пригодиться другим устройствам. Фактическая скорость на ПК также зависит от кабеля и портов.";
    }
    return "Скорость по кабелю зависит от порта роутера, кабеля и сетевой карты компьютера. Какую скорость соединения показывает компьютер?";
  }

  const comparesPorts = /wan|lan|(?:только|именно) (?:вход|выход)|выход для компьютер/.test(text);
  if (comparesPorts) {
    const device = state.routerCheck?.router;
    if (device && device.wan_port_mbps && device.max_lan_port_mbps) {
      return "У " + device.model + " вход WAN — до " + device.wan_port_mbps +
        " Мбит/с, выход LAN для компьютера — до " + device.max_lan_port_mbps +
        " Мбит/с. Это номиналы портов. Тариф и сетевая карта компьютера тоже ограничивают скорость.";
    }
    return "WAN принимает линию провайдера, а к LAN подключают компьютер. Скорости этих портов могут отличаться. Как указаны точная модель и версия роутера на наклейке?";
  }

  if ((wireless || /за .*стен|дальн.{0,12}комнат/.test(text)) &&
      /скорост|мбит|мегабит|точно|получу|медлен|стен|замер|измер|покупать/.test(text)) {
    return "На скорость Wi-Fi влияют стены, расстояние и помехи. Проверьте скорость рядом с роутером, затем в нужной комнате. Если есть компьютер с кабелем, сравните результаты по кабелю и по Wi-Fi. Так можно понять, поможет ли перестановка роутера или смена диапазона.";
  }
  return null;
}
