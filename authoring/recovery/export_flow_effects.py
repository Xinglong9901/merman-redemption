"""Build the six-color Sparkle/Nova atlas and emitter data used by FountainEffects.ts."""
import argparse
import json
from pathlib import Path

from PIL import Image

from export_scene_assets import Archive


COLORS = ("Red", "Yellow", "Modular", "Blue", "Purple", "Green")


def particles(archive, obj):
    parts = [archive.resolve(obj.assets_file, c["component"]) for c in obj.read_typetree()["m_Component"]]
    transform = next(c for c in parts if c.type.name == "Transform").read_typetree()
    components = {c.type.name: c for c in parts}
    if "ParticleSystem" in components and "ParticleSystemRenderer" in components:
        renderer = components["ParticleSystemRenderer"].read_typetree()
        material = archive.resolve(obj.assets_file, renderer["m_Materials"][0])
        props = material.read_typetree()["m_SavedProperties"]
        texture = archive.resolve(material.assets_file, dict(props["m_TexEnvs"])["_MainTex"]["m_Texture"])
        yield components["ParticleSystem"].read_typetree(), dict(props["m_Colors"])["_TintColor"], texture
    for child in transform["m_Children"]:
        tr = archive.resolve(obj.assets_file, child)
        yield from particles(archive, archive.resolve(tr.assets_file, tr.read_typetree()["m_GameObject"]))


def emitter(system, tint):
    def interval(curve):
        scalar = curve["scalar"]
        return [curve["minScalar"] if curve["minMaxState"] == 3 else scalar, scalar]

    initial, emission = system["InitialModule"], system["EmissionModule"]
    shape = system["ShapeModule"]
    gradient = system["ColorModule"]["gradient"]["maxGradient"]
    color = initial["startColor"]["maxColor"]
    bursts = emission["m_Bursts"]
    return dict(life=interval(initial["startLifetime"]), speed=interval(initial["startSpeed"]),
                size=interval(initial["startSize"]), radius=shape["radius"]["value"] if shape["enabled"] else 0,
                rate=emission["rateOverTime"]["scalar"], burst=int(bursts[0]["countCurve"]["scalar"]) if bursts else 0,
                alpha=[[gradient[f"atime{i}"]/65535, gradient[f"key{i}"]["a"]]
                       for i in range(gradient["m_NumAlphaKeys"])],
                scaleCurve=[[key["time"], key["value"]] for key in system["SizeModule"]["curve"]["maxCurve"]["m_Curve"]],
                color=[[gradient[f"ctime{i}"]/65535, [gradient[f"key{i}"][c] for c in "rgb"]]
                       for i in range(gradient["m_NumColorKeys"])],
                startColor=[color[k]*tint[k] for k in "rgb"] + [color["a"]*tint["a"]*2])


def rounded(value):
    if isinstance(value, float):
        return round(value, 4)
    if isinstance(value, list):
        return [rounded(v) for v in value]
    if isinstance(value, dict):
        return {k: rounded(v) for k, v in value.items()}
    return value


def pack_atlas(textures):
    atlas = Image.new("RGBA", (1024, 512))
    for i, name in enumerate(COLORS):
        for prefix, grid, frames in [("atlas_big_", 8, 8), ("atlas_ring_", 4, 16), ("fire_pixel_", 3, 1)]:
            source = textures[prefix + name.lower()].convert("RGBA")
            width, height = source.width // grid, source.height // grid
            for frame in range(frames):
                if grid == 8:
                    col, row, x, y = frame, 2, i*96, frame*34
                elif grid == 4:
                    col, row = frame%4, frame//4
                    x, y = i*144 + col*34, 290 + row*34
                else:
                    col, row, x, y = 0, 1, i*40, 441
                tile = source.crop((col*width, row*height, (col+1)*width, (row+1)*height))
                atlas.paste(tile.resize((32, 32), Image.Resampling.LANCZOS), (x, y))
    atlas.paste(textures["glow"].convert("RGBA").resize((64, 64), Image.Resampling.LANCZOS), (320, 441))
    return atlas


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    refs = json.loads(Path(__file__).with_name("flow-prefabs.json").read_text(encoding="utf-8"))
    archive = Archive(args.source, asset_files={row["asset"] for row in refs})
    by_name = {row["name"]: row for row in refs}
    textures, emitters = {}, {}
    for i, color in enumerate(COLORS, start=1):
        entries = []
        for prefix in ("Sparkle", "Nova"):
            ref = by_name[prefix + color]
            prefab = archive.files[ref["asset"]].objects[ref["pathId"]]
            if prefab.peek_name() != ref["name"]:
                raise ValueError(f"Unexpected prefab at {ref['asset']}:{ref['pathId']}")
            for system, tint, texture in particles(archive, prefab):
                name = texture.peek_name()
                if name not in textures:
                    textures[name] = texture.read().image
                entries.append(emitter(system, tint))
        emitters[str(i)] = entries
    args.output.mkdir(parents=True, exist_ok=True)
    pack_atlas(textures).save(args.output / "particles.png", optimize=True)
    (args.output / "emitters.json").write_text(json.dumps(rounded(emitters), separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main()
