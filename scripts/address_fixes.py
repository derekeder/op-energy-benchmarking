"""Per-building address fixes from data/address_fixes.csv.

The exports sometimes give two different buildings the same "CPL Property Address"
(the site's key for parcels and footprints). Each row sets the address for one
Oak Park Feature ID, in the listed years (space-separated) or all years if blank.
The site applies the same file in assets/js/data.js.
"""
import csv
import os

PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "address_fixes.csv")


def load():
    """{(feature_id, year or None): address}"""
    out = {}
    if os.path.exists(PATH):
        with open(PATH, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                for y in r["years"].split() or [None]:
                    out[(r["feature_id"].strip(), y)] = r["address"].strip()
    return out


_FIXES = None


def address(row, year=None):
    """The row's CPL Property Address, with any fix applied. year is "2024" etc."""
    global _FIXES
    if _FIXES is None:
        _FIXES = load()
    fid = row["Oak Park Feature ID"].strip()
    return _FIXES.get((fid, year)) or _FIXES.get((fid, None)) or row["CPL Property Address"].strip()
