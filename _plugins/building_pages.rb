# One static page per building at /building/<slug>/, from _data/buildings.json
# (written by scripts/building_pages.js). Each page has the building's own title and
# description in its metadata, so search results and link previews show the
# building; assets/js/building.js fills in the rest of the page in the browser.
module BuildingPages
  class Generator < Jekyll::Generator
    safe true
    priority :normal

    def generate(site)
      (site.data["buildings"] || []).each do |b|
        page = Jekyll::PageWithoutAFile.new(site, site.source, File.join("building", b["slug"]), "index.html")
        page.data.merge!(
          "layout" => "default",
          "title" => b["title"],
          "description" => b["description"],
          "building_id" => b["id"],
          "maplibre" => true,
          "scripts" => ["/assets/js/data.js", "/assets/js/building.js"]
        )
        page.content = "{% include building-page.html %}"
        site.pages << page
      end
    end
  end
end
