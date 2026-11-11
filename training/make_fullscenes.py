"""Held-out WHOLE-PRODUCT test photos: the date code is a small part of a busy package.

Each scene has an (invented) product name in large type, a tagline, small packaging text
(ingredients, net weight, price, address), a barcode, colourful package graphics, and the
date-code block printed small somewhere on the pack (dot-matrix or solid). Some scenes use
the REAL dot-matrix photo (realtest/bottle_dotmatrix.jpg) pasted onto the package instead of
a synthetic code. The whole photo then gets rotation, blur, noise and JPEG.

These are used only for testing (scripts/test-fullimage.mjs); nothing here is trained on.

    py -3.14 make_fullscenes.py [out_dir] [n_dot] [n_solid] [n_real]
"""
from __future__ import annotations

import json
import os
import random
import sys

import cv2
import numpy as np

from synth import (_SOLID_FONTS, clean_text, render_ink, render_solid, sample_style, style_text)
from textgen import gen_label

HERE = os.path.dirname(os.path.abspath(__file__))

BRANDS = ["Fresh Valley", "Golden Farm", "Royal Taste", "Pure Life", "Sunny Day", "Green Leaf", "Daily Joy",
          "Super Crisp", "Classic Home", "Desi Delight", "Mehran Foods", "Indus Gold", "Margalla", "Chenab",
          "Noor", "Zaiqa", "Bahar", "Shireen", "Al Madina", "Kohsar"]
PRODUCTS = ["Milk", "Rusk", "Biscuits", "Cooking Oil", "Tomato Ketchup", "Mango Juice", "Black Tea", "Yogurt",
            "Instant Noodles", "Pure Honey", "Mixed Fruit Jam", "Butter", "Corn Flakes", "Chilli Sauce",
            "Mineral Water", "Basmati Rice", "Chickpeas", "Custard Powder", "Tea Whitener", "Peanut Butter"]
TAGLINES = ["Taste of tradition", "100% natural", "Rich in calcium", "No preservatives", "Family pack",
            "New improved taste", "Made with real fruit", "Halal", "Since 1985", "Premium quality"]
INGREDIENTS = ("Ingredients: wheat flour, sugar, vegetable oil, milk solids, salt, raising agents, "
               "emulsifier, permitted flavours, vitamins A and D. Store in a cool and dry place. "
               "Keep away from direct sunlight. Manufactured and packed by an invented company, "
               "Industrial Estate, Lahore, Pakistan. Customer care: 0800-00000.")


def rand_color(rng, lo=0, hi=255):
    return np.array([rng.uniform(lo, hi) for _ in range(3)], np.float32)


def lum(c):
    return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]


def contrasting(rng, bg, min_diff=90):
    for _ in range(50):
        c = rand_color(rng)
        if abs(lum(c) - lum(bg)) >= min_diff:
            return c
    return np.array([0, 0, 0], np.float32) if lum(bg) > 128 else np.array([255, 255, 255], np.float32)


def paint(img, alpha, x, y, color, occupied=None):
    """Blend an alpha map onto img at (x, y) in `color`."""
    h, w = alpha.shape
    H, W = img.shape[:2]
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(W, x + w), min(H, y + h)
    if x1 <= x0 or y1 <= y0:
        return
    a = alpha[y0 - y:y1 - y, x0 - x:x1 - x][..., None]
    img[y0:y1, x0:x1] = img[y0:y1, x0:x1] * (1 - a) + color * a
    if occupied is not None:
        occupied.append((x0, y0, x1, y1))


def overlaps(box, boxes, margin=10):
    x0, y0, x1, y1 = box
    return any(not (x1 + margin < a or b + margin < x0 or y1 + margin < c or d + margin < y0) for a, c, b, d in boxes)


def place(rng, w, h, W, H, occupied, tries=200, region=None):
    rx0, ry0, rx1, ry1 = region or (0, 0, W, H)
    for _ in range(tries):
        if rx1 - rx0 - w <= 0 or ry1 - ry0 - h <= 0:
            break
        x = rng.randint(rx0, rx1 - w)
        y = rng.randint(ry0, ry1 - h)
        if not overlaps((x, y, x + w, y + h), occupied):
            return x, y
    return None


