"""Display only replies, cards from the client API, and persisted receipts."""
import argparse
import json
from pathlib import Path

HERE = Path(__file__).parent
def read(raw=None):
    path = raw or next(HERE.glob("raw-*.jsonl"))
    return [json.loads(s) for s in Path(path).read_text(encoding="utf-8").splitlines()]
def visible(c):
    t = c["type"]
    if t == "tariff":
        return f"{c['name']} {c['periodDays']}д/{c['paymentRub']}; {c.get('paymentsRub')} {c.get('explanation') or ''}"
    if t == "router_check": return c.get("explanation") or str(c)
    if t == "router_offer": return f"{c.get('model')} {c.get('offer')}"
    if t == "application_summary":
        s = c.get("snapshot")
        if not s: return "форма: не готова " + str(c.get("missingFields"))
        return f"форма: {s['address']['text']} {s['tariff']['id']} {s['tariff']['periodDays']}д {s['equipment']} {s['totalDueNowRub']}"
    return str(c)
def display(row):
    print("\n=== " + row["id"])
    for event in row["events"]:
        data=event["data"]
        if "message" in event["input"]: print("> " + event["input"]["message"])
        else: print("@", event["input"].get("clientAction") or event["kind"])
        print(data.get("reply") or (("HTTP " + str(event["status"])) if event["kind"] in ("submit","coverage_submit") else str(data.get("error") or "")))
        for card in data.get("cards",[]): print("  +",visible(card))
    for db in row["applications"]:
        print("БД:", db["address_text"],db["tariff_id"],db["period_days"],db["selected_equipment_json"],db["total_payment_rub"])
    for db in row["coverage"]:
        print("Д1:", db["address_text"])
if __name__=="__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("numbers",nargs="*",type=int)
    cli.add_argument("--raw")
    args=cli.parse_args()
    for row in read(args.raw):
        if not args.numbers or int(row["id"]) in args.numbers: display(row)
