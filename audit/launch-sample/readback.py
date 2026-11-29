"""Print a buyer's visible conversation and persisted receipts from recorded API responses."""
import argparse
import json
from contextlib import ExitStack
from pathlib import Path
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def visible(card):
    kind = card["type"]
    if kind == "tariff":
        return f"{card['name']} {card['periodDays']}д/{card['paymentRub']} ₽ {card['paymentsRub']} ТВ={card['tv']} Иви={card['ivi']} IP={card['externalIp']}"
    if kind == "router_check":
        return card["explanation"]
    if kind == "router_offer":
        return f"{card['model']} {card['offer']}"
    if kind == "application_summary":
        if not card["ready"]:
            return f"форма не готова {card['missingFields']}"
        snap = card["snapshot"]
        return f"ФОРМА {snap['address']['text']}, {snap['tariff']['id']}/{snap['tariff']['periodDays']}, {snap['router']['clientModel']}, оборудование {snap['equipment']}, сейчас {snap['totalDueNowRub']} ₽"
    return str(card)


def describe(buyer, item, compact):
    print(f"\n{buyer['id']} {buyer['goal']}")
    for event in item["events"]:
        payload = event.get("input", {})
        data = event.get("data", {})
        kind = event["kind"]
        cards = data.get("cards", [])
        reply = data.get("reply", "")
        if kind == "buyer":
            print("  К", payload.get("message"))
        elif not compact:
            print("  Д", kind, payload.get("clientAction", ""), event.get("status"), event.get("note", ""))
        if not compact or kind == "buyer":
            if reply:
                print("  С", reply)
        if cards and not compact:
            for card in cards:
                print("  +", visible(card))
        elif cards:
            print("  +", ", ".join((c.get("tariffId") or c.get("routerModel") or c.get("routerId") or (visible(c) if c["type"]=="application_summary" else c["type"])) for c in cards))
        if event.get("route"):
            print("  →", event["route"], event["status"], data)
    for row in item["applications"]:
        print("  БД", row["id"], row["address_text"], row["tariff_id"], row["period_days"], row["selected_equipment_json"], row["total_payment_rub"], row["customer_phone"])
    for row in item["coverage"]:
        print("  БД", row["id"], row["address_text"], row["customer_phone"])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("revision")
    parser.add_argument("first", type=int)
    parser.add_argument("last", type=int)
    parser.add_argument("--compact", action="store_true")
    parser.add_argument("--evidence", type=Path)
    args = parser.parse_args()
    cases = [json.loads(b) for b in (HERE/"cases.jsonl").read_text(encoding="utf8").splitlines()]
    directory = ROOT/".wrangler"/"audit"/"launch-sample"/args.revision
    with ExitStack() as stack:
        if directory.is_dir() and args.evidence is None:
            load = lambda name: json.loads((directory/name).read_bytes())
        else:
            archive = stack.enter_context(ZipFile(args.evidence or HERE/f"evidence-{args.revision[:7]}.zip"))
            load = lambda name: json.loads(archive.read(name))
        if load("run.json")["revision"] != args.revision:
            raise ValueError("Recording revision differs")
        for buyer in cases[args.first-1:args.last]:
            describe(buyer, load(buyer["id"]+".json"), args.compact)


if __name__ == "__main__":
    main()
