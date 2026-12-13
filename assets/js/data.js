// Shared data loading for the map and building list.
//
// Benchmarking covers every building of 10,000 ft² or more, so each year should
// list all covered buildings. The yearly exports don't always do that, so this
// builds a master list of covered buildings (every Feature ID in any year's
// export) and gives each year a row for every one of them. A building missing
// from a year's export gets a placeholder row (identity fields copied from its
// nearest listed year, everything else blank), which counts as not reported.
//
// Buildings the Cook County Assessor sizes at 10,000 ft² or more that aren't in
// any export (data/unlisted_buildings.geojson, from scripts/assessor_review.py)
// are added to every year as well; they never reported. So are large buildings
// that are on neither the list nor in Assessor data (mostly tax-exempt), with floor
// area estimated from OpenStreetMap footprints and heights
// (data/estimated_buildings.geojson, from scripts/estimated_buildings.py).
//
// Buildings whose self-reported floor area is under 10,000 ft² in every year
// they reported are treated as not covered and dropped from all years, except
// those in ALWAYS_COVERED.
window.OPData = (function () {
  var COL = {
    id: "Oak Park Feature ID",
    name: "Property Name",
    address: "CPL Property Address",
    address1: "Address Line 1",
    owner: "Owner",
    type: "Primary Property Type - Self Selected",
    gfa: "Property GFA - Self-Reported (ft²)",
    eui: "Weather Normalized Site EUI (kBtu/ft²)",
    medianDiff: "% Difference from National Median Site EUI",
    water: "Water Use (All Water Sources) (kgal)",
    score: "ENERGY STAR Score",
    ghg: "Total GHG Emissions (Metric Tons CO2e)"
  };
  var MIN_GFA = 10000;

  // Feature IDs kept as covered even though their self-reported floor area is
  // under MIN_GFA: Village-owned facilities, condo units reporting their share
  // of a larger building that is itself over 10,000 ft², and buildings the
  // Cook County Assessor sizes at 10,000 ft² or more (see scripts/assessor_review.py).
  // (North Pump Station's duplicate ID 2610785, listed only in 2023 with no
  // data, is deliberately left out; its main record 2621389 is covered.)
  // Assessor building area >= 10,000 ft² where the self-reported is lower, reviewed
  // by hand: covered, and their floor area is the Assessor's (floorAreas).
  var ASSESSOR_REVIEWED = {
    "2621608": "Avenue Square Condominium, 217 N Oak Park Ave (Assessor 69,404 ft²)",
    "261384698": "Turano Baking Co Office, 6500 Roosevelt Rd (Assessor 25,256 ft²)",
    "267225": "1000 Austin, 1000 S Austin Blvd (Assessor 21,942 ft²)",
    "264223": "Greenplan Properties VI, 1146 Ontario St (Assessor 15,840 ft²)",
    "2622176": "817 S Oak Park Ave (Assessor 14,800 ft²)",
    "2621890": "James Edward Place, 327 Harrison St (Assessor 11,706 ft²)",
    "2621758": "1120 Club Condo Assn, 1124 Lake St (Assessor 137,595 ft²; reported 40,000)"
  };
  var ALWAYS_COVERED = Object.assign({
    // Village-owned facilities
    "2613100": "East Ave Fire Station, 900 S East Ave",
    "261756": "Augusta Fire Station, 212 Augusta St",
    "2621601": "Central Pump Station, 102 N Lombard Ave",
    "267538": "South Pump Station, 207 Garfield St",
    // Condo units in larger buildings
    "263421": "127 S Harvey Ave (127-33 South Harvey LLC)",
    "2613284": "319 Harrison St (Lucile Rose Gardens)",
    "2618233": "112 Home Ave (Kenton House)",
    "2618125": "1032 Washington Blvd",
    "2618313": "211 N Marion St (The Colonial House)",
    "2617733": "432 Clinton Ave (New Wave Real Estate)"
  }, ASSESSOR_REVIEWED);
  var IDENTITY = [COL.id, COL.name, COL.address, COL.address1, COL.owner];

  // Rows filed under the wrong Feature ID, moved to the right building. The
  // address is cleared so the row takes the building's address from another year.

  function num(v) {
    var n = parseFloat(v);
    return isNaN(n) ? null : n;
  }

  // Reported data besides GHG: energy, water and score figures from Portfolio
  // Manager (not property details like floor area or type).
  var DATA_COLS = [
    "Weather Normalized Site EUI (kBtu/ft²)",
    "Electricity - Weather Normalized Site Electricity Intensity (Grid and Onsite Renewables) (kWh/ft²)",
    "Natural Gas - Weather Normalized Site Natural Gas Intensity (therms/ft²)",
    "% Difference from National Median Site EUI",
    "ENERGY STAR Score",
    "Water Use (All Water Sources) (kgal)",
    "Water Use Intensity (All Water Sources) (gal/ft²)",
    "Indoor Water Use (All Water Sources) (kgal)",
    "Indoor Water Use Intensity (All Water Sources) (gal/ft²)",
    "Water Score (Multifamily Only)"
  ];

  // A building counts as reported only when it has GHG emissions above zero and
  // at least one other reported figure. The exports have a few rows with 0 t
  // CO2e and nothing else filled in, which aren't real reports.
  function isReported(row) {
    var ghg = num(row[COL.ghg]);
    if (ghg === null || ghg <= 0) return false;
    return DATA_COLS.some(function (c) { return num(row[c]) !== null; });
  }

  // Filed something, but not enough to count as reported (isReported): emissions
  // alone or of zero, or energy or water figures without emissions. Shown as
  // "Partial", with a pink year box.
  function isPartial(row) {
    if (!row || isReported(row)) return false;
    return num(row[COL.ghg]) !== null || DATA_COLS.some(function (c) { return num(row[c]) !== null; });
  }

  // One year box (.year-dot): green = reported, pink = partial, empty = neither.
  function yearDot(row, year, extraClass) {
    var cls = isReported(row) ? "" : isPartial(row) ? " partial" : " off";
    var word = cls ? (cls === " partial" ? "partial report" : "didn't report") : "reported";
    return '<span class="year-dot' + cls + (extraClass ? " " + extraClass : "") + '" title="' + year + ": " + word + '"></span>';
  }

  function parseCSV(url) {
    return new Promise(function (resolve) {
      Papa.parse(url, {
        download: true, header: true, skipEmptyLines: true,
        complete: function (r) { resolve(r.data); },
        error: function () { resolve([]); }
      });
    });
  }

  function buildYears(raw, years, unlisted, addressFixes, names, idFixes) {
    // Address fixes first: they're keyed by the export's Feature ID.
    years.forEach(function (y) {
      raw[y].forEach(function (row) {
        var id = (row[COL.id] || "").trim();
        var fix = addressFixes.filter(function (f) {
          return f.feature_id === id && (!f.years.trim() || f.years.split(/\s+/).indexOf(y) !== -1);
        }).sort(function (a, b) { return b.years.length - a.years.length; })[0];
        if (fix) row[COL.address] = fix.address;
      });
    });
    // Rows filed under another building's Feature ID (data/id_fixes.csv; the
    // scripts apply the same file via scripts/address_fixes.py).
    (idFixes || []).forEach(function (fix) {
      var fixYears = (fix.years || "").trim() ? fix.years.trim().split(/\s+/) : years;
      fixYears.forEach(function (y) {
        (raw[y] || []).forEach(function (row) {
          if ((row[COL.id] || "").trim() !== fix.from_id.trim()) return;
          if ((fix.name || "").trim() && (row[COL.name] || "").trim() !== fix.name.trim()) return;
          row[COL.id] = fix.to_id.trim();
          row._moved = true;
          if ((fix.clear_address || "").trim().toLowerCase() === "yes") row[COL.address] = "";
        });
      });
    });
    // A moved row can land in a year where the building has its own row (the same
    // report filed under both IDs, or a blank listing): keep the reported one, then
    // the building's own row (a moved row can carry the other building's owner),
    // then the one with more fields filled in.
    function completeness(row) {
      return (isReported(row) ? 10000 : 0) + (num(row[COL.ghg]) !== null ? 1000 : 0) + (row._moved ? 0 : 500) +
        Object.keys(row).filter(function (k) { return typeof row[k] === "string" && row[k].trim(); }).length;
    }
    // Names and property types from data/building_names.csv. A name there replaces
    // the export's (which can be blank or a person's name); a type only fills a blank.
    var infoById = {};
    (names || []).forEach(function (n) { if (n.feature_id) infoById[n.feature_id.trim()] = n; });
    years.forEach(function (y) {
      raw[y].forEach(function (row) {
        var info = infoById[(row[COL.id] || "").trim()];
        if (!info) return;
        if ((info.name || "").trim()) row[COL.name] = info.name.trim();
        if ((info.type || "").trim() && !(row[COL.type] || "").trim()) row[COL.type] = info.type.trim();
      });
    });
    var byId = {};   // id -> { year: row }
    var maxGfa = {}; // id -> largest self-reported floor area
    years.forEach(function (y) {
      raw[y].forEach(function (row) {
        var id = (row[COL.id] || "").trim();
        if (!id) return;
        row._listed = true;
        var g = num(row[COL.gfa]);
        if (g !== null) maxGfa[id] = Math.max(maxGfa[id] || 0, g);
        var rows = byId[id] = byId[id] || {};
        if (!rows[y] || completeness(row) > completeness(rows[y])) rows[y] = row;
      });
    });

    // Some exports leave the address blank (OPRF Garage in 2023 and 2024, and rows
    // moved with clear_address in id_fixes.csv). Map shapes are matched by address,
    // so borrow it from the nearest year that has one.
    Object.keys(byId).forEach(function (id) {
      var withAddress = Object.keys(byId[id]).filter(function (y) {
        return (byId[id][y][COL.address] || "").trim();
      });
      if (!withAddress.length) return;
      Object.keys(byId[id]).forEach(function (y) {
        var row = byId[id][y];
        if ((row[COL.address] || "").trim()) return;
        var src = withAddress.slice().sort(function (a, b) {
          return Math.abs(a - y) - Math.abs(b - y) || b - a;
        })[0];
        row[COL.address] = byId[id][src][COL.address];
      });
    });

    var covered = Object.keys(byId).filter(function (id) {
      return !(id in maxGfa) || maxGfa[id] >= MIN_GFA || id in ALWAYS_COVERED;
    });

    var rowsByYear = {};
    years.forEach(function (y) {
      var extra = unlisted.map(function (f) {
        var p = f.properties;
        var row = { _listed: false, _unlisted: true, _geometry: f.geometry, _pins: p.pins,
                    _addresses: p.addresses, _assessor_sf: p.assessor_sf || null,
                    _assessor_desc: p.description, _estimated: !!p.est_sf, _est_sf: p.est_sf || null,
                    _added: !!p.added };
        IDENTITY.forEach(function (c) { row[c] = ""; });
        row[COL.id] = p.id;
        row[COL.name] = p.name || "";
        row[COL.address] = p.address;
        return row;
      });
      rowsByYear[y] = extra.concat(covered.map(function (id) {
        if (byId[id][y]) return byId[id][y];
        // Placeholder from the nearest listed year (ties go to the later year).
        var src = Object.keys(byId[id]).sort(function (a, b) {
          return Math.abs(a - y) - Math.abs(b - y) || b - a;
        })[0];
        var row = { _listed: false };
        IDENTITY.forEach(function (c) { row[c] = byId[id][src][c] || ""; });
        return row;
      }));
    });
    return rowsByYear;
  }

  var cache = null;

  // Leave out hidden buildings (keyed like the map: Feature ID for unlisted
  // buildings, address for listed ones) in every year, so they aren't counted as
  // covered buildings that didn't report. A building that ever reported is kept.
  function dropHidden(rowsByYear, years, hiddenKeys) {
    var drop = {}, reported = {};
    years.forEach(function (y) {
      rowsByYear[y].forEach(function (r) {
        var key = r._unlisted ? r[COL.id] : (r[COL.address] || "").trim();
        if (hiddenKeys[key]) drop[r[COL.id]] = true;
        if (isReported(r)) reported[r[COL.id]] = true;
      });
    });
    years.forEach(function (y) {
      rowsByYear[y] = rowsByYear[y].filter(function (r) { return !drop[r[COL.id]] || reported[r[COL.id]]; });
    });
    return rowsByYear;
  }

  // Resolves to { year: [rows] } with every covered building in every year.
  function loadYears(baseurl, years) {
    if (!cache) {
      var geojson = function (name) {
        return fetch(baseurl + "/data/" + name)
          .then(function (r) { return r.ok ? r.json() : { features: [] }; })
          .then(function (d) { return d.features || []; })
          .catch(function () { return []; });
      };
      var unlisted = Promise.all([geojson("unlisted_buildings.geojson"), geojson("estimated_buildings.geojson")])
        .then(function (lists) { return lists[0].concat(lists[1]); });
      // Buildings left off the map: part of another building's campus, or a
      // duplicate record (scripts/match_footprints.py, data/footprint_overrides.csv).
      // Footprints also give each mapped building's footprint area and footprint x
      // floors estimate, used to check floor areas (floorAreas).
      var footprintInfo = {};
      var hidden = geojson("footprints.geojson").then(function (features) {
        var keys = {};
        features.forEach(function (f) {
          var p = f.properties;
          if (p.hidden) keys[p.key] = true;
          else footprintInfo[p.key] = { area: p.area_sqft || null, est: p.est_sqft || null, shared: !!(p.shared && p.shared.length),
                                        keys: [p.key].concat(p.shared || []) };
        });
        return keys;
      });
      cache = Promise.all(years.map(function (y) {
        return parseCSV(baseurl + "/data/op-benchmarking-" + y + ".csv");
      }).concat([unlisted, parseCSV(baseurl + "/data/assessor_sizes.csv"),
                 parseCSV(baseurl + "/data/address_fixes.csv"), hidden,
                 parseCSV(baseurl + "/data/building_names.csv"),
                 parseCSV(baseurl + "/data/id_fixes.csv")])).then(function (lists) {
        var raw = {};
        years.forEach(function (y, i) { raw[y] = lists[i]; });
        var rowsByYear = buildYears(raw, years, lists[years.length], lists[years.length + 2] || [],
                                    lists[years.length + 4] || [], lists[years.length + 5] || []);
        // Assessor building area for listed buildings, by Feature ID.
        var sizes = {};
        lists[years.length + 1].forEach(function (r) {
          var sf = num(r.assessor_sf);
          if (sf !== null) sizes[r.feature_id] = sf;
        });
        years.forEach(function (y) {
          rowsByYear[y].forEach(function (row) {
            if (!row._assessor_sf && sizes[row[COL.id]]) row._assessor_sf = sizes[row[COL.id]];
          });
        });
        // Footprint floor-area estimates for listed buildings with no Assessor size
        // (est_sf in data/building_names.csv), used like an estimated building's.
        var estSizes = {};
        (lists[years.length + 4] || []).forEach(function (r) {
          var sf = num(r.est_sf);
          if (sf !== null) estSizes[(r.feature_id || "").trim()] = sf;
        });
        years.forEach(function (y) {
          rowsByYear[y].forEach(function (row) {
            if (!row._est_sf && estSizes[row[COL.id]]) row._est_sf = estSizes[row[COL.id]];
          });
        });
        rowsByYear = dropHidden(rowsByYear, years, lists[years.length + 3] || {});
        floorAreas(rowsByYear, years, footprintInfo);
        return rowsByYear;
      });
    }
    return cache;
  }

  // One floor area per building, set on every year's row as _floor_area (ft²) and
  // _floor_source ("reported", "assessor" or "footprint"). The self-reported and
  // Assessor sizes disagree by more than 25% for nearly half the buildings that have
  // both, and either can be wrong: the Assessor's is often one condo unit or parcel,
  // and some reports cover only one floor. So:
  //   - Reported (the largest in any year) when the building reported a size. The
  //     Assessor's instead when the report is smaller than the building's own
  //     footprint and the Assessor's isn't, or under half of footprint x floors with
  //     the Assessor's closer to it (a report of one floor or one unit), or when the
  //     building is in ASSESSOR_REVIEWED.
  //   - Otherwise the Assessor's, unless it's smaller than the footprint: then
  //     footprint x floors.
  //   - Otherwise a footprint estimate (estimated buildings, est_sf in
  //     building_names.csv), else footprint x floors. Only here, with nothing else to
  //     go on, a shared footprint is used too, split evenly among the covered
  //     buildings drawn with it; a footprint with no height counts DEFAULT_FLOORS.
  // Footprint evidence only ever raises a reported size, so a wrong (too small)
  // footprint match can't pull a real report down, and a footprint shared with other
  // addresses (a block mapped as one shape) isn't used at all. Footprint x floors is
  // est_sqft from scripts/match_footprints.py.
  var DEFAULT_FLOORS = 2; // as in scripts/match_footprints.py
  function floorAreas(rowsByYear, years, footprintInfo) {
    var byId = {}, coveredKeys = {};
    years.forEach(function (y) {
      rowsByYear[y].forEach(function (r) {
        (byId[r[COL.id]] = byId[r[COL.id]] || []).push(r);
        // Building IDs drawn at each address (a building can move address between years).
        var k = r._unlisted ? r[COL.id] : (r[COL.address] || "").trim();
        (coveredKeys[k] = coveredKeys[k] || {})[r[COL.id]] = true;
      });
    });
    Object.keys(byId).forEach(function (id) {
      var rows = byId[id], any = rows[rows.length - 1];
      var R = null;
      rows.forEach(function (r) { var g = num(r[COL.gfa]); if (g && g > 0) R = Math.max(R || 0, g); });
      var A = any._assessor_sf || null;
      var key = any._unlisted ? id : (any[COL.address] || "").trim();
      var fp = footprintInfo[key];
      var F = fp && !fp.shared ? fp.area : null, E = fp && !fp.shared ? fp.est : null;
      var v = null, src = null;
      if (any._estimated) { v = any._est_sf; src = "footprint"; }
      else if (R) {
        v = R; src = "reported";
        if (A && (ASSESSOR_REVIEWED[id] ||
            (F && R < 0.8 * F && A >= 0.8 * F) ||
            (E && A > R && R < 0.5 * E && Math.abs(Math.log(A / E)) < Math.abs(Math.log(R / E))))) {
          v = A; src = "assessor";
        }
      } else if (A) {
        v = A; src = "assessor";
        if (F && A < 0.8 * F && E) { v = E; src = "footprint"; }
      } else if (any._est_sf) { v = any._est_sf; src = "footprint"; }
      else if (fp && fp.area) {
        var ids = {};
        fp.keys.forEach(function (k) { Object.assign(ids, coveredKeys[k] || {}); });
        var n = Object.keys(ids).length || 1;
        v = Math.round((fp.est || fp.area * DEFAULT_FLOORS) / n); src = "footprint";
      }
      rows.forEach(function (r) { r._floor_area = v; r._floor_source = src; });
    });
  }

  // Possible data issues in a building's reports, for the warning on its page: a
  // list of plain-language sentences, most recent year first. rows: { year: row }.
  // Checks (reported years only, OPData.isReported):
  //   - emissions per ft² over FLAG_KG_PER_SF (left out of rankings as a likely error)
  //   - site EUI 200%+ above, or 75%+ below, the national median for its type
  //   - an ENERGY STAR score of 95+ with site EUI 50%+ below the median (the Village
  //     finds perfect scores and very low EUIs often mean energy data is missing)
  //   - site EUI or total emissions changing 2.5x or more between reported years
  //   - self-reported floor area changing 1.5x or more between years, or a reported
  //     floor area the site replaced with the Assessor's (floorAreas) as too small
  var ISSUE_ABOVE_MEDIAN = 200, ISSUE_BELOW_MEDIAN = -75, ISSUE_SWING = 2.5;
  function dataIssues(rows, years) {
    function fmt(n, d) { return n.toLocaleString("en-US", { maximumFractionDigits: d || 0 }); }
    var out = [];
    var rep = years.filter(function (y) { return rows[y] && isReported(rows[y]); });
    rep.slice().reverse().forEach(function (y) {
      var r = rows[y], eui = num(r[COL.eui]), md = num(r[COL.medianDiff]), score = num(r[COL.score]);
      var ghg = num(r[COL.ghg]), gfa = num(r[COL.gfa]);
      if (!isRankable(r)) {
        out.push(y + ": emissions of " + fmt(1000 * ghg / gfa) + " kg CO2e per ft², far above any building type; " +
          "likely a data entry error, so it’s left out of the rankings.");
      }
      if (md !== null && md >= ISSUE_ABOVE_MEDIAN) {
        out.push(y + ": site EUI is " + fmt(md) + "% above the national median for its property type, which " +
          "may mean an error in the energy use or floor area entered.");
      } else if (md !== null && md <= ISSUE_BELOW_MEDIAN) {
        out.push(y + ": site EUI is " + fmt(-md) + "% below the national median for its property type, which " +
          "may mean some energy use (a meter or fuel) is missing.");
      } else if (score !== null && score >= 95 && md !== null && md <= -50) {
        out.push(y + ": an ENERGY STAR score of " + score + " with site EUI " + fmt(-md) + "% below the national " +
          "median. Scores this high with energy use this low can mean some energy use is missing.");
      }
    });
    function swing(col, label, digits) {
      for (var i = rep.length - 1; i > 0; i--) {
        var a = num(rows[rep[i - 1]][col]), b = num(rows[rep[i]][col]);
        if (a && b && Math.max(a, b) / Math.min(a, b) >= ISSUE_SWING) {
          out.push(label + " went from " + fmt(a, digits) + " in " + rep[i - 1] + " to " + fmt(b, digits) + " in " +
            rep[i] + ", a bigger change than building upgrades usually make.");
        }
      }
    }
    swing(COL.eui, "Site EUI", 1);
    swing(COL.ghg, "Total emissions", 0);
    var gfas = years.map(function (y) { return rows[y] && num(rows[y][COL.gfa]); }).filter(function (g) { return g && g > 0; });
    var any = rows[years[years.length - 1]] || {};
    if (gfas.length > 1 && Math.max.apply(null, gfas) / Math.min.apply(null, gfas) >= 1.5) {
      out.push("The reported floor area changes between years, from " + fmt(Math.min.apply(null, gfas)) + " to " +
        fmt(Math.max.apply(null, gfas)) + " ft², which changes the per-square-foot figures.");
    }
    var R = gfas.length ? Math.max.apply(null, gfas) : null, A = any._assessor_sf;
    // Only when the report looks wrong: the site used the Assessor's size instead
    // (floorAreas). A wrong Assessor size isn't an issue with the report.
    if (R && A && any._floor_source === "assessor" && Math.max(R, A) / Math.min(R, A) >= 1.5) {
      out.push("The reported floor area (" + fmt(R) + " ft²) looks too small for the building, so this site " +
        "uses the Cook County Assessor’s (" + fmt(A) + " ft²).");
    }
    return out;
  }

  // Year buttons (_includes/year-buttons.html) with a <select>-like interface:
  // .value (get/set) and addEventListener("change", fn). Arrow keys move
  // between years, as in a radio group.
  function yearPicker(id) {
    var root = document.getElementById(id);
    var buttons = Array.prototype.slice.call(root.querySelectorAll("button[data-year]"));
    var listeners = [];
    function current() {
      return buttons.filter(function (b) { return b.getAttribute("aria-checked") === "true"; })[0] || buttons[buttons.length - 1];
    }
    function set(year, fire) {
      var changed = current().dataset.year !== String(year);
      buttons.forEach(function (b) {
        var on = b.dataset.year === String(year);
        b.setAttribute("aria-checked", on ? "true" : "false");
        b.tabIndex = on ? 0 : -1;
      });
      if (fire && changed) listeners.forEach(function (fn) { fn(); });
    }
    buttons.forEach(function (b, i) {
      b.addEventListener("click", function () { set(b.dataset.year, true); });
      b.addEventListener("keydown", function (e) {
        var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        var next = buttons[(i + step + buttons.length) % buttons.length];
        set(next.dataset.year, true);
        next.focus();
      });
    });
    return {
      get value() { return current().dataset.year; },
      set value(y) { set(y, false); },
      addEventListener: function (type, fn) { if (type === "change") listeners.push(fn); }
    };
  }

  // Building type for tables and the type filter: the self-selected ENERGY STAR
  // Portfolio Manager type, else the unlisted building's Assessor or OpenStreetMap
  // description mapped onto those same types. "" when unknown.
  var DESC_TYPES = [
    [/condominium|^market\b|apartments|residential class 211/i, "Multifamily Housing"],
    [/residential class 212|retail\/office/i, "Mixed Use Property"],
    [/church/i, "Worship Facility"],
    [/school/i, "K-12 School"],
    [/parking/i, "Parking"],
    [/post.office/i, "Other - Public Services"],
    [/library/i, "Library"],
    [/medicaloffice|medical office/i, "Medical Office"],
    [/office/i, "Office"],
    [/supermarket/i, "Supermarket/Grocery Store"],
    [/retail/i, "Retail Store"]
  ];
  function typeLabel(row) {
    var t = (row[COL.type] || "").trim();
    if (t) return t;
    var desc = (row._assessor_desc || "").replace(/^(commercial|condo|residential):\s*/i, "");
    for (var i = 0; i < DESC_TYPES.length; i++) {
      if (DESC_TYPES[i][0].test(desc)) return DESC_TYPES[i][1];
    }
    return "";
  }

  // Fill a building-type <select> with the types in rows (sorted, with counts),
  // keeping the current choice and the markup's "all" option text. "" = all types;
  // "none" = no type listed.
  function fillTypeSelect(select, rows) {
    var counts = {}, none = 0;
    rows.forEach(function (r) {
      var t = typeLabel(r);
      if (t) counts[t] = (counts[t] || 0) + 1; else none++;
    });
    var keep = select.value || select.dataset.initial || "";
    var allText = (select.options[0] && select.options[0].value === "" ? select.options[0].text : "All types")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;");
    var opts = ['<option value="">' + allText + "</option>"].concat(Object.keys(counts).sort().map(function (t) {
      return '<option value="' + t.replace(/"/g, "&quot;") + '">' + t.replace(/&/g, "&amp;").replace(/</g, "&lt;") + " (" + counts[t] + ")</option>";
    }));
    if (none) opts.push('<option value="none">No type listed (' + none + ")</option>");
    select.innerHTML = opts.join("");
    select.value = keep;
    if (select.value !== keep) select.value = "";
    delete select.dataset.initial;
  }
  // Text search across a building's name, addresses, owner, data administrator,
  // type and Feature ID. Every word in q has to appear somewhere.
  function matchesSearch(row, q) {
    var words = (q || "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    var text = [row[COL.name], row[COL.address], row[COL.address1], row[COL.owner],
      row["Property Data Administrator"], typeLabel(row), row[COL.id]].join(" ").toLowerCase();
    return words.every(function (w) { return text.indexOf(w) !== -1; });
  }

  function matchesType(row, value) {
    if (!value) return true;
    var t = typeLabel(row);
    return value === "none" ? !t : t === value;
  }

  // Reports above this many kg CO2e per ft² are treated as data errors and left out
  // of every emissions ranking (in 2024 one building reported 45,776 t CO2e on
  // 24,545 ft², more than every other reporting building combined).
  var FLAG_KG_PER_SF = 75;
  function intensityOf(row) {
    var ghg = num(row[COL.ghg]), gfa = num(row[COL.gfa]);
    return ghg !== null && gfa ? (1000 * ghg) / gfa : null;
  }
  // A reported row that goes into the emissions rankings.
  function isRankable(row) {
    var i = intensityOf(row);
    return isReported(row) && !(i !== null && i > FLAG_KG_PER_SF);
  }

  // GHG rank of each building in one year's rows, 1 = highest emissions, among all
  // ranked buildings and among those of the same type (typeLabel):
  // { featureId: { rank, of, type, typeRank, typeOf } }. Matches the Highest
  // emissions page.
  function ghgRanks(rows) {
    var ranked = rows.filter(isRankable).sort(function (a, b) { return num(b[COL.ghg]) - num(a[COL.ghg]); });
    var out = {}, typeCount = {};
    ranked.forEach(function (r, i) {
      var t = typeLabel(r);
      if (t) typeCount[t] = (typeCount[t] || 0) + 1;
      out[r[COL.id]] = { rank: i + 1, of: ranked.length, type: t, typeRank: t ? typeCount[t] : null };
    });
    Object.keys(out).forEach(function (id) { var o = out[id]; o.typeOf = o.type ? typeCount[o.type] : null; });
    return out;
  }

  // Each building has a static page at /building/<slug>/, generated at build time
  // (scripts/building_pages.js writes _data/buildings.json; _plugins/building_pages.rb
  // makes the pages). The slug is the ID with ":" (Assessor and estimated IDs, like
  // "estimated:1617131013") swapped for "-". The old /building/?id=<id> URLs redirect.
  function buildingSlug(id) {
    return String(id).replace(/:/g, "-");
  }
  function buildingUrl(baseurl, id) {
    return (baseurl || "") + "/building/" + encodeURIComponent(buildingSlug(id)) + "/";
  }

  // A building's page title and one-sentence description, from its rows by year
  // ({year: row}) and emissions ranks ({year: OPData.ghgRanks entry}). Used for the
  // page metadata, both at build time (scripts/building_pages.js) and in the browser.
  // e.g. "De Vere Apartments, 317 S OAK PARK AVE, Oak Park, IL. Multifamily Housing,
  // 20,176 ft². Reported 4 of 4 years of building energy benchmarking (2022–2025).
  // 2025 emissions: 127 t CO2e, rank 103 of 202 buildings."
  function buildingSummary(rows, years, ranks) {
    function latest(col) {
      for (var i = years.length - 1; i >= 0; i--) {
        var v = rows[years[i]] && (rows[years[i]][col] || "").trim();
        if (v && v !== ".") return v;
      }
      return "";
    }
    function fmt(n) { return n.toLocaleString("en-US", { maximumFractionDigits: 0 }); }
    var any = rows[years[years.length - 1]] || rows[years[0]];
    var name = latest(COL.name);
    var address = latest(COL.address) || latest(COL.address1);
    var parts = [[name, address].filter(Boolean).join(", ") + ", Oak Park, IL."];
    var type = latest(COL.type) || typeLabel(any);
    var sf = any._floor_area;
    var facts = [type, sf ? (any._floor_source === "footprint" ? "about " : "") + fmt(sf) + " ft²" : ""].filter(Boolean);
    if (facts.length) parts.push(facts.join(", ") + ".");
    if (any._unlisted) {
      parts.push("Not on the Village’s building energy benchmarking list.");
    } else {
      var reported = years.filter(function (y) { return isReported(rows[y]); });
      parts.push("Reported " + reported.length + " of " + years.length + " years of building energy benchmarking (" +
        years[0] + "–" + years[years.length - 1] + ").");
      // Latest reported year, skipping likely errors (reported but not rankable).
      var y = reported.filter(function (yr) { return isRankable(rows[yr]); }).pop();
      if (y) {
        var r = ranks[y];
        parts.push(y + " emissions: " + fmt(num(rows[y][COL.ghg])) + " t CO2e" +
          (r ? ", rank " + r.rank + " of " + r.of + " buildings" : "") + ".");
      }
    }
    return { title: name || address || "Building", description: parts.join(" ") };
  }

  // Total GHG emissions (t CO2e) color scale, green (least) through pale yellow to
  // magenta (most): ColorBrewer PiYG with a pale yellow middle. Breaks match the GHG filter ranges. Used by the map,
  // the emissions bars and the detail pages.
  var GHG_BREAKS = [65, 100, 160, 300];
  var GHG_COLORS = ["#4dac26", "#b8e186", "#feffbb", "#f1b6da", "#d01c8b"];
  function ghgColor(v) {
    var i = 0;
    while (i < GHG_BREAKS.length && v >= GHG_BREAKS[i]) i++;
    return GHG_COLORS[i];
  }
  // The same scale as a MapLibre "step" expression on a numeric property.
  function ghgStepExpression(prop) {
    var expr = ["step", ["get", prop], GHG_COLORS[0]];
    GHG_BREAKS.forEach(function (b, i) { expr.push(b, GHG_COLORS[i + 1]); });
    return expr;
  }

  // Satellite basemap toggle (Mapbox satellite-streets-v12 as raster tiles, which
  // already carry street names). Adds a button to the map's top-right controls and,
  // when on, draws the imagery over the Carto basemap and under the site's layers
  // (beforeId, the site's lowest layer). Needs SITE.mapbox_token (_config.yml);
  // without one there's no button. The choice is kept in the URL (?basemap=satellite,
  // so a shared link opens the same way) and remembered across pages; the URL wins.
  var BASEMAP_KEY = "op-basemap";
  function setBasemapParam(on) {
    var q = new URLSearchParams(window.location.search);
    if (on) q.set("basemap", "satellite"); else q.delete("basemap");
    var s = q.toString().replace(/%2F/g, "/"); // keep ?map=zoom/lat/lng readable
    history.replaceState(null, "", window.location.pathname + (s ? "?" + s : "") + window.location.hash);
  }
  function addSatelliteToggle(map, beforeId) {
    var token = (window.SITE && window.SITE.mapbox_token) || "";
    if (!token) return;
    var on = false;
    var fromURL = new URLSearchParams(window.location.search).get("basemap");
    try {
      if (fromURL) {
        on = fromURL === "satellite";
        window.localStorage.setItem(BASEMAP_KEY, on ? "satellite" : "map");
      } else {
        on = window.localStorage.getItem(BASEMAP_KEY) === "satellite";
      }
    } catch (e) { on = fromURL === "satellite"; }
    setBasemapParam(on);
    var button = document.createElement("button");
    button.type = "button";
    button.className = "basemap-toggle";
    function render() {
      button.textContent = on ? "Map" : "Satellite";
      button.setAttribute("aria-label", on ? "Show street map" : "Show satellite imagery");
      button.setAttribute("aria-pressed", on ? "true" : "false");
      if (map.getLayer("satellite")) map.setLayoutProperty("satellite", "visibility", on ? "visible" : "none");
    }
    button.addEventListener("click", function () {
      on = !on;
      try { window.localStorage.setItem(BASEMAP_KEY, on ? "satellite" : "map"); } catch (e) {}
      setBasemapParam(on);
      render();
    });
    map.addControl({
      onAdd: function () {
        var box = document.createElement("div");
        box.className = "maplibregl-ctrl maplibregl-ctrl-group";
        box.appendChild(button);
        return box;
      },
      onRemove: function () {}
    }, "top-right");
    function addLayer() {
      map.addSource("satellite", {
        type: "raster",
        tiles: ["https://api.mapbox.com/styles/v1/mapbox/satellite-streets-v12/tiles/512/{z}/{x}/{y}@2x?access_token=" + encodeURIComponent(token)],
        tileSize: 512,
        maxzoom: 22,
        attribution: '\u00a9 <a href="https://www.mapbox.com/about/maps/">Mapbox</a> \u00a9 <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> <a href="https://www.mapbox.com/map-feedback/">Improve this map</a>'
      });
      map.addLayer({ id: "satellite", type: "raster", source: "satellite", layout: { visibility: "none" } },
        beforeId && map.getLayer(beforeId) ? beforeId : undefined);
      render();
    }
    if (map.isStyleLoaded()) addLayer(); else map.once("load", addLayer);
    render();
  }

  return { dataIssues: dataIssues, addSatelliteToggle: addSatelliteToggle, ghgColor: ghgColor, ghgStepExpression: ghgStepExpression, buildingUrl: buildingUrl, buildingSlug: buildingSlug, buildingSummary: buildingSummary, typeLabel: typeLabel, fillTypeSelect: fillTypeSelect, matchesType: matchesType, matchesSearch: matchesSearch, yearPicker: yearPicker, COL: COL, MIN_GFA: MIN_GFA, num: num, isReported: isReported, isPartial: isPartial, yearDot: yearDot, isRankable: isRankable, ghgRanks: ghgRanks, FLAG_KG_PER_SF: FLAG_KG_PER_SF, parseCSV: parseCSV, loadYears: loadYears };
})();
