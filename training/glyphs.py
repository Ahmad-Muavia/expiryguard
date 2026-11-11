"""Glyph sources for synthetic dot-matrix / inkjet text.

Two kinds of glyphs are produced, both as boolean "printhead lattices"
(rows = nozzles fired vertically, columns = firing positions along the line):

1. A hand-made classic 5x7 dot-matrix font with several variants of the
   characters that differ between printer brands (0, 1, 2, 3, 4, 6, 7, 9).
2. Lattice glyphs sampled from the TrueType fonts installed on this machine:
   the glyph is rendered large, optionally thinned to a 1-px skeleton, and then
   sampled onto a coarse grid, which is exactly how printer fonts with 7-16
   vertical dots look.
"""
from __future__ import annotations

import glob
import os
import random
from functools import lru_cache

import numpy as np
from PIL import Image, ImageDraw, ImageFont

CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz/.-:,()#%+&' "

# ---------------------------------------------------------------------------
# 1) Classic 5x7 font. '#' = dot. Several variants for printer-specific shapes.
# ---------------------------------------------------------------------------
_F57 = {
    "0": [".###. #...# #...# #...# #...# #...# .###.",
          ".###. #...# #..## #.#.# ##..# #...# .###.",
          ".###. #...# #...# #.#.# #...# #...# .###."],
    "1": ["..#.. .##.. ..#.. ..#.. ..#.. ..#.. .###.",
          "..#.. .##.. #.#.. ..#.. ..#.. ..#.. ..#..",
          "...#. ..##. .#.#. ...#. ...#. ...#. ...#."],
    "2": [".###. #...# ....# ...#. ..#.. .#... #####",
          "####. ....# ....# .###. #.... #.... #####"],
    "3": ["##### ...#. ..#.. ...#. ....# #...# .###.",
          ".###. #...# ....# ..##. ....# #...# .###."],
    "4": ["...#. ..##. .#.#. #..#. ##### ...#. ...#.",
          "#.... #.... #..#. #..#. ##### ...#. ...#."],
    "5": ["##### #.... ####. ....# ....# #...# .###.",
          "##### #.... #.... ####. ....# ....# ####."],
    "6": ["..##. .#... #.... ####. #...# #...# .###.",
          ".###. #.... #.... ####. #...# #...# .###.",
          "#.... #.... #.... ####. #...# #...# ####."],
    "7": ["##### ....# ...#. ..#.. .#... .#... .#...",
          "##### ....# ....# ...#. ...#. ...#. ...#.",
          "##### #...# ...#. ..#.. ..#.. ..#.. ..#..",
          # curled top, short stem (Olper's milk carton coder, v5): like "2" without its bottom bar
          ".###. #...# ....# ...#. ..#.. ..#.. ..#..",
          "####. ....# ....# ...#. ..#.. .#... .#...",
          ".###. ....# ....# ...#. ..#.. .#... .#..."],
    "8": [".###. #...# #...# .###. #...# #...# .###."],
    "9": [".###. #...# #...# .#### ....# ...#. .##..",
          ".###. #...# #...# .#### ....# ....# .###.",
          ".###. #...# #...# .#### ....# ....# ....#"],
    "A": [".###. #...# #...# ##### #...# #...# #...#",
          "..#.. .#.#. #...# #...# ##### #...# #...#"],
    "B": ["####. #...# #...# ####. #...# #...# ####."],
    "C": [".###. #...# #.... #.... #.... #...# .###.",
          ".#### #.... #.... #.... #.... #.... .####"],
    "D": ["###.. #..#. #...# #...# #...# #..#. ###..",
          "####. #...# #...# #...# #...# #...# ####."],
    "E": ["##### #.... #.... ####. #.... #.... #####"],
    "F": ["##### #.... #.... ####. #.... #.... #...."],
    "G": [".###. #...# #.... #.### #...# #...# .####"],
    "H": ["#...# #...# #...# ##### #...# #...# #...#"],
    "I": [".###. ..#.. ..#.. ..#.. ..#.. ..#.. .###.",
          "..#.. ..#.. ..#.. ..#.. ..#.. ..#.. ..#.."],
    "J": ["..### ...#. ...#. ...#. ...#. #..#. .##.."],
    "K": ["#...# #..#. #.#.. ##... #.#.. #..#. #...#"],
    "L": ["#.... #.... #.... #.... #.... #.... #####"],
    "M": ["#...# ##.## #.#.# #.#.# #...# #...# #...#",
          "#...# ##.## #.#.# #...# #...# #...# #...#"],
    "N": ["#...# #...# ##..# #.#.# #..## #...# #...#"],
    "O": [".###. #...# #...# #...# #...# #...# .###."],
    "P": ["####. #...# #...# ####. #.... #.... #...."],
    "Q": [".###. #...# #...# #...# #.#.# #..#. .##.#"],
    "R": ["####. #...# #...# ####. #.#.. #..#. #...#"],
    "S": [".#### #.... #.... .###. ....# ....# ####.",
          ".###. #...# #.... .###. ....# #...# .###."],
    "T": ["##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#.."],
    "U": ["#...# #...# #...# #...# #...# #...# .###."],
    "V": ["#...# #...# #...# #...# #...# .#.#. ..#.."],
    "W": ["#...# #...# #...# #.#.# #.#.# #.#.# .#.#."],
    "X": ["#...# #...# .#.#. ..#.. .#.#. #...# #...#"],
    "Y": ["#...# #...# .#.#. ..#.. ..#.. ..#.. ..#.."],
    "Z": ["##### ....# ...#. ..#.. .#... #.... #####"],
    "/": ["....# ....# ...#. ..#.. .#... #.... #....",
          "..... ....# ...#. ..#.. .#... #.... ....."],
    ".": ["..... ..... ..... ..... ..... .##.. .##..",
          "..... ..... ..... ..... ..... ..... ..#.."],
    "-": ["..... ..... ..... ##### ..... ..... .....",
          "..... ..... ..... .###. ..... ..... ....."],
    ":": ["..... .##.. .##.. ..... .##.. .##.. .....",
          "..... ..#.. ..... ..... ..... ..#.. ....."],
    ",": ["..... ..... ..... ..... .##.. ..#.. .#..."],
    "(": ["...#. ..#.. .#... .#... .#... ..#.. ...#."],
    ")": [".#... ..#.. ...#. ...#. ...#. ..#.. .#..."],
    "#": [".#.#. .#.#. ##### .#.#. ##### .#.#. .#.#."],
    "%": ["##... ##..# ...#. ..#.. .#... #..## ...##"],
    "+": ["..... ..#.. ..#.. ##### ..#.. ..#.. ....."],
    "&": [".##.. #..#. #.#.. .#... #.#.# #..#. .##.#"],
    "'": ["..#.. ..#.. .#... ..... ..... ..... ....."],
}


