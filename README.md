# op-energy-benchmarking

Map of Oak Park Building Benchmarking data 2022-2025.

Village of Oak Park policy page: https://www.oak-park.us/Community/Sustainability-Resilience/Sustainability-Initiatives-Policies/Building-Benchmarking

Data source: https://oakpark-il.beam-portal.org/map/15/properties/

## Running locally

Requires [Docker](https://www.docker.com/).

```bash
docker compose up
```

Then open http://localhost:4000. The site rebuilds and live-reloads on file changes.

If you change the `Gemfile`, rebuild the image with `docker compose build`.

## Deploying

Every push to `main` builds the site and publishes it to GitHub Pages
(`.github/workflows/pages.yml`). It can also be run by hand from the repo's Actions tab.
The workflow builds with Jekyll 4 itself rather than GitHub's built-in Pages build,
which only supports Jekyll 3.

One-time setup: in the repo's **Settings → Pages**, set **Source** to **GitHub Actions**.

The workflow sets `baseurl` to the Pages path (`/op-energy-benchmarking`, or nothing on a
custom domain), so keep `baseurl: ""` in `_config.yml` for local development. It also sets `url`, so the link-preview
tags (`og:image`, `og:url`) get the absolute URLs that social sites require.

The favicon is `assets/images/favicon.svg`, with PNG copies (`favicon-32.png`,
`apple-touch-icon.png`) for browsers that don't use SVG icons. The link-preview image,
`assets/images/preview.png` (1200×630), is the title next to a screenshot of the 2024 map.

The maps' Satellite button shows Mapbox's `satellite-streets-v12` imagery (raster tiles)
under the buildings. It needs a Mapbox public token (`pk.…`) in `mapbox_token` in
`_config.yml`; without one the button is hidden. Public tokens are visible in the page by
design, so restrict the token to the site's URLs (and `http://localhost:4000`) in your
Mapbox account. Restart Jekyll after changing `_config.yml`.

Google Analytics (`google_analytics` in `_config.yml`, a GA4 measurement ID) is only
added to production builds (`JEKYLL_ENV=production`, set by the Pages workflow), so
local development isn't tracked.

## Building pages

Each building has its own static page at `/building/<id>/`, with the building's name and a
one-sentence summary as its title and description, so search results and link previews
(Facebook, Slack, iMessage) show the building. Assessor and estimated IDs swap `:` for `-`
(`/building/estimated-1617131013/`).

- `scripts/building_pages.js` writes `_data/buildings.json` (ID, slug, title, description
  for every building on the map). It runs the site's own `assets/js/data.js` in Node against
  `data/`, so the list matches the map. Run it after changing anything in `data/`:
  `node scripts/building_pages.js` (Node 18+, no packages). The Pages workflow also runs it
  before building.
- `_plugins/building_pages.rb` makes a page for each entry from `_includes/building-page.html`;
  `assets/js/building.js` fills in the rest in the browser.
- The old URLs, `/building/?id=<id>`, still work: `building.html` redirects them to the new
  page, keeping other parameters like `?basemap=satellite`.
- `sitemap.xml` lists every page, building pages included (not the redirect), and
  `robots.txt` points to it. Both use `url` from the Pages workflow for absolute links.

## Data

- `data/op-benchmarking-YYYY.csv`: yearly benchmarking exports from the BEAM portal. To add a year, drop in the CSV and add the year to `benchmarking_years` in `_config.yml`.

  Benchmarking applies to every building of 10,000 ft² or more, but the yearly exports don't always list every covered building. The site (`assets/js/data.js`) builds a master list of covered buildings from every `Oak Park Feature ID` in any year, and shows all of them in every year; a building missing from a year's export counts as not reported for that year. Buildings whose self-reported floor area is under 10,000 ft² in every year they reported are treated as not covered, except Village-owned facilities and a few condo units (reporting their share of a larger covered building) listed in `ALWAYS_COVERED` in `assets/js/data.js`. A building counts as reported only if it has a `Total GHG Emissions` value.

  Each building gets one floor area (`floorAreas` in `assets/js/data.js`, set on every row as `_floor_area` and `_floor_source`), used by the map's size chart and filter, the Not yet reported list, building pages and page descriptions. The self-reported and Assessor sizes disagree by more than 25% for nearly half the buildings that have both, and either can be wrong (the Assessor's is often one condo unit or parcel; some reports cover one floor). The rule: the largest reported size, switching to the Assessor's when the report is smaller than the building's own footprint and the Assessor's isn't, when it's under half of footprint × floors (`est_sqft` in `data/footprints.geojson`) with the Assessor's closer, or when the building is in `ASSESSOR_REVIEWED`. Without a report: the Assessor's, or footprint × floors when the Assessor's is smaller than the footprint; then any footprint estimate. Footprint evidence only ever raises a reported size, and footprints shared with other addresses aren't used to check a reported or Assessor size. With nothing else to go on, a building's footprint × floors is used even when shared (split evenly among the covered buildings drawn with it), and a footprint with no height counts 2 floors.

  Export quirks handled in `assets/js/data.js`: a row with a blank `CPL Property Address` takes the building's address from its nearest year that has one, so it can be mapped. Rows filed under the wrong Feature ID are moved by `data/id_fixes.csv` (below). Known but left as reported: the high school's 2023 GHG value (39.18 t CO2e) is identical to OPRF Garage's that year, which suggests the garage's number was copied to the school.
