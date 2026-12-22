"""Small desktop-owned inputs, never the generated role layout."""
import json
from pathlib import Path


def host(app, sheet=False):
    tabs, side = ("sheet-tabs", "sheet-side") if sheet else ("tabs", "spaces")
    main = {"id":"root", "type":"row","children":[
        {"id":"sidebar","type":"column","size":{"px":268},"children":[
            {"id":"spaces","type":"block","content":{"mod":side}}]},
        {"id":"work","type":"column","children":[
            {"id":"tabs","type":"block","content":{"mod":tabs}},
            {"id":"main","type":"block","content":{"tab":"active"}}]}]}
    (app/"layouts").mkdir(parents=True,exist_ok=True)
    (app/"layouts/main.json").write_text(json.dumps(main))
    scripts = {tabs:'openOverlay({ mod: "new-menu" });',
               side:'run("space.new"); run("space.new", { machine: m ?? "" });',
               "new-menu":(Path(__file__).parent/"fixtures/new-menu.js").read_text()}
    for name, script in scripts.items():
        folder = app/"mods"/name
        folder.mkdir(parents=True,exist_ok=True)
        (folder/"main.js").write_text(script)
        (folder/"mod.json").write_text('{"place":"none"}')
    return main
