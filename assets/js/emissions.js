// Emissions ranking pages (highest-emissions.html, lowest-emissions.html; markup in
// _includes/emissions-ranking.html): covered buildings that reported in a year,
// ranked by total GHG emissions or by site EUI (weather normalized, kBtu/ft², as on
// the building pages), with the years
// each building reported and an inline bar per row. The page's data-order is
// "desc" (highest first) or "asc" (lowest first).
//
// Reports that look wrong are listed separately instead of ranked, the same on
// both pages: zero emissions (those reports have no energy use filled in) and
// implausible intensities (FLAG_KG_PER_SF; in 2024 one building reported 45,776
// t CO2e on 24,545 ft², more than every other reporting building combined).
// State lives in the URL: ?year=2024&metric=eui&all=1 (the old metric=intensity,
// emissions per ft², now means EUI).
(function () {
  var baseurl = window.SITE.baseurl || "";
  var YEARS = window.SITE.years.map(String);
  var COL = OPData.COL;
  var num = OPData.num;
  var TOP = 25;
  var FLAG_KG_PER_SF = OPData.FLAG_KG_PER_SF;

  var root = document.querySelector(".emissions-ranking");
  var ASC = root.dataset.order === "asc";
  var DEFAULT_METRIC = root.dataset.defaultMetric === "eui" ? "eui" : "total";

  var yearPicker = OPData.yearPicker("year-select");
  var metricButtons = Array.prototype.slice.call(document.querySelectorAll("#metric-select button"));
  var body = document.getElementById("emissions-body");
  var showAll = document.getElementById("show-all");

  var params = new URLSearchParams(window.location.search);
  var metric = { total: "total", eui: "eui", intensity: "eui" }[params.get("metric")] || DEFAULT_METRIC;
  var expanded = params.get("all") === "1";
  var typeSelect = document.getElementById("type-select");
  typeSelect.dataset.initial = params.get("type") || "";
  var search = document.getElementById("table-search");
  search.value = params.get("q") || "";
  if (YEARS.indexOf(params.get("year")) !== -1) yearPicker.value = params.get("year");
  var byYear = null;
  var reportedYears = {}; // Feature ID -> [years it reported]

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function fmt(n, digits) {
    if (n === null || n === undefined) return "&mdash;";
    return n.toLocaleString("en-US", { minimumFractionDigits: digits || 0, maximumFractionDigits: digits || 0 });
  }

  // Reporting buildings for a year: { row, ghg, gfa, eui (site EUI, weather
  // normalized, kBtu/ft²), intensity (kg CO2e/ft², only to flag likely errors) }.
  function entries(year) {
    return (byYear[year] || []).filter(OPData.isReported).map(function (r) {
      var ghg = num(r[COL.ghg]), gfa = num(r[COL.gfa]);
      return { row: r, ghg: ghg, gfa: gfa, eui: num(r[COL.eui]), intensity: gfa ? (1000 * ghg) / gfa : null };
    }).filter(function (e) { return e.ghg !== null; });
  }

  // Why a report isn't ranked, or "" if it's fine.
  function problem(e) {
    if (e.ghg <= 0) return "reported zero emissions";
    if (e.intensity !== null && e.intensity > FLAG_KG_PER_SF) return fmt(e.intensity) + " kg CO2e per ft²";
    return "";
  }

  function label(r) {
    var name = (r[COL.name] || "").trim();
    var address = (r[COL.address] || r[COL.address1] || "").trim();
    var href = OPData.buildingUrl(baseurl, r[COL.id]);
    return '<a href="' + href + '"><strong>' + esc(name || address || "Unknown address") + "</strong></a>" +
      (name && address ? '<br><span class="muted">' + esc(address) + "</span>" : "");
  }

  // One square per reporting year: green when the building reported, pink for a
  // partial report (OPData.yearDot).
  function yearsHTML(id) {
    var years = reportedYears[id] || [];
    var dots = YEARS.map(function (y) {
      var row = (byYear[y] || []).filter(function (r) { return r[COL.id] === id; })[0];
      return OPData.yearDot(row || {}, y);
    }).join("");
    return '<span class="year-dots" aria-hidden="true">' + dots + "</span>" +
      '<span class="year-count" aria-hidden="true">' + years.length + "/" + YEARS.length + "</span>" +
      '<span class="visually-hidden">Reported ' + years.length + " of " + YEARS.length + " years" +
      (years.length ? ": " + years.join(", ") : "") + "</span>";
  }

  // Bar scale for a measure across every year's ranked (not left-out) reports: the
  // largest value for total emissions; the 95th percentile for site EUI, whose few
  // extreme reports (over 1,000 kBtu/ft², against a median near 80) would otherwise
  // shrink every other bar. Values above it get a full bar.
  var maxCache = {};
  function maxOf(key) {
    if (!(key in maxCache)) {
      var values = [];
      YEARS.forEach(function (y) {
        entries(y).forEach(function (e) { if (!problem(e) && e[key] !== null) values.push(e[key]); });
      });
      values.sort(function (a, b) { return a - b; });
      maxCache[key] = (key === "eui" ? values[Math.floor(0.95 * (values.length - 1))] : values[values.length - 1]) || 1;
    }
    return maxCache[key];
  }

  function render() {
    var year = yearPicker.value;
    // Type options count this year's reporting buildings; the choice filters everything below.
    OPData.fillTypeSelect(typeSelect, entries(year).map(function (e) { return e.row; }));
    var all = entries(year).filter(function (e) { return OPData.matchesType(e.row, typeSelect.value); });
    var flagged = all.filter(problem);
    var ok = all.filter(function (e) { return !problem(e); });
    var key = metric === "total" ? "ghg" : "eui";
    var ranked = ok.filter(function (e) { return e[key] !== null; })
      .sort(function (a, b) { return ASC ? a[key] - b[key] : b[key] - a[key]; });
    // Rank within the year (and type) first, so a search keeps each building's rank.
    ranked.forEach(function (e, i) { e.rank = i + 1; });
    var matched = ranked.filter(function (e) { return OPData.matchesSearch(e.row, search.value); });
    var shown = expanded ? matched : matched.slice(0, TOP);
    // Both measures get a bar, each on one fixed scale: its largest ranked value in
    // any year, so bar lengths compare across years, pages and the "show all" list.
    function bar(v, k) {
      if (v === null) return '<td class="bar-col">&mdash;</td>';
      var color = k === "ghg" ? OPData.ghgColor(v) : "var(--trend)";
      return '<td class="bar-col"><div class="bar-cell"><span class="bar-value">' + fmt(v, 1) + "</span>" +
        '<span class="bar-track"><span class="bar" style="width:' + Math.min(100, Math.max(1, (100 * v) / maxOf(k))).toFixed(1) +
        "%;background:" + color + '"></span></span></div></td>';
    }

    // Columns: floor area, site EUI, then total GHG furthest right.
    body.innerHTML = shown.map(function (e, i) {
      return "<tr>" +
        '<td class="num rank">' + e.rank + "</td>" +
        "<td>" + label(e.row) + "</td>" +
        '<td class="type-col d-none d-md-table-cell">' + esc(OPData.typeLabel(e.row)) + "</td>" +
        '<td class="years-col">' + yearsHTML(e.row[COL.id]) + "</td>" +
        '<td class="num d-none d-lg-table-cell">' + fmt(e.gfa) + "</td>" +
        bar(e.eui, "eui") + bar(e.ghg, "ghg") +
        "</tr>";
    }).join("") || '<tr><td colspan="7" class="text-body-secondary">No buildings match.</td></tr>';

    // Ranking by EUI leaves out reports without one; say how many.
    var noEui = metric === "eui" ? ok.length - ranked.length : 0;
    document.getElementById("no-eui-note").hidden = !noEui;
    document.getElementById("no-eui-note").textContent = noEui
      ? noEui + (noEui === 1 ? " building that reported has" : " buildings that reported have") +
        " no site EUI this year and " + (noEui === 1 ? "isn't" : "aren't") + " ranked by it."
      : "";
    showAll.hidden = matched.length <= TOP;
    showAll.textContent = expanded ? "Show the first " + TOP + " only" : "Show all " + matched.length + " buildings";

    document.getElementById("flag-threshold").textContent = FLAG_KG_PER_SF;
    document.getElementById("flagged-section").hidden = !flagged.length;
    document.getElementById("flagged-list").innerHTML = flagged.map(function (e) {
      return "<li>" + label(e.row).replace("<br>", " ") + ": " + fmt(e.ghg, 1) + " t CO2e on " +
        fmt(e.gfa) + " ft² (" + problem(e) + ")</li>";
    }).join("");
  }

  function syncURL() {
    var q = new URLSearchParams(window.location.search);
    q.set("year", yearPicker.value);
    if (typeSelect.value) q.set("type", typeSelect.value); else q.delete("type");
    if (search.value.trim()) q.set("q", search.value.trim()); else q.delete("q");
    if (metric !== DEFAULT_METRIC) q.set("metric", metric); else q.delete("metric");
    if (expanded) q.set("all", "1"); else q.delete("all");
    history.replaceState(null, "", "?" + q.toString());
  }

  function setMetric(m) {
    metric = m;
    metricButtons.forEach(function (b) {
      var on = b.dataset.metric === m;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
    });
  }
  setMetric(metric);

  metricButtons.forEach(function (b, i) {
    b.addEventListener("click", function () { setMetric(b.dataset.metric); render(); syncURL(); });
    b.addEventListener("keydown", function (e) {
      var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      var next = metricButtons[(i + step + metricButtons.length) % metricButtons.length];
      setMetric(next.dataset.metric); render(); syncURL(); next.focus();
    });
  });
  yearPicker.addEventListener("change", function () { render(); syncURL(); });
  typeSelect.addEventListener("change", function () { render(); syncURL(); });
  search.addEventListener("input", function () { if (byYear) { render(); syncURL(); } });
  showAll.addEventListener("click", function () { expanded = !expanded; render(); syncURL(); });

  OPData.loadYears(baseurl, YEARS).then(function (data) {
    byYear = data;
    YEARS.forEach(function (y) {
      (byYear[y] || []).forEach(function (r) {
        if (!OPData.isReported(r)) return;
        (reportedYears[r[COL.id]] = reportedYears[r[COL.id]] || []).push(y);
      });
    });
    render();
  });
})();
