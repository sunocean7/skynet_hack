import {encodeTerms} from "./lexicon.mjs";

export const gateway = "https://sky-signal-consult.alsimbaevkarim.chatgpt.site";
const model = "nvidia/nemotron-3-ultra-550b-a55b:free";

export function createConsultation(send = fetch) {
  let active = false;
  let nextCheck = 0;
  let checking;

  async function status() {
    if (Date.now() < nextCheck) return active;
    if (checking) return checking;
    checking = (async () => {
      try {
        const res = await send(gateway + "/api/demo-ai/status", {
          credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
          signal: AbortSignal.timeout(6500)
        });
        if (!res.ok) return false;
        const body = await res.json();
        return body.enabled === true && body.model === model;
      } catch { return false; }
    })();
    active = await checking;
    nextCheck = Date.now() + (active ? 300000 : 30000);
    checking = undefined;
    return active;
  }

  async function interpret(text, readState) {
    const terms = encodeTerms(text);
    if (!terms || !await status()) return null;
    try {
      const res = await send(gateway + "/api/demo-ai/interpret", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({terms, state: JSON.parse(readState())}),
        credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
        signal: AbortSignal.timeout(8500)
      });
      if (res.ok) {
        const hint = await res.json();
        if (hint.model === model && typeof hint.label === "string")
          return JSON.stringify({label: hint.label, clarification: hint.clarification, model});
      }
    } catch { /* Local interpretation remains available when offline or under load. */ }
    active = false;
    nextCheck = Date.now() + 30000;
    return null;
  }
  return {status, interpret};
}
