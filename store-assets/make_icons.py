"""Draws the Deffy icons: a bold "D" with a mouse cursor, on a
yellow rounded square.

Run from the extension folder (Windows, for the Segoe UI Black font):
    python store-assets/make_icons.py
Writes icons/icon-16.png, icon-32.png, icon-48.png and icon-128.png.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

YELLOW = (0xF4, 0xC1, 0x35, 255)
DARK = (0x0E, 0x15, 0x25, 255)
WHITE = (0xFF, 0xFF, 0xFF, 255)
FONT = 'C:/Windows/Fonts/seguibl.ttf'  # Segoe UI Black
SCALE = 8  # draw large, then shrink, for smooth edges

# Arrow pointer, tip at (0, 0), about 1 unit tall.
CURSOR = [(0, 0), (0, 0.80), (0.19, 0.62), (0.33, 0.92), (0.46, 0.86),
          (0.32, 0.56), (0.57, 0.56)]


def icon(size):
    big = size * SCALE
    img = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    # Chrome's guideline for the 128 px icon: artwork in the central 96 px.
    # Small sizes use more of the square so the shape stays readable.
    pad = {128: 16, 48: 3, 32: 2, 16: 0}[size] * SCALE
    box = big - 2 * pad
    draw.rounded_rectangle((pad, pad, big - pad, big - pad), radius=box * 0.22, fill=YELLOW)

    # The "D", a little left of centre to leave room for the cursor.
    font = ImageFont.truetype(FONT, int(box * 0.76))
    left, top, right, bottom = draw.textbbox((0, 0), 'D', font=font)
    w, h = right - left, bottom - top
    x = pad + box * 0.41 - w / 2 - left
    y = pad + box * 0.43 - h / 2 - top
    draw.text((x, y), 'D', font=font, fill=DARK)

    # Cursor, its tip on the D's lower right, pointing up-left. A yellow gap
    # around it keeps its outline from merging into the letter.
    c = box * 0.40  # cursor height
    tx, ty = pad + box * 0.60, pad + box * 0.55
    points = [(tx + px * c, ty + py * c) for px, py in CURSOR]
    shape = Image.new('L', img.size, 0)
    ImageDraw.Draw(shape).polygon(points, fill=255)
    outline = grow(shape, box * 0.035)
    gap = grow(outline, box * 0.045)
    img.paste(YELLOW, mask=gap)
    img.paste(DARK, mask=outline)
    img.paste(WHITE, mask=shape)
    return img.resize((size, size), Image.LANCZOS)


def grow(mask, amount):
    """Widen a shape outward by about `amount` pixels on every side."""
    steps = max(1, round(amount / 4))
    for _ in range(steps):
        mask = mask.filter(ImageFilter.MaxFilter(9))  # +4 px per pass
    return mask


out = Path('icons')
out.mkdir(exist_ok=True)
for size in (16, 32, 48, 128):
    icon(size).save(out / f'icon-{size}.png')
    print(f'icons/icon-{size}.png')


# Small promo tile for the Chrome Web Store (440×280): icon, name and tagline.
def promo_tile():
    w, h = 440 * 2, 280 * 2
    tile = Image.new('RGB', (w, h), (0xF9, 0xE7, 0xD1))
    mark = icon(128).resize((220, 220), Image.LANCZOS)
    tile.paste(mark, (40, (h - 220) // 2), mark)
    draw = ImageDraw.Draw(tile)
    name_font = ImageFont.truetype(FONT, 104)
    tag_font = ImageFont.truetype('C:/Windows/Fonts/segoeui.ttf', 34)
    draw.text((280, 150), 'Deffy', font=name_font, fill=DARK)
    for i, line in enumerate(['Understand any research', 'paper as you read it']):
        draw.text((284, 300 + i * 46), line, font=tag_font, fill=(0x26, 0x33, 0x4F))
    tile.resize((440, 280), Image.LANCZOS).save('store-assets/promo-tile-440x280.png')
    print('store-assets/promo-tile-440x280.png')


promo_tile()
