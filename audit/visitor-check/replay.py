"""Re-run the frozen buyer panel on an archived Git revision in a temporary directory."""
import argparse
import hashlib
import json
import shutil
import subprocess
import tempfile
from pathlib import Path
from verify import HERE, verify

ROOT = HERE.parents[1]
def git(*args):
    return subprocess.check_output(["git","-C",str(ROOT),*args])

def comparable(path):
    def capture(r):
        turns=[]
        for e in r["events"]:
            data=e["data"]
            cards=[]
            for original in data.get("cards",[]):
                card=dict(original)
                if card.get("type")=="application_summary" and card.get("snapshot"):
                    snap=card["snapshot"]
                    cards.append([card["type"],snap["address"]["text"],snap["tariff"]["id"],snap["tariff"]["periodDays"],snap["equipment"],snap["totalDueNowRub"]])
                else: cards.append(card)
            turns.append([e["kind"],e["status"],e["input"].get("message"),e["input"].get("clientAction"),data.get("reply"),data.get("actionRequired"),cards])
        orders=[[a["address_text"],a["tariff_id"],a["period_days"],a["selected_equipment_json"],a["total_payment_rub"]] for a in r["applications"]]
        coverage=[[a["address_id"],a["address_text"],a["reason"],a["status"]] for a in r["coverage"]]
        return [r["id"],turns,orders,coverage,r["formIssues"]]
    return [capture(json.loads(l)) for l in path.read_text(encoding="utf8").splitlines()]

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--revision",default="ee644b26fba9e7116fba1c336c8afa64512e8eb7")
    parser.add_argument("--out",type=Path,help="Optional new directory for the replay evidence")
    args=parser.parse_args()
    revision=git("rev-parse","--verify",args.revision+"^{commit}").decode().strip()
    with tempfile.TemporaryDirectory(prefix="sky-visitor-input-") as scratch:
        project=Path(scratch)
        here=project/"audit"/"visitor-check"
        here.mkdir(parents=True)
        gitdir=git("rev-parse","--absolute-git-dir").decode().strip()
        (project/".git").write_text("gitdir: "+gitdir+"\n",encoding="utf8")
        eol=json.loads((HERE/"eol.json").read_text(encoding="utf8"))
        for line in (HERE/"frozen.sha256").read_text(encoding="utf-8-sig").strip().splitlines():
            digest,file=line.strip().split("  ")
            raw=(ROOT/file).read_bytes() if file.startswith("audit/") else git("show",revision+":"+file)
            chunks=raw.replace(b"\r\n",b"\n").split(b"\n")
            ending=eol[file]
            data=bytearray()
            for i,chunk in enumerate(chunks):
                data.extend(chunk)
                if i < len(chunks)-1:
                    crlf=(ending["default"]=="CRLF") != (i in ending["exceptions"])
                    data.extend(b"\r\n" if crlf else b"\n")
            if hashlib.sha256(data).hexdigest()!=digest: raise ValueError("Frozen source mismatch: "+file)
            p=project/file
            p.parent.mkdir(parents=True,exist_ok=True)
            p.write_bytes(data)
        for name in ["run.mjs","corpus.mjs","frozen.sha256"]:
            # The original runner and loader are UTF-8 with LF endings.
            (here/name).write_bytes((HERE/name).read_bytes().replace(b"\r\n",b"\n"))
        subprocess.run(["node",str(here/"run.mjs"),revision],check=True)
        baseline=HERE/f"raw-{revision[:7]}.jsonl"
        evidence=here/baseline.name
        if baseline.exists():
            assert comparable(baseline)==comparable(evidence), "Meaningful replies/cards/receipts changed"
            print("MATCH: all 100 visible conversations, form totals and stored business fields")
        print(json.dumps(verify(here,revision,(HERE/f"grades-{revision[:7]}.tsv").exists()),ensure_ascii=False))
        if args.out:
            args.out.mkdir(parents=True,exist_ok=False)
            for p in [evidence,here/f"run-{revision[:7]}.json"]: shutil.copyfile(p,args.out/p.name)
if __name__=="__main__":
    main()
