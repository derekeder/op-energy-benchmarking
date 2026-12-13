(function () {
  var baseurl = window.SITE.baseurl || "";
  var YEARS = window.SITE.years.map(String);
  var COL = OPData.COL, num = OPData.num, isReported = OPData.isReported;
  // Set on each building's static page (_plugins/building_pages.rb); ?id= is the old
  // URL, which building.html redirects, kept as a fallback.
  var id = window.SITE.building_id || new URLSearchParams(window.location.search).get("id") || "";

  // Rows of the yearly table: [label, CSV column, decimals] (decimals null = text).
  var FIELDS = [
    ["Residential units", "Multifamily Housing - Total Number of Residential Living Units", 0],
    ["Total emissions (t CO2e)", COL.ghg, 1],
    ["Site EUI, weather normalized (kBtu/ft²)", COL.eui, 1],
    ["Difference from national median site EUI (%)", "% Difference from National Median Site EUI", 1],
    ["ENERGY STAR score", COL.score, 0],
    ["ENERGY STAR certified (years)", "ENERGY STAR Certification - Year(s) Certified", null],
    ["Electricity intensity, weather normalized (kWh/ft²)", "Electricity - Weather Normalized Site Electricity Intensity (Grid and Onsite Renewables) (kWh/ft²)", 1],
    ["Natural gas intensity, weather normalized (therms/ft²)", "Natural Gas - Weather Normalized Site Natural Gas Intensity (therms/ft²)", 2],
    ["Water use (kgal)", "Water Use (All Water Sources) (kgal)", 1],
    ["Water use intensity (gal/ft²)", "Water Use Intensity (All Water Sources) (gal/ft²)", 1],
    ["Water score (multifamily only)", "Water Score (Multifamily Only)", 0]
    // "Property Notes" is left out on purpose: it's owners' free-text notes.
  ];

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  function fmt(n, digits) {
    return n.toLocaleString("en-US", { maximumFractionDigits: digits || 0 });
  }

  function formatPin(p) {
    return p.length === 10 ? p.slice(0, 2) + "-" + p.slice(2, 4) + "-" + p.slice(4, 7) + "-" + p.slice(7) : p;
  }

  // Most recent non-empty value of a column across years.
  function latest(rows, col) {
    for (var i = YEARS.length - 1; i >= 0; i--) {
      var v = rows[YEARS[i]] && (rows[YEARS[i]][col] || "").trim();
      if (v && v !== ".") return v;
    }
    return "";
  }

  function status(row) {
    if (row._unlisted) return { text: "Not on Village list", cls: "missing" };
    if (isReported(row)) return { text: "Reported", cls: "reported" };
    // Filed something (GHG of 0, or GHG alone) that doesn't meet the reporting rule.
    if (OPData.isPartial(row)) return { text: "Partial", cls: "partial" };
    return { text: "Did not report", cls: "missing" };
  }

  // A report that counts as reported but whose emissions per ft² are implausible
  // (over OPData.FLAG_KG_PER_SF): left out of the rankings and flagged here.
  function likelyError(row) {
    return isReported(row) && !OPData.isRankable(row);
  }
  function errorNote(row) {
    var gfa = num(row[COL.gfa]);
    return "Likely error: " + fmt(1000 * num(row[COL.ghg]) / gfa, 0) + " kg CO2e per ft², over the " +
      OPData.FLAG_KG_PER_SF + " kg limit used to rank buildings";
  }

  function notFound() {
    document.getElementById("building-title").textContent = "Building not found";
    document.getElementById("building-subtitle").innerHTML =
      'No building with ID “' + esc(id) + '”. <a href="' + baseurl + '/">Back to the map</a>.';
    document.querySelector(".building-top").hidden = true;
    document.querySelector(".building-years").hidden = true;
  }

  function polygonsOf(geometry) {
    if (!geometry) return [];
    return geometry.type === "MultiPolygon" ? geometry.coordinates : [geometry.coordinates];
  }

  // The building's footprint, filled; with no footprint, a dot in the middle of its
  // parcel (parcel lines aren't drawn, as on the main map). With neither, there's no
  // map. fill is the building's GHG color from the main map (its latest reported
  // year), or null if it never reported: then it's drawn like a non-reporting
  // building on the main map (grey fill and outline).
  var MISSING_STROKE = "#7a7974";
  function renderMap(parcel, footprint, fill) {
    var shapeFill = fill || "#c3c2b7", shapeOpacity = fill ? 0.85 : 0.6;
    var shapeLine = fill ? "#333333" : MISSING_STROKE, shapeWidth = fill ? 1 : 2;
    var mapEl = document.getElementById("building-map");
    var coords = [];
    (footprint ? polygonsOf(footprint) : polygonsOf(parcel))
      .forEach(function (poly) { poly[0].forEach(function (p) { coords.push(p); }); });
    if (!coords.length) {
      mapEl.classList.add("no-map");
      mapEl.textContent = "No building or parcel shape available for this building.";
      return;
    }
    var point = null;
    if (!footprint) {
      var sum = coords.reduce(function (a, p) { return [a[0] + p[0], a[1] + p[1]]; }, [0, 0]);
      point = [sum[0] / coords.length, sum[1] / coords.length];
    }
    var bounds = coords.reduce(function (b, p) {
      return [[Math.min(b[0][0], p[0]), Math.min(b[0][1], p[1])], [Math.max(b[1][0], p[0]), Math.max(b[1][1], p[1])]];
    }, [[Infinity, Infinity], [-Infinity, -Infinity]]);

    var map = new maplibregl.Map({
      container: mapEl,
      style: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
      bounds: bounds,
      fitBoundsOptions: { padding: 60, maxZoom: 18 },
      scrollZoom: false // page scrolls past the map; zoom with the +/- buttons
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    // The grid column can settle after the map starts (stylesheets, fonts), so keep
    // the canvas sized to its box.
    if (window.ResizeObserver) new ResizeObserver(function () { map.resize(); }).observe(mapEl);
    map.on("load", function () {
      if (footprint) {
        map.addSource("footprint", { type: "geojson", data: { type: "Feature", geometry: footprint, properties: {} } });
        map.addLayer({ id: "footprint-fill", type: "fill", source: "footprint",
          paint: { "fill-color": shapeFill, "fill-opacity": shapeOpacity } });
        map.addLayer({ id: "footprint-line", type: "line", source: "footprint",
          paint: { "line-color": shapeLine, "line-width": shapeWidth } });
      } else {
        map.addSource("point", { type: "geojson", data: { type: "Feature", geometry: { type: "Point", coordinates: point }, properties: {} } });
        map.addLayer({ id: "point", type: "circle", source: "point",
          paint: { "circle-radius": 8, "circle-color": shapeFill, "circle-stroke-color": shapeLine, "circle-stroke-width": 2 } });
      }
      OPData.addSatelliteToggle(map, footprint ? "footprint-fill" : "point");
    });
  }

  // Area chart of one measure per year (GHG emissions, site EUI, water use, ENERGY
  // STAR score). Years without a
  // value break the area (and show "No data" at the baseline); a dotted line
  // bridges a gap between years that have values. The chart's section is hidden
  // when no year has a value.
  // opts: { col, sectionId, chartId, unit, digits, reference, color, fill }
  // color/fill (optional): line and area colors, default var(--trend) and var(--trend-fill);
  // fillOpacity (default 0.22); max (optional): fixed top of the y axis (100 for a score).
  // reference (optional): { label, value: function (row) -> number or null }, drawn
  // as a grey dashed line behind the data.
  function niceStep(max) {
    var raw = max / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    var n = raw / mag;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  }

  // U.S. national median site EUI by property type (data/US_National_Median_EUI.csv,
  // ENERGY STAR Portfolio Manager's reference table). A building's "Primary Property
  // Type - Self Selected" matches the table's Further Breakdown when it has one
  // (e.g. "Hospital (General Medical & Surgical)"), else its Primary Function.
  // Types with no median (N/A) or measured in other units (water plants, data
  // centers; they have a note) are left out.
  function medianIndex(table) {
    var out = {};
    table.forEach(function (r) {
      var v = num(r["Site EUI (kBtu/ft2)"]);
      if (v === null || (r.Notes || "").trim()) return;
      var key = ((r["Further Breakdown"] || "").trim() || (r["Primary Function"] || "").trim()).toLowerCase();
      if (key && !(key in out)) out[key] = v;
    });
    return out;
  }

  function renderTrendChart(rows, opts) {
    // Only years that count as reported (OPData.isReported) are plotted.
    // opts.flagErrors: leave out likely-error years (likelyError), labeled as such.
    var data = YEARS.map(function (y) {
      var err = !!opts.flagErrors && likelyError(rows[y]);
      return { year: y, v: isReported(rows[y]) && !err ? num(rows[y][opts.col]) : null,
               err: err ? num(rows[y][opts.col]) : null, note: err ? errorNote(rows[y]) : "" };
    });
    var values = data.filter(function (d) { return d.v !== null; }).map(function (d) { return d.v; });
    var COLOR = opts.color || "var(--trend)", FILL = opts.fill || "var(--trend-fill)";
    var section = document.getElementById(opts.sectionId);
    if (!values.length) { section.hidden = true; return; }
    section.hidden = false;

    var NS = "http://www.w3.org/2000/svg";
    function el(name, attrs, text) {
      var n = document.createElementNS(NS, name);
      Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
      if (text !== undefined) n.textContent = text;
      return n;
    }

    var W = 560, H = 220, m = { top: 22, right: 8, bottom: 26, left: 48 };
    var pw = W - m.left - m.right, ph = H - m.top - m.bottom;
    var ref = opts.reference ? YEARS.map(function (y) { return opts.reference.value(rows[y]); }) : [];
    var maxV = Math.max.apply(null, values.concat(ref.filter(function (v) { return v !== null; })));
    var step = opts.max ? niceStep(opts.max) : maxV > 0 ? niceStep(maxV) : 1;
    var top = opts.max || Math.max(step, Math.ceil(maxV / step) * step);
    var y = function (v) { return m.top + ph - (v / top) * ph; };
    var band = pw / data.length;
    var xAt = function (i) { return m.left + band * i + band / 2; };

    var chart = document.getElementById(opts.chartId);
    chart.innerHTML = "";
    var svg = el("svg", { viewBox: "0 0 " + W + " " + H, "aria-hidden": "true" });
    for (var t = 0; t <= top + 1e-9; t += step) {
      svg.appendChild(el("line", { x1: m.left, x2: W - m.right, y1: y(t), y2: y(t),
        stroke: t === 0 ? "#b5b4ae" : "var(--grid)", "stroke-width": 1 }));
      svg.appendChild(el("text", { x: m.left - 6, y: y(t) + 4, "text-anchor": "end", "font-size": 11,
        fill: "var(--text-muted)" }, fmt(t, step % 1 ? 1 : 0)));
    }

    var tip = document.createElement("div");
    tip.className = "chart-tooltip";
    tip.hidden = true;

    // Reference line (e.g. national median): grey, dashed, behind the data. Joins
    // consecutive years that have a value; a lone year gets a short tick.
    var REF_COLOR = "#a3a29c";
    ref.forEach(function (v, i) {
      if (v === null) return;
      if (i + 1 < ref.length && ref[i + 1] !== null) {
        svg.appendChild(el("line", { x1: xAt(i), y1: y(v), x2: xAt(i + 1), y2: y(ref[i + 1]),
          stroke: REF_COLOR, "stroke-width": 2, "stroke-dasharray": "6 4" }));
      } else if (!(i > 0 && ref[i - 1] !== null)) {
        svg.appendChild(el("line", { x1: xAt(i) - band * 0.3, y1: y(v), x2: xAt(i) + band * 0.3, y2: y(v),
          stroke: REF_COLOR, "stroke-width": 2, "stroke-dasharray": "6 4" }));
      }
    });

    // Area + line for each run of consecutive years with a value.
    var runs = [], run = [];
    data.forEach(function (d, i) {
      if (d.v !== null) run.push(i);
      else if (run.length) { runs.push(run); run = []; }
    });
    if (run.length) runs.push(run);
    // Dotted line across missing years in the middle (e.g. 2023 or 2024),
    // connecting the nearest years on either side that have a value.
    for (var k = 1; k < runs.length; k++) {
      var a = runs[k - 1][runs[k - 1].length - 1], b = runs[k][0];
      svg.appendChild(el("line", { x1: xAt(a), y1: y(data[a].v), x2: xAt(b), y2: y(data[b].v),
        stroke: COLOR, "stroke-width": 2, "stroke-dasharray": "2 5", "stroke-linecap": "round" }));
    }
    runs.forEach(function (r) {
      if (r.length < 2) return;
      var line = r.map(function (i, k) { return (k ? "L" : "M") + xAt(i) + "," + y(data[i].v); }).join("");
      svg.appendChild(el("path", { d: line + "L" + xAt(r[r.length - 1]) + "," + y(0) + "L" + xAt(r[0]) + "," + y(0) + "Z",
        fill: FILL, "fill-opacity": opts.fillOpacity || 0.22, stroke: "none" }));
      svg.appendChild(el("path", { d: line, fill: "none", stroke: COLOR, "stroke-width": 2,
        "stroke-linejoin": "round", "stroke-linecap": "round" }));
    });

    var hover = el("line", { y1: m.top, y2: y(0), stroke: "var(--text-muted)", "stroke-width": 1,
      "stroke-dasharray": "3 3", visibility: "hidden" });
    svg.appendChild(hover);

    data.forEach(function (d, i) {
      var cx = xAt(i);
      var g = el("g", {});
      g.appendChild(el("rect", { x: m.left + band * i, y: m.top, width: band, height: ph, fill: "transparent" }));
      if (d.v !== null) {
        var yv = y(d.v);
        g.appendChild(el("circle", { cx: cx, cy: yv, r: 4.5, fill: COLOR,
          stroke: "var(--surface)", "stroke-width": 2 }));
        g.appendChild(el("text", { x: cx, y: yv - 10, "text-anchor": "middle", "font-size": 11,
          fill: "var(--text-primary)" }, fmt(d.v, d.v < 10 ? 1 : opts.digits)));
      } else {
        g.appendChild(el("text", { x: cx, y: y(0) - 6, "text-anchor": "middle", "font-size": 11,
          fill: "var(--text-muted)" }, d.err !== null ? "Likely error" : "No data"));
      }
      g.appendChild(el("text", { x: cx, y: H - 6, "text-anchor": "middle", "font-size": 12,
        fill: "var(--text-secondary)" }, d.year));
      g.addEventListener("mousemove", function (e) {
        hover.setAttribute("x1", cx); hover.setAttribute("x2", cx);
        hover.setAttribute("visibility", "visible");
        var box = chart.getBoundingClientRect();
        tip.innerHTML = "<strong>" + d.year + "</strong><br>" + (d.v !== null
          ? fmt(d.v, 1) + ' <span class="muted">' + opts.unit + "</span>"
          : d.err !== null ? fmt(d.err, 1) + ' <span class="muted">' + opts.unit + "</span><br>" +
            '<span class="muted">' + d.note + "</span>"
          : '<span class="muted">No value reported</span>') +
          (ref[i] != null ? '<br><span class="muted">' + opts.reference.label + ": " + fmt(ref[i], 1) + "</span>" : "");
        tip.hidden = false;
        tip.style.left = Math.max(0, Math.min(e.clientX - box.left + 12, box.width - tip.offsetWidth)) + "px";
        tip.style.top = (e.clientY - box.top - tip.offsetHeight - 8) + "px";
      });
      g.addEventListener("mouseleave", function () { tip.hidden = true; hover.setAttribute("visibility", "hidden"); });
      svg.appendChild(g);
    });
    // Legend: this building always; the reference line only where it's drawn.
    var legend = document.createElement("p");
    legend.className = "chart-legend";
    legend.innerHTML = '<span class="legend-line legend-line-data" style="border-top-color:' + COLOR + '"></span>This building' +
      (ref.some(function (v) { return v !== null; })
        ? ' <span class="legend-line legend-line-ref"></span>' + opts.reference.label : "");
    chart.appendChild(legend);
    chart.appendChild(svg);
    chart.appendChild(tip);
  }

  // Page title and description metadata (plus the link-preview copies) for this
  // building. The static page already has them from the build; this keeps them in
  // step with the data the page loaded.
  function setMeta(title, description) {
    function set(selector, value) {
      var el = document.querySelector(selector);
      if (el) el.setAttribute("content", value);
    }
    set('meta[name="description"]', description);
    set('meta[property="og:title"]', title);
    set('meta[property="og:description"]', description);
  }

  // ranks: year -> this building's OPData.ghgRanks entry (missing when not ranked).
  function render(rows, parcelsByAddress, footprintsByKey, medians, ranks) {
    var any = rows[YEARS[YEARS.length - 1]] || rows[YEARS[0]];
    var address = latest(rows, COL.address) || latest(rows, COL.address1);
    var name = latest(rows, COL.name);
    var title = name || address || "Building";
    var siteTitle = document.title.split(" | ").slice(1).join(" | ");
    document.title = title + " | " + siteTitle;
    document.getElementById("building-title").textContent = title;
    document.getElementById("building-subtitle").textContent = name ? address : "";

    var reportedYears = YEARS.filter(function (y) { return isReported(rows[y]); });
    var statusEl = document.getElementById("building-status");
    if (any._estimated) {
      statusEl.innerHTML = '<span class="badge missing">Not on the Village’s benchmarking list</span> ' +
        (any._added
          ? "The Cook County Assessor’s records don’t show this building at 10,000 ft² or more " +
            "(they undersize it, or split it across several small parcels). "
          : "This building has no Cook County Assessor size (usually because it’s tax-exempt). ") +
        "From its OpenStreetMap footprint and height it’s an estimated " + fmt(any._est_sf) +
        " ft², over the 10,000 ft² threshold, but it doesn’t appear in any year’s benchmarking export.";
    } else if (any._unlisted) {
      statusEl.innerHTML = '<span class="badge missing">Not on the Village’s benchmarking list</span> ' +
        "The Cook County Assessor puts this building at " + fmt(any._assessor_sf) +
        " ft², over the 10,000 ft² threshold, but it doesn’t appear in any year’s benchmarking export.";
    } else {
      statusEl.innerHTML = '<span class="badge ' + (reportedYears.length ? "reported" : "missing") + '">Reported ' +
        reportedYears.length + " of " + YEARS.length + " years</span>";
      // Emissions ranks for the latest ranked year, in the map popups' X / Y format,
      // shaded with the building's color on the map that year (OPData.ghgColor, by
      // total emissions), so the badge and the map match.
      // The type rank is left out when the building is the only one of its type.
      var rankYear = YEARS.filter(function (y) { return ranks[y]; }).pop();
      var rank = rankYear ? ranks[rankYear] : null;
      var rankGhg = rank ? num(rows[rankYear][COL.ghg]) : null;
      var rankColor = rank ? OPData.ghgColor(rankGhg) : "";
      // White text on magenta; dark text reads better on the rest, dark green included.
      var rankText = rankColor === "#d01c8b" ? "#fff" : "#0b0b0b";
      var rankBadge = function (label, r, of) {
        var desc = rankYear + ": " + fmt(rankGhg) + " t CO2e";
        return ' <span class="badge rank" style="background:' + rankColor + ";color:" + rankText + '" title="' + desc + '">' +
          label + ": " + r + " / " + of + '<span class="visually-hidden"> (' + desc + ")</span></span>";
      };
      if (rank) {
        statusEl.innerHTML += rankBadge("Emissions rank, all buildings", rank.rank, rank.of) +
          (rank.typeOf > 1 ? rankBadge("Emissions rank, " + esc(rank.type), rank.typeRank, rank.typeOf) : "");
      }
    }

    // Parcel shape and PINs: unlisted buildings carry their own; listed ones are
    // matched by address (every address the building has had across years).
    var geometry = any._geometry || null, pins = any._pins ? any._pins.slice() : [];
    var footprint = any._unlisted ? (footprintsByKey[id] || null) : null;
    if (!any._unlisted) {
      var polys = [], seen = {}, fpPolys = [], fpSeen = {};
      YEARS.forEach(function (y) {
        var address = (rows[y][COL.address] || "").trim();
        var fp = footprintsByKey[address];
        if (fp && fp.properties.parcel) fp = null;  // combined parcels, drawn below
        polygonsOf(fp && fp.geometry).forEach(function (poly) {
          var k = JSON.stringify(poly[0][0]) + poly[0].length;
          if (!fpSeen[k]) { fpSeen[k] = true; fpPolys.push(poly); }
        });
        var p = parcelsByAddress[address];
        if (!p) return;
        var key = p.properties.pins.join(" ");
        if (seen[key]) return;
        seen[key] = true;
        p.properties.pins.forEach(function (pin) { if (pins.indexOf(pin) === -1) pins.push(pin); });
        polys = polys.concat(p.geometry.type === "MultiPolygon" ? p.geometry.coordinates : [p.geometry.coordinates]);
      });
      if (polys.length) geometry = { type: "MultiPolygon", coordinates: polys };
      if (fpPolys.length) footprint = { type: "MultiPolygon", coordinates: fpPolys };
    } else if (footprint) {
      footprint = footprint.geometry;
    }
    // Estimated buildings carry their footprint, not a parcel.
    if (any._estimated) { footprint = any._geometry; geometry = null; }
    var lastReported = YEARS.filter(function (y) { return isReported(rows[y]); }).pop();
    renderMap(geometry, footprint, lastReported ? OPData.ghgColor(num(rows[lastReported][COL.ghg])) : null);

    var addresses = [];
    YEARS.forEach(function (y) {
      var a = (rows[y][COL.address] || "").trim();
      if (a && addresses.indexOf(a) === -1) addresses.push(a);
    });
    var details = [
      ["Address", addresses.length ? addresses.join("<br>") : esc(any._addresses || address || "—"), true],
      ["Property type", latest(rows, COL.type) || (any._assessor_desc || "")],
      ["Owner", latest(rows, COL.owner)],
      ["Data administrator", latest(rows, "Property Data Administrator")],
      // The building's one floor area (OPData floorAreas in data.js) and where it's
      // from; the Assessor's too when it's a different figure.
      ["Floor area", any._floor_area ? fmt(any._floor_area) + " ft² " + '<span class="muted">(' +
        { reported: "as reported", assessor: "Cook County Assessor", footprint: "estimated from footprint" }[any._floor_source] +
        ")</span>" : "", true],
      ["Floor area (Cook County Assessor)", any._assessor_sf && any._floor_source !== "assessor" ? fmt(any._assessor_sf) + " ft²" : ""],
      ["Residential units", (function (u) { return u === null ? "" : fmt(u); })(num(latest(rows, "Multifamily Housing - Total Number of Residential Living Units")))],
      ["Parcel PINs", pins.map(formatPin).join(", ")],
      ["Oak Park Feature ID", any._unlisted ? "" : id]
    ];
    setMeta(title + " | " + siteTitle, OPData.buildingSummary(rows, YEARS, ranks).description);
    document.getElementById("building-details").innerHTML = details
      .filter(function (d) { return d[1]; })
      .map(function (d) { return "<dt>" + d[0] + "</dt><dd>" + (d[2] ? d[1] : esc(d[1])) + "</dd>"; })
      .join("");

    renderTrendChart(rows, { col: COL.ghg, sectionId: "ghg-section", chartId: "ghg-chart", unit: "t CO2e", digits: 0, flagErrors: true });
    // National median for the building's property type in each year (its latest
    // type for years without a report).
    var latestType = latest(rows, COL.type);
    var typeOf = function (row) { return (row[COL.type] || "").trim() || latestType || ""; };
    var medianType = YEARS.map(function (y) { return typeOf(rows[y]); })
      .filter(function (t) { return medians[t.toLowerCase()] !== undefined; }).pop();
    renderTrendChart(rows, { col: COL.eui, sectionId: "eui-section", chartId: "eui-chart", unit: "kBtu/ft²", digits: 1,
      reference: medianType && {
        label: "U.S. median, " + medianType,
        value: function (row) { var v = medians[typeOf(row).toLowerCase()]; return v === undefined ? null : v; }
      } });
    // Water use: blue, the report alert's link color (--water in style.css).
    renderTrendChart(rows, { col: COL.water, sectionId: "water-section", chartId: "water-chart", unit: "kgal", digits: 0,
      color: "var(--water)", fill: "var(--water)" });
    // ENERGY STAR score (1–100): the light green from the emissions scale (--score),
    // with a darker line so it shows against the page.
    renderTrendChart(rows, { col: COL.score, sectionId: "score-section", chartId: "score-chart", unit: "out of 100", digits: 0,
      max: 100, color: "var(--score-line)", fill: "var(--score)", fillOpacity: 0.6 });
    document.getElementById("trend-charts").hidden = ["ghg-section", "eui-section", "water-section", "score-section"]
      .every(function (id) { return document.getElementById(id).hidden; });

    // Potential data issues (OPData.dataIssues): a yellow badge by the title that
    // jumps to the warning listing them at the bottom of the page.
    var issues = OPData.dataIssues(rows, YEARS);
    if (issues.length) {
      statusEl.insertAdjacentHTML("beforeend",
        ' <a class="badge data-issues-badge" href="#data-issues">Potential data issues</a>');
    }
    document.getElementById("data-issues").hidden = !issues.length;
    document.getElementById("data-issues-list").innerHTML = issues.map(function (t) { return "<li>" + esc(t) + "</li>"; }).join("");

    // Yearly table: one column per year, one row per field.
    var table = document.getElementById("years-table");
    table.querySelector("thead").innerHTML = "<tr><th></th>" +
      YEARS.map(function (y) { return '<th class="num">' + y + "</th>"; }).join("") + "</tr>";
    // Reported or not, as the listing pages show it (green box = yes, pink = partial,
    // empty = no), plus the word.
    var statusRow = "<tr><th>Reported</th>" + YEARS.map(function (y) {
      var s = status(rows[y]);
      var word = s.cls === "reported" ? "Yes" : s.cls === "partial" ? "Partial" : "No";
      return '<td class="num reported-cell"><span class="year-dot' +
        (s.cls === "reported" ? "" : s.cls === "partial" ? " partial" : " off") + '" aria-hidden="true"></span>' + word + "</td>";
    }).join("") + "</tr>";
    var fieldRows = FIELDS.filter(function (f) {
      return YEARS.some(function (y) { var v = (rows[y][f[1]] || "").trim(); return v && v !== "."; });
    }).map(function (f) {
      return "<tr><th>" + f[0] + "</th>" + YEARS.map(function (y) {
        var v = (rows[y][f[1]] || "").trim();
        if (!v || v === ".") return '<td class="num empty">—</td>';
        if (f[2] === null) return '<td class="text">' + esc(v) + "</td>";
        var n = num(v);
        // Total emissions in a likely-error year: the value, tagged.
        if (f[1] === COL.ghg && likelyError(rows[y])) {
          return '<td class="num flagged" title="' + esc(errorNote(rows[y])) + '">' + fmt(n, f[2]) +
            '<br><span class="badge likely-error">Likely error</span></td>';
        }
        return '<td class="num">' + (n === null ? esc(v) : fmt(n, f[2])) + "</td>";
      }).join("") + "</tr>";
    }).join("");

    table.querySelector("tbody").innerHTML = statusRow + fieldRows;

    document.getElementById("years-note").textContent = any._unlisted
      ? "This building has no benchmarking data: it isn’t on the Village’s list in any year."
      : "A year counts as reported when the report has emissions above zero and at least one " +
        "other figure (energy use, water use or an ENERGY STAR score)." +
        (YEARS.some(function (y) { return status(rows[y]).cls === "partial"; })
          ? " “Partial” means something was filed that doesn’t meet that, like electricity or water " +
            "use without emissions." : "") +
        (function (y) {
          return y ? " The emissions ranks at the top are for " + y + ", the most recent year the building " +
            "reported: 1 is the highest emissions among buildings that reported that year, leaving out reports over " +
            OPData.FLAG_KG_PER_SF + " kg CO2e per ft², which are likely errors. They're shaded with the building's " +
            "color on the map, by total emissions." : "";
        })(YEARS.filter(function (y) { return ranks[y]; }).pop()) +
        (function (errYears) {
          return errYears.length ? " The " + errYears.join(" and ") + " emissions " +
            (errYears.length > 1 ? "values are" : "value is") + " marked as a likely error: more than " +
            OPData.FLAG_KG_PER_SF + " kg CO2e per square foot, far above any other building, so " +
            (errYears.length > 1 ? "they're" : "it's") + " left out of the chart and the rankings." : "";
        })(YEARS.filter(function (y) { return likelyError(rows[y]); })) +
        Object.keys(window.SITE.partial_years || {}).map(function (y) {
          return " " + y + " reports are still coming in (deadline " + window.SITE.partial_years[y] +
            "), so No for " + y + " may change.";
        }).join("") +
        " Charts show reported years only.";
  }

  var parcels = fetch(baseurl + "/data/parcels.geojson")
    .then(function (r) { return r.ok ? r.json() : { features: [] }; })
    .catch(function () { return { features: [] }; });

  var footprints = fetch(baseurl + "/data/footprints.geojson")
    .then(function (r) { return r.ok ? r.json() : { features: [] }; })
    .catch(function () { return { features: [] }; });

  var medianTable = OPData.parseCSV(baseurl + "/data/US_National_Median_EUI.csv");

  Promise.all([OPData.loadYears(baseurl, YEARS), parcels, footprints, medianTable]).then(function (res) {
    var byYear = res[0], rows = {};
    YEARS.forEach(function (y) {
      rows[y] = byYear[y].filter(function (r) { return r[COL.id] === id; })[0];
    });
    if (!id || YEARS.some(function (y) { return !rows[y]; })) return notFound();
    var parcelsByAddress = {};
    res[1].features.forEach(function (f) { parcelsByAddress[f.properties.address] = f; });
    var footprintsByKey = {};
    res[2].features.forEach(function (f) { footprintsByKey[f.properties.key] = f; });
    var ranks = {};
    YEARS.forEach(function (y) { ranks[y] = OPData.ghgRanks(byYear[y])[id]; });
    render(rows, parcelsByAddress, footprintsByKey, medianIndex(res[3]), ranks);
  });
})();