- `data/geocoded.csv`: latitude/longitude for each `CPL Property Address`, generated with the [US Census batch geocoder](https://geocoding.geo.census.gov/geocoder/). After adding or updating a year's CSV, run `python3 scripts/geocode.py`; it only geocodes addresses not already in the file and lists any it couldn't match.
- `data/ccgisdata_-_Parcel_*.geojson`: Cook County parcel polygons (source file, not published with the site).
- `data/parcel_addresses.csv`: PIN-to-address table from the Cook County Assessor's [Parcel Addresses](https://datacatalog.cookcountyil.gov/d/3723-97qp) dataset (PIN and property address only; not published with the site).
- `data/parcels.geojson`: parcel shapes for each benchmarking address, generated by `python3 scripts/match_parcels.py`. Addresses are matched to Assessor addresses exactly, or else to the closest house number on the same side of the same street; candidates more than 250 m from the geocoded point are discarded. Buildings without a parcel match are drawn as points from `data/geocoded.csv`. Re-run the script (after `geocode.py`) when adding a year.
- `data/address_corrections.csv`: hand-reviewed fixes for addresses that don't match automatically (typos, wrong suffixes, buildings the Assessor lists under another address). Give either a `corrected_address` to match instead, or `pins` (space-separated 10-digit PINs) to assign parcels directly, which is needed for tax-exempt public buildings that have no Assessor address. Rows marked "verify" in `note` are best guesses.
- `data/building_names.csv`: a name and/or property type for a Feature ID whose rows in the Village's exports leave `Property Name` or `Primary Property Type` blank (for example West Suburban Medical Center at 1 Erie Ct, a hospital). A name there replaces the export's (blank, or a person's name like De Vere Apartments' "ed canedo"); a type is used only where the export is blank. Types should use ENERGY STAR Portfolio Manager's names so they group with reported buildings in the type filter. `est_sf` gives a floor-area estimate for a tax-exempt building with no Assessor size, such as St. Catherine of Siena church (261038), whose footprint estimate from `estimated_buildings.py` it replaces; the site uses it like an estimated building's (size filter, Never reported order, and the detail page's "Floor area (estimated from footprint)").
- `data/id_fixes.csv`: moves rows filed under another building's Feature ID: `from_id` to `to_id`, in the space-separated `years` (or all years), only rows whose `Property Name` is `name` when given; `clear_address` = `yes` blanks the moved row's address. When a moved row lands in a year where the building already has a row (the same report filed under both IDs), the site keeps the more complete one. Current fixes: the 2022 OPRF Garage report filed under the high school's ID; Oak Park Pleasant Building's typo ID `02622166`; Humphrey-Washington (38 Washington Blvd, 262525) filed under 261038, St. Catherine of Siena-St. Lucy's ID at 38 N Austin Blvd, in 2023-2025; and Millenia's 1010-1018 North Blvd (2622159) filed under 2622160, GLA 1000 North's ID, in 2023-2024. Address fixes (`address_fixes.csv`) are keyed by the export's ID and applied first. The site and the scripts (via `scripts/address_fixes.py`) both apply it.
- `data/address_fixes.csv`: sets the `CPL Property Address` for a Feature ID (in the space-separated `years`, or all years if blank), for exports that give two different buildings the same address. The site and the scripts (`assessor_review.py`, `match_footprints.py`, via `scripts/address_fixes.py`) both apply it, so the buildings get their own parcels and footprints. `address_corrections.csv` fixes how an address matches a parcel; this file fixes which address a building has.
- `data/US_National_Median_EUI.csv`: ENERGY STAR Portfolio Manager's U.S. national median source and site EUI by property type. The detail page's EUI chart draws the site EUI median for the building's "Primary Property Type - Self Selected" as a dashed line, matching the table's Further Breakdown when it has one, else its Primary Function. Types with no median (Parking) or measured in other units (water treatment, data centers) get no line.
- `data/overture/buildings.geojson`: [Overture Maps](https://overturemaps.org/) building footprints for Oak Park, mostly from OpenStreetMap (source file, not published with the site). The download command is in `scripts/match_footprints.py`.
- `data/footprints.geojson`: building footprints for each matched parcel, generated by `python3 scripts/match_footprints.py` (needs `pip install shapely`). Each feature has `area_sqft` (footprint area) and `est_sqft` (floor area estimated as footprint × floors, from Overture's `num_floors` or lidar height / 3.5 m; blank when a piece has neither). Footprints are never clipped to the parcel: one that's mostly inside the parcel, or that covers at least a quarter of it, is used whole. So a building on several lots shows its full shape, and every address in a commercial block that OpenStreetMap maps as one footprint gets the whole block (the `shared` property lists the other addresses). When different buildings match the same footprint, one keeps it: a building that has reported beats one that hasn't, then the one whose parcel covers most of the footprint. A reporting building that loses its footprint is drawn as a point, on top of the other building's shape; one that has never reported is hidden: it's left off the map and out of every count and list, since it's part of the other building. The script prints each of these assignments. A building listed under different addresses in different years gets the same shape at every address (every footprint found at any of them), so it doesn't shift between years; one with no footprint at any address gets all of its parcels combined. Detached garages, bleachers, canopies and sheds are left out. A match is dropped when the footprint is far too small for the building's floor area (using lidar height to estimate floors), which usually means OpenStreetMap is missing the building. The map and detail pages draw the footprint when there is one, and otherwise a point (the geocoded address, else the middle of the parcel); parcel outlines are never drawn, so combined-parcel features are only used for their location. Run it after `match_parcels.py` and `assessor_review.py`.
- `data/boundary.geojson`: the Village of Oak Park boundary from Overture Maps divisions (`overturemaps download --type=division_area` with the same bbox as the buildings, then the `locality` named Oak Park). The map outlines it and greys out everything outside.
- `data/estimated_buildings.geojson`: large buildings that are on neither the Village's list nor in Cook County Assessor data, mostly tax-exempt property (Fenwick High School, the post office, churches, Park District buildings). Generated by `python3 scripts/estimated_buildings.py` (needs shapely; run after `match_footprints.py`). Floor area is estimated from the OpenStreetMap footprint times a floor count (Overture's `num_floors`, else lidar height / 3.5 m, else 1 floor), and touching footprints count as one building. A footprint is only used when the Assessor has no building size for its parcels and it isn't already part of a mapped building. The site counts each one of 10,000 ft² or more as a covered building that never reported. These are estimates: roof height overstates floors for tall single-story spaces like churches and gyms, so some may really be under 10,000 ft².
- `data/added_buildings.csv`: footprints to add as estimated buildings by hand, even though the Assessor has a size for their parcels: buildings the Assessor undersizes (7 Van Buren, on the 404 S Austin parcel) or splits into many small parcels (the 235 S Marion townhouse row). Each row gives `overture_ids` (space-separated, one building), and optionally an `address` and `name` to use instead of the parcel's, `floors` to use instead of OpenStreetMap's floor count (7 Van Buren has 6, not 2), plus a `note`. They skip the 10,000 ft² estimate check, so add only buildings that look that large (in satellite view, for example). Their detail pages and popups say the Assessor's records undersize them or split them up, instead of calling them tax-exempt.
- `data/footprint_overrides.csv`: hand-reviewed footprint fixes. Each row gives a `key` (the benchmarking address, or an unlisted building's id) and `overture_ids` (space-separated Overture building ids). Those footprints are used for that building as-is and removed from any other building's match. Leave `overture_ids` empty to show a point instead of any footprint. Write `parcel` to draw the building's parcel outline as its footprint, for a building that exists but OpenStreetMap hasn't mapped yet (900 Madison). Write `hide` to leave the building off the map (it stays in the list), for a parcel that belongs to another building, like 500 S Maple under the Rush hospital wing.

## Review: benchmarking list vs. Assessor building sizes

`python3 scripts/assessor_review.py` compares the benchmarking list with building square footage from three Cook County Assessor datasets (commercial valuation, condominium, and residential characteristics; PIN, address, size and use fields only, cached in `data/assessor/`) and writes `reports/assessor_review.csv`. Issue types:

- `not_on_list` / `not_on_list_adjacent`: Assessor buildings of 10,000 ft² or more with no benchmarking building on their parcels (`_adjacent` = a listed building's parcel is within 30 m). `likely_match` names a nearby listed building whose self-reported floor area is within 10% of the Assessor's, which usually means a parcel-matching error to fix in `data/address_corrections.csv`.
- `excluded_assessor_10k`: dropped by the site's under-10,000 ft² rule, but the Assessor says 10,000 ft² or more.
- `assessor_under_10k`: covered on the site, but the Assessor size is under 10,000 ft² (often a building matched to only part of its parcels).
- `excluded_assessor_small`, `no_assessor_size`: for completeness; tax-exempt property (schools, churches, Village facilities) has no Assessor size.

The script also writes `data/unlisted_buildings.geojson`: every `not_on_list` and `not_on_list_adjacent` building. The site adds these as covered buildings that never reported. Some (those with a `likely_match` or an adjacent listed building) may duplicate a listed building matched to the wrong parcel; fixing the match in `data/address_corrections.csv` removes them on the next run.

Run it after `match_parcels.py`. The report and Assessor downloads aren't published with the site.

