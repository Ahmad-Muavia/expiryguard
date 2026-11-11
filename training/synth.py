"""Synthetic image generator for date-code lines (dot-matrix/inkjet and solid print).

render_line_sample(rng)  -> (uint8 image of height 32, text)        used for training
render_scene(rng)        -> (RGB uint8 photo-like image, ground truth) used for end-to-end tests

The dot-matrix simulation models how continuous-inkjet (CIJ) and dot-matrix coders print:
the printhead fires a column of R nozzles (R = 7..16 dots) while the product moves, so
vertical strokes become a column of separate dots and horizontal strokes, fired at a
higher horizontal rate, merge into dashes. Dot size, ink bleed, missing dots, wobble,
skew, bottle curvature, blur, glare, noise and JPEG artefacts are all randomised.
"""
from __future__ import annotations

import math
import random

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

import glyphs
from glyphs import CHARSET
from textgen import gen_code_line, gen_line, gen_label

H = 32  # model input height

_DOT_FONTS = glyphs.available_fonts()
_SOLID_FONTS = glyphs.solid_fonts()


# ---------------------------------------------------------------------------
# Style sampling
# ---------------------------------------------------------------------------
def sample_style(rng: random.Random, force_kind: str | None = None) -> dict:
    kind = force_kind or ("dot" if rng.random() < 0.72 else "solid")
    st = {"kind": kind, "shear": rng.gauss(0, 0.06) if rng.random() < 0.7 else rng.uniform(-0.25, 0.25)}
    if kind == "dot":
        src = "f57" if rng.random() < 0.55 else "ttf"
        st.update(
            src=src,
            font=rng.choice(_DOT_FONTS),
            rows_cap=7 if src == "f57" else rng.choice([7, 7, 8, 9, 9, 10, 12, 14, 16]),
            thin=rng.random() < 0.7,
            thresh=rng.uniform(0.2, 0.45),
            xdens=rng.choice([1.0, 1.0, 1.0, 1.25, 1.5]),
            hfill=rng.choice([1, 1, 2, 2, 3, 3, 4]),     # horizontal firing density between dots
            col_pitch=rng.uniform(0.75, 1.35),             # f57 column pitch relative to row pitch
            dot_r=rng.uniform(0.3, 0.62),                 # dot radius relative to row pitch
            dot_aspect=rng.uniform(0.8, 1.5),              # dots slightly wider than tall (motion)
            spacing=rng.choice([1, 1, 1, 2]) + rng.uniform(-0.2, 0.4),
            space_w=rng.uniform(3.5, 6.5),               # a space is about one character cell
            jitter=rng.uniform(0.0, 0.12),
            drop=rng.choice([0.0, 0.0, 0.01, 0.03, 0.06]),
            wobble=rng.uniform(0, 0.25) if rng.random() < 0.3 else 0.0,
            bold=rng.random() < 0.12,
            proportional=rng.random() < 0.5,
        )
    else:
        st.update(font=rng.choice(_SOLID_FONTS), bold=rng.random() < 0.25, tracking=rng.uniform(0.0, 0.15))
    return st


# ---------------------------------------------------------------------------
# Ink rendering (alpha map: 1 = ink)
# ---------------------------------------------------------------------------
def _densify(g: np.ndarray, k: int) -> list[tuple[float, int]]:
    """Lattice -> dot positions (x in lattice columns, y row) with k firings per column."""
    pts = []
    rows, cols = g.shape
    for r in range(rows):
        for c in range(cols):
            if not g[r, c]:
                continue
            pts.append((float(c), r))
            if c + 1 < cols and g[r, c + 1] and k > 1:
                for s in range(1, k):
                    pts.append((c + s / k, r))
    return pts