def _parse(s: str) -> np.ndarray:
    rows = s.split()
    return np.array([[c == "#" for c in r] for r in rows], dtype=bool)


F57 = {ch: [_parse(v) for v in vs] for ch, vs in _F57.items()}


def trim_columns(g: np.ndarray, keep_min: int = 1) -> np.ndarray:
    """Remove empty columns on both sides (for proportional spacing of punctuation)."""
    cols = np.where(g.any(axis=0))[0]
    if len(cols) == 0:
        return g[:, :keep_min]
    return g[:, cols[0]: cols[-1] + 1]


# ---------------------------------------------------------------------------
# 2) Lattice glyphs from TrueType fonts
# ---------------------------------------------------------------------------
_FONT_DIR = os.environ.get("WINDIR", "C:/Windows") + "/Fonts"
# Fonts whose shapes resemble printer / label fonts; missing ones are skipped.
_PREFERRED = [
    "arial.ttf", "arialbd.ttf", "ARIALN.TTF", "consola.ttf", "consolab.ttf", "cour.ttf", "courbd.ttf",
    "lucon.ttf", "tahoma.ttf", "verdana.ttf", "segoeui.ttf", "calibri.ttf", "CascadiaMono.ttf",
    "trebuc.ttf", "LTYPE.TTF", "OCRAEXT.TTF", "ERASMD.TTF", "FRAMDCN.TTF", "GILC____.TTF",
    "seguisb.ttf", "corbel.ttf", "Candara.ttf", "framd.ttf", "BRLNSR.TTF", "AGENCYR.TTF",
]


def available_fonts() -> list[str]:
    found = []
    lower = {os.path.basename(p).lower(): p for p in glob.glob(_FONT_DIR + "/*")}
    for name in _PREFERRED:
        p = lower.get(name.lower())
        if p:
            found.append(p)
    return found


# Fonts used for solid (non-dotted) print. A wider set gives more variety.
_SOLID_EXTRA = ["times.ttf", "georgia.ttf", "arialbd.ttf", "impact.ttf", "BOOKOS.TTF", "GOTHIC.TTF",
                "GILSANUB.TTF", "comic.ttf", "pala.ttf", "CENTURY.TTF", "FRADM.TTF", "micross.ttf"]


