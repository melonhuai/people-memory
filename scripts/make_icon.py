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


if __name__ == "__main__":
    for size in (180, 192, 512):
        with open(os.path.join(OUT, f"icon-{size}.png"), "wb") as f:
            f.write(make_png(size))
    print("icons written to", os.path.abspath(OUT))