def render_dots(text: str, st: dict, rng: random.Random, pitch_y: float) -> tuple[np.ndarray, int]:
    """Render dot-matrix text. Returns (alpha, cap_top_px). pitch_y is the vertical dot pitch in px."""
    variant_pref: dict = {}
    dots = []  # (x_px, y_px)
    cursor = 0.0  # in px
    if st["src"] == "f57":
        px = pitch_y * st["col_pitch"]
        base_rows = 7
        for ch in text:
            if ch == " ":
                cursor += st["space_w"] * px
                continue
            g = glyphs.f57_glyph(ch, rng, variant_pref)
            if g is None:
                g = glyphs.f57_glyph("?", rng, variant_pref)
                if g is None:
                    cursor += 3 * px
                    continue
            if st["proportional"] and ch in ".:,'()/-1I":
                g = glyphs.trim_columns(g)
            for (cx, r) in _densify(g, st["hfill"]):
                dots.append((cursor + cx * px, r * pitch_y))
            cursor += (g.shape[1] + st["spacing"]) * px  # >= one empty column between glyphs
        rows_total = base_rows
        cap_top = 0
    else:
        font = st["font"]
        rc = st["rows_cap"]
        px = pitch_y / st["xdens"]
        rows_total = 0
        for ch in text:
            if ch == " ":
                gap = max(1.0, st["spacing"]) * px * 1.2
                cursor += max(2.5 * gap, st["space_w"] * pitch_y * 0.7)  # always clearly wider than a letter gap
                continue
            g = glyphs.ttf_lattice(font, ch, rc, st["thin"], round(st["thresh"], 2), st["xdens"])
            if g is None:
                cursor += 2 * px
                continue
            g2 = glyphs.trim_columns(g)
            rows_total = max(rows_total, g2.shape[0])
            for (cx, r) in _densify(g2, st["hfill"]):
                dots.append((cursor + cx * px, r * pitch_y))
            cursor += (g2.shape[1] - 1) * px + max(1.0, st["spacing"]) * px * 1.2
        cap_top = 0
    if not dots:
        return np.zeros((max(4, int(pitch_y * 8)), 8), np.float32), 0

    # wobble: smooth vertical drift along the line (printhead / conveyor vibration)
    xs = np.array([d[0] for d in dots])
    ys = np.array([d[1] for d in dots])
    if st["wobble"] > 0:
        ph = rng.uniform(0, 6.28)
        freq = rng.uniform(0.5, 2.0) / max(1.0, xs.max() + 1) * 2 * math.pi
        ys = ys + st["wobble"] * pitch_y * np.sin(xs * freq + ph)
    jit = st["jitter"] * pitch_y
    if jit > 0:
        nprng = np.random.default_rng(rng.randrange(1 << 30))
        xs = xs + nprng.normal(0, jit, xs.shape)
        ys = ys + nprng.normal(0, jit, ys.shape)

    r_px = max(0.6, st["dot_r"] * pitch_y)
    margin = int(r_px * 3 + 2)
    Wc = int(xs.max() + 2 * margin + 2)
    Hc = int(ys.max() + 2 * margin + 2)
    canvas = np.zeros((Hc, Wc), np.float32)
    SH = 4
    keep_p = 1.0 - st["drop"]
    for x, y in zip(xs, ys):
        if rng.random() > keep_p:
            continue
        rr = r_px * rng.uniform(0.8, 1.2)
        ax = max(1, int(rr * st["dot_aspect"] * (1 << SH)))
        ay = max(1, int(rr * (1 << SH)))
        inten = rng.uniform(0.65, 1.0)
        cv2.ellipse(canvas, (int((x + margin) * (1 << SH)), int((y + margin) * (1 << SH))), (ax, ay), 0, 0, 360,
                    inten, -1, cv2.LINE_AA, SH)
        if st["bold"]:
            cv2.ellipse(canvas, (int((x + margin + r_px * 0.9) * (1 << SH)), int((y + margin) * (1 << SH))),
                        (ax, ay), 0, 0, 360, inten, -1, cv2.LINE_AA, SH)
    # ink bleed
    s = r_px * rng.uniform(0.1, 0.5)
    if s > 0.3:
        canvas = cv2.GaussianBlur(canvas, (0, 0), s)
    return np.clip(canvas, 0, 1), margin