def solid_fonts() -> list[str]:
    lower = {os.path.basename(p).lower(): p for p in glob.glob(_FONT_DIR + "/*")}
    out = available_fonts() + [lower[n.lower()] for n in _SOLID_EXTRA if n.lower() in lower]
    return sorted(set(out))


@lru_cache(maxsize=64)
def _pil_font(path: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(path, size)


def _skeletonize(mask: np.ndarray) -> np.ndarray:
    from skimage.morphology import skeletonize
    return skeletonize(mask)


@lru_cache(maxsize=6000)
def _glyph_render(path: str, ch: str, thin: bool):
    """Glyph mask (optionally thinned) as an integral image cropped to the glyph's columns,
    plus metrics. Cached per font/char; cropped and small so the cache stays ~100 MB max."""
    S = 64  # render size in px
    font = _pil_font(path, S)
    try:
        cap_box = font.getbbox("H")
    except Exception:
        return None
    cap_h = cap_box[3] - cap_box[1]
    if cap_h <= 0:
        return None
    asc, desc = font.getmetrics()
    img = Image.new("L", (S * 2, asc + desc + 8), 0)
    ImageDraw.Draw(img).text((S // 2, 4), ch, font=font, fill=255)
    a = np.asarray(img, dtype=np.float32) / 255.0
    if a.max() < 0.5:
        return None
    mask = a > 0.5
    if thin:
        # 1-px centre line of each stroke: lattice points nearest to it are fired
        mask = _skeletonize(mask)
    cols = np.where(mask.any(axis=0))[0]
    if len(cols) == 0:
        return None
    left, right = int(cols[0]), int(cols[-1]) + 1
    mask = mask[:, left:right]
    ii = np.pad(mask.astype(np.float32), ((1, 0), (1, 0))).cumsum(0).cumsum(1)
    return ii, mask.shape, cap_box, cap_h, asc, desc, 0, right - left


def ttf_lattice(path: str, ch: str, rows_cap: int, thin: bool, thresh: float, xdens: float) -> np.ndarray | None:
    """Sample a TrueType glyph onto a printhead lattice.

    rows_cap: number of dot rows covering the capital height.
    xdens: horizontal lattice density relative to vertical (1 = square grid).
    Rows cover the full line (cap top..descender) so glyphs share a baseline.
    """
    if ch == " ":
        return None
    r = _glyph_render(path, ch, thin)
    if r is None:
        return None
    ii, shape, cap_box, cap_h, asc, desc, left, right = r
    top = 4 + cap_box[1] - int(0.15 * cap_h)
    bottom = 4 + asc + desc
    pitch_y = cap_h / (rows_cap - 1)
    pitch_x = pitch_y / xdens
    ny = int(np.ceil((bottom - top) / pitch_y)) + 1
    nx = max(1, int(np.ceil((right - left) / pitch_x)) + 1)
    # each lattice point owns the cell around it (cells tile the glyph without overlap)
    ys = top + (np.arange(ny + 1) - 0.5) * pitch_y
    xs = left + (np.arange(nx + 1) - 0.5) * pitch_x
    yb = np.clip(np.round(ys).astype(int), 0, shape[0])
    xb = np.clip(np.round(xs).astype(int), 0, shape[1])
    y0, y1, x0, x1 = yb[:-1], yb[1:], xb[:-1], xb[1:]
    s = ii[y1][:, x1] - ii[y0][:, x1] - ii[y1][:, x0] + ii[y0][:, x0]
    area = np.maximum(1, (y1 - y0))[:, None] * np.maximum(1, (x1 - x0))[None, :]
    out = (s > 0.5) if thin else (s / area) > thresh
    return out


def ttf_baseline_row(path: str, rows_cap: int) -> int:
    """Row index (within ttf_lattice output) where the capital letters end."""
    S = 64
    font = _pil_font(path, S)
    cap_box = font.getbbox("H")
    cap_h = cap_box[3] - cap_box[1]
    pitch_y = cap_h / (rows_cap - 1)
    top = cap_box[1] - int(0.15 * cap_h)
    return int(round((cap_box[3] - top) / pitch_y))


def f57_glyph(ch: str, rng: random.Random, variant_pref: dict) -> np.ndarray | None:
    """5x7 glyph with a per-line consistent variant choice (one printer = one font)."""
    vs = F57.get(ch) or F57.get(ch.upper())
    if not vs:
        return None
    if ch not in variant_pref:
        variant_pref[ch] = rng.randrange(len(vs))
    return vs[variant_pref[ch] % len(vs)]
