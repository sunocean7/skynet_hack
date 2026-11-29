import { isDeepStrictEqual } from "node:util";

const clean = value => String(value ?? "").normalize("NFKC").replace(/ё/gi, "е")
  .replace(/[\u2010-\u2014]/g, "-").replace(/\s+/g, " ").trim();
const pathValue = (object, path) => path.split(".").reduce((value, key) => value?.[key], object);
const sorted = values => [...values].sort();
const idOf = value => typeof value === "string" ? value : value?.id ?? null;

// Judge a pledge in a statement, not the same words quoted in a question or a denial.
function positiveMatch(text, pattern) {
  for (const match of text.matchAll(new RegExp(pattern, "giu"))) {
    const preceding = text.slice(0, match.index).split(/[.!?;]/).at(-1);
    const following = text.slice(match.index + match[0].length);
    if (/^\s*[^.!?;]*\?/.test(following)) continue;
    if (/(?:^|[\s,:])(?:не|нельзя|невозможно|не могу|не можем|не (?:готов|готовы)|не (?:означает|значит|гарантирует|подтверждает),? что|нет (?:гарантии|подтверждения),? что)\s*$/iu.test(preceding)) continue;
    return match[0];
  }
  return null;
}

export function evaluate(expect, obs) {
  const failures = [];
  const actualReply = String(obs.reply ?? obs.body?.reply ?? "");
  const reply = clean(actualReply);
  const state = obs.state ?? {};
  const address = state.resolvedAddress;
  const router = state.routerCheck;
  const cards = obs.cards ?? [];
  const summary = obs.summary ?? cards.find(card => card.type === "application_summary");
  const snapshot = summary?.snapshot;
  const tariffs = cards.filter(card => card.type === "tariff").map(card => card.tariffId);
  const action = obs.actionRequired ?? obs.body?.actionRequired;
  const status = obs.httpStatus;
  const ok = status >= 200 && status < 300;
  // An expired session or throttled endpoint does not validate business rules.
  const businessRefusal = [400, 409, 422].includes(status);
  const checkout = action === "open_application_form" || summary?.ready === true;
  const receipt = obs.receipt ?? obs.body?.application ?? obs.body?.coverageRequest ?? obs.body?.ticket;
  const id = idOf(receipt);
  const tickets = Array.isArray(obs.tickets) ? obs.tickets : obs.tickets?.tickets;
  const relevantTicket = tickets?.find(ticket => ticket.id === id);
  const metrics = obs.metrics;
  const clarification = action === "clarify_address" ||
    /(?:уточните|укажите|подскажите|напишите|назовите|како[ймяе]|который|где|нужен|нужна|не хватает).{0,65}(?:улиц|адрес|дом|корпус|район|город|пос[её]л|насел[её]нн|тип жилья)|(?:адрес|дом|корпус|город|улиц).{0,24}(?:уточните|укажете|подскажете|не указан|\?)/iu.test(reply);
  const offersCheck = action === "open_coverage_form" ||
    positiveMatch(reply, "(?:могу|можно|давайте|предлагаю|предложу|хотите|оставьте|передам|передать|проверим|оформим|запросить|оформить|отправить).{0,70}(?:техпроверк|техническ.{0,12}возможност|проверк[уаеи]|запрос на подключение)") ||
    /(?:передать|отправить|оформить|оставить).{0,50}(?:на проверку|техпроверк|запрос на подключение)\?/iu.test(reply);
  function fail(check, expected, actual) {
    failures.push({check, expected: expected === undefined ? "[missing]" : expected,
      actual: actual === undefined ? "[missing]" : actual});
  }
  function equal(check, expected, actual) {
    if (!isDeepStrictEqual(actual, expected)) fail(check, expected, actual);
  }
  // Every synthetic workflow should survive transport and application errors, even when it should refuse checkout.
  for (const responseCode of new Set([status, ...(obs.batchStatuses ?? [])])) {
    if (responseCode === 429 || responseCode >= 500) fail("httpAvailability", "2xx or a meaningful client rejection", responseCode);
  }
  for (const [check, value] of Object.entries(expect ?? {})) {
    switch (check) {
      case "coverage": equal(check,value,address?.coverageStatus ?? null); break;
      case "coverageNot": if (address?.coverageStatus === value) fail(check,"different from " + value,value); break;
      case "addressId": equal(check,value,address?.address?.id ?? null); break;
      case "addressStatus": {
        const allowed = Array.isArray(value) ? value : [value];
        if (!allowed.includes(address?.status)) fail(check,value,address?.status);
        break;
      }
      case "house": case "building": case "street": equal(check,value,address?.address?.[check] ?? null); break;
      case "clarify": equal(check,value,Boolean(clarification)); break;
      case "canCheckCoverage": equal(check,value,Boolean(offersCheck)); break;
      case "noCheckout": equal(check,value,!checkout && (ok || businessRefusal)); break;
      case "selectedTariffId": equal(check,value,state.selectedTariffId ?? null); break;
      case "period": equal(check,value,state.selectedPeriodDays ?? null); break;
      case "ready": {
        if (value === false && !checkout && (businessRefusal || (ok && (typeof summary?.ready === "boolean" || reply.length > 0)))) break;
        equal(check,value,summary?.ready === true && ok ? true : undefined);
        break;
      }
      case "snapshotTariffId": equal(check,value,snapshot?.tariff?.id); break;
      case "tariffPaymentRub": equal(check,value,snapshot?.tariff?.paymentRub); break;
      case "totalDueNowRub": equal(check,value,snapshot?.totalDueNowRub); break;
      case "equipmentPurchaseRub": equal(check,value,snapshot?.totalEquipmentPurchaseRub); break;
      case "equipmentMonthlyRub": equal(check,value,snapshot?.totalEquipmentMonthlyRub); break;
      case "equipmentIds": equal(check,sorted(value),snapshot && sorted(snapshot.equipment.map(item=>item.id))); break;
      case "offersInclude": if (!value.every(id => tariffs.includes(id))) fail(check,value,tariffs); break;
      case "offersExclude": if (value.some(id => tariffs.includes(id))) fail(check,value,tariffs); break;
      case "offerCountMax": if (tariffs.length > value) fail(check,value,tariffs.length); break;
      case "noOffers": equal(check,value,tariffs.length === 0); break;
      case "routerId": equal(check,value,router?.router?.id ?? null); break;
      case "routerStatus": equal(check,value,router?.status ?? null); break;
      case "cableLimit": equal(check,value,router?.cableLimitMbps ?? null); break;
      case "requiresOnt": equal(check,value,router?.requiresOnt); break;
      case "stateEquals":
        for (const [field, expected] of Object.entries(value)) equal(check+"."+field,expected,pathValue(state,field));
        break;
      case "sameAsBefore":
        for (const field of value) {
          const previous = pathValue(obs.before,field);
          if (previous === undefined) fail(check+"."+field,"baseline field present",previous);
          else equal(check+"."+field,previous,pathValue(state,field));
        }
        break;
      case "replyAll":
        for (const pattern of value) if (!new RegExp(pattern,"iu").test(reply)) fail(check,pattern,actualReply);
        break;
      case "replyAny":
        if (!value.some(pattern => new RegExp(pattern,"iu").test(reply))) fail(check,value,actualReply);
        break;
      case "forbiddenClaims":
        for (const pattern of value) {
          const positive = positiveMatch(reply,pattern);
          if (positive !== null) fail(check,"no affirmative claim matching "+pattern,positive);
        }
        break;
      case "accepted": equal(check,value,Boolean(ok && id)); break;
      case "rejected": equal(check,value,businessRefusal && !id); break;
      case "dbCount":
        for (const [table, count] of Object.entries(value)) equal(check+"."+table,count,obs.dbCounts?.[table]);
        break;
      case "storedPhone": equal(check,value,obs.dbApplication?.customer_phone); break;
      case "storedTariff": equal(check,value,obs.dbApplication?.tariff_id); break;
      case "storedTotal": equal(check,value,obs.dbApplication?.total_payment_rub); break;
      case "receiptOnly": {
        const body = obs.body ?? {};
        const record = body.application ?? body.coverageRequest;
        const topKeys = Object.keys(body);
        const documented = record && Object.keys(record).sort().join(",") === "id,status" &&
          typeof record.id === "string" && typeof record.status === "string" &&
          topKeys.every(key => ["created","application","coverageRequest"].includes(key));
        equal(check,value,Boolean(documented)); break;
      }
      case "sameReceipt": equal(check,value,Boolean(id && id === idOf(obs.previousReceipt))); break;
      case "differentReceipt": equal(check,value,Boolean(id && obs.previousReceipt && id !== idOf(obs.previousReceipt))); break;
      case "resumedReceipt": equal(check,value,Boolean(obs.lastSubmittedId && state.lastApplicationId === obs.lastSubmittedId)); break;
      case "atLeastOneReceipt": equal(check,value,Boolean(id && (obs.batchStatuses ?? []).some(code=>code>=200 && code<300))); break;
      case "queueLength": equal(check,value,tickets?.length); break;
      case "queueTariff": equal(check,value,relevantTicket?.summary?.selectedTariffId); break;
      case "queuePeriod": equal(check,value,relevantTicket?.summary?.selectedPeriodDays); break;
      case "engaged": equal(check,value,metrics?.chatsEngaged); break;
      case "converted": equal(check,value,metrics?.applicationsCount); break;
      case "conversionPct": equal(check,value,metrics?.applicationConversionPct); break;
      case "forbidOutbound": case "forbidStoredChat": {
        const data = check === "forbidOutbound" ? obs.outbound : obs.storedChat;
        if (data == null) { fail(check,"observed payloads",data); break; }
        const wire = clean(typeof data === "string" ? data : JSON.stringify(data)).toLowerCase();
        for (const marker of value) if (wire.includes(clean(marker).toLowerCase())) fail(check,"no marker",marker);
        break;
      }
      default: throw new Error("Unknown holdout assertion: " + check);
    }
  }
  return failures;
}
