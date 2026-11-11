"""Train DateCodeNet on synthetic Pakistani date-code lines.

  py -3.14 train.py --steps 5000 --out runs/v1

Data are generated on the fly (every batch is new), so the model never sees the same
image twice. A fixed validation set (seed 12345) is used for model selection; the final
held-out evaluation lives in evaluate.py and uses different seeds.
"""
from __future__ import annotations

import argparse
import os
import random
import sys
import time

import numpy as np
import torch
from torch import nn
from torch.utils.data import DataLoader, IterableDataset

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from glyphs import CHARSET  # noqa: E402
from model import DateCodeNet, greedy_decode, export  # noqa: E402
from synth import render_line_sample  # noqa: E402

CHAR_TO_IDX = {c: i + 1 for i, c in enumerate(CHARSET)}
MAX_W = 800


def normalize(img: np.ndarray) -> np.ndarray:
    """Must match src/ml/dateCodeReader.js normalizeLine()."""
    x = img.astype(np.float32) / 255.0
    return (x - x.mean()) / (x.std() + 0.01)


def make_batch(samples):
    W = max(s[0].shape[1] for s in samples)
    W = (W + 1) // 2 * 2
    x = np.zeros((len(samples), 1, 32, W), np.float32)
    targets, lens = [], []
    for i, (img, t) in enumerate(samples):
        x[i, 0, :, : img.shape[1]] = normalize(img)
        ids = [CHAR_TO_IDX[c] for c in t]
        targets += ids
        lens.append(len(ids))
    return torch.from_numpy(x), torch.tensor(targets, dtype=torch.long), torch.tensor(lens, dtype=torch.long), \
        [s[1] for s in samples]


def gen_valid(rng):
    while True:
        try:
            img, t = render_line_sample(rng, max_w=10 ** 6)
        except Exception as e:  # a rare bad random combination must not stop training
            print("skipped sample:", repr(e), flush=True)
            continue
        if img.shape[1] <= MAX_W and img.shape[1] // 2 >= 2 * len(t) + 1 and t:
            return img, t


class SynthBatches(IterableDataset):
    def __init__(self, batch_size: int, seed: int, pool: int = 8):
        self.bs, self.seed, self.pool = batch_size, seed, pool

    def __iter__(self):
        info = torch.utils.data.get_worker_info()
        wid = info.id if info else 0
        rng = random.Random(self.seed * 1000 + wid + int(time.time()))
        while True:
            samples = [gen_valid(rng) for _ in range(self.bs * self.pool)]
            samples.sort(key=lambda s: s[0].shape[1])  # bucket by width => little padding
            # pixel budget per batch keeps memory flat: wide lines -> fewer samples per batch
            budget = self.bs * 320
            batches, cur = [], []
            for smp in samples:
                if cur and (len(cur) + 1) * smp[0].shape[1] > budget:
                    batches.append(cur)
                    cur = []
                cur.append(smp)
            if cur:
                batches.append(cur)
            rng.shuffle(batches)
            for b in batches:
                yield make_batch(b)


def cer(pred: str, gt: str) -> int:
    """Levenshtein distance."""
    d = list(range(len(gt) + 1))
    for i, pc in enumerate(pred, 1):
        prev, d[0] = d[0], i
        for j, gc in enumerate(gt, 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (pc != gc))
            prev, d[j] = d[j], cur
    return d[len(gt)]


@torch.no_grad()
def evaluate(model, valid, bs=64):
    model.eval()
    errs = chars = exact = 0
    for i in range(0, len(valid), bs):
        x, _, _, texts = make_batch(valid[i:i + bs])
        preds = greedy_decode(model(x.to(memory_format=torch.channels_last)))
        for p, t in zip(preds, texts):
            e = cer(p, t)
            errs += e
            chars += len(t)
            exact += e == 0
    model.train()
    return errs / max(1, chars), exact / len(valid)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--steps", type=int, default=5000)
    ap.add_argument("--bs", type=int, default=64)
    ap.add_argument("--lr", type=float, default=2e-3)
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--out", default="runs/v1")
    ap.add_argument("--resume", default="")
    ap.add_argument("--init", default="", help="start from these weights with a fresh optimizer/schedule (fine-tuning)")
    ap.add_argument("--eval-every", type=int, default=500)
    args = ap.parse_args()
    torch.set_num_threads(args.threads)
    os.makedirs(args.out, exist_ok=True)

    vrng = random.Random(12345)
    valid = sorted([gen_valid(vrng) for _ in range(1200)], key=lambda s: s[0].shape[1])

    model = DateCodeNet().to(memory_format=torch.channels_last)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=args.lr, total_steps=args.steps, pct_start=0.08)
    start = 0
    if args.init:
        model.load_state_dict(torch.load(args.init, weights_only=False)["model"])
        print("initialised from", args.init, flush=True)
    if args.resume:
        ck = torch.load(args.resume, weights_only=False)
        model.load_state_dict(ck["model"])
        opt.load_state_dict(ck["opt"])
        sched.load_state_dict(ck["sched"])
        start = ck["step"]
    ctc = nn.CTCLoss(blank=0, zero_infinity=True)
    loader = DataLoader(SynthBatches(args.bs, seed=1), batch_size=None, num_workers=args.workers,
                        persistent_workers=True, prefetch_factor=2)
    best = 1e9
    t0 = time.time()
    run_loss = 0.0
    step = start
    log = open(os.path.join(args.out, "train_log.txt"), "a", encoding="utf-8")
    for x, tg, tl, _ in loader:
        if step >= args.steps:
            break
        x = x.to(memory_format=torch.channels_last)
        logits = model(x)
        lp = logits.log_softmax(-1)
        il = torch.full((x.shape[0],), lp.shape[0], dtype=torch.long)
        loss = ctc(lp, tg, il, tl)
        opt.zero_grad()
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 5.0)
        opt.step()
        sched.step()
        step += 1
        run_loss = 0.98 * run_loss + 0.02 * loss.item() if step > start + 1 else loss.item()
        if step % 50 == 0:
            msg = f"step {step} loss {run_loss:.3f} lr {sched.get_last_lr()[0]:.2e} {time.time() - t0:.0f}s"
            print(msg, flush=True)
            log.write(msg + "\n")
            log.flush()
        if step % args.eval_every == 0 or step == args.steps:
            c, acc = evaluate(model, valid)
            msg = f"== step {step} valid CER {c * 100:.2f}% line-acc {acc * 100:.1f}%"
            print(msg, flush=True)
            log.write(msg + "\n")
            log.flush()
            ck = {"model": model.state_dict(), "opt": opt.state_dict(), "sched": sched.state_dict(), "step": step}
            torch.save(ck, os.path.join(args.out, "last.pt"))
            if c < best:
                best = c
                torch.save(ck, os.path.join(args.out, "best.pt"))
    print("done; best valid CER", best)


if __name__ == "__main__":
    main()