def render_solid(text: str, st: dict, rng: random.Random, cap_px: float) -> np.ndarray:
    size = max(6, int(round(cap_px / 0.72)))
    try:
        font = ImageFont.truetype(st["font"], size)
    except Exception:
        font = ImageFont.truetype(_SOLID_FONTS[0], size)
    asc, desc = font.getmetrics()
    track = st["tracking"] * size
    widths = [font.getlength(c) for c in text]
    W = int(sum(widths) + track * len(text) + size * 2 + 0.25 * size * text.count(' '))
    img = Image.new("L", (max(8, W), asc + desc + size // 2), 0)
    d = ImageDraw.Draw(img)
    x = size // 2
    sw = 1 if st["bold"] and size > 14 else 0
    # real labels space words clearly - also when the letters themselves are spaced out (tracking)
    widths = [w + (0.25 * size + 1.2 * track if c == " " else 0) for c, w in zip(text, widths)]
    for c, w in zip(text, widths):
        d.text((x, size // 4), c, font=font, fill=255, stroke_width=sw, stroke_fill=255)
        x += w + track
    a = np.asarray(img, np.float32) / 255.0
    return a


def crop_to_ink(a: np.ndarray, thr: float = 0.15) -> tuple[np.ndarray, tuple[int, int, int, int]]:
    ys, xs = np.where(a > thr)
    if len(ys) == 0:
        return a, (0, 0, a.shape[1], a.shape[0])
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    return a[y0:y1, x0:x1], (x0, y0, x1, y1)


def style_text(text: str, st: dict) -> str:
    """The 5x7 font has no lower case: such printers print everything in capitals."""
    return text.upper() if st["kind"] == "dot" and st["src"] == "f57" else text


def render_ink(text: str, st: dict, rng: random.Random, text_h: float) -> np.ndarray:
    """Alpha map tightly cropped to the ink, with the capital height ~= text_h px."""
    text = style_text(text, st)
    if st["kind"] == "dot":
        rows = 7 if st["src"] == "f57" else st["rows_cap"]
        pitch = text_h / (rows - 1 + st["dot_r"] * 2)
        a, _ = render_dots(text, st, rng, pitch)
    else:
        a = render_solid(text, st, rng, text_h)
    a, _ = crop_to_ink(a, 0.08)
    return a


# ---------------------------------------------------------------------------
# Geometric and photometric augmentation
# ---------------------------------------------------------------------------
def warp_alpha(a: np.ndarray, rng: random.Random, shear: float, rot_deg: float, curve: float,
               pad: int) -> np.ndarray:
    a = np.pad(a, pad)
    h, w = a.shape
    # shear + rotation as one affine transform around the centre
    M = np.array([[1, -shear, shear * h / 2], [0, 1, 0]], np.float32)
    R = cv2.getRotationMatrix2D((w / 2, h / 2), rot_deg, 1.0)
    M3 = np.vstack([M, [0, 0, 1]])
    R3 = np.vstack([R, [0, 0, 1]])
    A = (R3 @ M3)[:2]
    a = cv2.warpAffine(a, A, (w, h), flags=cv2.INTER_LINEAR, borderValue=0)
    if abs(curve) > 1e-3:
        # bottle curvature: vertical displacement following a parabola along x
        xs = np.arange(w, dtype=np.float32)
        dy = curve * h * ((xs - w / 2) / (w / 2)) ** 2
        mapx = np.tile(xs, (h, 1))
        mapy = np.arange(h, dtype=np.float32)[:, None] + dy[None, :]
        a = cv2.remap(a, mapx, mapy.astype(np.float32), cv2.INTER_LINEAR, borderValue=0)
    return a


def background(rng: random.Random, h: int, w: int) -> np.ndarray:
    """Grey-level background: plastic/paper/foil/carton with gradient, texture and smudges."""
    nprng = np.random.default_rng(rng.randrange(1 << 30))
    base = rng.uniform(110, 250)
    bg = np.full((h, w), base, np.float32)
    # lighting gradient
    gx, gy = rng.uniform(-1, 1), rng.uniform(-1, 1)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    bg += (gx * (xx / max(1, w) - 0.5) + gy * (yy / max(1, h) - 0.5)) * rng.uniform(0, 60)
    # low-frequency texture
    if rng.random() < 0.7:
        small = nprng.normal(0, 1, (max(2, h // 8), max(2, w // 8))).astype(np.float32)
        tex = cv2.resize(small, (w, h), interpolation=cv2.INTER_CUBIC)
        bg += tex * rng.uniform(2, 14)
    # high-frequency grain (paper / matte plastic)
    if rng.random() < 0.6:
        bg += nprng.normal(0, rng.uniform(1, 8), (h, w)).astype(np.float32)
    # printed lines / edges from the package design
    for _ in range(rng.choice([0, 0, 0, 1, 2])):
        val = rng.uniform(-80, 40)
        if rng.random() < 0.5:
            y = rng.randrange(h)
            cv2.line(bg, (0, y), (w, y + rng.randint(-3, 3)), float(bg.mean() + val), rng.randint(1, 3))
        else:
            x = rng.randrange(w)
            cv2.line(bg, (x, 0), (x + rng.randint(-3, 3), h), float(bg.mean() + val), rng.randint(1, 3))
    # glare blob
    if rng.random() < 0.15:
        cx, cy = rng.randrange(w), rng.randrange(h)
        g = np.exp(-(((xx - cx) / (w * rng.uniform(0.05, 0.3))) ** 2 + ((yy - cy) / (h * rng.uniform(0.3, 1))) ** 2))
        bg += g * rng.uniform(30, 120)
    return bg


def photometric(img: np.ndarray, rng: random.Random, text_h: float) -> np.ndarray:
    """text_h: capital height in px at the current scale; blur is relative to it so text stays legible."""
    nprng = np.random.default_rng(rng.randrange(1 << 30))
    r = rng.random()
    if r < 0.55:
        s = rng.uniform(0.0, 0.07) * text_h
        if s > 0.3:
            img = cv2.GaussianBlur(img, (0, 0), s)
    elif r < 0.7:
        k = max(3, int(rng.uniform(0.04, 0.14) * text_h) | 1)
        kern = np.zeros((k, k), np.float32)
        kern[k // 2, :] = 1.0 / k
        if rng.random() < 0.5:
            kern = cv2.warpAffine(kern, cv2.getRotationMatrix2D((k / 2 - 0.5, k / 2 - 0.5), rng.uniform(0, 180), 1),
                                  (k, k))
            kern /= max(1e-6, kern.sum())
        img = cv2.filter2D(img, -1, kern)
    # sensor noise
    img = img + nprng.normal(0, rng.uniform(0, 10), img.shape).astype(np.float32)
    # contrast / brightness / gamma
    img = (img - 128) * rng.uniform(0.6, 1.3) + 128 + rng.uniform(-25, 25)
    img = np.clip(img, 0, 255)
    if rng.random() < 0.3:
        g = rng.uniform(0.6, 1.6)
        img = 255 * (img / 255) ** g
    return img


def jpeg(img: np.ndarray, rng: random.Random) -> np.ndarray:
    if rng.random() < 0.5:
        q = rng.randint(25, 90)
        ok, buf = cv2.imencode(".jpg", np.clip(img, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, q])
        if ok:
            img = cv2.imdecode(buf, cv2.IMREAD_GRAYSCALE).astype(np.float32)
    return img


# ---------------------------------------------------------------------------
# Training sample: one line, height 32
# ---------------------------------------------------------------------------
CODE_LINE_P = 0.2   # share of training lines drawn from gen_code_line (v4)


def widen_style(st: dict, rng: random.Random) -> dict:
    """Letter-spaced print ("7  1  0  2  6" on the Salva pack): gaps between characters about as
    wide as a character. A word space is kept clearly wider, so the model still learns that
    widely spaced digits belong to one code ("71026"), not to separate words."""
    st = dict(st)
    if st["kind"] == "dot":
        st["spacing"] = rng.uniform(2.5, 4.5)
        st["space_w"] = max(st["space_w"], st["spacing"] * 1.8 + 2.5)
    else:
        st["tracking"] = rng.uniform(0.3, 0.7)
    return st


def clean_text(t: str) -> str:
    t = "".join(c if c in CHARSET else " " for c in t)
    return " ".join(t.split())


def render_line_sample(rng: random.Random, text: str | None = None, style: dict | None = None,
                       max_w: int = 800) -> tuple[np.ndarray, str]:
    st = style or sample_style(rng)
    if text is None:
        upper = (st["kind"] == "dot" and rng.random() < 0.75) or rng.random() < 0.45
        if rng.random() < CODE_LINE_P:
            # short Pakistani codes ("M 71026", "MFG 021026 EXP 020627"), often widely spaced
            text = gen_code_line(rng, upper_only=upper).text
            if rng.random() < 0.4:
                st = widen_style(st, rng)
        else:
            text = gen_line(rng, upper_only=upper).text
    text = style_text(clean_text(text), st)
    if not text:
        text = "EXP"
    # render at ~2x the final size, then downscale (anti-aliasing like a camera)
    final_text_h = rng.uniform(12, 22)   # capital height in the final 32 px crop
    ss = rng.uniform(1.6, 3.0)
    text_h = final_text_h * ss
    a = render_ink(text, st, rng, text_h)
    pad = int(text_h * 0.8)
    a = warp_alpha(a, rng, st["shear"], rng.gauss(0, 1.2), rng.uniform(-0.12, 0.12) if rng.random() < 0.3 else 0.0, pad)
    a, (x0, y0, x1, y1) = crop_to_ink(a, 0.1)
    ink_h = a.shape[0]
    # crop window: vertical padding varies (line detector is imprecise), horizontal too
    top = int(ink_h * rng.uniform(0.04, 0.45))
    bot = int(ink_h * rng.uniform(0.04, 0.45))
    left = int(text_h * rng.uniform(0.05, 1.0))
    right = int(text_h * rng.uniform(0.05, 1.0))
    a = np.pad(a, ((top, bot), (left, right)))
    h, w = a.shape
    # fragments of neighbouring lines leaking into the crop
    if rng.random() < 0.25:
        other = render_ink(clean_text(gen_line(rng, True).text) or "X", st, rng, text_h)
        oh, ow = other.shape
        shift = rng.randint(-w // 4, w // 4)
        part = rng.uniform(0.1, 0.35)
        if rng.random() < 0.5:   # above
            seg = other[int(oh * (1 - part)):, :]
            ys = 0
        else:
            seg = other[: int(oh * part), :]
            ys = h - seg.shape[0]
        seg = seg[: max(0, h - 1), :]           # never taller than the crop
        if seg.shape[0] and ys > 0:
            ys = h - seg.shape[0]
        sh, sw = seg.shape
        xs0 = max(0, shift)
        xe = min(w, xs0 + sw)
        if xe > xs0 and sh > 0:
            a[ys:ys + sh, xs0:xe] = np.maximum(a[ys:ys + sh, xs0:xe], seg[: min(sh, h - ys), : xe - xs0])
    bg = background(rng, h, w)
    ink_level = rng.uniform(0, 70)
    if bg.mean() - ink_level < 90:   # keep the print readable (real codes are legible to a person)
        bg += 90 - (bg.mean() - ink_level)
    strength = rng.uniform(0.75, 1.0)
    img = bg * (1 - a * strength) + ink_level * a * strength
    img = photometric(img, rng, text_h)
    # downscale to H
    scale = H / img.shape[0]
    nw = max(8, min(max_w, int(round(img.shape[1] * scale))))
    img = cv2.resize(img, (nw, H), interpolation=cv2.INTER_AREA)
    img = jpeg(img, rng)
    if rng.random() < 0.12:   # light print on dark surface
        img = 255 - img
    return np.clip(img, 0, 255).astype(np.uint8), text


# ---------------------------------------------------------------------------
# Scene: a photo-like image of a whole date-code block (for end-to-end tests)
# ---------------------------------------------------------------------------
def render_scene(rng: random.Random, kind: str = "dot") -> tuple[np.ndarray, dict]:
    st = sample_style(rng, force_kind=kind)
    label = gen_label(rng, upper_only=(kind == "dot") or rng.random() < 0.6)
    text_h = rng.uniform(18, 60)
    line_gap = text_h * rng.uniform(0.5, 1.1)
    if label.kind == "columns":
        # keep the columns aligned like a real printed table: render each cell separately
        inks = []
        cells = [ln.text.split() if len(ln.text.split()) == 2 else [ln.text] for ln in label.lines]
        cell_inks = [[render_ink(clean_text(c) or "X", st, rng, text_h) for c in row] for row in cells]
        col_x = int(max(r[0].shape[1] for r in cell_inks) + text_h * rng.uniform(1.0, 2.5))
        for row in cell_inks:
            hh = max(c.shape[0] for c in row)
            ww = col_x + (row[1].shape[1] if len(row) > 1 else 0)
            canvas = np.zeros((hh, max(ww, row[0].shape[1])), np.float32)
            canvas[: row[0].shape[0], : row[0].shape[1]] = row[0]
            if len(row) > 1:
                canvas[: row[1].shape[0], col_x: col_x + row[1].shape[1]] = row[1]
            inks.append(canvas)
    else:
        inks = [render_ink(clean_text(ln.text) or "X", st, rng, text_h) for ln in label.lines]
    W = int(max(a.shape[1] for a in inks) + text_h * rng.uniform(1, 6))
    Hh = int(sum(a.shape[0] for a in inks) + line_gap * (len(inks) - 1) + text_h * rng.uniform(1.5, 5))
    alpha = np.zeros((Hh, W), np.float32)
    y = int(rng.uniform(0.3, 0.7) * (Hh - (sum(a.shape[0] for a in inks) + line_gap * (len(inks) - 1))))
    x0 = int(text_h * rng.uniform(0.3, 2))
    for a in inks:
        ah, aw = a.shape
        xo = x0 + (rng.randint(0, int(text_h)) if label.kind != "columns" else 0)
        xo = min(xo, W - aw)
        alpha[y:y + ah, xo:xo + aw] = np.maximum(alpha[y:y + ah, xo:xo + aw], a[: Hh - y, : W - xo])
        y += ah + int(line_gap)
    alpha = warp_alpha(alpha, rng, st["shear"], rng.gauss(0, 1.5), rng.uniform(-0.03, 0.03) if rng.random() < 0.3 else 0,
                       int(text_h))
    h, w = alpha.shape
    bg = background(rng, h, w)
    ink = rng.uniform(0, 60)
    if bg.mean() - ink < 60:
        bg += 70
    img = bg * (1 - alpha * rng.uniform(0.7, 1.0)) + ink * alpha
    img = photometric(img, rng, text_h)
    img = jpeg(img, rng)
    img = np.clip(img, 0, 255).astype(np.uint8)
    # colour tint (camera white balance / coloured packaging)
    tint = np.array([rng.uniform(0.85, 1.1), rng.uniform(0.85, 1.1), rng.uniform(0.85, 1.1)])
    rgb = np.clip(np.stack([img] * 3, -1) * tint, 0, 255).astype(np.uint8)
    gt = {
        "kind": label.kind,
        "style": st["kind"],
        "lines": [style_text(clean_text(ln.text), st) for ln in label.lines],
        "fields": [{"kind": f.kind, "value": f.value, "text": f.text} for ln in label.lines for f in ln.fields],
    }
    return rgb, gt


if __name__ == "__main__":
    import os
    import sys
    out = sys.argv[1] if len(sys.argv) > 1 else "samples"
    os.makedirs(out, exist_ok=True)
    rng = random.Random(7)
    rows = []
    for i in range(40):
        img, t = render_line_sample(rng)
        rows.append((img, t))
    # stack into a contact sheet
    W = max(r[0].shape[1] for r in rows)
    sheet = np.full((len(rows) * (H + 4), W), 255, np.uint8)
    for i, (im, t) in enumerate(rows):
        sheet[i * (H + 4): i * (H + 4) + H, : im.shape[1]] = im
        print(i, t)
    cv2.imwrite(os.path.join(out, "lines.png"), cv2.resize(sheet, None, fx=1.5, fy=1.5, interpolation=cv2.INTER_NEAREST))
    for i in range(4):
        im, gt = render_scene(rng, "dot")
        cv2.imwrite(os.path.join(out, f"scene{i}.png"), im)
        print(gt)
