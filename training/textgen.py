"""Text generator for date-code lines as printed on products sold in Pakistan.

Formats covered (collected from common Pakistani packaging):
  * Beverages / water bottles (CIJ inkjet):  "M 17/06/26  ST 183.81 RS 1205 01:34" / "E 16/12/27 1.5L F7 B 1207-1210"
  * Dairy / juice tetra packs:               "BEST BEFORE 15 MAR 2026", "EXP 15.03.26 L2 14:22", "BB 15MAR26"
  * Biscuits / snacks / confectionery:       "MFG 10-01-2026 EXP 09-07-2026", "PKD 10.01.26", "B.No 26A10",
                                              "Retail Price Rs. 50/-"
  * Medicines (DRAP style):                  "Mfg. Date: 01-2025", "Exp. Date: 12-2027", "Reg. No. 012345",
                                              "B.No. A2405", "MRP Rs.120"
  * Cooking oil / ghee / rice / spices:      "MFG: JAN 2026 EXP: JUL 2027", "Packing Date: 12-01-2026",
                                              "Expiry Date: 11/01/2028", "Use Before: 11.2027"
Dates are predominantly DAY-FIRST (DD/MM/YY[YY]) in Pakistan; ISO (YYYY-MM-DD) and
month-name formats also occur. Every generator returns (text, fields) where fields lists
the dates in the text with their label type and true value, so the same generator
is used both for training text and for the end-to-end test ground truth.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field
from datetime import date, timedelta

MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
MONTHS_LONG = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST",
               "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"]


@dataclass
class DateField:
    kind: str          # mfg | exp | bb | pkd
    value: str         # YYYY-MM-DD or YYYY-MM
    text: str          # how it was printed


@dataclass
class Line:
    text: str
    fields: list[DateField] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Date formatting
# ---------------------------------------------------------------------------
# (format id, weight, precision)
DAY_FORMATS = [
    ("DD/MM/YY", 14), ("DD/MM/YYYY", 12), ("DD-MM-YYYY", 10), ("DD-MM-YY", 6), ("DD.MM.YYYY", 8),
    ("DD.MM.YY", 8), ("DD MMM YYYY", 6), ("DD-MMM-YYYY", 5), ("DD-MMM-YY", 5), ("DDMMMYY", 4),
    ("DD MMM YY", 3), ("DD.MMM.YYYY", 2), ("YYYY-MM-DD", 3), ("YYYY/MM/DD", 1), ("DDMMYY", 1),
    ("DD/MM/YY_NOSPACE", 0),
]
MONTH_FORMATS = [
    ("MM/YYYY", 10), ("MM-YYYY", 10), ("MM.YYYY", 4), ("MMM YYYY", 8), ("MMM-YYYY", 6), ("MMM-YY", 5),
    ("MMM.YY", 2), ("MMM YY", 3), ("MM/YY", 5), ("MMMM YYYY", 2), ("MMM'YY", 1),
]


def _wchoice(rng: random.Random, items):
    total = sum(w for _, w in items)
    r = rng.uniform(0, total)
    for it, w in items:
        r -= w
        if r <= 0:
            return it
    return items[-1][0]


def fmt_date(d: date, f: str, rng: random.Random, title_case: bool = False) -> tuple[str, str]:
    """Format a date. Returns (text, value) where value has the precision the text carries."""
    dd, mm, yyyy, yy = f"{d.day:02d}", f"{d.month:02d}", f"{d.year}", f"{d.year % 100:02d}"
    mon = MONTHS[d.month - 1]
    monl = MONTHS_LONG[d.month - 1]
    if title_case:
        mon, monl = mon.title(), monl.title()
    day_value = d.isoformat()
    month_value = d.isoformat()[:7]
    # occasionally the day is printed without a leading zero
    if rng.random() < 0.08 and d.day < 10:
        dd = str(d.day)
    table = {
        "DD/MM/YY": f"{dd}/{mm}/{yy}", "DD/MM/YYYY": f"{dd}/{mm}/{yyyy}", "DD-MM-YYYY": f"{dd}-{mm}-{yyyy}",
        "DD-MM-YY": f"{dd}-{mm}-{yy}", "DD.MM.YYYY": f"{dd}.{mm}.{yyyy}", "DD.MM.YY": f"{dd}.{mm}.{yy}",
        "DD MMM YYYY": f"{dd} {mon} {yyyy}", "DD-MMM-YYYY": f"{dd}-{mon}-{yyyy}", "DD-MMM-YY": f"{dd}-{mon}-{yy}",
        "DDMMMYY": f"{dd}{mon}{yy}", "DD MMM YY": f"{dd} {mon} {yy}", "DD.MMM.YYYY": f"{dd}.{mon}.{yyyy}",
        "YYYY-MM-DD": f"{yyyy}-{mm}-{dd}", "YYYY/MM/DD": f"{yyyy}/{mm}/{dd}", "DDMMYY": f"{dd}{mm}{yy}",
        "DD/MM/YY_NOSPACE": f"{dd}/{mm}/{yy}",
    }
    if f in table:
        return table[f], day_value
    mtable = {
        "MM/YYYY": f"{mm}/{yyyy}", "MM-YYYY": f"{mm}-{yyyy}", "MM.YYYY": f"{mm}.{yyyy}", "MMM YYYY": f"{mon} {yyyy}",
        "MMM-YYYY": f"{mon}-{yyyy}", "MMM-YY": f"{mon}-{yy}", "MMM.YY": f"{mon}.{yy}", "MMM YY": f"{mon} {yy}",
        "MM/YY": f"{mm}/{yy}", "MMMM YYYY": f"{monl} {yyyy}", "MMM'YY": f"{mon}'{yy}",
    }
    return mtable[f], month_value


# ---------------------------------------------------------------------------
# International formats (training lines only; gen_label keeps the Pakistani set so the saved
# test sets stay reproducible). Written as token strings: DD, D (no leading zero), MM, MMM,
# MMMM, YY, YYYY; everything else is printed literally. "MON" is expanded to MMM and MMMM.
# ---------------------------------------------------------------------------
def _build_wide_formats():
    day, month = [], []
    for s in ["/", "-", ".", " "]:
        # numeric: global (day first), US (month first), Asian / ISO (year first)
        day += [(f"DD{s}MM{s}YYYY", 7), (f"DD{s}MM{s}YY", 6),
                (f"MM{s}DD{s}YYYY", 5), (f"MM{s}DD{s}YY", 4),
                (f"YYYY{s}MM{s}DD", 5), (f"YY{s}MM{s}DD", 3)]
        month += [(f"MM{s}YYYY", 4), (f"MM{s}YY", 3), (f"YYYY{s}MM", 2)]
    for s in [" ", "-", ".", "/"]:
        day += [(f"DD{s}MON{s}YYYY", 5), (f"DD{s}MON{s}YY", 4), (f"YYYY{s}MON{s}DD", 2)]
        month += [(f"MON{s}YYYY", 4), (f"MON{s}YY", 3)]
    day += [("DDMMYYYY", 2), ("DDMMYY", 2), ("YYYYMMDD", 3), ("YYMMDD", 2), ("MMDDYY", 1),
            ("DDMONYY", 3), ("DDMONYYYY", 2),
            # US month-name order ("Best if used by AUG 28 26", "Nov 16, 2027")
            ("MON DD YY", 5), ("MON DD YYYY", 4), ("MON DD, YYYY", 5), ("MON D, YYYY", 2), ("MON-DD-YYYY", 2),
            ("MON.DD.YY", 1), ("MON/DD/YYYY", 1), ("MONDDYY", 1),
            ("DD MON, YYYY", 1), ("D MON YYYY", 2)]
    month += [("MONYY", 1), ("MON'YY", 1), ("MON, YYYY", 1), ("YYYY MON", 1), ("MONYYYY", 1)]
    def expand(lst):
        out = []
        for f, w in lst:
            if "MON" in f:   # short (NOV) and long (NOVEMBER) month names
                out += [(f.replace("MON", "MMM"), w), (f.replace("MON", "MMMM"), max(1, w // 2))]
            else:
                out.append((f, w))
        return out

    return expand(day), expand(month)


WIDE_DAY_FORMATS, WIDE_MONTH_FORMATS = _build_wide_formats()
_TOKEN = None


def fmt_tokens(d: date, f: str, rng: random.Random, month_case: str = "upper") -> tuple[str, str]:
    """Format a date from a token string. month_case: upper | title | lower."""
    import re
    global _TOKEN
    if _TOKEN is None:
        _TOKEN = re.compile(r"YYYY|YY|MMMM|MMM|MM|DD|D")

    def name(n: str) -> str:
        return n.upper() if month_case == "upper" else n.title() if month_case == "title" else n.lower()

    vals = {"YYYY": f"{d.year}", "YY": f"{d.year % 100:02d}", "MMMM": name(MONTHS_LONG[d.month - 1]),
            "MMM": name(MONTHS[d.month - 1]), "MM": f"{d.month:02d}", "DD": f"{d.day:02d}", "D": str(d.day)}
    if d.day < 10 and rng.random() < 0.1:
        vals["DD"] = str(d.day)
    has_day = "D" in _TOKEN.sub(lambda m: "D" if m.group(0) in ("DD", "D") else "", f)
    text = _TOKEN.sub(lambda m: vals[m.group(0)], f)
    return text, d.isoformat() if has_day else d.isoformat()[:7]


# Labels seen on imported products (US / EU / Asia), in the case variants they are printed in
WIDE_LABELS = {
    "mfg": [("PROD", 3), ("PROD.", 2), ("PRD", 2), ("P.D.", 1), ("Prod. Date:", 2), ("Production Date:", 2),
            ("PRODUCTION DATE", 2), ("MFD.", 1), ("Manufactured:", 1), ("mfg", 1), ("Mfg Date", 2), ("DOM:", 1)],
    "exp": [("EXP", 6), ("Exp", 3), ("exp", 2), ("EXP.", 2), ("E.D.", 1), ("Expiry date", 2), ("expiry date:", 1),
            ("Use by", 3), ("USE BY", 3), ("Use By:", 2), ("SELL BY", 2), ("Sell by", 1), ("EXPIRES", 1),
            ("Expires:", 1), ("EXP DATE", 2), ("Exp Date:", 2), ("VALID UNTIL", 1)],
    "bb": [("BEST IF USED BY", 5), ("Best if used by", 3), ("BEST IF USED BY:", 2), ("BEST BY", 3), ("Best By:", 2),
           ("best before", 2), ("Best before:", 2), ("BEST BEFORE END", 3), ("Best Before End", 2), ("BB/MA", 1),
           ("B.B.", 1), ("BBE:", 1), ("DISPLAY UNTIL", 1), ("Display until", 1), ("BEST BEFORE", 3)],
    "pkd": [("PACKED", 2), ("Packed:", 1), ("PKD", 2), ("Pack Date", 1), ("PACK DATE:", 1)],
}


def _month_case(rng: random.Random, upper_only: bool) -> str:
    if upper_only:
        return "upper"
    return _wchoice(rng, [("upper", 35), ("title", 45), ("lower", 20)])


def random_date(rng: random.Random, start=date(2018, 1, 1), end=date(2034, 12, 31)) -> date:
    return start + timedelta(days=rng.randrange((end - start).days))


# ---------------------------------------------------------------------------
# Labels
# ---------------------------------------------------------------------------
LABELS = {
    "mfg": [("MFG", 10), ("MFG:", 8), ("MFG.", 4), ("MFG DATE", 5), ("MFG DATE:", 6), ("MFG. DATE:", 4),
            ("Mfg. Date:", 6), ("Mfg:", 4), ("Mfg.", 3), ("MFD", 4), ("MFD:", 4), ("Mfd.", 2), ("MFD ON", 1),
            ("M", 6), ("M:", 2), ("DOM", 1), ("MANUFACTURED ON", 1), ("Manufactured on:", 1), ("PROD DATE", 1),
            ("Manufacturing Date:", 2), ("MFG.DATE", 2)],
    "exp": [("EXP", 12), ("EXP:", 9), ("EXP.", 4), ("EXP DATE", 5), ("EXP DATE:", 6), ("EXP. DATE:", 4),
            ("Exp. Date:", 6), ("Exp:", 4), ("Exp.", 3), ("E", 6), ("E:", 2), ("EXPIRY", 3), ("EXPIRY DATE:", 4),
            ("Expiry Date:", 4), ("Expiry:", 2), ("USE BY", 2), ("USE BY:", 1), ("USE BEFORE", 3),
            ("Use Before:", 2), ("EXPIRES", 1), ("EXP.DATE", 2)],
    "bb": [("BEST BEFORE", 8), ("BEST BEFORE:", 6), ("Best Before:", 5), ("Best Before", 3), ("BB", 5), ("BB:", 3),
           ("BBE", 2), ("B.B.E", 1), ("BEST BEFORE END", 1), ("BEST BY", 1)],
    "pkd": [("PKD", 6), ("PKD:", 5), ("PKD ON", 2), ("Pkd.", 2), ("PACKED ON", 3), ("Packed on:", 2),
            ("PACKING DATE:", 3), ("Packing Date:", 3), ("P", 3), ("PKG DATE", 1)],
}


def label_for(kind: str, rng: random.Random, upper_only: bool, wide: bool = False) -> str:
    lab = _wchoice(rng, WIDE_LABELS[kind] if wide and rng.random() < 0.6 else LABELS[kind])
    if upper_only:
        lab = lab.upper()
    elif wide and rng.random() < 0.12:
        lab = lab.lower()
    return lab


# ---------------------------------------------------------------------------
# Other tokens printed next to dates
# ---------------------------------------------------------------------------
def _digits(rng, n):
    return "".join(rng.choice("0123456789") for _ in range(n))


def _alnum(rng, n, letters="ABCDEFGHJKLMNPRSTUVWXYZ"):
    return "".join(rng.choice(letters + "0123456789") for _ in range(n))


def extra_token(rng: random.Random, upper_only: bool) -> str:
    choices = [
        lambda: f"{rng.randrange(24):02d}:{rng.randrange(60):02d}",
        lambda: f"{rng.randrange(24):02d}:{rng.randrange(60):02d}:{rng.randrange(60):02d}",
        lambda: f"B {_digits(rng, 4)}-{_digits(rng, 4)}",
        lambda: f"B.NO {_alnum(rng, rng.randint(4, 7))}",
        lambda: f"B.No. {_alnum(rng, rng.randint(4, 7))}",
        lambda: f"BATCH NO. {_alnum(rng, rng.randint(4, 8))}",
        lambda: f"BATCH {_alnum(rng, rng.randint(4, 8))}",
        lambda: f"LOT {_alnum(rng, rng.randint(3, 6))}",
        lambda: f"L{rng.randint(1, 9)}",
        lambda: f"L:{_digits(rng, rng.randint(3, 6))}",
        lambda: f"RS {rng.randint(10, 2500)}",
        lambda: f"Rs. {rng.randint(10, 2500)}/-",
        lambda: f"Rs.{rng.randint(10, 2500)}",
        lambda: f"MRP RS {rng.randint(10, 2500)}",
        lambda: f"MRP Rs.{rng.randint(10, 2500)}",
        lambda: f"Retail Price Rs. {rng.randint(10, 2500)}/-",
        lambda: f"PRICE RS.{rng.randint(10, 2500)}",
        lambda: f"ST {rng.randint(10, 999)}.{_digits(rng, 2)}",
        lambda: rng.choice(["1.5L", "500ML", "250ML", "1L", "2.25L", "345ML", "330ML", "1.5 LTR", "500 ML", "250 g",
                            "1 KG", "5 KG", "100G", "NET WT 200G", "Net Wt. 1kg"]),
        lambda: f"F{rng.randint(1, 9)}",
        lambda: f"LINE {rng.randint(1, 12)}",
        lambda: f"Reg. No. {_digits(rng, 6)}",
        lambda: f"REG NO {_digits(rng, 6)}",
        lambda: _alnum(rng, rng.randint(2, 6)),
        lambda: _digits(rng, rng.randint(2, 6)),
        lambda: f"{_alnum(rng, 3)}-{_digits(rng, 3)}",
        lambda: rng.choice(["PK", "PAK", "LHR", "KHI", "ISB", "FSD", "RWP", "MUL"]) + _digits(rng, rng.randint(1, 3)),
    ]
    t = rng.choice(choices)()
    return t.upper() if upper_only else t


# ---------------------------------------------------------------------------
# Line generators
# ---------------------------------------------------------------------------
def _pair_dates(rng: random.Random) -> tuple[date, date]:
    mfg = random_date(rng, date(2018, 1, 1), date(2030, 12, 31))
    shelf = rng.choice([30, 60, 90, 120, 180, 182, 270, 365, 365, 540, 730, 730, 1095, 1460])
    return mfg, mfg + timedelta(days=shelf + rng.randint(-3, 3))


def pick_format(rng: random.Random, month_only: bool, wide: bool) -> str:
    if wide:
        return _wchoice(rng, WIDE_MONTH_FORMATS if month_only else WIDE_DAY_FORMATS)
    return _wchoice(rng, MONTH_FORMATS if month_only else DAY_FORMATS)


def format_date(d: date, fmt: str, rng: random.Random, upper_only: bool, wide: bool,
                case: str | None = None) -> tuple[str, str]:
    if wide:
        return fmt_tokens(d, fmt, rng, case or _month_case(rng, upper_only))
    return fmt_date(d, fmt, rng, title_case=(not upper_only and rng.random() < 0.3))


def dated_segment(kind: str, d: date, rng: random.Random, upper_only: bool, month_only: bool | None = None,
                  fmt: str | None = None, wide: bool = False, case: str | None = None) -> tuple[str, DateField]:
    if month_only is None:
        month_only = rng.random() < 0.25
    if fmt is None:
        fmt = pick_format(rng, month_only, wide)
    txt, value = format_date(d, fmt, rng, upper_only, wide, case)
    lab = label_for(kind, rng, upper_only, wide)
    sep = "" if rng.random() < 0.06 and not lab[-1].isalpha() else " "
    if wide and rng.random() < 0.15:
        txt_out = f"{txt} {extra_token(rng, upper_only) if rng.random() < 0.3 else _time(rng)}"   # "03 MAR 15:31"
    else:
        txt_out = txt
    return f"{lab}{sep}{txt_out}", DateField(kind, value, txt)


def _time(rng: random.Random) -> str:
    t = f"{rng.randrange(24):02d}:{rng.randrange(60):02d}"
    return t + f":{rng.randrange(60):02d}" if rng.random() < 0.3 else t


def gen_line(rng: random.Random, upper_only: bool = False, wide: bool | None = None) -> Line:
    """One printed line: date(s) with labels and/or other code tokens.

    wide: use the international formats (US month-first, Asian year-first, any separator,
    month names in upper / Title / lower case, short and long). Default: half of the lines.
    """
    if wide is None:
        wide = rng.random() < 0.5
    r = rng.random()
    mfg, exp = _pair_dates(rng)
    if r < 0.30:
        # one labelled date + extras (bottles, packs)
        kind = rng.choice(["mfg", "exp", "exp", "bb", "pkd"])
        d = mfg if kind in ("mfg", "pkd") else exp
        seg, f = dated_segment(kind, d, rng, upper_only, wide=wide)
        parts = [seg]
        for _ in range(rng.choice([0, 0, 1, 1, 2, 3])):
            parts.append(extra_token(rng, upper_only))
        if rng.random() < 0.15:
            parts.insert(0, extra_token(rng, upper_only))
        sep = "  " if rng.random() < 0.3 else " "
        return Line(sep.join(parts), [f])
    if r < 0.50:
        # MFG and EXP on the same line (same format for both, as printers do)
        month_only = rng.random() < 0.3
        fmt = pick_format(rng, month_only, wide)
        case = _month_case(rng, upper_only)
        k2 = rng.choice(["exp", "exp", "bb"])
        k1 = rng.choice(["mfg", "mfg", "pkd"])
        s1, f1 = dated_segment(k1, mfg, rng, upper_only, month_only, fmt, wide, case)
        s2, f2 = dated_segment(k2, exp, rng, upper_only, month_only, fmt, wide, case)
        sep = rng.choice(["  ", " ", "   ", " / "])
        parts = [s1, s2]
        if rng.random() < 0.3:
            parts.append(extra_token(rng, upper_only))
        return Line(sep.join(parts), [f1, f2])
    if r < 0.62:
        # bare date (column layout: labels printed on the line above)
        month_only = rng.random() < 0.3
        fmt = pick_format(rng, month_only, wide)
        case = _month_case(rng, upper_only)
        a, va = format_date(mfg, fmt, rng, upper_only, wide, case)
        if rng.random() < 0.6:
            b, vb = format_date(exp, fmt, rng, upper_only, wide, case)
            return Line(f"{a}{rng.choice(['  ', '   ', ' '])}{b}", [])
        if wide and rng.random() < 0.3:
            a = f"{a} {_time(rng)}"
        return Line(a, [])
    if r < 0.72:
        # only labels (header row of a column layout)
        k = [label_for(x, rng, upper_only, wide).rstrip(":") for x in (rng.choice(["mfg", "pkd"]), rng.choice(["exp", "bb"]))]
        if rng.random() < 0.4:
            k.insert(0, rng.choice(["B.NO", "BATCH", "LOT", "MRP"]))
        return Line(rng.choice(["   ", "  ", "    "]).join(k), [])
    if r < 0.88:
        # code tokens only
        n = rng.randint(1, 4)
        return Line(" ".join(extra_token(rng, upper_only) for _ in range(n)), [])
    # random characters (prevents the model from only memorising formats)
    from glyphs import CHARSET
    pool = CHARSET.replace(" ", "")
    if upper_only:
        pool = "".join(c for c in pool if not c.islower())
    words = ["".join(rng.choice(pool) for _ in range(rng.randint(1, 8))) for _ in range(rng.randint(1, 4))]
    return Line(" ".join(words), [])


# ---------------------------------------------------------------------------
# Pakistani compact / short date codes (user-supplied formats, v4 training).
# All of these are 6 Oct 2025:  061025  06-10-25  06/10/25  06.10.25  06 10 25  6 10 25  61025
#                               06-Oct-25  06/Oct/25  06.Oct.25  06Oct25
# and month-only (Oct 2025):    1025  10 25  10/25
# Real packs: "M 71026" / "E 6427" (Salva nimko), "MFG 021026 EXP 020627 09:02" (Peek Freans),
# "P 09/26 E 05/27" (Bakeri), "MFG 06/11/2026" / "B.B 10/11/2026" (bakery label).
# Kept apart from gen_line so the held-out test sets built from gen_line stay unchanged.
# ---------------------------------------------------------------------------
CODE_DAY_FORMATS = [
    ("DDMMYY", 10), ("DMMYY", 6), ("DD-MM-YY", 4), ("DD/MM/YY", 4), ("DD.MM.YY", 4), ("DD MM YY", 5), ("D MM YY", 4),
    ("DD-MON-YY", 3), ("DD/MON/YY", 3), ("DD.MON.YY", 3), ("DDMONYY", 3), ("DD/MM/YYYY", 3), ("DDMMYYYY", 2),
]
CODE_MONTH_FORMATS = [("MMYY", 8), ("MM YY", 4), ("MM/YY", 5), ("MM-YY", 2), ("MM.YY", 2)]
CODE_LABELS = {
    "mfg": [("M", 10), ("MFG", 8), ("MFG:", 3), ("MFD", 2), ("PROD:", 2), ("PROD", 1), ("Mfg", 2)],
    "exp": [("E", 10), ("EXP", 8), ("EXP:", 3), ("Exp", 2), ("EXP.", 1)],
    "bb": [("B.B", 4), ("BB", 3), ("BEST BEFORE", 1)],
    "pkd": [("P", 6), ("PKD", 3), ("PKD:", 1)],
}


def code_date(d: date, f: str, rng: random.Random) -> tuple[str, str]:
    """Format with the code formats. D = day without a leading zero (DMMYY only for days < 10)."""
    if f.startswith("D ") or f.startswith("DMM"):
        if d.day >= 10:
            f = f.replace("D", "DD", 1)
    import re
    mon = MONTHS[d.month - 1]
    vals = {"YYYY": f"{d.year}", "YY": f"{d.year % 100:02d}", "MON": _wchoice(rng, [(mon, 5), (mon.title(), 4)]),
            "MM": f"{d.month:02d}", "DD": f"{d.day:02d}", "D": str(d.day)}
    t = re.sub(r"YYYY|YY|MON|MM|DD|D", lambda m: vals[m.group(0)], f)   # one pass: "DEC" is never re-read
    return t, d.isoformat() if "D" in f.replace("MON", "") else d.isoformat()[:7]


def gen_code_line(rng: random.Random, upper_only: bool = False) -> Line:
    """One line in the short Pakistani code styles listed above."""
    mfg, exp = _pair_dates(rng)
    month_only = rng.random() < 0.25
    fmt = _wchoice(rng, CODE_MONTH_FORMATS if month_only else CODE_DAY_FORMATS)
    fix = (lambda s: s.upper()) if upper_only else (lambda s: s)
    lab = lambda k: fix(_wchoice(rng, CODE_LABELS[k]))
    r = rng.random()
    if r < 0.40:
        # "M 71026" / "E 6427 09:02" - one labelled code per line
        kind = _wchoice(rng, [("mfg", 4), ("exp", 4), ("bb", 1), ("pkd", 1)])
        t, v = code_date(mfg if kind in ("mfg", "pkd") else exp, fmt, rng)
        parts = [f"{lab(kind)}{rng.choice([' ', ' ', '  ', ''])}{t}"]
        for _ in range(rng.choice([0, 0, 1, 2])):
            parts.append(extra_token(rng, True))
        return Line(" ".join(parts), [DateField(kind, v, t)])
    if r < 0.70:
        # "MFG 021026 EXP 020627 09:02 SO2" / "P 09/26 E 05/27"
        k1, k2 = rng.choice(["mfg", "mfg", "pkd"]), rng.choice(["exp", "exp", "bb"])
        t1, v1 = code_date(mfg, fmt, rng)
        t2, v2 = code_date(exp, fmt, rng)
        parts = [f"{lab(k1)} {t1}", f"{lab(k2)} {t2}"]
        if rng.random() < 0.5:
            parts.append(_time(rng))
        if rng.random() < 0.4:
            parts.append(extra_token(rng, True))
        if rng.random() < 0.2:
            parts.insert(0, extra_token(rng, True))
        return Line(rng.choice([" ", "  "]).join(parts), [DateField(k1, v1, t1), DateField(k2, v2, t2)])
    if r < 0.85:
        # bare code, label letter smudged or printed apart ("71026")
        t, _ = code_date(rng.choice([mfg, exp]), fmt, rng)
        return Line(t, [])
    # batch / lot codes printed above such dates ("52WT18", "L: 4035")
    return Line(rng.choice([_alnum(rng, rng.randint(4, 7)), f"L: {_digits(rng, 4)}", f"B {_digits(rng, 4)}"]), [])


@dataclass
class Label:
    lines: list[Line]
    kind: str


def gen_label(rng: random.Random, upper_only: bool = True) -> Label:
    """A whole date-code block (1-3 lines) as printed on one product, for scene tests."""
    mfg, exp = _pair_dates(rng)
    t = rng.random()
    if t < 0.3:
        # bottle style: "M dd/mm/yy ..." / "E dd/mm/yy ..."
        fmt = _wchoice(rng, [("DD/MM/YY", 6), ("DD.MM.YY", 3), ("DD/MM/YYYY", 2), ("DD-MM-YY", 1)])
        t1, v1 = fmt_date(mfg, fmt, rng)
        t2, v2 = fmt_date(exp, fmt, rng)
        l1, f1 = f"M {t1}", DateField("mfg", v1, t1)
        l2, f2 = f"E {t2}", DateField("exp", v2, t2)
        e1 = " ".join(extra_token(rng, True) for _ in range(rng.randint(0, 3)))
        e2 = " ".join(extra_token(rng, True) for _ in range(rng.randint(0, 3)))
        return Label([Line(f"{l1}  {e1}".strip(), [f1]), Line(f"{l2}  {e2}".strip(), [f2])], "bottle")
    if t < 0.55:
        # two lines MFG / EXP (snacks, dairy)
        month_only = rng.random() < 0.3
        fmt = _wchoice(rng, MONTH_FORMATS if month_only else DAY_FORMATS)
        k1 = rng.choice(["mfg", "mfg", "pkd"])
        k2 = rng.choice(["exp", "exp", "bb"])
        s1, f1 = dated_segment(k1, mfg, rng, upper_only, month_only, fmt)
        s2, f2 = dated_segment(k2, exp, rng, upper_only, month_only, fmt)
        lines = [Line(s1, [f1]), Line(s2, [f2])]
        if rng.random() < 0.6:
            lines.append(Line(" ".join(extra_token(rng, upper_only) for _ in range(rng.randint(1, 3)))))
            if rng.random() < 0.5:
                lines.insert(0, lines.pop())
        return Label(lines, "two-line")
    if t < 0.75:
        # one line with both (medicines, oil)
        month_only = rng.random() < 0.55
        fmt = _wchoice(rng, MONTH_FORMATS if month_only else DAY_FORMATS)
        s1, f1 = dated_segment("mfg", mfg, rng, upper_only, month_only, fmt)
        s2, f2 = dated_segment(rng.choice(["exp", "exp", "bb"]), exp, rng, upper_only, month_only, fmt)
        lines = [Line(f"{s1}  {s2}", [f1, f2])]
        if rng.random() < 0.7:
            lines.insert(0, Line(f"B.NO {_alnum(rng, rng.randint(4, 7))}" if upper_only else f"B.No. {_alnum(rng, 5)}"))
        if rng.random() < 0.5:
            lines.append(Line(extra_token(rng, upper_only)))
        return Label(lines, "one-line")
    if t < 0.88:
        # single expiry / best before line + batch (dairy, juice)
        kind = rng.choice(["exp", "bb"])
        s, f = dated_segment(kind, exp, rng, upper_only)
        lines = [Line(s, [f])]
        if rng.random() < 0.8:
            lines.append(Line(" ".join(extra_token(rng, upper_only) for _ in range(rng.randint(1, 3)))))
        return Label(lines, "single")
    # column layout: labels on the first line, dates under them
    month_only = rng.random() < 0.5
    fmt = _wchoice(rng, MONTH_FORMATS if month_only else DAY_FORMATS)
    a, va = fmt_date(mfg, fmt, rng)
    b, vb = fmt_date(exp, fmt, rng)
    la = label_for("mfg", rng, True).rstrip(":.")
    lb = label_for("exp", rng, True).rstrip(":.")
    if len(la) <= 1 or len(lb) <= 1:
        la, lb = "MFG", "EXP"
    # align columns using padding with spaces
    w = max(len(la), len(a)) + 4
    return Label([Line(la.ljust(w) + lb), Line(a.ljust(w) + b, [DateField("mfg", va, a), DateField("exp", vb, b)])],
                 "columns")


if __name__ == "__main__":
    rng = random.Random(1)
    for _ in range(25):
        print(gen_line(rng, upper_only=rng.random() < 0.7).text)
    print("---")
    for _ in range(6):
        lab = gen_label(rng)
        print(lab.kind, [ln.text for ln in lab.lines], [(f.kind, f.value) for ln in lab.lines for f in ln.fields])
