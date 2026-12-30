"""Gives an emoji typeface a letter m: python3 emoji-with-m.py <font.ttf> <out.ttf>

GPUI 0.3 never uses a typeface without that letter, not even for the letters that another one lacks, and then no emoji
shows on Linux (`load_family` in gpui_renderer_wgpu). The letter gets the glyph of the digit 0, which nobody sees,
because every typeface of ours has its own m. Nothing else changes.
"""
import struct, sys

data = open(sys.argv[1], "rb").read()
count = struct.unpack(">H", data[4:6])[0]
records = []
for index in range(count):
    tag, _, offset, length = struct.unpack(">4sLLL", data[12 + index * 16: 28 + index * 16])
    records.append((tag, data[offset: offset + length]))
tables = dict(records)

cmap = tables[b"cmap"]
number = struct.unpack(">H", cmap[2:4])[0]
entries = [struct.unpack(">HHL", cmap[4 + 8 * i: 12 + 8 * i]) for i in range(number)]

def length_of(at):
    kind = struct.unpack(">H", cmap[at:at + 2])[0]
    return kind, struct.unpack(">L", cmap[at + 4:at + 8])[0] if kind >= 8 else struct.unpack(">H", cmap[at + 2:at + 4])[0]

def with_letter(at):
    kind, length = length_of(at)
    sub = cmap[at: at + length]
    if kind != 12:
        return sub
    language, groups = struct.unpack(">LL", sub[8:16])
    groups = [struct.unpack(">LLL", sub[16 + 12 * i: 28 + 12 * i]) for i in range(groups)]
    glyph = next(start + ord("0") - first for first, last, start in groups if first <= ord("0") <= last)
    assert glyph and not any(first <= ord("m") <= last for first, last, _ in groups)
    groups = sorted(groups + [(ord("m"), ord("m"), glyph)])
    return struct.pack(">HHLLL", 12, 0, 16 + 12 * len(groups), language, len(groups)) + b"".join(struct.pack(">LLL", *g) for g in groups)

subs, places, body = {}, [], b""
start = 4 + 8 * number
for platform, encoding, at in entries:
    if at not in subs:
        subs[at] = start + len(body)
        body += with_letter(at)
        body += b"\0" * (-len(body) % 4)
    places.append(struct.pack(">HHL", platform, encoding, subs[at]))
tables[b"cmap"] = cmap[:4] + b"".join(places) + body

def total(block):
    block += b"\0" * (-len(block) % 4)
    return sum(struct.unpack(f">{len(block) // 4}L", block)) & 0xFFFFFFFF

head = bytearray(tables[b"head"]); head[8:12] = b"\0" * 4; tables[b"head"] = bytes(head)
out, offset = b"", 12 + 16 * count
directory = b""
for tag, _ in records:
    block = tables[tag]
    directory += struct.pack(">4sLLL", tag, total(block), offset + len(out), len(block))
    out += block + b"\0" * (-len(block) % 4)
font = data[:12] + directory + out
adjust = (0xB1B0AFBA - total(font)) & 0xFFFFFFFF
at = next(struct.unpack(">L", directory[16 * i + 8: 16 * i + 12])[0] for i, (tag, _) in enumerate(records) if tag == b"head")
font = font[:at + 8] + struct.pack(">L", adjust) + font[at + 12:]
open(sys.argv[2], "wb").write(font)
print(len(data), "->", len(font), "bytes")
