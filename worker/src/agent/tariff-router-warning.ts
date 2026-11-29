import type { ChatCard, ChatTurnResult, Env } from "../types.ts";
import { installedRouterPorts, installedRouterWarning } from "../domain/routers.ts";

export async function addTariffRouterWarning(env: Env, turn: ChatTurnResult): Promise<ChatTurnResult> {
  const { state } = turn;
  if (!state.clientRouter || state.clientRouter.skipped || state.selectedEquipmentIds.some(id => id !== "eltex-ntu-1l")) return turn;
  const tariffs = turn.cards.filter((c): c is Extract<ChatCard, {type: "tariff"}> => c.type === "tariff" && c.isAvailableForAddress);
  const mentions = /тариф|подойд[её]т «|из каталога|за \d+ дней/iu.test(turn.reply)
    ? [...turn.reply.matchAll(/до\s+(\d+)\s*Мбит\/с/igu)].map(m => Number(m[1])) : [];
  const maximum = Math.max(0, ...tariffs.map(c => c.downloadMbps), ...mentions);
  if (!maximum) return turn;
  const ports = await installedRouterPorts(env.DB, state);
  if (!ports || ports.limit >= maximum) return turn;
  const cards = turn.cards.map(c => c.type === "tariff" && c.downloadMbps > ports.limit
    ? { ...c, unknownConditions: [...new Set([installedRouterWarning(ports, c.downloadMbps), ...c.unknownConditions])] } : c);
  const alreadyExplained = /огранич|предел/iu.test(turn.reply) && turn.reply.includes(ports.limit + " Мбит/с") && /WAN/iu.test(turn.reply);
  const reply = alreadyExplained ? turn.reply : installedRouterWarning(ports, maximum) + " " +
    turn.reply.replace(/^Подойдёт «/u, "По адресу доступен тариф «");
  return { ...turn, cards, reply };
}
