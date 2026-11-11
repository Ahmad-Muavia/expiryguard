"""Generate the end-to-end test set: photo-like images of whole date-code blocks.

  py -3.14 make_testset.py [out_dir] [n_dot] [n_solid]

Writes <out>/scene_XXX.pgm (grayscale, read by the Node test), scene_XXX.png (for
viewing / browser tests) and <out>/ground_truth.json with the true MFG/EXP/BB/PKD dates.
Seed 20260601 is never used for training.
"""
from __future__ import annotations

import json
import os
import random
import sys

import cv2

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from synth import render_scene  # noqa: E402


def write_pgm(path, gray):
    h, w = gray.shape
    with open(path, "wb") as f:
        f.write(f"P5\n{w} {h}\n255\n".encode())
        f.write(gray.tobytes())


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "testdata")
    n_dot = int(sys.argv[2]) if len(sys.argv) > 2 else 150
    n_solid = int(sys.argv[3]) if len(sys.argv) > 3 else 50
    os.makedirs(out, exist_ok=True)
    rng = random.Random(20260601)
    gts = []
    for i in range(n_dot + n_solid):
        kind = "dot" if i < n_dot else "solid"
        rgb, gt = render_scene(rng, kind)
        name = f"scene_{i:03d}"
        cv2.imwrite(os.path.join(out, name + ".png"), rgb[:, :, ::-1])
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        write_pgm(os.path.join(out, name + ".pgm"), gray)
        gts.append({"file": name, **gt})
    with open(os.path.join(out, "ground_truth.json"), "w", encoding="utf-8") as f:
        json.dump(gts, f, indent=1)
    print(f"wrote {len(gts)} scenes to {out}")


if __name__ == "__main__":
    main()
