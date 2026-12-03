"""Per-building address and Feature ID fixes from data/address_fixes.csv and
data/id_fixes.csv.

The exports sometimes give two different buildings the same "CPL Property Address"
(the site's key for parcels and footprints). Each address_fixes.csv row sets the
address for one Oak Park Feature ID (as the export gives it), in the listed years
(space-separated) or all years if blank.

They also sometimes file a building's report under another building's Feature ID.
Each id_fixes.csv row moves rows from from_id to to_id, in the listed years (or all
years), optionally only rows whose Property Name is name; clear_address blanks the
moved row's address (the site then borrows it from the building's other years).

The site applies the same files in assets/js/data.js: address fixes first, keyed by
the export's ID, then ID fixes.
"""
import csv
import os

DATA = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")
PATH = os.path.join(DATA, "address_fixes.csv")
ID_PATH = os.path.join(DATA, "id_fixes.csv")


def load():
    """{(feature_id, year or None): address}"""
    out = {}
    if os.path.exists(PATH):
        with open(PATH, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                for y in r["years"].split() or [None]:
                    out[(r["feature_id"].strip(), y)] = r["address"].strip()
    return out


def load_id_fixes():
    """[{from_id, to_id, years: set or None, name, clear_address}]"""
    out = []
    if os.path.exists(ID_PATH):
        with open(ID_PATH, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                out.append({"from_id": r["from_id"].strip(), "to_id": r["to_id"].strip(),
                            "years": set(r["years"].split()) or None, "name": r["name"].strip(),
                            "clear_address": r["clear_address"].strip().lower() == "yes"})
    return out


_FIXES = None
_ID_FIXES = None


def id_fix(row, year=None):
    """The id_fixes.csv row that applies to this export row, or None."""
    global _ID_FIXES
    if _ID_FIXES is None:
        _ID_FIXES = load_id_fixes()
    fid = row["Oak Park Feature ID"].strip()
    for fix in _ID_FIXES:
        if fix["from_id"] != fid:
            continue
        if fix["years"] and year not in fix["years"]:
            continue
        if fix["name"] and (row.get("Property Name") or "").strip() != fix["name"]:
            continue
        return fix
    return None


def feature_id(row, year=None):
    """The row's Oak Park Feature ID, with any id_fixes.csv fix applied."""
    fix = id_fix(row, year)
    return fix["to_id"] if fix else row["Oak Park Feature ID"].strip()


def address(row, year=None):
    """The row's CPL Property Address, with any fix applied. year is "2024" etc."""
    global _FIXES
    if _FIXES is None:
        _FIXES = load()
    fix = id_fix(row, year)
    if fix and fix["clear_address"]:
        return ""
    fid = row["Oak Park Feature ID"].strip()
    return _FIXES.get((fid, year)) or _FIXES.get((fid, None)) or row["CPL Property Address"].strip()
