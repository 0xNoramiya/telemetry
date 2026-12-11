#!/usr/bin/env python3
"""Draw the app's icon set.

The icon is a square of telemetry strip paper with one ink trace on it: level,
a blip, then a fall. The composition follows a concept image generated with
Higgsfield (mobile/assets/source/icon-concept.png); it is redrawn here so each
of the layers Android wants is exact: a full square, a background and a
transparent foreground for the adaptive icon, a single-colour version for
themed icons, a small status-bar glyph, and the splash mark.

Everything is drawn at four times its size and scaled down.

    pip install pillow
    python3 scripts/make_icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "mobile" / "assets" / "images"
S = 4
N = 1024
# The same paper, grid and ink as mobile/lib/theme.ts.
PAPER = (255, 252, 248, 255)
FINE = (236, 160, 150, 255)
BOLD = (226, 124, 112, 255)
INK = (22, 26, 26, 255)
WHITE = (255, 255, 255, 255)


def grid(squares: int, fine_w: int, bold_w: int) -> Image.Image:
    im = Image.new("RGBA", (N * S, N * S), PAPER)
    d = ImageDraw.Draw(im)
    step = N * S / squares
    for i in range(squares + 1):
        p = round(i * step)
        heavy = i % (squares // 2) == 0
        w = (bold_w if heavy else fine_w) * S
        col = BOLD if heavy else FINE
        d.rectangle([p - w // 2, 0, p + w // 2 - 1, N * S], fill=col)
        d.rectangle([0, p - w // 2, N * S, p + w // 2 - 1], fill=col)
    return im


def trace(points: list[tuple[float, float]], width: int, colour=INK) -> Image.Image:
    im = Image.new("RGBA", (N * S, N * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    scaled = [(x * S, y * S) for x, y in points]
    d.line(scaled, fill=colour, width=width * S, joint="curve")
    r = width * S / 2
    for x, y in scaled:
        d.ellipse([x - r, y - r, x + r, y + r], fill=colour)
    return im


def down(im: Image.Image, size: int = N) -> Image.Image:
    return im.resize((size, size), Image.LANCZOS)


def shape(scale: float = 1.0) -> list[tuple[float, float]]:
    """The trace in a 1024 box. An adaptive icon shows only the middle 61%, so the
    blip and the fall sit there and both ends run out past the mask."""
    base = [(-60, 400), (330, 400), (392, 276), (454, 400), (566, 400), (566, 664), (1084, 664)]
    c = N / 2
    return [(c + (x - c) * scale, c + (y - c) * scale) for x, y in base]


def main() -> None:
    down(grid(8, 5, 10)).convert("RGB").save(OUT / "android-icon-background.png")
    down(trace(shape(), 40)).save(OUT / "android-icon-foreground.png")
    down(trace(shape(), 40, WHITE)).save(OUT / "android-icon-monochrome.png")

    # The plain icon, for launchers without adaptive icons and for the store: the same thing, closer.
    full = Image.alpha_composite(grid(8, 6, 12), trace(shape(1.42), 56))
    down(full).convert("RGB").save(OUT / "icon.png")
    down(full, 48).convert("RGB").save(OUT / "favicon.png")
    down(full, 640).convert("RGB").save(OUT / "splash-icon.png")

    # Status bar: white on nothing, drawn heavy so it survives 24 dp.
    glyph = [(96, 400), (330, 400), (420, 220), (510, 400), (600, 400), (600, 700), (928, 700)]
    down(trace(glyph, 84, WHITE), 432).save(OUT / "notification-icon.png")


if __name__ == "__main__":
    main()
