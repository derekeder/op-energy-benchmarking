// Never reported page: covered buildings with no report in any year, largest first.
// Includes buildings on the Village's list that never filed and buildings the
// Village didn't list (Assessor-sized or footprint-estimated, see data.js).
// State lives in the URL: ?type=Office&all=1.
(function () {
  var baseurl = window.SITE.baseurl || "";
  var YEARS = window.SITE.years.map(String);

  var COL = OPData.COL;
  var num = OPData.num;
  var TOP = 25;

  var body = document.getElementById("never-body");
  var showAllBtn = document.getElementById("show-all");

  var params = new URLSearchParams(window.location.search);
  var expanded = params.get("all") === "1";
  var typeSelect = document.getElementById("type-select");
  typeSelect.dataset.initial = params.get("type") || "";
  var search = document.getElementById("table-search");
  search.value = params.get("q") || "";
  var buildings = [];

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function fmt(n) {
    return n === null || n === undefined ? "&mdash;" : n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  }

  // One entry per building that never reported: { id, row, listedYears, sf }.
  function collect(byYear) {
    var rowsById = {};
    YEARS.forEach(function (y) {
      (byYear[y] || []).forEach(function (r) {
        (rowsById[r[COL.id]] = rowsById[r[COL.id]] || {})[y] = r;
      });
    });
    return Object.keys(rowsById).map(function (id) {
      var rows = rowsById[id];
      var all = YEARS.map(function (y) { return rows[y]; }).filter(Boolean);
      if (all.some(OPData.isReported)) return null;
      var listedYears = YEARS.filter(function (y) { return rows[y] && rows[y]._listed; });
      // Identity: each field's latest non-blank value across listed years, and the
      // address listed most often (one year's typo, like "3 ERIES ST", doesn't win).
      var src = listedYears.length ? listedYears.map(function (y) { return rows[y]; }) : all;
      var row = Object.assign({}, src[src.length - 1]);
      [COL.name, COL.owner, COL.type, COL.address1].forEach(function (c) {
        src.forEach(function (r) { if ((r[c] || "").trim()) row[c] = r[c]; });
      });
      var counts = {};
      src.forEach(function (r) { var a = (r[COL.address] || "").trim(); if (a) counts[a] = (counts[a] || 0) + 1; });
      var common = Object.keys(counts).sort(function (x, y) { return counts[y] - counts[x]; })[0];
      if (common) row[COL.address] = common;
      var any = all[0];
      var selfSf = null;
      all.forEach(function (r) { var v = num(r[COL.gfa]); if (v !== null) selfSf = v; });
      var sf = any._assessor_sf || any._est_sf || selfSf;
      return { id: id, row: row, rows: rows, unlisted: !!any._unlisted, listedYears: listedYears, sf: sf || null };
    }).filter(Boolean).sort(function (a, b) { return (b.sf || 0) - (a.sf || 0); });
  }

  // A box per year, as on the emissions pages: none reported, so each is empty or,
  // where something was filed, pink (partial).
  function yearsHTML(b) {
    var partial = YEARS.filter(function (y) { return OPData.isPartial(b.rows[y]); });
    return '<span class="year-dots" aria-hidden="true">' +
      YEARS.map(function (y) { return OPData.yearDot(b.rows[y] || {}, y); }).join("") + "</span>" +
      '<span class="year-count" aria-hidden="true">0/' + YEARS.length + "</span>" +
      '<span class="visually-hidden">Reported 0 of ' + YEARS.length + " years" +
      (partial.length ? "; partial reports in " + partial.join(", ") : "") + "</span>";
  }

  function label(b) {
    var r = b.row;
    var name = (r[COL.name] || "").trim();
    var address = (r[COL.address] || r[COL.address1] || "").trim();
    return '<a href="' + OPData.buildingUrl(baseurl, b.id) + '"><strong>' + esc(name || address || "Unknown address") + "</strong></a>" +
      (name && address ? '<br><span class="muted">' + esc(address) + "</span>" : "");
  }

  function render() {
    OPData.fillTypeSelect(typeSelect, buildings.map(function (b) { return b.row; }));
    var list = buildings.filter(function (b) { return OPData.matchesType(b.row, typeSelect.value); });
    // Rank by size within the type first, so a search keeps each building's rank.
    list.forEach(function (b, i) { b.rank = i + 1; });
    var matched = list.filter(function (b) { return OPData.matchesSearch(b.row, search.value); });
    var shown = expanded ? matched : matched.slice(0, TOP);
    body.innerHTML = shown.map(function (b) {
      return "<tr>" +
        '<td class="num rank">' + b.rank + "</td>" +
        "<td>" + label(b) + "</td>" +
        '<td class="type-col d-none d-md-table-cell">' + esc(OPData.typeLabel(b.row)) + "</td>" +
        '<td class="d-none d-lg-table-cell owner">' + esc((b.row[COL.owner] || "").trim()) + "</td>" +
        '<td class="years-col">' + yearsHTML(b) + "</td>" +
        '<td class="num">' + fmt(b.sf) + "</td></tr>";
    }).join("") || '<tr><td colspan="6" class="text-body-secondary">No buildings match.</td></tr>';
    showAllBtn.hidden = matched.length <= TOP;
    showAllBtn.textContent = expanded ? "Show the first " + TOP + " only" : "Show all " + matched.length + " buildings";
  }

  function syncURL() {
    var q = new URLSearchParams(window.location.search);
    q.delete("show");
    if (typeSelect.value) q.set("type", typeSelect.value); else q.delete("type");
    if (search.value.trim()) q.set("q", search.value.trim()); else q.delete("q");
    if (expanded) q.set("all", "1"); else q.delete("all");
    var s = q.toString();
    history.replaceState(null, "", s ? "?" + s : location.pathname);
  }

  typeSelect.addEventListener("change", function () { render(); syncURL(); });
  search.addEventListener("input", function () { if (buildings.length) { render(); syncURL(); } });
  showAllBtn.addEventListener("click", function () { expanded = !expanded; render(); syncURL(); });

  // Hidden buildings (duplicates, parts of a campus) are already left out by loadYears.
  OPData.loadYears(baseurl, YEARS).then(function (byYear) {
    buildings = collect(byYear);
    document.getElementById("nr-count").textContent = " (" + buildings.length + " buildings)";
    render();
  });
})();
