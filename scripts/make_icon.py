"""Draw the app icon (a green square with a white circle) as PNG files, using only the
standard library. A PNG is: a signature, then chunks (IHDR = size, IDAT = pixels, IEND).
Run once:  py scripts/make_icon.py
"""

import os
import struct
import zlib

OUT = os.path.join(os.path.dirname(__file__), "..", "people_memory", "static")
BG = (47, 111, 94)      # the app's green
FG = (255, 255, 255)


def chunk(kind, data):
    body = kind + data
    return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)


def make_png(size):
    rows = []
    c, r = size / 2, size * 0.28
    for y in range(size):
        row = bytearray([0])                     # 0 = "no filter" for this row
        for x in range(size):
            inside = (x - c) ** 2 + (y - c * 0.92) ** 2 < r ** 2          # head
            body = (y > size * 0.62) and abs(x - c) < size * 0.3 and y < size * 0.86  # shoulders
            row += bytes(FG if (inside or body) else BG)
        rows.append(bytes(row))
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)   # 8-bit RGB
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", zlib.compress(b"".join(rows), 9)) + chunk(b"IEND", b""))


def make_ico(sizes=(16, 32, 48, 256)):
    """A Windows .ico is a small directory of images. Since Windows Vista each image may
    simply be a PNG, so we reuse make_png()."""
    pngs = [make_png(s) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(sizes))          # reserved, type=icon, count
    offset = 6 + 16 * len(sizes)
    entries = b""
    for s, data in zip(sizes, pngs):
        dim = 0 if s >= 256 else s                          # 0 means 256 in this format
        entries += struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    return header + entries + b"".join(pngs)


if __name__ == "__main__":
    for size in (180, 192, 512):
        with open(os.path.join(OUT, f"icon-{size}.png"), "wb") as f:
            f.write(make_png(size))
    with open(os.path.join(OUT, "icon.ico"), "wb") as f:
        f.write(make_ico())
    print("icons written to", os.path.abspath(OUT))
