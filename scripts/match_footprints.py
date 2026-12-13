"""Find the building footprints on each matched parcel.

Inputs
  data/overture/buildings.geojson   Overture Maps building footprints for Oak Park
                                    (mostly OpenStreetMap). Download it with:
                                      docker run --rm -v "$PWD/data/overture:/out" python:3.12-slim sh -c \
                                        "pip install -q overturemaps && overturemaps download \
                                         --bbox=-87.8100,41.8620,-87.7700,41.9120 -f geojson \
                                         --type=building -o /out/buildings.geojson"
  data/parcels.geojson              benchmarking addresses -> parcels (scripts/match_parcels.py)
  data/unlisted_buildings.geojson   unlisted Assessor buildings (scripts/assessor_review.py)
  data/footprint_overrides.csv      hand-reviewed fixes: key (benchmarking address or
                                    unlisted id), overture_ids (space-separated), note.
                                    The listed footprints are used for that building as-is
                                    (no parcel test or size check) and are taken away from
                                    every other building. Leave overture_ids empty to show
                                    a point instead of any footprint, write "parcel" to draw
                                    the building's parcel outline as its footprint (for a
                                    building OpenStreetMap doesn't have yet), or write
                                    "hide" to leave the building off the map entirely
                                    (it stays in the list), e.g. a parcel that's part of
                                    another building's campus.

Output
  data/footprints.geojson   one feature per parcel match that has footprints, merged
                            into a MultiPolygon. Properties: key (the benchmarking
                            address, or the unlisted building id), kind ("listed" or
                            "unlisted"), count, area_sqft (footprint area, not floor
                            area), est_sqft (floor area estimated as each piece's area
                            times its floors: Overture's num_floors, else lidar height /
                            FLOOR_HEIGHT; blank when a piece has neither), overture_ids, shared (other keys drawn with any of
                            the same footprints, e.g. storefronts in one mapped block). Hidden buildings get a feature with no
                            geometry and hidden: true.

Matching
  whole:    a footprint with at least MIN_INSIDE of its area inside the parcel is kept
            whole. Parcel lines are approximate, so a small overhang is expected.
  spanning: a footprint mostly outside the parcel is also kept whole (never clipped)
            when the part inside covers at least MIN_PARCEL_SHARE of the parcel. This
            handles buildings on several lots, and commercial blocks mapped as one
            footprint; every address in such a block gets the whole shape.
  The largest piece is always kept. Other pieces are kept if they're at least MIN_AREA
  and not tagged as a garage, which drops detached garages. Bleachers, canopies,
  carports and sheds are never used.

Size check
  A match is dropped when the building's floor area (the larger of the Assessor's and
  the self-reported) is over MAX_RATIO times the footprint area times its floor count,
  estimated from the footprint's lidar height (FLOOR_HEIGHT per floor, DEFAULT_FLOORS
  when there's no height). That catches parcels where only a booth or a neighbor's
  sliver is mapped while the building itself is missing from OpenStreetMap.

One building per footprint
  When a footprint matches parcels of different buildings (a commercial block mapped
  as one shape, or a building that spans its neighbor's lot), a building that has
  reported in any year wins over one that never has; after that, the building whose
  parcel holds the largest part of it keeps it. The others lose it. A building left
  with no footprint is shown as its parcel (drawn on top of the other building's
  shape) if it has reported, and otherwise hidden from the map (it stays in the
  list), since its parcel lies under the other building's shape. Addresses that share an Oak Park
  Feature ID in any year are the same building and can share a footprint.

One shape per building
  A building listed under different addresses in different years gets the same
  shape at every address: all the footprints found at any of its addresses.

Overrides in data/footprint_overrides.csv replace all of the above for their building.

Parcels with no footprint get no feature, and the site falls back to the parcel shape.

Requires shapely (pip install shapely).
Usage: python3 scripts/match_footprints.py
"""
import csv
import glob
import json
import math
import os

import shapely
from shapely.geometry import mapping, shape
from shapely.ops import unary_union
from shapely.strtree import STRtree
from shapely.validation import make_valid

