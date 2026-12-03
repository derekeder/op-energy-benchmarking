"""Find large buildings that are on neither the benchmarking list nor in Assessor data.

The site's covered buildings come from the Village's benchmarking exports and from
Cook County Assessor building sizes (scripts/assessor_review.py). Tax-exempt
property (private schools, churches, the post office, Park District buildings)
isn't assessed, so a large exempt building the Village didn't list shows up in
neither. This estimates floor area from OpenStreetMap footprints instead, and the
site counts the result as covered buildings that never reported.

A footprint (or a group of touching footprints) becomes an estimated building when:
  - its centroid is inside the village boundary (data/boundary.geojson);
  - it isn't already used for a building on the map (data/footprints.geojson), and
    isn't mostly on a parcel that's already mapped (listed or unlisted buildings);
  - the Assessor has no building size for any parcel under it. Where the Assessor
    has a size, that size already decided coverage, so a footprint estimate isn't
    used;
  - it's a building class that could be covered (not a shed, carport, detached
    garage, canopy, bleachers or train platform);
  - footprint area x floors >= MIN_SF. Floors come from Overture's num_floors, else
    the lidar height / FLOOR_HEIGHT, else 1 (no height: assume the smallest).

data/added_buildings.csv lists footprints to include anyway, by hand: buildings the
Assessor undersizes, or splits into small parcels (townhouse rows), that are 10,000
ft² or more by eye. Its overture_ids (space-separated) become one building whatever
the Assessor size, floor-area estimate or mapped parcels say; address and name, when
given, replace the ones looked up; floors, when given, replaces the floor count
(and so the estimate). They get the property added: true.

These are estimates. Floors from roof height overcount tall single-story spaces
(churches, gyms) and undercount nothing, so some will turn out under 10,000 ft².

Inputs
  data/overture/buildings.geojson, data/boundary.geojson, data/footprints.geojson,
  data/parcels.geojson, data/unlisted_buildings.geojson,
  data/ccgisdata_-_Parcel_*.geojson (Cook County parcels, for PINs),
  data/parcel_addresses.csv, data/assessor/*.csv (cached by assessor_review.py),
  data/added_buildings.csv

Output
  data/estimated_buildings.geojson   one feature per building, geometry = footprint.
    Properties: id ("estimated:<pin10>" or "estimated:<overture id>"), address,
    pins, name (from OpenStreetMap), description (OSM class), est_sf, floors,
    footprint_sf, overture_ids.

Requires shapely. Run after match_footprints.py.
Usage: python3 scripts/estimated_buildings.py
"""
import csv
import glob
import json
import os

from shapely.geometry import mapping, shape
from shapely.ops import unary_union
from shapely.strtree import STRtree
from shapely.validation import make_valid

from assessor_review import num, parcel_addresses, pin10
from match_footprints import (DATA, FLOOR_HEIGHT, NOT_BUILDINGS, SQFT_PER_M2, area,
                              polygons)

OUT = os.path.join(DATA, "estimated_buildings.geojson")
MIN_SF = 10000
SKIP_CLASSES = NOT_BUILDINGS | {"garage", "garages", "train_station"}
MAPPED_SHARE = 0.5   # skip a footprint this much inside an already-mapped parcel


def load(path):
    with open(path) as f:
        return json.load(f)["features"]


def added_buildings():
    """overture id -> data/added_buildings.csv row."""
    out = {}
    path = os.path.join(DATA, "added_buildings.csv")
    if os.path.exists(path):
        with open(path, encoding="utf-8", newline="") as f:
            for r in csv.DictReader(f):
                for i in r["overture_ids"].split():
                    out[i] = r
    return out


def floors(props):
    if props.get("num_floors"):
        return int(props["num_floors"])
    h = props.get("height")
    return max(1, round(h / FLOOR_HEIGHT)) if h else 1


def assessed_pins():
    """pin10s with an Assessor building size (commercial, condo or residential)."""
    out = set()
    cache = os.path.join(DATA, "assessor")
    with open(os.path.join(cache, "commercial.csv")) as f:
        for r in csv.DictReader(f):
            if num(r["bldgsf"]) or num(r["gross_building_area"]):
                out |= {pin10(p) for p in (r["pins"] or r["keypin"]).split(",") if p.strip()}
    with open(os.path.join(cache, "condo.csv")) as f:
        out |= {r["pin10"] for r in csv.DictReader(f) if num(r["char_building_sf"])}
    with open(os.path.join(cache, "residential.csv")) as f:
        out |= {pin10(r["pin"]) for r in csv.DictReader(f) if num(r["char_bldg_sf"])}
    return out


