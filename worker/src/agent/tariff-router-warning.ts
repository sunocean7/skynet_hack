import type { ChatCard, ChatTurnResult, Env } from "../types.ts";
import { installedRouterPorts, installedRouterWarning } from "../domain/routers.ts";
import { getAvailableOffers } from "../domain/tariffs.ts";
import { getCurrentDateIso } from "../domain/date.ts";
import { evaluatedTariffToCard } from "./tools.ts";

type TariffCard = Extract<ChatCard, { type: "tariff" }>;

export async function addTariffRouterWarning(env: Env, turn: ChatTurnResult): Promise<ChatTurnResult> {
  const { state } = turn;
  if (!state.clientRouter || state.clientRouter.skipped || state.chosenRouterPurchaseId && !state.equipmentChangePending ||
      state.selectedEquipmentIds.some(id => id !== "eltex-ntu-1l")) return turn;
  const tariffs = turn.cards.filter((c): c is Extract<ChatCard, {type: "tariff"}> => c.type === "tariff" && c.isAvailableForAddress);
  const mentions = /тариф|подойд[её]т «|из каталога|за \d+ дней/iu.test(turn.reply)
    ? [...turn.reply.matchAll(/до\s+(\d+)\s*Мбит\/с/igu)].map(m => Number(m[1])) : [];
  const maximum = Math.max(0, ...tariffs.map(c => c.downloadMbps), ...mentions);
  if (!maximum) return turn;
  const ports = await installedRouterPorts(env.DB, state);
  if (!ports || ports.limit >= maximum) return turn;
  let cards = turn.cards.map(c => c.type === "tariff" && c.downloadMbps > ports.limit
    ? { ...c, recommended: ports.wan && ports.wan < c.downloadMbps ? false : c.recommended,
      unknownConditions: [...new Set([installedRouterWarning(ports, c.downloadMbps), ...c.unknownConditions])] } : c);
  let comparison = "";
  // A slow LAN affects a single wired client. Only the WAN caps all household traffic.
  const original = tariffs.find(c => c.recommended && c.downloadMbps > ports.limit);
  const address = state.resolvedAddress;
  if (original?.tariffType === "standard" && original.paymentRub != null && original.periodDays && ports.wan &&
      original.downloadMbps > ports.wan && address?.zoneId && address.coverageStatus === "demo_confirmed") {
    const offers = await getAvailableOffers({ db: env.DB, zoneId: address.zoneId, resolution: address, needs: state.needs,
      periodDays: original.periodDays, currentDateIso: getCurrentDateIso(env) });
    const wan = ports.wan, payment = original.paymentRub;
    const cheaper = offers.availableTariffs.filter(row => row.canOrderDirectly && row.tariff.type === "standard" &&
      row.selectedPaymentRub != null && row.selectedPaymentRub < payment && row.tariff.download_mbps >= wan &&
      row.tariff.download_mbps < original.downloadMbps)
      .sort((a, b) => a.selectedPaymentRub! - b.selectedPaymentRub! || a.tariff.download_mbps - b.tariff.download_mbps)[0];
    if (cheaper) {
      const alternative = evaluatedTariffToCard(cheaper, true) as TariffCard;
      if (alternative.downloadMbps > ports.limit) alternative.unknownConditions = [
        installedRouterWarning(ports, alternative.downloadMbps), ...alternative.unknownConditions,
      ];
      comparison = " Если оставить этот роутер, «" + alternative.name + "» даёт тот же предел по входу WAN и стоит " +
        alternative.paymentRub + " ₽ за " + original.periodDays + " дней. Это на " + (payment - alternative.paymentRub!) +
        " ₽ дешевле «" + original.name + "» за тот же срок.";
      const found = cards.some(c => c.type === "tariff" && c.tariffId === alternative.tariffId);
      if (found || tariffs.length === 1) {
        cards = cards.map(c => c.type === "tariff" ? c.tariffId === alternative.tariffId ? alternative : { ...c, recommended: false } : c);
        if (!found) cards.splice(cards.findIndex(c => c.type === "tariff"), 0, alternative);
      }
    }
  }
  const alreadyExplained = /огранич|предел/iu.test(turn.reply) && turn.reply.includes(ports.limit + " Мбит/с") && /WAN/iu.test(turn.reply);
  const description = turn.reply.replace(/^Подойдёт «/u, "По адресу доступен тариф «")
    .replace(/^Для такой нагрузки по вашему адресу можно взять «/u, "По адресу доступен тариф «");
  const reply = (alreadyExplained ? description : installedRouterWarning(ports, maximum) + " " + description) + comparison;
  return { ...turn, cards, reply };
}
