"""Encode the checked-in artwork for the browser. Requires Pillow 12.3.0."""
from pathlib import Path

from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
SOURCES = ROOT / "authoring" / "images"
PUBLIC = ROOT / "public" / "assets"


def main():
    for source in sorted(SOURCES.rglob("*.png")):
        target = PUBLIC / source.relative_to(SOURCES).with_suffix(".webp")
        target.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(source) as image:
            if source.name == "next.png":
                # The button occupies 1/12.8 of the comic width; keep the transparent padding.
                image = image.resize((512, 512), Image.Resampling.LANCZOS)
            lossless = source.parent.name == "interface" and source.stem in {"replay", "select", "set"}
            image.save(target, "WEBP", quality=94, method=4, lossless=lossless)
        print(f"{target.relative_to(PUBLIC)}: {source.stat().st_size:,} -> {target.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