import address_fixes

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
BUILDINGS = os.path.join(DATA, "overture", "buildings.geojson")
PARCELS = os.path.join(DATA, "parcels.geojson")
UNLISTED = os.path.join(DATA, "unlisted_buildings.geojson")
OUT = os.path.join(DATA, "footprints.geojson")
OVERRIDES = os.path.join(DATA, "footprint_overrides.csv")
SIZES = os.path.join(DATA, "assessor_sizes.csv")

MIN_INSIDE = 0.5         # share of a footprint inside the parcel to keep it whole
MIN_PARCEL_SHARE = 0.25  # share of the parcel a spanning footprint must cover
MIN_AREA = 100           # m² (~1,100 ft²); smaller extra pieces are dropped
# Structures that are never a benchmarked building (bleachers, canopies, sheds) are
# ignored outright; garages are only dropped as extra pieces, since a parking garage
# can be the building itself.
NOT_BUILDINGS = {"stadium", "grandstand", "carport", "shed", "roof", "shelter", "hut", "kiosk"}
SKIP_EXTRA = NOT_BUILDINGS | {"garage", "garages"}
SQFT_PER_M2 = 10.7639
MAX_RATIO = 10           # floor area / (footprint x floors) above this is a bad match
FLOOR_HEIGHT = 3.5       # meters per floor
DEFAULT_FLOORS = 2       # when the footprint has no height

# Local equirectangular projection to meters, for areas only.
LAT0 = 41.887
MX = 111320 * math.cos(math.radians(LAT0))
MY = 110540


def year_of(path):
    return os.path.basename(path)[len("op-benchmarking-"):-len(".csv")]


def area(geom):
    return shapely.transform(geom, lambda xy: xy * [MX, MY]).area


def polygons(geom):
    if geom.is_empty:
        return []
    if geom.geom_type == "Polygon":
        return [geom]
    if hasattr(geom, "geoms"):
        return [p for g in geom.geoms for p in polygons(g)]
    return []  # lines and points left over from clipping


def load_footprints():
    """Returns (footprints usable for matching, every footprint by Overture id)."""
    with open(BUILDINGS) as f:
        features = json.load(f)["features"]
    usable, by_id = [], {}
    for f in features:
        p = f["properties"]
        geom = make_valid(shape(f["geometry"]))
        fp = {"id": p.get("id") or f.get("id"), "cls": p.get("class"), "geom": geom,
              "area": area(geom), "height": p.get("height"), "floors": p.get("num_floors")}
        by_id[fp["id"]] = fp
        if not p.get("is_underground") and p.get("class") not in NOT_BUILDINGS:
            usable.append(fp)
    return usable, by_id


def load_overrides(by_id):
    """{key: [footprint, ...]} from data/footprint_overrides.csv; [] means no footprint,
    None means hide the building, "parcel" means draw its parcel as its footprint."""
    out = {}
    if not os.path.exists(OVERRIDES):
        return out
    with open(OVERRIDES) as f:
        for r in csv.DictReader(f):
            ids = r["overture_ids"].split()
            if ids == ["hide"]:
                out[r["key"].strip()] = None
                continue
            if ids == ["parcel"]:
                out[r["key"].strip()] = "parcel"
                continue
            unknown = [i for i in ids if i not in by_id]
            if unknown:
                raise SystemExit("footprint_overrides.csv: unknown Overture id(s) for %s: %s"
                                 % (r["key"], " ".join(unknown)))
            out[r["key"].strip()] = [by_id[i] for i in ids]
    return out


def floor_areas():
    """Largest known floor area (ft²) by benchmarking address and unlisted id."""
    sizes = {}
    with open(SIZES) as f:
        for r in csv.DictReader(f):
            if r["assessor_sf"]:
                sizes[r["feature_id"]] = float(r["assessor_sf"])
    out = {}
    for path in glob.glob(os.path.join(DATA, "op-benchmarking-*.csv")):
        with open(path, encoding="utf-8-sig") as f:
            for r in csv.DictReader(f):
                address = address_fixes.address(r, year_of(path))
                try:
                    gfa = float(r["Property GFA - Self-Reported (ft²)"])
                except ValueError:
                    gfa = 0
                out[address] = max(out.get(address, 0), gfa, sizes.get(address_fixes.feature_id(r, year_of(path)), 0))
    with open(UNLISTED) as f:
        for feat in json.load(f)["features"]:
            out[feat["properties"]["id"]] = feat["properties"].get("assessor_sf") or 0
    return out


