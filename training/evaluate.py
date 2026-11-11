"""Held-out evaluation of a trained checkpoint on synthetic line images.

  py -3.14 evaluate.py runs/v1/best.pt

Uses seeds that are never used in training (training seeds are time-based, validation
uses 12345). Reports character error rate (CER), exact-line accuracy, and date accuracy
(lines whose printed dates are all read exactly), separately for dot-matrix and solid print.
"""
from __future__ import annotations

import json
import os
import random
import re
import sys

import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import DateCodeNet, greedy_decode  # noqa: E402
from synth import render_line_sample, sample_style  # noqa: E402
from textgen import gen_line  # noqa: E402
from train import make_batch, cer, MAX_W  # noqa: E402

DATE_RE = re.compile(r"\d{1,4}[/.\-]\d{1,2}[/.\-]\d{2,4}|\d{1,2}[ .\-]?[A-Za-z]{3}[ .\-']?\d{2,4}|[A-Za-z]{3}[ .\-']?\d{2,4}|\d{2}[/.\-]\d{4}")


def build_set(seed: int, n: int, kind: str):
    rng = random.Random(seed)
    out = []
    while len(out) < n:
        st = sample_style(rng, force_kind=kind)
        upper = (kind == "dot" and rng.random() < 0.9) or rng.random() < 0.5
        line = gen_line(rng, upper_only=upper)
        img, t = render_line_sample(rng, text=line.text, style=st, max_w=10 ** 6)
        if not t or img.shape[1] > MAX_W or img.shape[1] // 2 < 2 * len(t) + 1:
            continue
        out.append((img, t))
    return out


@torch.no_grad()
def run(model, data, bs=64):
    data = sorted(data, key=lambda s: s[0].shape[1])
    res = []
    for i in range(0, len(data), bs):
        x, _, _, texts = make_batch(data[i:i + bs])
        preds = greedy_decode(model(x))
        res += list(zip(preds, texts))
    return res


def metrics(res):
    errs = sum(cer(p, t) for p, t in res)
    chars = sum(len(t) for _, t in res)
    exact = sum(p == t for p, t in res)
    dated = [(p, t) for p, t in res if DATE_RE.search(t)]
    date_ok = 0
    for p, t in dated:
        gt_dates = DATE_RE.findall(t)
        date_ok += all(d in p for d in gt_dates)
    return {
        "lines": len(res),
        "CER_%": round(100 * errs / max(1, chars), 2),
        "exact_line_%": round(100 * exact / len(res), 1),
        "lines_with_dates": len(dated),
        "dates_read_exactly_%": round(100 * date_ok / max(1, len(dated)), 1),
    }


def main():
    ck = sys.argv[1] if len(sys.argv) > 1 else "runs/v1/best.pt"
    n = int(sys.argv[2]) if len(sys.argv) > 2 else 1500
    torch.set_num_threads(8)
    model = DateCodeNet()
    state = torch.load(ck, weights_only=False)
    model.load_state_dict(state["model"])
    model.eval()
    report = {"checkpoint": ck, "step": state.get("step")}
    examples = {}
    for kind, seed in (("dot", 424242), ("solid", 515151)):
        res = run(model, build_set(seed, n, kind))
        report[kind] = metrics(res)
        examples[kind] = [{"pred": p, "truth": t} for p, t in res if p != t][:15]
    print(json.dumps(report, indent=1))
    out = os.path.join(os.path.dirname(ck), "eval_synthetic.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump({**report, "error_examples": examples}, f, indent=1)
    print("saved", out)


if __name__ == "__main__":
    main()
