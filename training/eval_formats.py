"""Per-format accuracy of a checkpoint: can the model read each kind of date exactly?

  py -3.14 eval_formats.py runs/v2/best.pt [runs/v3/best.pt ...] [--n 150]

For every format group (separators, US / global / Asian order, month-name spellings) and
both print kinds (dot-matrix / inkjet, solid ink), lines like "EXP 16 Nov 2027 L:1234" are
rendered with fixed seeds (never used for training) and the date must appear exactly in the
model's reading. Several checkpoints are evaluated on the same images.
"""
from __future__ import annotations

import json
import os
import random
import sys

import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import DateCodeNet, greedy_decode  # noqa: E402
from synth import render_line_sample, sample_style, widen_style  # noqa: E402
from textgen import (_pair_dates, extra_token, fmt_tokens, gen_code_line, gen_line, label_for)  # noqa: E402

# User-supplied Pakistani short codes (061025, 61025, 1025, 06 10 25, 06-Oct-25, "M 71026"...),
# normal and letter-spaced print. Appended after the other groups so their seeds do not change.
CODE_GROUPS = ["PK short codes (user formats)", "PK short codes, wide-spaced"]
from train import make_batch, MAX_W  # noqa: E402

NUM = lambda s: [f"DD{s}MM{s}YYYY", f"DD{s}MM{s}YY", f"MM{s}DD{s}YYYY", f"MM{s}DD{s}YY", f"YYYY{s}MM{s}DD", f"MM{s}YYYY"]

# group name -> (formats, month case or None for random)
GROUPS = {
    'separator "/"': (NUM("/"), None),
    'separator "-"': (NUM("-"), None),
    'separator "."': (NUM("."), None),
    'separator " "': (NUM(" "), None),
    "Global DD/MM/YYYY": (["DD/MM/YYYY", "DD-MM-YY", "DD.MM.YYYY", "DD MM YYYY"], None),
    "US MM/DD/YYYY": (["MM/DD/YYYY", "MM-DD-YY", "MM.DD.YYYY", "MM/DD/YY"], None),
    "Asian YYYY.MM.DD": (["YYYY.MM.DD", "YYYY/MM/DD", "YY.MM.DD", "YYYYMMDD", "YYYY-MM-DD"], None),
    "month NOV": (["DD MMM YYYY", "DD-MMM-YY", "MMM YYYY", "DDMMMYY"], "upper"),
    "month Nov": (["DD MMM YYYY", "DD-MMM-YY", "MMM YYYY", "DD.MMM.YYYY"], "title"),
    "month nov": (["DD MMM YYYY", "DD-MMM-YY", "MMM YYYY", "DD/MMM/YYYY"], "lower"),
    "month NOVEMBER": (["DD MMMM YYYY", "MMMM YYYY", "DD-MMMM-YYYY"], "upper"),
    "month November": (["DD MMMM YYYY", "MMMM YYYY", "MMMM DD, YYYY"], "title"),
    "month november": (["DD MMMM YYYY", "MMMM YYYY", "DD.MMMM.YYYY"], "lower"),
    "US AUG 28 26 / Nov 16, 2027": (["MMM DD YY", "MMM DD, YYYY", "MMM DD YYYY", "MMMM DD, YYYY"], None),
    "Asian 2027 NOV 16": (["YYYY MMM DD", "YYYY-MMM-DD", "YYYY.MMM.DD"], None),
}


def sample(rng, kind, fmts, case):
    st = sample_style(rng, force_kind=kind)
    mfg, exp = _pair_dates(rng)
    c = case or rng.choice(["upper", "title", "lower"])
    upper = c == "upper"
    date_txt, _ = fmt_tokens(exp, rng.choice(fmts), rng, c)
    parts = [label_for(rng.choice(["exp", "bb", "mfg"]), rng, upper, wide=True), date_txt]
    if rng.random() < 0.5:
        parts.append(extra_token(rng, upper))
    return st, " ".join(parts), date_txt


def build(group, kind, n, seed):
    fmts, case = GROUPS[group] if group in GROUPS else (None, None)
    rng = random.Random(seed)
    out = []
    while len(out) < n:
        if group in CODE_GROUPS:
            st = sample_style(rng, force_kind=kind)
            if "wide" in group:
                st = widen_style(st, rng)
            line = gen_code_line(rng, upper_only=rng.random() < 0.7)
            if not line.fields:
                continue
            text, dates = line.text, [f.text for f in line.fields]
        elif group == "Pakistani (original set)":
            st = sample_style(rng, force_kind=kind)
            line = gen_line(rng, upper_only=rng.random() < 0.7, wide=False)
            if not line.fields:
                continue
            text, dates = line.text, [f.text for f in line.fields]
        else:
            st, text, d = sample(rng, kind, fmts, case)
            dates = [d]
        img, t = render_line_sample(rng, text=text, style=st, max_w=10 ** 6)
        if not t or img.shape[1] > MAX_W or img.shape[1] // 2 < 2 * len(t) + 1:
            continue
        # the 5x7 font prints capitals only: expect what was actually printed
        want = [d if d in t else d.upper() for d in dates]
        if not all(w in t for w in want):
            continue
        out.append((img, t, want))
    return out


@torch.no_grad()
def score(model, data, bs=64):
    hit = 0
    for i in range(0, len(data), bs):
        chunk = data[i:i + bs]
        x, _, _, _ = make_batch([(img, t) for img, t, _ in chunk])
        for p, (_, _, want) in zip(greedy_decode(model(x)), chunk):
            hit += all(w in p for w in want)
    return 100 * hit / len(data)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    n = int(sys.argv[sys.argv.index("--n") + 1]) if "--n" in sys.argv else 150
    cks = [a for a in args if a.endswith(".pt")] or ["runs/v2/best.pt"]
    torch.set_num_threads(8)
    models = {}
    for ck in cks:
        m = DateCodeNet()
        m.load_state_dict(torch.load(ck, weights_only=False)["model"])
        m.eval()
        models[ck] = m
    groups = ["Pakistani (original set)"] + list(GROUPS) + CODE_GROUPS
    report = {}
    print(f"{'format group':32s} {'print':6s} " + " ".join(f"{os.path.basename(os.path.dirname(c)):>8s}" for c in cks))
    for gi, g in enumerate(groups):
        for ki, kind in enumerate(("dot", "solid")):
            data = build(g, kind, n, 909000 + gi * 10 + ki)
            row = {ck: round(score(m, data), 1) for ck, m in models.items()}
            report.setdefault(g, {})[kind] = row
            print(f"{g:32s} {kind:6s} " + " ".join(f"{row[c]:7.1f}%" for c in cks), flush=True)
    out = os.path.join(os.path.dirname(cks[-1]), "eval_formats.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"n_per_cell": n, "checkpoints": cks, "results": report}, f, indent=1)
    print("saved", out)


if __name__ == "__main__":
    main()