def buildings():
    """{key: building} where keys (addresses) sharing a Feature ID in any year map to
    the same building. Unlisted ids are their own building."""
    parent = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for path in glob.glob(os.path.join(DATA, "op-benchmarking-*.csv")):
        with open(path, encoding="utf-8-sig") as f:
            for r in csv.DictReader(f):
                address = address_fixes.address(r, year_of(path))
                if address:
                    parent[find("addr:" + address)] = find("id:" + address_fixes.feature_id(r, year_of(path)))
    return lambda key: find("addr:" + key) if "addr:" + key in parent else "key:" + key


# Reported figures besides GHG (energy, water, score). Matches isReported() in
# assets/js/data.js.
DATA_COLS = [
    "Weather Normalized Site EUI (kBtu/ft²)",
    "Electricity - Weather Normalized Site Electricity Intensity (Grid and Onsite Renewables) (kWh/ft²)",
    "Natural Gas - Weather Normalized Site Natural Gas Intensity (therms/ft²)",
    "% Difference from National Median Site EUI",
    "ENERGY STAR Score",
    "Water Use (All Water Sources) (kgal)",
    "Water Use Intensity (All Water Sources) (gal/ft²)",
    "Indoor Water Use (All Water Sources) (kgal)",
    "Indoor Water Use Intensity (All Water Sources) (gal/ft²)",
    "Water Score (Multifamily Only)",
]


def is_reported(r):
    """GHG emissions above zero plus at least one other reported figure."""
    try:
        ghg = float(r["Total GHG Emissions (Metric Tons CO2e)"])
    except ValueError:
        return False
    return ghg > 0 and any((r.get(c) or "").strip() for c in DATA_COLS)


def reporters():
    """Addresses that reported in any year (see is_reported)."""
    out = set()
    for path in glob.glob(os.path.join(DATA, "op-benchmarking-*.csv")):
        with open(path, encoding="utf-8-sig") as f:
            for r in csv.DictReader(f):
                if is_reported(r):
                    out.add(address_fixes.address(r, year_of(path)))
    return out


def assign(matched, building_of, sizes, reported):
    """Gives each footprint matched by more than one building to one of them: a
    building that has reported first, then the one whose parcel covers most of it. matched: {key: [kind, pieces, parcel]}, changed in place.
    Returns [(footprint id, winning key, [losing keys])]."""
    users = {}
    for key, (kind, pieces, parcel) in matched.items():
        for pc in pieces:
            users.setdefault(pc[2], []).append(key)
    reported_buildings = {building_of(k) for k in reported}
    log = []
    for fp_id, keys in users.items():
        if len({building_of(k) for k in keys}) < 2:
            continue
        geom = next(pc[0] for pc in matched[keys[0]][1] if pc[2] == fp_id)
        winner = max(keys, key=lambda k: (building_of(k) in reported_buildings,
                                          area(geom.intersection(matched[k][2])), sizes.get(k, 0)))
        losers = [k for k in keys if building_of(k) != building_of(winner)]
        for k in losers:
            matched[k][1] = [pc for pc in matched[k][1] if pc[2] != fp_id]
        log.append((fp_id, winner, losers))
    return log


def capacity(pieces):
    """Footprint area (ft²) times estimated floors, summed over pieces."""
    total = 0
    for pc in pieces:
        h = pc[4]
        floors = max(1, round(h / FLOOR_HEIGHT)) if h else DEFAULT_FLOORS
        total += pc[1] * SQFT_PER_M2 * floors
    return total


