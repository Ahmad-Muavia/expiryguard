"""DateCodeNet: a small fully-convolutional CTC text-line recogniser.

Input : 1 x 32 x W grayscale line image, normalised per image ((x - mean) / std).
Output: (W/2) x (len(CHARSET) + 1) logits, class 0 = CTC blank.

Only Conv2d / BatchNorm / ReLU / MaxPool are used so that the exported model can be
executed by a ~150-line pure-JavaScript inference engine in the browser
(src/ml/convnet.js) with no external runtime.
"""
from __future__ import annotations

import json
import struct

import torch
from torch import nn

from glyphs import CHARSET

NUM_CLASSES = len(CHARSET) + 1  # + blank


def _cbr(i, o, k=(3, 3), s=(1, 1), p=(1, 1)):
    return [nn.Conv2d(i, o, k, stride=s, padding=p, bias=False), nn.BatchNorm2d(o), nn.ReLU(inplace=True)]


class DateCodeNet(nn.Module):
    def __init__(self):
        super().__init__()
        L = []
        L += _cbr(1, 32, (4, 4), (2, 2), (1, 1))                    # 16 x W/2
        L += _cbr(32, 48) + [nn.MaxPool2d((2, 1))]                    # 8 x W/2
        L += _cbr(48, 80) + _cbr(80, 80) + [nn.MaxPool2d((2, 1))]     # 4 x W/2
        L += _cbr(80, 128) + _cbr(128, 128) + [nn.MaxPool2d((2, 1))]  # 2 x W/2
        L += _cbr(128, 160, (2, 3), (1, 1), (0, 1))                   # 1 x W/2
        L += _cbr(160, 160, (1, 5), (1, 1), (0, 2))
        L += _cbr(160, 160, (1, 5), (1, 1), (0, 2))
        L += [nn.Dropout(0.1), nn.Conv2d(160, NUM_CLASSES, 1)]
        self.net = nn.Sequential(*L)

    def forward(self, x):            # x: N x 1 x 32 x W
        y = self.net(x)              # N x C x 1 x T
        return y.squeeze(2).permute(2, 0, 1)  # T x N x C (CTC layout)


def greedy_decode(logits: torch.Tensor) -> list[str]:
    """logits: T x N x C -> strings"""
    best = logits.argmax(-1).T.tolist()
    out = []
    for seq in best:
        s, prev = [], 0
        for k in seq:
            if k != prev and k != 0:
                s.append(CHARSET[k - 1])
            prev = k
        out.append("".join(s).strip())
    return out


# ---------------------------------------------------------------------------
# Export: fold BatchNorm into the convolutions and write model.json + weights.bin
# ---------------------------------------------------------------------------
@torch.no_grad()
def export(model: DateCodeNet, out_dir: str, meta: dict | None = None) -> None:
    import os
    model.eval()
    layers, blobs, offset = [], [], 0
    mods = list(model.net)
    i = 0
    while i < len(mods):
        m = mods[i]
        if isinstance(m, nn.Conv2d):
            w = m.weight.detach().clone().float()
            b = m.bias.detach().clone().float() if m.bias is not None else torch.zeros(m.out_channels)
            relu = False
            j = i + 1
            if j < len(mods) and isinstance(mods[j], nn.BatchNorm2d):
                bn = mods[j]
                scale = bn.weight / torch.sqrt(bn.running_var + bn.eps)
                w = w * scale[:, None, None, None]
                b = (b - bn.running_mean) * scale + bn.bias
                j += 1
            if j < len(mods) and isinstance(mods[j], nn.ReLU):
                relu = True
                j += 1
            layers.append({
                "type": "conv", "inC": m.in_channels, "outC": m.out_channels,
                "kh": m.kernel_size[0], "kw": m.kernel_size[1], "sh": m.stride[0], "sw": m.stride[1],
                "ph": m.padding[0], "pw": m.padding[1], "relu": relu,
                "w": offset, "b": offset + w.numel(),
            })
            blobs += [w.flatten(), b.flatten()]
            offset += w.numel() + b.numel()
            i = j
        elif isinstance(m, nn.MaxPool2d):
            k = m.kernel_size if isinstance(m.kernel_size, tuple) else (m.kernel_size, m.kernel_size)
            layers.append({"type": "maxpool", "kh": k[0], "kw": k[1]})
            i += 1
        else:  # Dropout: identity at inference
            i += 1
    flat = torch.cat(blobs).numpy().astype("<f4")
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "weights.bin"), "wb") as f:
        f.write(flat.tobytes())
    spec = {"name": "DateCodeNet", "inputHeight": 32, "downsample": 2, "charset": CHARSET, "blank": 0,
            "normalize": "per-image mean/std", "layers": layers, "numWeights": int(flat.size), **(meta or {})}
    with open(os.path.join(out_dir, "model.json"), "w", encoding="utf-8") as f:
        json.dump(spec, f, indent=1)
