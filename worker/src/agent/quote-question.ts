import { prepareApplication } from "../domain/applications.ts";
import type { Env, SessionState } from "../types.ts";

/** An informational preview uses the same snapshot as checkout and never commits the order. */
export async function answerTotalQuestion(env: Env, state: SessionState, text: string, date: string): Promise<string | null> {
  const total = /итого|итогов[а-я]* сумм|общ[а-я]* (?:сумм|стоимост)|во сколько (?:все |мне )?(?:обойдется|выйдет)|сколько.{0,25}(?:на старте|при подключении|получится в сумме|за все|платить сразу)|что входит в (?:расчет|сумму)|разбер[иите]*.{0,12}по (?:цене|сумме)/u;
  if (!total.test(text) || /если|вместо|сравн|друг[а-я]* тариф|беру|выбираю/u.test(text)) return null;
  if (!state.selectedTariffId)
    return "Первый платёж зависит от тарифа, срока оплаты, подключения дома и выбранного оборудования. После выбора тарифа я смогу показать эти суммы отдельно.";
  const prepared = await prepareApplication(env.DB, state, date);
  const snap = prepared.snapshot;
  if (!snap || prepared.missingFields.includes("valid_tariff"))
    return "Пока не могу подтвердить итог по этим условиям. Проверьте адрес и выберите доступный тариф.";
  const plan = snap.tariff;
  const details: string[] = [];
  if (plan.promotion) details.push("пополнение для активации " + plan.promotion.activation_topup_rub + " ₽");
  else if (plan.paymentRub != null) details.push("тариф «" + plan.name + "» за " + plan.periodDays + " дней — " + plan.paymentRub + " ₽");
  if (plan.connectionFeeRub != null) details.push("подключение — " + plan.connectionFeeRub + " ₽");
  if (snap.totalEquipmentPurchaseRub > 0) details.push("покупка оборудования — " + snap.totalEquipmentPurchaseRub + " ₽");
  if (snap.totalEquipmentMonthlyRub > 0) details.push("аренда за первый месяц — " + snap.totalEquipmentMonthlyRub + " ₽");
  let reply = "По выбранным позициям " + snap.totalDueNowRub + " ₽: " + details.join(", ") + ".";
  if (plan.connectionFeeRub == null) reply += " Отдельная цена подключения для дома в справочнике не указана.";
  if (!prepared.ready) reply += " Окончательный состав можно проверить, когда определимся с оборудованием.";
  return reply;
}