def match(parcel_geom, footprints, tree, claimed):
    """Returns [(geometry, area_m2, overture_id, class, height)] for one parcel.
    Footprints in claimed (assigned by an override) are skipped."""
    parcel = make_valid(shape(parcel_geom))
    parcel_area = area(parcel)
    pieces = []
    for n in tree.query(parcel, predicate="intersects"):
        fp = footprints[n]
        if fp["id"] in claimed:
            continue
        inside = fp["geom"].intersection(parcel)
        inside_area = area(inside)
        if (fp["area"] and inside_area / fp["area"] >= MIN_INSIDE) or \
                inside_area >= MIN_PARCEL_SHARE * parcel_area:
            pieces.append(piece(fp))
    if not pieces:
        return []
    pieces.sort(key=lambda p: -p[1])
    return [pieces[0]] + [p for p in pieces[1:] if p[1] >= MIN_AREA and p[3] not in SKIP_EXTRA]


def piece(fp):
    return (fp["geom"], fp["area"], fp["id"], fp["cls"], fp["height"], fp.get("floors"))


def floor_estimate(pieces):
    """Floor area (ft²): each piece's area times its floors (Overture's num_floors,
    else lidar height / FLOOR_HEIGHT), or None when a piece has neither. Used by the
    site to check reported and Assessor floor areas (assets/js/data.js, floorArea)."""
    total = 0
    for pc in pieces:
        floors = pc[5] if len(pc) > 5 and pc[5] else max(1, round(pc[4] / FLOOR_HEIGHT)) if pc[4] else None
        if not floors:
            return None
        total += pc[1] * SQFT_PER_M2 * floors
    return round(total)


def feature(key, kind, pieces):
    polys = [p for pc in pieces for p in polygons(pc[0])]
    geom = mapping(unary_union(polys)) if len(polys) > 1 else mapping(polys[0])
    coords = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    return {
        "type": "Feature",
        "geometry": {"type": "MultiPolygon", "coordinates": coords},
        "properties": {"key": key, "kind": kind, "count": len(pieces),
                       "area_sqft": round(sum(p[1] for p in pieces) * SQFT_PER_M2),
                       "est_sqft": floor_estimate(pieces),
                       "overture_ids": [p[2] for p in pieces]},
    }


def parcel_feature(key, kind, geom):
    """A building drawn with its parcel's outline (override "parcel"): for a building
    that exists but has no footprint in OpenStreetMap/Overture yet."""
    f = feature(key, kind, [(geom, area(geom), None, None, None)])
    f["properties"].update({"count": 0, "overture_ids": [], "from_parcel": True})
    return f


def hidden(key, kind):
    return {"type": "Feature", "geometry": None,
            "properties": {"key": key, "kind": kind, "hidden": True}}


