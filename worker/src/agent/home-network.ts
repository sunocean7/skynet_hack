import type { Env, SessionState } from "../types.ts";
import { getRouterSpecs } from "../domain/routers.ts";
import { getTariffById } from "../domain/tariffs.ts";
import { readRouterModel } from "./router-model.ts";

/** A hardware question can be answered before the line at the customer's house is known. */
export async function answerEquipmentQuestion(env: Env, state: SessionState, text: string): Promise<string | null> {
  if (!/\?|потянет|хватит ли|провер[ьи]|каки[ех]|подойдет ли|расскаж|выдержит|совместим|узнать/u.test(text) ||
      /покупаю|беру |оформите|добавьте|сколько стоит|цен[уыа]|тариф.{0,15}дешевле/u.test(text)) return null;
  const named = readRouterModel(text);
  const aboutRouter = named || /роутер|порт[ыаов]*|маршрутизатор|по кабелю|по wi-?fi/u.test(text);
  if (!aboutRouter) return null;
  const model = named ?? state.clientRouter?.model;
  if (!model) return null;
  const revision = /(?:rev(?:ision)?|ver(?:sion)?|ревизия|версия|вер\.|\bv)\.?\s*[:=]?\s*(\d+(?:\.[a-z0-9]+)*)/iu.exec(text)?.[1] ??
    (model === state.clientRouter?.model ? state.clientRouter?.hardware_revision : null);
  const router = await getRouterSpecs(env.DB, model, revision);
  if (!router)
    return "Для этой модели и ревизии характеристик не нашёл. Что указано на наклейке рядом с Model и Ver.? Можно прислать фото наклейки или ввести маркировку вручную.";
  const specified = /(\d{1,4}(?:[.,]\d{1,2})?)\s*(гбит|гигабит|gbps|мбит|мегабит|mbps)/u.exec(text);
  let speed = specified ? Number(specified[1].replace(",", ".")) * (/^(?:г|g)/u.test(specified[2]) ? 1000 : 1) : null;
  if (speed === null && /гигабит/u.test(text)) speed = 1000;
  if (speed === null && state.selectedTariffId) speed = (await getTariffById(env.DB, state.selectedTariffId))?.download_mbps ?? null;
  const wan = router.wan_port_mbps, lan = router.max_lan_port_mbps;
  if (!wan || !lan) return "Для " + router.model + " скорость обоих проводных портов в каталоге не указана. Модель можно передать специалисту на проверку.";
  const limit = Math.min(wan, lan);
  const parts = ["У " + router.model + " вход WAN — до " + wan + " Мбит/с, выход LAN для компьютера — до " + lan + " Мбит/с."];
  if (speed && speed > 0) parts.push(limit < speed
    ? "На тарифе до " + speed + " Мбит/с проводное соединение будет ограничено " + limit + " Мбит/с. Если такой скорости хватает, роутер можно оставить."
    : "Для " + speed + " Мбит/с пропускной способности этих портов достаточно.");
  if (router.wifi_standard) parts.push(router.wifi_standard + ". Скорость по Wi-Fi зависит от устройства, стен и расстояния до роутера.");
  return parts.join(" ");
}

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
