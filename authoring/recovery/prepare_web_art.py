"""Assemble recovered scene art in a new directory for comparison with public/assets/campaign."""
import argparse
import json
import shutil
from pathlib import Path


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n",
                    encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stage", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True, help="New comparison directory")
    args = parser.parse_args()
    art, animation = args.stage / "art", args.stage / "animation"
    dest = args.output
    dest.mkdir(parents=True, exist_ok=False)
    fields = ["cameras", "lights", "renderSettings", "postprocessing", "dynamicBindings",
              "skinnedPlacements", "animationRoots", "particleSystems"]
    for n in range(1, 6):
        name = f"level{n}"
        p = load(art / f"{name}.presentation.json")
        if p["errors"]:
            raise ValueError(f"{name} has unresolved export errors; inspect its presentation file")
        save(dest / f"{name}.presentation.json", {k: p[k] for k in fields})
        t = load(animation / f"{name}.runtime.json")
        for root in t["roots"]:
            root["clips"] = root["clipIds"]
        save(dest / f"{name}.timelines.json", t)
        shutil.copyfile(art / f"{name}.meshopt.glb", dest / f"{name}.glb")
    for name in ["markers.glb", "night_gradient.png", "chapter1-5.png", "chapter2-2.png", "chapter3-2.png", "chapter4-2.png"]:
        shutil.copyfile(art / name, dest / name)
    props = load(animation / "skinned-props-manifest.json")["entries"]
    for name in ["merman.glb", *(entry["file"] for entry in props)]:
        shutil.copyfile(animation / name, dest / name)
    cues = load(animation / "cues.json")["cues"]
    save(dest / "cues.json", {"cues": [cue for cue in cues if cue["levelId"] != "level-4"]})
    for name in ["dialog-energy.glb", "dialog-pickup.glb", "dialog-portal.glb"]:
        shutil.copyfile(args.stage / "prompts" / name, dest / name)
    (dest / "environment").mkdir()
    for face in ["px", "nx", "py", "ny", "pz", "nz"]:
        shutil.copyfile(art / "level1-environment" / f"three-{face}.hdr", dest / "environment" / f"{face}.hdr")
    (dest / "flow-effects").mkdir()
    for name in ["particles.png", "emitters.json"]:
        shutil.copyfile(art / "flow-effects" / name, dest / "flow-effects" / name)


if __name__ == "__main__":
    main()
