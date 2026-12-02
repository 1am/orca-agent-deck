"""Builds the Elgato Marketplace images from the plugin art in orca-plugin/images.

Run from the repo root: python3 docs/marketplace/generate.py (needs Pillow, macOS fonts).
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "orca-plugin" / "images"
OUT = ROOT / "docs" / "marketplace"
BG = (14, 14, 16)
FG = (240, 242, 245)
MUTED = (150, 156, 166)
ACCENT = (52, 211, 153)
# One short line each, next to the desk photo.
FEATURES = (
    "Live state for every agent",
    "Press a key to jump to its pane",
    "Your attention where it matters",
)
BOLD = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
REGULAR = "/System/Library/Fonts/Supplemental/Arial.ttf"


def font(path, size):
    return ImageFont.truetype(path, size)


def canvas():
    return Image.new("RGB", (1920, 960), BG)


def centered(draw, y, text, f, fill):
    w = draw.textlength(text, font=f)
    draw.text(((1920 - w) / 2, y), text, font=f, fill=fill)


def keys_row(width):
    row = Image.open(SRC / "cover.png").convert("RGB").crop((30, 350, 1570, 650))
    return row.resize((width, round(row.height * width / row.width)), Image.LANCZOS)


def app_icon():
    icon = Image.open(SRC / "icon.png").convert("RGBA").resize((288, 288), Image.LANCZOS)
    icon.save(OUT / "app-icon-288.png")
    return icon


def gallery_desk():
    img = canvas()
    d = ImageDraw.Draw(img)
    photo = Image.open(SRC / "desk.jpg").convert("RGB")
    photo = photo.resize((round(photo.width * 960 / photo.height), 960), Image.LANCZOS)
    img.paste(photo, (0, 0))
    # The photo is 4:3, so the text column is 1920 - 1280 = 640 px wide.
    x = photo.width + 64
    room = 1920 - x - 48
    d.text((x, 270), "Your agents,", font=font(BOLD, 64), fill=FG)
    d.text((x, 350), "one glance away", font=font(BOLD, 64), fill=FG)
    features = font(REGULAR, 34)
    for i, line in enumerate(FEATURES):
        y = 490 + i * 62
        assert d.textlength(line, font=features) + 40 <= room, f"feature too long: {line}"
        d.ellipse((x + 4, y + 13, x + 16, y + 25), fill=ACCENT)
        d.text((x + 40, y), line, font=features, fill=MUTED)
    img.save(OUT / "gallery-1-desk-1920x960.png")
    # The same picture is the Marketplace thumbnail and the cover of Orca's plugin directory
    # (a JPEG there: a listing image may be at most 1 MiB).
    img.save(OUT / "thumbnail-1920x960.png")
    img.save(SRC / "listing.jpg", quality=86, optimize=True)
    assert (SRC / "listing.jpg").stat().st_size <= 1 << 20, "listing.jpg is over 1 MiB"


def gallery_hero():
    img = canvas()
    d = ImageDraw.Draw(img)
    centered(d, 120, "Every Orca agent, one glance", font(BOLD, 96), FG)
    centered(d, 250, "Working, done, waiting or failed, live on your Stream Deck", font(REGULAR, 46), MUTED)
    row = keys_row(1700)
    img.paste(row, ((1920 - row.width) // 2, 440))
    img.save(OUT / "gallery-2-overview-1920x960.png")


def gallery_deck():
    img = canvas()
    deck = Image.open(SRC / "deck.png").convert("RGB")
    h = 960
    deck = deck.resize((round(deck.width * h / deck.height), h), Image.LANCZOS)
    img.paste(deck, ((1920 - deck.width) // 2, 0))
    img.save(OUT / "gallery-3-deck-1920x960.png")


def gallery_features():
    img = canvas()
    d = ImageDraw.Draw(img)
    centered(d, 120, "Built for working with agents", font(BOLD, 88), FG)
    cols = [
        ("Press a key", "Focus that pane in Orca"),
        ("Hold a key", "Assign the current pane"),
        ("Local or SSH", "Panes on remote hosts too"),
    ]
    for i, (head, sub) in enumerate(cols):
        cx = 320 + i * 640
        for text, f, fill, y in ((head, font(BOLD, 60), FG, 690), (sub, font(REGULAR, 38), MUTED, 780)):
            w = d.textlength(text, font=f)
            d.text((cx - w / 2, y), text, font=f, fill=fill)
    row = keys_row(1500)
    img.paste(row, ((1920 - 1500) // 2, 320))
    img.save(OUT / "gallery-4-actions-1920x960.png")


if __name__ == "__main__":
    app_icon()
    gallery_desk()
    gallery_hero()
    gallery_deck()
    gallery_features()