def main():
    boundary = make_valid(shape(load(os.path.join(DATA, "boundary.geojson"))[0]["geometry"]))
    used = {i for f in load(os.path.join(DATA, "footprints.geojson"))
            for i in f["properties"].get("overture_ids", [])}

    mapped_pins, mapped = set(), []
    for f in load(os.path.join(DATA, "parcels.geojson")) + load(os.path.join(DATA, "unlisted_buildings.geojson")):
        mapped_pins |= set(f["properties"].get("pins") or [])
        if f["geometry"]:
            mapped.append(make_valid(shape(f["geometry"])))
    mapped_tree = STRtree(mapped)

    parcels = []
    for path in sorted(glob.glob(os.path.join(DATA, "ccgisdata_-_Parcel_*.geojson"))):
        for f in load(path):
            if f["geometry"]:
                parcels.append((f["properties"]["pin10"], make_valid(shape(f["geometry"]))))
    parcel_tree = STRtree([g for _, g in parcels])
    assessed = assessed_pins()
    addresses = parcel_addresses()
    added = added_buildings()

    candidates = []
    for b in load(os.path.join(DATA, "overture", "buildings.geojson")):
        p = b["properties"]
        if b["id"] in used or p.get("is_underground") or p.get("class") in SKIP_CLASSES:
            continue
        g = make_valid(shape(b["geometry"]))
        if not boundary.contains(g.centroid):
            continue
        if b["id"] not in added and any(mapped[i].intersection(g).area >= MAPPED_SHARE * g.area
               for i in mapped_tree.query(g, predicate="intersects")):
            continue
        candidates.append({"id": b["id"], "geom": g, "props": p,
                           "sf": area(g) * SQFT_PER_M2 * floors(p)})

    # Touching footprints are one building (wings, additions).
    tree = STRtree([c["geom"] for c in candidates])
    group = list(range(len(candidates)))

    def find(i):
        while group[i] != i:
            group[i] = group[group[i]]
            i = group[i]
        return i

    for i, c in enumerate(candidates):
        for j in tree.query(c["geom"].buffer(1e-6), predicate="intersects"):
            group[find(int(j))] = find(i)
    groups = {}
    for i in range(len(candidates)):
        groups.setdefault(find(i), []).append(candidates[i])

    out, skipped_assessed = [], 0
    for members in groups.values():
        est = sum(c["sf"] for c in members)
        forced = next((added[c["id"]] for c in members if c["id"] in added), None)
        forced_floors = int(num((forced or {}).get("floors")) or 0)
        if forced_floors:
            est = sum(area(c["geom"]) for c in members) * SQFT_PER_M2 * forced_floors
        if est < MIN_SF and not forced:
            continue
        geom = unary_union([c["geom"] for c in members])
        pins = sorted({pin for n in parcel_tree.query(geom, predicate="intersects")
                       for pin, pg in [parcels[int(n)]]
                       # A hand-added building can span many small parcels (townhouses).
                       if pg.intersection(geom).area >= (0.02 if forced else 0.1) * geom.area})
        if not forced and (not pins or any(pin in assessed or pin in mapped_pins for pin in pins)):
            skipped_assessed += 1
            continue
        main_part = max(members, key=lambda c: c["sf"])
        names = [(c["props"].get("names") or {}).get("primary") for c in members]
        name = (forced or {}).get("name", "").strip() or next((n for n in names if n), "")
        polys = [list(mapping(poly)["coordinates"]) for poly in polygons(geom)]
        out.append({
            "type": "Feature",
            "geometry": {"type": "MultiPolygon", "coordinates": [
                [[[round(x, 7), round(y, 7)] for x, y in ring] for ring in poly] for poly in polys]},
            "properties": {
                "id": "estimated:" + (pins[0] if len(pins) == 1 else main_part["id"]),
                "address": (forced or {}).get("address", "").strip()
                           or next((addresses[p] for p in pins if p in addresses), ""),
                "pins": pins,
                "name": name,
                "description": main_part["props"].get("class") or "",
                "est_sf": round(est, -2),
                "floors": forced_floors or floors(main_part["props"]),
                "footprint_sf": round(sum(area(c["geom"]) for c in members) * SQFT_PER_M2),
                "overture_ids": [c["id"] for c in members],
            },
        })
        if forced:  # from data/added_buildings.csv, so the site explains it differently
            out[-1]["properties"]["added"] = True
    ids = [f["properties"]["id"] for f in out]
    dupes = {i for i in ids if ids.count(i) > 1}
    for f in out:  # two buildings on one parcel: tell them apart
        if f["properties"]["id"] in dupes:
            f["properties"]["id"] = "estimated:" + f["properties"]["overture_ids"][0]
    out.sort(key=lambda f: -f["properties"]["est_sf"])
    with open(OUT, "w") as f:
        json.dump({"type": "FeatureCollection", "features": out}, f, separators=(",", ":"))
    print("wrote %s: %d estimated buildings (%d more skipped: Assessor size or already mapped)"
          % (OUT, len(out), skipped_assessed))
    for f in out:
        p = f["properties"]
        print("  %8s ft²  %-28s %-40s %s" % ("{:,}".format(int(p["est_sf"])), p["address"][:28],
                                             (p["name"] or "(" + (p["description"] or "unnamed") + ")")[:40],
                                             " ".join(p["pins"])))


if __name__ == "__main__":
    main()
