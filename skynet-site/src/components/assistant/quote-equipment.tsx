import type { ApplicationEquipmentItem, ApplicationSnapshot } from "./types";

function acquisition(item: ApplicationEquipmentItem) {
  const rent = item.acquisitionType === "rent";
  const price = item.priceRub == null ? "стоимость уточняется" :
    item.priceRub.toLocaleString("ru-RU") + (rent ? " ₽/мес." : " ₽ разово");
  return [rent ? "аренда" : "покупка", item.model, price].filter(Boolean).join(" · ");
}

function routerChoice(snapshot: ApplicationSnapshot) {
  const ordered = snapshot.equipment.filter(item => item.role === "router");
  if (ordered.length) return ordered.map(acquisition).join(" + ");
  const router = snapshot.router;
  if (router.customerProvidesLater) return "подключу свой позже · покупка не включена";
  if (router.clientModel || router.keepCurrentRouter)
    return ["свой", router.clientModel].filter(Boolean).join(" ") + " · покупка не включена";
  return "покупка не выбрана";
}

export function QuoteEquipment({ snapshot }: { snapshot: ApplicationSnapshot }) {
  const terminal = snapshot.equipment.find(item => item.role === "ont");
  return <>
    <div><span>Роутер</span> · {routerChoice(snapshot)}</div>
    {snapshot.router.requiresOnt && <div><span>Оптический терминал (ONT)</span> · {
      terminal ? acquisition(terminal) : snapshot.router.ontMode === "client_has_ont" ? "свой" : "способ получения не выбран"
    }</div>}
  </>;
}
