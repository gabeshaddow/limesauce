# GEPA prompt evolution bridge for Mission Control.
# Mission Control (node) starts this with the agent-apps/prompt-evolve venv python:
#   python -u evolve.py  < config JSON on the first stdin line
# Every evaluation is sent back to node as a line "@@{json}" on stdout; node runs the
# app's own scorer (yt-score, Fireplace still vision check, caption score, 27B judge)
# and answers with one JSON line on stdin. The reflection model is the local 27B.
import json
import os
import sys
import time
import urllib.request

import gepa
from gepa.core.adapter import EvaluationBatch
from gepa.utils.stop_condition import MaxCandidateProposalsStopper

_rid = 0


def emit(obj):
    sys.stdout.write("@@" + json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def ask_node(obj):
    global _rid
    _rid += 1
    obj["rid"] = _rid
    emit(obj)
    while True:
        line = sys.stdin.readline()
        if not line:
            raise SystemExit("Mission Control closed the bridge.")
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        if msg.get("rid") == _rid:
            if msg.get("error"):
                raise RuntimeError(msg["error"])
            return msg


def read_server(path):
    with open(path, "r", encoding="utf-8") as f:
        j = json.load(f)
    return str(j.get("base_url") or "http://127.0.0.1:18434/v1").rstrip("/"), j.get("api_key") or ""


class LocalReflection:
    """Reflection LM: the local 27B, answer only (thinking off)."""

    def __init__(self, server_json, max_tokens=1800):
        self.base, self.key = read_server(server_json)
        self.max_tokens = max_tokens
        self.model = None
        self.calls = 0

    def _req(self, url, body=None, timeout=1800):
        h = {"content-type": "application/json"}
        if self.key:
            h["authorization"] = "Bearer " + self.key
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(url, data=data, headers=h, method="POST" if body is not None else "GET")
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))

    def __call__(self, prompt):
        if self.model is None:
            self.model = self._req(self.base + "/models", timeout=20)["data"][0]["id"]
        msgs = prompt if isinstance(prompt, list) else [{"role": "user", "content": prompt}]
        t0 = time.time()
        d = self._req(self.base + "/chat/completions", {
            "model": self.model, "messages": msgs, "temperature": 0.8, "max_tokens": self.max_tokens,
            "chat_template_kwargs": {"enable_thinking": False},
        })
        self.calls += 1
        text = (d["choices"][0]["message"].get("content") or "").strip()
        emit({"type": "reflect", "n": self.calls, "ms": int((time.time() - t0) * 1000)})
        return text


class BridgeAdapter:
    """Evaluation runs in Mission Control so the app's real scorers are used."""

    propose_new_texts = None

    def __init__(self, component):
        self.component = component

    def evaluate(self, batch, candidate, capture_traces=False):
        text = candidate[self.component]
        r = ask_node({"type": "eval", "candidate": text, "examples": batch})
        scores = [float(s) for s in r["scores"]]
        outs = r.get("outputs") or [None] * len(scores)
        fb = r.get("feedback") or [""] * len(scores)
        traj = [{"example": ex, "output": o, "feedback": f, "score": s} for ex, o, f, s in zip(batch, outs, fb, scores)] if capture_traces else None
        return EvaluationBatch(outputs=outs, scores=scores, trajectories=traj)

    def make_reflective_dataset(self, candidate, eval_batch, components_to_update):
        rows = []
        for t in eval_batch.trajectories or []:
            rows.append({
                "Inputs": json.dumps(t["example"], ensure_ascii=False),
                "Generated Outputs": json.dumps(t["output"], ensure_ascii=False)[:1500],
                "Feedback": "Score %.2f out of 1. %s" % (t["score"], t["feedback"]),
            })
        return {c: rows for c in components_to_update}


def main():
    cfg = json.loads(sys.stdin.readline())
    component = cfg.get("component", "prompt")
    examples = cfg["examples"]
    n = int(cfg.get("candidates", 20))
    mb = int(cfg.get("minibatch", min(3, len(examples))))
    budget = int(cfg.get("maxMetricCalls") or (len(examples) + n * (2 * mb + len(examples))))
    refl = LocalReflection(cfg["serverJson"])
    emit({"type": "start", "gepa": getattr(gepa, "__version__", "?"), "budget": budget, "candidates": n})
    res = gepa.optimize(
        seed_candidate={component: cfg["seed"]},
        trainset=examples,
        valset=examples,
        adapter=BridgeAdapter(component),
        reflection_lm=refl,
        max_metric_calls=budget,
        reflection_minibatch_size=mb,
        candidate_selection_strategy="pareto",
        reflection_prompt_template=cfg.get("reflectionTemplate") or None,
        stop_callbacks=[MaxCandidateProposalsStopper(n)],  # the budget the user sets = candidates proposed
        skip_perfect_score=True,
        cache_evaluation=True,
        display_progress_bar=False,
        seed=int(cfg.get("seed_rng", 0)),
        raise_on_exception=True,
    )
    emit({
        "type": "result",
        "candidates": [c[component] for c in res.candidates],
        "scores": list(res.val_aggregate_scores),
        "parents": [list(p) if p else [] for p in (getattr(res, "parents", None) or [[] for _ in res.candidates])],
        "best": res.best_idx,
        "metricCalls": getattr(res, "total_metric_calls", None),
        "reflections": refl.calls,
    })


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:  # reported to Mission Control, which marks the job failed
        emit({"type": "error", "error": "%s: %s" % (type(e).__name__, e)})
        sys.exit(1)