def main():
    footprints, by_id = load_footprints()
    tree = STRtree([fp["geom"] for fp in footprints])
    overrides = load_overrides(by_id)
    claimed = {fp["id"] for fps in overrides.values() if isinstance(fps, list) for fp in fps}
    sizes = floor_areas()
    building_of = buildings()
    out, missing, too_small, seen, matched, kinds, parcel_geoms = [], [], [], set(), {}, {}, {}
    for path, kind, key_prop in [(PARCELS, "listed", "address"), (UNLISTED, "unlisted", "id")]:
        with open(path) as f:
            for parcel in json.load(f)["features"]:
                if not parcel["geometry"]:
                    continue
                key = parcel["properties"][key_prop]
                seen.add(key)
                kinds[key] = kind
                parcel_geoms[key] = make_valid(shape(parcel["geometry"]))
                if key in overrides:
                    if overrides[key] is None:
                        out.append(hidden(key, kind))
                    elif overrides[key] == "parcel":
                        out.append(parcel_feature(key, kind, parcel_geoms[key]))
                    elif overrides[key]:
                        out.append(feature(key, kind, [piece(fp) for fp in overrides[key]]))
                    continue
                pieces = match(parcel["geometry"], footprints, tree, claimed)
                if pieces and sizes.get(key, 0) > MAX_RATIO * capacity(pieces):
                    too_small.append((kind, key, sizes[key], round(sum(p[1] for p in pieces) * SQFT_PER_M2)))
                    continue
                if pieces:
                    matched[key] = [kind, pieces, make_valid(shape(parcel["geometry"]))]
                else:
                    missing.append((kind, key))
    reported = reporters()
    reported_buildings = {building_of(k) for k in reported}
    assigned = assign(matched, building_of, sizes, reported)
    # One shape per building in every year: each address of a building gets every
    # footprint found at any of its addresses (including overrides), so the shape
    # doesn't change when the export lists the building under another address.
    union = {}
    for key in seen:
        fps = overrides.get(key)
        own = matched[key][1] if key in matched else [piece(fp) for fp in fps] if isinstance(fps, list) else []
        pieces = union.setdefault(building_of(key), [])
        pieces += [pc for pc in own if pc[2] not in {q[2] for q in pieces}]
    unified = 0
    for key in sorted(seen - set(overrides)):
        pieces = union[building_of(key)]
        if key in matched and [pc[2] for pc in pieces] != [pc[2] for pc in matched[key][1]] or \
                key not in matched and pieces:
            unified += 1
        if pieces:
            out.append(feature(key, kinds[key], pieces))
        elif key in matched and building_of(key) not in reported_buildings:
            out.append(hidden(key, kinds[key]))
        else:
            # No footprint at any address: the site shows the parcel. When the
            # building's addresses matched different parcels, use all of them.
            siblings = [k for k in seen if building_of(k) == building_of(key)]
            geoms = {parcel_geoms[k].wkb: parcel_geoms[k] for k in siblings}
            if len(geoms) > 1:
                f = feature(key, kinds[key], [(g, area(g), None, None, None) for g in geoms.values()])
                f["properties"] = {"key": key, "kind": kinds[key], "parcel": True}
                out.append(f)
    # Overrides for buildings with no parcel match.
    for key, fps in overrides.items():
        if key not in seen and fps is None:
            out.append(hidden(key, "unlisted" if ":" in key else "listed"))
        elif key not in seen and fps == "parcel":
            print("  footprint_overrides.csv: %s has no parcel to draw" % key)
        elif key not in seen and fps:
            out.append(feature(key, "unlisted" if ":" in key else "listed", [piece(fp) for fp in fps]))
    by_fp = {}
    for f in out:
        for i in f["properties"].get("overture_ids", []):
            by_fp.setdefault(i, set()).add(f["properties"]["key"])
    for f in out:
        p = f["properties"]
        if "overture_ids" in p:
            p["shared"] = sorted(set().union(*(by_fp[i] for i in p["overture_ids"])) - {p["key"]})
    for f in out:
        g = f["geometry"]
        if g is None:
            continue
        g["coordinates"] = [[[[round(x, 7), round(y, 7)] for x, y in ring] for ring in poly]
                            for poly in g["coordinates"]]
    with open(OUT, "w") as f:
        json.dump({"type": "FeatureCollection", "features": out}, f, separators=(",", ":"))
    shared = [f["properties"]["key"] for f in out if f["properties"].get("shared")]
    n_hidden = sum(1 for f in out if f["properties"].get("hidden"))
    print("%d hidden; %d parcel matches with footprints (%d sharing one with another address of the same building), %d without, "
          "%d dropped by the size check, %d overrides" % (n_hidden, len(out) - n_hidden, len(shared), len(missing),
                                                          len(too_small), len(overrides)))
    print("%d addresses given their building's footprints from its other addresses" % unified)
    print("%d footprints shared by different buildings, each given to one:" % len(assigned))
    for fp_id, winner, losers in sorted(assigned, key=lambda a: a[1]):
        print("  %s keeps %s; removed from %s%s" % (
            winner, fp_id[:8], ", ".join(losers),
            "".join(" [%s: %s]" % (k, "hidden" if any(f["properties"]["key"] == k and f["properties"].get("hidden")
                                                      for f in out) else "parcel")
                    for k in losers if not matched[k][1])))
    for kind, key, sf, fp_sf in too_small:
        print("  too small: %s %s (floor area %d ft², footprint %d ft²)" % (kind, key, sf, fp_sf))
    for kind, key in missing:
        print("  no footprint: %s %s" % (kind, key))


if __name__ == "__main__":
    main()
