"""Validate the 100 frozen messages, HTTP evidence, saved records and grade totals."""
import argparse
import csv
import hashlib
import json
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
ORDERS = {
    "01": ("address-film-10", "spb-t100", [], 850),
    "02": ("address-01", "spb-t400", ["cudy-wr3000"], 5200),
    "05": ("address-02", "spb-t1000", [], 2000),
    "08": ("address-film-10", "spb-t100", ["cudy-wr3000"], 4350),
    "10": ("address-01", "spb-t100", [], 850),
    "13": ("address-01", "spb-t800", [], 2000),
    "16": ("address-02", "spb-t500", [], 1700),
    "19": ("address-film-10", "spb-t100", [], 850),
    "22": ("address-film-10", "spb-t800", ["cudy-m3000"], 6500),
}
EXPECTED_TECH = {"30":None, "31":"address-04", "32":"address-05"}
def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()

def verify(run_dir, revision, grades=True):
    raw=run_dir/f"raw-{revision[:7]}.jsonl"
    meta=json.loads((run_dir/f"run-{revision[:7]}.json").read_text(encoding="utf8"))
    assert sha(raw)==meta["rawSha256"] and meta["revision"]==revision and meta["outboundAttempts"]==0 and meta["provider"]=="offline"
    rows=[json.loads(l) for l in raw.read_text(encoding="utf8").splitlines()]
    corpus=[s.split("|") for s in (HERE/"cases.txt").read_text(encoding="utf8").splitlines() if not s.startswith("#")]
    assert len({s[0] for s in corpus})==len(rows)==100
    if grades:
        with (HERE / f"grades-{revision[:7]}.tsv").open(encoding="utf8") as fp:
            marks=list(csv.DictReader(fp,delimiter="\t"))
        assert [m["id"] for m in marks]==[r["id"] for r in rows] and all(m["evidence"] for m in marks)
    all_grades=Counter()
    groups={}
    events=Counter()
    order_count=tech_count=0
    bad_order=[]
    bad_tech=[]
    for index,(fields,row) in enumerate(zip(corpus,rows,strict=True)):
        id_,family,outcome,turns,_=fields
        assert row["id"]==id_ and row["revision"]==revision
        buyers=[e["input"]["message"] for e in row["events"] if e["kind"]=="buyer"]
        assert buyers==turns.split(" ~ ") and all(200<=e["status"]<300 for e in row["events"])
        assert len(row["applications"])<=1 and len(row["coverage"])<=1
        events.update(e["kind"] for e in row["events"])
        if grades:
            m=marks[index]
            assert m["grade"] in {"full","partial","fail"}
            all_grades.update([m["grade"]])
            groups.setdefault(family,Counter()).update([m["grade"]])
        if row["applications"]:
            assert outcome=="submit" and any(e["kind"]=="submit" and e["input"].get("consent") for e in row["events"])
            app=row["applications"][0]
            snap=row["form"]["snapshot"]
            expected=ORDERS[id_]
            actual=(app["address_id"],app["tariff_id"],[i["id"] for i in json.loads(app["selected_equipment_json"])],app["total_payment_rub"])
            if actual!=expected or app["period_days"]!=30 or snap["totalDueNowRub"]!=expected[-1]:
                bad_order.append(id_)
            order_count+=1
        if row["coverage"]:
            assert outcome=="tech" and any(e["kind"]=="coverage_submit" and e["input"].get("consent") for e in row["events"])
            record=row["coverage"][0]
            if record["address_id"]!=EXPECTED_TECH[id_]: bad_tech.append(id_)
            tech_count+=1
    return {"dialogs":len(rows),"events":events,"grades":all_grades,"groups":groups,"stored_connections":order_count,"incorrect_connections":bad_order,"stored_coverage":tech_count,"incorrect_coverage_reference":bad_tech,"external_attempts":meta["outboundAttempts"]}

if __name__=="__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("--run-dir",type=Path,default=HERE)
    cli.add_argument("--revision",default="ee644b26fba9e7116fba1c336c8afa64512e8eb7")
    cli.add_argument("--skip-grades",action="store_true")
    args=cli.parse_args()
    print(json.dumps(verify(args.run_dir,args.revision,not args.skip_grades),ensure_ascii=False,indent=2))
