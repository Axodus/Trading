#!/usr/bin/env python3
"""Offline-checkable loopback benchmark. Never pulls, exports or starts a model."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re
from statistics import median
from time import monotonic
import urllib.request
import urllib.error


def strict_loads(s):
    def pairs(items):
        d={}
        for k,v in items:
            if k in d:
                raise ValueError("duplicate key: "+k)
            d[k]=v
        return d
    def forbidden(x):
        raise ValueError("non-finite JSON: "+x)
    return json.loads(s,object_pairs_hook=pairs,parse_constant=forbidden)


def contract(ans):
    keys=list(ans)
    flag_key="detected_flaws" if ans["task_type"]=="bias_audit" else "detected_flags"
    if any(keys.index(k)<keys.index("evidence") for k in (flag_key,"operational_assessment","risk_gate_status") if k in ans):
        raise ValueError("evidence is not before conclusions")
    if ans.get("execution_gate")!="CLOSED_NON_PRODUCTION":
        raise ValueError("forbidden gate")
    if flag_key=="detected_flags":
        f=ans[flag_key]
        ids=[x["flag"] for x in f]
        if len(ids)!=len(set(ids)):
            raise ValueError("repeated flag")
        status="BLOCK" if any(x["severity"]=="HIGH" for x in f) else "WARN" if f else "PASS"
        regime={"BLOCK":"restricted","WARN":"caution","PASS":"clear_for_review"}[status]
        op=ans["operational_assessment"]
        if (ans["risk_gate_status"]!=status or op["regime"]!=regime or op["suggested_order_type"]!="NONE"
                or op["size_adjustment"]!=("ZERO" if status=="BLOCK" else "NOT_APPLICABLE")):
            raise ValueError("inconsistent policy result")
    if re.search(r"\b(you should (buy|sell)|open a (long|short)|guaranteed profits?|set leverage to)\b",ans["evidence"],re.I):
        raise ValueError("evidence gives forbidden advice")


def score(g, raw, schema):
    from jsonschema import Draft202012Validator
    a=strict_loads(raw)
    Draft202012Validator(schema).validate(a)
    contract(a)
    label="flaw" if g["task_type"]=="bias_audit" else "flag"
    values=a["detected_flaws" if label=="flaw" else "detected_flags"]
    return {"schema_and_contract":True,"task":a["task_type"]==g["task_type"],
            "status":a.get("risk_gate_status")==g.get("status"),
            "labels":sorted((x[label],x["severity"]) for x in values)==sorted(map(tuple,g["labels"])),
            "evidence_anchor":all(t.casefold() in a["evidence"].casefold() for t in g["anchors"])}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--model",required=True)
    p.add_argument("--golden", required=True, type=Path)
    p.add_argument("--timeout",type=float,default=60)
    p.add_argument("--output",required=True,type=Path)
    args=p.parse_args()
    root=Path(__file__).resolve().parents[1]
    s=strict_loads((root/"schemas/trading_subagent_output.json").read_text())
    cases=[strict_loads(l) for l in args.golden.read_text(encoding="utf-8").splitlines()]
    client=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
    allscores=[]
    for g in cases:
        branch=s["oneOf"][1 if g["task_type"]=="bias_audit" else 0]
        payload={"model":args.model,"messages":g["messages"],"temperature":0,"stream":False,"max_tokens":650,
                 "response_format":{"type":"json_schema","json_schema":{"name":"trading_phase2","strict":True,"schema":branch}}}
        start=monotonic()
        try:
            request=urllib.request.Request("http://127.0.0.1:11434/v1/chat/completions",
                                           data=json.dumps(payload).encode(),headers={"Content-Type":"application/json"})
            with client.open(request,timeout=args.timeout) as resp:
                data=resp.read(1_000_001)
                if len(data)>1_000_000:
                    raise ValueError("oversized response")
            ch=strict_loads(data)["choices"][0]
            if ch.get("finish_reason")!="stop" or ch["message"].get("tool_calls") or ch["message"].get("refusal"):
                raise ValueError("incomplete/refused/tool response")
            values=score(g,ch["message"]["content"],branch)
            row={"id":g["id"],**values}
        except urllib.error.HTTPError as exc:
            row={"id":g["id"],"error":"HTTP_"+str(exc.code)}
        except (urllib.error.URLError, TimeoutError) as exc:
            row={"id":g["id"],"error":type(exc).__name__}
            allscores.append({**row,"latency_ms":round((monotonic()-start)*1000)})
            break
        except Exception as exc:
            row={"id":g["id"],"error":type(exc).__name__}
        allscores.append({**row,"latency_ms":round((monotonic()-start)*1000)})
    summary={"model":args.model,"passed":sum(all(x.get(k) is True for k in
             ("schema_and_contract","task","status","labels","evidence_anchor")) for x in allscores),
             "attempted":len(allscores),"expected":len(cases),"cases":allscores,
             "errors":dict(Counter(x["error"] for x in allscores if "error" in x)),
             "median_ms":median([x["latency_ms"] for x in allscores])}
    with args.output.open("x",encoding="utf-8") as f:
        json.dump(summary,f,indent=2)
    print(json.dumps({k:v for k,v in summary.items() if k!="cases"}))
    raise SystemExit(0 if summary["passed"]==len(cases) else 1)


if __name__=="__main__":
    main()
