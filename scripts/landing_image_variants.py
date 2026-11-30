#!/usr/bin/env python3
"""Make the smaller copies of the landing page photos that phones and tablets load.

For each photo in public/images/landing wider than a step, writes <name>-640.webp and
<name>-1024.webp (widths in pixels), which the page offers through srcset (see
src/pages/landing/sections/landingImages.ts). The photos sit behind a dark scrim at half
opacity or less, so quality 60 loses nothing visible. Also writes the small logo and the
square avatar thumbnail the page shows at 28 and 56 CSS pixels.

Run from the repository root after adding or replacing a landing photo:
    python3 scripts/landing_image_variants.py

The hero photo's copies (KEEP below) were made by hand at another quality, so ordinary runs leave
them alone. After replacing that photo, regenerate its copies too:
    python3 scripts/landing_image_variants.py --refresh-kept
"""
import argparse
from pathlib import Path

from PIL import Image

PUBLIC = Path('ag-extension-dashboard/src/frontend/public')
LANDING = PUBLIC / 'images' / 'landing'
STEPS = (640, 1024)
QUALITY = 60
# Copies already made by hand at another quality; left as they are unless --refresh-kept is given.
KEEP = {'officer-farmer-hero'}


def is_variant(path: Path) -> bool:
    return any(path.stem.endswith(f'-{step}') for step in STEPS) or path.stem.endswith('-thumb')


def save(image: Image.Image, target: Path) -> None:
    image.save(target, 'WEBP', quality=QUALITY, method=6)
    print(f'{target.relative_to(PUBLIC)}  {image.size[0]}x{image.size[1]}  {target.stat().st_size // 1024} KiB')


def photo_steps(refresh_kept: bool) -> None:
    for path in sorted(LANDING.glob('*.webp')):
        if is_variant(path) or (path.stem in KEEP and not refresh_kept):
            continue
        with Image.open(path) as source:
            image = source.convert('RGB')
        for step in STEPS:
            if image.width <= step:
                continue
            height = round(image.height * step / image.width)
            save(image.resize((step, height), Image.Resampling.LANCZOS), LANDING / f'{path.stem}-{step}.webp')


def avatar_thumb(name: str, size: int) -> None:
    """A square crop from the top centre, as the page shows it (object-top in a square)."""
    with Image.open(LANDING / f'{name}.webp') as source:
        image = source.convert('RGB')
    side = min(image.width, image.height)
    left = (image.width - side) // 2
    square = image.crop((left, 0, left + side, side))
    save(square.resize((size, size), Image.Resampling.LANCZOS), LANDING / f'{name}-thumb.webp')


def small_logo(size: int) -> None:
    with Image.open(PUBLIC / 'logo.png') as source:
        logo = source.convert('RGBA').resize((size, size), Image.Resampling.LANCZOS)
    target = PUBLIC / f'logo-{size}.webp'
    logo.save(target, 'WEBP', quality=90, method=6)
    print(f'{target.relative_to(PUBLIC)}  {size}x{size}  {target.stat().st_size // 1024} KiB')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Make the phone and tablet copies of the landing photos.')
    parser.add_argument('--refresh-kept', action='store_true',
                        help=f"also regenerate the hand-made copies of {', '.join(sorted(KEEP))} (after replacing that photo)")
    photo_steps(parser.parse_args().refresh_kept)
    avatar_thumb('farmer-in-field-phone', 160)
    small_logo(64)
