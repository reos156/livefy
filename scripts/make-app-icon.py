"""Generates the 1024x1024 PNG app icon for the TikTok for Developers form.

No image tooling is installed on this machine (no ImageMagick, no librsvg, no PIL), so the
file is written directly: OKLCH tokens from design/system.md converted to sRGB, an "L" mark
composited with analytic anti-aliasing through signed distance functions, and the PNG
encoded with zlib. Run: python3 scripts/make-app-icon.py <output.png>
"""
import math
import struct
import sys
import zlib

SIZE = 1024
# design/system.md: --primary (the brand lime, identical in both themes) and, for the mark's
# glyph, the near-black of --primary-foreground in the dark theme.
LIME = (0.9347, 0.1825, 120.5229)
INK = (0.1913, 0.0, 0.0)


def to_srgb(oklch):
    lightness, chroma, hue = oklch
    h = math.radians(hue)
    a, b = chroma * math.cos(h), chroma * math.sin(h)
    l_ = lightness + 0.3963377774 * a + 0.2158037573 * b
    m_ = lightness - 0.1055613458 * a - 0.0638541728 * b
    s_ = lightness - 0.0894841775 * a - 1.2914855480 * b
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    linear = (
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    )

    def encode(channel):
        c = min(1.0, max(0.0, channel))
        return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055

    return tuple(round(encode(c) * 255) for c in linear)


LIME_RGB = to_srgb(LIME)
INK_RGB = to_srgb(INK)

# The "L" is drawn as two rounded bars whose union is the glyph. The bounding box is centred
# on the canvas, as the brand mark is inside its square.
BAR = 150
VERTICAL = (320, 250, 320 + BAR, 774)
FOOT = (320, 774 - BAR, 704, 774)
RADIUS = 10


def rounded_box_distance(px, py, box):
    x0, y0, x1, y1 = box
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    hw, hh = (x1 - x0) / 2, (y1 - y0) / 2
    qx, qy = abs(px - cx) - hw + RADIUS, abs(py - cy) - hh + RADIUS
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - RADIUS


def coverage(px, py, box):
    return min(1.0, max(0.0, 0.5 - rounded_box_distance(px, py, box)))


def make_rows():
    # Only the glyph's bounding box needs distance work; everything else is solid lime.
    left, top = VERTICAL[0] - 2, VERTICAL[1] - 2
    right, bottom = FOOT[2] + 2, FOOT[3] + 2
    for y in range(SIZE):
        row = bytearray()
        row.append(0)  # PNG filter: none
        if top <= y < bottom:
            for x in range(SIZE):
                if left <= x < right:
                    alpha = max(coverage(x + 0.5, y + 0.5, VERTICAL), coverage(x + 0.5, y + 0.5, FOOT))
                    r = round(LIME_RGB[0] * (1 - alpha) + INK_RGB[0] * alpha)
                    g = round(LIME_RGB[1] * (1 - alpha) + INK_RGB[1] * alpha)
                    b = round(LIME_RGB[2] * (1 - alpha) + INK_RGB[2] * alpha)
                    row += bytes((r, g, b, 255))
                else:
                    row += bytes(LIME_RGB + (255,))
        else:
            row += bytes(LIME_RGB + (255,)) * SIZE
        yield bytes(row)


def chunk(tag, payload):
    return (struct.pack('>I', len(payload)) + tag + payload
            + struct.pack('>I', zlib.crc32(tag + payload) & 0xFFFFFFFF))


def main():
    output = sys.argv[1] if len(sys.argv) > 1 else 'app-icon-1024.png'
    header = struct.pack('>IIBBBBB', SIZE, SIZE, 8, 6, 0, 0, 0)
    data = zlib.compress(b''.join(make_rows()), 9)
    png = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header)
           + chunk(b'IDAT', data) + chunk(b'IEND', b''))
    with open(output, 'wb') as handle:
        handle.write(png)
    print(f'{output}: {len(png)} bytes, {SIZE}x{SIZE}, lime={LIME_RGB} ink={INK_RGB}')


if __name__ == '__main__':
    main()