"""Contact sheets for scripts/ui-audit.mjs: one image per group (category / Pages) and viewport."""
import json, os, sys
from PIL import Image, ImageDraw

out = sys.argv[1]
data = json.load(open(os.path.join(out, "report.json"), encoding="utf8"))
groups = {}
for r in data["results"]:
    groups.setdefault(r["group"], []).append(r)
os.makedirs(os.path.join(out, "sheets"), exist_ok=True)
CELL_W, COLS = 360, 4
for g, rs in groups.items():
    vps = {vn for r in rs for vn in r["viewports"]}
    for vn in sorted(vps):
        tiles = []
        for r in rs:
            vr = r["viewports"].get(vn)
            if not vr or not vr.get("shot"):
                continue
            p = os.path.join(out, vr["shot"])
            if not os.path.exists(p):
                continue
            im = Image.open(p).convert("RGB")
            h = round(im.height * CELL_W / im.width)
            tiles.append((r["label"], len(vr["issues"]), im.resize((CELL_W, h))))
        if not tiles:
            continue
        rows = (len(tiles) + COLS - 1) // COLS
        row_h = [max(t[2].height for t in tiles[i * COLS:(i + 1) * COLS]) + 20 for i in range(rows)]
        sheet = Image.new("RGB", (COLS * (CELL_W + 8) + 8, sum(row_h) + 8 * (rows + 1)), (16, 16, 17))
        d = ImageDraw.Draw(sheet)
        y = 8
        for ri in range(rows):
            for ci, (label, n, im) in enumerate(tiles[ri * COLS:(ri + 1) * COLS]):
                x = 8 + ci * (CELL_W + 8)
                d.text((x, y + 2), f"{label[:44]}  [{n}]", fill=(220, 120, 110) if n else (169, 212, 184))
                sheet.paste(im, (x, y + 18))
            y += row_h[ri] + 8
        name = g.lower().replace(" ", "-") + "-" + vn + ".png"
        sheet.save(os.path.join(out, "sheets", name))
print("sheets:", len(os.listdir(os.path.join(out, "sheets"))))
