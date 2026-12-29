"""Quantise the exported recogniser to 8-bit integers: a quarter of the size and about 1.6x faster
in the browser, at the same accuracy (see the figures it prints).

  py -3.14 quantize_onnx.py datecode_float.onnx ../public/models/datecode/datecode.onnx

datecode_float.onnx is what export_onnx.py wrote for the trained model. Weights are stored as INT8 per channel. The range of the
values between the layers is measured on synthetic lines made with a seed not used for training.
weights.bin (the plain-JavaScript fallback) keeps the original 32-bit weights.
"""
from __future__ import annotations

import os
import random
import sys
import tempfile

import onnxruntime as ort
from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static
from onnxruntime.quantization.shape_inference import quant_pre_process

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from glyphs import CHARSET  # noqa: E402
from synth import render_line_sample, sample_style  # noqa: E402
from textgen import gen_line  # noqa: E402
from train import MAX_W, cer, normalize  # noqa: E402


def make_lines(seed, n, kind=None):
    rng, out = random.Random(seed), []
    while len(out) < n:
        try:
            if kind:
                style = sample_style(rng, force_kind=kind)
                upper = (kind == "dot" and rng.random() < 0.9) or rng.random() < 0.5
                img, text = render_line_sample(rng, text=gen_line(rng, upper_only=upper).text, style=style, max_w=10**6)
            else:
                img, text = render_line_sample(rng, max_w=10**6)
        except Exception:  # a font without one of the characters
            continue
        if text and img.shape[1] <= MAX_W and img.shape[1] // 2 >= 2 * len(text) + 1:
            out.append((img, text))
    return out


class Lines(CalibrationDataReader):
    def __init__(self, lines):
        self.it = iter([{"image": normalize(img)[None, None]} for img, _ in lines])

    def get_next(self):
        return next(self.it, None)


def score(path, lines):
    sess = ort.InferenceSession(path)
    errors = chars = exact = 0
    for img, text in lines:
        best = sess.run(None, {"image": normalize(img)[None, None]})[0][0].argmax(0)
        read = "".join(CHARSET[b - 1] for a, b in zip([0, *best[:-1]], best) if b and b != a).strip()
        e = cer(read, text)
        errors, chars, exact = errors + e, chars + len(text), exact + (e == 0)
    return f"character error {100 * errors / chars:.2f} %, exact lines {100 * exact / len(lines):.1f} %"


def main():
    src, out = sys.argv[1], sys.argv[2]
    with tempfile.TemporaryDirectory() as tmp:
        pre = os.path.join(tmp, "pre.onnx")
        quant_pre_process(src, pre, skip_symbolic_shape=True)
        quantize_static(pre, out, Lines(make_lines(777001, 160)), quant_format=QuantFormat.QDQ, per_channel=True,
                        activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8)
    for kind, seed, n in (("dot", 777002, 500), ("solid", 777003, 300)):
        lines = make_lines(seed, n, kind)
        print(f"{kind:5}  32-bit: {score(src, lines)}  |  8-bit: {score(out, lines)}")
    print("wrote", out, os.path.getsize(out), "bytes")


if __name__ == "__main__":
    main()
