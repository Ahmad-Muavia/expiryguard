"""Export the trained recogniser to ONNX for ONNX Runtime Web (fast WebAssembly SIMD inference).

  py -3.14 export_onnx.py runs/v2/best.pt ../public/models/datecode/datecode.onnx

BatchNorm is folded into the convolutions by the exporter (eval mode); dropout is removed.
Input  "image":  float32 [1, 1, 32, W]  (normalised exactly like train.normalize)
Output "logits": float32 [1, K, W/2]    (softmax over K = blank + charset per time step)
"""
from __future__ import annotations

import os
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import DateCodeNet  # noqa: E402


class Logits(torch.nn.Module):
    def __init__(self, net):
        super().__init__()
        self.net = net.net

    def forward(self, x):
        return self.net(x).squeeze(2)  # [N, K, T]


def main():
    ck, out = sys.argv[1], sys.argv[2]
    state = torch.load(ck, weights_only=False)
    model = DateCodeNet()
    model.load_state_dict(state["model"])
    model.eval()
    m = Logits(model).eval()
    x = torch.randn(1, 1, 32, 400)
    torch.onnx.export(m, (x,), out, input_names=["image"], output_names=["logits"],
                      dynamic_axes={"image": {3: "width"}, "logits": {2: "steps"}}, opset_version=17, dynamo=False)
    # check against PyTorch at two widths
    import onnxruntime as ort
    sess = ort.InferenceSession(out)
    for wdt in (64, 517):
        x = torch.randn(1, 1, 32, wdt)
        ref = m(x).detach().numpy()
        got = sess.run(None, {"image": x.numpy()})[0]
        print(wdt, ref.shape, got.shape, float(np.abs(ref - got).max()))
    print("wrote", out, os.path.getsize(out), "bytes")


if __name__ == "__main__":
    main()
