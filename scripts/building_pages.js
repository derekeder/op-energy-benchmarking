// Write _data/buildings.json: one entry per building on the site, with the slug,
// title and description of its static page (/building/<slug>/, made by
// _plugins/building_pages.rb).
//
// The building list comes from the site's own data loading (assets/js/data.js,
// OPData.loadYears), run here in Node against the files in data/, so the pages match
// what the map shows: every covered building, with the address fixes, merged IDs,
// names and coverage rules applied. Titles and descriptions come from
// OPData.buildingSummary, which the building page also uses in the browser.
//
// No npm packages needed: it uses the vendored Papa Parse.
// Run after changing anything in data/ (the Pages workflow also runs it before
// building): node scripts/building_pages.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "_data", "buildings.json");

// Years from _config.yml's benchmarking_years: [2022, 2023, ...].
const config = fs.readFileSync(path.join(ROOT, "_config.yml"), "utf8");
const YEARS = config.match(/^benchmarking_years:\s*\[([^\]]*)\]/m)[1].split(",").map((y) => y.trim());

// The browser globals data.js uses, backed by local files. URLs are "/data/<file>"
// (baseurl "").
function localPath(url) {
  return path.join(ROOT, decodeURIComponent(url.split("?")[0]));
}
const Papa = require(path.join(ROOT, "assets/vendor/papaparse-5.4.1/papaparse.min.js"));
const parse = Papa.parse.bind(Papa);
globalThis.window = globalThis;
globalThis.SITE = { baseurl: "", years: YEARS };
globalThis.Papa = Object.assign({}, Papa, {
  parse(input, opts) {
    if (opts && opts.download) {
      const file = localPath(input);
      if (!fs.existsSync(file)) return opts.error && opts.error(new Error("missing " + file));
      const rest = Object.assign({}, opts, { download: false });
      return parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""), rest);
    }
    return parse(input, opts);
  },
});
globalThis.fetch = (url) => {
  const file = localPath(url);
  const ok = fs.existsSync(file);
  const text = ok ? fs.readFileSync(file, "utf8") : "";
  return Promise.resolve({ ok, json: () => Promise.resolve(JSON.parse(text)), text: () => Promise.resolve(text) });
};
vm.runInThisContext(fs.readFileSync(path.join(ROOT, "assets/js/data.js"), "utf8"), { filename: "data.js" });
const OPData = globalThis.OPData;
const COL = OPData.COL;

OPData.loadYears("", YEARS).then((byYear) => {
  const ranks = {};
  YEARS.forEach((y) => { ranks[y] = OPData.ghgRanks(byYear[y]); });
  const rowsById = {};
  YEARS.forEach((y) => {
    byYear[y].forEach((r) => {
      (rowsById[r[COL.id]] = rowsById[r[COL.id]] || {})[y] = r;
    });
  });
  // The building page needs a row in every year (data.js gives each covered
  // building one).
  const buildings = Object.keys(rowsById)
    .filter((id) => YEARS.every((y) => rowsById[id][y]))
    .sort()
    .map((id) => {
      const byYearRanks = {};
      YEARS.forEach((y) => { if (ranks[y][id]) byYearRanks[y] = ranks[y][id]; });
      const s = OPData.buildingSummary(rowsById[id], YEARS, byYearRanks);
      return { id, slug: OPData.buildingSlug(id), title: s.title, description: s.description };
    });
  const slugs = new Set(buildings.map((b) => b.slug));
  if (slugs.size !== buildings.length) throw new Error("two buildings share a slug");
  fs.writeFileSync(OUT, JSON.stringify(buildings, null, 1) + "\n");
  console.log(`wrote ${path.relative(ROOT, OUT)}: ${buildings.length} buildings`);
}).catch((e) => {
  console.error(e);
  process.exit(1);
});
