"""Build the fixed-view layers from actual Three.js renders.

python3 room/scenes/three/fallback.py <render directory> <output root>
Approved character sprite files and their layouts are not changed.
"""
import copy
import json
import sys
from pathlib import Path
from PIL import Image, ImageChops, ImageFilter


def build(source, output):
    source, output = Path(source), Path(output)
    metadata = json.loads((source / "projection.json").read_text())
    poses = json.loads((Path(__file__).parents[2] / "web/live/poses.json").read_text())
    report = {}
    for view, info in metadata.items():
        frame = copy.deepcopy(info["frame"])
        folder = output / ("room/web/island" if view == "angle" else "room/web/views/front/island")
        folder.mkdir(parents=True, exist_ok=True)
        report[view] = {"projectionError": info["error"], "layers": {}}
        for night in (False, True):
            mode = "night" if night else "day"
            base = Image.open(source / f"{view}-{mode}-base.png").convert("RGBA")
            if base.getextrema()[3][0] != 0:
                raise ValueError("Expected a transparent scene background")
            base.save(folder / f"bg-{mode}.webp", quality=94, method=6)
            for key in poses["growth"]:
                rendered = Image.open(source / f"{view}-{mode}-{key}.png").convert("RGBA")
                channels = ImageChops.difference(rendered, base).split()
                difference = channels[0]
                for channel in channels[1:]:
                    difference = ImageChops.lighter(difference, channel)
                mask = difference.point(lambda p: 255 if p > 2 else 0).filter(ImageFilter.MaxFilter(3))
                bounds = mask.getbbox()
                if bounds is None:
                    raise ValueError("A growth layer is empty: " + key)
                layer = rendered.copy()
                layer.putalpha(ImageChops.multiply(layer.getchannel("A"), mask))
                layer = layer.crop(bounds)
                layer.save(folder / f"grow-{key}-{mode}.webp", quality=94, method=6)
                x0, y0, x1, y1 = bounds
                rect = [x0, y0, x1 - x0, y1 - y0]
                frame["grow"][key][mode] = rect
                report[view]["layers"][key + "-" + mode] = rect
        for key in poses["growth"]:
            frame["grow"][key]["tip"] = info["growthTips"][key]
        (folder / "layout.js").write_text(
            "// Fixed Three.js projection; approved character sprite positions are preserved.\n"
            + "export default " + json.dumps(frame, separators=(",", ":")) + ";\n")
    (output / "fallback-report.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report))


if __name__ == "__main__":
    build(*sys.argv[1:3])