def text_alpha(text, rng, cap_px, font=None, bold=False):
    st = {"kind": "solid", "font": font or rng.choice(_SOLID_FONTS), "bold": bold, "tracking": rng.uniform(0, 0.06)}
    a = render_solid(text, st, rng, cap_px)
    ys, xs = np.where(a > 0.1)
    return a[ys.min():ys.max() + 1, xs.min():xs.max() + 1] if len(ys) else a


def wrap(text, n):
    words, lines, cur = text.split(), [], ""
    for wd in words:
        if len(cur) + len(wd) + 1 > n and cur:
            lines.append(cur)
            cur = wd
        else:
            cur = (cur + " " + wd).strip()
    if cur:
        lines.append(cur)
    return lines


def package_background(rng, H, W):
    base = rand_color(rng, 30, 255)
    img = np.ones((H, W, 3), np.float32) * base
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    img += ((xx / W - 0.5) * rng.uniform(-50, 50) + (yy / H - 0.5) * rng.uniform(-50, 50))[..., None]
    for _ in range(rng.randint(1, 4)):  # big design shapes
        c = rand_color(rng)
        mask = np.zeros((H, W), np.float32)
        if rng.random() < 0.5:
            cv2.ellipse(mask, (rng.randrange(W), rng.randrange(H)), (rng.randint(W // 8, W // 2), rng.randint(H // 8, H // 2)),
                        rng.uniform(0, 180), 0, 360, 1.0, -1)
        else:
            x, y = rng.randrange(W), rng.randrange(H)
            cv2.rectangle(mask, (x, y), (x + rng.randint(W // 6, W), y + rng.randint(H // 10, H // 3)), 1.0, -1)
        mask = cv2.GaussianBlur(mask, (0, 0), rng.uniform(1, 12))[..., None]
        img = img * (1 - mask * 0.85) + c * mask * 0.85
    return np.clip(img, 0, 255), base


def bg_at(img, x, y, w, h):
    return img[max(0, y):y + h, max(0, x):x + w].reshape(-1, 3).mean(0)


def barcode(rng, h):
    bars = []
    x = 0
    while x < h * 1.6:
        wbar = rng.choice([1, 1, 2, 3]) * max(1, h // 40)
        bars.append((x, wbar, rng.random() < 0.5))
        x += wbar
    W = int(x)
    a = np.zeros((h, W), np.float32)
    for bx, bw, on in bars:
        if on:
            a[:, bx:bx + bw] = 1
    return a


def date_block(rng, kind, text_h):
    """Synthetic date code as one alpha map; returns (alpha, ground truth)."""
    st = sample_style(rng, force_kind=kind)
    label = gen_label(rng, upper_only=(kind == "dot") or rng.random() < 0.6)
    gap = text_h * rng.uniform(0.5, 1.0)
    inks = [render_ink(clean_text(ln.text) or "X", st, rng, text_h) for ln in label.lines]
    W = max(a.shape[1] for a in inks) + int(text_h)
    Hh = int(sum(a.shape[0] for a in inks) + gap * (len(inks) - 1)) + 2
    alpha = np.zeros((Hh, W), np.float32)
    y = 0
    for a in inks:
        alpha[y:y + a.shape[0], :a.shape[1]] = np.maximum(alpha[y:y + a.shape[0], :a.shape[1]], a)
        y += a.shape[0] + int(gap)
    gt = {
        "style": st["kind"],
        "lines": [style_text(clean_text(ln.text), st) for ln in label.lines],
        "fields": [{"kind": f.kind, "value": f.value, "text": f.text} for ln in label.lines for f in ln.fields],
    }
    return alpha, gt


def real_block():
    g = cv2.imread(os.path.join(HERE, "realtest", "bottle_dotmatrix.jpg"), cv2.IMREAD_GRAYSCALE).astype(np.float32)
    gt = json.load(open(os.path.join(HERE, "realtest", "ground_truth.json"), encoding="utf-8"))[0]
    return g, {"style": "real", "lines": gt["lines"], "fields": gt["fields"]}


def make_scene(rng, kind):
    W, H = rng.choice([(1600, 1200), (1920, 1080), (1280, 960), (1200, 1600)])
    img, base = package_background(rng, H, W)
    occupied = []

    # product name (one or two lines, large)
    brand, product = rng.choice(BRANDS), rng.choice(PRODUCTS)
    two_lines = rng.random() < 0.5
    font = rng.choice(_SOLID_FONTS)
    cap = rng.uniform(0.045, 0.09) * min(W, H) * (1.0 if two_lines else 0.85)
    name_lines = [brand, product] if two_lines else [f"{brand} {product}"]
    if rng.random() < 0.3:
        name_lines = [t.upper() for t in name_lines]
    alphas = [text_alpha(t, rng, cap * (1 if i == 0 else rng.uniform(0.7, 1.0)), font, bold=rng.random() < 0.5)
              for i, t in enumerate(name_lines)]
    bw = max(a.shape[1] for a in alphas)
    if bw > W * 0.9:  # keep inside the pack
        f = W * 0.9 / bw
        alphas = [cv2.resize(a, (max(1, int(a.shape[1] * f)), max(1, int(a.shape[0] * f)))) for a in alphas]
        bw = max(a.shape[1] for a in alphas)
    bh = sum(a.shape[0] for a in alphas) + int(cap * 0.4) * (len(alphas) - 1)
    pos = place(rng, bw, bh, W, H, occupied, region=(int(W * 0.03), int(H * 0.05), int(W * 0.97), int(H * 0.6)))
    if pos is None:
        pos = (int((W - bw) / 2), int(H * 0.1))
    nx, ny = pos
    name_color = contrasting(rng, bg_at(img, nx, ny, bw, bh), 110)
    y = ny
    for a in alphas:
        paint(img, a, nx + (bw - a.shape[1]) // 2, y, name_color)
        y += a.shape[0] + int(cap * 0.4)
    occupied.append((nx, ny, nx + bw, ny + bh))

    # tagline
    tl = text_alpha(rng.choice(TAGLINES), rng, cap * rng.uniform(0.3, 0.45))
    p = place(rng, tl.shape[1], tl.shape[0], W, H, occupied)
    if p:
        paint(img, tl, *p, contrasting(rng, bg_at(img, *p, tl.shape[1], tl.shape[0])), occupied)

    # small packaging text: ingredients paragraph, net weight, price
    small = rng.uniform(9, 16)
    para = [text_alpha(t, rng, small) for t in wrap(INGREDIENTS, rng.randint(40, 70))[: rng.randint(3, 7)]]
    pw = max(a.shape[1] for a in para)
    ph = int(sum(a.shape[0] + small * 0.6 for a in para))
    p = place(rng, pw, ph, W, H, occupied)
    if p:
        col = contrasting(rng, bg_at(img, *p, pw, ph))
        y = p[1]
        for a in para:
            paint(img, a, p[0], y, col)
            y += int(a.shape[0] + small * 0.6)
        occupied.append((p[0], p[1], p[0] + pw, p[1] + ph))
    for t in [f"Net Wt. {rng.choice([90, 150, 250, 500, 1000])}g", f"Rs. {rng.randint(40, 900)}/-"]:
        if rng.random() < 0.7:
            a = text_alpha(t, rng, small * rng.uniform(1.2, 2.2))
            p = place(rng, a.shape[1], a.shape[0], W, H, occupied)
            if p:
                paint(img, a, *p, contrasting(rng, bg_at(img, *p, a.shape[1], a.shape[0])), occupied)

    # barcode on a white patch
    if rng.random() < 0.7:
        bc = barcode(rng, int(rng.uniform(0.08, 0.14) * min(W, H)))
        p = place(rng, bc.shape[1] + 20, bc.shape[0] + 20, W, H, occupied)
        if p:
            img[p[1]:p[1] + bc.shape[0] + 20, p[0]:p[0] + bc.shape[1] + 20] = 245
            paint(img, bc, p[0] + 10, p[1] + 10, np.zeros(3, np.float32), occupied)

    # the date code: small, somewhere on the pack, sometimes on a white/silver panel
    text_h = rng.uniform(13, 30)
    if kind == "real":
        g, gt = real_block()
        f = text_h * 2.0 / 120  # the real code's lines are ~60 px tall in the 1600 px photo
        g = cv2.resize(g, (int(g.shape[1] * f * rng.uniform(0.9, 1.6)), int(g.shape[0] * f * rng.uniform(0.9, 1.6))),
                       interpolation=cv2.INTER_AREA)
        p = place(rng, g.shape[1], g.shape[0], W, H, occupied) or (rng.randrange(max(1, W - g.shape[1])), rng.randrange(max(1, H - g.shape[0])))
        x, y = p
        img[y:y + g.shape[0], x:x + g.shape[1]] = g[: H - y, : W - x, None]
        box = (x, y, x + g.shape[1], y + g.shape[0])
    else:
        alpha, gt = date_block(rng, kind, text_h)
        pad = int(text_h * rng.uniform(0.6, 1.5))
        p = place(rng, alpha.shape[1] + 2 * pad, alpha.shape[0] + 2 * pad, W, H, occupied)
        if p is None:
            p = (rng.randrange(max(1, W - alpha.shape[1] - 2 * pad)), rng.randrange(max(1, H - alpha.shape[0] - 2 * pad)))
        x, y = p
        if rng.random() < 0.5:
            panel = rng.uniform(200, 250)
            img[y:y + alpha.shape[0] + 2 * pad, x:x + alpha.shape[1] + 2 * pad] = panel
        bgc = bg_at(img, x + pad, y + pad, alpha.shape[1], alpha.shape[0])
        ink = np.zeros(3, np.float32) + rng.uniform(0, 50) if lum(bgc) > 120 else np.zeros(3, np.float32) + rng.uniform(215, 255)
        paint(img, alpha, x + pad, y + pad, ink)
        box = (x, y, x + alpha.shape[1] + 2 * pad, y + alpha.shape[0] + 2 * pad)

    # whole-photo effects: slight rotation, blur (relative to the date text), noise, JPEG
    ang = rng.gauss(0, 2.5)
    M = cv2.getRotationMatrix2D((W / 2, H / 2), ang, 1.0)
    img = cv2.warpAffine(img, M, (W, H), borderMode=cv2.BORDER_REFLECT)
    if rng.random() < 0.6:
        img = cv2.GaussianBlur(img, (0, 0), rng.uniform(0.3, 0.06 * text_h + 0.3))
    nprng = np.random.default_rng(rng.randrange(1 << 30))
    img = img + nprng.normal(0, rng.uniform(1, 7), img.shape)
    img = np.clip(img * rng.uniform(0.75, 1.1) + rng.uniform(-20, 20), 0, 255).astype(np.uint8)
    ok, buf = cv2.imencode(".jpg", img[:, :, ::-1], [cv2.IMWRITE_JPEG_QUALITY, rng.randint(60, 92)])
    img = cv2.imdecode(buf, cv2.IMREAD_COLOR)  # BGR
    return img, {"name": " ".join(name_lines), "brand": brand, "product": product, "date_box": box, **gt}


def write_pgm(path, gray):
    h, w = gray.shape
    with open(path, "wb") as f:
        f.write(f"P5\n{w} {h}\n255\n".encode())
        f.write(gray.tobytes())


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "fullscenes")
    n_dot = int(sys.argv[2]) if len(sys.argv) > 2 else 40
    n_solid = int(sys.argv[3]) if len(sys.argv) > 3 else 20
    n_real = int(sys.argv[4]) if len(sys.argv) > 4 else 15
    os.makedirs(out, exist_ok=True)
    rng = random.Random(20261110)
    gts = []
    kinds = ["dot"] * n_dot + ["solid"] * n_solid + ["real"] * n_real
    for i, kind in enumerate(kinds):
        bgr, gt = make_scene(rng, kind)
        name = f"full_{i:03d}"
        cv2.imwrite(os.path.join(out, name + ".jpg"), bgr, [cv2.IMWRITE_JPEG_QUALITY, 95])
        write_pgm(os.path.join(out, name + ".pgm"), cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY))
        gts.append({"file": name, "kind": kind, **gt})
    with open(os.path.join(out, "ground_truth.json"), "w", encoding="utf-8") as f:
        json.dump(gts, f, indent=1)
    print(f"wrote {len(gts)} full-product scenes to {out}")


if __name__ == "__main__":
    main()
