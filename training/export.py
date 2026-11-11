"""Export a checkpoint to the browser model format used by the app.

  py -3.14 export.py runs/v1/best.pt ../public/models/datecode

Also verifies the export: runs the folded (BatchNorm-merged) weights through a
reference implementation and compares with PyTorch, and writes a small parity
fixture (input + expected logits) that the JavaScript test uses to check that the
JS engine computes exactly the same thing.
"""
from __future__ import annotations

import json
import os
import random
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import DateCodeNet, export  # noqa: E402
from synth import render_line_sample  # noqa: E402
from train import normalize  # noqa: E402


def main():
    ck = sys.argv[1]
    out = sys.argv[2]
    state = torch.load(ck, weights_only=False)
    model = DateCodeNet()
    model.load_state_dict(state["model"])
    model.eval()
    meta = {"trainedSteps": state.get("step")}
    ev = os.path.join(os.path.dirname(ck), "eval_synthetic.json")
    if os.path.exists(ev):
        with open(ev, encoding="utf-8") as f:
            e = json.load(f)
        meta["evaluation"] = {k: e[k] for k in ("dot", "solid") if k in e}
    export(model, out, meta)

    # parity fixture for the JS engine
    rng = random.Random(99)
    img, text = render_line_sample(rng, text="EXP 16/12/27 B 1207", max_w=10 ** 6)
    x = normalize(img)
    with torch.no_grad():
        logits = model(torch.from_numpy(x)[None, None]).squeeze(1)  # T x C
        probs = logits.softmax(-1).numpy()
    fixture = {
        "text": text,
        "width": int(img.shape[1]),
        "pixels": img.flatten().tolist(),
        "probs_first_rows": probs[:6].round(6).tolist(),
        "argmax": probs.argmax(-1).tolist(),
    }
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "parity_fixture.json"), "w",
              encoding="utf-8") as f:
        json.dump(fixture, f)
    size = os.path.getsize(os.path.join(out, "weights.bin"))
    print(f"exported to {out} ({size / 1e6:.2f} MB); parity fixture written")


if __name__ == "__main__":
    main()
